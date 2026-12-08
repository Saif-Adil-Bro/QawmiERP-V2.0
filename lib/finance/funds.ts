// Server-only posting checks. Never expose service-role RPCs as caller-scoped Server Actions.
import { createAdminClient } from "@/lib/supabase/admin";
import { DEFAULT_FUNDS, type FundItem } from "@/lib/fund-utils";
import { getMadrasaMetadata } from "@/lib/sessions";

export const migrationError =
  "হিসাব সুরক্ষা মাইগ্রেশন (supabase_finance_integrity_migration.sql) প্রয়োগ করুন।";
export function postingError(error: { code?: string; message: string }) {
  return ["PGRST202", "PGRST204", "42883", "42703"].includes(error.code || "")
    ? migrationError
    : error.message;
}
export type FundUse = "deposit" | "expense" | "mahfil_deficit" | "bazar";
export async function postingFund(
  tenant: string,
  id: unknown,
  use: FundUse,
  category = "",
  beneficiary = "",
  ...labels: unknown[]
): Promise<FundItem> {
  if (!tenant || typeof id !== "string" || !id.trim())
    throw new Error("সক্রিয় ফান্ডের সঠিক আইডি আবশ্যক।");
  const db = await createAdminClient();
  const { data, error } = await db.rpc("finance_posting_fund", {
    p_tenant: tenant,
    p_id: id,
    p_use: use,
    p_category: category,
    p_beneficiary: beneficiary,
  });
  if (error || data?.id !== id)
    throw new Error(error ? postingError(error) : "ফান্ড যাচাই ব্যর্থ।");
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
  if (error) {
    if (!legacyRead || !["PGRST202", "42883"].includes(error.code))
      throw new Error(postingError(error));
    const [{ data: rows, error: readError }, meta] = await Promise.all([
      db.from("zakat_funds").select("*").eq("madrasa_id", tenant),
      getMadrasaMetadata(tenant, true),
    ]);
    if (readError && !["42P01", "PGRST205"].includes(readError.code))
      throw new Error(readError.message);
    const legacyCustom = normalizeLegacyCustomFunds(meta?.custom_funds, tenant);
    funds = [
      ...new Map<string, FundItem>(
        [...DEFAULT_FUNDS, ...legacyCustom, ...(rows || [])].map((f) => [
          f.id,
          f,
        ]),
      ).values(),
    ];
  } else {
    funds = [...(data || [])];
    // App-side hardening: rescue legacy `meta.custom_funds` entries whose
    // `madrasa_id` is `""` / whitespace (which an un-patched `finance_fund_catalog`
    // RPC drops because `coalesce('', tenant)` evaluates to `''`).
    // Physical `zakat_funds` rows (including archived ones) returned by the RPC always win.
    if (legacyRead) {
      const meta = await getMadrasaMetadata(tenant, false).catch(() => ({} as Record<string, any>));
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
  return funds
    .map((f) => ({ ...DEFAULT_FUNDS.find((d) => d.id === f.id), ...f }))
    .sort(
      (a, b) =>
        Number(b.id === "fund-general") - Number(a.id === "fund-general"),
    );
}
// PostgREST caps each response. Do not silently lose older postings or review flags.
export async function financeRows(
  db: Awaited<ReturnType<typeof createAdminClient>>,
  tenant: string,
  table: "expenses" | "donations" | "bazar_expenses" | "fees" | "donors" | "treasury_journals" | "treasury_heads" | "students",
  columns = "*",
  through?: string,
  since?: string,
) {
  const rows: any[] = [];
  let after: string | undefined;
  for (;;) {
    let query = db
      .from(table)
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
    const { postGlForDonation, postGlForExpense, reverseGlForSource } = await import(
      "./double-entry-server"
    );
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
      if (!glRes.ok) throw new Error(glRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।");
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
      if (!glRes.ok) throw new Error(glRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।");
    } else if (kind === "void_surplus" || kind === "void_deficit") {
      const glRev = await reverseGlForSource(
        {
          madrasaId: tenant,
          sourceType: kind === "void_surplus" ? "DONATION" : "EXPENSE",
          sourceId: row.id,
          reason: row.notes || "মাহফিল সমন্বয় বাতিল",
          actorId: row.tender?.operator || null,
        },
        db,
      );
      if (!glRev.ok) throw new Error(glRev.error || "জেনারেল লেজার রিভার্সাল ব্যর্থ হয়েছে।");
    }
  }
}
