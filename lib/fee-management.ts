import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "@/app/actions/students";
import { getMadrasaMetadata, saveMadrasaMetadata, AcademicSession, StudentEnrollment } from "@/lib/sessions";

export type FeeFrequency = "ONETIME" | "MONTHLY" | "TERM" | "YEARLY";
export type FeeCategory = "ACADEMIC" | "BOARDING" | "ADMINISTRATIVE" | "OTHER";
export type FeeStatus = "UNPAID" | "PARTIAL" | "PAID" | "OVERDUE" | "WAIVED";
export type PaymentMethod = "Cash" | "Bank" | "bKash" | "Nagad" | "Rocket" | "Other";
export type PaymentStatus = "COMPLETED" | "REVERSED" | "VOID";

export interface FeeType {
  id: string;
  name: string; // e.g. "মাসিক বেতন"
  code: string; // e.g. "MONTHLY"
  category: FeeCategory;
  frequency: FeeFrequency;
  default_amount: number;
  fund_id?: string; // Target fund ID e.g. "fund-general", "fund-lillah"
  fund_name?: string; // Target fund name e.g. "সাধারণ ফান্ড (General Fund)"
  is_active: boolean;
  is_system?: boolean;
}

export interface FeeStructureItem {
  fee_type_id: string;
  fee_type_name: string;
  amount: number;
  frequency: FeeFrequency;
  fund_id?: string;
  fund_name?: string;
}

export interface FeeStructure {
  id: string;
  madrasa_id: string;
  session_id: string;
  class_id: string; // "ALL" or specific class_id
  class_name: string;
  student_category: "ALL" | "RESIDENTIAL" | "NON_RESIDENTIAL" | "ORPHAN" | "DAY_CARE";
  name: string;
  items: FeeStructureItem[];
  total_monthly_amount: number;
  total_onetime_amount: number;
  created_at: string;
  updated_at: string;
}

export interface StudentFee {
  id: string;
  madrasa_id: string;
  session_id: string;
  student_id: string;
  student_name?: string;
  student_roll?: string;
  class_id?: string;
  class_name?: string;
  fee_type_id: string;
  fee_type_name: string;
  fund_id?: string;
  fund_name?: string;
  billing_period: string; // e.g. "Muharram 1447" or "January 2026" or "Admission 1447"
  month_name?: string;
  year?: string;
  due_date: string;
  base_amount: number;
  discount_amount: number;
  discount_reason?: string;
  fine_amount: number;
  fine_reason?: string;
  payable_amount: number; // base_amount - discount_amount + fine_amount
  paid_amount: number;
  due_amount: number; // payable_amount - paid_amount
  status: FeeStatus;
  created_at: string;
  updated_at: string;
}

export interface PaymentAllocation {
  student_fee_id?: string;
  fee_type_id?: string;
  fee_type_name: string;
  billing_period?: string;
  allocated_amount: number;
  fund_id?: string; // Target fund ID chosen at collection or defaulted
  fund_name?: string; // Target fund Name chosen at collection or defaulted
  discount_applied?: number;
  fine_applied?: number;
}

export interface FeePayment {
  id: string;
  receipt_no: string; // e.g. "MR-2026-000125"
  madrasa_id: string;
  session_id: string;
  student_id: string;
  student_name: string;
  student_roll?: string;
  class_name?: string;
  fund_id?: string;
  fund_name?: string;
  total_amount_received: number;
  payment_date: string;
  payment_method: PaymentMethod;
  transaction_ref?: string;
  allocations: PaymentAllocation[];
  discount_total: number;
  fine_total: number;
  advance_amount: number;
  collector_name: string;
  notes?: string;
  status: PaymentStatus;
  db_fee_id?: string;
  reversal_reason?: string;
  reversed_at?: string;
  reversed_by?: string;
  cancellation_reason?: string;
  voided_at?: string;
  voided_by?: string;
  idempotency_key?: string;
  created_at: string;
}

