// Fund Category, Donor and Donation types and utilities

export type DonorFrequency = "Monthly" | "Annual" | "OneTime";

export interface FundItem {
  id: string;
  madrasa_id?: string;
  name: string; // e.g. "সাধারণ ফান্ড", "লিল্লাহ বোর্ডিং ফান্ড", "যাকাত ফান্ড"
  code: string; // e.g. "GEN", "LIL", "ZKT"
  category: "General" | "Lillah" | "Zakat" | "Fitra" | "Development" | "Education" | "Other";
  description?: string;
  target_amount?: number;
  current_balance?: number;
  total_collected?: number;
  total_expense?: number;
  journal_in?: number;
  journal_out?: number;
  net_movement?: number;
  donations_count?: number;
  unique_donors_count?: number;
  color?: string;
  is_default?: boolean;
  is_active?: boolean;
  created_at?: string;
}

export interface DonorItem {
  id: string;
  madrasa_id?: string;
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  donor_type: DonorFrequency; // "Monthly" | "Annual" | "OneTime"
  pledge_amount?: number; // প্রতিশ্রুতিবদ্ধ পরিমাণ
  preferred_fund?: string; // পছন্দের ফান্ড ID বা নাম
  notes?: string;
  created_at?: string;
  total_donated?: number;
  donation_count?: number;
  last_donation_date?: string;
}

export interface DonationItem {
  id: string;
  madrasa_id?: string;
  donor_id?: string | null;
  amount: number;
  donation_type?: string; // "Zakat" | "Lillah" | "General" | "Fitra" | Custom Fund
  fund_id?: string;
  fund_name?: string;
  donation_date: string;
  receipt_no?: string;
  payment_method?: string; // "Cash" | "bKash" | "Nagad" | "Bank" | "Other"
  transaction_id?: string;
  notes?: string;
  status?: "COMPLETED" | "VOID";
  cancellation_reason?: string;
  voided_at?: string;
  voided_by?: string;
  created_at?: string;
  is_mahfil_settlement?: boolean;
  mahfil_title?: string;
  donors?: {
    id?: string;
    name: string;
    phone?: string;
    address?: string;
    donor_type?: string;
  } | null;
}

export interface FundTransactionRecord {
  journal_kind?: string;
  id: string;
  type: "INCOME" | "EXPENSE" | "MAHFIL_SURPLUS" | "MAHFIL_DEFICIT" | "JOURNAL_IN" | "JOURNAL_OUT";
  fund_id?: string;
  fund_name: string;
  amount: number;
  date: string;
  source_or_recipient: string;
  voucher_no: string;
  payment_method?: string;
  notes?: string;
  category?: string;
  is_mahfil_settlement?: boolean;
  status?: "COMPLETED" | "VOID";
  cancellation_reason?: string;
}

// Built-in Standard Default Funds
export const DEFAULT_FUNDS: FundItem[] = [
  {
    id: "fund-general",
    name: "সাধারণ ফান্ড (General Fund)",
    code: "GEN",
    category: "General",
    description: "মাদরাসার সাধারণ পরিচালন ও প্রশাসনিক খরচের জন্য অনুদান",
    color: "emerald",
    is_default: true,
    is_active: true,
  },
  {
    id: "fund-lillah",
    name: "লিল্লাহ বোর্ডিং ফান্ড (Lillah Fund)",
    code: "LIL",
    category: "Lillah",
    description: "দরিদ্র, এতিম ও অসচ্ছল শিক্ষার্থীদের খাবার, কিতাব ও আবাসন সহায়তা",
    color: "indigo",
    is_default: true,
    is_active: true,
  },
  {
    id: "fund-zakat",
    name: "যাকাত ফান্ড (Zakat Fund)",
    code: "ZKT",
    category: "Zakat",
    description: "শরিয়ত সম্মত খাতে ব্যবহারের জন্য প্রাপ্ত যাকাতের অর্থ",
    color: "amber",
    is_default: true,
    is_active: true,
  },
  {
    id: "fund-fitra",
    name: "ফিতরা ও সদকা ফান্ড (Fitra & Sadaqah)",
    code: "FTR",
    category: "Fitra",
    description: "সদকাতুল ফিতর ও নফল সদকা সংগ্রহের ফান্ড",
    color: "rose",
    is_default: true,
    is_active: true,
  },
  {
    id: "fund-dev",
    name: "মসজিদ ও উন্নয়ন ফান্ড (Development Fund)",
    code: "DEV",
    category: "Development",
    description: "মাদরাসা ও মসজিদ ভবন নির্মাণ, সংস্কার ও অবকাঠামো উন্নয়ন",
    color: "sky",
    is_default: true,
    is_active: true,
  },
  {
    id: "fund-orphan",
    name: "এতিম কল্যাণ ফান্ড (Orphan Welfare Fund)",
    code: "ORP",
    category: "Education",
    description: "এতিম শিক্ষার্থীদের সার্বিক ভরণপোষণ ও শিক্ষা সহায়তা",
    color: "purple",
    is_default: true,
    is_active: true,
  }
];

