// Server-only posting checks. Never expose service-role RPCs as caller-scoped Server Actions.
import { createAdminClient } from "@/lib/supabase/admin";
import {
  buildMaterializedFundPresets,
  DEFAULT_FUNDS,
  isRestrictedFund,
  PRESET_EMPTY_ERROR_BN,
  resolveTenantPresetsState,
  usesVirtualDefaults,
  type FundItem,
} from "@/lib/fund-utils";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";

const RESTRICTED_DISBURSEMENT_CATEGORY_RE =
  /(food|zakat|zakah|fitra|fitrah|lillah|kaffara|sadqah|sadaqah|g[hou]+r[ao]ba|orphan|scholarship|stipend|relief|welfare|aid|disburse|খাবার|ভোজন|যাকাত|জাকাত|যাকাহ|ফিতরা|ফিত্রা|ফেতরা|লিল্লাহ|কাফফারা|গোরাবা|গুরাবা|গরাবা|এতিম|বৃত্তি|খোরাকি|বণ্টন|ছাত্র সাহায্য|সাহায্য|সদকা|সাদকা)/i;

export const migrationError =
  "হিসাব সুরক্ষা মাইগ্রেশন (supabase_finance_integrity_migration.sql) প্রয়োগ করুন।";
export function postingError(error: { code?: string; message: string }) {
  return ["PGRST202", "PGRST204", "42883", "42703"].includes(error.code || "")
    ? migrationError
    : error.message;
}
export type FundUse = "deposit" | "expense" | "mahfil_deficit" | "bazar";

async function hasEmptyFundCatalog(tenant: string): Promise<boolean> {
  try {
    const meta = await getMadrasaMetadata(tenant, false).catch(() => ({}));
    if (resolveTenantPresetsState(meta) !== "empty") return false;
    const catalog = await fundCatalog(tenant, true).catch(() => [] as FundItem[]);
    return catalog.filter((f) => f.is_active !== false).length === 0;
  } catch {
    return false;
  }
}

export async function postingFund(
  tenant: string,
  id: unknown,
  use: FundUse,
  category = "",
  beneficiary = "",
  ...labels: unknown[]
): Promise<FundItem> {
  if (!tenant || typeof id !== "string" || !id.trim()) {
    if (tenant && (await hasEmptyFundCatalog(tenant))) {
      throw new Error(`কোনো সক্রিয় ফান্ড নেই। ${PRESET_EMPTY_ERROR_BN}।`);
    }
    throw new Error("সক্রিয় ফান্ডের সঠিক আইডি আবশ্যক।");
  }
  const db = await createAdminClient();
  const { data, error } = await db.rpc("finance_posting_fund", {
    p_tenant: tenant,
    p_id: id,
    p_use: use,
    p_category: category,
    p_beneficiary: beneficiary,
  });
  if (error || data?.id !== id) {
    if (!error || !String(error.message || "").includes(PRESET_EMPTY_ERROR_BN)) {
      if (await hasEmptyFundCatalog(tenant)) {
        throw new Error(`কোনো সক্রিয় ফান্ড নেই। ${PRESET_EMPTY_ERROR_BN}।`);
      }
    }
    throw new Error(error ? postingError(error) : "ফান্ড যাচাই ব্যর্থ।");
  }
  // Deploy-safe guard (FOLLOWUP135 B4/B7): before SQL migration is applied, an un-patched
  // finance_posting_fund RPC may still accept virtual default funds for a post-F135 tenant.
  if (data?.is_default) {
    const meta = await getMadrasaMetadata(tenant, false).catch(() => ({}));
    if (!usesVirtualDefaults(meta)) {
      if (await hasEmptyFundCatalog(tenant)) {
        throw new Error(`কোনো সক্রিয় ফান্ড নেই। ${PRESET_EMPTY_ERROR_BN}।`);
      }
      throw new Error("সক্রিয় ফান্ডের সঠিক আইডি নির্বাচন করুন।");
    }
  }
  // Deploy-safe defense-in-depth (FOLLOWUP153): mirror SQL `finance_is_restricted`
  // for fitra, lillah, kaffara, zakat & goraba even before live DB migration runs.
  if (isRestrictedFund(data)) {
    if (use === "mahfil_deficit" || use === "bazar") {
      throw new Error(
        "সংরক্ষিত ফান্ড (যাকাত/ফিতরা/লিল্লাহ/কাফফারা/গোরাবা) থেকে মাহফিল ঘাটতি বা বাজার খরচ করা যাবে না।",
      );
    }
    if (use === "expense") {
      const catText = String(category || "").trim();
      const benText = String(beneficiary || "").trim();
      if (!benText || !RESTRICTED_DISBURSEMENT_CATEGORY_RE.test(catText)) {
        throw new Error(
          "সংরক্ষিত ফান্ড (যাকাত/ফিতরা/লিল্লাহ/কাফফারা/গোরাবা) থেকে সাধারণ খরচ করা যাবে না; নির্দিষ্ট উপকারভোগী ও বৈধ বণ্টন খাত আবশ্যক।",
        );
      }
    }
  }
  if (
    labels.some(
      (l) =>
        l != null && l !== "" && ![data.name, data.id, data.code].includes(l),
    )
  )
    throw new Error("ফান্ডের নাম ও আইডি মিলছে না।");
  return data;
}
export const DUPLICATE_FUND_CODE_ERROR_BN = "এই কোডে ইতিমধ্যে একটি ফান্ড আছে";