export interface FeeDiscountWaiver {
  id: string;
  madrasa_id: string;
  session_id: string;
  student_id: string;
  discount_type: "FIXED" | "PERCENTAGE" | "SCHOLARSHIP" | "FULL_WAIVER";
  value: number;
  fee_type_id?: string;
  reason: string;
  status: "APPROVED" | "PENDING" | "REJECTED";
  approved_by?: string;
  created_at: string;
}

export interface FeeAuditLog {
  id: string;
  madrasa_id: string;
  action: string;
  user_name: string;
  user_role: string;
  record_id?: string;
  details: string;
  created_at: string;
}

/**
 * Standard default Fee Types for Qawmi Madrasas
 */
export const DEFAULT_FEE_TYPES: FeeType[] = [
  { id: "ft_admission", name: "ভর্তি ফি (Admission Fee)", code: "ADMISSION", category: "ACADEMIC", frequency: "ONETIME", default_amount: 2000, fund_id: "fund-general", fund_name: "সাধারণ ফান্ড (General Fund)", is_active: true, is_system: true },
  { id: "ft_monthly", name: "মাসিক বেতন (Monthly Tuition)", code: "MONTHLY", category: "ACADEMIC", frequency: "MONTHLY", default_amount: 1000, fund_id: "fund-general", fund_name: "সাধারণ ফান্ড (General Fund)", is_active: true, is_system: true },
  { id: "ft_exam", name: "পরীক্ষার ফি (Exam Fee)", code: "EXAM", category: "ACADEMIC", frequency: "TERM", default_amount: 300, fund_id: "fund-general", fund_name: "সাধারণ ফান্ড (General Fund)", is_active: true, is_system: true },
  { id: "ft_hostel", name: "বোর্ডিং ও খাবার ফি (Hostel/Food)", code: "HOSTEL", category: "BOARDING", frequency: "MONTHLY", default_amount: 2000, fund_id: "fund-general", fund_name: "সাধারণ ফান্ড (General Fund)", is_active: true, is_system: true },
  { id: "ft_books", name: "কিতাব ও পাঠ্যপুস্তক ফি (Books)", code: "BOOKS", category: "ACADEMIC", frequency: "ONETIME", default_amount: 1000, fund_id: "fund-general", fund_name: "সাধারণ ফান্ড (General Fund)", is_active: true, is_system: true },
  { id: "ft_library", name: "কুতুবখানা / লাইব্রেরি ফি", code: "LIBRARY", category: "ACADEMIC", frequency: "YEARLY", default_amount: 200, fund_id: "fund-general", fund_name: "সাধারণ ফান্ড (General Fund)", is_active: true, is_system: true },
  { id: "ft_idcard", name: "আইডি কার্ড ও ব্যাজ ফি", code: "IDCARD", category: "ADMINISTRATIVE", frequency: "ONETIME", default_amount: 150, fund_id: "fund-general", fund_name: "সাধারণ ফান্ড (General Fund)", is_active: true, is_system: true },
  { id: "ft_transport", name: "যাতায়াত / পরিবহন ফি", code: "TRANSPORT", category: "OTHER", frequency: "MONTHLY", default_amount: 800, fund_id: "fund-general", fund_name: "সাধারণ ফান্ড (General Fund)", is_active: true, is_system: true },
  { id: "ft_uniform", name: "পোশাক / ইউনিফর্ম ফি", code: "UNIFORM", category: "ADMINISTRATIVE", frequency: "ONETIME", default_amount: 600, fund_id: "fund-general", fund_name: "সাধারণ ফান্ড (General Fund)", is_active: true, is_system: true },
  { id: "ft_certificate", name: "সনদ ও প্রশংসাপত্র ফি", code: "CERTIFICATE", category: "ADMINISTRATIVE", frequency: "ONETIME", default_amount: 300, fund_id: "fund-general", fund_name: "সাধারণ ফান্ড (General Fund)", is_active: true, is_system: true },
  { id: "ft_other", name: "বিবিধ / অন্যান্য ফি", code: "OTHER", category: "OTHER", frequency: "ONETIME", default_amount: 100, fund_id: "fund-general", fund_name: "সাধারণ ফান্ড (General Fund)", is_active: true, is_system: true },
];

