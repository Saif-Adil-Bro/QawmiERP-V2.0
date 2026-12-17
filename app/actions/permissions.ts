"use server";

import { canReadApproval, isFinancialRequest, publicApproval } from "@/lib/finance/approval-terms";
import { financeDeniedRoles } from "@/lib/finance/access";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { getAuthMadrasaId } from "./students";
import { readJsonStore, writeJsonStore } from "@/lib/madrasa-store";
import { requirePermission } from "@/lib/permissions-server";
import {
  DEFAULT_SYSTEM_ROLES,
  PERMISSION_CATEGORIES,
  ALL_PERMISSION_IDS,
  RoleDefinition,
  UserSecurityProfile,
  EffectivePermissionSummary,
  calculateEffectivePermissions,
  ApprovalRequest,
  ApprovalRequestType,
  APPROVAL_REQUIRED_PERMISSIONS,
  SecurityAuditLog,
  AuditActionType,
  DataScope,
  UserAccountStatus,
  TemporaryPermission,
} from "@/lib/permissions";
import {
  listApprovalRequestsForMadrasa,
  type ApprovalRequestRecord,
} from "@/lib/approval-workflow";
import { decideApprovalStep, submitApprovalRequest } from "@/app/actions/approvals";

const PORTAL_ROLES = ["student", "parent", "guardian", "guardian_student"];
const ADMIN_TRIO_ROLES = ["super_admin", "admin", "muhtamim"];
const SYSTEM_ROLE_ID_SET = new Set(DEFAULT_SYSTEM_ROLES.map((r) => r.id));
const LEGACY_ALLOWED_ROLES = new Set([
  ...DEFAULT_SYSTEM_ROLES.map((r) => r.id),
  "staff",
  "library_manager",
  "hostel_manager",
  "ustad",
]);
const ALL_PERMISSION_ID_SET = new Set(ALL_PERMISSION_IDS);
const VALID_DATA_SCOPES = new Set<DataScope>([
  "ALL",
  "OWN",
  "ASSIGNED",
  "DEPARTMENT",
  "CLASS",
  "LINKED",
  "SELF",
]);
const VALID_USER_STATUSES = new Set<UserAccountStatus>([
  "ACTIVE",
  "INVITED",
  "SUSPENDED",
  "DISABLED",
]);

// ─────────────────────────────────────────────────────────────────────────────
// HELPER: Read & Write Madrasa Security Store from Metadata
// ─────────────────────────────────────────────────────────────────────────────

interface MadrasaSecurityStore {
  custom_roles?: RoleDefinition[];
  user_security_profiles?: Record<string, Partial<UserSecurityProfile>>;
  approval_requests?: ApprovalRequest[];
  security_audit_logs?: SecurityAuditLog[];
}

async function getMadrasaSecurityStore(madrasaId: string): Promise<MadrasaSecurityStore> {
  const store = await readJsonStore(madrasaId, "security");
  return {
    custom_roles: store.custom_roles || [],
    user_security_profiles: store.user_security_profiles || {},
    approval_requests: store.approval_requests || [],
    security_audit_logs: store.security_audit_logs || [],
  };
}

async function saveMadrasaSecurityStore(
  madrasaId: string,
  updater: (store: MadrasaSecurityStore) => MadrasaSecurityStore
): Promise<boolean> {
  const rawStore = await readJsonStore(madrasaId, "security");
  const currentStore: MadrasaSecurityStore = {
    custom_roles: rawStore.custom_roles || [],
    user_security_profiles: rawStore.user_security_profiles || {},
    approval_requests: rawStore.approval_requests || [],
    security_audit_logs: rawStore.security_audit_logs || [],
  };
  const updatedStore = updater(currentStore);

  const next = {
    ...rawStore,
    custom_roles: updatedStore.custom_roles || [],
    user_security_profiles: updatedStore.user_security_profiles || {},
    approval_requests: (updatedStore.approval_requests || []).slice(0, 150),
    security_audit_logs: (updatedStore.security_audit_logs || []).slice(0, 250),
  };

  const saved = await writeJsonStore(madrasaId, "security", next);
  if (!saved) {
    console.error("Error saving madrasa security store");
    return false;
  }
  return true;
}

function validatePermissionList(
  list: unknown,
  label: string
): { ok: true; permissions: string[] } | { ok: false; error: string } {
  if (!Array.isArray(list)) {
    return { ok: false, error: `${label} অবশ্যই তালিকা (array) হতে হবে।` };
  }
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item !== "string" || !ALL_PERMISSION_ID_SET.has(item)) {
      return { ok: false, error: `অবৈধ পারমিশন আইডি পাওয়া গেছে: ${String(item)}` };
    }
    if (!seen.has(item)) {
      seen.add(item);
      unique.push(item);
    }
  }
  return { ok: true, permissions: unique };
}

function assertActorSubsetOfPermissions(
  requestedPermissions: string[],
  actorIsSuperAdmin: boolean,
  actorEffectivePermissions: string[]
): { ok: true } | { ok: false; error: string } {
  if (actorIsSuperAdmin) return { ok: true };
  const actorPermSet = new Set(actorEffectivePermissions);
  const disallowed = requestedPermissions.filter((p) => !actorPermSet.has(p));
  if (disallowed.length > 0) {
    return {
      ok: false,
      error: `নিজের অনুমতির বাইরে কোনো পারমিশন দেওয়া যাবে না (${disallowed.slice(0, 3).join(", ")})।`,
    };
  }
  return { ok: true };
}

