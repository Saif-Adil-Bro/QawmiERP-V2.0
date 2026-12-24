import type { NextRequest, NextResponse } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  type MobileAuthContext,
} from "@/lib/mobile-api";
import { MODULE_POLICIES, type ModuleKey } from "@/lib/action-authorization";
import { studentRoles } from "@/lib/portal/rules";
import { canViewUnmaskedField } from "@/lib/pii-masking";
import { STEP_UP_HEADER_NAME, verifyStepUpToken } from "@/lib/step-up-auth";
import { resolveMobileTeacherScope } from "@/lib/mobile-academic-guard";
import {
  GATE_OVERRIDE_ADMIN_ROLES,
  type GatePassActorInfo,
  type GatePassOverrideVerificationResult,
  isReadOnlySafetyTeacher,
  isRestrictedTeacherActor,
  NON_RESTRICTED_GATE_ROLES,
  normalizeLowerList,
  RESTRICTED_TEACHER_ROLES,
} from "@/lib/gate-pass-service";

const GUARDIAN_STUDENT_ROLES = new Set(studentRoles.map((r) => r.toLowerCase()));

export type MobileGatePassMode = "read" | "write" | "approve";

export interface MobileGatePassAuthSuccess {
  ok: true;
  ctx: MobileAuthContext;
  db: any;
  madrasaId: string;
  actor: GatePassActorInfo;
  actorName: string;
  restrictedTeacherClassIds: Set<string> | null;
  allowUnmaskedPii: boolean;
}

export type MobileGatePassAuthResult =
  | MobileGatePassAuthSuccess
  | { ok: false; response: NextResponse };

export async function authenticateMobileGatePass(
  req: NextRequest,
  mode: MobileGatePassMode,
): Promise<MobileGatePassAuthResult> {
  const moduleKey: ModuleKey =
    mode === "read"
      ? "attendanceRead"
      : mode === "approve"
        ? "attendanceApprove"
        : "attendance";

  const auth = await authenticateMobileRequest(req, {
    module: moduleKey,
    requireWrite: mode !== "read",
    allowPortalRoles: true,
  });
  if (!auth.ok) return auth;

  const { ctx, adminClient: db } = auth;
  const madrasaId = ctx.madrasaId;

  const roles = Array.from(
    new Set(
      normalizeLowerList([
        ctx.userRow?.role,
        ctx.role,
        ...(ctx.roles || []),
        ctx.permCtx?.role,
        ctx.permCtx?.profile?.primaryRole,
        ...(ctx.permCtx?.roles || []),
      ]),
    ),
  );
  const permissions = Array.from(
    new Set(
      normalizeLowerList([
        ...(ctx.permissions || []),
        ...(ctx.permCtx?.summary?.effectivePermissions || []),
      ]),
    ),
  );
  const deniedPermissions = Array.from(
    new Set(
      normalizeLowerList([
        ...(ctx.deniedPermissions || []),
        ...(ctx.permCtx?.summary?.deniedPermissions || []),
      ]),
    ),
  );
  const deniedSet = new Set(deniedPermissions);

  // 1. Guardian / student portal is fully closed (403)
  const hasGuardianOrStudentRole = roles.some((r) => GUARDIAN_STUDENT_ROLES.has(r));
  const hasGateStaffRole = roles.some(
    (r) => NON_RESTRICTED_GATE_ROLES.has(r) || RESTRICTED_TEACHER_ROLES.has(r),
  );
  if (hasGuardianOrStudentRole && !hasGateStaffRole) {
    return {
      ok: false,
      response: mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED"),
    };
  }

  // Portal callers must have an active tenant-matched account
  if (
    ctx.isPortalUser &&
    (!ctx.permCtx || ctx.permCtx.status !== "ACTIVE" || ctx.userRow?.madrasa_id !== madrasaId)
  ) {
    return {
      ok: false,
      response: mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED"),
    };
  }

  // 2. Enforce module policy + explicit denial wins across ALL modes (including portal GET)
  const policy = MODULE_POLICIES[moduleKey];
  if (policy) {
    const basePerms = policy.permissions || [];
    const checkedPerms =
      mode === "read"
        ? Array.from(new Set([...basePerms, "attendance.view"]))
        : basePerms;
    const hasAllowedPerm = checkedPerms.some(
      (p) => permissions.includes(p) && !deniedSet.has(p),
    );
    const allExplicitlyDenied =
      checkedPerms.length > 0 &&
      (checkedPerms.every((p) => deniedSet.has(p)) ||
        (!hasAllowedPerm && checkedPerms.some((p) => deniedSet.has(p))));
    const isSuperAdmin = roles.includes("super_admin");
    const hasPolicyRole =
      isSuperAdmin ||
      (policy.roles?.some((r) => roles.includes(r.toLowerCase())) ?? false);

    if (allExplicitlyDenied || !(hasPolicyRole || hasAllowedPerm)) {
      return {
        ok: false,
        response: mobileError(
          policy.errorMessage || "এই মডিউলে আপনার প্রয়োজনীয় অনুমতি নেই।",
          403,
          "PERMISSION_DENIED",
        ),
      };
    }
  }

  if (mode === "approve" && isReadOnlySafetyTeacher(roles, permissions, deniedPermissions)) {
    return {
      ok: false,
      response: mobileError(
        "শিক্ষক অনুমোদিত পিক-আপ তালিকা পরিবর্তন করতে পারবেন না — কেবল পঠনযোগ্য।",
        403,
        "PERMISSION_DENIED",
      ),
    };
  }

  // 3. Restricted teacher class scope (reuses kitab/attendance/portal teacherScope incl. in-charge)
  let restrictedTeacherClassIds: Set<string> | null = null;
  if (isRestrictedTeacherActor(roles, permissions, deniedPermissions)) {
    const scope = await resolveMobileTeacherScope(db, madrasaId, ctx, {
      includePortalScope: true,
    });
    const allowedClassIds = new Set<string>(scope.allowedClassIds);
    if (!scope.isTeacherScoped && ctx.permCtx && ctx.user && ctx.userRow) {
      // Teacher may also hold a non-gate academic role (e.g. exam_manager / academic.manage)
      // that caused resolveMobileTeacherScope to return unscoped, yet gate policy still
      // treats them as class-scoped. Resolve classes directly via portal teacherScope.
      try {
        const { teacherScope } = await import("@/lib/portal/identity");
        const portal = await teacherScope({
          db,
          tenant: madrasaId,
          user: ctx.user,
          userRow: ctx.userRow,
          perms: ctx.permCtx,
        });
        for (const c of portal.classes || []) {
          if (c?.id) allowedClassIds.add(String(c.id));
        }
      } catch {
        // Fail closed to empty set
      }
    }
    restrictedTeacherClassIds = allowedClassIds;
  }

  // 4. Server-derived actor name (never trust client identity)
  const actorName =
    String(
      ctx.permCtx?.profile?.fullName ||
        ctx.userRow?.full_name ||
        ctx.email ||
        "",
    ).trim() || "গেটে কর্তব্যরত উস্তাদ";

  const allowUnmaskedPii = canViewUnmaskedField(
    ctx.permCtx?.summary,
    "attendance",
    "phone",
  );

  return {
    ok: true,
    ctx,
    db,
    madrasaId,
    actor: {
      userId: ctx.userId,
      email: ctx.email,
      name: actorName,
      role: ctx.role || roles[0] || null,
      roles,
      permissions,
      deniedPermissions,
    },
    actorName,
    restrictedTeacherClassIds,
    allowUnmaskedPii,
  };
}