export const SYSTEM_DEFAULT_FUND_IDS: ReadonlySet<string> = new Set(
  DEFAULT_FUNDS.map((f) => f.id),
);

export const PRESET_EMPTY_ERROR_BN =
  "আগে প্রিসেট লোড করুন বা কাস্টম তৈরি করুন";

export type TenantPresetsState = "empty" | "loaded";

/**
 * Resolves logical preset state for a tenant (FOLLOWUP135 B3):
 * - Existing tenants (absent/null `presets_state`) are grandfathered as "loaded".
 * - New signups explicitly start with `presets_state: "empty"`.
 */
export function resolveTenantPresetsState(
  meta?: Record<string, any> | null,
): TenantPresetsState {
  const raw = String(meta?.presets_state ?? "").trim().toLowerCase();
  return raw === "empty" ? "empty" : "loaded";
}

/**
 * Returns true ONLY for grandfathered pre-FOLLOWUP135 tenants (where
 * `presets_state` is absent/legacy). Post-FOLLOWUP135 tenants (whether "empty"
 * or materialized "loaded") own their own UUID rows and never inject virtual
 * DEFAULT_FUNDS / DEFAULT_FEE_TYPES.
 */
export function usesVirtualDefaults(
  meta?: Record<string, any> | null,
): boolean {
  const raw = String(meta?.presets_state ?? "").trim().toLowerCase();
  return raw === "" || raw === "legacy";
}

/**
 * True when a fund row is one of the shared virtual system default funds
 * (as opposed to a tenant-owned custom or materialized preset fund).
 */
export function isVirtualDefaultFund(
  fund?: Pick<FundItem, "id" | "is_default"> | null,
): boolean {
  return Boolean(fund?.is_default);
}

/**
 * Materializes tenant-owned copies (new UUID ids, is_default=false) of the 6
 * standard preset funds without duplicating any existing active fund code.
 * Always resolves and returns the tenant's own General fund copy.
 */
export function buildMaterializedFundPresets(
  madrasaId: string,
  existingFunds: ReadonlyArray<
    Pick<FundItem, "id" | "code" | "category" | "name" | "is_active" | "is_default">
  > = [],
  makeId: () => string = () => crypto.randomUUID(),
): { toInsert: FundItem[]; generalFund: FundItem } {
  const activeExisting = (existingFunds || []).filter(
    (f) => f && f.is_active !== false && !f.is_default,
  );
  const existingByCode = new Map<string, FundItem>();
  for (const f of activeExisting) {
    const codeKey = String(f.code || "").trim().toUpperCase();
    if (codeKey && !existingByCode.has(codeKey)) {
      existingByCode.set(codeKey, f as FundItem);
    }
  }

  const now = new Date().toISOString();
  const toInsert: FundItem[] = [];
  let generalFund: FundItem | null =
    (activeExisting.find(
      (f) =>
        String(f.code || "").trim().toUpperCase() === "GEN" ||
        f.category === "General",
    ) as FundItem | undefined) || null;

  for (const tpl of DEFAULT_FUNDS) {
    const codeKey = tpl.code.trim().toUpperCase();
    const already = existingByCode.get(codeKey);
    if (already) {
      if (tpl.category === "General" && !generalFund) {
        generalFund = already;
      }
      continue;
    }

    const materialized: FundItem = {
      id: `fund-${makeId()}`,
      madrasa_id: madrasaId,
      name: tpl.name,
      code: tpl.code,
      category: tpl.category,
      description: tpl.description,
      color: tpl.color,
      target_amount: 0,
      is_default: false,
      is_active: true,
      created_at: now,
    };
    toInsert.push(materialized);
    existingByCode.set(codeKey, materialized);
    if (tpl.category === "General" && !generalFund) {
      generalFund = materialized;
    }
  }

  if (!generalFund) {
    generalFund =
      toInsert.find((f) => f.category === "General") ||
      (activeExisting[0] as FundItem | undefined) || {
        id: `fund-${makeId()}`,
        madrasa_id: madrasaId,
        name: DEFAULT_FUNDS[0].name,
        code: DEFAULT_FUNDS[0].code,
        category: "General",
        description: DEFAULT_FUNDS[0].description,
        color: DEFAULT_FUNDS[0].color,
        target_amount: 0,
        is_default: false,
        is_active: true,
        created_at: now,
      };
    if (
      !activeExisting.some((f) => f.id === generalFund!.id) &&
      !toInsert.some((f) => f.id === generalFund!.id)
    ) {
      toInsert.unshift(generalFund);
    }
  }

  return { toInsert, generalFund };
}

