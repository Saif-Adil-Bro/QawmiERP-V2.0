import { describe, it, expect, vi, beforeEach } from "vitest";
import { MODULE_POLICIES, PORTAL_ROLES } from "@/lib/action-authorization";
import {
  mobileUsersBeforeWrite,
  validateMobileCustomRoleCreate,
  presentMobileStaffRow,
  mobileStaffBeforeUpdate,
  mobileLeavesBeforeUpdate,
  postgrestIlikePattern,
} from "@/lib/mobile-hr-guard";
import {
  evaluatePermissionAndStepUp,
  type ServerPermissionContext,
} from "@/lib/permissions-server";
import { DEFAULT_SYSTEM_ROLES, calculateEffectivePermissions } from "@/lib/permissions";
import type { MobileAuthContext } from "@/lib/mobile-api";

// ── Shared Mutable Test Harness State ────────────────────────────────────────

type TestHarness = {
  madrasaId: string;
  authUser: { id: string; email: string; user_metadata?: Record<string, any> } | null;
  users: Array<Record<string, any>>;
  teachers: Array<Record<string, any>>;
  students: Array<Record<string, any>>;
  teacher_attendance: Array<Record<string, any>>;
  teacher_subjects: Array<Record<string, any>>;
  expenses: Array<Record<string, any>>;
  madrasas: Array<Record<string, any>>;
  madrasa_module_access_error: { code?: string; message: string } | null;
  meta: Record<string, any>;
  securityStore: Record<string, any>;
  saveMetaReturns: boolean;
  stepUpTokenValid: boolean;
  deletedAuthUserIds: string[];
  deletedTeacherFilters: Array<Record<string, any>>;
  glSalaryPaymentCalls: Array<Record<string, any>>;
  rpcResponses: Record<string, { data: any; error: any }>;
  jsonStoreRev: number;
};

const harness: { current: TestHarness } = {
  current: makeDefaultHarness(),
};

function makeDefaultHarness(): TestHarness {
  return {
    madrasaId: "madrasa-1",
    authUser: { id: "u-admin", email: "admin@test.com" },
    users: [
      {
        id: "u-super",
        madrasa_id: "madrasa-1",
        role: "super_admin",
        full_name: "Super Admin",
        email: "super@test.com",
        phone: "01700000001",
      },
      {
        id: "u-admin",
        madrasa_id: "madrasa-1",
        role: "admin",
        full_name: "Admin One",
        email: "admin@test.com",
        phone: "01700000002",
      },
      {
        id: "u-editor",
        madrasa_id: "madrasa-1",
        role: "office_staff",
        full_name: "User Editor",
        email: "editor@test.com",
        phone: "01700000003",
      },
      {
        id: "u-teacher",
        madrasa_id: "madrasa-1",
        role: "teacher",
        full_name: "Teacher One",
        email: "teacher@test.com",
        phone: "01700000004",
        teacher_id: "stf-1",
      },
      {
        id: "u-guardian",
        madrasa_id: "madrasa-1",
        role: "parent",
        full_name: "Abdur Rahim",
        email: "parent@test.com",
        phone: "01700000005",
      },
    ],
    teachers: [
      {
        id: "t-tenant1",
        madrasa_id: "madrasa-1",
        first_name: "Maulana",
        last_name: "Karim",
        phone: "01711111111",
        email: "karim@test.com",
        designation: "Ustad",
        auth_user_id: null,
        photo_url: null,
      },
      {
        id: "t-tenant2",
        madrasa_id: "madrasa-2",
        first_name: "Other",
        last_name: "Madrasa",
        phone: "01722222222",
        email: "other@test.com",
        designation: "Ustad",
        auth_user_id: null,
        photo_url: null,
      },
    ],
    students: [
      {
        id: "stu-other",
        madrasa_id: "madrasa-1",
        first_name: "Abdur",
        last_name: "Rahim",
        roll_number: "1",
        created_at: "2026-01-01T00:00:00Z",
      },
    ],
    teacher_attendance: [],
    teacher_subjects: [],
    expenses: [],
    madrasas: [],
    madrasa_module_access_error: null,
    meta: {
      staff_members: [],
      staff_leave_requests: [],
      staff_salary_records: [],
      staff_settings: {
        id_prefix: "STF",
        id_card_validity_years: 2,
      },
    },
    securityStore: {
      custom_roles: [],
      user_security_profiles: {
        "u-editor": {
          userId: "u-editor",
          madrasaId: "madrasa-1",
          primaryRole: "office_staff",
          roles: ["office_staff"],
          status: "ACTIVE",
          directPermissions: ["user.edit", "user.view"],
          deniedPermissions: [],
          temporaryPermissions: [],
        },
        "u-teacher": {
          userId: "u-teacher",
          madrasaId: "madrasa-1",
          primaryRole: "teacher",
          roles: ["teacher"],
          status: "ACTIVE",
          directPermissions: ["role.assign", "finance.view"],
          deniedPermissions: [],
          temporaryPermissions: [],
        },
      },
      security_audit_logs: [],
    },
    saveMetaReturns: true,
    stepUpTokenValid: true,
    deletedAuthUserIds: [],
    deletedTeacherFilters: [],
    glSalaryPaymentCalls: [],
    rpcResponses: {},
    jsonStoreRev: 1,
  };
}

