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

// FOLLOWUP153: Dedicated zakat & fundraising permission tiers (isolated from fee.* permissions)
export const zakatReadPermissions = [
  "zakat.view",
  "zakat.create",
  "zakat.edit",
  "zakat.delete",
  "zakat.approve",
  "zakat.manage",
  "finance.view",
  "finance.create",
  "finance.edit",
  "finance.delete",
  "finance.approve",
  "finance.manage",
];
export const zakatCreatePermissions = [
  "zakat.create",
  "zakat.edit",
  "zakat.manage",
  "finance.create",
  "finance.edit",
  "finance.manage",
];
export const zakatEditPermissions = [
  "zakat.edit",
  "zakat.manage",
  "finance.edit",
  "finance.manage",
];
export const zakatDeletePermissions = [
  "zakat.delete",
  "zakat.manage",
  "finance.delete",
  "finance.manage",
];
export const zakatApprovePermissions = [
  "zakat.approve",
  "zakat.manage",
  "finance.approve",
  "finance.manage",
];
export const zakatManagePermissions = [
  "zakat.manage",
  "finance.manage",
];

export const fundraisingReadPermissions = [
  "fundraising.view",
  "fundraising.create",
  "fundraising.edit",
  "fundraising.delete",
  "fundraising.approve",
  "fundraising.manage",
  ...zakatReadPermissions,
];
export const fundraisingCreatePermissions = [
  "fundraising.create",
  "fundraising.edit",
  "fundraising.manage",
  ...zakatCreatePermissions,
];
export const fundraisingEditPermissions = [
  "fundraising.edit",
  "fundraising.manage",
  ...zakatEditPermissions,
];
export const fundraisingDeletePermissions = [
  "fundraising.delete",
  "fundraising.manage",
  ...zakatDeletePermissions,
];
export const fundraisingApprovePermissions = [
  "fundraising.approve",
  "fundraising.manage",
  ...zakatApprovePermissions,
];
export const fundraisingManagePermissions = [
  "fundraising.manage",
  ...zakatManagePermissions,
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

/**
 * FOLLOWUP153: Cross-module isolated read guard for Zakat, Donors, Sponsors,
 * Mahfil, Donation Boxes, Qurbani Leather, and Online Donations.
 * Crucially, `fee.view` alone does NOT grant read access here.
 */
export function canReadZakatOrFundraising(
  roles: readonly string[],
  permissions: readonly string[],
  deniedPermissions: readonly string[] = [],
) {
  const names = normalizedRoles(roles);
  if (names.some((r) => financeDeniedRoles.includes(r))) return false;
  if (names.includes("super_admin")) return true;

  const deniedSet = new Set((deniedPermissions || []).map((p) => String(p)));
  const effectivePerms = (permissions || []).filter((p) => !deniedSet.has(p));

  if (effectivePerms.some((p) => fundraisingReadPermissions.includes(p))) {
    return true;
  }
  if (
    deniedSet.has("zakat.view") ||
    deniedSet.has("fundraising.view") ||
    deniedSet.has("finance.view") ||
    fundraisingReadPermissions.some((p) => deniedSet.has(p))
  ) {
    return false;
  }
  return names.some((r) => financeRoles.includes(r));
}

export function canApproveZakatOrFundraising(
  roles: readonly string[],
  permissions: readonly string[],
  deniedPermissions: readonly string[] = [],
) {
  const names = normalizedRoles(roles);
  if (names.some((r) => financeDeniedRoles.includes(r))) return false;
  if (names.includes("super_admin")) return true;

  const deniedSet = new Set((deniedPermissions || []).map((p) => String(p)));
  const effectivePerms = (permissions || []).filter((p) => !deniedSet.has(p));
  if (effectivePerms.some((p) => fundraisingApprovePermissions.includes(p))) {
    return true;
  }
  if (fundraisingApprovePermissions.some((p) => deniedSet.has(p))) {
    return false;
  }
  return names.some((r) => financeAdminDeleteRoles.includes(r));
}

export function canManageZakatOrFundraising(
  roles: readonly string[],
  permissions: readonly string[],
  deniedPermissions: readonly string[] = [],
) {
  const names = normalizedRoles(roles);
  if (names.some((r) => financeDeniedRoles.includes(r))) return false;
  if (names.includes("super_admin")) return true;

  const deniedSet = new Set((deniedPermissions || []).map((p) => String(p)));
  const effectivePerms = (permissions || []).filter((p) => !deniedSet.has(p));
  if (effectivePerms.some((p) => fundraisingManagePermissions.includes(p))) {
    return true;
  }
  if (fundraisingManagePermissions.some((p) => deniedSet.has(p))) {
    return false;
  }
  return names.some((r) => financeManageRoles.includes(r));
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

export function financeActionErrorStatus(error?: string | null): 400 | 403 {
  const msg = String(error || "");
  if (
    /অনুমতি\s*(নেই|আপনার\s*নেই|প্রয়োজন)|অননুমোদিত|FORBIDDEN|শুধুমাত্র.*প্রশাস|কেবল\s*(উচ্চতর\s*)?প্রশাস/i.test(
      msg,
    )
  ) {
    return 403;
  }
  return 400;
}
