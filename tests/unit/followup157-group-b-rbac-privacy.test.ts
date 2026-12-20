import { describe, it, expect, vi, beforeEach } from "vitest";
import { toDhakaDateString } from "@/lib/date-utils";

const mocks = vi.hoisted(() => ({
  writeGuard: vi.fn(),
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
  getMadrasaMetadata: vi.fn(),
  getMadrasaMetadataUncached: vi.fn(),
  saveMadrasaMetadata: vi.fn(),
  getMadrasaInfo: vi.fn(),
  getMadrasaPrefixById: vi.fn(),
  getCurrentUserMaskingContext: vi.fn(),
  logAuditEvent: vi.fn(),
  webIdentity: vi.fn(),
  linkedStudents: vi.fn(),
  teacherScope: vi.fn(),
  getModuleClassScope: vi.fn(),
  getStructuredMadrasaSetting: vi.fn(),
  saveStructuredMadrasaSetting: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/action-authorization", async () => {
  const actual = await vi.importActual<typeof import("@/lib/action-authorization")>(
    "@/lib/action-authorization",
  );
  return {
    ...actual,
    writeGuard: mocks.writeGuard,
  };
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
  createAdminClient: mocks.createAdminClient,
}));
vi.mock("@/lib/sessions", async () => {
  const actual = await vi.importActual<typeof import("@/lib/sessions")>("@/lib/sessions");
  return {
    ...actual,
    getMadrasaMetadata: mocks.getMadrasaMetadata,
    getMadrasaMetadataUncached: mocks.getMadrasaMetadataUncached,
    saveMadrasaMetadata: mocks.saveMadrasaMetadata,
  };
});
vi.mock("@/lib/getMadrasaInfo", () => ({
  getMadrasaInfo: mocks.getMadrasaInfo,
  toPublicMadrasaInfo: (m: any) => m,
}));
vi.mock("@/app/actions/students", () => ({
  getMadrasaInfo: mocks.getMadrasaInfo,
  getStudents: vi.fn(async () => []),
}));
vi.mock("@/app/actions/classes", () => ({
  getClasses: vi.fn(async () => []),
}));
vi.mock("@/lib/student-id-server", () => ({
  getMadrasaPrefixById: mocks.getMadrasaPrefixById,
}));
vi.mock("@/lib/permissions-server", () => ({
  getCurrentUserMaskingContext: mocks.getCurrentUserMaskingContext,
}));
vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: mocks.logAuditEvent,
}));
vi.mock("@/lib/portal/identity", async () => {
  const actual = await vi.importActual<typeof import("@/lib/portal/identity")>(
    "@/lib/portal/identity",
  );
  return {
    ...actual,
    webIdentity: mocks.webIdentity,
    linkedStudents: mocks.linkedStudents,
    teacherScope: mocks.teacherScope,
  };
});
vi.mock("@/lib/module-scope", () => ({
  getModuleClassScope: mocks.getModuleClassScope,
  filterStudentsByModuleScope: (s: any[]) => s,
  HIFZ_OUT_OF_SCOPE_ERROR_BN: "out of scope",
}));
vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: mocks.getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting: mocks.saveStructuredMadrasaSetting,
}));

const MADRASA = "11111111-1111-4111-8111-111111111111";
const USER_1 = "22222222-2222-4222-8222-222222222221";
const USER_2 = "22222222-2222-4222-8222-222222222222";
const S1 = "33333333-3333-4333-8333-333333333331";
const S2 = "33333333-3333-4333-8333-333333333332";
const C1 = "44444444-4444-4444-8444-444444444441";
const C2 = "44444444-4444-4444-8444-444444444442";
const EVENT_1 = "55555555-5555-4555-8555-555555555551";
const SITTING_1 = "66666666-6666-4666-8666-666666666661";

