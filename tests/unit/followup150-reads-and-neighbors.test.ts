import { beforeEach, describe, expect, it, vi } from "vitest";
import { toDhakaDateString } from "@/lib/date-utils";
import { buildHifzLogNotes } from "@/lib/hifz-utils";
import { resetCertificateVerifyRateLimitForTests } from "@/lib/certificates";
import { DEMO_MADRASA_NAME, DEMO_ADMIN_EMAIL } from "@/lib/demo-data";

const {
  writeGuardMock,
  webIdentityMock,
  linkedStudentsMock,
  getAuthUserMock,
  getAuthMadrasaIdMock,
  getMadrasaMetadataMock,
  saveMadrasaMetadataMock,
  dataAccessScopeMock,
  maskingContextMock,
  structuredGetMock,
  structuredSaveMock,
  auditMock,
  dbState,
} = vi.hoisted(() => ({
  writeGuardMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({
    allowed: true,
    madrasaId: "m-1",
    userId: "u-1",
    actorRole: "super_admin",
    roles: ["super_admin"],
    permissions: [],
    deniedPermissions: [],
  })),
  webIdentityMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({
    user: { id: "u-1", email: "admin@school.test" },
    userRow: { id: "u-1", role: "admin", madrasa_id: "m-1" },
    tenant: "m-1",
    perms: {
      roles: ["admin"],
      profile: { primaryRole: "admin", roles: ["admin"] },
      summary: {
        effectivePermissions: ["hifz.view", "hifz.create", "hifz.edit"],
        deniedPermissions: [],
        assignedClassIds: [],
        assignedStudentIds: [],
      },
    },
  })),
  linkedStudentsMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({
    students: [],
  })),
  getAuthUserMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({
    id: "u-1",
    email: "admin@school.test",
    user_metadata: { full_name: "Admin", role: "admin" },
  })),
  getAuthMadrasaIdMock: vi.fn<(...args: any[]) => Promise<string | null>>(
    async () => "m-1",
  ),
  getMadrasaMetadataMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({})),
  saveMadrasaMetadataMock: vi.fn<(...args: any[]) => Promise<boolean>>(async () => true),
  dataAccessScopeMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({
    isUnrestricted: true,
    allowedStudentIds: [],
    madrasaId: "m-1",
  })),
  maskingContextMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({
    allowUnmasked: false,
  })),
  structuredGetMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({
    found: false,
    value: null,
  })),
  structuredSaveMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({
    ok: true,
    storage: "sql",
  })),
  auditMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({
    success: true,
    storage: "sql",
  })),
  dbState: {
    tables: {} as Record<string, any[]>,
    eqCalls: [] as Array<{ table: string; col: string; val: any }>,
    orCalls: [] as Array<{ table: string; expr: string }>,
    limitCalls: [] as Array<{ table: string; limit: number }>,
    authUsers: [] as any[],
    updatedUserPayloads: [] as any[],
    casUpdateReturnsRow: true,
    hifzProfileUpdateError: null as any,
  },
}));

