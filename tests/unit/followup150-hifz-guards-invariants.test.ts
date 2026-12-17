import { beforeEach, describe, expect, it, vi } from "vitest";
import { toDhakaDateString } from "@/lib/date-utils";

const { auditMock, moduleScopeMock, blockedModulesMock } = vi.hoisted(() => ({
  auditMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({
    success: true,
    storage: "sql",
  })),
  moduleScopeMock: vi.fn<(...args: any[]) => Promise<any>>(async () => null),
  blockedModulesMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({
    effectiveBlocked: [],
  })),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: (...args: any[]) => auditMock(...args),
  isMissingTableError: (e: any) => ["42P01", "PGRST205"].includes(e?.code),
}));

vi.mock("@/lib/module-scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/module-scope")>();
  return {
    ...actual,
    getModuleClassScope: (...args: any[]) => moduleScopeMock(...args),
  };
});

vi.mock("@/lib/module-access-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/module-access-server")>();
  return {
    ...actual,
    getEffectiveBlockedModulesForUser: (...args: any[]) =>
      blockedModulesMock(...args),
  };
});

import { PERMISSION_MAP, DEFAULT_SYSTEM_ROLES } from "@/lib/permissions";
import { MODULE_POLICIES } from "@/lib/action-authorization";
import { WRITE_GUARD_MODULE_MAP } from "@/lib/module-access";
import {
  canPerformHifzOperation,
  checkHifzRateLimit,
  resetHifzRateLimitForTests,
  parseHifzJsonBody,
  staffScope,
} from "@/lib/hifz/access";
import {
  deriveWeeklyPeriod,
  weeklyInput,
  dailyRecord,
  parseInput,
} from "@/lib/hifz/entries";
import {
  assertHifzDateAllowed,
  writeHifz,
  removeDaily,
  removeStoredHifz,
} from "@/lib/hifz/write";
import { putRow, storedRows } from "@/lib/hifz/storage";
import { maskHifzPartnerName, personalEvent } from "@/lib/hifz-utils";
import {
  resolveBackupSelection,
  HIFZ_ARCHIVE_SETTING_NAMESPACES,
} from "@/lib/backup-modules";
import { sanitizePostgrestOrInput } from "@/lib/ai/erp-tools";
import {
  maskCertificateFatherName,
  checkCertificateVerifyRateLimit,
  resetCertificateVerifyRateLimitForTests,
} from "@/lib/certificates";

const TENANT = "11111111-1111-4111-8111-111111111111";
const S1 = "22222222-2222-4222-8222-222222222222";
const S2 = "33333333-3333-4333-8333-333333333333";
const TEACHER_1 = "44444444-4444-4444-8444-444444444444";
const TEACHER_2 = "55555555-5555-4555-8555-555555555555";
const EVENT_1 = "66666666-6666-4666-8666-666666666666";
const LOG_1 = "77777777-7777-4777-8777-777777777777";
const CLASS_1 = "88888888-8888-4888-8888-888888888888";