/**
 * Read-only historical fund label resolver (FOLLOWUP135 B4/B7):
 * checks the tenant's catalog first, then falls back to static DEFAULT_FUNDS
 * templates ONLY for displaying historical labels — never for active pickers.
 */
export function resolveHistoricalFundLabel(
  funds: ReadonlyArray<FundItem>,
  idOrLabel?: string | null,
): string | null {
  const key = String(idOrLabel || "").trim();
  if (!key) return null;
  const direct = (funds || []).find((f) => f.id === key);
  if (direct?.name) return direct.name;
  const matched = exactFundLabel(funds as FundItem[], key);
  if (matched?.name) return matched.name;
  const staticDirect = DEFAULT_FUNDS.find((f) => f.id === key);
  if (staticDirect?.name) return staticDirect.name;
  const staticMatched = exactFundLabel(DEFAULT_FUNDS, key);
  return staticMatched?.name || null;
}

export function getDonorTypeBadge(type?: string): { label: string; bg: string; text: string } {
  switch (type) {
    case "Monthly":
    case "মাসিক":
      return { label: "মাসিক দাতা", bg: "bg-blue-100", text: "text-blue-800" };
    case "Annual":
    case "Yearly":
    case "বার্ষিক":
      return { label: "বার্ষিক দাতা", bg: "bg-purple-100", text: "text-purple-800" };
    case "OneTime":
    case "General":
    case "এককালীন":
    default:
      return { label: "এককালীন দাতা", bg: "bg-slate-100", text: "text-slate-800" };
  }
}

export function getFundCategoryBadge(category?: string): { label: string; bg: string; text: string } {
  switch (category) {
    case "General":
      return { label: "সাধারণ ফান্ড", bg: "bg-emerald-100", text: "text-emerald-800" };
    case "Lillah":
      return { label: "লিল্লাহ ফান্ড", bg: "bg-indigo-100", text: "text-indigo-800" };
    case "Zakat":
      return { label: "যাকাত ফান্ড", bg: "bg-amber-100", text: "text-amber-800" };
    case "Fitra":
      return { label: "ফিতরা ও সদকা", bg: "bg-rose-100", text: "text-rose-800" };
    case "Development":
      return { label: "উন্নয়ন ফান্ড", bg: "bg-sky-100", text: "text-sky-800" };
    case "Education":
      return { label: "শিক্ষা ও এতিম", bg: "bg-purple-100", text: "text-purple-800" };
    default:
      return { label: "কাস্টম ফান্ড", bg: "bg-teal-100", text: "text-teal-800" };
  }
}

export function getPaymentMethodName(method?: string): string {
  switch (method) {
    case "Cash": return "নগদ (Cash)";
    case "bKash": return "বিকাশ (bKash)";
    case "Nagad": return "নগদ (Nagad)";
    case "Rocket": return "রকেট (Rocket)";
    case "Bank": return "ব্যাংক একাউন্ট (Bank)";
    case "Cheque": return "চেক (Cheque)";
    default: return method || "নগদ (Cash)";
  }
}

