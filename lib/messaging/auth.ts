import type { NextRequest, NextResponse } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  type MobileAuthContext,
} from "@/lib/mobile-api";
import { resolveMobileTeacherScope } from "@/lib/mobile-academic-guard";
import { resolvePortalGuardianStudentIds } from "@/lib/mobile-hr-guard";
import { studentRoles, teacherRoles } from "@/lib/portal/rules";
import {
  getMessagingAccessControl,
  resolveEffectiveTeacherMessagingScope,
} from "./settings";
import type { MessagingActor, MessagingActorKind, ParticipantRole } from "./types";

const ADMIN_MESSAGING_ROLES = new Set([
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
]);
const OFFICE_MESSAGING_ROLES = new Set(["office_staff"]);
const TEACHER_MESSAGING_ROLES = new Set(teacherRoles.map((r) => r.toLowerCase()));
const GUARDIAN_MESSAGING_ROLES = new Set(studentRoles.map((r) => r.toLowerCase()));
const COMM_STAFF_PERMISSIONS = new Set(["communication.send", "communication.manage"]);

export type MessagingAccessMode = "read" | "write";

function normalizeLowerList(values?: Array<string | null | undefined>): string[] {
  if (!Array.isArray(values)) return [];
  return Array.from(
    new Set(
      values
        .map((v) => String(v || "").trim().toLowerCase())
        .filter(Boolean),
    ),
  );
}

/**
 * Explicit permission denials ALWAYS win over roles across guardian, teacher, and admin callers.
 */
export function isExplicitlyDeniedMessaging(
  mode: MessagingAccessMode,
  permissions: string[],
  deniedPermissions: string[],
): boolean {
  const denied = new Set(normalizeLowerList(deniedPermissions));
  const perms = new Set(normalizeLowerList(permissions));

  if (denied.has("messaging.access")) return true;
  if (mode === "write" && denied.has("messaging.send")) return true;
  if (mode === "write" && denied.has("communication.send")) return true;
  if (mode === "read" && denied.has("communication.view")) return true;
  if (
    denied.has("communication.manage") &&
    !perms.has("communication.send") &&
    !perms.has("messaging.send")
  ) {
    return true;
  }
  return false;
}

function classifyActorRole(
  roles: string[],
  permissions: string[],
  deniedPermissions: string[],
): { kind: MessagingActorKind; participantRole: ParticipantRole } | null {
  const denied = new Set(normalizeLowerList(deniedPermissions));
  const hasAdminRole = roles.some((r) => ADMIN_MESSAGING_ROLES.has(r));
  const hasOfficeRole = roles.some((r) => OFFICE_MESSAGING_ROLES.has(r));
  const hasTeacherRole = roles.some((r) => TEACHER_MESSAGING_ROLES.has(r));
  const hasGuardianRole = roles.some((r) => GUARDIAN_MESSAGING_ROLES.has(r));
  const hasCommPerm = permissions.some(
    (p) => COMM_STAFF_PERMISSIONS.has(p) && !denied.has(p),
  );

  if (hasAdminRole) {
    return { kind: "admin", participantRole: "admin" };
  }
  if (hasOfficeRole) {
    return { kind: "admin", participantRole: "office" };
  }
  if (hasTeacherRole) {
    return { kind: "teacher", participantRole: "teacher" };
  }
  if (hasGuardianRole) {
    return { kind: "guardian", participantRole: "guardian" };
  }
  if (hasCommPerm) {
    return { kind: "admin", participantRole: "office" };
  }
  return null;
}

export interface MobileMessagingAuthSuccess {
  ok: true;
  ctx: MobileAuthContext;
  db: any;
  actor: MessagingActor;
}

export type MobileMessagingAuthResult =
  | MobileMessagingAuthSuccess
  | { ok: false; response: NextResponse };

