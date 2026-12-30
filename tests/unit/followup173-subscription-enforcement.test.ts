import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import {
  buildSubscriptionWhatsAppUrl,
  canSeeSubscriptionBanner,
  computeEffectiveSubscription,
  DEFAULT_SUBSCRIPTION_SETTINGS,
  endOfDhakaDayIso,
  formatBlockedErrorMessageBn,
  formatPortalReadOnlyErrorMessageBn,
  formatPublicAdmissionClosedMessageBn,
  formatReadOnlyErrorMessageBn,
  formatStudentLimitErrorMessageBn,
  formatSuspendedErrorMessageBn,
  isReadOnlyAllowedActionModule,
  PLATFORM_SETTING_KEYS,
  READ_ONLY_ALLOWED_WRITE_MODULES,
  SUBSCRIPTION_BLOCKED_CODE,
  SUBSCRIPTION_READ_ONLY_CODE,
  SUBSCRIPTION_STUDENT_LIMIT_CODE,
  SUBSCRIPTION_SUSPENDED_CODE,
  type MadrasaSubscriptionRecord,
  type SubscriptionPlanRecord,
  type SubscriptionPlatformSettings,
} from "@/lib/subscription";
import {
  computeEffectiveBlockedModules,
  computePlanBlockedModules,
  isActionModuleKeyBlocked,
  isNavItemBlocked,
  isRouteBlocked,
  MODULE_BLOCKED_MESSAGE_BN,
  MODULE_PLAN_BLOCKED_BADGE_BN,
} from "@/lib/module-access";

const REPO_ROOT = path.resolve(__dirname, "../..");

// ---------------------------------------------------------------------------
// Hoisted Mocks for Guard, Mobile API, Login, and Public Website Tests
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  getWebAppSession: vi.fn(),
  requirePermission: vi.fn(),
  checkMadrasaPlatformAccess: vi.fn(),
  isUserPlatformAdmin: vi.fn(),
  getEffectiveBlockedModulesForUser: vi.fn(),
  getMadrasaSubscriptionBundle: vi.fn(),
  getEffectiveSubscriptionForMadrasa: vi.fn(),
  logAuditEvent: vi.fn(),
  // Mobile API mocks
  statelessGetUser: vi.fn(),
  currentAppSession: vi.fn(),
  assertActiveAccount: vi.fn(),
  createAdminClient: vi.fn(),
  // Login mocks
  loadServerPermissions: vi.fn(),
  registerUserSession: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  getWebAppSession: mocks.getWebAppSession,
  createAdminClient: mocks.createAdminClient,
  createClient: vi.fn(),
  getAuthUser: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));

vi.mock("@/lib/supabase/stateless", () => ({
  createStatelessSupabaseClient: () => ({
    auth: { getUser: mocks.statelessGetUser },
  }),
}));

vi.mock("@/lib/current-app-session", () => ({
  authUnavailable: () => false,
  currentAppSession: mocks.currentAppSession,
  SessionUnavailableError: class SessionUnavailableError extends Error {},
}));

vi.mock("@/lib/permissions-server", () => ({
  requirePermission: mocks.requirePermission,
  assertActiveAccount: mocks.assertActiveAccount,
  loadServerPermissions: mocks.loadServerPermissions,
}));

vi.mock("@/lib/session-manager", () => ({
  registerUserSession: mocks.registerUserSession,
}));

vi.mock("@/lib/platform-admin-server", () => ({
  checkMadrasaPlatformAccess: mocks.checkMadrasaPlatformAccess,
  isUserPlatformAdmin: mocks.isUserPlatformAdmin,
}));

vi.mock("@/lib/module-access-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/module-access-server")>();
  return {
    ...actual,
    getEffectiveBlockedModulesForUser: mocks.getEffectiveBlockedModulesForUser,
  };
});

vi.mock("@/lib/subscription-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/subscription-server")>();
  return {
    ...actual,
    getMadrasaSubscriptionBundle: mocks.getMadrasaSubscriptionBundle,
    getEffectiveSubscriptionForMadrasa: mocks.getEffectiveSubscriptionForMadrasa,
  };
});

vi.mock("@/lib/audit-log", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit-log")>();
  return {
    ...actual,
    logAuditEvent: mocks.logAuditEvent,
  };
});

import { writeGuard } from "@/lib/action-authorization";
import { authenticateMobileRequest } from "@/lib/mobile-api";
import { completeAppLogin } from "@/lib/app-login";
import { resolveTenantByWebsiteSlug } from "@/lib/public-website-server";
import { checkMadrasaStudentLimit, getMadrasaPlanBlockedModules } from "@/lib/subscription-server";