// Helper to parse fund & voucher metadata from description if stored like [FUND: fund_id | name][VOUCHER: voucher_no]
export function parseExpenseFund(rawDesc: string | null | undefined): { cleanDesc: string; fundId?: string; fundName?: string; voucherNo?: string } {
  const desc = (rawDesc || "").trim();
  let fundId = undefined;
  let fundName = undefined;
  let voucherNo = undefined;

  // Extract VOUCHER tag if present: [VOUCHER: EXP-YYMM-001]
  const vMatch = desc.match(/\[VOUCHER:\s*([^\]]+)\]/i);
  if (vMatch && vMatch[1]) {
    voucherNo = vMatch[1].trim();
  }

  // Extract FUND tag if present: [FUND: fund_id | name]
  const fMatch = desc.match(/\[FUND:\s*([^\]|]+)(?:\|\s*([^\]]+))?\]/i);
  if (fMatch) {
    fundId = fMatch[1]?.trim();
    if (fMatch[2]) {
      fundName = fMatch[2]?.trim();
    }
  }

  const cleanDesc = desc
    .replace(/\[FUND:[^\]]+\]\s*/gi, "")
    .replace(/\[VOUCHER:[^\]]+\]\s*/gi, "")
    .trim();

  return { cleanDesc, fundId, fundName, voucherNo };
}

// Canonical normalize fund names/codes/types into matching active fund names
export function normalizeFundName(input?: string | null, customFunds?: FundItem[]): string {
  return exactFundLabel(customFunds || DEFAULT_FUNDS,input)?.name || REVIEW_FUND.name;
}

// Exact IDs are the posting identity. Labels below are ONLY for reading old rows and
// picking a unique catalog entry in name-based legacy forms; never guess from free text.
const nfcKey = (value?: string | null) =>
  String(value ?? "").normalize("NFC").trim().toLowerCase();

const GENERIC_DONATION_TYPES = new Set(["অনুদান", "donation"]);

