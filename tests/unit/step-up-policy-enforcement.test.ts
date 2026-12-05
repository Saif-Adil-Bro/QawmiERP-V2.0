import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SYSTEM_ROLES,
  calculateEffectivePermissions,
  type UserSecurityProfile,
} from "@/lib/permissions";
import {
  evaluatePermissionAndStepUp,
  shouldEnforceStepUp,
  type ServerPermissionContext,
} from "@/lib/permissions-server";
import { DEFAULT_TENANT_STEP_UP_POLICY } from "@/lib/step-up-auth";
import { isStepUpRequiredResponse } from "@/components/security/useStepUpAction";

function makeCtx(role = "admin"): ServerPermissionContext {
  const profile: UserSecurityProfile = {
    userId: "user-1",
    madrasaId: "madrasa-1",
    fullName: "Test Admin",
    email: "admin@test.local",
    phone: null,
    primaryRole: role,
    roles: [role],
    status: "ACTIVE",
    directPermissions: [],
    deniedPermissions: [],
    temporaryPermissions: [],
    dataScopeOverrides: {},
    assignedClassIds: [],
    assignedSubjectIds: [],
    assignedStudentIds: [],
    linkedStudentIds: [],
  };
  return {
    userId: profile.userId,
    madrasaId: profile.madrasaId,
    role,
    roles: [role],
    status: "ACTIVE",
    summary: calculateEffectivePermissions(profile, DEFAULT_SYSTEM_ROLES),
    profile,
    allRoles: DEFAULT_SYSTEM_ROLES,
  };
}

describe("FOLLOWUP74 — Tenant Step-Up 2FA policy governs all step-up paths", () => {
  it("enforces explicit requireStepUp: true when tenant policy is ON and skips when OFF", () => {
    expect(shouldEnforceStepUp({ requireStepUp: true }, true)).toBe(true);
    expect(shouldEnforceStepUp({ requireStepUp: true })).toBe(true);
    expect(shouldEnforceStepUp({ requireStepUp: true }, false)).toBe(false);
  });

  it("enforces riskLevel CRITICAL when policy is ON and skips when OFF", () => {
    expect(shouldEnforceStepUp({ riskLevel: "CRITICAL" }, true)).toBe(true);
    expect(shouldEnforceStepUp({ riskLevel: "CRITICAL" }, false)).toBe(false);
  });

  it("enforces all-CRITICAL permissions when policy is ON and skips when OFF", () => {
    expect(shouldEnforceStepUp({ permissions: ["student.delete"] }, true)).toBe(true);
    expect(shouldEnforceStepUp({ permissions: ["student.delete"] }, false)).toBe(false);
  });

  it("never enforces Step-Up for non-critical actions regardless of policy", () => {
    expect(shouldEnforceStepUp({ permissions: ["student.view"] }, true)).toBe(false);
    expect(shouldEnforceStepUp({ permissions: ["student.view"] }, false)).toBe(false);
    expect(shouldEnforceStepUp({ riskLevel: "HIGH" }, true)).toBe(false);
    expect(shouldEnforceStepUp({}, true)).toBe(false);
  });

  it("applies tenant policy to explicit requireStepUp calls like staff.create_login while keeping RBAC intact", async () => {
    const adminCtx = makeCtx("admin");
    const teacherCtx = makeCtx("teacher");

    const blockedWhenPolicyOn = await evaluatePermissionAndStepUp(
      adminCtx,
      {
        userId: adminCtx.userId,
        madrasaId: adminCtx.madrasaId,
        permissions: ["user.create"],
        roles: ["admin", "super_admin", "muhtamim"],
        requireStepUp: true,
        actionScope: "staff.create_login",
      },
      true,
    );
    expect(blockedWhenPolicyOn.allowed).toBe(false);
    expect(blockedWhenPolicyOn.stepUpRequired).toBe(true);
    expect(blockedWhenPolicyOn.errorCode).toBe("STEP_UP_REQUIRED");

    const allowedWhenPolicyOff = await evaluatePermissionAndStepUp(
      adminCtx,
      {
        userId: adminCtx.userId,
        madrasaId: adminCtx.madrasaId,
        permissions: ["user.create"],
        roles: ["admin", "super_admin", "muhtamim"],
        requireStepUp: true,
        actionScope: "staff.create_login",
      },
      false,
    );
    expect(allowedWhenPolicyOff.allowed).toBe(true);

    // Turning off Step-Up never weakens RBAC
    const stillForbiddenForTeacher = await evaluatePermissionAndStepUp(
      teacherCtx,
      {
        userId: teacherCtx.userId,
        madrasaId: teacherCtx.madrasaId,
        permissions: ["user.create"],
        roles: ["admin", "super_admin", "muhtamim"],
        requireStepUp: true,
        actionScope: "staff.create_login",
      },
      false,
    );
    expect(stillForbiddenForTeacher.allowed).toBe(false);
    expect(stillForbiddenForTeacher.errorCode).toBe("FORBIDDEN");
  });

  it("keeps DEFAULT_TENANT_STEP_UP_POLICY.enforceCritical true, fetches policy on requireStepUp, and updates Settings label", () => {
    expect(DEFAULT_TENANT_STEP_UP_POLICY.enforceCritical).toBe(true);

    const permServerSrc = readFileSync(
      resolve(process.cwd(), "lib/permissions-server.ts"),
      "utf8",
    );
    const reqPermBlock = permServerSrc.slice(
      permServerSrc.indexOf("export async function requirePermission"),
      permServerSrc.indexOf("export const USER_MANAGEMENT_ROLES"),
    );
    expect(reqPermBlock).toContain("opts.requireStepUp === true");
    expect(reqPermBlock).not.toContain("opts.requireStepUp !== true");

    const mfaSettingsSrc = readFileSync(
      resolve(process.cwd(), "components/security/MfaSettingsView.tsx"),
      "utf8",
    );
    expect(mfaSettingsSrc).toContain(
      "সকল সংবেদনশীল অপারেশনে (ইউজার অ্যাকাউন্ট তৈরি, হিসাবকাল আনলক, বাল্ক ডিলিট, ফি স্ট্রাকচার পরিবর্তন) Step-Up 2FA বাধ্যতামূলক",
    );
  });
});

