import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  webScopeMock,
  readHifzMock,
  summarizeHifzMock,
  getModuleClassScopeMock,
  requirePermissionMock,
  getMadrasaMetadataMock,
  saveMadrasaMetadataMock,
  writeGuardMock,
  getAuthUserMock,
  dbState,
  capturedProps,
} = vi.hoisted(() => ({
  webScopeMock: vi.fn<(...args: any[]) => Promise<any>>(),
  readHifzMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({
    hifz_profiles: [],
    hifz_logs: [],
    hifz_weekly_sabina: [],
    hifz_special_sabina: [],
  })),
  summarizeHifzMock: vi.fn<(...args: any[]) => any>(() => ({
    totalStudents: 0,
    loggedToday: 0,
  })),
  getModuleClassScopeMock: vi.fn<(...args: any[]) => Promise<any>>(async () => null),
  requirePermissionMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({
    allowed: true,
  })),
  getMadrasaMetadataMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({})),
  saveMadrasaMetadataMock: vi.fn<(...args: any[]) => Promise<boolean>>(async () => true),
  writeGuardMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({
    allowed: true,
    madrasaId: "m-1",
    userId: "u-1",
    actorRole: "super_admin",
    roles: ["super_admin"],
    permissions: [],
    deniedPermissions: [],
  })),
  getAuthUserMock: vi.fn<(...args: any[]) => Promise<any>>(async () => ({
    id: "u-1",
    email: "admin@school.test",
    user_metadata: { full_name: "Admin", role: "admin" },
  })),
  dbState: {
    tables: {} as Record<string, any[]>,
    selectCalls: [] as Array<{ table: string; columns: string }>,
  },
  capturedProps: {
    hifzWorkspace: null as any,
  },
}));

function makeDbChain(table: string) {
  let rows = [...(dbState.tables[table] || [])];
  let headCountOnly = false;
  const chain: any = {
    select: (cols: string, opts?: any) => {
      dbState.selectCalls.push({ table, columns: String(cols || "") });
      if (opts?.head) headCountOnly = true;
      return chain;
    },
    eq: (col: string, val: any) => {
      rows = rows.filter((r) => r?.[col] === val);
      return chain;
    },
    in: (col: string, vals: any[]) => {
      rows = rows.filter((r) => vals.includes(r?.[col]));
      return chain;
    },
    or: () => chain,
    order: () => chain,
    range: async () => ({ data: rows, error: null }),
    limit: (n: number) => {
      rows = rows.slice(0, n);
      return chain;
    },
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    single: async () =>
      rows[0]
        ? { data: rows[0], error: null }
        : { data: null, error: { code: "PGRST116", message: "Not found" } },
    then: (resolve: any) =>
      resolve(
        headCountOnly
          ? { data: null, count: rows.length, error: null }
          : { data: rows, error: null }
      ),
  };
  return chain;
}

const mockDb = {
  from: (table: string) => makeDbChain(table),
};

vi.mock("@/lib/hifz/access", () => ({
  webScope: (...args: any[]) => webScopeMock(...args),
}));

vi.mock("@/lib/hifz/read", () => ({
  readHifz: (...args: any[]) => readHifzMock(...args),
  summarizeHifz: (...args: any[]) => summarizeHifzMock(...args),
}));

vi.mock("@/lib/module-scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/module-scope")>();
  return {
    ...actual,
    getModuleClassScope: (...args: any[]) => getModuleClassScopeMock(...args),
  };
});

vi.mock("@/lib/permissions-server", () => ({
  requirePermission: (...args: any[]) => requirePermissionMock(...args),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: (...args: any[]) => getMadrasaMetadataMock(...args),
  saveMadrasaMetadata: (...args: any[]) => saveMadrasaMetadataMock(...args),
}));

vi.mock("@/app/dashboard/hifz/AdminHifzWorkspaceClient", () => ({
  default: (props: any) => {
    capturedProps.hifzWorkspace = props;
    return null;
  },
}));

vi.mock("@/components/common/ModuleIntro", () => ({
  default: () => null,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => mockDb,
  createAdminClient: async () => mockDb,
  getAuthUser: (...args: any[]) => getAuthUserMock(...args),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: async () => mockDb,
}));

vi.mock("@/lib/action-authorization", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/action-authorization")>();
  return {
    ...actual,
    writeGuard: (...args: any[]) => writeGuardMock(...args),
  };
});

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: async () => "m-1",
}));