export function isDuplicateFundCodeError(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.code === "23505") return true;
  const msg = String(error.message || "").toLowerCase();
  return msg.includes("duplicate key") || msg.includes("unique constraint");
}

/**
 * Normalizes legacy `meta.custom_funds` entries for a tenant:
 * - Missing, null, or empty/whitespace `madrasa_id` inside this tenant's own
 *   metadata is treated as belonging to `tenant`.
 * - Entries stamped with a different non-empty tenant ID are excluded.
 */
export function normalizeLegacyCustomFunds(
  customFunds: unknown,
  tenant: string,
): FundItem[] {
  if (!Array.isArray(customFunds) || !tenant) return [];
  const out: FundItem[] = [];
  for (const raw of customFunds) {
    if (!raw || typeof raw !== "object") continue;
    const f = raw as Record<string, any>;
    const id = typeof f.id === "string" ? f.id.trim() : "";
    const name = typeof f.name === "string" ? f.name.trim() : "";
    if (!id || id === "__review__" || !name) continue;
    const rawMadrasaId =
      typeof f.madrasa_id === "string" ? f.madrasa_id.trim() : "";
    if (rawMadrasaId && rawMadrasaId !== tenant) continue;
    out.push({
      ...(f as FundItem),
      id,
      name,
      madrasa_id: tenant,
    });
  }
  return out;
}

export async function fundCatalog(
  tenant: string,
  legacyRead = false,
): Promise<FundItem[]> {
  const db = await createAdminClient();
  const { data, error } = await db.rpc("finance_fund_catalog", {
    p_tenant: tenant,
  });
  let funds: FundItem[];
  let cachedMeta: Record<string, any> | null = null;
  const readMetaSafe = async () => {
    if (cachedMeta !== null) return cachedMeta;
    cachedMeta = await getMadrasaMetadata(tenant, false).catch(
      () => ({} as Record<string, any>),
    );
    return cachedMeta;
  };
  if (error) {
    if (!legacyRead || !["PGRST202", "42883"].includes(error.code))
      throw new Error(postingError(error));
    const [{ data: rows, error: readError }, meta] = await Promise.all([
      db.from("zakat_funds").select("*").eq("madrasa_id", tenant),
      getMadrasaMetadata(tenant, true),
    ]);
    cachedMeta = meta;
    if (readError && !["42P01", "PGRST205"].includes(readError.code))
      throw new Error(readError.message);
    const legacyCustom = normalizeLegacyCustomFunds(meta?.custom_funds, tenant);
    const baseDefaults = usesVirtualDefaults(meta) ? DEFAULT_FUNDS : [];
    funds = [
      ...new Map<string, FundItem>(
        [...baseDefaults, ...legacyCustom, ...(rows || [])].map((f) => [
          f.id,
          f,
        ]),
      ).values(),
    ];
  } else {
    funds = [...(data || [])];
    // Deploy-safe guard (FOLLOWUP135 B7): if an un-patched live finance_fund_catalog
    // RPC returned virtual defaults for a post-F135 tenant (`presets_state` set),
    // filter them out so new/empty tenants never see virtual default funds.
    const hasVirtualRows = funds.some((f) => f?.is_default);
    if (legacyRead || hasVirtualRows) {
      const meta = await readMetaSafe();
      if (!usesVirtualDefaults(meta)) {
        funds = funds.filter((f) => !f?.is_default);
      }
      // App-side hardening: rescue legacy `meta.custom_funds` entries whose
      // `madrasa_id` is `""` / whitespace (which an un-patched `finance_fund_catalog`
      // RPC drops because `coalesce('', tenant)` evaluates to `''`).
      // Physical `zakat_funds` rows (including archived ones) returned by the RPC always win.
      if (legacyRead) {
        const legacyCustom = normalizeLegacyCustomFunds(meta?.custom_funds, tenant);
        if (legacyCustom.length > 0) {
          const existingIds = new Set(funds.map((f) => f.id));
          for (const f of legacyCustom) {
            if (!existingIds.has(f.id)) {
              funds.push(f);
              existingIds.add(f.id);
            }
          }
        }
      }
    }
  }
  return funds
    .map((f) => {
      const merged = { ...DEFAULT_FUNDS.find((d) => d.id === f.id), ...f };
      return { ...merged, is_default: Boolean(merged.is_default) };
    })
    .sort(
      (a, b) =>
        Number(b.id === "fund-general" || b.category === "General") -
        Number(a.id === "fund-general" || a.category === "General"),
    );
}