const legacyLabels: Record<string, string[]> = {
  "fund-general": [
    "General",
    "General Fund",
    "সাধারণ",
    "সাধারণ ফান্ড",
    "সাধারণ তহবিল",
    "সাধারণ ফান্ড (General Fund)",
  ],
  "fund-zakat": [
    "Zakat",
    "Zakat Fund",
    "যাকাত",
    "যাকাত ফান্ড",
    "জাকাত ফান্ড",
    "যাকাত ফান্ড (Zakat Fund)",
  ],
  "fund-lillah": [
    "Lillah",
    "Lillah Fund",
    "লিল্লাহ",
    "লিল্লাহ ফান্ড",
    "লিল্লাহ বোর্ডিং ফান্ড",
    "লিল্লাহ বোর্ডিং ফান্ড (Lillah Fund)",
    "লিল্লাহ বোর্ডিং ফান্ড (Lillah Boarding Fund)",
  ],
  "fund-dev": [
    "Development",
    "Development Fund",
    "fund-building",
    "উন্নয়ন ফান্ড",
    "মসজিদ ও নির্মাণ ফান্ড",
    "উন্নয়ন ও মেরামত ফান্ড",
    "মসজিদ ও উন্নয়ন ফান্ড",
    "মসজিদ ও উন্নয়ন ফান্ড (Development Fund)",
  ],
  "fund-fitra": [
    "Fitra",
    "Fitra Fund",
    "ফিতরা",
    "ফিতরা ও সদকা ফান্ড",
    "ফিতরা ও সদকা ফান্ড (Fitra & Sadaqah)",
  ],
  "fund-orphan": [
    "Orphan",
    "Orphan Fund",
    "Orphan Welfare Fund",
    "এতিম কল্যাণ ফান্ড",
    "এতিম কল্যাণ ফান্ড (Orphan Welfare Fund)",
  ],
};
export function exactFundLabel(funds: FundItem[], label?: string | null) {
  const key = nfcKey(label);
  if (!key) return undefined;
  const matches = funds.filter((f) =>
    [f.name, f.code, f.id, ...(legacyLabels[f.id] || [])].some(
      (s) => s && nfcKey(s) === key,
    ),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
export type RestrictedFundCandidate = Partial<
  Pick<FundItem, "id" | "category" | "name" | "code">
> & {
  type?: string | null;
  is_restricted?: boolean | null;
};

export function isRestrictedFund(f?: RestrictedFundCandidate | null) {
  if (!f) return false;
  if (f.is_restricted === true) return true;
  return /\bzkt\b|\blil\b|\bftr\b|zakat|zakah|fitra|fitrah|lillah|kaffara|sadqah_wajib|g[hou]+r[ao]ba|যাকাত|জাকাত|যাকাহ|ফিতরা|ফিত্রা|ফেতরা|লিল্লাহ|কাফফারা|গোরাবা|গুরাবা|গরাবা|গোরবা|গুরবা/i.test(
    [f.id, f.name, f.code, f.category, f.type].filter(Boolean).join(" ")
  );
}

const RESTRICTED_FUND_BLOCKED_FEE_CODES = new Set([
  "HOSTEL",
  "FOOD",
  "TRANSPORT",
  "BOARDING",
  "MEAL",
  "MESS",
  "DINING",
  "BUS",
  "KHORAKI",
  "CANTEEN",
  "LODGING",
  "CONVEYANCE",
  "VAN",
  "FINE",
  "LATE_FEE",
  "PENALTY",
  "ADVANCE",
]);
const RESTRICTED_FUND_BLOCKED_FEE_NAME_RE =
  /খাবার|খোরাকি|বোর্ডিং|আবাসিক|হোস্টেল|পরিবহন|বাস|ভ্যান|যানবাহন|ক্যান্টিন|মেস|boarding|hostel|food|meal|mess|khoraki|transport|bus|van|conveyance|canteen|dining|lodging|residential/i;
const RESTRICTED_FUND_BLOCKED_FINE_ADVANCE_RE =
  /জরিমানা|বিলম্ব|অগ্রিম|\bfine\b|\bpenalty\b|late[\s_-]*fee|\badvance\b/i;

export function isRestrictedFundDisallowedForFeeType(
  feeType?: {
    category?: string | null;
    code?: string | null;
    name?: string | null;
  } | null
): boolean {
  if (!feeType) return false;
  const category = String(feeType.category || "").trim().toUpperCase();
  if (
    category === "BOARDING" ||
    category === "TRANSPORT" ||
    category === "FOOD" ||
    category === "HOSTEL" ||
    category === "FINE" ||
    category === "ADVANCE"
  ) {
    return true;
  }
  const code = String(feeType.code || "").trim().toUpperCase();
  if (
    code &&
    (RESTRICTED_FUND_BLOCKED_FEE_CODES.has(code) ||
      RESTRICTED_FUND_BLOCKED_FEE_NAME_RE.test(code) ||
      RESTRICTED_FUND_BLOCKED_FINE_ADVANCE_RE.test(code))
  ) {
    return true;
  }
  const name = String(feeType.name || "").trim();
  if (
    name &&
    (RESTRICTED_FUND_BLOCKED_FEE_NAME_RE.test(name) ||
      RESTRICTED_FUND_BLOCKED_FINE_ADVANCE_RE.test(name))
  ) {
    return true;
  }
  return false;
}

export function isFeeTypeRestrictedFundBlocked(
  existing:
    | { category?: string | null; code?: string | null; name?: string | null }
    | null
    | undefined,
  incoming:
    | { category?: string | null; code?: string | null; name?: string | null }
    | null
    | undefined,
  fund?: RestrictedFundCandidate | null
): boolean {
  if (!isRestrictedFund(fund)) return false;
  if (isRestrictedFundDisallowedForFeeType(existing)) return true;
  return isRestrictedFundDisallowedForFeeType({
    category: incoming?.category ?? existing?.category,
    code: incoming?.code ?? existing?.code,
    name: incoming?.name ?? existing?.name,
  });
}

/**
 * Blocks two-step reclassify-then-redirect bypass: an existing boarding/food/transport
 * fee type cannot be reclassified into an unrestricted generic category/name.
 */
export function isRestrictedFeeTypeReclassifyBlocked(
  existing:
    | { category?: string | null; code?: string | null; name?: string | null }
    | null
    | undefined,
  incoming:
    | { category?: string | null; code?: string | null; name?: string | null }
    | null
    | undefined
): boolean {
  if (!existing || !isRestrictedFundDisallowedForFeeType(existing)) return false;
  const merged = {
    category: incoming?.category ?? existing.category,
    code: incoming?.code ?? existing.code,
    name: incoming?.name ?? existing.name,
  };
  return !isRestrictedFundDisallowedForFeeType(merged);
}

export function isFeePaymentItemRestrictedFundBlocked(
  item: {
    fee_type_name?: string | null;
    fee_type_code?: string | null;
    category?: string | null;
    billing_period?: string | null;
    isFine?: boolean;
    isAdvance?: boolean;
  },
  fund?: RestrictedFundCandidate | null,
  catalogFeeType?: {
    category?: string | null;
    code?: string | null;
    name?: string | null;
  } | null
): boolean {
  if (!isRestrictedFund(fund)) return false;
  if (item.isFine || item.isAdvance) return true;
  if (isRestrictedFundDisallowedForFeeType(catalogFeeType)) return true;
  if (
    isRestrictedFundDisallowedForFeeType({
      category: item.category,
      code: item.fee_type_code,
      name: item.fee_type_name,
    })
  ) {
    return true;
  }
  const period = String(item.billing_period || "").trim();
  if (period && RESTRICTED_FUND_BLOCKED_FINE_ADVANCE_RE.test(period)) {
    return true;
  }
  return false;
}
export const REVIEW_FUND = {id: "__review__", name: "ফান্ড যাচাই প্রয়োজন", code: "—", category: "Other", is_active: false} satisfies FundItem;
export interface StoredFundFields {
  fund_id?: string | null; fund_name?: string | null; donation_type?: string | null;
  description?: string | null; notes?: string | null; items_details?: string | null;
}
// These are reserved voucher fields, not keywords in a donor's narrative. A
// matching first tag must not hide a later conflicting tag or a separate column.
function fundTags(row: StoredFundFields) {
  const ids: string[] = [], labels: string[] = [];
  for (const key of ['description', 'notes', 'items_details'] as const) {
    const text = row[key];
    if (!text) continue;
    // Separate key/value fields (including the old unwrapped bazar format).
    const pattern = key === 'items_details' ? /\b(FUND(?:_NAME)?):([^|\]\r\n]*)/gi : /(?:^|\[|\|)\s*(FUND(?:_NAME)?):([^|\]\r\n]*)/gi;
    for (const [, field, value] of text.matchAll(pattern))
      (field.toUpperCase() === 'FUND' ? ids : labels).push(value.trim());
    // The expense wrapper instead has an unkeyed display name: [FUND: id | name].
    for (const [, name] of text.matchAll(/\[FUND:[^|\]]*\|(?!\s*FUND_NAME:)([^\]]*)\]/gi)) labels.push(name.trim());
  }
  return { ids, labels };
}

