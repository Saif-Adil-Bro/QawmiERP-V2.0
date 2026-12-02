import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  PENDING_ACCOUNT_MESSAGE_BN,
  REJECTED_ACCOUNT_MESSAGE_BN,
  REGISTRATION_PENDING_NOTICE_BN,
  SUSPENDED_ACCOUNT_MESSAGE_BN,
  isPlatformCheckConstraintError,
} from "@/lib/platform-admin";
import {
  checkMadrasaPlatformAccess,
  createMadrasaFromPlatform,
  setMadrasaPlatformStatus,
} from "@/lib/platform-admin-server";
import { provisionMadrasaTenant } from "@/lib/madrasa-provisioning";
import { resolvePublicWebsiteBySlug } from "@/lib/public-website-server";
import type { AuditEventInput } from "@/lib/audit-log";

type Phase2DbState = {
  madrasas: Array<Record<string, any>>;
  users: Array<Record<string, any>>;
  branches: Array<Record<string, any>>;
  notices: Array<Record<string, any>>;
  madrasa_settings: Array<Record<string, any>>;
  authUsers: Array<{ id: string; email: string; password: string }>;
  oldCheckConstraintOnly?: boolean;
};

function createPhase2FakeDb(state: Phase2DbState) {
  let seq = 1;

  function queryTable(table: keyof Phase2DbState) {
    const filters: Array<(row: any) => boolean> = [];
    let pendingInsert: Record<string, any> | null = null;
    let pendingUpdate: Record<string, any> | null = null;
    let pendingDelete = false;
    let limitCount: number | null = null;

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      const rows = (state[table] as Array<Record<string, any>>) || [];

      if (pendingInsert) {
        if (
          table === "madrasas" &&
          state.oldCheckConstraintOnly &&
          (pendingInsert.platform_status === "pending" ||
            pendingInsert.platform_status === "rejected")
        ) {
          return {
            data: null,
            error: {
              code: "23514",
              message:
                'new row for relation "madrasas" violates check constraint "madrasas_platform_status_check"',
            },
          };
        }
        const newRow = {
          id: pendingInsert.id || `${String(table)}-${seq++}`,
          created_at: new Date().toISOString(),
          ...pendingInsert,
        };
        rows.push(newRow);
        if (mode === "single" || mode === "maybeSingle") {
          return { data: newRow, error: null };
        }
        return { data: [newRow], error: null };
      }

      const matched = rows.filter((r) => filters.every((fn) => fn(r)));

      if (pendingDelete) {
        for (let i = rows.length - 1; i >= 0; i--) {
          if (filters.every((fn) => fn(rows[i]))) {
            rows.splice(i, 1);
          }
        }
        return { data: matched, error: null };
      }

      if (pendingUpdate) {
        if (
          table === "madrasas" &&
          state.oldCheckConstraintOnly &&
          (pendingUpdate.platform_status === "pending" ||
            pendingUpdate.platform_status === "rejected")
        ) {
          return {
            data: null,
            error: {
              code: "23514",
              message:
                'new row for relation "madrasas" violates check constraint "madrasas_platform_status_check"',
            },
          };
        }
        for (const r of matched) Object.assign(r, pendingUpdate);
        return { data: matched, error: null };
      }

      const sliced = limitCount !== null ? matched.slice(0, limitCount) : matched;
      if (mode === "single" || mode === "maybeSingle") {
        return { data: sliced[0] ?? null, error: null };
      }
      return { data: sliced, error: null };
    };

    const builder: any = {
      select: () => builder,
      insert: (payload: Record<string, any>) => {
        pendingInsert = payload;
        return builder;
      },
      update: (patch: Record<string, any>) => {
        pendingUpdate = patch;
        return builder;
      },
      delete: () => {
        pendingDelete = true;
        return builder;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      order: () => builder,
      limit: (n: number) => {
        limitCount = n;
        return builder;
      },
      single: () => run("single"),
      maybeSingle: () => run("maybeSingle"),
      then: (resolve: any, reject: any) => run("many").then(resolve, reject),
    };
    return builder;
  }

  return {
    from(table: string) {
      return queryTable(table as keyof Phase2DbState);
    },
    auth: {
      admin: {
        async createUser(input: { email: string; password: string }) {
          const email = input.email.toLowerCase();
          if (state.authUsers.some((u) => u.email.toLowerCase() === email)) {
            return {
              data: { user: null },
              error: {
                code: "email_exists",
                message: "A user with this email address has already been registered",
              },
            };
          }
          const user = {
            id: `auth-user-${seq++}`,
            email,
            password: input.password,
          };
          state.authUsers.push(user);
          return { data: { user: { id: user.id, email: user.email } }, error: null };
        },
        async deleteUser(userId: string) {
          const idx = state.authUsers.findIndex((u) => u.id === userId);
          if (idx >= 0) state.authUsers.splice(idx, 1);
          return { data: {}, error: null };
        },
      },
    },
    storage: {
      from() {
        return {
          getPublicUrl(p: string) {
            return { data: { publicUrl: `https://cdn.example.test/${p}` } };
          },
        };
      },
    },
  };
}