/**
 * Verifies unauthorized-pickup override on mobile:
 * - Explicit denial of `attendance.approve` or `gate_pass.override` wins (403 PERMISSION_DENIED)
 * - Caller must hold an admin role in GATE_OVERRIDE_ADMIN_ROLES (403 PERMISSION_DENIED)
 * - CRITICAL Step-Up token for scope `gate_pass.override` must validate (403 STEP_UP_REQUIRED)
 */
export async function verifyMobileGatePassOverride(params: {
  req: NextRequest;
  ctx: MobileAuthContext;
  roles: string[];
  deniedPermissions: string[];
  bodyStepUpToken?: unknown;
}): Promise<GatePassOverrideVerificationResult> {
  const { req, ctx, roles, deniedPermissions, bodyStepUpToken } = params;
  const deniedSet = new Set(normalizeLowerList(deniedPermissions));

  if (deniedSet.has("attendance.approve") || deniedSet.has("gate_pass.override")) {
    return {
      allowed: false,
      status: 403,
      errorCode: "PERMISSION_DENIED",
      error: "গেট-পাস ওভাররাইডের অনুমতি বাতিল করা হয়েছে।",
    };
  }

  if (!roles.some((r) => GATE_OVERRIDE_ADMIN_ROLES.has(r))) {
    return {
      allowed: false,
      status: 403,
      errorCode: "PERMISSION_DENIED",
      error: "অনুমোদিত তালিকার বাইরে গেট-পাস ওভাররাইডের অনুমতি কেবল প্রশাসনের আছে।",
    };
  }

  const fromBody =
    typeof bodyStepUpToken === "string" && bodyStepUpToken.trim()
      ? bodyStepUpToken.trim()
      : null;
  const fromHeader = (req.headers.get(STEP_UP_HEADER_NAME) || "").trim() || null;
  const token = fromBody || fromHeader;

  const verified = await verifyStepUpToken({
    token,
    userId: ctx.userId,
    madrasaId: ctx.madrasaId,
    actionScope: "gate_pass.override",
  });
  if (!verified.valid) {
    return {
      allowed: false,
      status: 403,
      errorCode: "STEP_UP_REQUIRED",
      stepUpRequired: true,
      actionScope: "gate_pass.override",
      error:
        "অনুমোদিত তালিকার বাইরের গ্রহণকারীর জন্য ওভাররাইড দিতে ২-ধাপ যাচাইকরণ (Step-Up) আবশ্যক।",
    };
  }

  return { allowed: true };
}