describe("FOLLOWUP157 Group B — RBAC, Privacy, Scoping & Hifz Concurrency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.logAuditEvent.mockResolvedValue({ success: true });
    mocks.getModuleClassScope.mockResolvedValue(null);
    mocks.getStructuredMadrasaSetting.mockResolvedValue({ found: false, value: null });
    mocks.saveStructuredMadrasaSetting.mockResolvedValue({ ok: true });
    mocks.getMadrasaInfo.mockResolvedValue({
      id: MADRASA,
      name: "জামিয়া",
      address: "ঢাকা",
      phone: "01700000000",
    });
    mocks.getMadrasaPrefixById.mockResolvedValue("MM");
    mocks.getCurrentUserMaskingContext.mockResolvedValue({ shouldMask: true });
  });

  it("B1: transport permissions exist and transport write policy blocks transport.view-only / office_staff role bypass", async () => {
    const { PERMISSION_CATEGORIES, DEFAULT_SYSTEM_ROLES } = await import("@/lib/permissions");
    const { MODULE_POLICIES } = await import("@/lib/action-authorization");

    const transportCat = PERMISSION_CATEGORIES.find((c) => c.id === "transport");
    expect(transportCat).toBeDefined();
    expect(transportCat!.permissions.map((p) => p.id)).toEqual(
      expect.arrayContaining(["transport.view", "transport.edit", "transport.manage"]),
    );

    const officeRole = DEFAULT_SYSTEM_ROLES.find((r) => r.id === "office_staff");
    expect(officeRole?.permissions).toEqual(
      expect.arrayContaining(["transport.view", "transport.edit"]),
    );

    // Critical: office_staff role must NOT bypass explicit transport.edit denial or view-only mode
    expect(MODULE_POLICIES.transport.roles).not.toContain("office_staff");
    expect(MODULE_POLICIES.transport.permissions).not.toContain("transport.view");
    expect(MODULE_POLICIES.transport.permissions).toEqual(
      expect.arrayContaining(["transport.edit", "transport.manage"]),
    );
    expect(MODULE_POLICIES.transportRead.permissions).toContain("transport.view");
  });

  it("B2: getBoardExamWorkspaceData masks PII and scopes students to registered examinees; revealBoardRegistrationPiiAction reveals with audit", async () => {
    mocks.writeGuard.mockResolvedValue({
      allowed: true,
      madrasaId: MADRASA,
      userId: USER_1,
      userEmail: "admin@test.com",
      role: "admin",
      roles: ["admin"],
      permissions: ["exam.manage", "board.manage"],
      deniedPermissions: [],
    });

    const boardExamStore = {
      madrasaDetails: {
        muhtamim_phone: "01711223344",
        nazim_phone: "01811223344",
      },
      boards: [],
      marhalas: [],
      exams: [{ id: "bex-1", title: "বেফাক পরীক্ষা" }],
      centres: [{ id: "cnt-1", superintendent_phone: "01911223344" }],
      markaz_configs: [{ id: "mkz-1", markaz_admin_phone: "01611223344" }],
      registrations: [
        {
          id: "reg-1",
          board_exam_id: "bex-1",
          student_id: S1,
          birth_reg_no: "20081234567890123",
          nid_no: "1999123456789",
          guardian_phone: "01755667788",
          permanent_address: "গ্রাম: নন্দনপুর, থানা: সদর, জেলা: কুমিল্লা",
          date_of_birth: "2008-05-14",
        },
      ],
    };

    mocks.getMadrasaMetadataUncached.mockResolvedValue({ board_exam: boardExamStore });

    const fakeDb: any = {
      from: (table: string) => {
        const q: any = {
          select: () => q,
          eq: () => q,
          in: () => q,
          order: () => q,
          maybeSingle: async () =>
            table === "madrasas"
              ? { data: { id: MADRASA, name: "জামিয়া", address: "ঢাকা", phone: "01700000000" }, error: null }
              : { data: null, error: null },
          then: (resolve: any) => {
            if (table === "students") {
              return resolve({
                data: [
                  {
                    id: S1,
                    first_name: "তারেক",
                    last_name: "আহমদ",
                    class_id: C1,
                    roll_number: "1",
                    student_status: "ACTIVE",
                    created_at: "2026-01-01T00:00:00Z",
                  },
                  {
                    id: S2, // NOT registered in board exam!
                    first_name: "অনিবন্ধিত",
                    last_name: "ছাত্র",
                    class_id: C1,
                    roll_number: "2",
                    student_status: "ACTIVE",
                    created_at: "2026-01-02T00:00:00Z",
                  },
                ],
                error: null,
              });
            }
            if (table === "classes") {
              return resolve({ data: [{ id: C1, name: "মীযান" }], error: null });
            }
            if (table === "teachers") {
              return resolve({ data: [{ id: "t1" }], error: null });
            }
            return resolve({ data: [], error: null });
          },
        };
        return q;
      },
    };
    mocks.webIdentity.mockResolvedValue({
      db: fakeDb,
      tenant: MADRASA,
      user: { id: USER_1, email: "admin@test.com" },
      userRow: { id: USER_1, role: "admin", full_name: "Admin" },
      perms: {
        role: "admin",
        roles: ["admin"],
        profile: { primaryRole: "admin" },
        summary: { effectivePermissions: ["exam.manage"], deniedPermissions: [] },
      },
    });

    const { getBoardExamWorkspaceData, revealBoardRegistrationPiiAction } = await import(
      "@/app/actions/board-exam"
    );

    const ws = await getBoardExamWorkspaceData();
    expect(ws).not.toBeNull();
    // Only registered student S1 is returned (S2 excluded from bulk payload)
    expect(ws!.students.map((s: any) => s.id)).toEqual([S1]);
    // Registration sensitive PII must be masked!
    const reg = ws!.store.registrations[0];
    expect(reg.birth_reg_no).not.toBe("20081234567890123");
    expect(reg.nid_no).not.toBe("1999123456789");
    expect(reg.guardian_phone).not.toBe("01755667788");
    expect(reg.date_of_birth).not.toBe("2008-05-14");
    expect(ws!.store.madrasaDetails.muhtamim_phone).not.toBe("01711223344");

    // On-demand reveal returns full unmasked PII and logs BOARD_PII_REVEALED audit
    const revealed = await revealBoardRegistrationPiiAction("reg-1");
    expect(revealed.success).toBe(true);
    expect(revealed.pii?.birth_reg_no).toBe("20081234567890123");
    expect(revealed.pii?.guardian_phone).toBe("01755667788");
    expect(mocks.logAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "BOARD_PII_REVEALED",
        entityId: "reg-1",
      }),
    );
  });

  it("B3: getAmalTrackerData blocks office_staff and unscoped student.view callers from tenant-wide student reads", async () => {
    mocks.webIdentity.mockResolvedValue({
      db: {
        from: () => ({
          select: () => ({
            eq: () => ({
              order: async () => ({
                data: [
                  { id: S1, first_name: "আলী", class_id: C1 },
                  { id: S2, first_name: "উমর", class_id: C2 },
                ],
                error: null,
              }),
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
        }),
      },
      tenant: MADRASA,
      user: { id: USER_1, email: "office@test.com" },
      userRow: { id: USER_1, role: "office_staff", full_name: "Office" },
      perms: {
        role: "office_staff",
        roles: ["office_staff"],
        profile: { primaryRole: "office_staff", assignedClassIds: [], assignedStudentIds: [] },
        summary: { effectivePermissions: ["student.view"], deniedPermissions: [] },
      },
    });
    mocks.getMadrasaMetadata.mockResolvedValue({
      amal_tracker_templates: [{ id: "tpl-1", title: "তাহাজ্জুদ" }],
      amal_evaluation_logs: [{ id: "log-1", student_id: S1, template_id: "tpl-1" }],
    });

    const { getAmalTrackerData } = await import("@/app/actions/amal-tracker");
    const data = await getAmalTrackerData();

    // office_staff without academic.manage or assigned classes must NOT see tenant-wide students or evaluation logs
    expect(data.students).toEqual([]);
    expect(data.evaluationLogs).toEqual([]);
  });

  it("B4: explicit deniedPermissions overrides super_admin across Hifz, field masking, and finance access helpers", async () => {
    const { canPerformHifzOperation } = await import("@/lib/hifz/access");
    const { canAccessField } = await import("@/lib/permissions");
    const {
      canReadSchoolFinance,
      canReadZakatOrFundraising,
      canApproveZakatOrFundraising,
      canManageZakatOrFundraising,
      canManageFinance,
      canRestoreVoidedFinance,
    } = await import("@/lib/finance/access");

    // Hifz: super_admin with hifz.delete explicitly denied must be blocked
    expect(
      canPerformHifzOperation(
        {
          roles: ["super_admin"],
          isAdminTier: true,
          permissions: ["hifz.view", "hifz.create", "hifz.edit"],
          deniedPermissions: ["hifz.delete"],
        },
        "delete",
      ),
    ).toBe(false);

    // Field masking: super_admin with data.unmask denied must NOT have unmasked field access
    expect(
      canAccessField(
        {
          roles: ["super_admin"],
          effectivePermissions: ["student.documents.view"],
          deniedPermissions: ["data.unmask"],
          scopes: {},
        } as any,
        "student",
        "nid",
      ),
    ).toBe(false);

    // Finance helpers: super_admin with explicit denials must be denied across all 6 helpers
    expect(canReadSchoolFinance(["super_admin"], [], ["finance.view"])).toBe(false);
    expect(canReadZakatOrFundraising(["super_admin"], [], ["zakat.view"])).toBe(false);
    expect(canApproveZakatOrFundraising(["super_admin"], [], ["zakat.approve"])).toBe(false);
    expect(canManageZakatOrFundraising(["super_admin"], [], ["zakat.manage"])).toBe(false);
    expect(canManageFinance(["super_admin"], [], ["finance.manage"])).toBe(false);
    expect(canRestoreVoidedFinance(["super_admin"], [], ["finance.manage"])).toBe(false);
  });

  it("B5: enforceMobileOpPermission separates create vs update permissions and honors explicit denials for super_admin", async () => {
    const { enforceMobileOpPermission } = await import("@/lib/mobile-academic-guard");

    const opts = {
      createPerms: ["academic.create", "academic.manage"],
      updatePerms: ["academic.edit", "academic.manage"],
      roleFallback: new Set(["admin", "muhtamim", "super_admin"]),
      label: "জামাত",
    };

    const createOnlyCtx: any = {
      role: "teacher",
      roles: ["teacher"],
      permissions: ["academic.create"],
      deniedPermissions: [],
    };
    expect(enforceMobileOpPermission(createOnlyCtx, "create", opts)).toBeUndefined();
    const blockedUpdate = enforceMobileOpPermission(createOnlyCtx, "update", opts);
    expect(blockedUpdate?.status).toBe(403);

    const deniedSuperAdmin: any = {
      role: "super_admin",
      roles: ["super_admin"],
      permissions: [],
      deniedPermissions: ["academic.edit", "academic.manage"],
    };
    const blockedSuperAdmin = enforceMobileOpPermission(deniedSuperAdmin, "update", opts);
    expect(blockedSuperAdmin?.status).toBe(403);
  });

  it("B6: getRoutinesAction restricts guardians to linked student class without teacher PII and rejects unauthenticated callers", async () => {
    // 1) Unauthenticated -> rejected with empty routines and login error
    mocks.webIdentity.mockResolvedValueOnce(null);
    const { getRoutinesAction } = await import("@/app/actions/routine");
    expect(await getRoutinesAction(C1)).toEqual({
      routines: [],
      error: "অনুগ্রহ করে লগইন করুন।",
    });

    // 2) Guardian requesting foreign class C2 -> empty; own child class C1 -> omits teacher PII
    const selectedCols: string[] = [];
    const guardianDb: any = {
      from: () => {
        const q: any = {
          select: (cols: string) => {
            selectedCols.push(cols);
            return q;
          },
          eq: () => q,
          in: () => q,
          order: () => q,
          then: (resolve: any) =>
            resolve({
              data: [
                {
                  id: "rt-1",
                  class_id: C1,
                  day_of_week: "Saturday",
                  start_time: "08:00",
                  classes: { name: "মীযান" },
                  subjects: { name: "নাহু" },
                },
              ],
              error: null,
            }),
        };
        return q;
      },
    };
    mocks.createClient.mockResolvedValue(guardianDb);
    mocks.webIdentity.mockResolvedValue({
      db: guardianDb,
      tenant: MADRASA,
      user: { id: USER_1 },
      userRow: { id: USER_1, role: "parent" },
      perms: {
        role: "parent",
        roles: ["parent"],
        profile: { primaryRole: "parent" },
        summary: { effectivePermissions: [], deniedPermissions: [] },
      },
    });
    mocks.linkedStudents.mockResolvedValue({
      child: { id: S1, class_id: C1 },
      students: [{ id: S1, class_id: C1 }],
    });

    const foreignClassRes = await getRoutinesAction(C2);
    expect(foreignClassRes.routines).toEqual([]);

    const ownClassRes = await getRoutinesAction(C1);
    expect(ownClassRes.routines).toHaveLength(1);
    expect(selectedCols.some((c) => c.includes("teachers"))).toBe(false);
  });

  it("B7: special Sabina sitting, finish, and delete reject non-creator non-admin teachers with 403", async () => {
    const today = toDhakaDateString();
    const specialEvent = {
      id: EVENT_1,
      madrasa_id: MADRASA,
      title: "রমজান সবিনা",
      start_date: today,
      end_date: today,
      duration_days: 1,
      listening_mode: "one_to_one",
      status: "ongoing",
      revision: "rev-1",
      created_by: USER_1,
      participants: {
        reciter_group_ids: [S1],
        listener_group_ids: [S2],
        teacher_listener_ids: [],
      },
      session_logs: [],
    };

    const fakeDb: any = {
      from: (table: string) => {
        const q: any = {
          select: () => q,
          eq: () => q,
          in: () => q,
          order: () => q,
          range: async () =>
            table === "hifz_special_sabina"
              ? { data: [specialEvent], error: null }
              : { data: [], error: null },
        };
        return q;
      },
    };

    const otherTeacherScope = {
      db: fakeDb,
      tenant: MADRASA,
      actor: USER_2, // NOT creator (USER_1)
      isAdminTier: false,
      roles: ["teacher"],
      permissions: ["hifz.create", "hifz.edit", "hifz.delete"],
      roster: [
        { id: S1, first_name: "আলী", class_id: C1 },
        { id: S2, first_name: "উমর", class_id: C1 },
      ],
    };

    const { writeHifz, removeStoredHifz } = await import("@/lib/hifz/write");

    await expect(
      writeHifz(otherTeacherScope, {
        kind: "sitting",
        id: SITTING_1,
        event_id: EVENT_1,
        session_label: "ফজর",
        reciter_id: S1,
        listener_ids: [S2],
        para_from: 1,
        para_to: 1,
        counts: { "1": 0 },
        timestamp: `${today}T05:00:00+06:00`,
      }),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      writeHifz(otherTeacherScope, {
        kind: "finish",
        event_id: EVENT_1,
      }),
    ).rejects.toMatchObject({ status: 403 });

    await expect(removeStoredHifz(otherTeacherScope, "special", EVENT_1)).rejects.toMatchObject({
      status: 403,
    });
  });

  it("B8: profile and weekly Sabina updates require revision tokens, use atomic SQL CAS, and readHifz attaches revision_token", async () => {
    const today = toDhakaDateString();
    const { deriveWeeklyPeriod } = await import("@/lib/hifz/entries");
    const period = deriveWeeklyPeriod(today);
    const { writeHifz, weeklyRevisionToken } = await import("@/lib/hifz/write");
    const { readHifz } = await import("@/lib/hifz/read");

    const existingProfile = {
      student_id: S1,
      madrasa_id: MADRASA,
      hifz_category: "sabqi",
      previously_memorized_paras: [1],
      default_sabina_partner_id: null,
      profile_configured: true,
      updated_at: "2026-04-10T10:00:00.000Z",
    };
    const existingWeekly = {
      id: "wk-1",
      madrasa_id: MADRASA,
      student_id: S1,
      sabina_date: today,
      week_number: period.week_number,
      month_key: period.month_key,
      listener_student_id: S2,
      listener_name: "উমর",
      verified_by_teacher_id: null,
      assigned_para_from: 1,
      assigned_para_to: 2,
      para_breakdown: [],
      total_paras_recited: 2,
      total_mistakes: 1,
      status: "completed" as const,
      remarks: "ভালো",
      created_by: USER_1,
    };

    const casEqCalls: Array<[string, any]> = [];
    let simulateConcurrentCasLoss = false;

    const fakeDb: any = {
      from: (table: string) => {
        const q: any = {
          select: () => q,
          eq: (col: string, val: any) => {
            casEqCalls.push([col, val]);
            return q;
          },
          is: (col: string, val: any) => {
            casEqCalls.push([col, val]);
            return q;
          },
          in: () => q,
          order: () => q,
          range: async () => {
            if (table === "hifz_student_profiles") return { data: [existingProfile], error: null };
            if (table === "hifz_weekly_sabina") return { data: [existingWeekly], error: null };
            return { data: [], error: null };
          },
          update: () => ({
            eq: (col: string, val: any) => {
              casEqCalls.push([col, val]);
              const uq: any = {
                eq: (c2: string, v2: any) => {
                  casEqCalls.push([c2, v2]);
                  return uq;
                },
                is: (c2: string, v2: any) => {
                  casEqCalls.push([c2, v2]);
                  return uq;
                },
                select: () => ({
                  maybeSingle: async () =>
                    simulateConcurrentCasLoss
                      ? { data: null, error: null }
                      : { data: { id: "wk-1", student_id: S1 }, error: null },
                }),
              };
              return uq;
            },
          }),
        };
        return q;
      },
    };

    const scope = {
      db: fakeDb,
      tenant: MADRASA,
      actor: USER_1,
      isAdminTier: true,
      roles: ["admin"],
      permissions: ["hifz.create", "hifz.edit"],
      roster: [
        { id: S1, first_name: "আলী", class_id: C1 },
        { id: S2, first_name: "উমর", class_id: C1 },
      ],
    };

    // 1) readHifz attaches revision_token on non-family staff reads
    const bundle = await readHifz(fakeDb, MADRASA, scope.roster, {}, false);
    expect(bundle.hifz_weekly_sabina[0].revision_token).toBe(weeklyRevisionToken(existingWeekly));

    // 2) Omitting expected_updated_at on existing profile -> 409
    await expect(
      writeHifz(scope, {
        kind: "profile",
        student_id: S1,
        hifz_category: "sabqi",
        previously_memorized_paras: [1, 2],
        default_sabina_partner_id: null,
      }),
    ).rejects.toMatchObject({ status: 409 });

    // 3) Omitting expected_revision on existing weekly -> 409
    await expect(
      writeHifz(scope, {
        kind: "weekly",
        student_id: S1,
        sabina_date: today,
        week_number: period.week_number,
        month_key: period.month_key,
        listener_student_id: S2,
        para_from: 1,
        para_to: 2,
        counts: { "1": 0, "2": 0 },
      }),
    ).rejects.toMatchObject({ status: 409 });

    // 4) Passing matching token performs atomic SQL CAS; concurrent DB race (0 rows updated) -> 409
    simulateConcurrentCasLoss = true;
    await expect(
      writeHifz(scope, {
        kind: "profile",
        student_id: S1,
        hifz_category: "sabqi",
        previously_memorized_paras: [1, 2],
        default_sabina_partner_id: null,
        expected_updated_at: existingProfile.updated_at,
      }),
    ).rejects.toMatchObject({ status: 409 });

    expect(casEqCalls).toContainEqual(["updated_at", existingProfile.updated_at]);
  });
});