describe("FOLLOWUP76 — /dashboard/users createUserAccount & resetUserPassword Step-Up guards", () => {
  it("pins createUserAccount and resetUserPassword to requireStepUp: true with actionScopes and stepUpRequired forwarding", () => {
    const usersActionSrc = readFileSync(
      resolve(process.cwd(), "app/actions/users.ts"),
      "utf8",
    );

    const createBlock = usersActionSrc.slice(
      usersActionSrc.indexOf("export async function createUserAccount"),
      usersActionSrc.indexOf("export async function updateUserAccount"),
    );
    expect(createBlock).toContain("requireStepUp: true");
    expect(createBlock).toContain('actionScope: "user.create_account"');
    expect(createBlock).toContain("stepUpRequired: guard.stepUpRequired");
    expect(createBlock).toContain("actionScope: guard.actionScope");

    const resetBlock = usersActionSrc.slice(
      usersActionSrc.indexOf("export async function resetUserPassword"),
      usersActionSrc.indexOf("export async function deleteUserAccount"),
    );
    expect(resetBlock).toContain("requireStepUp: true");
    expect(resetBlock).toContain('actionScope: "user.reset_password"');
    expect(resetBlock).toContain("stepUpRequired: guard.stepUpRequired");
    expect(resetBlock).toContain("actionScope: guard.actionScope");
  });

  it("enforces policy ON and allows policy OFF for user.create_account and user.reset_password while keeping RBAC intact", async () => {
    const adminCtx = makeCtx("admin");
    const teacherCtx = makeCtx("teacher");

    for (const cfg of [
      {
        permissions: ["user.create", "user.edit"],
        actionScope: "user.create_account",
      },
      {
        permissions: ["user.reset", "user.edit"],
        actionScope: "user.reset_password",
      },
    ]) {
      const blockedOn = await evaluatePermissionAndStepUp(
        adminCtx,
        {
          userId: adminCtx.userId,
          madrasaId: adminCtx.madrasaId,
          permissions: cfg.permissions,
          roles: ["super_admin", "admin", "muhtamim"],
          requireStepUp: true,
          actionScope: cfg.actionScope,
        },
        true,
      );
      expect(blockedOn.allowed).toBe(false);
      expect(blockedOn.stepUpRequired).toBe(true);
      expect(blockedOn.errorCode).toBe("STEP_UP_REQUIRED");
      expect(blockedOn.actionScope).toBe(cfg.actionScope);

      const allowedOff = await evaluatePermissionAndStepUp(
        adminCtx,
        {
          userId: adminCtx.userId,
          madrasaId: adminCtx.madrasaId,
          permissions: cfg.permissions,
          roles: ["super_admin", "admin", "muhtamim"],
          requireStepUp: true,
          actionScope: cfg.actionScope,
        },
        false,
      );
      expect(allowedOff.allowed).toBe(true);

      const forbiddenForTeacher = await evaluatePermissionAndStepUp(
        teacherCtx,
        {
          userId: teacherCtx.userId,
          madrasaId: teacherCtx.madrasaId,
          permissions: cfg.permissions,
          roles: ["super_admin", "admin", "muhtamim"],
          requireStepUp: true,
          actionScope: cfg.actionScope,
        },
        false,
      );
      expect(forbiddenForTeacher.allowed).toBe(false);
      expect(forbiddenForTeacher.errorCode).toBe("FORBIDDEN");
    }
  });

  it("recognizes stepUpRequired responses in useStepUpAction and wires UserManagementClient to the shared modal", () => {
    expect(isStepUpRequiredResponse({ stepUpRequired: true, actionScope: "user.create_account" })).toBe(true);
    expect(isStepUpRequiredResponse({ errorCode: "STEP_UP_REQUIRED" })).toBe(true);
    expect(isStepUpRequiredResponse({ code: "STEP_UP_REQUIRED" })).toBe(true);
    expect(isStepUpRequiredResponse({ error: "সাধারণ ত্রুটি" })).toBe(false);
    expect(isStepUpRequiredResponse(null)).toBe(false);

    const clientSrc = readFileSync(
      resolve(process.cwd(), "app/dashboard/users/UserManagementClient.tsx"),
      "utf8",
    );
    expect(clientSrc).toContain("useStepUpAction");
    expect(clientSrc).toContain("runWithStepUp");
    expect(clientSrc).toContain('actionScope: "user.create_account"');
    expect(clientSrc).toContain('actionScope: "user.reset_password"');
    expect(clientSrc).toContain("{stepUpModal}");
  });
});