function makePlan(overrides: Partial<SubscriptionPlanRecord> = {}): SubscriptionPlanRecord {
  return {
    id: "plan-1",
    slug: "choto",
    name_bn: "ছোট মাদরাসা",
    name_en: "Small Madrasa",
    description_bn: null,
    student_limit: 200,
    teacher_limit: null,
    branch_limit: 1,
    allowed_modules: null,
    price_monthly: null,
    price_yearly: null,
    trial_days: 30,
    grace_days: 7,
    expiry_behavior: "read_only",
    is_active: true,
    is_default_trial: false,
    sort_order: 1,
    ...overrides,
  };
}

function makeSub(overrides: Partial<MadrasaSubscriptionRecord> = {}): MadrasaSubscriptionRecord {
  return {
    id: "sub-1",
    madrasa_id: "madrasa-1",
    plan_id: "plan-1",
    status: "trial",
    trial_started_at: "2026-01-01T00:00:00.000+06:00",
    trial_ends_at: endOfDhakaDayIso("2026-01-31"),
    current_period_start: null,
    current_period_end: null,
    grace_ends_at: endOfDhakaDayIso("2026-02-07"),
    student_limit_override: null,
    price_override_monthly: null,
    discount_percent: null,
    discount_note: null,
    expiry_behavior_override: null,
    enforcement_override: null,
    billing_cycle: null,
    next_billing_date: null,
    auto_renew_note: null,
    grandfathered: false,
    admin_note: null,
    status_changed_at: "2026-01-01T00:00:00.000+06:00",
    status_changed_by: null,
    ...overrides,
  };
}

function makeBundle(
  sub: MadrasaSubscriptionRecord | null,
  plan: SubscriptionPlanRecord | null = makePlan(),
  settingsOverrides: Partial<SubscriptionPlatformSettings> = {},
  now = new Date("2026-02-15T12:00:00+06:00")
) {
  const settings: SubscriptionPlatformSettings = {
    ...DEFAULT_SUBSCRIPTION_SETTINGS,
    ...settingsOverrides,
  };
  const effective = computeEffectiveSubscription(sub, plan, settings, now);
  return {
    schemaReady: true,
    subscription: sub,
    plan,
    settings,
    effective,
  };
}

