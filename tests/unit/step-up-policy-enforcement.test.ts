import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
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