const mockState = vi.hoisted(() => ({
  db: null as any,
  session: null as { user: { id: string; email?: string } } | null,
  registerUserSession: vi.fn().mockResolvedValue(undefined),
  loadServerPermissions: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(async () => mockState.db),
}));

vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: vi.fn(async () => mockState.db),
  getWebAppSession: vi.fn(async () => mockState.session),
}));

vi.mock("@/lib/session-manager", () => ({
  registerUserSession: (...args: any[]) => mockState.registerUserSession(...args),
}));

vi.mock("@/lib/permissions-server", () => ({
  loadServerPermissions: (...args: any[]) =>
    mockState.loadServerPermissions(...args),
}));

vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: vi.fn(
    async (madrasaId: string, namespace: string, settingKey: string) => {
      const db = mockState.db;
      if (!db) return null;
      const { data } = await db
        .from("madrasa_settings")
        .select("setting_value")
        .eq("madrasa_id", madrasaId)
        .eq("namespace", namespace)
        .eq("setting_key", settingKey)
        .maybeSingle();
      return data ? { value: data.setting_value } : null;
    }
  ),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import { completeAppLogin } from "@/lib/app-login";
import {
  createMadrasaFromPlatformAction,
  toggleMadrasaPlatformStatusAction,
} from "@/app/actions/platform";

function makeState(): Phase2DbState {
  return {
    madrasas: [
      {
        id: "madrasa-existing",
        name: "জামিয়া আল-নূর",
        contact_email: "info@alnoor.test",
        platform_status: "active",
      },
    ],
    users: [
      {
        id: "user-platform-admin",
        madrasa_id: "madrasa-existing",
        full_name: "Director",
        email: "director@qawmierp.test",
        role: "super_admin",
        is_platform_admin: true,
      },
      {
        id: "user-tenant-super",
        madrasa_id: "madrasa-existing",
        full_name: "Tenant Muhtamim",
        email: "muhtamim@alnoor.test",
        role: "super_admin",
        is_platform_admin: false,
      },
    ],
    branches: [],
    notices: [],
    madrasa_settings: [],
    authUsers: [
      {
        id: "user-tenant-super",
        email: "muhtamim@alnoor.test",
        password: "existing-password",
      },
    ],
  };
}