function makeFakeSubscriptionDb(opts: {
  activeCount?: number;
  deletedCount?: number;
  failCount?: boolean;
  sub?: MadrasaSubscriptionRecord | null;
  plan?: SubscriptionPlanRecord | null;
  enforcementEnabled?: boolean;
  madrasaSettingsRows?: Array<{ namespace: string; setting_value: unknown }>;
}) {
  const activeCount = opts.activeCount ?? 0;
  const deletedCount = opts.deletedCount ?? 0;
  const sub = opts.sub === undefined ? null : opts.sub;
  const plan = opts.plan === undefined ? null : opts.plan;
  const enforcementEnabled = opts.enforcementEnabled ?? true;
  const settingsRows = opts.madrasaSettingsRows ?? [];

  return {
    from: (table: string) => {
      let filteredActiveOnly = false;
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        is: (col: string, val: unknown) => {
          if (col === "deleted_at" && val === null) {
            filteredActiveOnly = true;
          }
          return builder;
        },
        maybeSingle: async () => {
          if (table === "madrasa_subscriptions") {
            return { data: sub, error: null };
          }
          if (table === "subscription_plans") {
            return { data: plan, error: null };
          }
          return { data: null, error: null };
        },
        then: (resolve: any, reject: any) => {
          if (table === "platform_settings") {
            return Promise.resolve({
              data: [
                {
                  key: PLATFORM_SETTING_KEYS.ENFORCEMENT_ENABLED,
                  value: enforcementEnabled,
                },
              ],
              error: null,
            }).then(resolve, reject);
          }
          if (table === "madrasa_settings") {
            return Promise.resolve({
              data: settingsRows,
              error: null,
            }).then(resolve, reject);
          }
          if (table === "students") {
            if (opts.failCount) {
              return Promise.resolve({
                data: null,
                count: null,
                error: { message: "DB error" },
              }).then(resolve, reject);
            }
            const count = filteredActiveOnly ? activeCount : activeCount + deletedCount;
            return Promise.resolve({ data: null, count, error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.MOBILE_API_KEY = "test-mobile-key";

  mocks.getWebAppSession.mockResolvedValue({
    user: { id: "user-1", email: "admin@madrasa.test" },
    session: { user_id: "user-1", madrasa_id: "madrasa-1", role: "super_admin" },
  });
  mocks.checkMadrasaPlatformAccess.mockResolvedValue({ allowed: true, status: "active" });
  mocks.isUserPlatformAdmin.mockResolvedValue(false);
  mocks.getEffectiveBlockedModulesForUser.mockResolvedValue({
    tenantBlocked: [],
    userBlocked: [],
    planBlocked: [],
    effectiveBlocked: [],
  });
  mocks.getMadrasaSubscriptionBundle.mockResolvedValue(
    makeBundle(makeSub({ status: "lifetime", grandfathered: true }), null)
  );
  mocks.getEffectiveSubscriptionForMadrasa.mockImplementation(async () => {
    const b = await mocks.getMadrasaSubscriptionBundle();
    return b.effective;
  });
  mocks.requirePermission.mockResolvedValue({
    allowed: true,
    context: {
      role: "super_admin",
      roles: ["super_admin"],
      profile: { fullName: "মুহতামিম", email: "admin@madrasa.test" },
      summary: { effectivePermissions: ["student.create", "student.view"], deniedPermissions: [] },
    },
  });
  mocks.logAuditEvent.mockResolvedValue({ success: true, storage: "sql" });
});

// ============================================================================
// 1. writeGuard Subscription Enforcement
// ============================================================================

describe("Batch 29B — writeGuard subscription enforcement", () => {
  it("denies write modules with SUBSCRIPTION_READ_ONLY and exact spec §4.2 Bengali message when read_only, while allowing read modules & allowInReadOnly", async () => {
    const readOnlyBundle = makeBundle(makeSub({ status: "unpaid" }));
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(readOnlyBundle);

    // Write module -> DENIED
    const writeRes = await writeGuard("students");
    expect(writeRes.allowed).toBe(false);
    if (!writeRes.allowed) {
      expect(writeRes.errorCode).toBe(SUBSCRIPTION_READ_ONLY_CODE);
      expect(writeRes.error).toBe(formatReadOnlyErrorMessageBn("01600989555"));
      expect((writeRes.fallback as any)?.errorCode).toBe(SUBSCRIPTION_READ_ONLY_CODE);
    }

    // Pure read modules -> ALLOWED
    const readStudents = await writeGuard("studentsRead");
    expect(readStudents.allowed).toBe(true);
    const readFinance = await writeGuard("financeRead");
    expect(readFinance.allowed).toBe(true);
    const readBi = await writeGuard("bi");
    expect(readBi.allowed).toBe(true);

    // Dual-purpose analytics write denied, read with allowInReadOnly allowed
    const analyticsWrite = await writeGuard("analytics");
    expect(analyticsWrite.allowed).toBe(false);
    const analyticsRead = await writeGuard("analytics", undefined, { allowInReadOnly: true });
    expect(analyticsRead.allowed).toBe(true);
  });

  it("centralizes read-only self-account exemptions in lib/subscription.ts", () => {
    expect(READ_ONLY_ALLOWED_WRITE_MODULES.has("self_profile")).toBe(true);
    expect(READ_ONLY_ALLOWED_WRITE_MODULES.has("self_password")).toBe(true);
    expect(isReadOnlyAllowedActionModule("self_profile")).toBe(true);
    expect(isReadOnlyAllowedActionModule("self_password")).toBe(true);
    expect(isReadOnlyAllowedActionModule("studentsRead")).toBe(true);
    expect(isReadOnlyAllowedActionModule("bi")).toBe(true);
    expect(isReadOnlyAllowedActionModule("students")).toBe(false);
    expect(isReadOnlyAllowedActionModule("finance")).toBe(false);
  });

  it("denies BOTH read and write modules when access is blocked or billing-suspended", async () => {
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(
      makeBundle(makeSub({ status: "suspended" }))
    );

    const readRes = await writeGuard("studentsRead");
    expect(readRes.allowed).toBe(false);
    if (!readRes.allowed) {
      expect(readRes.errorCode).toBe(SUBSCRIPTION_SUSPENDED_CODE);
      expect(readRes.error).toBe(formatSuspendedErrorMessageBn("01600989555"));
    }

    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(
      makeBundle(makeSub({ status: "unpaid", expiry_behavior_override: "blocked" }))
    );
    const blockedRes = await writeGuard("students");
    expect(blockedRes.allowed).toBe(false);
    if (!blockedRes.allowed) {
      expect(blockedRes.errorCode).toBe(SUBSCRIPTION_BLOCKED_CODE);
      expect(blockedRes.error).toBe(formatBlockedErrorMessageBn("01600989555"));
    }
  });

  it("allows platform admins to bypass both read_only and billing-suspended blocks", async () => {
    mocks.isUserPlatformAdmin.mockResolvedValue(true);
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(
      makeBundle(makeSub({ status: "suspended" }))
    );

    const res = await writeGuard("students");
    expect(res.allowed).toBe(true);
  });

  it("bypasses enforcement completely when global kill switch is OFF or per-madrasa enforcement_override is 'off'", async () => {
    // Global kill switch OFF on suspended tenant
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(
      makeBundle(makeSub({ status: "suspended" }), makePlan(), { enforcementEnabled: false })
    );
    const resGlobalOff = await writeGuard("students");
    expect(resGlobalOff.allowed).toBe(true);

    // Per-madrasa enforcement_override = 'off' on unpaid expired tenant
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(
      makeBundle(makeSub({ status: "unpaid", enforcement_override: "off" }))
    );
    const resOverrideOff = await writeGuard("finance");
    expect(resOverrideOff.allowed).toBe(true);
  });

  it("fails OPEN (never locks out) if getMadrasaSubscriptionBundle throws", async () => {
    mocks.getMadrasaSubscriptionBundle.mockRejectedValue(new Error("Transient DB timeout"));

    const res = await writeGuard("students");
    expect(res.allowed).toBe(true);
  });

  it("blocks writeGuard when module is excluded by subscription plan allowed_modules", async () => {
    const planBlocked = computePlanBlockedModules(["dashboard", "students"]);
    mocks.getEffectiveBlockedModulesForUser.mockResolvedValue({
      tenantBlocked: [],
      userBlocked: [],
      planBlocked,
      effectiveBlocked: planBlocked,
    });

    const hifzRes = await writeGuard("hifz");
    expect(hifzRes.allowed).toBe(false);
    if (!hifzRes.allowed) {
      expect(hifzRes.error).toContain(MODULE_BLOCKED_MESSAGE_BN);
    }

    const studentsRes = await writeGuard("students");
    expect(studentsRes.allowed).toBe(true);
  });
});

// ============================================================================
// 2. Mobile API (`authenticateMobileRequest`) Enforcement
// ============================================================================

describe("Batch 29B — Mobile API subscription enforcement", () => {
  function setupMobileAuthMocks(opts: { role?: string; isPlatformAdmin?: boolean } = {}) {
    const role = opts.role || "super_admin";
    mocks.statelessGetUser.mockResolvedValue({
      data: { user: { id: "user-1", email: "u@madrasa.test" } },
      error: null,
    });
    mocks.currentAppSession.mockResolvedValue({
      user_id: "user-1",
      madrasa_id: "madrasa-1",
    });
    mocks.createAdminClient.mockResolvedValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "user-1",
                  madrasa_id: "madrasa-1",
                  role,
                  is_platform_admin: opts.isPlatformAdmin === true,
                },
                error: null,
              }),
            }),
          }),
        }),
      }),
    });
    mocks.assertActiveAccount.mockResolvedValue({
      allowed: true,
      context: {
        role,
        roles: [role],
        status: "ACTIVE",
        summary: { effectivePermissions: ["student.view", "student.create"], deniedPermissions: [] },
      },
    });
  }

  function makeMobileReq(method = "POST") {
    return new NextRequest("https://app.qawmierp.test/api/mobile/students", {
      method,
      headers: {
        "x-api-key": "test-mobile-key",
        authorization: "Bearer mock-jwt",
      },
    });
  }

  it("blocks requireWrite: true with 403 SUBSCRIPTION_READ_ONLY in read_only, while allowing reads", async () => {
    setupMobileAuthMocks({ role: "super_admin" });
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(makeBundle(makeSub({ status: "unpaid" })));

    const writeRes = await authenticateMobileRequest(makeMobileReq("POST"), {
      module: "students",
      requireWrite: true,
    });
    expect(writeRes.ok).toBe(false);
    if (!writeRes.ok) {
      expect(writeRes.response.status).toBe(403);
      const body = await writeRes.response.json();
      expect(body.code).toBe(SUBSCRIPTION_READ_ONLY_CODE);
      expect(body.message).toBe(formatReadOnlyErrorMessageBn("01600989555"));
    }

    const readRes = await authenticateMobileRequest(makeMobileReq("GET"), {
      module: "studentsRead",
      requireWrite: false,
    });
    expect(readRes.ok).toBe(true);
  });

  it("blocks portal writes in read_only with gentle non-billing message while allowing portal reads", async () => {
    setupMobileAuthMocks({ role: "parent" });
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(makeBundle(makeSub({ status: "unpaid" })));

    const portalWrite = await authenticateMobileRequest(makeMobileReq("POST"), {
      module: "communication",
      requireWrite: true,
      allowPortalRoles: true,
      portalScoped: true,
    });
    expect(portalWrite.ok).toBe(false);
    if (!portalWrite.ok) {
      expect(portalWrite.response.status).toBe(403);
      const body = await portalWrite.response.json();
      expect(body.code).toBe(SUBSCRIPTION_READ_ONLY_CODE);
      expect(body.message).toBe(formatPortalReadOnlyErrorMessageBn());
      expect(body.message).not.toContain("01600989555");
    }

    const portalRead = await authenticateMobileRequest(makeMobileReq("GET"), {
      module: "communication",
      requireWrite: false,
      allowPortalRoles: true,
      portalScoped: true,
    });
    expect(portalRead.ok).toBe(true);
  });

  it("allows mobile writes when kill switch is OFF, per-madrasa override is 'off', platform admin, or subscription lookup fails", async () => {
    setupMobileAuthMocks({ role: "super_admin" });

    // Kill switch OFF
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(
      makeBundle(makeSub({ status: "unpaid" }), makePlan(), { enforcementEnabled: false })
    );
    expect(
      (await authenticateMobileRequest(makeMobileReq("POST"), { module: "students", requireWrite: true })).ok
    ).toBe(true);

    // Override OFF
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(
      makeBundle(makeSub({ status: "suspended", enforcement_override: "off" }))
    );
    expect(
      (await authenticateMobileRequest(makeMobileReq("POST"), { module: "students", requireWrite: true })).ok
    ).toBe(true);

    // Fail-open when lookup throws
    mocks.getMadrasaSubscriptionBundle.mockRejectedValue(new Error("DB timeout"));
    expect(
      (await authenticateMobileRequest(makeMobileReq("POST"), { module: "students", requireWrite: true })).ok
    ).toBe(true);

    // Platform admin bypass on suspended
    setupMobileAuthMocks({ role: "super_admin", isPlatformAdmin: true });
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(
      makeBundle(makeSub({ status: "suspended" }))
    );
    expect(
      (await authenticateMobileRequest(makeMobileReq("POST"), { module: "students", requireWrite: true })).ok
    ).toBe(true);
  });
});