/**
 * Months list (Hijri and Gregorian)
 */
export const HIJRI_MONTHS = [
  { id: "Muharram", name: "মুহাররম (Muharram)" },
  { id: "Safar", name: "সফর (Safar)" },
  { id: "Rabi-ul-Awwal", name: "রবিউল আউয়াল (Rabi' al-Awwal)" },
  { id: "Rabi-uth-Thani", name: "রবিউস সানি (Rabi' al-Thani)" },
  { id: "Jumada-al-Awwal", name: "জমাদিউল আউয়াল (Jumada al-Awwal)" },
  { id: "Jumada-uth-Thani", name: "জমাদিউস সানি (Jumada al-Thani)" },
  { id: "Rajab", name: "রজব (Rajab)" },
  { id: "Shaban", name: "শাবান (Sha'ban)" },
  { id: "Ramadan", name: "রমজান (Ramadan)" },
  { id: "Shawwal", name: "শাওয়াল (Shawwal)" },
  { id: "Dhul-Qadah", name: "জিলকদ (Dhu al-Qi'dah)" },
  { id: "Dhul-Hijjah", name: "জিলহজ (Dhu al-Hijjah)" },
];

export const GREGORIAN_MONTHS = [
  { id: "January", name: "জানুয়ারি (January)" },
  { id: "February", name: "ফেব্রুয়ারি (February)" },
  { id: "March", name: "মার্চ (March)" },
  { id: "April", name: "এপ্রিল (April)" },
  { id: "May", name: "মে (May)" },
  { id: "June", name: "জুন (June)" },
  { id: "July", name: "জুলাই (July)" },
  { id: "August", name: "আগস্ট (August)" },
  { id: "September", name: "সেপ্টেম্বর (September)" },
  { id: "October", name: "অক্টোবর (October)" },
  { id: "November", name: "নভেম্বর (November)" },
  { id: "December", name: "ডিসেম্বর (December)" },
];

export interface MadrasaFeeData {
  fee_types?: FeeType[];
  fee_structures?: FeeStructure[];
  student_fees?: StudentFee[];
  payments?: FeePayment[];
  discounts?: FeeDiscountWaiver[];
  audit_logs?: FeeAuditLog[];
  receipt_counter?: number;
  student_profiles?: Record<string, any>;
}

/**
 * The 11 built-in system fee-type IDs (FOLLOWUP66).
 */
export const SYSTEM_FEE_TYPE_IDS: ReadonlySet<string> = new Set(
  DEFAULT_FEE_TYPES.map((ft) => ft.id),
);

/**
 * True when a fee type is a virtual/built-in system template (not deletable,
 * only editable/deactivatable per tenant). Materialized preset copies created
 * under FOLLOWUP135 have new UUID IDs and `is_system: false`, so this returns
 * `false` for them.
 */
export function isSystemFeeType(
  feeType?: Pick<FeeType, "id" | "is_system"> | null,
): boolean {
  if (!feeType) return false;
  return (
    SYSTEM_FEE_TYPE_IDS.has(String(feeType.id || "").trim()) ||
    Boolean(feeType.is_system)
  );
}

export type FeeTypeOverrideEntry = Partial<FeeType> & {
  madrasa_id?: string;
  is_deleted?: boolean;
  deleted_at?: string;
  updated_at?: string;
};