// Validate the submitted metadata BEFORE stripping it for the canonical wrapper.
export function expenseDescriptionForFund(description: string | null, fund: FundItem) {
  const tags = fundTags({ description });
  if (tags.ids.some(id => id !== fund.id) || tags.labels.some(l => ![fund.id, fund.name, fund.code].includes(l)))
    throw new Error('ভাউচার ট্যাগ ও নির্বাচিত ফান্ড মিলছে না।');
  return parseExpenseFund(description).cleanDesc;
}

export function storedFund(funds: FundItem[], row: StoredFundFields, ...sourceLabels: (string | null | undefined)[]): FundItem | undefined {
  const tags = fundTags(row);
  const ids = new Set(tags.ids);
  if (row.fund_id) ids.add(row.fund_id);
  const explicitConfirmLabels = [
    ...tags.labels,
    ...[row.fund_name, ...sourceLabels].filter((s): s is string => !!s),
  ];
  const rawDonationType = row.donation_type?.trim() || "";
  // Ignore generic non-fund donation_type ("অনুদান" / "Donation") ONLY when explicit fund_id + fund_name/tag already confirm the fund.
  const includeDonationType =
    Boolean(rawDonationType) &&
    !(
      ids.size === 1 &&
      (explicitConfirmLabels.length > 0 || tags.ids.length > 0) &&
      GENERIC_DONATION_TYPES.has(nfcKey(rawDonationType))
    );
  const labels = [
    ...explicitConfirmLabels,
    ...(includeDonationType ? [rawDonationType] : []),
  ];
  const chosen = ids.size === 1 ? funds.find(f => ids.has(f.id)) : undefined;
  if (ids.size && !chosen) return undefined;
  const matchesChosen = (label: string) => {
    if (!chosen) return false;
    const key = nfcKey(label);
    return [chosen.name, chosen.code, chosen.id].some((s) => s && nfcKey(s) === key);
  };
  const labelled = labels.map((label) =>
    matchesChosen(label) ? chosen : exactFundLabel(funds, label),
  );
  if (chosen) {
    if (labelled.some(f => f?.id !== chosen.id)) return undefined;
    // The old SQL default alone is not evidence of a General posting.
    if (chosen.id === 'fund-general' && !labels.length && !tags.ids.length) return undefined;
    return chosen;
  }
  return labelled.length && labelled.every(f => f && f.id === labelled[0]?.id) ? labelled[0] : undefined;
}
export function isTransactionInFund(fund: FundItem, id?: string | null, name?: string | null, funds = DEFAULT_FUNDS): boolean {
  return (id ? funds.find(f => f.id === id) : exactFundLabel(funds, name))?.id === fund?.id;
}

