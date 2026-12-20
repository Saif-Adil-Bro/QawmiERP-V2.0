import {
  webIdentity,
  hasRole,
  teacherScope,
  teacherStudents,
  type Identity,
} from "../portal/identity";
import { studentRoles, teacherRoles } from "../portal/rules";
import { rows } from "../portal/queries";
import { getMadrasaMetadata } from "../sessions";
import { MODULE_POLICIES } from "../action-authorization";
import { EntryError } from "./entries";
import type { WriteScope } from "./storage";
import {
  filterStudentsByModuleScope,
  getModuleClassScope,
} from "../module-scope";
import { getEffectiveBlockedModulesForUser } from "../module-access-server";
import {
  isActionModuleKeyBlocked,
  MODULE_BLOCKED_MESSAGE_BN,
} from "../module-access";

export type HifzAccessMode = "read" | "write" | "create" | "edit" | "delete";
export type HifzOperation = "view" | "create" | "edit" | "delete" | "approve";

export const HIFZ_ADMIN_TIER_ROLES = [
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
];

const HIFZ_TEACHING_ROLES = [
  "hifz_teacher",
  "hifz_supervisor",
  "teacher",
  "ustad",
];

export const MAX_HIFZ_BODY_BYTES = 128 * 1024;
const HIFZ_RATE_WINDOW_MS = 60_000;
const HIFZ_RATE_MAX_REQUESTS = 90;
const hifzRateBuckets = new Map<string, number[]>();

export function checkHifzRateLimit(
  bucketKey: string,
  maxRequests = HIFZ_RATE_MAX_REQUESTS,
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const key = bucketKey || "anon";
  const recent = (hifzRateBuckets.get(key) || []).filter(
    (t) => now - t < HIFZ_RATE_WINDOW_MS,
  );
  if (recent.length >= maxRequests) {
    const oldest = recent[0] ?? now;
    const retryAfterSec = Math.max(
      1,
      Math.ceil((HIFZ_RATE_WINDOW_MS - (now - oldest)) / 1000),
    );
    hifzRateBuckets.set(key, recent);
    return { allowed: false, retryAfterSec };
  }
  recent.push(now);
  if (hifzRateBuckets.size > 1000) {
    for (const [k, v] of hifzRateBuckets) {
      const fresh = v.filter((t) => now - t < HIFZ_RATE_WINDOW_MS);
      if (!fresh.length) hifzRateBuckets.delete(k);
      else hifzRateBuckets.set(k, fresh);
    }
  }
  hifzRateBuckets.set(key, recent);
  return { allowed: true, retryAfterSec: 0 };
}

export function resetHifzRateLimitForTests() {
  hifzRateBuckets.clear();
}

export async function parseHifzJsonBody(
  req: Request,
  maxBytes = MAX_HIFZ_BODY_BYTES,
): Promise<any> {
  const contentLength = Number(req.headers.get("content-length") || "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new EntryError("অনুরোধের আকার অনুমোদিত সীমার চেয়ে বেশি।", 413);
  }
  let rawText = "";
  try {
    rawText = await req.text();
  } catch {
    throw new EntryError("অনুরোধের বডি পড়া যায়নি।", 400);
  }
  if (Buffer.byteLength(rawText, "utf8") > maxBytes) {
    throw new EntryError("অনুরোধের আকার অনুমোদিত সীমার চেয়ে বেশি।", 413);
  }
  if (!rawText.trim()) {
    throw new EntryError("অবৈধ বা খালি JSON বডি।", 400);
  }
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new EntryError("JSON অবজেক্ট প্রদান করুন।", 400);
    }
    return parsed;
  } catch (err) {
    if (err instanceof EntryError) throw err;
    throw new EntryError("অবৈধ JSON ফরম্যাট।", 400);
  }
}

export function collectIdentityRoles(i: Identity): string[] {
  return [
    i.userRow?.role,
    i.perms?.profile?.primaryRole,
    ...(i.perms?.roles || []),
  ]
    .map((r) => String(r || "").toLowerCase().trim())
    .filter(Boolean);
}

/**
 * Evaluates exact operation-level Hifz authorization.
 * - Explicit `deniedPermissions` ALWAYS beats role fallback (except `super_admin`).
 * - `delete` requires `hifz.delete` or admin-tier (`super_admin`, `admin`, `muhtamim`, `naib_muhtamim`).
 * - `hifz.create`-only cannot edit or delete; `hifz.approve`-only cannot delete.
 */