// ============================================================================
// 3. Student Limit Enforcement (Single + Bulk + Soft-Delete Exclusion)
// ============================================================================

describe("Batch 29B — Student limit enforcement", () => {
  it("allows below limit (excluding soft-deleted rows), blocks single & bulk additions exceeding limit with exact spec §4.4 Bengali message", async () => {
    const activePlan = makePlan({ student_limit: 200 });
    const activeSub = makeSub({
      status: "paid",
      current_period_end: endOfDhakaDayIso("2027-12-31"),
    });
    const now = new Date("2026-06-01T12:00:00+06:00");

    // 199 active + 50 soft-deleted students -> soft-deleted excluded -> adding 1 allowed
    const okSingle = await checkMadrasaStudentLimit("madrasa-1", 1, {
      dbClient: makeFakeSubscriptionDb({
        activeCount: 199,
        deletedCount: 50,
        sub: activeSub,
        plan: activePlan,
      }),
      now,
    });
    expect(okSingle.allowed).toBe(true);
    expect(okSingle.currentCount).toBe(199);

    // 200 active students -> adding 1 blocked
    const blockedSingle = await checkMadrasaStudentLimit("madrasa-1", 1, {
      dbClient: makeFakeSubscriptionDb({
        activeCount: 200,
        deletedCount: 10,
        sub: activeSub,
        plan: activePlan,
      }),
      now,
    });
    expect(blockedSingle.allowed).toBe(false);
    expect(blockedSingle.errorCode).toBe(SUBSCRIPTION_STUDENT_LIMIT_CODE);
    expect(blockedSingle.error).toBe(formatStudentLimitErrorMessageBn(200));

    // 195 active students -> bulk adding 10 blocked (195+10 > 200)
    const blockedBulk = await checkMadrasaStudentLimit("madrasa-1", 10, {
      dbClient: makeFakeSubscriptionDb({
        activeCount: 195,
        sub: activeSub,
        plan: activePlan,
      }),
      now,
    });
    expect(blockedBulk.allowed).toBe(false);
    expect(blockedBulk.error).toBe(formatStudentLimitErrorMessageBn(200));

    // 195 active students -> bulk adding 5 allowed (195+5 === 200)
    const okBulk = await checkMadrasaStudentLimit("madrasa-1", 5, {
      dbClient: makeFakeSubscriptionDb({
        activeCount: 195,
        sub: activeSub,
        plan: activePlan,
      }),
      now,
    });
    expect(okBulk.allowed).toBe(true);
  });

  it("bypasses student limit on kill switch off, per-madrasa override off, platform admin, or count DB failure (fail-soft)", async () => {
    const activePlan = makePlan({ student_limit: 100 });
    const activeSub = makeSub({
      status: "paid",
      current_period_end: endOfDhakaDayIso("2027-12-31"),
    });
    const now = new Date("2026-06-01T12:00:00+06:00");

    // Kill switch off -> allowed even when 250 > 100
    expect(
      (
        await checkMadrasaStudentLimit("madrasa-1", 1, {
          dbClient: makeFakeSubscriptionDb({
            activeCount: 250,
            sub: activeSub,
            plan: activePlan,
            enforcementEnabled: false,
          }),
          now,
        })
      ).allowed
    ).toBe(true);

    // Override off -> allowed even when 250 > 100
    expect(
      (
        await checkMadrasaStudentLimit("madrasa-1", 1, {
          dbClient: makeFakeSubscriptionDb({
            activeCount: 250,
            sub: makeSub({
              status: "paid",
              current_period_end: endOfDhakaDayIso("2027-12-31"),
              enforcement_override: "off",
            }),
            plan: activePlan,
          }),
          now,
        })
      ).allowed
    ).toBe(true);

    // Platform admin bypass -> allowed even when 250 > 100
    mocks.isUserPlatformAdmin.mockResolvedValue(true);
    expect(
      (
        await checkMadrasaStudentLimit("madrasa-1", 1, {
          dbClient: makeFakeSubscriptionDb({
            activeCount: 250,
            sub: activeSub,
            plan: activePlan,
          }),
          actorUserId: "platform-admin-1",
          now,
        })
      ).allowed
    ).toBe(true);

    // Fail-open on count query error
    mocks.isUserPlatformAdmin.mockResolvedValue(false);
    expect(
      (
        await checkMadrasaStudentLimit("madrasa-1", 1, {
          dbClient: makeFakeSubscriptionDb({
            activeCount: 250,
            failCount: true,
            sub: activeSub,
            plan: activePlan,
          }),
          now,
        })
      ).allowed
    ).toBe(true);
  });
});