describe("FOLLOWUP27 — Platform Phase 2: Registration Approval Queue & Direct Madrasa Creation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.session = null;
    mockState.loadServerPermissions.mockImplementation(
      async (_userId: string, madrasaId: string) => ({
        status: "ACTIVE",
        madrasaId,
        role: "super_admin",
        roles: ["super_admin"],
        profile: { primaryRole: "super_admin" },
      })
    );
  });

  it("1. self-signup provisioning lands 'pending', and pre-migration CHECK fallback registers safely as 'active'", async () => {
    const state = makeState();
    const db = createPhase2FakeDb(state);

    const res = await provisionMadrasaTenant(
      {
        madrasaName: "মাদরাসায়ে দারুস সালাম",
        contactEmail: "info@darussalam.test",
        adminName: "মাওলানা সাঈদ",
        adminEmail: "saeed@darussalam.test",
        adminPassword: "StrongPassword123!",
        rawPrefix: "MDS",
        initialStatus: "pending",
      },
      { dbClient: db, existingPrefixes: ["JAN"] }
    );

    expect(res.ok).toBe(true);
    expect(res.platformStatus).toBe("pending");
    expect(res.fellBackToActive).toBe(false);
    expect(res.prefix).toBe("MDS");

    const insertedMadrasa = state.madrasas.find((m) => m.id === res.madrasaId);
    expect(insertedMadrasa?.platform_status).toBe("pending");
    expect(state.branches.some((b) => b.madrasa_id === res.madrasaId && b.is_main)).toBe(true);

    // Pre-migration fallback: old Round 12 CHECK constraint rejects 'pending' (23514)
    const preMigState = makeState();
    preMigState.oldCheckConstraintOnly = true;
    const preMigDb = createPhase2FakeDb(preMigState);

    const fallbackRes = await provisionMadrasaTenant(
      {
        madrasaName: "প্রি-মাইগ্রেশন মাদরাসা",
        contactEmail: "info@premig.test",
        adminName: "অ্যাডমিন",
        adminEmail: "admin@premig.test",
        adminPassword: "StrongPassword123!",
        initialStatus: "pending",
      },
      { dbClient: preMigDb, existingPrefixes: [] }
    );

    expect(fallbackRes.ok).toBe(true);
    expect(fallbackRes.platformStatus).toBe("active");
    expect(fallbackRes.fellBackToActive).toBe(true);
    const preMigRow = preMigState.madrasas.find((m) => m.id === fallbackRes.madrasaId);
    expect(preMigRow?.platform_status).toBe("active");
    expect(REGISTRATION_PENDING_NOTICE_BN).toBe(
      "আপনার নিবন্ধন গৃহীত হয়েছে। প্ল্যাটফর্ম কর্তৃপক্ষের অনুমোদনের পর লগইন করতে পারবেন।"
    );
  });

  it("2. pending madrasa refuses web login with exact Bengali message and returns 404 on public website; approve restores login", async () => {
    const state = makeState();
    const db = createPhase2FakeDb(state);
    mockState.db = db;

    const prov = await provisionMadrasaTenant(
      {
        madrasaName: "নতুন অপেক্ষমাণ মাদরাসা",
        contactEmail: "info@pending.test",
        adminName: "আবেদনকারী",
        adminEmail: "applicant@pending.test",
        adminPassword: "Password123!",
        initialStatus: "pending",
      },
      { dbClient: db, existingPrefixes: [] }
    );
    expect(prov.ok).toBe(true);

    // Enable a public website slug for the pending madrasa
    state.madrasa_settings.push({
      madrasa_id: prov.madrasaId,
      namespace: "website",
      setting_key: "public_website_config",
      setting_value: { enabled: true, slug: "pending-site" },
    });

    const fakeAuthClient: any = {
      auth: { signOut: vi.fn().mockResolvedValue({ error: null }) },
    };

    // Pending login refused with exact pending message
    const loginPending = await completeAppLogin(
      fakeAuthClient,
      { user: { id: prov.adminUserId }, access_token: "tok-1" } as any,
      "web",
      false
    );
    expect(loginPending.ok).toBe(false);
    if (!loginPending.ok) {
      expect(loginPending.code).toBe("MADRASA_PENDING");
      expect(loginPending.message).toBe(PENDING_ACCOUNT_MESSAGE_BN);
    }

    // Public website returns null (neutral 404)
    const siteWhilePending = await resolvePublicWebsiteBySlug("pending-site", db);
    expect(siteWhilePending).toBeNull();

    // Approve: pending -> active
    const audits: AuditEventInput[] = [];
    const approveRes = await setMadrasaPlatformStatus(
      {
        actor: {
          userId: "user-platform-admin",
          email: "director@qawmierp.test",
          fullName: "Director",
          madrasaId: "madrasa-existing",
        },
        madrasaId: prov.madrasaId!,
        nextStatus: "active",
      },
      db,
      async (entry) => {
        audits.push(entry);
      }
    );

    expect(approveRes.ok).toBe(true);
    expect(audits).toHaveLength(1);
    expect(audits[0].action).toBe("PLATFORM_MADRASA_APPROVED");
    expect(audits[0].actorEmail).toBe("director@qawmierp.test");

    // Login now succeeds
    const loginAfter = await completeAppLogin(
      fakeAuthClient,
      { user: { id: prov.adminUserId }, access_token: "tok-2" } as any,
      "web",
      false
    );
    expect(loginAfter.ok).toBe(true);

    // Public website now resolves
    const siteAfter = await resolvePublicWebsiteBySlug("pending-site", db);
    expect(siteAfter).not.toBeNull();
    expect(siteAfter?.config.slug).toBe("pending-site");
  });

  it("3. rejected madrasa refuses login with exact Bengali message and keeps data; approve-from-rejected restores login", async () => {
    const state = makeState();
    const db = createPhase2FakeDb(state);
    mockState.db = db;

    const prov = await provisionMadrasaTenant(
      {
        madrasaName: "প্রত্যাখ্যান টেস্ট মাদরাসা",
        contactEmail: "info@rej.test",
        adminName: "আবেদনকারী ২",
        adminEmail: "applicant2@rej.test",
        adminPassword: "Password123!",
        initialStatus: "pending",
      },
      { dbClient: db, existingPrefixes: [] }
    );
    expect(prov.ok).toBe(true);

    const audits: AuditEventInput[] = [];
    const actor = {
      userId: "user-platform-admin",
      email: "director@qawmierp.test",
      fullName: "Director",
      madrasaId: "madrasa-existing",
    };

    // Reject: pending -> rejected
    const rejectRes = await setMadrasaPlatformStatus(
      { actor, madrasaId: prov.madrasaId!, nextStatus: "rejected", reason: "অসম্পূর্ণ তথ্য" },
      db,
      async (e) => {
        audits.push(e);
      }
    );
    expect(rejectRes.ok).toBe(true);
    expect(audits[0].action).toBe("PLATFORM_MADRASA_REJECTED");
    // Data untouched
    expect(state.madrasas.some((m) => m.id === prov.madrasaId)).toBe(true);
    expect(state.users.some((u) => u.id === prov.adminUserId)).toBe(true);

    const fakeAuthClient: any = {
      auth: { signOut: vi.fn().mockResolvedValue({ error: null }) },
    };

    // Login refused with exact rejected message
    const loginRejected = await completeAppLogin(
      fakeAuthClient,
      { user: { id: prov.adminUserId }, access_token: "tok-rej" } as any,
      "web",
      false
    );
    expect(loginRejected.ok).toBe(false);
    if (!loginRejected.ok) {
      expect(loginRejected.code).toBe("MADRASA_REJECTED");
      expect(loginRejected.message).toBe(REJECTED_ACCOUNT_MESSAGE_BN);
    }

    // Approve from rejected: rejected -> active
    const reApprove = await setMadrasaPlatformStatus(
      { actor, madrasaId: prov.madrasaId!, nextStatus: "active" },
      db,
      async (e) => {
        audits.push(e);
      }
    );
    expect(reApprove.ok).toBe(true);
    expect(audits[1].action).toBe("PLATFORM_MADRASA_APPROVED");

    // Login succeeds after re-approval
    const loginRestored = await completeAppLogin(
      fakeAuthClient,
      { user: { id: prov.adminUserId }, access_token: "tok-ok" } as any,
      "web",
      false
    );
    expect(loginRestored.ok).toBe(true);
  });

  it("4. platform create seeds active madrasa + super_admin + main branch, allows immediate login, rolls back duplicate email, and never logs password", async () => {
    const state = makeState();
    const db = createPhase2FakeDb(state);
    mockState.db = db;

    const secretPassword = "UltraSecretPlatformPassword!987";
    const audits: AuditEventInput[] = [];
    const actor = {
      userId: "user-platform-admin",
      email: "director@qawmierp.test",
      fullName: "Director",
      madrasaId: "madrasa-existing",
    };

    const created = await createMadrasaFromPlatform(
      {
        actor,
        madrasaName: "জামিয়া রহমানিয়া",
        contactEmail: "info@rahmania.test",
        adminName: "মাওলানা রহমান",
        adminEmail: "rahman@rahmania.test",
        adminPassword: secretPassword,
        rawPrefix: "JRH",
      },
      {
        dbClient: db,
        existingPrefixes: ["JAN"],
        auditWriter: async (entry) => {
          audits.push(entry);
        },
      }
    );

    expect(created.ok).toBe(true);
    expect(created.madrasaId).toBeTruthy();
    expect(created.prefix).toBe("JRH");
    expect(created.adminEmail).toBe("rahman@rahmania.test");

    // Verify madrasa is active immediately, user is super_admin, main branch seeded
    const madrasaRow = state.madrasas.find((m) => m.id === created.madrasaId);
    expect(madrasaRow?.platform_status).toBe("active");
    const adminRow = state.users.find((u) => u.email === "rahman@rahmania.test");
    expect(adminRow?.role).toBe("super_admin");
    expect(
      state.branches.some((b) => b.madrasa_id === created.madrasaId && b.is_main)
    ).toBe(true);

    // Admin can log in immediately
    const fakeAuthClient: any = {
      auth: { signOut: vi.fn().mockResolvedValue({ error: null }) },
    };
    const loginImmediate = await completeAppLogin(
      fakeAuthClient,
      { user: { id: adminRow!.id }, access_token: "tok-new" } as any,
      "web",
      false
    );
    expect(loginImmediate.ok).toBe(true);

    // Audit entry names platform admin & new madrasa, and NEVER contains password
    expect(audits).toHaveLength(1);
    expect(audits[0].action).toBe("PLATFORM_MADRASA_CREATED");
    expect(audits[0].actorEmail).toBe("director@qawmierp.test");
    expect(JSON.stringify(audits[0])).not.toContain(secretPassword);
    expect(JSON.stringify(created)).not.toContain(secretPassword);

    // Duplicate email fails cleanly and rolls back madrasa row (no orphan)
    const countBefore = state.madrasas.length;
    const dupRes = await createMadrasaFromPlatform(
      {
        actor,
        madrasaName: "ডুপ্লিকেট মাদরাসা",
        contactEmail: "info@dup.test",
        adminName: "অ্যাডমিন",
        adminEmail: "rahman@rahmania.test",
        adminPassword: "AnotherPassword123!",
      },
      {
        dbClient: db,
        existingPrefixes: ["JAN", "JRH"],
        auditWriter: async (entry) => {
          audits.push(entry);
        },
      }
    );

    expect(dupRes.ok).toBe(false);
    expect(dupRes.error).toContain("ইতিমধ্যে");
    expect(state.madrasas.length).toBe(countBefore);
    expect(state.madrasas.some((m) => m.name === "ডুপ্লিকেট মাদরাসা")).toBe(false);
  });

  it("5. non-platform users (including madrasa super_admin) get neutral 404 on approve, reject, and create", async () => {
    const state = makeState();
    const db = createPhase2FakeDb(state);
    mockState.db = db;
    mockState.session = {
      user: { id: "user-tenant-super", email: "muhtamim@alnoor.test" },
    };

    const approveAttempt = await toggleMadrasaPlatformStatusAction({
      madrasaId: "madrasa-existing",
      nextStatus: "active",
    });
    expect(approveAttempt).toEqual({ success: false, status: 404, error: "Not found" });

    const rejectAttempt = await toggleMadrasaPlatformStatusAction({
      madrasaId: "madrasa-existing",
      nextStatus: "rejected",
    });
    expect(rejectAttempt).toEqual({ success: false, status: 404, error: "Not found" });

    const createAttempt = await createMadrasaFromPlatformAction({
      madrasaName: "Unauthorized Madrasa",
      contactEmail: "x@y.test",
      adminName: "Hacker",
      adminEmail: "hacker@y.test",
      adminPassword: "Password123!",
    });
    expect(createAttempt).toEqual({ success: false, status: 404, error: "Not found" });
  });

  it("6. ships idempotent plain-DDL Round 13 SQL migration and handles check-constraint error gracefully", async () => {
    const sqlPath = path.resolve(
      process.cwd(),
      "supabase_round13_platform_approval_migration.sql"
    );
    const sql = fs.readFileSync(sqlPath, "utf8");
    const nonComment = sql
      .split("\n")
      .filter((l) => !l.trim().startsWith("--"))
      .join("\n");

    expect(sql).toContain("DROP CONSTRAINT IF EXISTS madrasas_platform_status_check");
    expect(sql).toContain(
      "CHECK (platform_status IN ('active', 'suspended', 'pending', 'rejected'))"
    );
    expect(nonComment).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION/i);
    expect(nonComment).not.toMatch(/SECURITY\s+DEFINER/i);

    expect(
      isPlatformCheckConstraintError({
        code: "23514",
        message: 'violates check constraint "madrasas_platform_status_check"',
      })
    ).toBe(true);

    // Suspended message remains byte-identical
    const state = makeState();
    state.madrasas[0].platform_status = "suspended";
    const access = await checkMadrasaPlatformAccess(
      "madrasa-existing",
      createPhase2FakeDb(state)
    );
    expect(access.allowed).toBe(false);
    expect(access.message).toBe(SUSPENDED_ACCOUNT_MESSAGE_BN);
  });

  it("7. FOLLOWUP28: slow registration resolves directly to pending notice, and post-timeout re-check recovers a landed signup", async () => {
    const {
      submitRegistrationWithRecovery,
      REGISTRATION_RETRY_ERROR_BN,
    } = await import("@/lib/register-submit");

    // (a) Slow server response (resolves after 60ms, within generous window) -> returns pending notice directly
    const recheckUnused = vi.fn();
    const slowOutcome = await submitRegistrationWithRecovery({
      adminEmail: "slow@madrasa.test",
      timeoutMs: 500,
      submitFn: () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                success: true,
                pending: true,
                message: REGISTRATION_PENDING_NOTICE_BN,
                prefix: "SLW",
              }),
            60
          )
        ),
      recheckFn: recheckUnused,
    });

    expect(slowOutcome.success).toBe(true);
    expect(slowOutcome.pending).toBe(true);
    expect(slowOutcome.message).toBe(REGISTRATION_PENDING_NOTICE_BN);
    expect(recheckUnused).not.toHaveBeenCalled();

    // (b) Submit exceeds client timeout even though registration landed on server -> re-check recovers pending notice
    const recheckLanded = vi.fn().mockResolvedValue({
      landed: true,
      pending: true,
      message: REGISTRATION_PENDING_NOTICE_BN,
    });
    const recoveredOutcome = await submitRegistrationWithRecovery({
      adminEmail: "landed@madrasa.test",
      timeoutMs: 25,
      submitFn: () => new Promise(() => {}), // never resolves (simulating dropped/timed-out response)
      recheckFn: recheckLanded,
    });

    expect(recheckLanded).toHaveBeenCalledWith("landed@madrasa.test");
    expect(recoveredOutcome.success).toBe(true);
    expect(recoveredOutcome.pending).toBe(true);
    expect(recoveredOutcome.message).toBe(REGISTRATION_PENDING_NOTICE_BN);

    // (c) Genuine failure (re-check says not landed) -> plain Bengali error, never internal Supabase text
    const recheckNotLanded = vi.fn().mockResolvedValue({ landed: false });
    const failedOutcome = await submitRegistrationWithRecovery({
      adminEmail: "failed@madrasa.test",
      timeoutMs: 25,
      submitFn: () => Promise.reject(new Error("Network error")),
      recheckFn: recheckNotLanded,
    });

    expect(failedOutcome.success).toBeUndefined();
    expect(failedOutcome.error).toBe(REGISTRATION_RETRY_ERROR_BN);
    expect(failedOutcome.error).not.toMatch(/supabase/i);

    // (d) Guard against re-introducing internal diagnostic string in RegisterForm.tsx
    const registerFormSrc = fs.readFileSync(
      path.resolve(process.cwd(), "app/RegisterForm.tsx"),
      "utf8"
    );
    expect(registerFormSrc).not.toMatch(/verify your Supabase configuration/i);
  });
});