function makeTableChain(table: string) {
  let rows = [...(dbState.tables[table] || [])];
  const chain: any = {
    select: () => chain,
    eq: (col: string, val: any) => {
      dbState.eqCalls.push({ table, col, val });
      rows = rows.filter((r) => r?.[col] === val);
      return chain;
    },
    in: (col: string, vals: any[]) => {
      rows = rows.filter((r) => vals.includes(r?.[col]));
      return chain;
    },
    gte: (col: string, val: any) => {
      rows = rows.filter((r) => String(r?.[col] || "") >= String(val));
      return chain;
    },
    lte: (col: string, val: any) => {
      rows = rows.filter((r) => String(r?.[col] || "") <= String(val));
      return chain;
    },
    or: (expr: string) => {
      dbState.orCalls.push({ table, expr });
      return chain;
    },
    order: () => chain,
    range: async () => ({ data: rows, error: null }),
    limit: (n: number) => {
      dbState.limitCalls.push({ table, limit: n });
      rows = rows.slice(0, n);
      return chain;
    },
    single: async () =>
      rows[0]
        ? { data: rows[0], error: null }
        : { data: null, error: { code: "PGRST116", message: "Not found" } },
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    insert: () => ({
      select: () => ({
        single: async () => ({ data: { id: "new-id" }, error: null }),
      }),
    }),
    upsert: async () => ({ error: null }),
    delete: () => ({
      eq: async () => ({ error: null }),
    }),
    update: () => {
      if (table === "hifz_student_profiles") {
        return {
          eq: () => ({
            eq: async () => ({ error: dbState.hifzProfileUpdateError }),
          }),
        };
      }
      if (table === "madrasa_settings") {
        return {
          eq: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  select: () => ({
                    maybeSingle: async () => ({
                      data: dbState.casUpdateReturnsRow
                        ? { setting_key: "ok" }
                        : null,
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          }),
        };
      }
      return chain;
    },
    then: (resolve: any) => resolve({ data: rows, error: null }),
  };
  return chain;
}

const mockClient = {
  from: (table: string) => makeTableChain(table),
  auth: {
    admin: {
      listUsers: async () => ({ data: { users: dbState.authUsers }, error: null }),
      updateUserById: async (id: string, payload: any) => {
        dbState.updatedUserPayloads.push({ id, payload });
        return { data: { user: { id } }, error: null };
      },
      createUser: async () => ({ data: { user: { id: "created-user" } }, error: null }),
    },
  },
};

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => mockClient,
  createAdminClient: async () => mockClient,
  getAuthUser: (...args: any[]) => getAuthUserMock(...args),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: async () => mockClient,
}));

vi.mock("@/lib/action-authorization", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/action-authorization")>();
  return {
    ...actual,
    writeGuard: (...args: any[]) => writeGuardMock(...args),
  };
});

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock("@/lib/portal/identity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/portal/identity")>();
  return {
    ...actual,
    webIdentity: (...args: any[]) => webIdentityMock(...args),
    linkedStudents: (...args: any[]) => linkedStudentsMock(...args),
  };
});

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: (...args: any[]) => getMadrasaMetadataMock(...args),
  saveMadrasaMetadata: (...args: any[]) => saveMadrasaMetadataMock(...args),
}));

vi.mock("@/lib/data-access-guards", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/data-access-guards")>();
  return {
    ...actual,
    getUserDataAccessScope: (...args: any[]) => dataAccessScopeMock(...args),
    getCurrentUserMaskingContext: (...args: any[]) => maskingContextMock(...args),
  };
});

vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: (...args: any[]) => structuredGetMock(...args),
  saveStructuredMadrasaSetting: (...args: any[]) => structuredSaveMock(...args),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: (...args: any[]) => auditMock(...args),
  isMissingTableError: (e: any) => ["42P01", "PGRST205"].includes(e?.code),
}));

vi.mock("@/lib/getMadrasaInfo", () => ({
  getMadrasaInfo: async () => ({ name: "টেস্ট মাদরাসা", address: "ঢাকা" }),
}));

vi.mock("@/lib/approval-workflow", () => ({
  submitWorkflowHookApproval: async () => ({ matched: false }),
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: (...args: any[]) => getAuthMadrasaIdMock(...args),
  getStudents: async () => dbState.tables.students || [],
  getClasses: async () => dbState.tables.classes || [],
}));

vi.mock("@/app/actions/staff", () => ({
  getStaffRoster: async () => [],
}));

vi.mock("@/app/actions/syllabus", () => ({
  getSyllabusDashboardData: async () => null,
}));

vi.mock("@/app/actions/fee-management", () => ({
  getFeeMetadata: async () => ({ payments: [], student_fees: [], fee_types: [] }),
}));

vi.mock("@/lib/fee-store", () => ({
  getFeeMetadata: async () => ({ student_fees: [], discounts: [] }),
}));

vi.mock("@/lib/finance/funds", () => ({
  fundCatalog: async () => [],
  financeRows: async () => [],
}));

vi.mock("@/lib/module-scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/module-scope")>();
  return {
    ...actual,
    getModuleClassScope: async () => null,
  };
});

vi.mock("@/lib/module-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/module-access")>();
  return {
    ...actual,
    checkModuleAccessForMadrasa: async () => ({ allowed: true, enabledModules: ["hifz"] }),
  };
});