/**
 * Shared idempotent materializer for the 6 preset funds (FOLLOWUP135 B2):
 * inserts tenant-owned UUID copies (`is_default: false`) into `public.zakat_funds`
 * for any missing preset code and always returns the tenant's own General fund copy.
 * Used by both `loadFundPresets` and `loadFeeTypePresets` (load-order safety).
 */
export async function ensureTenantFundPresets(
  tenant: string,
  dbClient?: Awaited<ReturnType<typeof createAdminClient>>,
): Promise<{
  insertedFunds: FundItem[];
  generalFund: FundItem;
  catalog: FundItem[];
}> {
  const db = dbClient || (await createAdminClient());
  const existing = await fundCatalog(tenant, true).catch(() => [] as FundItem[]);
  const { toInsert, generalFund } = buildMaterializedFundPresets(
    tenant,
    existing,
  );

  if (toInsert.length > 0) {
    const rowsToInsert = toInsert.map((f) => ({
      id: f.id,
      madrasa_id: tenant,
      name: f.name,
      code: f.code,
      category: f.category,
      description: f.description || "",
      target_amount: f.target_amount || 0,
      is_active: true,
    }));
    const { error } = await db.from("zakat_funds").insert(rowsToInsert);
    if (error) {
      throw new Error(error.message);
    }
  }

  // Flip presets_state from "empty" -> "loaded" without touching protected finance keys
  const meta = await getMadrasaMetadata(tenant, false).catch(
    () => ({} as Record<string, any>),
  );
  if (resolveTenantPresetsState(meta) === "empty") {
    await saveMadrasaMetadata(tenant, {
      ...meta,
      presets_state: "loaded",
    }).catch(() => {});
  }

  const catalog = await fundCatalog(tenant, true).catch(() => [
    ...existing.filter((f) => !f.is_default),
    ...toInsert,
  ]);
  return { insertedFunds: toInsert, generalFund, catalog };
}
// PostgREST caps each response. Do not silently lose older postings or review flags.
export async function financeRows(
  db: Awaited<ReturnType<typeof createAdminClient>>,
  tenant: string,
  table: "expenses" | "donations" | "bazar_expenses" | "fees" | "donors" | "treasury_journals" | "treasury_heads" | "students",
  columns = "*",
  through?: string,
  since?: string,
  includeDeleted = false,
) {
  const rows: any[] = [];
  let after: string | undefined;
  const { fromIncludingDeleted } = await import("@/lib/soft-delete");
  for (;;) {
    let query = (includeDeleted ? fromIncludingDeleted(db, table) : db.from(table))
      .select(columns)
      .eq("madrasa_id", tenant)
      .order("id")
      .limit(500);
    const dateColumn =
      table === "treasury_journals" ? "posting_date" : table === "fees"
        ? "payment_date"
        : table === "donations"
          ? "donation_date"
          : "expense_date";
    if (through) query = query.lte(dateColumn, through);
    if (since) query = query.gte(dateColumn, since);
    if (after) query = query.gt("id", after);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    if (!data?.length) return rows;
    const last = (data as any[]).at(-1)?.id;
    if (!last || after === last)
      throw new Error("অসম্পূর্ণ হিসাবের পৃষ্ঠা পাওয়া গেছে।");
    rows.push(...data);
    after = last;
  }
}