// ============================================================================
// 4. Plan Module Blocking (platform ∪ user ∪ plan)
// ============================================================================

describe("Batch 29B — Plan module limits (platform ∪ user ∪ plan)", () => {
  it("computes plan blocked modules from allowed_modules and unions with platform & user blocks", async () => {
    expect(computePlanBlockedModules(null)).toEqual([]);
    expect(computePlanBlockedModules(undefined)).toEqual([]);
    expect(MODULE_PLAN_BLOCKED_BADGE_BN).toBe("প্যাকেজে নেই");

    const planBlocked = computePlanBlockedModules(["dashboard", "students", "finance"]);
    expect(planBlocked).toContain("hifz");
    expect(planBlocked).toContain("attendance");
    expect(planBlocked).not.toContain("students");
    expect(planBlocked).not.toContain("finance");

    const union = computeEffectiveBlockedModules(["exams"], ["boarding"], planBlocked);
    expect(union).toContain("exams");
    expect(union).toContain("boarding");
    expect(union).toContain("hifz");
    expect(union).not.toContain("students");

    // Nav, route, and action checks all honor the union
    expect(isNavItemBlocked({ blockId: "hifz" }, union)).toBe(true);
    expect(isRouteBlocked("/dashboard/hifz", union)).toBe(true);
    expect(isActionModuleKeyBlocked("hifz", union)).toBe(true);
    expect(isRouteBlocked("/dashboard/students", union)).toBe(false);
    expect(isActionModuleKeyBlocked("students", union)).toBe(false);
  });

  it("merges planBlocked inside real getEffectiveBlockedModulesForUser and clears it when kill switch or override is off", async () => {
    const actualModuleAccess = await vi.importActual<typeof import("@/lib/module-access-server")>(
      "@/lib/module-access-server"
    );

    const madrasaSettingsRows = [
      {
        namespace: "platform_module_access",
        setting_value: { blocked_modules: ["boarding"] },
      },
      {
        namespace: "user_module_access",
        setting_value: { users: { "u-1": ["certificates"] } },
      },
    ];
    const limitedPlan = makePlan({ allowed_modules: ["dashboard", "students", "finance"] });
    const paidSub = makeSub({
      status: "paid",
      current_period_end: endOfDhakaDayIso("2027-12-31"),
    });

    const dbEnforced = makeFakeSubscriptionDb({
      sub: paidSub,
      plan: limitedPlan,
      enforcementEnabled: true,
      madrasaSettingsRows,
    });

    const res = await actualModuleAccess.getEffectiveBlockedModulesForUser(
      "madrasa-1",
      "u-1",
      dbEnforced
    );
    expect(res.tenantBlocked).toEqual(["boarding"]);
    expect(res.userBlocked).toEqual(["certificates"]);
    expect(res.planBlocked).toContain("hifz");
    expect(res.effectiveBlocked).toContain("boarding");
    expect(res.effectiveBlocked).toContain("certificates");
    expect(res.effectiveBlocked).toContain("hifz");
    expect(res.effectiveBlocked).not.toContain("students");

    // Kill switch OFF -> planBlocked becomes [] while platform & user blocks remain intact!
    const dbKillOff = makeFakeSubscriptionDb({
      sub: paidSub,
      plan: limitedPlan,
      enforcementEnabled: false,
      madrasaSettingsRows,
    });
    const resKillOff = await actualModuleAccess.getEffectiveBlockedModulesForUser(
      "madrasa-1",
      "u-1",
      dbKillOff
    );
    expect(resKillOff.planBlocked).toEqual([]);
    expect(resKillOff.tenantBlocked).toEqual(["boarding"]);
    expect(resKillOff.userBlocked).toEqual(["certificates"]);
    expect(resKillOff.effectiveBlocked).not.toContain("hifz");

    // Per-madrasa enforcement_override = 'off' -> planBlocked becomes []
    const dbOverrideOff = makeFakeSubscriptionDb({
      sub: makeSub({
        status: "paid",
        current_period_end: endOfDhakaDayIso("2027-12-31"),
        enforcement_override: "off",
      }),
      plan: limitedPlan,
      enforcementEnabled: true,
      madrasaSettingsRows,
    });
    const planBlockedOverrideOff = await getMadrasaPlanBlockedModules("madrasa-1", dbOverrideOff);
    expect(planBlockedOverrideOff).toEqual([]);
  });
});

