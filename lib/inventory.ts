export type AssetCategory =
  | "BOARDING"
  | "ELECTRICAL"
  | "FURNITURE"
  | "AUDIO_OFFICE"
  | "KITCHEN"
  | "GENERAL";

export type AssetCondition = "EXCELLENT" | "GOOD" | "NEEDS_REPAIR" | "DAMAGED";

export interface AssetItem {
  id: string;
  asset_code: string; // e.g. AST-BDG-001
  name: string;
  category: AssetCategory;
  category_name: string;
  total_qty: number;
  in_stock_qty: number;
  allocated_qty: number;
  damaged_qty: number;
  condition: AssetCondition;
  purchase_date: string;
  purchase_price_per_unit: number;
  total_value: number;
  vendor_or_donor?: string;
  voucher_no?: string;
  room_location?: string;
  description?: string;
  created_at: string;
  updated_at: string;
  is_archived?: boolean;
}

export interface AssetAllocation {
  id: string;
  asset_id: string;
  asset_name: string;
  asset_code: string;
  location_or_room: string; // e.g. "বোর্ডিং রুম ১০১ (দারুল ইক্বামাহ)"
  assigned_to_person?: string; // e.g. "মাওলানা নুরুল হক (হোস্টেল সুপার)"
  quantity: number;
  allocation_date: string;
  return_date?: string;
  status: "ACTIVE" | "RETURNED" | "DAMAGED";
  remarks?: string;
}

export interface MaintenanceRecord {
  id: string;
  asset_id: string;
  asset_name: string;
  asset_code: string;
  maintenance_date: string;
  issue_description: string;
  work_done: string;
  cost: number;
  technician_or_shop: string;
  voucher_no?: string;
  fund_id?: string;
  fund_name: string;
  auto_add_to_expense?: boolean;
  created_at: string;
}

export const ASSET_CATEGORIES: { id: AssetCategory; name: string; icon: string }[] = [
  { id: "BOARDING", name: "বোর্ডিং ও ছাত্রাবাস (খাট-তোশক)", icon: "Bed" },
  { id: "ELECTRICAL", name: "বৈদ্যুতিক ও ফ্যান-লাইট", icon: "Zap" },
  { id: "FURNITURE", name: "আসবাবপত্র (বেঞ্চ, রেহাল, টেবিল)", icon: "Armchair" },
  { id: "AUDIO_OFFICE", name: "মাইক ও অফিস সরঞ্জাম", icon: "Speaker" },
  { id: "KITCHEN", name: "রান্নাঘর ও ডাইনিং তৈজসপত্র", icon: "Utensils" },
  { id: "GENERAL", name: "অন্যান্য স্থায়ী সম্পদ", icon: "Box" },
];

export const VALID_ASSET_CATEGORIES: ReadonlySet<AssetCategory> = new Set(
  ASSET_CATEGORIES.map((c) => c.id),
);

export const VALID_ASSET_CONDITIONS: ReadonlySet<AssetCondition> = new Set([
  "EXCELLENT",
  "GOOD",
  "NEEDS_REPAIR",
  "DAMAGED",
]);

const ASSET_CATEGORY_PREFIX: Record<AssetCategory, string> = {
  BOARDING: "BDG",
  ELECTRICAL: "ELE",
  FURNITURE: "FRN",
  AUDIO_OFFICE: "AUD",
  KITCHEN: "KIT",
  GENERAL: "GEN",
};

export function generateAssetCode(category: AssetCategory, seq: number): string {
  const prefix = ASSET_CATEGORY_PREFIX[category] || "AST";
  return `AST-${prefix}-${String(seq).padStart(3, "0")}`;
}

/**
 * Generates the next unique category-scoped asset code (`AST-<CAT>-NNN`) using
 * `max + 1` over existing items in that category rather than `items.length + 1`,
 * preventing duplicate codes after deletions or cross-category additions.
 */
export function generateNextAssetCode(
  items: Array<{ asset_code?: string | null; category?: string | null }>,
  category: AssetCategory,
): string {
  const prefix = ASSET_CATEGORY_PREFIX[category] || "AST";
  const pattern = new RegExp(`^AST-${prefix}-(\\d+)$`, "i");
  const existingCodes = new Set<string>();
  let maxSeq = 0;

  for (const item of items || []) {
    const code = String(item?.asset_code || "").trim().toUpperCase();
    if (!code) continue;
    existingCodes.add(code);
    const match = code.match(pattern);
    if (match) {
      const seq = Number.parseInt(match[1], 10);
      if (Number.isFinite(seq) && seq > maxSeq) {
        maxSeq = seq;
      }
    }
  }

  let candidateSeq = maxSeq + 1;
  let candidate = generateAssetCode(category, candidateSeq);
  while (existingCodes.has(candidate.toUpperCase())) {
    candidateSeq += 1;
    candidate = generateAssetCode(category, candidateSeq);
  }
  return candidate;
}

export function getAssetCategoryName(category: AssetCategory): string {
  return ASSET_CATEGORIES.find((c) => c.id === category)?.name || "মাদরাসা সম্পদ";
}