export function collectionSnapshot(
  meta: Record<string, any>,
  ...keys: string[]
) {
  return structuredClone(
    Object.fromEntries(keys.map((k) => [k, meta[k] ?? null])),
  );
}
export async function replaceSources(
  tenant: string,
  before: Record<string, any>,
  meta: Record<string, any>,
  operator?:string,
) {
  const db = await createAdminClient();
  const { error } = await db.rpc("finance_replace_sources", {
    ...(operator ? {p_operator:operator} : {}),p_tenant: tenant,
    p_before: before,
    p_after: Object.fromEntries(
      Object.keys(before).map((k) => [k, meta[k] ?? []]),
    ),
  });
  if (error) throw new Error(postingError(error));
  return true;
}
export async function postCollection(
  tenant: string,
  before: Record<string, any>,
  meta: Record<string, any>,
  kind: "donation" | "mahfil_deficit" | "void_surplus" | "void_deficit",
  row: {
    fund_id: string;
    fund_name: string;
    amount: number;
    date: string;
    receipt_no: string;
    notes: string;
    id?: string;
    donor_id?: string | null;
    member_id?: string;
    tender?: {operator:string|undefined;method:string|undefined};
  },
  edit = false,
) {
  const db = await createAdminClient();
  const { error } = await db.rpc("finance_post_collection", {
    p_tenant: tenant,
    p_before: before,
    p_after: Object.fromEntries(
      Object.keys(before).map((k) => [k, meta[k] ?? []]),
    ),
    ...(row.tender ? {p_operator:row.tender.operator,p_method:row.tender.method || "Unknown"} : {}),
    p_kind: kind,
    p_row: {...row,tender:undefined},
    p_edit: edit,
  });
  if (error) throw new Error(postingError(error));

  if (row.id) {
    const glMod = (await import("./double-entry-server")) as Record<string, any>;
    const postGlForDonation = glMod.postGlForDonation;
    const postGlForExpense = glMod.postGlForExpense;
    const reverseGlForSource = glMod.reverseGlForSource;
    const recordGlPendingSync =
      typeof glMod.recordGlPendingSync === "function" ? glMod.recordGlPendingSync : null;
    const clearGlPendingSync =
      typeof glMod.clearGlPendingSync === "function" ? glMod.clearGlPendingSync : null;

    if (kind === "donation") {
      const glRes = await postGlForDonation(
        {
          madrasaId: tenant,
          date: row.date,
          donationId: row.id,
          receiptNo: row.receipt_no,
          fundId: row.fund_id,
          fundName: row.fund_name,
          amount: row.amount,
          donorLabel: row.notes ? row.notes.slice(0, 120) : "অনুদান",
          actorId: row.tender?.operator || null,
        },
        db,
      );
      if (!glRes.ok) {
        if (recordGlPendingSync) {
          await recordGlPendingSync(
            {
              madrasaId: tenant,
              sourceType: "DONATION",
              sourceId: row.id,
              operation: "POST",
              error: glRes.error || "GL post failed",
              actorId: row.tender?.operator || null,
            },
            db,
          ).catch(() => {});
        }
        throw new Error(glRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।");
      }
      if (clearGlPendingSync) {
        await clearGlPendingSync({ madrasaId: tenant, sourceType: "DONATION", sourceId: row.id }, db).catch(() => {});
      }
      return {
        glWarning: glRes.skippedPreMigration ? glRes.warning || "জেনারেল লেজার মাইগ্রেশন প্রয়োগ করা হয়নি।" : undefined,
      };
    } else if (kind === "mahfil_deficit") {
      const glRes = await postGlForExpense(
        {
          madrasaId: tenant,
          date: row.date,
          expenseId: row.id,
          voucherNo: row.receipt_no,
          category: "মাহফিল ঘাটতি সমন্বয়",
          fundId: row.fund_id,
          fundName: row.fund_name,
          amount: row.amount,
          actorId: row.tender?.operator || null,
        },
        db,
      );
      if (!glRes.ok) {
        if (recordGlPendingSync) {
          await recordGlPendingSync(
            {
              madrasaId: tenant,
              sourceType: "EXPENSE",
              sourceId: row.id,
              operation: "POST",
              error: glRes.error || "GL post failed",
              actorId: row.tender?.operator || null,
            },
            db,
          ).catch(() => {});
        }
        throw new Error(glRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।");
      }
      if (clearGlPendingSync) {
        await clearGlPendingSync({ madrasaId: tenant, sourceType: "EXPENSE", sourceId: row.id }, db).catch(() => {});
      }
      return {
        glWarning: glRes.skippedPreMigration ? glRes.warning || "জেনারেল লেজার মাইগ্রেশন প্রয়োগ করা হয়নি।" : undefined,
      };
    } else if (kind === "void_surplus" || kind === "void_deficit") {
      const srcType = kind === "void_surplus" ? "DONATION" : "EXPENSE";
      const glRev = await reverseGlForSource(
        {
          madrasaId: tenant,
          sourceType: srcType,
          sourceId: row.id,
          reason: row.notes || "মাহফিল সমন্বয় বাতিল",
          actorId: row.tender?.operator || null,
        },
        db,
      );
      if (!glRev.ok) {
        if (recordGlPendingSync) {
          await recordGlPendingSync(
            {
              madrasaId: tenant,
              sourceType: srcType,
              sourceId: row.id,
              operation: "REVERSE",
              error: glRev.error || "GL reversal failed",
              actorId: row.tender?.operator || null,
            },
            db,
          ).catch(() => {});
        }
        throw new Error(glRev.error || "জেনারেল লেজার রিভার্সাল ব্যর্থ হয়েছে।");
      }
      if (clearGlPendingSync) {
        await clearGlPendingSync({ madrasaId: tenant, sourceType: srcType, sourceId: row.id }, db).catch(() => {});
      }
    }
  }
  return {};
}