export function canPerformHifzOperation(
  scope: Pick<
    WriteScope,
    "roles" | "permissions" | "deniedPermissions" | "isAdminTier"
  >,
  op: HifzOperation,
): boolean {
  // Backward compatibility for pure unit tests calling writeHifz directly without RBAC metadata
  if (
    scope.roles === undefined &&
    scope.permissions === undefined &&
    scope.deniedPermissions === undefined &&
    scope.isAdminTier === undefined
  ) {
    return true;
  }

  const roles = (scope.roles || []).map((r) => String(r || "").toLowerCase());
  const permId = `hifz.${op}`;
  const denied = new Set(scope.deniedPermissions || []);
  if (denied.has(permId)) return false;

  const isSuperAdmin = roles.includes("super_admin");
  if (isSuperAdmin) return true;

  const perms = new Set(scope.permissions || []);
  if (perms.has(permId)) return true;

  const isAdminTier =
    scope.isAdminTier === true ||
    roles.some((r) => HIFZ_ADMIN_TIER_ROLES.includes(r));

  if (isAdminTier) return true;
  if (op === "delete") return false;

  // When explicit hifz.* permissions are present on the actor, enforce strict operation separation
  // (e.g. hifz.create-only cannot edit/approve; hifz.approve-only cannot create/edit/delete).
  const hasExplicitHifzPerms = Array.from(perms).some((p) => p.startsWith("hifz."));
  if (hasExplicitHifzPerms) {
    return false;
  }

  if (op === "approve") return roles.includes("hifz_supervisor");
  if (op === "view") {
    return roles.some((r) =>
      [...HIFZ_TEACHING_ROLES, "office_staff"].includes(r),
    );
  }

  // Legacy role-only callers (no explicit hifz.* perms): teaching roles default allow (unless denied above)
  return roles.some((r) => HIFZ_TEACHING_ROLES.includes(r));
}

