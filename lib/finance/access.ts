// Finance grants are school-wide. A linked pupil/teacher portal never widens to
// the school's books, even if its account also has a legacy secondary role.
export const financeDeniedRoles = [
  "student",
  "parent",
  "guardian",
  "guardian_student",
  "teacher",
  "hifz_teacher",
  "hifz_supervisor",
  "ustad",
];
export const financeRoles = [
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
  "accountant",
];
export const financeManageRoles = [
  "super_admin",
  "admin",
  "muhtamim",
];
export const financeRestoreRoles = [
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
];
export const financeAdminDeleteRoles = [
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
];
export const financeWritePermissions = [
  "finance.create",
  "finance.edit",
  "fee.create",
  "fee.edit",
];
export const financeOnlyCreatePermissions = [
  "finance.create",
  "finance.edit",
  "finance.manage",
];
export const financeOnlyEditPermissions = [
  "finance.edit",
  "finance.manage",
];
export const financeDeletePermissions = [
  "finance.delete",
  "finance.manage",
];
export const financeManagePermissions = [
  "finance.manage",
];
export const financeReadPermissions = [
  ...financeWritePermissions,
  "finance.delete",
  "finance.approve",
  "fee.approve",
  "fee.view",
  "finance.view",
  "finance.manage",
];

function normalizedRoles(roles: readonly string[]): string[] {
  return (roles || []).map((r) => String(r).toLowerCase()).filter(Boolean);
}

export function canReadSchoolFinance(
  roles: readonly string[],
  permissions: readonly string[],
  deniedPermissions: readonly string[] = [],
) {
  const names = normalizedRoles(roles);
  if (names.some((r) => financeDeniedRoles.includes(r))) return false;
  if (names.includes("super_admin")) return true;

  const deniedSet = new Set((deniedPermissions || []).map((p) => String(p)));
  const effectivePerms = (permissions || []).filter((p) => !deniedSet.has(p));

  if (effectivePerms.some((p) => financeReadPermissions.includes(p))) {
    return true;
  }
  // Explicit denial defeats role fallback when the user has no remaining allowed read permission.
  if (
    deniedSet.has("finance.view") ||
    deniedSet.has("fee.view") ||
    financeReadPermissions.some((p) => deniedSet.has(p))
  ) {
    return false;
  }
  return names.some((r) => financeRoles.includes(r));
}

export function canManageFinance(
  roles: readonly string[],
  permissions: readonly string[],
  deniedPermissions: readonly string[] = [],
) {
  const names = normalizedRoles(roles);
  if (names.some((r) => financeDeniedRoles.includes(r))) return false;
  if (names.includes("super_admin")) return true;

  const deniedSet = new Set((deniedPermissions || []).map((p) => String(p)));
  if (deniedSet.has("finance.manage")) return false;

  const effectivePerms = (permissions || []).filter((p) => !deniedSet.has(p));
  return (
    effectivePerms.includes("finance.manage") ||
    names.some((r) => financeManageRoles.includes(r))
  );
}

export function canRestoreVoidedFinance(
  roles: readonly string[],
  permissions: readonly string[],
  deniedPermissions: readonly string[] = [],
) {
  const names = normalizedRoles(roles);
  if (names.some((r) => financeDeniedRoles.includes(r))) return false;
  if (names.includes("super_admin")) return true;

  // Accountants are explicitly prohibited from restoring voided receipts/vouchers
  // unless they also hold an administrative role.
  const hasAdminRestoreRole = names.some((r) => financeRestoreRoles.includes(r));
  if (names.includes("accountant") && !hasAdminRestoreRole) return false;

  const deniedSet = new Set((deniedPermissions || []).map((p) => String(p)));
  const effectivePerms = (permissions || []).filter((p) => !deniedSet.has(p));

  const hasRestorePerm =
    effectivePerms.includes("finance.manage") ||
    effectivePerms.includes("finance.delete");
  if (hasRestorePerm) return true;

  if (deniedSet.has("finance.delete") || deniedSet.has("finance.manage")) {
    return false;
  }
  return hasAdminRestoreRole;
}