async function checkLastAdminProtection(params: {
  adminClient: Awaited<ReturnType<typeof createAdminClient>>;
  madrasaId: string;
  targetUserId: string;
  store: MadrasaSecurityStore;
  nextRoles: string[];
  nextStatus: UserAccountStatus;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const { adminClient, madrasaId, targetUserId, store, nextRoles, nextStatus } = params;
  const { data: tenantUsers, error } = await adminClient
    .from("users")
    .select("id, role")
    .eq("madrasa_id", madrasaId);

  if (error || !Array.isArray(tenantUsers)) {
    return { ok: false, error: "প্রশাসনিক অ্যাকাউন্ট যাচাই করা যায়নি।" };
  }

  const profiles = store.user_security_profiles || {};

  const getEffectiveState = (u: { id: string; role?: string | null }) => {
    const override = profiles[u.id];
    const status = (override?.status as UserAccountStatus) || "ACTIVE";
    const roles = new Set<string>(
      [
        String(u.role || "").toLowerCase(),
        String(override?.primaryRole || "").toLowerCase(),
        ...(Array.isArray(override?.roles)
          ? override.roles.map((r) => String(r || "").toLowerCase())
          : []),
      ].filter(Boolean)
    );
    return { status, roles };
  };

  const targetRow = tenantUsers.find((u: any) => u.id === targetUserId);
  if (!targetRow) return { ok: true };

  const currentTarget = getEffectiveState(targetRow);
  const nextRoleSet = new Set(nextRoles.map((r) => r.toLowerCase()));
  const targetIsActiveAfter = nextStatus === "ACTIVE";

  const wasSuperAdmin = currentTarget.status === "ACTIVE" && currentTarget.roles.has("super_admin");
  const staysSuperAdmin = targetIsActiveAfter && nextRoleSet.has("super_admin");

  if (wasSuperAdmin && !staysSuperAdmin) {
    const otherActiveSuperAdmins = tenantUsers.filter((u: any) => {
      if (u.id === targetUserId) return false;
      const st = getEffectiveState(u);
      return st.status === "ACTIVE" && st.roles.has("super_admin");
    });
    if (otherActiveSuperAdmins.length === 0) {
      return {
        ok: false,
        error: "মাদ্রাসার সর্বশেষ সক্রিয় সুপার অ্যাডমিনকে অবনমন বা স্থগিত করা যাবে না।",
      };
    }
  }

  const wasAdmin =
    currentTarget.status === "ACTIVE" &&
    (currentTarget.roles.has("super_admin") || currentTarget.roles.has("admin"));
  const staysAdmin =
    targetIsActiveAfter && (nextRoleSet.has("super_admin") || nextRoleSet.has("admin"));

  if (wasAdmin && !staysAdmin) {
    const otherActiveAdmins = tenantUsers.filter((u: any) => {
      if (u.id === targetUserId) return false;
      const st = getEffectiveState(u);
      return st.status === "ACTIVE" && (st.roles.has("super_admin") || st.roles.has("admin"));
    });
    if (otherActiveAdmins.length === 0) {
      return {
        ok: false,
        error: "মাদ্রাসার সর্বশেষ সক্রিয় অ্যাডমিনকে অবনমন বা স্থগিত করা যাবে না।",
      };
    }
  }

  return { ok: true };
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. GET CURRENT USER PERMISSIONS & PROFILE
// ─────────────────────────────────────────────────────────────────────────────

export async function getCurrentUserPermissions(): Promise<{
  summary: EffectivePermissionSummary | null;
  profile: UserSecurityProfile | null;
  allRoles: RoleDefinition[];
  error?: string;
}> {
  try {
    const supabase = await createClient();
    const authUser = await getAuthUser(supabase);
    if (!authUser) {
      return { summary: null, profile: null, allRoles: DEFAULT_SYSTEM_ROLES, error: "লগইন করা নেই" };
    }

    const adminClient = await createAdminClient();
    const { data: userRow } = await adminClient
      .from("users")
      .select("id, madrasa_id, role, full_name, email, phone")
      .eq("id", authUser.id)
      .maybeSingle();

    let madrasaId = userRow?.madrasa_id;
    if (!madrasaId) {
      madrasaId = await getAuthMadrasaId(supabase, authUser);
    }

    const store = madrasaId ? await getMadrasaSecurityStore(madrasaId) : {};
    const customRoles = store.custom_roles || [];
    const allRoles = [...DEFAULT_SYSTEM_ROLES, ...customRoles];

    const userOverride = store.user_security_profiles?.[authUser.id] || {};
    // Server-verified DB role only — never trust client-editable user_metadata.role
    const defaultRole = userRow?.role || "staff";

    const profile: UserSecurityProfile = {
      userId: authUser.id,
      madrasaId: madrasaId || "",
      fullName: userRow?.full_name || authUser.email || "ব্যবহারকারী",
      email: userRow?.email || authUser.email || "",
      phone: userRow?.phone || null,
      primaryRole: userOverride.primaryRole || defaultRole,
      roles:
        userOverride.roles && userOverride.roles.length > 0
          ? userOverride.roles
          : [userOverride.primaryRole || defaultRole],
      status: (userOverride.status as UserAccountStatus) || "ACTIVE",
      directPermissions: userOverride.directPermissions || [],
      deniedPermissions: userOverride.deniedPermissions || [],
      temporaryPermissions: userOverride.temporaryPermissions || [],
      dataScopeOverrides: userOverride.dataScopeOverrides || {},
      assignedClassIds: userOverride.assignedClassIds || [],
      assignedSubjectIds: userOverride.assignedSubjectIds || [],
      assignedStudentIds: userOverride.assignedStudentIds || [],
      linkedStudentIds: userOverride.linkedStudentIds || [],
      departmentId: userOverride.departmentId,
    };

    const summary = calculateEffectivePermissions(profile, allRoles);

    return { summary, profile, allRoles };
  } catch (err: any) {
    console.error("getCurrentUserPermissions error:", err);
    return { summary: null, profile: null, allRoles: DEFAULT_SYSTEM_ROLES, error: err.message };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. GET MADRASA ROLES, PERMISSION CATALOG & AUDIT TRAIL
// ─────────────────────────────────────────────────────────────────────────────

export async function getMadrasaRolesAndPermissions(): Promise<{
  systemRoles: RoleDefinition[];
  customRoles: RoleDefinition[];
  allRoles: RoleDefinition[];
  categories: typeof PERMISSION_CATEGORIES;
  auditLogs: SecurityAuditLog[];
  approvalRequests: ApprovalRequest[];
  userSecurityProfiles: Record<string, Partial<UserSecurityProfile>>;
  error?: string | null;
}> {
  try {
    const supabase = await createClient();
    const authUser = await getAuthUser(supabase);
    if (!authUser) {
      return {
        systemRoles: DEFAULT_SYSTEM_ROLES,
        customRoles: [],
        allRoles: DEFAULT_SYSTEM_ROLES,
        categories: PERMISSION_CATEGORIES,
        auditLogs: [],
        approvalRequests: [],
        userSecurityProfiles: {},
        error: "অননুমোদিত অ্যাক্সেস",
      };
    }

    const madrasaId = await getAuthMadrasaId(supabase, authUser);
    if (!madrasaId) {
      return {
        systemRoles: DEFAULT_SYSTEM_ROLES,
        customRoles: [],
        allRoles: DEFAULT_SYSTEM_ROLES,
        categories: PERMISSION_CATEGORIES,
        auditLogs: [],
        approvalRequests: [],
        userSecurityProfiles: {},
        error: "মাদরাসা আইডি পাওয়া যায়নি",
      };
    }

    const view = await requirePermission({
      userId: authUser.id,
      madrasaId,
      permissions: ["user.view", "role.assign"],
      roles: ADMIN_TRIO_ROLES,
      denyRoles: Array.from(new Set([...PORTAL_ROLES, ...financeDeniedRoles])),
    });
    if (!view.allowed || !view.context) throw Error("ব্যবহারকারী তালিকার অনুমতি নেই।");
    const { roles, summary } = view.context;
    const canViewSecuritySensitive =
      roles.some((r) => ADMIN_TRIO_ROLES.includes(r)) ||
      summary.effectivePermissions.includes("role.assign");

    const store = await getMadrasaSecurityStore(madrasaId);
    const customRoles = store.custom_roles || [];
    const allRoles = [...DEFAULT_SYSTEM_ROLES, ...customRoles];

    const relationalRequests = await listApprovalRequestsForMadrasa(madrasaId);
    const mappedRelational: ApprovalRequest[] = relationalRequests
      .filter((r) => canReadApproval(r, roles, summary.effectivePermissions))
      .map(publicApproval)
      .map((r: ApprovalRequestRecord) => ({
        id: r.id,
        madrasa_id: r.madrasa_id,
        type: r.request_type as ApprovalRequestType,
        title: r.title,
        description: r.description || "",
        target_id: r.target_id,
        target_name: r.target_name || undefined,
        payload: r.payload || {},
        requested_by: {
          user_id: String(r.requested_by || r.requester_id || ""),
          name: r.requested_by_name || "অফিসার",
          role: r.requested_by_role || "staff",
        },
        requested_at: r.created_at,
        status: (r.status === "IN_REVIEW" ? "PENDING" : r.status) as ApprovalRequest["status"],
        ...(r.final_decision_by
          ? {
              reviewed_by: {
                user_id: r.final_decision_by,
                name: r.final_decision_by_name || "অনুমোদনকারী",
                role: "muhtamim",
              },
              reviewed_at: r.final_decision_at || undefined,
              review_notes: r.final_notes || undefined,
            }
          : {}),
      }));

    const seenIds = new Set(relationalRequests.map((r) => r.id));
    const legacyOnly = (store.approval_requests || [])
      .filter(
        (r) =>
          r.madrasa_id === madrasaId &&
          !seenIds.has(r.id) &&
          canReadApproval(r, roles, summary.effectivePermissions)
      )
      .map(publicApproval);

    return {
      systemRoles: DEFAULT_SYSTEM_ROLES,
      customRoles,
      allRoles,
      categories: PERMISSION_CATEGORIES,
      auditLogs: canViewSecuritySensitive ? store.security_audit_logs || [] : [],
      approvalRequests: [...mappedRelational, ...legacyOnly],
      userSecurityProfiles: canViewSecuritySensitive ? store.user_security_profiles || {} : {},
      error: null,
    };
  } catch (err: any) {
    console.error("getMadrasaRolesAndPermissions error:", err);
    return {
      systemRoles: DEFAULT_SYSTEM_ROLES,
      customRoles: [],
      allRoles: DEFAULT_SYSTEM_ROLES,
      categories: PERMISSION_CATEGORIES,
      auditLogs: [],
      approvalRequests: [],
      userSecurityProfiles: {},
      error: err.message || "তথ্য লোড করতে ত্রুটি হয়েছে",
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. CREATE CUSTOM ROLE
// ─────────────────────────────────────────────────────────────────────────────

export async function createCustomRole(payload: {
  id?: string;
  name: string;
  nameEn?: string;
  description: string;
  permissions: string[];
  deniedPermissions?: string[];
  defaultDataScope?: DataScope;
  colorBg?: string;
  colorText?: string;
}) {
  try {
    const supabase = await createClient();
    const authUser = await getAuthUser(supabase);
    if (!authUser) return { error: "অননুমোদিত অ্যাক্সেস" };

    const madrasaId = await getAuthMadrasaId(supabase, authUser);
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি" };

    const guard = await requirePermission({
      userId: authUser.id,
      madrasaId,
      permissions: ["role.create"],
      roles: ADMIN_TRIO_ROLES,
      denyRoles: PORTAL_ROLES,
      requireStepUp: true,
      riskLevel: "CRITICAL",
      actionScope: "role.create",
    });
    if (!guard.allowed) {
      return {
        error: guard.error || "অনুমতি নেই।",
        stepUpRequired: guard.stepUpRequired,
        actionScope: guard.actionScope,
        errorCode: guard.errorCode,
      };
    }

    const roleName = String(payload?.name || "").trim();
    if (!roleName) return { error: "রোলের নাম দেওয়া আবশ্যক।" };

    const permCheck = validatePermissionList(payload.permissions, "পারমিশন");
    if (!permCheck.ok) return { error: permCheck.error };
    if (permCheck.permissions.length === 0) {
      return { error: "কমপক্ষে একটি পারমিশন সিলেক্ট করতে হবে।" };
    }

    const deniedCheck =
      payload.deniedPermissions !== undefined
        ? validatePermissionList(payload.deniedPermissions, "নিষিদ্ধ পারমিশন")
        : { ok: true as const, permissions: [] };
    if (!deniedCheck.ok) return { error: deniedCheck.error };

    if (payload.defaultDataScope && !VALID_DATA_SCOPES.has(payload.defaultDataScope)) {
      return { error: "অবৈধ ডেটা স্কোপ নির্বাচন করা হয়েছে।" };
    }

    const actorIsSuperAdmin =
      guard.context?.roles.includes("super_admin") === true ||
      guard.context?.role === "super_admin";
    const actorPerms = guard.context?.summary.effectivePermissions || [];
    const subsetCheck = assertActorSubsetOfPermissions(
      permCheck.permissions,
      actorIsSuperAdmin,
      actorPerms
    );
    if (!subsetCheck.ok) return { error: subsetCheck.error };

    const currentStore = await getMadrasaSecurityStore(madrasaId);
    const existingCustomRoles = currentStore.custom_roles || [];

    const requestedId = typeof payload.id === "string" ? payload.id.trim() : "";
    if (requestedId) {
      if (SYSTEM_ROLE_ID_SET.has(requestedId) || LEGACY_ALLOWED_ROLES.has(requestedId.toLowerCase())) {
        return { error: "সিস্টেম রোলের আইডি ব্যবহার করে কাস্টম রোল তৈরি করা যাবে না।" };
      }
      if (existingCustomRoles.some((r) => r.id.toLowerCase() === requestedId.toLowerCase())) {
        return { error: "এই আইডি দিয়ে ইতিমধ্যে একটি কাস্টম রোল রয়েছে।" };
      }
    }

    const roleId = `custom_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    if (
      SYSTEM_ROLE_ID_SET.has(roleId) ||
      existingCustomRoles.some((r) => r.id === roleId)
    ) {
      return { error: "ডুপ্লিকেট রোল আইডি তৈরি হয়েছে — অনুগ্রহ করে পুনরায় চেষ্টা করুন।" };
    }

    const newRole: RoleDefinition = {
      id: roleId,
      name: roleName,
      nameEn: payload.nameEn?.trim() || roleName,
      description: String(payload.description || "").trim() || "কাস্টম নির্ধারিত দায়িত্ব ও পারমিশন",
      isSystem: false,
      isCustom: true,
      colorBg: payload.colorBg || "bg-emerald-100",
      colorText: payload.colorText || "text-emerald-800",
      defaultDataScope: payload.defaultDataScope || "ALL",
      permissions: permCheck.permissions,
      deniedPermissions: deniedCheck.permissions,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const actorName = guard.context?.profile?.fullName || authUser.email || "অ্যাডমিন";
    const actorRole = guard.context?.role || "admin";

    const auditEntry: SecurityAuditLog = {
      id: `audit_${Date.now()}`,
      madrasa_id: madrasaId,
      action: "ROLE_CREATED",
      module: "users_roles",
      actor_id: authUser.id,
      actor_name: actorName,
      actor_role: actorRole,
      details: `নতুন কাস্টম রোল তৈরি করা হয়েছে: ${roleName} (${permCheck.permissions.length} টি পারমিশন সহ)`,
      created_at: new Date().toISOString(),
    };

    const saved = await saveMadrasaSecurityStore(madrasaId, (store) => {
      const existing = store.custom_roles || [];
      return {
        ...store,
        custom_roles: [...existing, newRole],
        security_audit_logs: [auditEntry, ...(store.security_audit_logs || [])],
      };
    });

    if (!saved) {
      return { error: "কাস্টম রোল সেভ করতে সমস্যা হয়েছে।" };
    }

    revalidatePath("/dashboard/users");
    revalidatePath("/dashboard/settings");

    return { success: true, message: `"${roleName}" রোল সফলভাবে তৈরি হয়েছে!`, role: newRole };
  } catch (err: any) {
    console.error("createCustomRole catch:", err);
    return { error: err.message || "কাস্টম রোল তৈরিতে ত্রুটি ঘটেছে" };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. UPDATE CUSTOM ROLE
// ─────────────────────────────────────────────────────────────────────────────

export async function updateCustomRole(
  roleId: string,
  payload: {
    name: string;
    nameEn?: string;
    description: string;
    permissions: string[];
    deniedPermissions?: string[];
    defaultDataScope?: DataScope;
    colorBg?: string;
    colorText?: string;
  }
) {
  try {
    const supabase = await createClient();
    const authUser = await getAuthUser(supabase);
    if (!authUser) return { error: "অননুমোদিত অ্যাক্সেস" };

    const madrasaId = await getAuthMadrasaId(supabase, authUser);
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি" };

    const guard = await requirePermission({
      userId: authUser.id,
      madrasaId,
      permissions: ["role.edit"],
      roles: ADMIN_TRIO_ROLES,
      denyRoles: PORTAL_ROLES,
      requireStepUp: true,
      riskLevel: "CRITICAL",
      actionScope: "role.edit",
    });
    if (!guard.allowed) {
      return {
        error: guard.error || "অনুমতি নেই।",
        stepUpRequired: guard.stepUpRequired,
        actionScope: guard.actionScope,
        errorCode: guard.errorCode,
      };
    }

    const cleanRoleId = String(roleId || "").trim();
    if (!cleanRoleId || SYSTEM_ROLE_ID_SET.has(cleanRoleId)) {
      return { error: "সিস্টেম ডিফল্ট রোল পরিবর্তন করা যাবে না।" };
    }

    const roleName = String(payload?.name || "").trim();
    if (!roleName) return { error: "রোলের নাম দেওয়া আবশ্যক।" };

    const permCheck = validatePermissionList(payload.permissions, "পারমিশন");
    if (!permCheck.ok) return { error: permCheck.error };
    if (permCheck.permissions.length === 0) {
      return { error: "কমপক্ষে একটি পারমিশন সিলেক্ট করতে হবে।" };
    }

    const deniedCheck =
      payload.deniedPermissions !== undefined
        ? validatePermissionList(payload.deniedPermissions, "নিষিদ্ধ পারমিশন")
        : { ok: true as const, permissions: [] };
    if (!deniedCheck.ok) return { error: deniedCheck.error };

    if (payload.defaultDataScope && !VALID_DATA_SCOPES.has(payload.defaultDataScope)) {
      return { error: "অবৈধ ডেটা স্কোপ নির্বাচন করা হয়েছে।" };
    }

    const actorIsSuperAdmin =
      guard.context?.roles.includes("super_admin") === true ||
      guard.context?.role === "super_admin";
    const actorPerms = guard.context?.summary.effectivePermissions || [];
    const subsetCheck = assertActorSubsetOfPermissions(
      permCheck.permissions,
      actorIsSuperAdmin,
      actorPerms
    );
    if (!subsetCheck.ok) return { error: subsetCheck.error };

    const currentStore = await getMadrasaSecurityStore(madrasaId);
    const existingTarget = (currentStore.custom_roles || []).find((r) => r.id === cleanRoleId);
    if (!existingTarget) {
      return { error: "নির্দিষ্ট কাস্টম রোল পাওয়া যায়নি।" };
    }

    const actorName = guard.context?.profile?.fullName || authUser.email || "অ্যাডমিন";
    const actorRole = guard.context?.role || "admin";

    const auditEntry: SecurityAuditLog = {
      id: `audit_${Date.now()}`,
      madrasa_id: madrasaId,
      action: "ROLE_UPDATED",
      module: "users_roles",
      actor_id: authUser.id,
      actor_name: actorName,
      actor_role: actorRole,
      details: `রোল আপডেট করা হয়েছে: ${roleName} (পারমিশন সংখ্যা: ${permCheck.permissions.length})`,
      created_at: new Date().toISOString(),
    };

    const saved = await saveMadrasaSecurityStore(madrasaId, (store) => {
      const existing = store.custom_roles || [];
      const updated = existing.map((r) => {
        if (r.id === cleanRoleId) {
          return {
            ...r,
            name: roleName,
            nameEn: payload.nameEn?.trim() || roleName,
            description: String(payload.description || "").trim() || r.description,
            permissions: permCheck.permissions,
            deniedPermissions: deniedCheck.permissions,
            defaultDataScope: payload.defaultDataScope || r.defaultDataScope,
            colorBg: payload.colorBg || r.colorBg,
            colorText: payload.colorText || r.colorText,
            updatedAt: new Date().toISOString(),
          };
        }
        return r;
      });

      return {
        ...store,
        custom_roles: updated,
        security_audit_logs: [auditEntry, ...(store.security_audit_logs || [])],
      };
    });

    if (!saved) return { error: "রোল আপডেট ব্যর্থ হয়েছে।" };

    revalidatePath("/dashboard/users");
    revalidatePath("/dashboard/settings");

    return { success: true, message: `"${roleName}" রোল সফলভাবে আপডেট হয়েছে!` };
  } catch (err: any) {
    console.error("updateCustomRole catch:", err);
    return { error: err.message || "রোল আপডেটে ত্রুটি ঘটেছে" };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. DELETE CUSTOM ROLE (WITH ASSIGNMENT PROTECTION)
// ─────────────────────────────────────────────────────────────────────────────

export async function deleteCustomRole(roleId: string) {
  try {
    const supabase = await createClient();
    const authUser = await getAuthUser(supabase);
    if (!authUser) return { error: "অননুমোদিত অ্যাক্সেস" };

    const madrasaId = await getAuthMadrasaId(supabase, authUser);
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি" };

    const guard = await requirePermission({
      userId: authUser.id,
      madrasaId,
      permissions: ["role.delete"],
      roles: ADMIN_TRIO_ROLES,
      denyRoles: PORTAL_ROLES,
      requireStepUp: true,
      riskLevel: "CRITICAL",
      actionScope: "role.delete",
    });
    if (!guard.allowed) {
      return {
        error: guard.error || "অনুমতি নেই।",
        stepUpRequired: guard.stepUpRequired,
        actionScope: guard.actionScope,
        errorCode: guard.errorCode,
      };
    }

    const cleanRoleId = String(roleId || "").trim();
    if (!cleanRoleId || SYSTEM_ROLE_ID_SET.has(cleanRoleId)) {
      return { error: "সিস্টেম ডিফল্ট রোল মুছে ফেলা যাবে না।" };
    }

    const currentStore = await getMadrasaSecurityStore(madrasaId);
    if (!(currentStore.custom_roles || []).some((r) => r.id === cleanRoleId)) {
      return { error: "নির্দিষ্ট কাস্টম রোল পাওয়া যায়নি।" };
    }

    const adminClient = await createAdminClient();
    const { data: assignedUsers } = await adminClient
      .from("users")
      .select("id, full_name, role")
      .eq("madrasa_id", madrasaId)
      .eq("role", cleanRoleId);

    const assignedInOverrides = Object.values(currentStore.user_security_profiles || {}).filter(
      (p) =>
        p?.primaryRole === cleanRoleId ||
        (Array.isArray(p?.roles) && p.roles.includes(cleanRoleId))
    );

    const assignedTotal = (assignedUsers?.length || 0) + assignedInOverrides.length;
    if (assignedTotal > 0) {
      return {
        error: `এই রোলে সক্রিয় ইউজার যুক্ত রয়েছেন। রোল মুছে ফেলার আগে অনুগ্রহ করে তাদের অন্য রোলে স্থানান্তর করুন।`,
      };
    }

    const actorName = guard.context?.profile?.fullName || authUser.email || "অ্যাডমিন";
    const actorRole = guard.context?.role || "admin";

    const auditEntry: SecurityAuditLog = {
      id: `audit_${Date.now()}`,
      madrasa_id: madrasaId,
      action: "ROLE_DELETED",
      module: "users_roles",
      actor_id: authUser.id,
      actor_name: actorName,
      actor_role: actorRole,
      details: `কাস্টম রোল মুছে ফেলা হয়েছে: ${cleanRoleId}`,
      created_at: new Date().toISOString(),
    };

    const saved = await saveMadrasaSecurityStore(madrasaId, (store) => {
      const existing = store.custom_roles || [];
      return {
        ...store,
        custom_roles: existing.filter((r) => r.id !== cleanRoleId),
        security_audit_logs: [auditEntry, ...(store.security_audit_logs || [])],
      };
    });

    if (!saved) return { error: "রোল মুছে ফেলতে সমস্যা হয়েছে।" };

    revalidatePath("/dashboard/users");
    revalidatePath("/dashboard/settings");

    return { success: true, message: "কাস্টম রোল সফলভাবে মুছে ফেলা হয়েছে।" };
  } catch (err: any) {
    console.error("deleteCustomRole error:", err);
    return { error: err.message || "রোল মোছায় ত্রুটি ঘটেছে" };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. ASSIGN USER SECURITY PROFILE (ROLES, DIRECT PERMS, TEMPORARY & SCOPES)
// ─────────────────────────────────────────────────────────────────────────────

export async function assignUserSecurityProfile(
  targetUserId: string,
  payload: {
    primaryRole: string;
    roles?: string[];
    status?: UserAccountStatus;
    directPermissions?: string[];
    deniedPermissions?: string[];
    temporaryPermissions?: TemporaryPermission[];
    dataScopeOverrides?: Record<string, DataScope>;
    assignedClassIds?: string[];
    assignedSubjectIds?: string[];
    assignedStudentIds?: string[];
    linkedStudentIds?: string[];
    departmentId?: string;
  }
) {
  try {
    const supabase = await createClient();
    const authUser = await getAuthUser(supabase);
    if (!authUser) return { error: "অননুমোদিত অ্যাক্সেস" };

    const madrasaId = await getAuthMadrasaId(supabase, authUser);
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি" };

    // Privilege escalation defense: strictly require role.assign (or admin trio) + Step-Up CRITICAL
    const guard = await requirePermission({
      userId: authUser.id,
      madrasaId,
      permissions: ["role.assign"],
      roles: ADMIN_TRIO_ROLES,
      denyRoles: PORTAL_ROLES,
      requireStepUp: true,
      riskLevel: "CRITICAL",
      actionScope: "role.assign",
    });
    if (!guard.allowed) {
      return {
        error: guard.error || "অনুমতি নেই।",
        stepUpRequired: guard.stepUpRequired,
        actionScope: guard.actionScope,
        errorCode: guard.errorCode,
      };
    }

    // Never allow self-escalation / self-profile assignment
    if (!targetUserId || targetUserId === authUser.id) {
      return {
        error: "নিরাপত্তা নীতি: নিজের রোল বা নিরাপত্তা প্রোফাইল নিজে পরিবর্তন করা যাবে না।",
      };
    }

    const adminClient = await createAdminClient();
    const { data: targetUser } = await adminClient
      .from("users")
      .select("id, full_name, email, role")
      .eq("id", targetUserId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (!targetUser) return { error: "টার্গেট ইউজার পাওয়া যায়নি।" };

    const store = await getMadrasaSecurityStore(madrasaId);
    const customRoleIds = new Set((store.custom_roles || []).map((r) => r.id));
    const allowedRoleIds = new Set([...LEGACY_ALLOWED_ROLES, ...customRoleIds]);

    const nextPrimaryRole = String(payload.primaryRole || targetUser.role || "").trim();
    if (!nextPrimaryRole || !allowedRoleIds.has(nextPrimaryRole)) {
      return { error: "অবৈধ প্রাথমিক রোল নির্বাচন করা হয়েছে।" };
    }

    const rawRoles =
      Array.isArray(payload.roles) && payload.roles.length > 0
        ? payload.roles
        : [nextPrimaryRole];
    const normalizedRoles: string[] = [];
    for (const r of rawRoles) {
      const clean = String(r || "").trim();
      if (!clean || !allowedRoleIds.has(clean)) {
        return { error: `অবৈধ রোল পাওয়া গেছে: ${String(r)}` };
      }
      if (!normalizedRoles.includes(clean)) {
        normalizedRoles.push(clean);
      }
    }
    if (!normalizedRoles.includes(nextPrimaryRole)) {
      normalizedRoles.unshift(nextPrimaryRole);
    }

    const existingOverride = store.user_security_profiles?.[targetUserId];
    const targetCurrentlySuperAdmin =
      String(targetUser.role || "").toLowerCase() === "super_admin" ||
      String(existingOverride?.primaryRole || "").toLowerCase() === "super_admin" ||
      (Array.isArray(existingOverride?.roles) &&
        existingOverride.roles.some((r) => String(r || "").toLowerCase() === "super_admin"));

    const nextIncludesSuperAdmin =
      nextPrimaryRole.toLowerCase() === "super_admin" ||
      normalizedRoles.some((r) => r.toLowerCase() === "super_admin");

    const actorIsSuperAdmin =
      guard.context?.roles.includes("super_admin") === true ||
      guard.context?.role === "super_admin";

    if ((nextIncludesSuperAdmin || targetCurrentlySuperAdmin) && !actorIsSuperAdmin) {
      return {
        error: "সুপার অ্যাডমিন ভূমিকা প্রদান বা পরিবর্তন কেবল সুপার অ্যাডমিন করতে পারেন।",
      };
    }

    const nextStatus: UserAccountStatus = payload.status || "ACTIVE";
    if (!VALID_USER_STATUSES.has(nextStatus)) {
      return { error: "অবৈধ অ্যাকাউন্ট স্ট্যাটাস নির্বাচন করা হয়েছে।" };
    }

    const directCheck = validatePermissionList(
      payload.directPermissions || [],
      "সরাসরি পারমিশন"
    );
    if (!directCheck.ok) return { error: directCheck.error };

    const deniedCheck = validatePermissionList(
      payload.deniedPermissions || [],
      "নিষিদ্ধ পারমিশন"
    );
    if (!deniedCheck.ok) return { error: deniedCheck.error };

    // Validate temporaryPermissions strictly
    const nowIso = new Date().toISOString();
    const sanitizedTempPerms: TemporaryPermission[] = [];
    if (payload.temporaryPermissions !== undefined) {
      if (!Array.isArray(payload.temporaryPermissions)) {
        return { error: "অস্থায়ী পারমিশন অবশ্যই তালিকা (array) হতে হবে।" };
      }
      for (const tp of payload.temporaryPermissions) {
        if (!tp || typeof tp.permission !== "string" || !ALL_PERMISSION_ID_SET.has(tp.permission)) {
          return { error: `অবৈধ অস্থায়ী পারমিশন: ${String(tp?.permission)}` };
        }
        const expMs = Date.parse(String(tp.expiresAt || ""));
        if (!Number.isFinite(expMs)) {
          return { error: "অস্থায়ী পারমিশনের মেয়াদ (expiresAt) সঠিক নয়।" };
        }
        sanitizedTempPerms.push({
          permission: tp.permission,
          grantedAt: nowIso,
          expiresAt: new Date(expMs).toISOString(),
          grantedBy: authUser.id,
          ...(tp.reason ? { reason: String(tp.reason).slice(0, 200) } : {}),
        });
      }
    }

    // Validate dataScopeOverrides strictly
    const sanitizedScopes: Record<string, DataScope> = {};
    if (payload.dataScopeOverrides !== undefined) {
      if (
        !payload.dataScopeOverrides ||
        typeof payload.dataScopeOverrides !== "object" ||
        Array.isArray(payload.dataScopeOverrides)
      ) {
        return { error: "ডেটা স্কোপ ওভাররাইড সঠিক নয়।" };
      }
      for (const [mod, scope] of Object.entries(payload.dataScopeOverrides)) {
        if (!VALID_DATA_SCOPES.has(scope)) {
          return { error: `অবৈধ ডেটা স্কোপ: ${String(scope)}` };
        }
        sanitizedScopes[String(mod)] = scope;
      }
    }

    // Actor cannot grant direct or temporary permissions beyond their own (unless super_admin)
    const actorPerms = guard.context?.summary.effectivePermissions || [];
    const grantedSubsetCheck = assertActorSubsetOfPermissions(
      [...directCheck.permissions, ...sanitizedTempPerms.map((t) => t.permission)],
      actorIsSuperAdmin,
      actorPerms
    );
    if (!grantedSubsetCheck.ok) return { error: grantedSubsetCheck.error };

    // Prevent demoting/suspending/disabling the last active super_admin or admin
    const lastAdminCheck = await checkLastAdminProtection({
      adminClient,
      madrasaId,
      targetUserId,
      store,
      nextRoles: normalizedRoles,
      nextStatus,
    });
    if (!lastAdminCheck.ok) return { error: lastAdminCheck.error };

    // 2. Update Primary Role in `users` table and verify DB result
    const previousDbRole = targetUser.role;
    const shouldUpdateDbRole = Boolean(nextPrimaryRole && nextPrimaryRole !== previousDbRole);
    if (shouldUpdateDbRole) {
      const { error: roleUpdateError } = await adminClient
        .from("users")
        .update({ role: nextPrimaryRole })
        .eq("id", targetUserId)
        .eq("madrasa_id", madrasaId);

      if (roleUpdateError) {
        return { error: `ইউজারের রোল ডাটাবেজে আপডেট হয়নি: ${roleUpdateError.message}` };
      }
    }

    // 3. Construct sanitized user security override record
    const toStringArray = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : [];

    const userOverride: Partial<UserSecurityProfile> = {
      userId: targetUserId,
      madrasaId,
      fullName: targetUser.full_name,
      email: targetUser.email,
      primaryRole: nextPrimaryRole,
      roles: normalizedRoles,
      status: nextStatus,
      directPermissions: directCheck.permissions,
      deniedPermissions: deniedCheck.permissions,
      temporaryPermissions: sanitizedTempPerms,
      dataScopeOverrides: sanitizedScopes,
      assignedClassIds: toStringArray(payload.assignedClassIds),
      assignedSubjectIds: toStringArray(payload.assignedSubjectIds),
      assignedStudentIds: toStringArray(payload.assignedStudentIds),
      linkedStudentIds: toStringArray(payload.linkedStudentIds),
      departmentId: typeof payload.departmentId === "string" ? payload.departmentId : undefined,
    };

    const actorName = guard.context?.profile?.fullName || authUser.email || "অ্যাডমিন";
    const actorRole = guard.context?.role || "admin";

    const auditEntry: SecurityAuditLog = {
      id: `audit_${Date.now()}`,
      madrasa_id: madrasaId,
      action: "ROLE_ASSIGNED",
      module: "users_roles",
      actor_id: authUser.id,
      actor_name: actorName,
      actor_role: actorRole,
      target_user_id: targetUserId,
      target_user_name: targetUser.full_name,
      details: `ইউজার "${targetUser.full_name}" এর রোল ও পারমিশন প্রোফাইল আপডেট করা হয়েছে (মূল রোল: ${nextPrimaryRole}, স্ট্যাটাস: ${nextStatus})`,
      created_at: nowIso,
    };

    const saved = await saveMadrasaSecurityStore(madrasaId, (s) => {
      const existingProfiles = s.user_security_profiles || {};
      return {
        ...s,
        user_security_profiles: {
          ...existingProfiles,
          [targetUserId]: userOverride,
        },
        security_audit_logs: [auditEntry, ...(s.security_audit_logs || [])],
      };
    });

    if (!saved) {
      if (shouldUpdateDbRole) {
        try {
          await adminClient
            .from("users")
            .update({ role: previousDbRole })
            .eq("id", targetUserId)
            .eq("madrasa_id", madrasaId);
        } catch (rollbackErr) {
          console.error("Failed to rollback users.role after security store failure:", rollbackErr);
        }
      }
      return { error: "ইউজার পারমিশন সেভ করতে সমস্যা হয়েছে।" };
    }

    revalidatePath("/dashboard/users");
    revalidatePath("/dashboard/settings");

    return {
      success: true,
      message: `"${targetUser.full_name}" এর নিরাপত্তা প্রোফাইল সফলভাবে আপডেট করা হয়েছে!`,
    };
  } catch (err: any) {
    console.error("assignUserSecurityProfile error:", err);
    return { error: err.message || "ইউজার পারমিশন আপডেটে ত্রুটি ঘটেছে" };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. APPROVAL WORKFLOW ENGINE (MAKER -> REVIEWER / 2-PERSON APPROVAL)
// ─────────────────────────────────────────────────────────────────────────────

export async function createApprovalRequest(payload: {
  type: ApprovalRequestType;
  title: string;
  description: string;
  target_id: string;
  target_name?: string;
  payloadData: Record<string, any>;
}) {
  try {
    const res = await submitApprovalRequest({
      requestType: payload.type,
      title: payload.title,
      description: payload.description,
      targetId: payload.target_id,
      targetName: payload.target_name,
      amount: Number(payload.payloadData?.amount ?? 0),
      payload: payload.payloadData,
    });

    if (!("request" in res) || res.error || !res.request) {
      return { error: res.error || "অনুমোদন আবেদন জমা দেওয়া সম্ভব হয়নি।" };
    }

    const r = res.request;
    const legacyRequest: ApprovalRequest = {
      id: r.id,
      madrasa_id: r.madrasa_id,
      type: r.request_type as ApprovalRequestType,
      title: r.title,
      description: r.description || "",
      target_id: r.target_id,
      target_name: r.target_name || undefined,
      payload: r.payload || {},
      requested_by: {
        user_id: String(r.requested_by || r.requester_id || ""),
        name: r.requested_by_name || "অফিসার",
        role: r.requested_by_role || "staff",
      },
      requested_at: r.created_at,
      status: "PENDING",
    };

    revalidatePath("/dashboard/users");
    return {
      success: true,
      message: res.message || "অনুমোদনের আবেদন সফলভাবে দাখিল করা হয়েছে!",
      request: legacyRequest,
    };
  } catch (err: any) {
    console.error("createApprovalRequest error:", err);
    return { error: err.message || "অনুমোদন আবেদনে ত্রুটি ঘটেছে" };
  }
}

export async function reviewApprovalRequest(
  requestId: string,
  decision: "APPROVED" | "REJECTED",
  reviewNotes: string = ""
) {
  try {
    const relationalResult = await decideApprovalStep(requestId, decision, reviewNotes);
    if (!relationalResult.error || (relationalResult as any).statusCode !== 404) {
      return relationalResult;
    }

    const supabase = await createClient();
    const authUser = await getAuthUser(supabase);
    if (!authUser) return { error: "অননুমোদিত অ্যাক্সেস" };

    const madrasaId = await getAuthMadrasaId(supabase, authUser);
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি" };

    const guard = await requirePermission({
      userId: authUser.id,
      madrasaId,
      permissions: ["role.assign", "fee.approve", "finance.approve"],
      roles: ADMIN_TRIO_ROLES,
      denyRoles: PORTAL_ROLES,
    });
    if (!guard.allowed || !guard.context) return { error: guard.error || "অনুমতি নেই।" };

    const store = await getMadrasaSecurityStore(madrasaId);
    const request = store.approval_requests?.find((r) => r.id === requestId);
    if (!request) return { error: "আবেদনটি খুঁজে পাওয়া যায়নি।" };

    if (isFinancialRequest(request)) {
      return { error: "পুরোনো আর্থিক আবেদন কার্যকর নয়। মূল ফর্ম থেকে নতুন আবেদন করুন।" };
    }
    if (request.status !== "PENDING") {
      return { error: `এই আবেদনটি ইতিমধ্যে "${request.status}" করা হয়েছে।` };
    }

    const summary = guard.context.summary;
    const requiredPerm = APPROVAL_REQUIRED_PERMISSIONS[request.type];
    const isSuperAdmin =
      summary.roles.includes("super_admin") || summary.roles.includes("muhtamim");

    if (!isSuperAdmin && requiredPerm && !summary.effectivePermissions.includes(requiredPerm)) {
      return {
        error: `আপনার এই আবেদনটি পর্যালোচনা করার অনুমতি নেই (প্রয়োজনীয় অনুমতি: ${requiredPerm})`,
      };
    }

    if (!isSuperAdmin && request.requested_by.user_id === authUser.id) {
      return {
        error: "নিরাপত্তা নীতি: যিনি আবেদন করেছেন তিনি নিজেই নিজের আবেদন অনুমোদন করতে পারবেন না।",
      };
    }

    const actorName = guard.context.profile?.fullName || authUser.email || "মুহতামিম";
    const actorRole = guard.context.role || "admin";

    const auditEntry: SecurityAuditLog = {
      id: `audit_${Date.now()}`,
      madrasa_id: madrasaId,
      action: "APPROVAL_COMPLETED",
      module: "approval",
      actor_id: authUser.id,
      actor_name: actorName,
      actor_role: actorRole,
      details: `আবেদন #${requestId} (${request.title}) এর সিদ্ধান্ত: ${decision} (${reviewNotes || "মন্তব্য নেই"})`,
      created_at: new Date().toISOString(),
    };

    const saved = await saveMadrasaSecurityStore(madrasaId, (s) => {
      const existing = s.approval_requests || [];
      const updated = existing.map((r) => {
        if (r.id === requestId) {
          return {
            ...r,
            status: decision,
            reviewed_by: {
              user_id: authUser.id,
              name: actorName,
              role: actorRole,
            },
            reviewed_at: new Date().toISOString(),
            review_notes: reviewNotes.trim(),
          };
        }
        return r;
      });

      return {
        ...s,
        approval_requests: updated,
        security_audit_logs: [auditEntry, ...(s.security_audit_logs || [])],
      };
    });

    if (!saved) return { error: "সিদ্ধান্ত সংরক্ষণ করতে ব্যর্থ হয়েছে।" };

    revalidatePath("/dashboard/users");
    return {
      success: true,
      message: `আবেদনটি সফলভাবে "${decision === "APPROVED" ? "অনুমোদিত" : "প্রত্যাখ্যান"}" হয়েছে!`,
    };
  } catch (err: any) {
    console.error("reviewApprovalRequest error:", err);
    return { error: err.message || "সিদ্ধান্ত প্রক্রিয়ায় ত্রুটি ঘটেছে" };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 8. LOG SECURITY AUDIT ACTION (PERMISSION-GATED, SERVER-VERIFIED ACTOR ROLE)
// ─────────────────────────────────────────────────────────────────────────────

export async function logSecurityAudit(
  action: AuditActionType,
  module: string,
  details: string,
  targetUserId?: string,
  targetUserName?: string
) {
  try {
    const supabase = await createClient();
    const authUser = await getAuthUser(supabase);
    if (!authUser) return { error: "অননুমোদিত অ্যাক্সেস" };

    const madrasaId = await getAuthMadrasaId(supabase, authUser);
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি" };

    const guard = await requirePermission({
      userId: authUser.id,
      madrasaId,
      permissions: ["role.assign", "security.sessions.manage", "security.2fa.manage", "audit.view"],
      roles: ADMIN_TRIO_ROLES,
      denyRoles: PORTAL_ROLES,
    });
    if (!guard.allowed || !guard.context) {
      return { error: guard.error || "অডিট লগ লেখার অনুমতি নেই।" };
    }

    const auditEntry: SecurityAuditLog = {
      id: `audit_${Date.now()}`,
      madrasa_id: madrasaId,
      action,
      module,
      actor_id: authUser.id,
      actor_name: guard.context.profile?.fullName || authUser.email || "অফিসার",
      actor_role: guard.context.role || "staff",
      target_user_id: targetUserId,
      target_user_name: targetUserName,
      details,
      created_at: new Date().toISOString(),
    };

    const saved = await saveMadrasaSecurityStore(madrasaId, (store) => ({
      ...store,
      security_audit_logs: [auditEntry, ...(store.security_audit_logs || [])],
    }));

    if (!saved) return { error: "অডিট লগ সংরক্ষণ করা যায়নি।" };
    return { success: true };
  } catch (err) {
    console.warn("Audit logging warning:", err);
    return { error: "অডিট লগ সংরক্ষণে ত্রুটি হয়েছে।" };
  }
}