export async function authenticateMobileMessaging(
  req: NextRequest,
  mode: MessagingAccessMode,
): Promise<MobileMessagingAuthResult> {
  const auth = await authenticateMobileRequest(req, {
    module: "communication",
    requireWrite: mode === "write",
    allowPortalRoles: true,
    portalScoped: true,
  });
  if (!auth.ok) return auth;

  const { ctx, adminClient: db } = auth;
  const madrasaId = ctx.madrasaId;

  if (
    !ctx.permCtx ||
    ctx.permCtx.status !== "ACTIVE" ||
    !ctx.userRow ||
    String(ctx.userRow.madrasa_id || "") !== madrasaId
  ) {
    return {
      ok: false,
      response: mobileError("অ্যাকাউন্ট সক্রিয় নয় বা প্রতিষ্ঠানের সাথে যুক্ত নয়।", 403, "FORBIDDEN"),
    };
  }

  const roles = normalizeLowerList([
    ctx.userRow?.role,
    ctx.role,
    ...(ctx.roles || []),
    ctx.permCtx?.role,
    ctx.permCtx?.profile?.primaryRole,
    ...(ctx.permCtx?.roles || []),
  ]);
  const permissions = normalizeLowerList([
    ...(ctx.permissions || []),
    ...(ctx.permCtx?.summary?.effectivePermissions || []),
  ]);
  const deniedPermissions = normalizeLowerList([
    ...(ctx.deniedPermissions || []),
    ...(ctx.permCtx?.summary?.deniedPermissions || []),
  ]);

  if (isExplicitlyDeniedMessaging(mode, permissions, deniedPermissions)) {
    return {
      ok: false,
      response: mobileError(
        "বার্তা আদান-প্রদানের অনুমতি বাতিল করা হয়েছে।",
        403,
        "PERMISSION_DENIED",
      ),
    };
  }

  const classified = classifyActorRole(roles, permissions, deniedPermissions);
  if (!classified) {
    return {
      ok: false,
      response: mobileError(
        "এই মেসেজিং মডিউলে আপনার প্রয়োজনীয় অনুমতি নেই।",
        403,
        "PERMISSION_DENIED",
      ),
    };
  }

  let linkedStudentIds: Set<string> | null = null;
  let allowedClassIds: Set<string> | null = null;
  let messagingBlocked = false;

  if (classified.kind === "guardian") {
    const resolved = await resolvePortalGuardianStudentIds(auth).catch(() => null);
    if (!resolved) {
      return {
        ok: false,
        response: mobileError("অভিভাবক অ্যাকাউন্ট যাচাই করা যায়নি।", 403, "FORBIDDEN"),
      };
    }
    linkedStudentIds = resolved;
  } else if (classified.kind === "teacher") {
    const scope = await resolveMobileTeacherScope(db, madrasaId, ctx, {
      includePortalScope: true,
    });
    const classIds = new Set<string>(scope.allowedClassIds);
    if (!scope.isTeacherScoped && ctx.permCtx && ctx.user && ctx.userRow) {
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
          if (c?.id) classIds.add(String(c.id));
        }
      } catch {
        // Fail closed to empty set
      }
    }
    const controlled = await applyTeacherAccessControl(db, madrasaId, ctx.userId, classIds);
    allowedClassIds = controlled.allowedClassIds;
    messagingBlocked = controlled.blocked;
  }

  const name =
    String(
      ctx.permCtx?.profile?.fullName ||
        ctx.userRow?.full_name ||
        ctx.email ||
        "",
    ).trim() ||
    (classified.kind === "guardian"
      ? "সম্মানিত অভিভাবক"
      : classified.kind === "teacher"
        ? "উস্তাদ"
        : "মাদরাসা অফিস");

  return {
    ok: true,
    ctx,
    db,
    actor: {
      madrasaId,
      userId: ctx.userId,
      name,
      email: ctx.email || null,
      kind: classified.kind,
      participantRole: classified.participantRole,
      linkedStudentIds,
      allowedClassIds,
      messagingBlocked,
      roles,
      permissions,
      deniedPermissions,
    },
  };
}

async function applyTeacherAccessControl(
  db: any,
  madrasaId: string,
  teacherUserId: string,
  defaultClassIds: Set<string>,
): Promise<{ allowedClassIds: Set<string>; blocked: boolean }> {
  const { config } = await getMessagingAccessControl(madrasaId);
  const rule = config.teacherRules?.[teacherUserId];
  if (!rule || rule.mode === "INHERIT") {
    return { allowedClassIds: defaultClassIds, blocked: false };
  }
  if (rule.mode === "BLOCKED") {
    return { allowedClassIds: new Set(), blocked: true };
  }

  // CUSTOM mode: strictly validate classIds against this tenant's classes table
  let validTenantClassIds: Set<string> | undefined;
  try {
    const { data: clsRows } = await db
      .from("classes")
      .select("id, madrasa_id")
      .eq("madrasa_id", madrasaId);
    validTenantClassIds = new Set(
      (Array.isArray(clsRows) ? clsRows : [])
        .filter((c: any) => c?.id && String(c.madrasa_id || "") === madrasaId)
        .map((c: any) => String(c.id)),
    );
  } catch {
    validTenantClassIds = new Set();
  }

  const resolved = resolveEffectiveTeacherMessagingScope(
    teacherUserId,
    defaultClassIds,
    config,
    validTenantClassIds,
  );
  return { allowedClassIds: resolved.allowedClassIds, blocked: resolved.blocked };
}

/**
 * Only senior admin roles (super_admin, admin, muhtamim, naib_muhtamim) without explicit
 * communication.manage / messaging.access denial can manage tenant messaging access control.
 */
export function canManageMessagingAccessControl(actor: MessagingActor): boolean {
  const denied = new Set(normalizeLowerList(actor.deniedPermissions));
  if (denied.has("communication.manage") || denied.has("messaging.access")) {
    return false;
  }
  return actor.roles.some((r) => ADMIN_MESSAGING_ROLES.has(r.toLowerCase()));
}

export type WebMessagingAuthResult =
  | { ok: true; db: any; actor: MessagingActor }
  | {
      ok: false;
      status: 401 | 403;
      code: "UNAUTHORIZED" | "PERMISSION_DENIED" | "FORBIDDEN" | "SUBSCRIPTION_READ_ONLY";
      error: string;
    };