/**
 * Merges a tenant's fee types with per-tenant `meta.fee_type_overrides` (FOLLOWUP135 A1, FOLLOWUP136 A2)
 * and respects grandfathered vs empty-start preset semantics (FOLLOWUP135 B1/B3):
 * - Grandfathered tenants (`includeVirtualDefaults = true`): start from the 11
 *   built-in templates, overlay tenant SQL/metadata rows, append tenant custom rows,
 *   then apply per-tenant `fee_type_overrides` on top.
 * - New post-FOLLOWUP135 tenants (`includeVirtualDefaults = false`): return ONLY
 *   the tenant's own rows (empty `[]` when nothing has been loaded or created yet).
 * - Any fee type tombstoned with `is_deleted: true` in `overrides` is excluded from
 *   this tenant's list without affecting any other tenant or historical bills/receipts.
 */
export function mergeFeeTypesWithOverrides(params: {
  baseFeeTypes?: ReadonlyArray<FeeType> | null;
  overrides?: Record<string, FeeTypeOverrideEntry> | null;
  includeVirtualDefaults: boolean;
}): FeeType[] {
  const baseList = Array.isArray(params.baseFeeTypes) ? params.baseFeeTypes : [];
  const overrides =
    params.overrides && typeof params.overrides === "object"
      ? params.overrides
      : {};

  const map = new Map<string, FeeType>();

  if (params.includeVirtualDefaults) {
    for (const tpl of DEFAULT_FEE_TYPES) {
      map.set(tpl.id, { ...tpl });
    }
  }

  for (const row of baseList) {
    const id = String(row?.id || "").trim();
    if (!id) continue;
    const prev = map.get(id);
    map.set(id, {
      ...(prev || {}),
      ...row,
      id,
      default_amount: Number(row.default_amount) || 0,
      is_active: row.is_active !== false,
      is_system: SYSTEM_FEE_TYPE_IDS.has(id) ? true : Boolean(row.is_system),
    } as FeeType);
  }

  for (const [rawId, ov] of Object.entries(overrides)) {
    const id = String(ov?.id || rawId || "").trim();
    if (!id || !ov || typeof ov !== "object") continue;
    if (ov.is_deleted === true) {
      map.delete(id);
      continue;
    }
    const prev = map.get(id) || DEFAULT_FEE_TYPES.find((t) => t.id === id);
    if (!prev && !params.includeVirtualDefaults) continue;
    map.set(id, {
      ...(prev || {}),
      ...ov,
      id,
      default_amount:
        ov.default_amount !== undefined
          ? Number(ov.default_amount) || 0
          : Number(prev?.default_amount) || 0,
      is_active:
        ov.is_active !== undefined
          ? ov.is_active !== false
          : prev?.is_active !== false,
      is_system: SYSTEM_FEE_TYPE_IDS.has(id)
        ? true
        : Boolean(ov.is_system ?? prev?.is_system),
    } as FeeType);
  }

  return Array.from(map.values());
}

/**
 * Resolves a historical fee type's display name for past bills/receipts even after
 * the tenant deletes a virtual system template or custom fee type (FOLLOWUP135 B4 / FOLLOWUP136 A2).
 */
export function resolveHistoricalFeeTypeName(
  feeTypes: ReadonlyArray<Pick<FeeType, "id" | "name">> | null | undefined,
  feeTypeId?: string | null,
  storedName?: string | null,
): string {
  const stored = String(storedName || "").trim();
  if (stored) return stored;
  const id = String(feeTypeId || "").trim();
  if (!id) return "";
  const active = (feeTypes || []).find((f) => f && f.id === id);
  if (active?.name) return active.name;
  const tpl = DEFAULT_FEE_TYPES.find((t) => t.id === id);
  if (tpl?.name) return tpl.name;
  return id;
}

/**
 * Removes a deleted fee type's item from every fee structure belonging to the tenant,
 * recomputing each structure's `total_monthly_amount` (MONTHLY sum) and
 * `total_onetime_amount` (all non-MONTHLY sum — FOLLOWUP133 contract) with paise precision.
 * Structures left with zero items are removed so no invalid empty structure persists (FOLLOWUP136 A3).
 */