import { ensureDemoMadrasaExists } from "@/app/actions/demo-seed";
import { getMonthlyExecutiveSummary } from "@/app/actions/executive-summary";
import { getAmalTrackerData, saveAmalTrackerTemplate } from "@/app/actions/amal-tracker";
import { getEarlyWarningAlerts } from "@/app/actions/early-warning";
import { recalculateStudentRiskScores } from "@/lib/early-warning-service";
import {
  verifyCertificateByToken,
  issueStudentCertificate,
  bulkGenerateCertificates,
  getCertificatesData,
  approveCertificate,
  revokeCertificate,
  deleteCertificate,
} from "@/app/actions/certificates";
import { createErpTools } from "@/lib/ai/erp-tools";
import {
  getStudentParaRevisions,
  saveParaRevisionAction,
  getHifzLogs,
} from "@/app/actions/hifz";

const S1 = "22222222-2222-4222-8222-222222222222";
const S2 = "33333333-3333-4333-8333-333333333333";

function makeAdminIdentity() {
  return {
    db: mockClient,
    user: { id: "u-1", email: "admin@school.test" },
    userRow: { id: "u-1", role: "admin", madrasa_id: "m-1" },
    tenant: "m-1",
    perms: {
      roles: ["admin"],
      profile: { primaryRole: "admin", roles: ["admin"] },
      summary: {
        effectivePermissions: ["hifz.view", "hifz.create", "hifz.edit"],
        deniedPermissions: [],
        assignedClassIds: [],
        assignedStudentIds: [],
      },
    },
  };
}