function offsetDate(daysAgo: number): string {
  const d = new Date(`${toDhakaDateString()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

function makeIdentity(opts: {
  db?: any;
  role?: string;
  roles?: string[];
  permissions?: string[];
  deniedPermissions?: string[];
  assignedClassIds?: string[];
  assignedStudentIds?: string[];
  tenant?: string;
}): any {
  const role = opts.role || "admin";
  const roles = opts.roles || [role];
  const tenant = opts.tenant || TENANT;
  return {
    db: opts.db,
    user: { id: "u-1", email: "u@school.test" },
    userRow: { id: "u-1", role, madrasa_id: tenant },
    tenant,
    perms: {
      roles,
      profile: {
        primaryRole: role,
        roles,
        assignedClassIds: opts.assignedClassIds || [],
        assignedStudentIds: opts.assignedStudentIds || [],
      },
      summary: {
        effectivePermissions: opts.permissions || [],
        deniedPermissions: opts.deniedPermissions || [],
      },
    },
  };
}

function makeWriteScope(overrides: Record<string, any> = {}): any {
  return {
    db: overrides.db || {},
    tenant: TENANT,
    actor: "actor-1",
    teacherId: TEACHER_1,
    all: false,
    roster: [
      { id: S1, first_name: "আহমদ", last_name: "উল্লাহ", class_id: CLASS_1 },
      { id: S2, first_name: "মুহাম্মদ", last_name: "হাসান", class_id: CLASS_1 },
    ],
    roles: ["hifz_teacher"],
    permissions: ["hifz.view", "hifz.create", "hifz.edit"],
    deniedPermissions: [],
    isAdminTier: false,
    ...overrides,
  };
}

describe("FOLLOWUP150 — Hifz permissions, scope, invariants, atomicity & storage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetHifzRateLimitForTests();
    resetCertificateVerifyRateLimitForTests();
    auditMock.mockResolvedValue({ success: true, storage: "sql" });
    moduleScopeMock.mockResolvedValue(null);
    blockedModulesMock.mockResolvedValue({ effectiveBlocked: [] });
    process.env.HIFZ_STORAGE_KEY = "test-hifz-secret-key-followup150";
  });

  // ── Part C: Operation permissions & hifz.delete ─────────────────────────────
  it("registers hifz.delete in permissions, policies, and module-access map", () => {
    expect(PERMISSION_MAP["hifz.delete"]).toBeDefined();
    expect(PERMISSION_MAP["hifz.delete"].riskLevel).toBe("HIGH");
    const muhtamim = DEFAULT_SYSTEM_ROLES.find((r) => r.id === "muhtamim");
    expect(muhtamim?.permissions).toContain("hifz.delete");
    expect(MODULE_POLICIES.hifzDelete.permissions).toEqual(["hifz.delete"]);
    expect(MODULE_POLICIES.hifzRead.permissions).toContain("hifz.delete");
    expect(WRITE_GUARD_MODULE_MAP.hifzDelete).toEqual({
      kind: "single",
      moduleId: "hifz",
    });
  });

  it("enforces operation separation and explicit deniedPermissions over role fallback", () => {
    // create-only cannot edit or delete
    const createOnly = {
      roles: ["teacher"],
      permissions: ["hifz.create"],
      deniedPermissions: [],
      isAdminTier: false,
    };
    expect(canPerformHifzOperation(createOnly, "create")).toBe(true);
    expect(canPerformHifzOperation(createOnly, "edit")).toBe(false);
    expect(canPerformHifzOperation(createOnly, "delete")).toBe(false);

    // approve-only cannot delete
    const approveOnly = {
      roles: ["hifz_supervisor"],
      permissions: ["hifz.approve"],
      deniedPermissions: [],
      isAdminTier: false,
    };
    expect(canPerformHifzOperation(approveOnly, "approve")).toBe(true);
    expect(canPerformHifzOperation(approveOnly, "delete")).toBe(false);

    // deniedPermissions beats role fallback even for hifz_teacher / admin-tier
    const deniedEdit = {
      roles: ["hifz_teacher"],
      permissions: ["hifz.edit"],
      deniedPermissions: ["hifz.edit"],
      isAdminTier: false,
    };
    expect(canPerformHifzOperation(deniedEdit, "edit")).toBe(false);

    const deniedDeleteAdmin = {
      roles: ["admin"],
      permissions: ["hifz.delete"],
      deniedPermissions: ["hifz.delete"],
      isAdminTier: true,
    };
    expect(canPerformHifzOperation(deniedDeleteAdmin, "delete")).toBe(false);

    // admin-tier without denial can delete
    const adminScope = {
      roles: ["muhtamim"],
      permissions: [],
      deniedPermissions: [],
      isAdminTier: true,
    };
    expect(canPerformHifzOperation(adminScope, "delete")).toBe(true);
  });

  // ── Part D: Scope, fail-closed module scope, non-teacher non-admin restriction
  it("staffScope blocks disabled module on read, fails closed on module-scope DB error, and denies unscoped non-admin non-teacher", async () => {
    const emptyQuery: any = {
      select: () => emptyQuery,
      eq: () => emptyQuery,
      in: () => emptyQuery,
      or: () => emptyQuery,
      order: () => emptyQuery,
      range: async () => ({ data: [], error: null }),
      maybeSingle: async () => ({ data: null, error: null }),
      then: (resolve: any) => resolve({ data: [], error: null }),
    };
    const db = { from: () => emptyQuery };

    // 1. Disabled module blocks even reads
    blockedModulesMock.mockResolvedValueOnce({
      effectiveBlocked: ["hifz"],
    });
    await expect(
      staffScope(
        makeIdentity({ db, role: "admin", permissions: ["hifz.view"] }),
        undefined,
        undefined,
        "read",
      ),
    ).rejects.toMatchObject({ status: 403 });

    // 2. Module scope DB error fails closed with 503
    moduleScopeMock.mockRejectedValueOnce(new Error("DB timeout"));
    await expect(
      staffScope(
        makeIdentity({ db, role: "admin", permissions: ["hifz.view"] }),
        undefined,
        undefined,
        "read",
      ),
    ).rejects.toMatchObject({ status: 503 });

    // 3. Non-admin non-teacher (office_staff with hifz.view) without assigned class/student scope gets empty roster on read and 403 on write
    const readRes = await staffScope(
      makeIdentity({ db, role: "office_staff", permissions: ["hifz.view"] }),
      undefined,
      undefined,
      "read",
    );
    expect(readRes.roster).toEqual([]);

    await expect(
      staffScope(
        makeIdentity({ db, role: "office_staff", permissions: ["hifz.create"] }),
        undefined,
        undefined,
        "create",
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  // ── Part E: Dates, notes allowlist, page range, weekly period, special replay
  it("enforces future date block and >7d backdate approval requirement", () => {
    const teacherScope = makeWriteScope();
    const approverScope = makeWriteScope({
      permissions: ["hifz.view", "hifz.create", "hifz.edit", "hifz.approve"],
    });

    const tomorrow = offsetDate(-1);
    const tenDaysAgo = offsetDate(10);
    const twoDaysAgo = offsetDate(2);

    expect(() => assertHifzDateAllowed(teacherScope, tomorrow)).toThrow();
    expect(() => assertHifzDateAllowed(approverScope, tomorrow)).toThrow();
    expect(() => assertHifzDateAllowed(teacherScope, twoDaysAgo)).not.toThrow();
    expect(() => assertHifzDateAllowed(teacherScope, tenDaysAgo)).toThrow();
    expect(() => assertHifzDateAllowed(approverScope, tenDaysAgo)).not.toThrow();
  });

  it("validates sabak_page_from <= sabak_page_to, allowlists notes metadata, and preserves teacher_id on edit", async () => {
    expect(() =>
      dailyRecord({
        student_id: S1,
        log_date: toDhakaDateString(),
        sabak_para: 1,
        sabak_page_from: 10,
        sabak_page_to: 5,
      }),
    ).toThrow();

    const today = toDhakaDateString();
    const oldRow = {
      id: LOG_1,
      madrasa_id: TENANT,
      student_id: S1,
      teacher_id: TEACHER_1,
      log_date: today,
      notes: "পূর্বের নোট",
    };
    const rec = dailyRecord(
      {
        student_id: S1,
        log_date: today,
        sabak_para: 2,
        sabak_page_from: 1,
        sabak_page_to: 3,
        notes: `ভালো পড়া\n[HIFZ_META:${JSON.stringify({
          is_sabak_paused: true,
          injected_admin_flag: true,
        })}]`,
      },
      oldRow,
      { userId: "editor-user-1", teacherId: TEACHER_2 },
    );

    expect(rec.notes).not.toContain("injected_admin_flag");
    expect(rec.notes).toContain('"is_sabak_paused":true');
    expect(rec.notes).toContain('"edited_by_user_id":"editor-user-1"');

    // Verify writeHifz edit preserves original teacher_id rather than overwriting with editor's teacherId
    let capturedUpdatePayload: any = null;
    const editDb = {
      from: (table: string) => {
        const q: any = {
          select: () => q,
          eq: () => q,
          in: () => q,
          order: () => q,
          like: () => q,
          is: () => q,
          not: () => q,
          range: async () => ({ data: [], error: null }),
          maybeSingle: async () =>
            table === "hifz_logs"
              ? { data: oldRow, error: null }
              : { data: null, error: null },
          update: (payload: any) => {
            capturedUpdatePayload = payload;
            const uq: any = {
              eq: () => uq,
              like: () => uq,
              is: () => uq,
              not: () => uq,
              select: () => ({
                maybeSingle: async () => ({ data: { ...oldRow, ...payload }, error: null }),
              }),
            };
            return uq;
          },
          then: (resolve: any) =>
            resolve({ data: table === "hifz_logs" ? [oldRow] : [], error: null }),
        };
        return q;
      },
    };
    const editorScope = makeWriteScope({ db: editDb, teacherId: TEACHER_2 });
    await writeHifz(
      editorScope,
      {
        kind: "daily",
        current_date: today,
        records: [{ student_id: S1, sabak_para: 2, sabak_page_from: 1, sabak_page_to: 3 }],
      },
      { editId: LOG_1 },
    );
    expect(capturedUpdatePayload?.teacher_id).toBe(TEACHER_1);
    expect(capturedUpdatePayload?.notes).toContain('"edited_by_teacher_id":"' + TEACHER_2 + '"');
  });

  it("derives weekly period from sabina_date and rejects month_key/week_number mismatch", () => {
    expect(deriveWeeklyPeriod("2026-04-16")).toEqual({
      month_key: "2026-04",
      week_number: 3,
    });

    expect(() =>
      parseInput(weeklyInput, {
        student_id: S1,
        sabina_date: "2026-04-16",
        month_key: "2026-03",
        week_number: 3,
        listener_student_id: S2,
        para_from: 1,
        para_to: 2,
        counts: { "1": 1, "2": 0 },
      }),
    ).toThrow();

    expect(() =>
      parseInput(weeklyInput, {
        student_id: S1,
        sabina_date: "2026-04-16",
        month_key: "2026-04",
        week_number: 1,
        listener_student_id: S2,
        para_from: 1,
        para_to: 2,
        counts: { "1": 1, "2": 0 },
      }),
    ).toThrow();
  });

  it("rejects special-sabina replay when payload differs (409)", async () => {
    const today = toDhakaDateString();
    const existingEvent = {
      id: EVENT_1,
      madrasa_id: TENANT,
      title: "মাসিক সবিনা",
      start_date: today,
      duration_days: 3,
      end_date: offsetDate(-2),
      listening_mode: "one_to_one",
      participants: {
        reciter_group_ids: [S1],
        listener_group_ids: [S2],
        teacher_listener_ids: [],
      },
      sittings: [],
      status: "in_progress",
      created_by: "actor-1",
      created_at: new Date().toISOString(),
    };
    const db = {
      from: (table: string) => {
        const q: any = {
          select: () => q,
          eq: () => q,
          in: () => q,
          order: () => q,
          range: async () =>
            table === "hifz_special_sabina"
              ? { data: [existingEvent], error: null }
              : { data: [], error: null },
        };
        return q;
      },
    };
    const scope = makeWriteScope({ db });

    await expect(
      writeHifz(scope, {
        kind: "special",
        id: EVENT_1,
        title: "ভিন্ন শিরোনাম",
        start_date: today,
        duration_days: 3,
        listening_mode: "one_to_one",
        participants: {
          reciter_group_ids: [S1],
          listener_group_ids: [S2],
          teacher_listener_ids: [],
        },
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  // ── Part F: Bulk rollback, audit failure surfacing, delete audit oldValue ───
  it("rolls back newly inserted bulk daily rows on failure and includes student_ids in bulk audit", async () => {
    const today = toDhakaDateString();
    const S3 = "99999999-9999-4999-8999-999999999999";
    const deletedIds: string[] = [];

    const existingS3Log = {
      id: "existing-s3-log",
      madrasa_id: TENANT,
      student_id: S3,
      log_date: today,
      notes: "old note",
    };

    const db = {
      from: (table: string) => {
        const q: any = {
          select: () => q,
          eq: () => q,
          in: () => q,
          order: () => q,
          range: async () => ({ data: [], error: null }),
          insert: (rowsArg: any) => ({
            select: async () => {
              const arr = Array.isArray(rowsArg) ? rowsArg : [rowsArg];
              return {
                data: arr.map((r: any, i: number) => ({
                  ...r,
                  id: `inserted-row-${i + 1}`,
                })),
                error: null,
              };
            },
          }),
          update: () => {
            const uq: any = {
              eq: () => uq,
              like: () => uq,
              is: () => uq,
              not: () => uq,
              select: () => ({
                maybeSingle: async () => ({
                  data: null,
                  error: { message: "disk full" },
                }),
              }),
            };
            return uq;
          },
          delete: () => ({
            eq: () => ({
              in: async (_col: string, ids: string[]) => {
                deletedIds.push(...ids);
                return { error: null };
              },
            }),
          }),
          then: (resolve: any) =>
            resolve({
              data: table === "hifz_logs" ? [existingS3Log] : [],
              error: null,
            }),
        };
        return q;
      },
    };

    const scope = makeWriteScope({
      db,
      roster: [
        { id: S1, first_name: "আহমদ", last_name: "উল্লাহ", class_id: CLASS_1 },
        { id: S2, first_name: "মুহাম্মদ", last_name: "হাসান", class_id: CLASS_1 },
        { id: S3, first_name: "ইউসুফ", last_name: "আলী", class_id: CLASS_1 },
      ],
    });
    await expect(
      writeHifz(scope, {
        kind: "daily",
        current_date: today,
        records: [
          { student_id: S1, sabak_para: 1 },
          { student_id: S2, sabak_para: 2 },
          { student_id: S3, sabak_para: 3 },
        ],
      }),
    ).rejects.toBeTruthy();

    expect(deletedIds).toEqual(["inserted-row-1", "inserted-row-2"]);

    // Successful bulk save logs student_ids in audit metadata and fails if audit returns success: false
    const okDb = {
      from: () => {
        const q: any = {
          select: () => q,
          eq: () => q,
          in: () => q,
          order: () => q,
          range: async () => ({ data: [], error: null }),
          insert: (rowsArg: any) => {
            const arr = Array.isArray(rowsArg) ? rowsArg : [rowsArg];
            return {
              select: () => {
                const res = {
                  data: arr.map((r: any, i: number) => ({ ...r, id: `row-${i + 1}` })),
                  error: null,
                };
                return {
                  maybeSingle: async () => ({ data: res.data[0], error: null }),
                  then: (resolve: any) => resolve(res),
                };
              },
            };
          },
          then: (resolve: any) => resolve({ data: [], error: null }),
        };
        return q;
      },
    };
    const okScope = makeWriteScope({ db: okDb });
    await writeHifz(okScope, {
      kind: "daily",
      current_date: today,
      records: [
        { student_id: S1, sabak_para: 1 },
        { student_id: S2, sabak_para: 2 },
      ],
    });
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ student_ids: [S1, S2] }),
      }),
    );

    auditMock.mockResolvedValueOnce({ success: false, storage: "failed" });
    await expect(
      writeHifz(okScope, {
        kind: "daily",
        current_date: today,
        records: [{ student_id: S1, sabak_para: 1 }],
      }),
    ).rejects.toMatchObject({ status: 503 });
  });

  it("blocks removeDaily & removeStoredHifz without hifz.delete and logs oldValue when authorized", async () => {
    const noDeleteScope = makeWriteScope({
      permissions: ["hifz.view", "hifz.create", "hifz.edit"],
      isAdminTier: false,
    });
    await expect(removeDaily(noDeleteScope, LOG_1)).rejects.toMatchObject({ status: 403 });
    await expect(removeStoredHifz(noDeleteScope, "weekly", EVENT_1)).rejects.toMatchObject({
      status: 403,
    });

    const existingLog = {
      id: LOG_1,
      madrasa_id: TENANT,
      student_id: S1,
      log_date: toDhakaDateString(),
      sabak_para: 3,
    };
    const deleteDb = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: existingLog, error: null }),
            }),
          }),
        }),
        delete: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                select: () => ({
                  single: async () => ({ data: { id: LOG_1 }, error: null }),
                }),
              }),
            }),
          }),
        }),
      }),
    };
    const adminScope = makeWriteScope({
      db: deleteDb,
      roles: ["muhtamim"],
      permissions: ["hifz.delete"],
      isAdminTier: true,
    });
    await removeDaily(adminScope, LOG_1);
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "hifz.daily.delete",
        oldValue: existingLog,
      }),
    );
  });

  it("checks profile edit permission and expected_updated_at conflict on overwrite", async () => {
    const existingProfile = {
      student_id: S1,
      madrasa_id: TENANT,
      previously_memorized_paras: [1],
      default_sabina_partner_id: null,
      hifz_category: "sabqi",
      updated_at: "2026-04-10T10:00:00.000Z",
    };
    const db = {
      from: (table: string) => {
        const q: any = {
          select: () => q,
          eq: () => q,
          in: () => q,
          order: () => q,
          range: async () =>
            table === "hifz_student_profiles"
              ? { data: [existingProfile], error: null }
              : { data: [], error: null },
        };
        return q;
      },
    };

    // create-only cannot overwrite existing profile
    const createOnly = makeWriteScope({
      db,
      permissions: ["hifz.create"],
      roles: ["teacher"],
    });
    await expect(
      writeHifz(createOnly, {
        kind: "profile",
        student_id: S1,
        previously_memorized_paras: [1, 2],
        default_sabina_partner_id: null,
        hifz_category: "sabqi",
      }),
    ).rejects.toMatchObject({ status: 403 });

    // stale expected_updated_at rejected with 409
    const editor = makeWriteScope({ db });
    await expect(
      writeHifz(editor, {
        kind: "profile",
        student_id: S1,
        previously_memorized_paras: [1, 2],
        default_sabina_partner_id: null,
        hifz_category: "sabqi",
        expected_updated_at: "2026-04-01T00:00:00.000Z",
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  // ── Part G & H: Backup specs, putRow 42P10 fallback, corrupt row skipping, masking, rate limit, JSON parser
  it("includes hifz profile/sabina tables and archive setting namespaces in backup specs", () => {
    const sel = resolveBackupSelection(["hifz_kitab"]);
    expect(sel.tables).not.toBe("ALL");
    const tables = sel.tables as Set<string>;
    expect(tables.has("hifz_logs")).toBe(true);
    expect(tables.has("hifz_student_profiles")).toBe(true);
    expect(tables.has("hifz_weekly_sabina")).toBe(true);
    expect(tables.has("hifz_special_sabina")).toBe(true);
    expect(HIFZ_ARCHIVE_SETTING_NAMESPACES).toEqual(
      expect.arrayContaining(["hifz_profile_v1", "hifz_weekly_v1", "hifz_special_v1", "hifz"]),
    );
  });

  it("putRow uses tenant-scoped onConflict with 42P10 fallback and storedRows skips corrupt sealed rows", async () => {
    const seenConflicts: string[] = [];
    const db = {
      from: () => ({
        upsert: (_row: any, opts: { onConflict: string }) => {
          seenConflicts.push(opts.onConflict);
          return {
            select: () => ({
              maybeSingle: async () =>
                opts.onConflict.startsWith("madrasa_id,")
                  ? { data: null, error: { code: "42P10", message: "no unique constraint" } }
                  : { data: { student_id: S1 }, error: null },
            }),
          };
        },
      }),
    };
    await putRow(
      makeWriteScope({ db }),
      "profile",
      {
        student_id: S1,
        madrasa_id: TENANT,
      },
      "upsert",
    );
    expect(seenConflicts).toEqual(["madrasa_id,student_id", "student_id"]);

    const warnSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const corruptDb = {
        from: (table: string) => {
          const q: any = {
            select: () => q,
            eq: () => q,
            in: () => q,
            order: () => q,
            range: async () =>
              table === "madrasa_settings"
                ? {
                    data: [
                      {
                        setting_key: "bad-key",
                        setting_value: { iv: "00", tag: "00", data: "invalid" },
                      },
                    ],
                    error: null,
                  }
                : { data: [], error: null },
          };
          return q;
        },
      };
      const rows = await storedRows(corruptDb, TENANT, "profile");
      expect(rows).toEqual([]);
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("enforces hifz rate limiting, body-size cap (413), invalid JSON (400), partner masking, and PostgREST or() sanitization", async () => {
    // Rate limit allows maxRequests (5) then blocks 6th
    for (let i = 0; i < 5; i++) {
      expect(checkHifzRateLimit("user-rate-1", 5).allowed).toBe(true);
    }
    expect(checkHifzRateLimit("user-rate-1", 5).allowed).toBe(false);

    // Invalid JSON -> 400
    const badReq = new Request("http://localhost/api/hifz", {
      method: "POST",
      body: "{bad json",
    });
    await expect(parseHifzJsonBody(badReq)).rejects.toMatchObject({ status: 400 });

    // Oversized body -> 413
    const hugeReq = new Request("http://localhost/api/hifz", {
      method: "POST",
      body: JSON.stringify({ payload: "x".repeat(140_000) }),
    });
    await expect(parseHifzJsonBody(hugeReq)).rejects.toMatchObject({ status: 413 });

    // Partner masking preserves single-word label and masks multi-word names
    expect(maskHifzPartnerName("Partner", "শ্রোতা")).toBe("Partner");
    expect(maskHifzPartnerName("আব্দুল্লাহ আল মামুন", "শ্রোতা")).toBe("আব্দুল্লাহ আ. ম.");

    const pe = personalEvent(
      {
        id: EVENT_1,
        madrasa_id: TENANT,
        title: "সবিনা",
        start_date: "2026-04-01",
        end_date: "2026-04-03",
        duration_days: 3,
        listening_mode: "one_to_one",
        status: "ongoing",
        revision: "rev-1",
        participants: {
          reciter_group_ids: [S1],
          listener_group_ids: [S2],
          teacher_listener_ids: [],
          names: { [S1]: "আহমদ উল্লাহ", [S2]: "মুহাম্মদ হাসান" },
        },
        session_logs: [],
      } as any,
      S1,
    );
    expect(pe?.group_label).toBe("সঙ্গী: মুহাম্মদ হ.");

    // PostgREST or() sanitizer strips commas/parens/wildcards
    const sanitized = sanitizePostgrestOrInput("ali,id.eq.1,(admin)%*");
    expect(sanitized).toBe("ali id.eq.1 admin");
    expect(sanitized).not.toMatch(/[,()*%]/);

    // Certificate father masking & rate limit
    expect(maskCertificateFatherName("আব্দুর রহমান")).toBe("আব***");
    for (let i = 0; i < 20; i++) {
      expect(checkCertificateVerifyRateLimit("ip-1", 1000).allowed).toBe(true);
    }
    expect(checkCertificateVerifyRateLimit("ip-1", 1000).allowed).toBe(false);
  });

  it("blocks weekly overwrite by non-owner without edit/approve and enforces expected_revision conflict", async () => {
    const today = toDhakaDateString();
    const todayPeriod = deriveWeeklyPeriod(today);
    const existingWeekly = {
      id: "wk-1",
      madrasa_id: TENANT,
      student_id: S1,
      sabina_date: today,
      month_key: todayPeriod.month_key,
      week_number: todayPeriod.week_number,
      assigned_para_from: 1,
      assigned_para_to: 2,
      total_mistakes: 1,
      status: "completed",
      remarks: "",
      listener_student_id: S2,
      created_by: "other-teacher",
      created_at: new Date().toISOString(),
    };
    const db = {
      from: (table: string) => {
        const q: any = {
          select: () => q,
          eq: () => q,
          in: () => q,
          order: () => q,
          range: async () =>
            table === "hifz_weekly_sabina"
              ? { data: [existingWeekly], error: null }
              : { data: [], error: null },
        };
        return q;
      },
    };
    // create-only cannot overwrite existing weekly record
    const createOnly = makeWriteScope({
      db,
      roles: ["teacher"],
      permissions: ["hifz.create"],
    });
    await expect(
      writeHifz(createOnly, {
        kind: "weekly",
        student_id: S1,
        sabina_date: today,
        week_number: todayPeriod.week_number,
        month_key: todayPeriod.month_key,
        listener_student_id: S2,
        para_from: 1,
        para_to: 2,
        counts: { "1": 0, "2": 0 },
      }),
    ).rejects.toMatchObject({ status: 403 });

    // mismatched expected_revision -> 409
    existingWeekly.created_by = "actor-1";
    const editor = makeWriteScope({ db });
    await expect(
      writeHifz(editor, {
        kind: "weekly",
        student_id: S1,
        sabina_date: today,
        month_key: todayPeriod.month_key,
        week_number: todayPeriod.week_number,
        listener_student_id: S2,
        para_from: 1,
        para_to: 2,
        counts: { "1": 0, "2": 0 },
        expected_revision: "stale-rev-token",
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
});