function createFakeDb() {
  function queryTable(table: string) {
    const eqFilters: Array<{ col: string; val: any }> = [];
    const inFilters: Array<{ col: string; vals: any[] }> = [];
    let pendingUpdate: Record<string, any> | null = null;
    let pendingInsert: any = null;
    let pendingDelete = false;
    let limitN: number | null = null;

    const matches = (row: Record<string, any>) => {
      for (const f of eqFilters) {
        if (row[f.col] !== f.val) return false;
      }
      for (const f of inFilters) {
        if (!f.vals.includes(row[f.col])) return false;
      }
      return true;
    };

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      const st = harness.current;

      if (table === "madrasa_module_access") {
        if (st.madrasa_module_access_error) {
          return { data: null, error: st.madrasa_module_access_error };
        }
        return { data: [], error: null };
      }

      const rows: Array<Record<string, any>> = (st as any)[table] || [];

      if (pendingInsert) {
        const list = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        const inserted = list.map((item, idx) => {
          const row = { id: item.id || `${table}-ins-${idx + 1}`, ...item };
          rows.push(row);
          return row;
        });
        return mode === "many"
          ? { data: inserted, error: null }
          : { data: inserted[0] ?? null, error: null };
      }

      if (pendingUpdate) {
        const matched = rows.filter(matches);
        for (const row of matched) {
          Object.assign(row, pendingUpdate);
        }
        const out = limitN !== null ? matched.slice(0, limitN) : matched;
        return mode === "many"
          ? { data: out, error: null }
          : { data: out[0] ?? null, error: null };
      }

      if (pendingDelete) {
        if (table === "teachers") {
          st.deletedTeacherFilters.push(
            Object.fromEntries(eqFilters.map((f) => [f.col, f.val]))
          );
        }
        const removed: Array<Record<string, any>> = [];
        for (let i = rows.length - 1; i >= 0; i--) {
          if (matches(rows[i])) {
            removed.push(rows[i]);
            rows.splice(i, 1);
          }
        }
        return mode === "many"
          ? { data: removed, error: null }
          : { data: removed[0] ?? null, error: null };
      }

      const matched = rows.filter(matches);
      const out = limitN !== null ? matched.slice(0, limitN) : matched;
      return mode === "many"
        ? { data: out, error: null }
        : { data: out[0] ?? null, error: null };
    };

    const builder: any = {
      select: () => builder,
      insert: (payload: any) => {
        pendingInsert = payload;
        return builder;
      },
      update: (payload: any) => {
        pendingUpdate = payload;
        return builder;
      },
      delete: () => {
        pendingDelete = true;
        return builder;
      },
      eq: (col: string, val: any) => {
        eqFilters.push({ col, val });
        return builder;
      },
      in: (col: string, vals: any[]) => {
        inFilters.push({ col, vals });
        return builder;
      },
      order: () => builder,
      limit: (n: number) => {
        limitN = n;
        return builder;
      },
      single: () => run("single"),
      maybeSingle: () => run("maybeSingle"),
      then: (res: any, rej: any) => run("many").then(res, rej),
    };
    return builder;
  }

  return {
    from: (table: string) => queryTable(table),
    rpc: vi.fn(async (name: string) => {
      return harness.current.rpcResponses[name] ?? { data: null, error: null };
    }),
    auth: {
      admin: {
        deleteUser: vi.fn(async (uid: string) => {
          harness.current.deletedAuthUserIds.push(uid);
          return { data: {}, error: null };
        }),
        createUser: vi.fn(async () => ({
          data: { user: { id: "new-auth-uid" } },
          error: null,
        })),
        updateUserById: vi.fn(async () => ({ data: {}, error: null })),
      },
    },
  };
}

const fakeDb = createFakeDb();