// ============================================================================
// 5. Login & Public Website Behavior (Spec §4.3 & §6.5)
// ============================================================================

describe("Batch 29B — Login & public website behavior", () => {
  function makeLoginMocks(opts: { isPlatformAdmin?: boolean } = {}) {
    const signOut = vi.fn().mockResolvedValue({ error: null });
    const client: any = { auth: { signOut } };
    const session: any = {
      user: { id: "user-1", email: "admin@madrasa.test" },
      access_token: "tok-123",
    };
    mocks.createAdminClient.mockResolvedValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                id: "user-1",
                madrasa_id: "madrasa-1",
                role: "super_admin",
                is_platform_admin: opts.isPlatformAdmin === true,
              },
              error: null,
            }),
          }),
        }),
      }),
    });
    mocks.loadServerPermissions.mockResolvedValue({
      status: "ACTIVE",
      madrasaId: "madrasa-1",
      role: "super_admin",
      roles: ["super_admin"],
    });
    mocks.registerUserSession.mockResolvedValue(undefined);
    return { client, session, signOut };
  }

  it("allows login in read_only/unpaid, blocks login on billing-suspended with distinct message, and allows platform admin", async () => {
    // 1. read_only/unpaid -> login ALLOWED
    const m1 = makeLoginMocks();
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(makeBundle(makeSub({ status: "unpaid" })));
    const loginRo = await completeAppLogin(m1.client, m1.session, "web", false);
    expect(loginRo.ok).toBe(true);
    expect(m1.signOut).not.toHaveBeenCalled();

    // 2. billing-suspended -> login BLOCKED with SUBSCRIPTION_SUSPENDED
    const m2 = makeLoginMocks();
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(makeBundle(makeSub({ status: "suspended" })));
    const loginSusp = await completeAppLogin(m2.client, m2.session, "web", false);
    expect(loginSusp.ok).toBe(false);
    if (!loginSusp.ok) {
      expect(loginSusp.code).toBe(SUBSCRIPTION_SUSPENDED_CODE);
      expect(loginSusp.message).toBe(formatSuspendedErrorMessageBn("01600989555"));
    }
    expect(m2.signOut).toHaveBeenCalledTimes(1);

    // 3. kill switch OFF on billing-suspended -> login ALLOWED
    const m3 = makeLoginMocks();
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(
      makeBundle(makeSub({ status: "suspended" }), makePlan(), { enforcementEnabled: false })
    );
    const loginKillOff = await completeAppLogin(m3.client, m3.session, "web", false);
    expect(loginKillOff.ok).toBe(true);

    // 4. platform admin on billing-suspended -> login ALLOWED
    const m4 = makeLoginMocks({ isPlatformAdmin: true });
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(makeBundle(makeSub({ status: "suspended" })));
    const loginPlatform = await completeAppLogin(m4.client, m4.session, "web", false);
    expect(loginPlatform.ok).toBe(true);
  });

  it("keeps public website up in read_only/unpaid and closes it (null/404) on billing-suspended", async () => {
    const fakeWebsiteDb = {
      from: (table: string) => {
        if (table === "madrasa_settings") {
          return {
            select: () => ({
              eq: () => ({
                eq: async () => ({
                  data: [
                    {
                      madrasa_id: "madrasa-1",
                      setting_value: { slug: "jamia-dhaka", enabled: true },
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: "madrasa-1", name: "জামিয়া ঢাকা" },
                error: null,
              }),
            }),
          }),
        };
      },
    };

    // read_only/unpaid -> public site STILL UP
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(makeBundle(makeSub({ status: "unpaid" })));
    const openSite = await resolveTenantByWebsiteSlug("jamia-dhaka", fakeWebsiteDb);
    expect(openSite).not.toBeNull();
    expect(openSite?.madrasaId).toBe("madrasa-1");

    // billing-suspended -> public site CLOSED (null -> 404)
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(
      makeBundle(makeSub({ status: "suspended" }))
    );
    const closedSite = await resolveTenantByWebsiteSlug("jamia-dhaka", fakeWebsiteDb);
    expect(closedSite).toBeNull();

    // billing-suspended with kill switch OFF -> public site UP
    mocks.getMadrasaSubscriptionBundle.mockResolvedValue(
      makeBundle(makeSub({ status: "suspended" }), makePlan(), { enforcementEnabled: false })
    );
    const bypassedSite = await resolveTenantByWebsiteSlug("jamia-dhaka", fakeWebsiteDb);
    expect(bypassedSite).not.toBeNull();
  });
});