describe("FOLLOWUP78 — Atomic combined tenant security policy save", () => {
  it("persists enforceCritical: false alongside maskingPolicy changes in a single mergeJsonStore write (no lost-update race)", async () => {
    vi.resetModules();

    let remoteSecurityStore: Record<string, any> = {
      user_security_profiles: { "user-1": { roles: ["admin"] } },
      step_up_policy: {
        enforceCritical: true,
        tokenTtlSeconds: 300,
        allowedChannels: ["totp", "sms", "email"],
      },
      masking_policy: {
        enforceMasking: true,
        watermarkExports: true,
        requireAuditOnExport: true,
      },
    };
    let mergeCallCount = 0;

    // Simulate an async read-then-write DB store with a microtask yield between read and write
    // (the exact condition under which two concurrent mergeJsonStore calls overwrite each other).
    vi.doMock("@/lib/madrasa-store", () => ({
      readJsonStore: async () => structuredClone(remoteSecurityStore),
      mergeJsonStore: async (
        _madrasaId: string,
        _kind: string,
        updater: (cur: Record<string, any>) => Record<string, any>,
      ) => {
        mergeCallCount += 1;
        const snapshot = structuredClone(remoteSecurityStore);
        await Promise.resolve();
        const next = updater(snapshot);
        await Promise.resolve();
        remoteSecurityStore = structuredClone(next);
        return structuredClone(remoteSecurityStore);
      },
    }));

    try {
      const mod = await import("@/lib/step-up-auth");

      // 1. Confirm the old two-concurrent-saves shape actually loses one key under async read-modify-write
      await Promise.all([
        mod.saveTenantStepUpPolicy("m-race", { enforceCritical: false }),
        mod.saveTenantMaskingPolicy("m-race", { enforceMasking: false }),
      ]);
      // Because saveTenantMaskingPolicy read the pre-save snapshot and wrote second, step_up_policy reverted to true!
      expect(remoteSecurityStore.step_up_policy.enforceCritical).toBe(true);

      // Reset to ON and verify the new atomic combined saver
      remoteSecurityStore.step_up_policy.enforceCritical = true;
      remoteSecurityStore.masking_policy.enforceMasking = true;
      mergeCallCount = 0;

      const saved = await mod.saveTenantSecurityPolicies("m-race", {
        stepUpPolicy: { enforceCritical: false },
        maskingPolicy: { enforceMasking: false, watermarkExports: false },
      });

      expect(mergeCallCount).toBe(1);
      expect(saved.stepUpPolicy.enforceCritical).toBe(false);
      expect(saved.maskingPolicy.enforceMasking).toBe(false);
      expect(saved.maskingPolicy.watermarkExports).toBe(false);
      expect(remoteSecurityStore.step_up_policy.enforceCritical).toBe(false);
      expect(remoteSecurityStore.masking_policy.enforceMasking).toBe(false);
      expect(remoteSecurityStore.masking_policy.watermarkExports).toBe(false);
      expect(remoteSecurityStore.user_security_profiles).toEqual({
        "user-1": { roles: ["admin"] },
      });

      // Reloading via readers reflects both updated flags
      expect((await mod.getTenantStepUpPolicy("m-race")).enforceCritical).toBe(false);
      expect((await mod.getTenantMaskingPolicy("m-race")).enforceMasking).toBe(false);

      // 2. Partial masking save preserves existing enforceCritical: false
      await mod.saveTenantSecurityPolicies("m-race", {
        maskingPolicy: { requireAuditOnExport: false },
      });
      expect((await mod.getTenantStepUpPolicy("m-race")).enforceCritical).toBe(false);
      expect((await mod.getTenantMaskingPolicy("m-race")).requireAuditOnExport).toBe(false);

      // 3. Turning Step-Up back ON persists while keeping masking toggles intact
      await mod.saveTenantSecurityPolicies("m-race", {
        stepUpPolicy: { enforceCritical: true },
      });
      expect((await mod.getTenantStepUpPolicy("m-race")).enforceCritical).toBe(true);
      expect((await mod.getTenantMaskingPolicy("m-race")).enforceMasking).toBe(false);
    } finally {
      vi.doUnmock("@/lib/madrasa-store");
      vi.resetModules();
    }
  });

  it("wires both update_tenant_policy entry points to saveTenantSecurityPolicies with no concurrent Promise.all pair", () => {
    const routeSrc = readFileSync(
      resolve(process.cwd(), "app/api/auth/mfa/setup/route.ts"),
      "utf8",
    );
    const routePolicyBlock = routeSrc.slice(
      routeSrc.indexOf('action === "update_tenant_policy"'),
    );
    expect(routePolicyBlock).toContain("saveTenantSecurityPolicies(");
    expect(routePolicyBlock).not.toContain("saveTenantStepUpPolicy");
    expect(routePolicyBlock).not.toContain("saveTenantMaskingPolicy");

    const actionSrc = readFileSync(
      resolve(process.cwd(), "app/actions/security.ts"),
      "utf8",
    );
    const actionPolicyBlock = actionSrc.slice(
      actionSrc.indexOf("export async function updateTenantSecurityPolicyAction"),
      actionSrc.indexOf("export async function createStepUpChallengeAction"),
    );
    expect(actionPolicyBlock).toContain("saveTenantSecurityPolicies(");
    expect(actionPolicyBlock).not.toContain("saveTenantStepUpPolicy");
    expect(actionPolicyBlock).not.toContain("saveTenantMaskingPolicy");
  });
});