// ── Module Mocks ─────────────────────────────────────────────────────────────

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: (fn: any) => fn,
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: () => (harness.current.stepUpTokenValid ? { value: "valid-step-up" } : undefined),
  })),
  headers: vi.fn(async () => ({
    get: () => (harness.current.stepUpTokenValid ? "valid-step-up" : null),
  })),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => fakeDb),
  createAdminClient: vi.fn(async () => fakeDb),
  getAuthUser: vi.fn(async () => harness.current.authUser),
  getWebAppSession: vi.fn(async () => {
    const u = harness.current.authUser;
    if (!u) return null;
    const row = harness.current.users.find((r) => r.id === u.id);
    return {
      user: u,
      session: {
        madrasa_id: row?.madrasa_id || harness.current.madrasaId,
        role: row?.role || "staff",
      },
    };
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(async () => fakeDb),
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: vi.fn(async () => harness.current.madrasaId),
}));

vi.mock("@/lib/platform-admin-server", () => ({
  checkMadrasaPlatformAccess: vi.fn(async () => ({ allowed: true })),
  isUserPlatformAdmin: vi.fn(async () => false),
}));

vi.mock("@/lib/step-up-auth", () => ({
  STEP_UP_COOKIE_NAME: "madrasa_step_up",
  STEP_UP_HEADER_NAME: "x-step-up-token",
  getTenantStepUpPolicy: vi.fn(async () => ({
    enabled: true,
    enforcedRiskLevels: ["CRITICAL"],
    graceWindowMinutes: 15,
  })),
  verifyStepUpToken: vi.fn(async (token: string | null) => ({
    valid: Boolean(token && harness.current.stepUpTokenValid),
    reason: harness.current.stepUpTokenValid ? undefined : "INVALID_TOKEN",
  })),
}));

vi.mock("@/lib/madrasa-store", () => ({
  getRequestJsonStoreRevision: vi.fn(() => harness.current.jsonStoreRev),
  readJsonStore: vi.fn(async (_madrasaId: string, scope: string) => {
    if (scope === "security") return structuredClone(harness.current.securityStore);
    return structuredClone(harness.current.meta);
  }),
  writeJsonStore: vi.fn(async (_madrasaId: string, scope: string, next: any) => {
    harness.current.jsonStoreRev += 1;
    if (scope === "security") {
      harness.current.securityStore = structuredClone(next);
      return true;
    }
    if (!harness.current.saveMetaReturns) return false;
    harness.current.meta = structuredClone(next);
    return true;
  }),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async () => structuredClone(harness.current.meta)),
  saveMadrasaMetadata: vi.fn(async (_madrasaId: string, next: any) => {
    if (!harness.current.saveMetaReturns) return false;
    harness.current.meta = structuredClone(next);
    return true;
  }),
  invalidateMadrasaMetadataCache: vi.fn(),
  hydrateStudentWithMetadata: vi.fn((s: any) => s),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async () => {}),
}));

vi.mock("@/lib/finance/double-entry-server", () => ({
  postGlForSalaryPayment: vi.fn(async (payload: any) => {
    harness.current.glSalaryPaymentCalls.push(payload);
    return { ok: true };
  }),
  postGlForSalaryAccrual: vi.fn(async () => ({ ok: true })),
  reverseGlForSource: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/lib/staff-leaves-store", () => ({
  listStructuredStaffLeaves: vi.fn(async (_madrasaId: string, fallback: any[]) => ({
    leaves: structuredClone(fallback || []),
    source: "metadata",
  })),
  saveStructuredStaffLeave: vi.fn(async () => true),
}));

vi.mock("@/lib/student-auth", () => ({
  findStudentByIdentifier: vi.fn(async () => null),
}));

