/**
 * Pure multi-branch domain types, access rules, filtering helpers, and
 * reconciliation math (Phase 1 — FOLLOWUP 14).
 *
 * Safe to import from client components, server components, and unit tests.
 */

export const ALL_BRANCHES_ID = "all" as const;
export const SELECTED_BRANCH_COOKIE = "qawmi_selected_branch_id" as const;

export const ADMIN_BRANCH_ROLES = [
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
] as const;

export interface BranchRecord {
  id: string;
  madrasa_id: string;
  name_bn: string;
  name_en?: string | null;
  address?: string | null;
  phone?: string | null;
  is_main: boolean;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface BranchScope {
  madrasaId: string;
  branches: BranchRecord[];
  mainBranchId: string | null;
  activeBranchId: string; // "all" or a branch UUID belonging to madrasaId
  activeBranchLabel: string; // Always non-empty: "সকল শাখা" or branch name
  canViewAllBranches: boolean;
  lockedBranchId: string | null; // Non-null when teacher/staff is locked to a single branch
  isMultiBranch: boolean; // True when madrasa has >= 2 active branches
  schemaReady: boolean; // False if Round 11 SQL migration has not yet been applied
}

export function isMissingBranchSchemaError(
  error: { code?: string | null; message?: string | null } | null | undefined
): boolean {
  if (!error) return false;
  const code = String(error.code || "").trim();
  if (code === "42P01" || code === "42703" || code === "PGRST204" || code === "PGRST205") {
    return true;
  }
  const msg = String(error.message || "").toLowerCase();
  return (
    msg.includes("branches") ||
    msg.includes("branch_id") ||
    msg.includes("multi_branch_access")
  ) && (msg.includes("does not exist") || msg.includes("schema cache") || msg.includes("could not find"));
}

export function isAdminBranchRole(roles: Array<string | null | undefined>): boolean {
  return roles.some((r) =>
    ADMIN_BRANCH_ROLES.includes(String(r || "").toLowerCase() as any)
  );
}

/**
 * Resolves the effective server-side branch scope for a user.
 *
 * Security rule enforced here (never UI-only):
 * - Admin / Director roles: can view "all" (default) or any branch of THIS madrasa.
 * - Non-admin (e.g. teacher) WITH an assigned branch_id and WITHOUT multi_branch_access:
 *   locked to their assigned branch_id; requested cookies/query params for "all" or
 *   another branch are ignored.
 * - Cross-tenant branch IDs are always rejected because `branches` contains only
 *   branches belonging to `madrasaId`.
 */
export function resolveEffectiveBranchScope(params: {
  madrasaId: string;
  branches: BranchRecord[];
  roles: Array<string | null | undefined>;
  assignedBranchId?: string | null;
  multiBranchAccess?: boolean;
  requestedBranchId?: string | null;
  schemaReady?: boolean;
}): BranchScope {
  const {
    madrasaId,
    branches,
    roles,
    assignedBranchId = null,
    multiBranchAccess = false,
    requestedBranchId = null,
    schemaReady = true,
  } = params;

  const tenantBranches = branches.filter(
    (b) => b.madrasa_id === madrasaId && b.is_active !== false
  );
  const mainBranch = tenantBranches.find((b) => b.is_main) || tenantBranches[0] || null;
  const mainBranchId = mainBranch?.id || null;
  const isMultiBranch = tenantBranches.length > 1;

  const isAdmin = isAdminBranchRole(roles);
  const validAssigned =
    assignedBranchId && tenantBranches.some((b) => b.id === assignedBranchId)
      ? assignedBranchId
      : null;

  // Non-admin assigned to a specific branch without multi_branch_access is strictly locked
  if (!isAdmin && validAssigned && !multiBranchAccess) {
    const locked = tenantBranches.find((b) => b.id === validAssigned)!;
    return {
      madrasaId,
      branches: tenantBranches,
      mainBranchId,
      activeBranchId: locked.id,
      activeBranchLabel: locked.name_bn,
      canViewAllBranches: false,
      lockedBranchId: locked.id,
      isMultiBranch,
      schemaReady,
    };
  }

  const canViewAllBranches = isAdmin || Boolean(multiBranchAccess);
  const req = String(requestedBranchId || "").trim();

  if (req && req !== ALL_BRANCHES_ID) {
    const found = tenantBranches.find((b) => b.id === req);
    if (found) {
      return {
        madrasaId,
        branches: tenantBranches,
        mainBranchId,
        activeBranchId: found.id,
        activeBranchLabel: found.name_bn,
        canViewAllBranches,
        lockedBranchId: null,
        isMultiBranch,
        schemaReady,
      };
    }
  }

  if (canViewAllBranches) {
    return {
      madrasaId,
      branches: tenantBranches,
      mainBranchId,
      activeBranchId: ALL_BRANCHES_ID,
      activeBranchLabel: isMultiBranch
        ? "সকল শাখা"
        : mainBranch?.name_bn || "মূল শাখা",
      canViewAllBranches: true,
      lockedBranchId: null,
      isMultiBranch,
      schemaReady,
    };
  }

  // Non-admin with no assigned branch yet -> default to main branch (never "all")
  return {
    madrasaId,
    branches: tenantBranches,
    mainBranchId,
    activeBranchId: mainBranchId || ALL_BRANCHES_ID,
    activeBranchLabel: mainBranch?.name_bn || "মূল শাখা",
    canViewAllBranches: false,
    lockedBranchId: mainBranchId,
    isMultiBranch,
    schemaReady,
  };
}

/**
 * Determines whether a record belongs to the currently active branch scope.
 * Unassigned legacy records (branch_id = null/undefined) appear under BOTH
 * "All branches" and the main branch so pre-branch records never vanish.
 */
export function matchesBranchScope(
  recordBranchId: string | null | undefined,
  activeBranchId: string,
  mainBranchId: string | null
): boolean {
  if (!activeBranchId || activeBranchId === ALL_BRANCHES_ID) {
    return true;
  }
  const cleanRecord = recordBranchId ? String(recordBranchId).trim() : "";
  if (!cleanRecord) {
    return mainBranchId !== null && activeBranchId === mainBranchId;
  }
  return cleanRecord === activeBranchId;
}

/**
 * Attributes a record's branch bucket for per-branch reconciliation:
 * unassigned (null) rows are attributed to the main branch so that
 * sum(perBranch) === madrasaWideTotal with zero overlap and zero dropped rows.
 */
export function resolveBucketBranchId(
  recordBranchId: string | null | undefined,
  mainBranchId: string | null,
  validBranchIds: Set<string>
): string {
  const clean = recordBranchId ? String(recordBranchId).trim() : "";
  if (clean && validBranchIds.has(clean)) return clean;
  return mainBranchId || "unassigned";
}

export interface BranchReconciliationBucket {
  branchId: string;
  branchName: string;
  isMain: boolean;
  studentsCount: number;
  duesTotal: number;
  collectedTotal: number;
  expensesTotal: number;
  presentCount: number;
}

export interface BranchReconciliationReport {
  madrasaWide: {
    studentsCount: number;
    duesTotal: number;
    collectedTotal: number;
    expensesTotal: number;
    presentCount: number;
  };
  byBranch: BranchReconciliationBucket[];
  reconciled: {
    students: boolean;
    dues: boolean;
    collected: boolean;
    expenses: boolean;
    present: boolean;
    allMatch: boolean;
  };
}

export interface NormalizedReconciliationInvoice {
  student_id: string | null;
  branch_id: string | null;
  due_amount: number;
  paid_amount: number;
}

/**
 * Normalizes StudentFee rows returned by `getFeeMetadata(madrasaId)` (whether
 * sourced from relational SQL `student_fees` or the JSON metadata book) into
 * reconciliation inputs using the exact same due rules as the finance pages:
 * - status WAIVED / CANCELLED / PAID => due_amount = 0
 * - status CANCELLED => paid_amount = 0
 * - otherwise outstanding due = due_amount (if present) or max(0, payable - paid)
 */
export function normalizeStudentFeesForReconciliation(
  rawFees: Array<Record<string, any>> | null | undefined
): NormalizedReconciliationInvoice[] {
  return (rawFees || []).map((inv) => {
    const status = String(inv?.status || "").trim().toLowerCase();
    const isCancelled = status === "cancelled" || status === "voided";
    const isWaived = status === "waived";
    const isPaid = status === "paid";

    const paid = isCancelled ? 0 : Math.max(0, Number(inv?.paid_amount) || 0);
    const base = Number(inv?.base_amount ?? inv?.total_amount ?? 0) || 0;
    const discount = Number(inv?.discount_amount) || 0;
    const fine = Number(inv?.fine_amount) || 0;
    const payable =
      inv?.payable_amount !== undefined && inv?.payable_amount !== null
        ? Math.max(0, Number(inv.payable_amount) || 0)
        : Math.max(0, base - discount + fine);

    const hasExplicitDue =
      inv?.due_amount !== undefined &&
      inv?.due_amount !== null &&
      Number.isFinite(Number(inv.due_amount));

    const due =
      isWaived || isCancelled || isPaid
        ? 0
        : hasExplicitDue
        ? Math.max(0, Number(inv.due_amount))
        : Math.max(0, payable - paid);

    return {
      student_id: inv?.student_id ? String(inv.student_id) : null,
      branch_id: inv?.branch_id ? String(inv.branch_id) : null,
      due_amount: due,
      paid_amount: paid,
    };
  });
}

/**
 * Reconciles madrasa-wide totals against the sum of per-branch totals across
 * students, dues, collections, expenses, and one attendance day.
 */
export function computeBranchReconciliation(params: {
  branches: BranchRecord[];
  students: Array<{ id: string; branch_id?: string | null }>;
  invoices: Array<{
    student_id?: string | null;
    branch_id?: string | null;
    due_amount?: number;
    paid_amount?: number;
  }>;
  expenses: Array<{ branch_id?: string | null; amount?: number }>;
  attendanceDay: Array<{
    student_id?: string | null;
    branch_id?: string | null;
    status?: string | null;
  }>;
}): BranchReconciliationReport {
  const { branches, students, invoices, expenses, attendanceDay } = params;
  const mainBranch = branches.find((b) => b.is_main) || branches[0] || null;
  const mainBranchId = mainBranch?.id || null;
  const validIds = new Set(branches.map((b) => b.id));

  const studentBranchMap = new Map<string, string>();
  for (const s of students) {
    studentBranchMap.set(
      String(s.id),
      resolveBucketBranchId(s.branch_id, mainBranchId, validIds)
    );
  }

  const buckets = new Map<string, BranchReconciliationBucket>();
  for (const b of branches) {
    buckets.set(b.id, {
      branchId: b.id,
      branchName: b.name_bn,
      isMain: b.is_main,
      studentsCount: 0,
      duesTotal: 0,
      collectedTotal: 0,
      expensesTotal: 0,
      presentCount: 0,
    });
  }

  const getBucket = (branchId: string): BranchReconciliationBucket => {
    const existing = buckets.get(branchId);
    if (existing) return existing;
    const fallback: BranchReconciliationBucket = {
      branchId,
      branchName: "মূল শাখা",
      isMain: true,
      studentsCount: 0,
      duesTotal: 0,
      collectedTotal: 0,
      expensesTotal: 0,
      presentCount: 0,
    };
    buckets.set(branchId, fallback);
    return fallback;
  };

  let totalStudents = 0;
  for (const s of students) {
    const bid = resolveBucketBranchId(s.branch_id, mainBranchId, validIds);
    getBucket(bid).studentsCount += 1;
    totalStudents += 1;
  }

  let totalDues = 0;
  let totalCollected = 0;
  for (const inv of invoices) {
    const inferredBranch =
      inv.branch_id ||
      (inv.student_id ? studentBranchMap.get(String(inv.student_id)) : null);
    const bid = resolveBucketBranchId(inferredBranch, mainBranchId, validIds);
    const due = Math.max(0, Number(inv.due_amount) || 0);
    const paid = Math.max(0, Number(inv.paid_amount) || 0);
    getBucket(bid).duesTotal += due;
    getBucket(bid).collectedTotal += paid;
    totalDues += due;
    totalCollected += paid;
  }

  let totalExpenses = 0;
  for (const exp of expenses) {
    const bid = resolveBucketBranchId(exp.branch_id, mainBranchId, validIds);
    const amt = Math.max(0, Number(exp.amount) || 0);
    getBucket(bid).expensesTotal += amt;
    totalExpenses += amt;
  }

  let totalPresent = 0;
  for (const att of attendanceDay) {
    if (String(att.status || "").toLowerCase() !== "present") continue;
    const inferredBranch =
      att.branch_id ||
      (att.student_id ? studentBranchMap.get(String(att.student_id)) : null);
    const bid = resolveBucketBranchId(inferredBranch, mainBranchId, validIds);
    getBucket(bid).presentCount += 1;
    totalPresent += 1;
  }

  const byBranch = Array.from(buckets.values());
  const sumStudents = byBranch.reduce((a, b) => a + b.studentsCount, 0);
  const sumDues = byBranch.reduce((a, b) => a + b.duesTotal, 0);
  const sumCollected = byBranch.reduce((a, b) => a + b.collectedTotal, 0);
  const sumExpenses = byBranch.reduce((a, b) => a + b.expensesTotal, 0);
  const sumPresent = byBranch.reduce((a, b) => a + b.presentCount, 0);

  const studentsOk = sumStudents === totalStudents;
  const duesOk = Math.abs(sumDues - totalDues) < 0.01;
  const collectedOk = Math.abs(sumCollected - totalCollected) < 0.01;
  const expensesOk = Math.abs(sumExpenses - totalExpenses) < 0.01;
  const presentOk = sumPresent === totalPresent;

  return {
    madrasaWide: {
      studentsCount: totalStudents,
      duesTotal: totalDues,
      collectedTotal: totalCollected,
      expensesTotal: totalExpenses,
      presentCount: totalPresent,
    },
    byBranch,
    reconciled: {
      students: studentsOk,
      dues: duesOk,
      collected: collectedOk,
      expenses: expensesOk,
      present: presentOk,
      allMatch: studentsOk && duesOk && collectedOk && expensesOk && presentOk,
    },
  };
}
