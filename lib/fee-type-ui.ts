import type { FeeCategory, FeeStructureItem, FeeType } from "@/lib/fee-management";
import { isRestrictedFund, type FundItem } from "@/lib/fund-utils";

export const BOARDING_RESTRICTED_FUND_NOTE_BN =
  "বোর্ডিং/খাবার ফি যাকাত বা গোরাবা ফান্ডে জমা দেওয়া যাবে না — শরীয়ত অনুযায়ী এগুলো সংরক্ষিত ফান্ড।";

/**
 * Filters active funds selectable in the fee-type edit dialog (FOLLOWUP135 A5):
 * - For BOARDING category, excludes restricted funds (Zakat / Goraba per finance_is_restricted).
 * - For all other categories, returns all active funds unchanged.
 */
export function getSelectableFundsForFeeCategory<
  T extends Pick<FundItem, "id" | "name" | "code" | "category" | "is_active">,
>(funds: ReadonlyArray<T>, category?: FeeCategory | string | null): T[] {
  const active = (funds || []).filter((f) => f && f.is_active !== false);
  if (category === "BOARDING") {
    return active.filter((f) => !isRestrictedFund(f));
  }
  return active;
}

export interface FeeTypeFundOption {
  id: string;
  name: string;
  is_active?: boolean;
}

export interface FeeTypeActionResponse {
  success?: boolean;
  error?: string;
  message?: string;
  feeType?: FeeType;
}

export interface FeeTypeActionOutcome {
  ok: boolean;
  feedbackType: "success" | "error";
  feedbackText: string;
  updatedFeeType?: FeeType;
}

/**
 * Treat undefined is_active as active (matching existing fee-management semantics).
 */
export function isFeeTypeActive(feeType: Pick<FeeType, "is_active">): boolean {
  return feeType.is_active !== false;
}

export function countFeeTypesByStatus(feeTypes: ReadonlyArray<Pick<FeeType, "is_active">>): {
  total: number;
  active: number;
  inactive: number;
} {
  let active = 0;
  let inactive = 0;
  for (const ft of feeTypes) {
    if (isFeeTypeActive(ft)) active++;
    else inactive++;
  }
  return { total: feeTypes.length, active, inactive };
}

/**
 * Builds the payload for toggling a fee type's active/inactive status via the
 * existing saveFeeType server action, normalizing fund_id / fund_name against
 * active funds so postingFund() never rejects a stale fund_name.
 */
export function buildToggleFeeTypeActivePayload(
  feeType: FeeType,
  funds: ReadonlyArray<FeeTypeFundOption>,
  nextIsActive?: boolean
): Partial<FeeType> {
  const targetActive = typeof nextIsActive === "boolean" ? nextIsActive : !isFeeTypeActive(feeType);
  const activeFunds = (funds || []).filter((f) => f && f.is_active !== false);
  const matchedFund =
    activeFunds.find((f) => feeType.fund_id && f.id === feeType.fund_id) ||
    activeFunds.find((f) => feeType.fund_name && f.name === feeType.fund_name) ||
    null;

  return {
    id: feeType.id,
    name: feeType.name,
    code: feeType.code,
    category: feeType.category,
    frequency: feeType.frequency,
    default_amount: feeType.default_amount,
    fund_id: matchedFund?.id || feeType.fund_id || "",
    // Send authoritative catalog name when matched, otherwise omit stale name so postingFund resolves by ID cleanly
    fund_name: matchedFund ? matchedFund.name : "",
    is_system: feeType.is_system,
    is_active: targetActive,
  };
}

/**
 * Immutably inserts or replaces a fee type in the list.
 */
export function applyFeeTypeUpsert(
  feeTypes: ReadonlyArray<FeeType>,
  updated: FeeType
): FeeType[] {
  const idx = feeTypes.findIndex((ft) => ft.id === updated.id);
  if (idx === -1) {
    return [...feeTypes, updated];
  }
  const next = [...feeTypes];
  next[idx] = { ...next[idx], ...updated };
  return next;
}

/**
 * Immutably removes a deleted fee type from the list.
 */
export function applyFeeTypeRemoval(
  feeTypes: ReadonlyArray<FeeType>,
  removedId: string
): FeeType[] {
  return feeTypes.filter((ft) => ft.id !== removedId);
}

/**
 * Normalizes deleteFeeType server action output for the UI while preserving
 * the server's Bengali error message verbatim (never paraphrasing or swallowing it).
 */
export function resolveDeleteFeeTypeOutcome(
  result: FeeTypeActionResponse | null | undefined,
  feeType: Pick<FeeType, "name">
): FeeTypeActionOutcome {
  if (result?.success) {
    return {
      ok: true,
      feedbackType: "success",
      feedbackText: result.message || `"${feeType.name}" ফি খাতটি মুছে ফেলা হয়েছে।`,
    };
  }
  return {
    ok: false,
    feedbackType: "error",
    feedbackText:
      typeof result?.error === "string" && result.error.length > 0
        ? result.error
        : "ফি টাইপ মুছে ফেলা ব্যর্থ হয়েছে।",
  };
}

/**
 * Normalizes saveFeeType output when toggling active/inactive status.
 */
export function resolveToggleFeeTypeOutcome(
  result: FeeTypeActionResponse | null | undefined,
  feeType: FeeType,
  nextIsActive: boolean
): FeeTypeActionOutcome {
  if (result?.success) {
    const updatedFeeType: FeeType = result.feeType
      ? { ...feeType, ...result.feeType, is_active: result.feeType.is_active ?? nextIsActive }
      : { ...feeType, is_active: nextIsActive };
    return {
      ok: true,
      feedbackType: "success",
      feedbackText: nextIsActive
        ? `"${feeType.name}" ফি খাতটি পুনরায় সক্রিয় করা হয়েছে।`
        : `"${feeType.name}" ফি খাতটি নিষ্ক্রিয় করা হয়েছে।`,
      updatedFeeType,
    };
  }
  return {
    ok: false,
    feedbackType: "error",
    feedbackText:
      typeof result?.error === "string" && result.error.length > 0
        ? result.error
        : "ফি খাতের অবস্থা পরিবর্তন করা সম্ভব হয়নি।",
  };
}

/**
 * Computes fee structure totals matching the DB `public.finance_fee_config` contract:
 * - `monthlyTotal`: sum of MONTHLY items
 * - `onetimeTotal`: sum of all non-MONTHLY items (ONETIME, TERM, YEARLY, etc.)
 * Uses integer paise rounding to avoid floating-point drift.
 */
export function computeFeeStructureTotals(
  items: ReadonlyArray<Pick<FeeStructureItem, "frequency" | "amount">> | null | undefined,
): { monthlyTotal: number; onetimeTotal: number } {
  let monthlyTotal = 0;
  let onetimeTotal = 0;
  (items || []).forEach((item) => {
    if (item.frequency === "MONTHLY") monthlyTotal += Math.round(Number(item.amount) * 100);
    else onetimeTotal += Math.round(Number(item.amount) * 100);
  });
  return {
    monthlyTotal: monthlyTotal / 100,
    onetimeTotal: onetimeTotal / 100,
  };
}