// ============================================================================
// 6. Dashboard Banner Rules & Public Admission / Donation / Pay Contracts
// ============================================================================

describe("Batch 29B — Dashboard banner & public admission/donation contracts", () => {
  it("shows banner only to admin roles (super_admin/admin/muhtamim) and builds WhatsApp URL with madrasa name & slug", () => {
    expect(canSeeSubscriptionBanner(["super_admin"])).toBe(true);
    expect(canSeeSubscriptionBanner(["admin"])).toBe(true);
    expect(canSeeSubscriptionBanner(["muhtamim"])).toBe(true);
    expect(canSeeSubscriptionBanner(["teacher"])).toBe(false);
    expect(canSeeSubscriptionBanner(["accountant"])).toBe(false);
    expect(canSeeSubscriptionBanner(["office_staff"])).toBe(false);
    expect(canSeeSubscriptionBanner(["parent"])).toBe(false);
    expect(canSeeSubscriptionBanner(["student"])).toBe(false);

    const waUrl = buildSubscriptionWhatsAppUrl("01600989555", "জামিয়া ঢাকা", "jamia-dhaka");
    expect(waUrl).toContain("https://wa.me/8801600989555?text=");
    expect(decodeURIComponent(waUrl)).toContain("জামিয়া ঢাকা");
    expect(decodeURIComponent(waUrl)).toContain("jamia-dhaka");

    // Banner null for lifetime / free / normal paid; non-null for grace / read_only
    expect(computeEffectiveSubscription(makeSub({ status: "lifetime" }), null).banner).toBeNull();
    expect(computeEffectiveSubscription(makeSub({ status: "free" }), null).banner).toBeNull();
    expect(computeEffectiveSubscription(makeSub({ status: "unpaid" }), makePlan()).banner?.level).toBe(
      "danger"
    );
  });

  it("closes public online admission in read_only while keeping donations & /pay unguarded by writeGuard", () => {
    const admSrc = fs.readFileSync(path.join(REPO_ROOT, "app/actions/admissions.ts"), "utf8");
    expect(admSrc).toContain("formatPublicAdmissionClosedMessageBn");
    expect(formatPublicAdmissionClosedMessageBn()).toContain("অনলাইন ভর্তি আবেদন");

    // Verify public online donation & /pay online fee payment do NOT call writeGuard
    const fundSrc = fs.readFileSync(path.join(REPO_ROOT, "app/actions/fundraising.ts"), "utf8");
    const submitDonStart = fundSrc.indexOf("export async function submitOnlineDonation");
    const submitDonEnd = fundSrc.indexOf("export async function initiateOnlineDonationGateway");
    expect(fundSrc.slice(submitDonStart, submitDonEnd)).not.toContain("writeGuard(");

    const paySrc = fs.readFileSync(path.join(REPO_ROOT, "app/actions/payment-gateway.ts"), "utf8");
    const initPayStart = paySrc.indexOf("export async function initiateOnlinePayment");
    const initPayEnd = paySrc.indexOf("export async function verifyAndCompleteOnlinePayment");
    expect(paySrc.slice(initPayStart, initPayEnd)).not.toContain("writeGuard(");

    // Ensure SubscriptionBanner & DashboardShell never import subscription-server
    const bannerSrc = fs.readFileSync(
      path.join(REPO_ROOT, "components/subscription/SubscriptionBanner.tsx"),
      "utf8"
    );
    const shellSrc = fs.readFileSync(
      path.join(REPO_ROOT, "app/dashboard/DashboardShell.tsx"),
      "utf8"
    );
    expect(bannerSrc).not.toContain("subscription-server");
    expect(shellSrc).not.toContain("subscription-server");
  });
});