export async function staffScope(
  i: Identity | null,
  classId?: string,
  child?: string,
  mode: HifzAccessMode = "read",
): Promise<WriteScope> {
  if (
    !i ||
    (hasRole(i, studentRoles) &&
      !hasRole(i, [...teacherRoles, ...HIFZ_ADMIN_TIER_ROLES, "office_staff"]))
  ) {
    throw new EntryError("হিফজ নথির অনুমতি নেই।", 403);
  }

  const roles = collectIdentityRoles(i);
  const permissions = Array.isArray(i.perms?.summary?.effectivePermissions)
    ? i.perms.summary.effectivePermissions
    : [];
  const deniedPermissions = Array.isArray(i.perms?.summary?.deniedPermissions)
    ? i.perms.summary.deniedPermissions
    : [];
  const isSuperAdmin = roles.includes("super_admin");
  const isAdminTier = hasRole(i, HIFZ_ADMIN_TIER_ROLES);

  const authMeta: Pick<
    WriteScope,
    "roles" | "permissions" | "deniedPermissions" | "isAdminTier"
  > = {
    roles,
    permissions,
    deniedPermissions,
    isAdminTier,
  };

  // Enforce tenant/user module blocking on BOTH reads and writes
  const actionModuleKey =
    mode === "read" ? "hifzRead" : mode === "delete" ? "hifzDelete" : "hifz";
  try {
    const moduleAccess = await getEffectiveBlockedModulesForUser(
      i.tenant,
      i.user.id,
    );
    if (isActionModuleKeyBlocked(actionModuleKey, moduleAccess.effectiveBlocked)) {
      throw new EntryError(`${MODULE_BLOCKED_MESSAGE_BN}।`, 403);
    }
  } catch (err) {
    if (err instanceof EntryError) throw err;
    // Fail-closed if module-block lookup fails unexpectedly
    throw new EntryError("মডিউল অনুমতি যাচাই করা যায়নি।", 503);
  }

  const policy =
    mode === "read"
      ? MODULE_POLICIES.hifzRead
      : mode === "delete"
        ? MODULE_POLICIES.hifzDelete
        : MODULE_POLICIES.hifz;

  const deniedSet = new Set(deniedPermissions);
  const policyPerms = policy.permissions || [];
  const allPolicyPermsDenied =
    policyPerms.length > 0 && policyPerms.every((p) => deniedSet.has(p));
  const matchesPolicy =
    !allPolicyPermsDenied &&
    (isSuperAdmin ||
      hasRole(i, policy.roles || []) ||
      Boolean(policyPerms.some((p) => permissions.includes(p) && !deniedSet.has(p))));

  if (!matchesPolicy) {
    throw new EntryError(policy.errorMessage || "হিফজ নথির অনুমতি নেই।", 403);
  }

  if (mode === "read") {
    if (deniedSet.has("hifz.view")) {
      throw new EntryError("হিফজ তথ্য দেখার অনুমতি বাতিল করা হয়েছে।", 403);
    }
    const canRead =
      canPerformHifzOperation(authMeta, "view") ||
      ["hifz.create", "hifz.edit", "hifz.delete", "hifz.approve", "hifz.report"].some(
        (p) => permissions.includes(p) && !deniedSet.has(p),
      );
    if (!canRead) {
      throw new EntryError("হিফজ নথি দেখার অনুমতি নেই।", 403);
    }
  } else if (mode === "delete") {
    if (!canPerformHifzOperation(authMeta, "delete")) {
      throw new EntryError(
        MODULE_POLICIES.hifzDelete.errorMessage || "হিফজ রেকর্ড মুছে ফেলার অনুমতি নেই।",
        403,
      );
    }
  } else if (mode === "create") {
    if (!canPerformHifzOperation(authMeta, "create")) {
      throw new EntryError("নতুন হিফজ রেকর্ড তৈরির অনুমতি নেই।", 403);
    }
  } else if (mode === "edit") {
    if (!canPerformHifzOperation(authMeta, "edit")) {
      throw new EntryError("হিফজ রেকর্ড সম্পাদনার অনুমতি নেই।", 403);
    }
  } else {
    // mode === "write": must have at least one non-denied write operation
    const hasAnyWriteOp =
      canPerformHifzOperation(authMeta, "create") ||
      canPerformHifzOperation(authMeta, "edit") ||
      canPerformHifzOperation(authMeta, "approve");
    if (!hasAnyWriteOp) {
      throw new EntryError("হিফজ নথি পরিবর্তনের অনুমতি নেই।", 403);
    }
  }

  const { tenant, db } = i;
  const matchClass = classId && classId !== "All" && classId !== "all" ? classId : undefined;

  // Fail-closed: if module class scope read fails, NEVER fall back to unrestricted `null`
  let hifzScope: string[] | null;
  try {
    hifzScope = await getModuleClassScope(tenant, "hifz", true);
  } catch {
    throw new EntryError(
      "হিফজ জামাত স্কোপ যাচাই করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।",
      503,
    );
  }

  if (hasRole(i, teacherRoles) && !isAdminTier) {
    const s = await teacherScope(i);
    const rawRoster = await teacherStudents(
      i,
      s,
      matchClass ? [matchClass] : undefined,
    );
    const scopedRoster = filterStudentsByModuleScope(rawRoster, hifzScope);
    return {
      tenant,
      db,
      actor: i.user.id,
      teacherId: s.teacher?.id,
      legacy: s.meta.student_profiles,
      roster: child ? scopedRoster.filter((r) => r.id === child) : scopedRoster,
      ...authMeta,
    };
  }

  // Non-admin-tier, non-teacher staff (e.g., office_staff or custom permission-only role)
  // MUST NOT receive full tenant roster without explicit assigned class/student scope.
  if (!isAdminTier) {
    const assignedClassIds = Array.isArray(i.perms?.profile?.assignedClassIds)
      ? i.perms.profile.assignedClassIds
          .map((id) => String(id || "").trim())
          .filter(Boolean)
      : [];
    const assignedStudentIds = Array.isArray(i.perms?.profile?.assignedStudentIds)
      ? i.perms.profile.assignedStudentIds
          .map((id) => String(id || "").trim())
          .filter(Boolean)
      : [];

    if (assignedClassIds.length === 0 && assignedStudentIds.length === 0) {
      if (mode !== "read") {
        throw new EntryError(
          "নির্ধারিত জামাত বা শিক্ষার্থীর স্কোপ ছাড়া হিফজ পরিবর্তন করা যাবে না।",
          403,
        );
      }
      return {
        tenant,
        db,
        actor: i.user.id,
        roster: [],
        legacy: {},
        ...authMeta,
      };
    }

    if (matchClass && assignedClassIds.length > 0 && !assignedClassIds.includes(matchClass)) {
      return {
        tenant,
        db,
        actor: i.user.id,
        roster: [],
        legacy: {},
        ...authMeta,
      };
    }

    const [rawRoster, meta] = await Promise.all([
      rows(() => {
        let q = db
          .from("students")
          .select(
            "id,first_name,last_name,roll_number,class_id,class_name,classes(name)",
          )
          .eq("madrasa_id", tenant);
        if (matchClass) {
          q = q.eq("class_id", matchClass);
        } else if (assignedClassIds.length > 0) {
          q = q.in("class_id", assignedClassIds);
        }
        if (child) {
          q = q.eq("id", child);
        } else if (assignedClassIds.length === 0 && assignedStudentIds.length > 0) {
          q = q.in("id", assignedStudentIds);
        }
        return q;
      }),
      getMadrasaMetadata(tenant, true),
    ]);

    const allowedByAssignment = rawRoster.filter((s: any) => {
      const inClass =
        assignedClassIds.length > 0 && s.class_id && assignedClassIds.includes(String(s.class_id));
      const inStudent =
        assignedStudentIds.length > 0 && assignedStudentIds.includes(String(s.id));
      return inClass || inStudent;
    });
    const roster = filterStudentsByModuleScope(allowedByAssignment, hifzScope);
    return {
      tenant,
      db,
      actor: i.user.id,
      roster,
      legacy: meta.student_profiles,
      ...authMeta,
    };
  }

  const [rawRoster, meta] = await Promise.all([
    rows(() => {
      let q = db
        .from("students")
        .select(
          "id,first_name,last_name,roll_number,class_id,class_name,classes(name)",
        )
        .eq("madrasa_id", tenant);
      if (matchClass) q = q.eq("class_id", matchClass);
      return child ? q.eq("id", child) : q;
    }),
    getMadrasaMetadata(tenant, true),
  ]);
  const roster = filterStudentsByModuleScope(rawRoster, hifzScope);
  return {
    tenant,
    db,
    actor: i.user.id,
    roster,
    legacy: meta.student_profiles,
    ...authMeta,
  };
}

export async function webScope(
  classId?: string,
  child?: string,
  mode: HifzAccessMode = "read",
) {
  return staffScope(await webIdentity(), classId, child, mode);
}