vi.mock("@/lib/getMadrasaInfo", () => ({
  getMadrasaInfo: async () => ({ name: "টেস্ট মাদরাসা", address: "ঢাকা" }),
}));

vi.mock("@/lib/approval-workflow", () => ({
  submitWorkflowHookApproval: async () => ({ matched: false }),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: async () => ({ success: true }),
  fetchCanonicalAuditLogsAndCount: async () => ({ logs: [], totalCount: 0 }),
  isMissingTableError: (e: any) => ["42P01", "PGRST205"].includes(e?.code),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

import HifzPage from "@/app/dashboard/hifz/page";
import { createErpTools } from "@/lib/ai/erp-tools";
import { issueStudentCertificate } from "@/app/actions/certificates";
import { getBackupOverviewStats } from "@/app/actions/backup";

function extractHifzClientProps(el: any): any {
  const children = Array.isArray(el?.props?.children)
    ? el.props.children
    : [el?.props?.children];
  const clientEl = children.find((c: any) => c && c.props && "seed" in c.props);
  return clientEl?.props;
}

describe("FOLLOWUP150b — Live schema column alignment regressions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbState.tables = {};
    dbState.selectCalls = [];
    capturedProps.hifzWorkspace = null;
    getModuleClassScopeMock.mockResolvedValue(null);
    getMadrasaMetadataMock.mockResolvedValue({});
    saveMadrasaMetadataMock.mockResolvedValue(true);
    webScopeMock.mockResolvedValue({
      db: mockDb,
      tenant: "m-1",
      actor: "u-1",
      teacherId: null,
      roster: [],
      legacy: {},
    });
  });

  it("HifzPage never selects nonexistent classes/teachers columns, loads class_teachers from metadata, and is fail-soft on metadata failure", async () => {
    dbState.tables.classes = [
      { id: "cls-hifz", madrasa_id: "m-1", name: "হিফজ বিভাগ" },
      { id: "cls-kitab", madrasa_id: "m-1", name: "মীযান" },
    ];
    dbState.tables.teachers = [
      { id: "t-assigned", madrasa_id: "m-1", first_name: "মাওলানা", last_name: "আহমদ", designation: "সহকারী শিক্ষক" },
      { id: "t-hifz-desig", madrasa_id: "m-1", first_name: "হাফেজ", last_name: "বিল্লাল", designation: "হিফজ শিক্ষক" },
      { id: "t-other", madrasa_id: "m-1", first_name: "মুফতি", last_name: "করিম", designation: "কিতাব শিক্ষক" },
    ];
    dbState.tables.teacher_subjects = [];
    dbState.tables.routines = [];

    getModuleClassScopeMock.mockResolvedValueOnce(["cls-hifz"]);
    getMadrasaMetadataMock.mockResolvedValueOnce({
      class_teachers: {
        "cls-hifz": { teacher_id: "t-assigned", teacher_name: "মাওলানা আহমদ" },
        "cls-kitab": { teacher_id: "t-other", teacher_name: "মুফতি করিম" },
      },
    });

    const el = await HifzPage({});
    const clientProps = extractHifzClientProps(el);

    const classesSelect = dbState.selectCalls.find((c) => c.table === "classes");
    const teachersSelect = dbState.selectCalls.find((c) => c.table === "teachers");

    expect(classesSelect?.columns).toBe("id,name");
    expect(classesSelect?.columns).not.toContain("class_teacher_id");
    expect(classesSelect?.columns).not.toContain("in_charge_teacher_id");

    expect(teachersSelect?.columns).toBe("id,first_name,last_name,designation");
    expect(teachersSelect?.columns).not.toContain("department");

    // t-assigned comes from metadata class_teachers for cls-hifz; t-hifz-desig comes from designation; t-other is excluded
    expect(clientProps.seed.teachers.map((t: any) => t.id).sort()).toEqual([
      "t-assigned",
      "t-hifz-desig",
    ]);

    // Fail-soft: metadata rejection does not crash HifzPage
    dbState.selectCalls = [];
    getModuleClassScopeMock.mockResolvedValueOnce(["cls-hifz"]);
    getMadrasaMetadataMock.mockRejectedValueOnce(new Error("metadata unavailable"));

    const failSoftEl = await HifzPage({});
    const failSoftProps = extractHifzClientProps(failSoftEl);
    expect(failSoftProps.seed.teachers.map((t: any) => t.id)).toEqual(["t-hifz-desig"]);
  });

  it("AI erp-tools resolves teacher class scope from metadata class_teachers without querying nonexistent classes columns and fails closed on error", async () => {
    dbState.tables.users = [{ id: "u-t1", madrasa_id: "m-1", teacher_id: "t-1", email: "t1@school.test" }];
    dbState.tables.teachers = [{ id: "t-1", madrasa_id: "m-1", auth_user_id: "u-t1", email: "t1@school.test" }];
    dbState.tables.teacher_subjects = [];
    dbState.tables.routines = [];
    dbState.tables.students = [
      { id: "s-1", madrasa_id: "m-1", first_name: "আহমদ", class_id: "c-1", parent_phone: "01712345678" },
      { id: "s-2", madrasa_id: "m-1", first_name: "আহমদ২", class_id: "c-2", parent_phone: "01812345678" },
    ];

    getMadrasaMetadataMock.mockResolvedValueOnce({
      class_teachers: {
        "c-1": { teacher_id: "t-1" },
      },
    });

    const teacherTools = createErpTools({
      madrasaId: "m-1",
      userId: "u-t1",
      status: "ACTIVE",
      role: "teacher",
      roles: ["teacher"],
      profile: { primaryRole: "teacher", roles: ["teacher"], assignedClassIds: [] },
      summary: { effectivePermissions: ["student.view"], deniedPermissions: [] },
    } as any);

    const res: any = await (teacherTools.searchStudents as any).execute({ query: "আহমদ" });
    expect(res.students.map((s: any) => s.id)).toEqual(["s-1"]);

    // Never queried classes.class_teacher_id or classes.in_charge_teacher_id
    expect(
      dbState.selectCalls.some(
        (c) =>
          c.table === "classes" &&
          (c.columns.includes("class_teacher_id") || c.columns.includes("in_charge_teacher_id"))
      )
    ).toBe(false);

    // Fail-closed: if metadata fails and teacher has no other assignments, returns 0 students (never all students)
    getMadrasaMetadataMock.mockRejectedValueOnce(new Error("metadata down"));
    const failClosedRes: any = await (teacherTools.searchStudents as any).execute({ query: "আহমদ" });
    expect(failClosedRes.students).toEqual([]);
  });

  it("certificates and backup queries select real hifz_student_profiles columns instead of nonexistent columns", async () => {
    dbState.tables.students = [
      {
        id: "s-khatmi",
        madrasa_id: "m-1",
        first_name: "হাফেজ",
        last_name: "সাঈদ",
        father_name: "আব্দুল্লাহ",
        roll_number: "1",
        classes: { name: "হিফজ" },
      },
    ];
    dbState.tables.hifz_logs = [];
    dbState.tables.hifz_student_profiles = [
      {
        student_id: "s-khatmi",
        madrasa_id: "m-1",
        previously_memorized_paras: [1, 2, 3],
        current_khatam_paras_done: [],
        total_khatams_completed: 1,
        hifz_category: "khatmi",
      },
    ];

    const issued = await issueStudentCertificate({
      student_id: "s-khatmi",
      certificate_type_id: "hifz_cert",
      hifz_para_completed: "30",
    });
    expect(issued.success).toBe(true);
    expect(issued.certificate?.hifz_para_unverified).toBeFalsy();

    const certProfileSelect = dbState.selectCalls.find(
      (c) => c.table === "hifz_student_profiles"
    );
    const certProfileCols = String(certProfileSelect?.columns || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    expect(certProfileCols).toEqual([
      "previously_memorized_paras",
      "current_khatam_paras_done",
      "total_khatams_completed",
      "hifz_category",
    ]);
    expect(certProfileCols).not.toContain("completed_paras");
    expect(certProfileCols).not.toContain("memorized_paras");
    expect(certProfileCols).not.toContain("total_paras");

    // Backup overview stats uses student_id (not nonexistent id) on hifz_student_profiles
    dbState.selectCalls = [];
    await getBackupOverviewStats();
    const backupProfileSelect = dbState.selectCalls.find(
      (c) => c.table === "hifz_student_profiles"
    );
    expect(backupProfileSelect?.columns).toBe("student_id");
  });
});