export async function resolveWebMessagingActor(
  mode: MessagingAccessMode,
): Promise<WebMessagingAuthResult> {
  const { webIdentity, linkedStudents, teacherScope } = await import("@/lib/portal/identity");
  const i = await webIdentity();
  if (!i || !i.tenant || !i.user?.id || !i.userRow || !i.perms) {
    return {
      ok: false,
      status: 401,
      code: "UNAUTHORIZED",
      error: "অননুমোদিত অ্যাক্সেস। অনুগ্রহ করে লগইন করুন।",
    };
  }

  const madrasaId = String(i.tenant);
  if (i.perms.status !== "ACTIVE" || String(i.userRow.madrasa_id || "") !== madrasaId) {
    return {
      ok: false,
      status: 403,
      code: "FORBIDDEN",
      error: "অ্যাকাউন্ট সক্রিয় নয় বা প্রতিষ্ঠানের সাথে যুক্ত নয়।",
    };
  }

  const roles = normalizeLowerList([
    i.userRow?.role,
    i.perms?.role,
    i.perms?.profile?.primaryRole,
    ...(i.perms?.roles || []),
  ]);

  // Batch 29B: Block messaging writes when subscription is read_only (soft message for portal users).
  // Fail-open on subscription lookup failure; platform admins bypass.
  if (mode === "write" && i.userRow?.is_platform_admin !== true) {
    try {
      const [{ getMadrasaSubscriptionBundle }, subLib] = await Promise.all([
        import("@/lib/subscription-server"),
        import("@/lib/subscription"),
      ]);
      const subBundle = await getMadrasaSubscriptionBundle(madrasaId, i.db);
      if (subBundle.effective.access === "read_only") {
        const isPortal = roles.some(
          (r) => GUARDIAN_MESSAGING_ROLES.has(r) || TEACHER_MESSAGING_ROLES.has(r),
        );
        return {
          ok: false,
          status: 403,
          code: "SUBSCRIPTION_READ_ONLY",
          error: isPortal
            ? subLib.formatPortalReadOnlyErrorMessageBn()
            : subLib.formatReadOnlyErrorMessageBn(subBundle.settings.whatsappNumber),
        };
      }
      if (subBundle.effective.access === "blocked") {
        return {
          ok: false,
          status: 403,
          code: "FORBIDDEN",
          error:
            subBundle.effective.phase === "suspended"
              ? subLib.formatSuspendedErrorMessageBn(subBundle.settings.whatsappNumber)
              : subLib.formatBlockedErrorMessageBn(subBundle.settings.whatsappNumber),
        };
      }
    } catch {
      // Fail-open: never block messaging on transient subscription lookup failure
    }
  }
  const permissions = normalizeLowerList(i.perms.summary?.effectivePermissions || []);
  const deniedPermissions = normalizeLowerList(i.perms.summary?.deniedPermissions || []);

  if (isExplicitlyDeniedMessaging(mode, permissions, deniedPermissions)) {
    return {
      ok: false,
      status: 403,
      code: "PERMISSION_DENIED",
      error: "বার্তা আদান-প্রদানের অনুমতি বাতিল করা হয়েছে।",
    };
  }

  const classified = classifyActorRole(roles, permissions, deniedPermissions);
  if (!classified) {
    return {
      ok: false,
      status: 403,
      code: "PERMISSION_DENIED",
      error: "এই মেসেজিং মডিউলে আপনার প্রয়োজনীয় অনুমতি নেই।",
    };
  }

  let linkedStudentIds: Set<string> | null = null;
  let allowedClassIds: Set<string> | null = null;
  let messagingBlocked = false;

  if (classified.kind === "guardian") {
    const linked = await linkedStudents(i);
    if (linked.isAdminPreview) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        error: "অভিভাবক অ্যাকাউন্টের সাথে কোনো শিক্ষার্থী সংযুক্ত নেই।",
      };
    }
    linkedStudentIds = new Set(
      (linked.students || []).map((s: any) => String(s?.id || "").trim()).filter(Boolean),
    );
  } else if (classified.kind === "teacher") {
    const scope = await teacherScope(i);
    const defaultClassIds = new Set<string>(
      (scope.classes || []).map((c: any) => String(c?.id || "").trim()).filter(Boolean),
    );
    const controlled = await applyTeacherAccessControl(
      i.db,
      madrasaId,
      String(i.user.id),
      defaultClassIds,
    );
    allowedClassIds = controlled.allowedClassIds;
    messagingBlocked = controlled.blocked;
  }

  const name =
    String(
      i.perms.profile?.fullName ||
        i.userRow?.full_name ||
        i.user?.email ||
        "",
    ).trim() ||
    (classified.kind === "guardian"
      ? "সম্মানিত অভিভাবক"
      : classified.kind === "teacher"
        ? "উস্তাদ"
        : "মাদরাসা অফিস");

  return {
    ok: true,
    db: i.db,
    actor: {
      madrasaId,
      userId: String(i.user.id),
      name,
      email: i.user?.email ? String(i.user.email) : null,
      kind: classified.kind,
      participantRole: classified.participantRole,
      linkedStudentIds,
      allowedClassIds,
      messagingBlocked,
      roles,
      permissions,
      deniedPermissions,
    },
  };
}