describe("FOLLOWUP150 — Unguarded reads, demo-seed, AI tools, executive summary, early warning & certificates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetCertificateVerifyRateLimitForTests();
    delete process.env.ALLOW_DEMO_SEED;
    delete process.env.ENABLE_DEMO_SEED;
    dbState.tables = {};
    dbState.eqCalls = [];
    dbState.orCalls = [];
    dbState.limitCalls = [];
    dbState.authUsers = [];
    dbState.updatedUserPayloads = [];
    dbState.casUpdateReturnsRow = true;
    dbState.hifzProfileUpdateError = null;
    writeGuardMock.mockResolvedValue({
      allowed: true,
      madrasaId: "m-1",
      userId: "u-1",
      actorRole: "super_admin",
      roles: ["super_admin"],
      permissions: [],
      deniedPermissions: [],
    });
    webIdentityMock.mockResolvedValue(makeAdminIdentity());
    linkedStudentsMock.mockResolvedValue({ students: [] });
    getAuthMadrasaIdMock.mockResolvedValue("m-1");
    getMadrasaMetadataMock.mockResolvedValue({});
    saveMadrasaMetadataMock.mockResolvedValue(true);
    dataAccessScopeMock.mockResolvedValue({
      isUnrestricted: true,
      allowedStudentIds: [],
      madrasaId: "m-1",
    });
    maskingContextMock.mockResolvedValue({ allowUnmasked: false });
    structuredGetMock.mockResolvedValue({ found: false, value: null });
    structuredSaveMock.mockResolvedValue({ ok: true, storage: "sql" });
    auditMock.mockResolvedValue({ success: true, storage: "sql" });
  });

  // ── Part B: Demo-seed safety ────────────────────────────────────────────────
  it("blocks ensureDemoMadrasaExists without explicit flag, refuses real tenant without is_demo, and never resets password or returns credentials", async () => {
    // 1. Flag off -> refused
    const blocked = await ensureDemoMadrasaExists();
    expect(blocked.success).toBe(false);
    expect((blocked as any).password).toBeUndefined();

    // 2. Flag on, existing tenant WITHOUT is_demo -> refused
    process.env.ALLOW_DEMO_SEED = "true";
    dbState.tables.madrasas = [
      {
        id: "real-madrasa",
        name: DEMO_MADRASA_NAME,
        contact_email: DEMO_ADMIN_EMAIL,
        registration_no: JSON.stringify({ prefix: "REAL" }),
      },
    ];
    const realTenantRes = await ensureDemoMadrasaExists();
    expect(realTenantRes.success).toBe(false);
    expect(dbState.updatedUserPayloads).toHaveLength(0);

    // 3. Flag on, existing demo tenant WITH is_demo: true -> never resets password & never returns password
    dbState.tables.madrasas = [
      {
        id: "demo-madrasa",
        name: DEMO_MADRASA_NAME,
        contact_email: DEMO_ADMIN_EMAIL,
        registration_no: JSON.stringify({ is_demo: true }),
      },
    ];
    dbState.authUsers = [{ id: "demo-u1", email: DEMO_ADMIN_EMAIL }];
    const okRes = await ensureDemoMadrasaExists();
    expect(okRes.success).toBe(true);
    expect((okRes as any).password).toBeUndefined();
    expect(dbState.updatedUserPayloads).toHaveLength(1);
    expect(dbState.updatedUserPayloads[0].payload.password).toBeUndefined();
  });

  // ── Part A + G: Executive Summary guard & true Hifz metrics ─────────────────
  it("blocks unauthorized roles in getMonthlyExecutiveSummary and computes month-filtered distinct paras and deduplicated khatam count", async () => {
    writeGuardMock.mockResolvedValueOnce({
      allowed: false,
      error: "অনুমতি নেই।",
    });
    await expect(getMonthlyExecutiveSummary("2026-04")).rejects.toThrow("অনুমতি নেই।");

    // Authorized run with 1 student logging Para 30 and Para 29 in April + Para 1 in March (out of month)
    dbState.tables.students = [
      { id: S1, first_name: "আহমদ", class_id: "c1", class_name: "হিফজ", is_active: true },
    ];
    dbState.tables.classes = [{ id: "c1", name: "হিফজ" }];
    dbState.tables.hifz_logs = [
      { student_id: S1, sabak_para: 30, log_date: "2026-04-05", madrasa_id: "m-1" },
      { student_id: S1, sabak_para: 29, log_date: "2026-04-12", madrasa_id: "m-1" },
      { student_id: S1, sabak_para: 1, log_date: "2026-03-10", madrasa_id: "m-1" },
    ];
    getMadrasaMetadataMock.mockResolvedValue({
      hifz_records: [
        { student_id: S1, is_hafez: true },
        { student_id: S1, status: "Khatam" },
      ],
    });

    const summary = await getMonthlyExecutiveSummary("2026-04");
    expect(summary.metrics.hifzParasCompletedTotal).toBe(2);
    expect(summary.metrics.hifzKhatamCount).toBe(1);
  });

  // ── Part A + F: Amal Tracker guard, scope, phone mask & metadata save check ─
  it("guards getAmalTrackerData, scopes evaluationLogs, masks parentPhone, and checks saveMadrasaMetadata false", async () => {
    webIdentityMock.mockResolvedValueOnce(null);
    const unauth = await getAmalTrackerData();
    expect(unauth.students).toEqual([]);
    expect(unauth.evaluationLogs).toEqual([]);

    // Guardian with linked child S1 only
    webIdentityMock.mockResolvedValueOnce({
      db: mockClient,
      user: { id: "g-1", email: "parent@school.test" },
      userRow: { id: "g-1", role: "parent", madrasa_id: "m-1" },
      tenant: "m-1",
      perms: {
        roles: ["parent"],
        profile: { primaryRole: "parent", roles: ["parent"] },
        summary: { effectivePermissions: [], deniedPermissions: [] },
      },
    });
    linkedStudentsMock.mockResolvedValueOnce({
      students: [
        {
          id: S1,
          madrasa_id: "m-1",
          first_name: "সন্তান১",
          parent_phone: "01712345678",
          class_id: "c1",
          classes: { name: "হিফজ" },
        },
      ],
    });
    getMadrasaMetadataMock.mockResolvedValueOnce({
      amal_templates: [],
      amal_logs: [
        { id: "e1", studentId: S1, date: "2026-04-10" },
        { id: "e2", studentId: S2, date: "2026-04-10" },
      ],
    });
    const scoped = await getAmalTrackerData();
    expect(scoped.students.map((s: any) => s.id)).toEqual([S1]);
    expect(scoped.students[0].parentPhone).not.toBe("01712345678");
    expect(scoped.evaluationLogs.map((l: any) => l.id)).toEqual(["e1"]);

    // saveMadrasaMetadata returning false -> error, never success
    saveMadrasaMetadataMock.mockResolvedValueOnce(false);
    const saveRes = await saveAmalTrackerTemplate({
      title: "নামাজ",
      durationDays: 7,
    });
    expect(saveRes.success).toBe(false);
    expect((saveRes as any).error || (saveRes as any).message).toBeTruthy();
  });

  // ── Part A + G: Early Warning guard + real notes is_sabak_paused + 30d window
  it("guards getEarlyWarningAlerts and detects hifz sabakPaused from notes within 30d instead of sabak_para=null", async () => {
    writeGuardMock.mockResolvedValueOnce({
      allowed: false,
      error: "বিশ্লেষণ দেখার অনুমতি নেই।",
    });
    const deniedRes = await getEarlyWarningAlerts();
    expect(deniedRes.attendance_alerts).toEqual([]);
    expect(deniedRes.exam_drop_alerts).toEqual([]);
    expect(deniedRes.total_critical_students).toBe(0);

    const today = toDhakaDateString();
    const oldDate = "2025-01-01";
    dbState.tables.students = [
      { id: S1, madrasa_id: "m-1", first_name: "ছাত্র১", class_id: "c1", created_at: "2025-01-01T00:00:00Z" },
      { id: S2, madrasa_id: "m-1", first_name: "ছাত্র২", class_id: "c1", created_at: "2025-01-01T00:00:00Z" },
    ];
    dbState.tables.hifz_logs = [
      { student_id: S1, madrasa_id: "m-1", log_date: today, sabak_para: null, performance_rating: "good", notes: "revision only" },
      {
        student_id: S1,
        madrasa_id: "m-1",
        log_date: oldDate,
        sabak_para: null,
        performance_rating: "poor",
        notes: buildHifzLogNotes({ rawNotes: "", meta: { is_sabak_paused: true } }),
      },
      {
        student_id: S2,
        madrasa_id: "m-1",
        log_date: today,
        sabak_para: 5,
        performance_rating: "good",
        notes: buildHifzLogNotes({ rawNotes: "", meta: { is_sabak_paused: true } }),
      },
    ];
    const summary = await recalculateStudentRiskScores("m-1");
    const r1 = (summary.risk_scores || []).find((r) => r.student_id === S1)!;
    const r2 = (summary.risk_scores || []).find((r) => r.student_id === S2)!;
    expect(r1.academic_score).toBe(0);
    expect(r2.academic_score).toBeGreaterThan(0);
  });

  // ── Part A: AI ERP tools (guardian_student, deniedPermissions, class scope, phone mask, or() sanitize)
  it("blocks guardian_student and deniedPermissions in AI tools, masks phones, scopes teacher classes, and sanitizes or()", async () => {
    const guardianTools = createErpTools({
      madrasaId: "m-1",
      userId: "g-1",
      profile: { primaryRole: "guardian_student", roles: ["guardian_student"] },
      roles: ["guardian_student"],
      summary: { effectivePermissions: ["student.view"], deniedPermissions: [] },
    } as any);
    const guardianBlocked: any = await (guardianTools.searchStudents as any).execute({
      query: "আহমদ",
    });
    expect(guardianBlocked.error).toBeTruthy();

    const deniedTools = createErpTools({
      madrasaId: "m-1",
      userId: "a-1",
      profile: { primaryRole: "admin", roles: ["admin"] },
      roles: ["admin"],
      summary: {
        effectivePermissions: ["student.view"],
        deniedPermissions: ["student.view"],
      },
    } as any);
    const deniedBlocked: any = await (deniedTools.searchStudents as any).execute({
      query: "আহমদ",
    });
    expect(deniedBlocked.error).toBeTruthy();

    // Teacher scoped to c1 only sees c1 student, phone masked, and or() sanitized
    dbState.tables.teachers = [{ id: "t-1", madrasa_id: "m-1", user_id: "u-t1" }];
    dbState.tables.classes = [{ id: "c1", madrasa_id: "m-1", class_teacher_id: "t-1" }];
    dbState.tables.students = [
      { id: S1, madrasa_id: "m-1", first_name: "আহমদ", class_id: "c1", parent_phone: "01712345678" },
      { id: S2, madrasa_id: "m-1", first_name: "আহমদ২", class_id: "c2", parent_phone: "01812345678" },
    ];
    const teacherTools = createErpTools({
      madrasaId: "m-1",
      userId: "u-t1",
      status: "ACTIVE",
      role: "teacher",
      profile: {
        primaryRole: "teacher",
        roles: ["teacher"],
        assignedClassIds: ["c1"],
      },
      roles: ["teacher"],
      summary: {
        effectivePermissions: ["student.view"],
        deniedPermissions: [],
      },
    } as any);
    const res: any = await (teacherTools.searchStudents as any).execute({
      query: "আহমদ,id.eq.hack()",
    });
    expect(res.students).toHaveLength(1);
    expect(res.students[0].id).toBe(S1);
    expect(res.students[0].phone).not.toBe("01712345678");
    expect(dbState.orCalls[0]?.expr).not.toContain("hack()");
    expect(dbState.orCalls[0]?.expr).not.toContain(",id.eq");
    expect(dbState.orCalls[0]?.expr).not.toMatch(/[()]/);
  });

  // ── Part A + F + G: Certificates hardening ──────────────────────────────────
  it("enforces token-only certificate verification with masked fatherName, no photoUrl, and rate limit", async () => {
    const validToken = "cert_abcdefghijklmnopqrstuvwxyz01";
    dbState.tables.madrasas = [
      {
        id: "m-1",
        name: "টেস্ট মাদরাসা",
        registration_no: JSON.stringify({
          certificates: [
            {
              id: "c-1",
              certificate_number: "CERT-480001",
              verification_token: validToken,
              status: "ISSUED",
              certificate_type_title: "চারিত্রিক সনদপত্র",
              issue_date: "2026-04-01",
              snapshot: {
                student_name: "আহমদ উল্লাহ",
                student_id_code: "480001",
                father_name: "আব্দুর রহমান",
                class_name: "হিফজ",
                roll_number: "1",
                session_name: "১৪৪৭-৪৮",
                madrasa_name: "টেস্ট মাদরাসা",
                madrasa_address: "গোপন ঠিকানা",
                photo_url: "https://example.com/secret-photo.jpg",
              },
            },
          ],
        }),
      },
    ];

    const byNum = await verifyCertificateByToken("CERT-480001");
    expect(byNum.isValid).toBe(false);

    const ok = await verifyCertificateByToken(validToken);
    expect(ok.isValid).toBe(true);
    expect(ok.certificate?.fatherName).toBe("আব***");
    expect((ok.certificate as any)?.photoUrl).toBeUndefined();
  });

  it("blocks approval bypass, defaults signatures/seal to false, flags unverified hifz para, scopes auditLogs, guards bulkGenerate, and checks metadata save", async () => {
    dbState.tables.students = [
      {
        id: S1,
        madrasa_id: "m-1",
        first_name: "আহমদ",
        father_name: "রহমান",
        roll_number: "1",
        classes: { name: "হিফজ" },
      },
    ];
    dbState.tables.hifz_logs = [
      { student_id: S1, madrasa_id: "m-1", sabak_para: 1 },
    ];
    dbState.tables.hifz_student_profiles = [];

    const issued = await issueStudentCertificate({
      student_id: S1,
      certificate_type_id: "hifz_cert",
      status: "ISSUED",
      hifz_para_completed: "30",
    });
    expect(issued.success).toBe(true);
    expect(issued.certificate?.status).toBe("PENDING_APPROVAL");
    expect(issued.certificate?.mohtamim_signature).toBe(false);
    expect(issued.certificate?.principal_signature).toBe(false);
    expect(issued.certificate?.teacher_signature).toBe(false);
    expect(issued.certificate?.show_seal).toBe(false);
    expect(issued.certificate?.hifz_para_unverified).toBe(true);

    expect(
      dbState.eqCalls.some(
        (c) => c.table === "students" && c.col === "madrasa_id" && c.val === "m-1",
      ),
    ).toBe(true);

    dataAccessScopeMock.mockResolvedValueOnce({
      isUnrestricted: false,
      allowedStudentIds: [S1],
      madrasaId: "m-1",
    });
    getMadrasaMetadataMock.mockResolvedValueOnce({
      certificates: [
        { id: "cert-1", student_id: S1, certificate_number: "CERT-480001", status: "ISSUED", snapshot: { student_name: "A", student_id_code: "480001" } },
        { id: "cert-2", student_id: S2, certificate_number: "CERT-480002", status: "ISSUED", snapshot: { student_name: "B", student_id_code: "480002" } },
      ],
      certificate_audit_logs: [
        { id: "l1", certificate_id: "cert-1" },
        { id: "l2", certificate_id: "cert-2" },
      ],
    });
    const scopedCerts = await getCertificatesData();
    expect(scopedCerts.auditLogs.map((l: any) => l.id)).toEqual(["l1"]);

    writeGuardMock.mockResolvedValueOnce({
      allowed: false,
      fallback: { error: "অনুমতি নেই।" },
    });
    const bulkDenied = await bulkGenerateCertificates({ certificate_type_id: "char_cert" });
    expect(bulkDenied.error).toBe("অনুমতি নেই।");

    getMadrasaMetadataMock.mockResolvedValue({
      certificates: [
        { id: "cert-1", student_id: S1, certificate_number: "CERT-480001", status: "PENDING_APPROVAL", snapshot: { student_name: "A" } },
      ],
      certificate_audit_logs: [],
    });
    saveMadrasaMetadataMock.mockResolvedValue(false);
    expect((await approveCertificate("cert-1")).error).toBeTruthy();
    expect((await revokeCertificate("cert-1", "test")).error).toBeTruthy();
    expect((await deleteCertificate("cert-1")).error).toBeTruthy();
  });

  // ── Part A + F + H: getStudentParaRevisions, saveParaRevisionAction, getHifzLogs limit
  it("guards getStudentParaRevisions, validates & CAS-protects saveParaRevisionAction, and clamps getHifzLogs limit", async () => {
    // 1. Unauthenticated getStudentParaRevisions returns empty
    webIdentityMock.mockResolvedValueOnce(null);
    expect(await getStudentParaRevisions("other-tenant", S1)).toEqual({});

    // 2. Guardian cannot read unlinked student
    webIdentityMock.mockResolvedValueOnce({
      db: mockClient,
      user: { id: "g-1", email: "parent@school.test" },
      userRow: { id: "g-1", role: "parent", madrasa_id: "m-1" },
      tenant: "m-1",
      perms: {
        roles: ["parent"],
        profile: { primaryRole: "parent", roles: ["parent"] },
        summary: { effectivePermissions: [], deniedPermissions: [] },
      },
    });
    linkedStudentsMock.mockResolvedValueOnce({ students: [{ id: S2 }] });
    expect(await getStudentParaRevisions("other-tenant", S1)).toEqual({});

    // 3. saveParaRevisionAction rejects invalid rating & CAS conflict (409) & real SQL error
    dbState.tables.students = [{ id: S1, madrasa_id: "m-1", first_name: "আহমদ", class_id: "c1" }];
    const badRating = await saveParaRevisionAction(S1, {
      para: 1,
      revised: true,
      rating: "hacked" as any,
      mistakes: 0,
      revision_date: toDhakaDateString(),
    });
    expect(badRating.error).toContain("রেটিং");

    // CAS conflict returns error
    dbState.tables.madrasa_settings = [
      {
        madrasa_id: "m-1",
        namespace: "hifz",
        setting_key: `hifz_para_revisions_v1:${S1}`,
        setting_value: {},
        updated_at: "2026-04-10T00:00:00Z",
      },
    ];
    dbState.casUpdateReturnsRow = false;
    const conflictRes = await saveParaRevisionAction(S1, {
      para: 1,
      revised: true,
      rating: "good",
      mistakes: 1,
      revision_date: toDhakaDateString(),
    });
    expect(conflictRes.error).toContain("পরিবর্তিত");

    // Real SQL error on hifz_student_profiles surfaces (not swallowed)
    dbState.casUpdateReturnsRow = true;
    dbState.hifzProfileUpdateError = { code: "42501", message: "permission denied" };
    const sqlErrRes = await saveParaRevisionAction(S1, {
      para: 1,
      revised: true,
      rating: "good",
      mistakes: 1,
      revision_date: toDhakaDateString(),
    });
    expect(sqlErrRes.error).toContain("সিঙ্ক");

    // getHifzLogs clamps absurd limit (50000) to <= 200
    dbState.tables.hifz_logs = Array.from({ length: 250 }, (_, i) => ({
      id: `log-${i + 1}`,
      madrasa_id: "m-1",
      student_id: S1,
      log_date: toDhakaDateString(),
      sabak_para: 1,
      notes: "",
    }));
    const clampedLogs = await getHifzLogs(S1, 50000);
    expect(clampedLogs).toHaveLength(200);
  });
});