// Fund fields in metadata-only collection streams predate relational posting.
export function collectionFund(funds: FundItem[], row: StoredFundFields & {fund_category?: string; target_fund?: string; purpose?: string}) {
  return storedFund(funds, row, row.target_fund, row.fund_category, row.purpose);
}
export type ReviewRow = { id: string; kind: "donation" | "expense" | "bazar"; voucher: string; date: string; amount: number; reason: string };
type SettlementRef = { id?: string; mahfil_id?: string; accounting_record_id?: string; accounting_voucher_no?: string;
  mahfil_txn_id?: string; fund_id?: string; fund_name?: string; amount?: number; settlement_type?: string };
type EventTxn = {id?: string; mahfil_id?: string; amount?: number; type?: string; receipt_no?: string; voucher_no?: string};
export function settlementIndex(events: {id?: string; settlements?: SettlementRef[]; settlement?: SettlementRef; transactions?: EventTxn[]}[] = [], funds?: FundItem[]) {
  const index = new Map<string, (SettlementRef & {eventMatches: boolean})[]>();
  for (const event of events) {
    // The singular field may mirror the last settlement. Two entries in the
    // settlements array, however, are two claims, even if their amounts agree.
    const entries = [...(event.settlements || [])], last = event.settlement;
    const keys = ['id','mahfil_id','accounting_record_id','accounting_voucher_no','mahfil_txn_id','amount','fund_id','fund_name','settlement_type'] as const;
    if (last && !entries.some(s => keys.every(k => s[k] === last[k]))) entries.push(last);
    const owners = new Map<string, number>(), transactions = new Map<string, EventTxn[]>();
    for (const s of entries) if (s.mahfil_txn_id) owners.set(s.mahfil_txn_id, (owners.get(s.mahfil_txn_id) || 0) + 1);
    for (const t of event.transactions || []) if (t.id) transactions.set(t.id, [...(transactions.get(t.id) || []), t]);
    for (const s of entries) {
      const id = s.mahfil_txn_id || '', txns = transactions.get(id) || [], t = txns[0];
      const eventMatches = owners.get(id) === 1 && txns.length === 1 && Number(t.amount) === Number(s.amount) &&
        t.type === (s.settlement_type === 'SURPLUS_DEPOSIT' ? 'EXPENSE' : s.settlement_type === 'DEFICIT_COVER' ? 'INCOME' : '') &&
        [s.mahfil_id, t.mahfil_id].every(parent => !parent || parent === event.id) &&
        [t.voucher_no, t.receipt_no].every(no => !no || no === s.accounting_voucher_no) &&
        (!funds || !s.fund_name || storedFund(funds, s)?.id === s.fund_id);
      const ref = {...s, eventMatches};
      for (const key of new Set([s.accounting_record_id, s.accounting_voucher_no, s.mahfil_txn_id]))
        if (key) index.set(key, [...(index.get(key) || []), ref]);
    }
  }
  return index;
}
export function unmatchedMahfil(row: {id?: string; receipt_no?: string; voucher_no?: string; notes?: string; description?: string; fund_id?: string; amount?: number}, index: ReturnType<typeof settlementIndex>) {
  const vouchers = new Set([row.receipt_no, row.voucher_no, parseExpenseFund(row.description).voucherNo].filter((v): v is string => !!v));
  const candidates = new Set([row.id || '', ...vouchers].flatMap(key => index.get(key) || []));
  if (!candidates.size) return [...vouchers].some(v => /^(MHF-|EXP-MHF)/i.test(v)) || /মাহফিল/.test(`${row.notes || ''} ${row.description || ''}`);
  // A colliding receipt number must not rescue a different ID, amount or fund.
  if (candidates.size !== 1 || vouchers.size !== 1) return true;
  const [s] = candidates;
  return !s.eventMatches || !s.accounting_record_id || s.accounting_record_id!==row.id || !vouchers.has(s.accounting_voucher_no || '') ||
    !s.fund_id || s.fund_id!==row.fund_id || Number(s.amount)!==Number(row.amount) || (row.receipt_no?'SURPLUS_DEPOSIT':'DEFICIT_COVER')!==s.settlement_type;
}
export function bazarFund(funds: FundItem[], row: StoredFundFields) {
  // Before bazar introduced fund selection its own untagged records were Lillah.
  return !row.fund_id && !row.fund_name && !/\bFUND(?:_NAME)?:/i.test(row.items_details || "")
    ? funds.find(f => f.id === "fund-lillah") : storedFund(funds, row);
}