export function removeFeeTypeFromStructures(
  structures: ReadonlyArray<FeeStructure> | null | undefined,
  feeTypeId: string,
): {
  nextStructures: FeeStructure[];
  updatedStructures: FeeStructure[];
  deletedStructureIds: string[];
  affectedCount: number;
} {
  const targetId = String(feeTypeId || "").trim();
  const list = Array.isArray(structures) ? structures : [];
  if (!targetId || list.length === 0) {
    return {
      nextStructures: [...list],
      updatedStructures: [],
      deletedStructureIds: [],
      affectedCount: 0,
    };
  }

  const nextStructures: FeeStructure[] = [];
  const updatedStructures: FeeStructure[] = [];
  const deletedStructureIds: string[] = [];
  let affectedCount = 0;

  for (const struct of list) {
    const items: FeeStructureItem[] = Array.isArray(struct.items) ? struct.items : [];
    const remaining = items.filter((item) => item?.fee_type_id !== targetId);
    if (remaining.length === items.length) {
      nextStructures.push(struct);
      continue;
    }

    affectedCount += 1;
    if (remaining.length === 0) {
      deletedStructureIds.push(struct.id);
      continue;
    }

    let monthlyPaise = 0;
    let onetimePaise = 0;
    for (const item of remaining) {
      const paise = Math.round(Number(item.amount || 0) * 100);
      if (item.frequency === "MONTHLY") monthlyPaise += paise;
      else onetimePaise += paise;
    }

    const recomputed: FeeStructure = {
      ...struct,
      items: remaining,
      total_monthly_amount: monthlyPaise / 100,
      total_onetime_amount: onetimePaise / 100,
      updated_at: new Date().toISOString(),
    };
    nextStructures.push(recomputed);
    updatedStructures.push(recomputed);
  }

  return {
    nextStructures,
    updatedStructures,
    deletedStructureIds,
    affectedCount,
  };
}

/**
 * Materializes tenant-owned copies of the 11 standard fee types (FOLLOWUP135 B2):
 * - Fresh UUID IDs (never `ft_admission`, etc.)
 * - `is_system: false` (fully editable and deletable)
 * - Mapped to the tenant's OWN General fund copy (`generalFund.id` / `generalFund.name`)
 * - Skips any preset whose code already exists in `existingFeeTypes` (idempotent).
 */
export function buildMaterializedFeeTypePresets(params: {
  madrasaId: string;
  generalFund: { id: string; name: string };
  existingFeeTypes?: ReadonlyArray<Pick<FeeType, "id" | "code" | "name" | "is_active">>;
  makeId?: () => string;
}): FeeType[] {
  const makeId = params.makeId || (() => crypto.randomUUID());
  const existingCodes = new Set(
    (params.existingFeeTypes || [])
      .map((ft) => String(ft?.code || "").trim().toUpperCase())
      .filter(Boolean),
  );

  const materialized: FeeType[] = [];
  for (const tpl of DEFAULT_FEE_TYPES) {
    const codeKey = tpl.code.trim().toUpperCase();
    if (existingCodes.has(codeKey)) continue;
    existingCodes.add(codeKey);
    materialized.push({
      id: makeId(),
      name: tpl.name,
      code: tpl.code,
      category: tpl.category,
      frequency: tpl.frequency,
      default_amount: tpl.default_amount,
      fund_id: params.generalFund.id,
      fund_name: params.generalFund.name,
      is_active: true,
      is_system: false,
    });
  }
  return materialized;
}

export interface FeeTypeMirrorRow {
  id: string;
  madrasa_id: string;
  name: string;
  code: string;
  category: string;
  frequency: string;
  default_amount: number;
  is_active: boolean;
  is_system: boolean;
  fund_id: string | null;
  fund_name: string | null;
}