vi.mock("@/lib/madrasa-prefix-server", () => ({
  getDisplayMadrasaPrefixById: vi.fn(async () => "MAD"),
  getMadrasaShowStudentIdPrefixById: vi.fn(async () => true),
}));

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeMobileCtx(overrides: Partial<MobileAuthContext> = {}): MobileAuthContext {
  const role = overrides.role || "admin";
  const roles = overrides.roles || [role];
  const permissions = overrides.permissions || ["user.view", "user.edit", "role.assign"];
  const profile: ServerPermissionContext["profile"] = {
    userId: overrides.userId || "u-admin",
    madrasaId: overrides.madrasaId || "madrasa-1",
    fullName: "Admin One",
    email: overrides.email || "admin@test.com",
    primaryRole: role,
    roles,
    status: "ACTIVE",
    directPermissions: permissions,
    deniedPermissions: [],
    temporaryPermissions: [],
    dataScopeOverrides: {},
  };
  const summary = calculateEffectivePermissions(profile, DEFAULT_SYSTEM_ROLES);
  return {
    userId: "u-admin",
    email: "admin@test.com",
    madrasaId: "madrasa-1",
    role,
    roles,
    permissions,
    isPortalUser: false,
    user: { id: profile.userId, email: profile.email },
    userRow: { id: "u-admin", role, full_name: "Admin One", madrasa_id: "madrasa-1" },
    permCtx: {
      userId: profile.userId,
      madrasaId: profile.madrasaId,
      role,
      roles,
      status: "ACTIVE",
      summary,
      profile,
      allRoles: DEFAULT_SYSTEM_ROLES,
    },
    ...overrides,
  };
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("FOLLOWUP148 — HR, Teachers, Users, Roles & Permissions Hardening", () => {
  beforeEach(() => {
    harness.current = makeDefaultHarness();
    fakeDb.rpc.mockClear();
    fakeDb.auth.admin.deleteUser.mockClear();
  });

  // 1. user.edit-only escalation denied
  it("1. user.edit-only actor cannot change user role via updateUserAccount or assignUserSecurityProfile", async () => {
    harness.current.authUser = { id: "u-editor", email: "editor@test.com" };

    const { updateUserAccount } = await import("@/app/actions/users");
    const fd = new FormData();
    fd.set("user_id", "u-teacher");
    fd.set("full_name", "Teacher One");
    fd.set("role", "admin");

    const updRes = await updateUserAccount(null, fd);
    expect(updRes.error).toBeTruthy();
    expect(harness.current.users.find((u) => u.id === "u-teacher")?.role).toBe("teacher");

    const { assignUserSecurityProfile } = await import("@/app/actions/permissions");
    const secRes = await assignUserSecurityProfile("u-teacher", {
      primaryRole: "admin",
      roles: ["admin"],
    });
    expect(secRes.error).toBeTruthy();
  });

  // 2. Self-escalation denied
  it("2. assignUserSecurityProfile denies self-assignment even for super_admin", async () => {
    harness.current.authUser = { id: "u-super", email: "super@test.com" };
    const { assignUserSecurityProfile } = await import("@/app/actions/permissions");

    const res = await assignUserSecurityProfile("u-super", {
      primaryRole: "super_admin",
      roles: ["super_admin"],
    });
    expect(res.error).toBeTruthy();
    expect(res.error).toContain("নিজের");
  });

  // 3. Custom role system-id / unknown perm / exceeding actor subset denied
  it("3. createCustomRole blocks system role ID, unknown permission ID, and permissions outside actor subset", async () => {
    harness.current.authUser = { id: "u-admin", email: "admin@test.com" };
    // Restrict u-admin override so we know exact actor perms (not super_admin)
    harness.current.securityStore.user_security_profiles["u-admin"] = {
      userId: "u-admin",
      madrasaId: "madrasa-1",
      primaryRole: "admin",
      roles: ["admin"],
      status: "ACTIVE",
      directPermissions: ["role.create"],
      deniedPermissions: ["system.settings.edit"],
      temporaryPermissions: [],
    };
    harness.current.jsonStoreRev += 1;

    const { createCustomRole } = await import("@/app/actions/permissions");

    // 3a. System role ID forbidden
    const sysRes = await createCustomRole({
      id: "super_admin",
      name: "Spoofed Super",
      description: "test",
      permissions: ["student.view"],
    });
    expect(sysRes.error).toBeTruthy();

    // 3b. Unknown permission ID forbidden
    const unknownRes = await createCustomRole({
      name: "Bad Perm Role",
      description: "test",
      permissions: ["nonexistent.hack.perm"],
    });
    expect(unknownRes.error).toBeTruthy();

    // 3c. Permission actor does NOT possess (denied to actor) forbidden
    const excessRes = await createCustomRole({
      name: "Excess Role",
      description: "test",
      permissions: ["system.settings.edit"],
    });
    expect(excessRes.error).toBeTruthy();
  });

  // 4. Demotion clears/syncs security override
  it("4. updateUserAccount demotion syncs primaryRole/roles and clears direct/temporary overrides in user_security_profiles", async () => {
    harness.current.authUser = { id: "u-super", email: "super@test.com" };
    const { updateUserAccount } = await import("@/app/actions/users");

    const fd = new FormData();
    fd.set("user_id", "u-teacher");
    fd.set("full_name", "Teacher One");
    fd.set("role", "office_staff");

    const res = await updateUserAccount(null, fd);
    expect(res.success).toBe(true);
    expect(harness.current.users.find((u) => u.id === "u-teacher")?.role).toBe("office_staff");

    const override = harness.current.securityStore.user_security_profiles["u-teacher"];
    expect(override.primaryRole).toBe("office_staff");
    expect(override.roles).toEqual(["office_staff"]);
    expect(override.directPermissions).toEqual([]);
    expect(override.temporaryPermissions).toEqual([]);
  });

  // 5. Mobile users beforeWrite blocks mass assignment & super_admin escalation
  it("5. mobileUsersBeforeWrite rejects is_platform_admin, student_id, teacher_id, branch_id, and non-super_admin super_admin grant", async () => {
    const adminCtx = makeMobileCtx({ role: "admin", roles: ["admin"] });

    for (const forbidden of [
      { is_platform_admin: true },
      { student_id: "stu-1" },
      { teacher_id: "t-1" },
      { branch_id: "b-2" },
    ]) {
      const resp = await mobileUsersBeforeWrite({
        db: fakeDb as any,
        tenant: "madrasa-1",
        actor: "u-admin",
        ctx: adminCtx,
        id: "u-teacher",
        operation: "update",
        payload: { ...forbidden },
      });
      expect(resp).toBeDefined();
      expect(resp!.status).toBe(403);
    }

    // Non-super_admin trying to promote to super_admin
    const escResp = await mobileUsersBeforeWrite({
      db: fakeDb as any,
      tenant: "madrasa-1",
      actor: "u-admin",
      ctx: adminCtx,
      id: "u-teacher",
      operation: "update",
      payload: { role: "super_admin" },
    });
    expect(escResp).toBeDefined();
    expect(escResp!.status).toBe(403);
  });

  // 6. Mobile roles validation blocks system ID, duplicate ID, and excess permissions
  it("6. validateMobileCustomRoleCreate rejects system ID, duplicate ID, and permissions outside actor subset", () => {
    const ctx = makeMobileCtx({
      role: "admin",
      roles: ["admin"],
      permissions: ["student.view", "role.create"],
    });

    const r1 = validateMobileCustomRoleCreate(
      { id: "admin", name: "Fake Admin", permissions: ["student.view"] },
      [],
      ctx
    );
    expect(r1.ok).toBe(false);

    const r2 = validateMobileCustomRoleCreate(
      { id: "custom_existing", name: "Dup", permissions: ["student.view"] },
      [{ id: "custom_existing", name: "Existing" }],
      ctx
    );
    expect(r2.ok).toBe(false);

    const r3 = validateMobileCustomRoleCreate(
      { name: "Excess", permissions: ["finance.delete"] },
      [],
      ctx
    );
    expect(r3.ok).toBe(false);
  });

  // 7. Mobile staff salary/NID hidden & sensitive PATCH fields blocked
  it("7. presentMobileStaffRow strips salary/NID/token for non-payroll viewers, and mobileStaffBeforeUpdate rejects salary/status/auth PATCH", async () => {
    const nonPayrollCtx = makeMobileCtx({
      role: "office_staff",
      roles: ["office_staff"],
      permissions: ["staff.view"],
    });

    const presented = presentMobileStaffRow(
      {
        id: "stf-1",
        personal: { first_name: "Karim", nid_number: "1234567890" },
        salary: { basic_salary: 25000, net_salary: 25000, bank_account_no: "99999" },
        id_card: { card_number: "CARD-1", verification_token: "secret-tok" },
        auth_user_id: "u-teacher",
        employment: { status: "ACTIVE" },
      },
      nonPayrollCtx
    );
    expect(presented.salary).toBeUndefined();
    expect(presented.salary_hidden).toBe(true);
    expect(presented.personal.nid_number).toBeUndefined();
    expect(presented.id_card.verification_token).toBeUndefined();
    expect(presented.auth_user_id).toBeUndefined();

    for (const badBody of [
      { salary: { basic_salary: 99999 } },
      { status: "TERMINATED" },
      { auth_user_id: "u-super" },
      { employment: { status: "INACTIVE" } },
      { personal: { nid_number: "000" } },
    ]) {
      const res = await mobileStaffBeforeUpdate({ body: badBody });
      expect(res.error).toBeDefined();
      expect(res.error!.status).toBe(403);
    }
  });

  // 8. Guardian accessing users denied
  it("8. Guardian/portal role is denied getMadrasaUsers and explicitly blocked in MODULE_POLICIES.users", async () => {
    expect(MODULE_POLICIES.users.denyRoles).toEqual(expect.arrayContaining(PORTAL_ROLES));

    harness.current.authUser = { id: "u-guardian", email: "parent@test.com" };
    const { getMadrasaUsers } = await import("@/app/actions/users");
    const res = await getMadrasaUsers();
    expect(res.error).toBeTruthy();
    expect(res.users).toEqual([]);
  });

  // 9. Teacher calling createTeacher denied
  it("9. Teacher role is excluded from MODULE_POLICIES.teachers and denied createTeacher", async () => {
    expect(MODULE_POLICIES.teachers.roles).not.toContain("teacher");
    expect(MODULE_POLICIES.teachers.roles).not.toContain("hifz_teacher");

    harness.current.authUser = { id: "u-teacher", email: "teacher@test.com" };
    const { createTeacher } = await import("@/app/actions/teachers");
    const fd = new FormData();
    fd.set("first_name", "New");
    fd.set("last_name", "Teacher");
    const res = await createTeacher(null, fd);
    expect((res as any).error).toBeTruthy();
  });

  // 10. Cross-tenant teacher read/update denied
  it("10. Cross-tenant getTeacher returns null and updateTeacher fails with error when teacher belongs to another madrasa", async () => {
    harness.current.authUser = { id: "u-admin", email: "admin@test.com" };
    const { getTeacher, updateTeacher } = await import("@/app/actions/teachers");

    const other = await getTeacher("t-tenant2");
    expect(other).toBeNull();

    const fd = new FormData();
    fd.set("id", "t-tenant2");
    fd.set("first_name", "Hijacked");
    fd.set("last_name", "Name");
    const updRes = await updateTeacher(null, fd);
    expect((updRes as any).error).toContain("প্রতিষ্ঠানের");
    expect(harness.current.teachers.find((t) => t.id === "t-tenant2")?.first_name).toBe("Other");
  });

  // 11. Staff delete disables/deletes linked login and never deletes teachers by email
  it("11. deleteStaffMember deletes linked users + auth login and deletes teachers strictly by ID + madrasa_id (never email)", async () => {
    harness.current.authUser = { id: "u-admin", email: "admin@test.com" };
    harness.current.meta.staff_members = [
      {
        id: "stf-1",
        madrasa_id: "madrasa-1",
        staff_id_code: "STF-260001",
        auth_user_id: "u-teacher",
        personal: { first_name: "Teacher", last_name: "One", full_name_bn: "শিক্ষক" },
        contact: { email: "teacher@test.com", phone: "01700000004" },
        employment: { status: "ACTIVE", designation: "Ustad", department_name: "Kitab" },
        salary: { basic_salary: 15000, net_salary: 15000 },
        leave_balance: { casual_total: 10, casual_used: 0, sick_total: 10, sick_used: 0, annual_total: 15, annual_used: 0 },
      },
    ];

    const { deleteStaffMember } = await import("@/app/actions/staff");
    const res = await deleteStaffMember("stf-1");
    expect((res as any).success).toBe(true);
    expect(harness.current.deletedAuthUserIds).toContain("u-teacher");
    expect(harness.current.users.find((u) => u.id === "u-teacher")).toBeUndefined();
    // Verify no teachers delete used email filter
    for (const f of harness.current.deletedTeacherFilters) {
      expect(f.email).toBeUndefined();
      expect(f.madrasa_id).toBe("madrasa-1");
    }
  });

  // 12. Leave self-approval & double-approval denied + balance reversal
  it("12. reviewStaffLeaveRequest & mobileLeavesBeforeUpdate deny self-approval and double-approval, and reverse leave_balance on APPROVED -> REJECTED", async () => {
    harness.current.meta.staff_members = [
      {
        id: "stf-admin",
        madrasa_id: "madrasa-1",
        auth_user_id: "u-admin",
        personal: { first_name: "Admin", last_name: "One" },
        employment: { status: "ACTIVE", designation: "Admin" },
        leave_balance: { casual_total: 10, casual_used: 3, sick_total: 10, sick_used: 0, annual_total: 15, annual_used: 0 },
      },
      {
        id: "stf-2",
        madrasa_id: "madrasa-1",
        auth_user_id: "u-teacher",
        personal: { first_name: "Teacher", last_name: "One" },
        employment: { status: "ACTIVE", designation: "Ustad" },
        leave_balance: { casual_total: 10, casual_used: 3, sick_total: 10, sick_used: 0, annual_total: 15, annual_used: 0 },
      },
    ];
    harness.current.meta.staff_leave_requests = [
      {
        id: "lv-self",
        staff_id: "stf-admin",
        leave_type: "CASUAL",
        start_date: "2026-06-01",
        end_date: "2026-06-02",
        total_days: 2,
        status: "PENDING",
      },
      {
        id: "lv-approved",
        staff_id: "stf-2",
        leave_type: "CASUAL",
        start_date: "2026-06-05",
        end_date: "2026-06-07",
        total_days: 3,
        status: "APPROVED",
      },
    ];

    harness.current.authUser = { id: "u-admin", email: "admin@test.com" };
    const { reviewStaffLeaveRequest } = await import("@/app/actions/staff");

    // 12a. Self-approval denied
    const selfRes = await reviewStaffLeaveRequest({ requestId: "lv-self", status: "APPROVED" });
    expect((selfRes as any).error).toBeTruthy();

    // 12b. Double-approval denied
    const dupRes = await reviewStaffLeaveRequest({ requestId: "lv-approved", status: "APPROVED" });
    expect((dupRes as any).error).toBeTruthy();

    // 12c. APPROVED -> REJECTED reverses leave_balance (3 -> 0)
    const revRes = await reviewStaffLeaveRequest({ requestId: "lv-approved", status: "REJECTED" });
    expect((revRes as any).success).toBe(true);
    const updatedStaff = harness.current.meta.staff_members.find((s: any) => s.id === "stf-2");
    expect(updatedStaff.leave_balance.casual_used).toBe(0);

    // 12d. Mobile leave guard also blocks self-approval & double-approval
    const adminCtx = makeMobileCtx({ userId: "u-admin", role: "admin" });
    const mobSelf = await mobileLeavesBeforeUpdate({
      body: { status: "APPROVED" },
      existing: { id: "m1", applicant_user_id: "u-admin", status: "PENDING" },
      ctx: adminCtx,
      store: harness.current.meta,
    });
    expect(mobSelf.error).toBeDefined();
    expect(mobSelf.error!.status).toBe(403);

    const mobDup = await mobileLeavesBeforeUpdate({
      body: { status: "APPROVED" },
      existing: { id: "m2", applicant_user_id: "u-teacher", status: "APPROVED" },
      ctx: adminCtx,
      store: harness.current.meta,
    });
    expect(mobDup.error).toBeDefined();
    expect(mobDup.error!.status).toBe(409);
  });

  // 13. Payroll GL retry fills missing GL when already_paid is true
  it("13. processSalaryPayment runs idempotent postGlForSalaryPayment even when RPC returns already_paid: true", async () => {
    harness.current.authUser = { id: "u-super", email: "super@test.com" };
    harness.current.rpcResponses["finance_pay_salary"] = {
      data: { expense_id: "exp-1", already_paid: true },
      error: null,
    };
    harness.current.expenses = [
      {
        id: "exp-1",
        madrasa_id: "madrasa-1",
        amount: 25000,
        expense_date: "2026-12-05",
        fund_id: "fund-general",
        fund_name: "General",
        description: "Salary",
      },
    ];

    const { processSalaryPayment } = await import("@/app/actions/staff");
    const res = await processSalaryPayment({
      recordId: "sal_stf1_2026_12",
      paymentMethod: "CASH",
    });
    expect((res as any).success).toBe(true);
    expect((res as any).alreadyPaid).toBe(true);
    expect(harness.current.glSalaryPaymentCalls).toHaveLength(1);
    expect(harness.current.glSalaryPaymentCalls[0]).toMatchObject({
      madrasaId: "madrasa-1",
      expenseId: "exp-1",
      payrollRecordId: "sal_stf1_2026_12",
      amount: 25000,
    });
  });

  // 14. saveMadrasaMetadata returning false returns error, never success
  it("14. saveMadrasaMetadata returning false returns error in transferStaffMember and updateStaffSettings", async () => {
    harness.current.authUser = { id: "u-super", email: "super@test.com" };
    harness.current.saveMetaReturns = false;
    harness.current.meta.staff_members = [
      {
        id: "stf-1",
        madrasa_id: "madrasa-1",
        personal: { first_name: "Karim" },
        employment: { status: "ACTIVE", department_name: "Kitab", designation: "Ustad" },
        employment_history: [],
      },
    ];

    const { transferStaffMember, updateStaffSettings } = await import("@/app/actions/staff");

    const trRes = await transferStaffMember({
      staffId: "stf-1",
      newDepartmentId: "dept-hifz",
      newDepartmentName: "Hifz",
      effectiveDate: "2026-07-01",
      reason: "Need",
    });
    expect((trRes as any).success).toBeUndefined();
    expect((trRes as any).error).toBeTruthy();
    expect((trRes as any).error).not.toContain("সার্ভার ত্রুটি");

    const setRes = await updateStaffSettings({ idPrefix: "STF" });
    expect((setRes as any).success).toBeUndefined();
    expect((setRes as any).error).toBeTruthy();
    expect((setRes as any).error).not.toContain("সার্ভার ত্রুটি");
  });

  // 15. Part I invariants: fail-closed module access, zero *.view in write policies, deniedPermissions on role match, guardian identity, postgrest escaping, QR verify expiry/suspended
  it("15. Part I invariants: fail-closed DB error, write policies have no *.view, deniedPermissions blocks role match, guardian ignores user_metadata/full_name, postgrest escape, QR expiry/suspended", async () => {
    // 15a. Fail-closed getEffectiveBlockedModulesForUser on non-missing-table DB error
    harness.current.madrasa_module_access_error = {
      code: "08006",
      message: "connection failure",
    };
    const { getEffectiveBlockedModulesForUser } = await import("@/lib/module-access-server");
    await expect(
      getEffectiveBlockedModulesForUser("madrasa-1", "u-admin", "admin")
    ).rejects.toThrow();
    harness.current.madrasa_module_access_error = null;

    // 15b. Write MODULE_POLICIES contain zero *.view perms
    for (const key of ["approvals", "security", "automation", "webhooks", "anomaly"] as const) {
      const perms = MODULE_POLICIES[key].permissions || [];
      expect(perms.some((p) => p.endsWith(".view"))).toBe(false);
    }

    // 15c. evaluatePermissionAndStepUp honors deniedPermissions even when wantedRoles matches (non-super_admin)
    const profile: ServerPermissionContext["profile"] = {
      userId: "u-admin",
      madrasaId: "madrasa-1",
      fullName: "Admin",
      email: "admin@test.com",
      primaryRole: "admin",
      roles: ["admin"],
      status: "ACTIVE",
      directPermissions: [],
      deniedPermissions: ["user.delete"],
      temporaryPermissions: [],
      dataScopeOverrides: {},
    };
    const summary = calculateEffectivePermissions(profile, DEFAULT_SYSTEM_ROLES);
    const permCtx: ServerPermissionContext = {
      userId: "u-admin",
      madrasaId: "madrasa-1",
      role: "admin",
      roles: ["admin"],
      status: "ACTIVE",
      summary,
      profile,
      allRoles: DEFAULT_SYSTEM_ROLES,
    };
    const evalRes = await evaluatePermissionAndStepUp(
      permCtx,
      {
        userId: "u-admin",
        madrasaId: "madrasa-1",
        permissions: ["user.delete"],
        roles: ["admin"],
      },
      false
    );
    expect(evalRes.allowed).toBe(false);
    expect(evalRes.errorCode).toBe("FORBIDDEN");

    // 15d. Guardian linkedStudents does NOT trust user_metadata.student_id or match by full_name
    const { linkedStudents } = await import("@/lib/portal/identity");
    const guardianIdentity: any = {
      db: fakeDb,
      user: {
        id: "u-guardian",
        email: "parent@test.com",
        user_metadata: { student_id: "stu-other" },
      },
      userRow: {
        id: "u-guardian",
        madrasa_id: "madrasa-1",
        role: "parent",
        full_name: "Abdur Rahim",
        email: "parent@test.com",
        student_id: null,
      },
      tenant: "madrasa-1",
      perms: {
        roles: ["parent"],
        profile: { primaryRole: "parent", linkedStudentIds: [] },
      },
    };
    const linked = await linkedStudents(guardianIdentity);
    expect(linked.students).toEqual([]);

    // 15e. postgrestIlikePattern wraps query safely in JSON quotes
    expect(postgrestIlikePattern("ali,role.eq.super_admin")).toBe(
      '"%ali,role.eq.super_admin%"'
    );

    // 15f. verifyStaffQrToken returns EXPIRED for expired card & INACTIVE for SUSPENDED staff
    harness.current.madrasas = [
      {
        id: "madrasa-1",
        name: "Test Madrasa",
        registration_no: JSON.stringify({
          staff_members: [
            {
              id: "stf-exp",
              staff_id_code: "STF-01",
              personal: { first_name: "Expired", last_name: "Card" },
              employment: { status: "ACTIVE", designation: "Ustad", department_name: "Kitab" },
              id_card: {
                card_number: "C-1",
                verification_token: "EXPIREDTOKEN12345678",
                issue_date: "2020-01-01",
                expiry_date: "2022-01-01",
                is_revoked: false,
              },
            },
            {
              id: "stf-susp",
              staff_id_code: "STF-02",
              personal: { first_name: "Suspended", last_name: "Staff" },
              employment: { status: "SUSPENDED", designation: "Ustad", department_name: "Kitab" },
              id_card: {
                card_number: "C-2",
                verification_token: "SUSPENDEDTOKEN123456",
                issue_date: "2025-01-01",
                expiry_date: "2099-01-01",
                is_revoked: false,
              },
            },
          ],
        }),
      },
    ];
    const { verifyStaffQrToken } = await import("@/app/actions/staff");
    const expRes = await verifyStaffQrToken("EXPIREDTOKEN12345678", "madrasa-1");
    expect(expRes.status).toBe("EXPIRED");
    const suspRes = await verifyStaffQrToken("SUSPENDEDTOKEN123456", "madrasa-1");
    expect(suspRes.status).toBe("INACTIVE");
  });
});