/**
 * খরচের রেকর্ড VOID (বাতিল) কি না তা নির্ধারণ করে।
 *
 * HI-5 ফিক্সের অংশ: আগে খরচ মুছে ফেলার একমাত্র উপায় ছিল হার্ড ডিলিট (কোনো চিহ্ন ছাড়াই)।
 * এখন `deleteExpense` soft-void করে — `status = 'VOID'` এবং description-এ
 * `[VOID: কারণ | BY: ... | AT: ...]` ট্যাগ। পুরোনো স্কিমায় `status` কলাম না থাকলেও
 * ট্যাগটি কাজ করে, তাই সব রিপোর্ট দুই ক্ষেত্রেই বাতিল খরচ বাদ দিতে পারে।
 */
export function isVoidedExpense(exp: any): boolean {
  if (!exp) return false;
  if (String(exp.status || "").toUpperCase() === "VOID") return true;
  return /\[VOID:/i.test(exp.description || exp.items_details || "");
}

/** খরচের description থেকে void-এর কারণ বের করে (রিপোর্টে দেখানোর জন্য)। */
export function getExpenseVoidReason(exp: any): string {
  const desc = typeof exp?.description === "string" ? exp.description : "";
  const m = desc.match(/\[VOID:\s*([^\]|]+)/i);
  return m?.[1]?.trim() || "";
}

/**
 * অনুদান/রসিদ বাতিল (VOID) কি না।
 *
 * গুরুত্বপূর্ণ: `donations.status` কলামটি বেস স্কিমায় নেই — তাই বাতিল অবস্থা নির্ভরযোগ্যভাবে
 * `notes`-এর `[VOID: ...]` ট্যাগ দিয়েই নির্ধারণ করা হয় (status থাকলে সেটিও বিবেচনায় নেওয়া হয়)।
 * আগে শুধু `status` দেখে চেক করা হতো, যা কলাম না থাকলে কখনো সত্য হতো না — ফলে বাতিল করা
 * অনুদান আয় হিসেবে গোনা হয়ে যেত।
 */
export function isVoidDonation(donation: any): boolean {
  if (!donation) return false;
  if (String(donation.status || "").toUpperCase() === "VOID") return true;
  const notes = typeof donation.notes === "string" ? donation.notes : "";
  return notes.includes("[VOID:");
}