/**
 * Shapes tenant fee types for safe mirroring into `public.fee_types`:
 * - Maps the 11 built-in `DEFAULT_FEE_TYPES` IDs to `is_system = true`;
 *   tenant custom types keep `is_system = false` and the tenant's own `madrasa_id`.
 * - Because `public.fee_types` has PK `(id)` alone, NEVER overwrites or claims a
 *   row whose `madrasa_id` already belongs to another tenant — skips it instead.
 */
export function buildFeeTypeMirrorRows(params: {
  madrasaId: string;
  feeTypes: FeeType[];
  existingOwnersById:
    | ReadonlyMap<string, string | null | undefined>
    | Record<string, string | null | undefined>;
}): { rowsToUpsert: FeeTypeMirrorRow[]; skippedForeignIds: string[] } {
  const tenantId = String(params.madrasaId || "").trim();
  if (!tenantId || !Array.isArray(params.feeTypes) || params.feeTypes.length === 0) {
    return { rowsToUpsert: [], skippedForeignIds: [] };
  }

  const getOwner = (id: string): string | null => {
    const raw =
      params.existingOwnersById instanceof Map
        ? params.existingOwnersById.get(id)
        : (params.existingOwnersById as Record<string, string | null | undefined>)?.[id];
    const trimmed = String(raw || "").trim();
    return trimmed || null;
  };

  const rowsToUpsert: FeeTypeMirrorRow[] = [];
  const skippedForeignIds: string[] = [];
  const seen = new Set<string>();

  for (const ft of params.feeTypes) {
    const id = String(ft?.id || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const existingOwner = getOwner(id);
    if (existingOwner && existingOwner !== tenantId) {
      skippedForeignIds.push(id);
      continue;
    }

    const isSystem = SYSTEM_FEE_TYPE_IDS.has(id);
    rowsToUpsert.push({
      id,
      madrasa_id: tenantId,
      name: String(ft.name || "").trim() || id,
      code: String(ft.code || ft.name || id).trim(),
      category: String(ft.category || "OTHER"),
      frequency: String(ft.frequency || "MONTHLY"),
      default_amount: Number(ft.default_amount) || 0,
      // Keep shared system FK parent rows active in public.fee_types; per-tenant
      // deactivation is tracked in meta.fee_type_overrides so one tenant never disables another.
      is_active: isSystem ? true : ft.is_active !== false,
      is_system: isSystem,
      fund_id: ft.fund_id ? String(ft.fund_id) : null,
      fund_name: ft.fund_name ? String(ft.fund_name) : null,
    });
  }

  return { rowsToUpsert, skippedForeignIds };
}

export type DeleteFeeTypeDecision =
  | { allowed: true }
  | { allowed: false; reason: "invalid" | "system" | "referenced"; error: string };

/**
 * Pure guard for `deleteFeeType` (FOLLOWUP136 A4 — supersedes FOLLOWUP66/135 delete blocks):
 * - Any fee type belonging to the tenant's list (including the 11 built-in system templates
 *   and bill/structure-referenced types) is deletable by the tenant.
 * - Virtual system templates and bill-referenced types are tombstoned per tenant in
 *   `meta.fee_type_overrides[id]` (`is_deleted: true`), leaving other tenants and
 *   historical bills/receipts untouched.
 * - Only an empty/missing `feeTypeId` is rejected here; tenant isolation and foreign custom-ID
 *   protection remain enforced at the server action & DB `finance_fee_config` layers.
 */
export function evaluateDeleteFeeTypeGuard(params: {
  feeTypeId: string;
  feeType?: Pick<FeeType, "id" | "is_system"> | null;
  referencedBillCount: number;
}): DeleteFeeTypeDecision {
  const id = String(params.feeTypeId || "").trim();
  if (!id) {
    return {
      allowed: false,
      reason: "invalid",
      error: "সঠিক ফি খাতের পরিচয় পাওয়া যায়নি।",
    };
  }
  return { allowed: true };
}
