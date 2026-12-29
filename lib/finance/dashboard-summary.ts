import { createAdminClient } from "@/lib/supabase/admin";
import { getMadrasaMetadata } from "@/lib/sessions";
import { reconcilePayments } from "@/lib/portal/ledger";
import {
  FEE_PAYMENT_ALLOCATION_COLUMNS,
  FEE_PAYMENT_COLUMNS,
  FEE_TYPE_COLUMNS,
  LEGACY_FEE_COLUMNS,
  STUDENT_FEE_FUND_REF_COLUMNS,
  getFeeMetadata,
} from "@/lib/fee-store";
import { financeRows, fundCatalog } from "./funds";
import { readBooks } from "./read-books";
import { dashboardFinance } from "./dashboard";
import { money } from "./entries";

export type DashboardFinanceSummary = ReturnType<typeof dashboardFinance>;

const DONATION_SUMMARY_COLUMNS =
  "id,madrasa_id,donor_id,member_id,amount,donation_type,fund_id,fund_name,donation_date,receipt_no,notes,status,void_reason,payment_method,created_at";
const EXPENSE_SUMMARY_COLUMNS =
  "id,madrasa_id,category,amount,expense_date,description,fund_id,fund_name,voucher_no,status,void_reason,restricted_beneficiary,payment_method,created_at";
const BAZAR_SUMMARY_COLUMNS =
  "id,madrasa_id,amount,expense_date,items_details,voucher_no,buyer_name,payment_method,fund_id,fund_name,status,void_reason,created_at";

async function fetchByIds(
  db: any,
  table: string,
  tenant: string,
  columns: string,
  ids: string[],
): Promise<any[]> {
  if (!ids.length) return [];
  const out: any[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const { data, error } = await db
      .from(table)
      .select(columns)
      .eq("madrasa_id", tenant)
      .in("id", chunk);
    if (error) throw new Error(error.message);
    if (Array.isArray(data)) out.push(...data);
  }
  return out;
}

function addMonthlyBucket(
  target: Record<string, { income: number; expense: number }>,
  source: Record<string, unknown> | null | undefined,
  kind: "income" | "expense",
) {
  if (!source || typeof source !== "object") return;
  for (const [ym, raw] of Object.entries(source)) {
    if (!ym) continue;
    const val = Number(raw);
    if (!Number.isFinite(val) || val === 0) continue;
    target[ym] ??= { income: 0, expense: 0 };
    target[ym][kind] = money(target[ym][kind] + val);
  }
}

/**
 * Pure combiner that merges PostgreSQL-aggregated clean buckets with JS-computed
 * residual/review/legacy-metadata entries so totals always equal `dashboardFinance(fullBooks, today)`.
 */
export function mergeSqlAndResidualDashboardFinance(
  rpcPayload: {
    donations: { income: number; today: number; monthly?: Record<string, number> };
    expenses: { total: number; today: number; monthly?: Record<string, number> };
    bazar: { total: number; today: number; monthly?: Record<string, number> };
    fees: { income: number; today: number; monthly?: Record<string, number> };
    journals: { totalDelta: number; reviewDelta: number };
  },
  residual?: DashboardFinanceSummary | null,
): DashboardFinanceSummary {
  const cleanIncome = money(
    (Number(rpcPayload.donations?.income) || 0) + (Number(rpcPayload.fees?.income) || 0),
  );
  const cleanBazar = money(Number(rpcPayload.bazar?.total) || 0);
  const cleanExpense = money(
    (Number(rpcPayload.expenses?.total) || 0) + cleanBazar,
  );
  const cleanTodayIncome = money(
    (Number(rpcPayload.donations?.today) || 0) + (Number(rpcPayload.fees?.today) || 0),
  );
  const cleanTodayExpense = money(
    (Number(rpcPayload.expenses?.today) || 0) + (Number(rpcPayload.bazar?.today) || 0),
  );

  const monthlyData: Record<string, { income: number; expense: number }> = {};
  addMonthlyBucket(monthlyData, rpcPayload.donations?.monthly, "income");
  addMonthlyBucket(monthlyData, rpcPayload.fees?.monthly, "income");
  addMonthlyBucket(monthlyData, rpcPayload.expenses?.monthly, "expense");
  addMonthlyBucket(monthlyData, rpcPayload.bazar?.monthly, "expense");
  if (residual?.monthlyData) {
    for (const [ym, bucket] of Object.entries(residual.monthlyData)) {
      if (!ym) continue;
      monthlyData[ym] ??= { income: 0, expense: 0 };
      monthlyData[ym].income = money(monthlyData[ym].income + (Number(bucket?.income) || 0));
      monthlyData[ym].expense = money(monthlyData[ym].expense + (Number(bucket?.expense) || 0));
    }
  }

  const totalIncome = money(cleanIncome + (residual?.totalIncome || 0));
  const totalExpense = money(cleanExpense + (residual?.totalExpense || 0));
  const todayIncome = money(cleanTodayIncome + (residual?.todayIncome || 0));
  const todayExpense = money(cleanTodayExpense + (residual?.todayExpense || 0));
  const bazarSum = money(cleanBazar + (residual?.bazarSum || 0));
  const reviewIncome = money(residual?.reviewIncome || 0);
  const reviewExpense = money(residual?.reviewExpense || 0);
  const reviewCount = residual?.reviewCount || 0;

  const totalJournalDelta = Number(rpcPayload.journals?.totalDelta) || 0;
  const reviewJournalDelta = Number(rpcPayload.journals?.reviewDelta) || 0;
  const ledgerNetBalance = money(totalIncome - totalExpense + totalJournalDelta);
  const reviewBalance = money(reviewIncome - reviewExpense + reviewJournalDelta);
  const balance = money(ledgerNetBalance - reviewBalance);

  return {
    totalIncome,
    balance,
    ledgerNetBalance,
    reviewIncome,
    reviewExpense,
    reviewBalance,
    reviewCount,
    totalExpense,
    todayIncome,
    todayExpense,
    bazarSum,
    expensesSum: money(totalExpense - bazarSum),
    monthlyData,
  };
}

/**
 * Egress-optimized Dashboard finance summary:
 * 1. Tries additive DB RPC `finance_dashboard_summary(p_madrasa_id, p_today, p_funds)` —
 *    aggregates all clean relational rows inside Postgres (transferring ~500 bytes instead of 15 MB).
 * 2. If any tiny set of ambiguous/review rows or legacy metadata streams exist, fetches ONLY
 *    those specific residual rows and runs exact `dashboardFinance` on them before merging.
 * 3. If the RPC is not yet installed (fail-soft), falls back to date-bounded, split-slice `readBooks`.
 */
export async function getDashboardFinanceSummary(
  tenant: string,
  today: string,
  options?: {
    adminClient?: any;
    fallbackReadFees?: (
      tenant: string,
    ) => Promise<{ payments?: any[]; student_fees?: any[]; fee_types?: any[] }>;
  },
): Promise<DashboardFinanceSummary> {
  if (!tenant) throw new Error("প্রতিষ্ঠান মেলেনি।");
  const db = options?.adminClient || (await createAdminClient());

  if (typeof db?.rpc === "function") {
    try {
      const funds = await fundCatalog(tenant, true);
      const fundPayload = funds.map((f) => ({
        id: f.id,
        name: f.name,
        code: f.code || "",
      }));

      const { data: rpcData, error: rpcErr } = await db.rpc("finance_dashboard_summary", {
        p_madrasa_id: tenant,
        p_today: today,
        p_funds: fundPayload,
      });

      if (
        !rpcErr &&
        rpcData &&
        typeof rpcData === "object" &&
        rpcData.donations &&
        rpcData.expenses &&
        rpcData.bazar &&
        rpcData.fees &&
        rpcData.journals
      ) {
        const donFallback = Boolean(rpcData.donations.fallback);
        const expFallback = Boolean(rpcData.expenses.fallback);
        const bazFallback = Boolean(rpcData.bazar.fallback);
        const feeFallback = Boolean(rpcData.fees.fallback);

        const donAmbigIds: string[] = Array.isArray(rpcData.donations.ambiguousIds)
          ? rpcData.donations.ambiguousIds.map(String).filter(Boolean)
          : [];
        const expAmbigIds: string[] = Array.isArray(rpcData.expenses.ambiguousIds)
          ? rpcData.expenses.ambiguousIds.map(String).filter(Boolean)
          : [];
        const bazAmbigIds: string[] = Array.isArray(rpcData.bazar.ambiguousIds)
          ? rpcData.bazar.ambiguousIds.map(String).filter(Boolean)
          : [];
        const feeAmbigIds: string[] = Array.isArray(rpcData.fees.ambiguousIds)
          ? rpcData.fees.ambiguousIds.map(String).filter(Boolean)
          : [];

        const hasAnyResidual =
          donFallback ||
          expFallback ||
          bazFallback ||
          feeFallback ||
          donAmbigIds.length > 0 ||
          expAmbigIds.length > 0 ||
          bazAmbigIds.length > 0 ||
          feeAmbigIds.length > 0;

        if (!hasAnyResidual) {
          return mergeSqlAndResidualDashboardFinance(rpcData, null);
        }

        const needMeta = donFallback || expFallback || bazFallback || feeFallback;
        const [meta, resDonations, resExpenses, resBazar, resFeeSlice] = await Promise.all([
          needMeta ? getMadrasaMetadata(tenant, true) : Promise.resolve({} as Record<string, any>),
          donFallback
            ? financeRows(db, tenant, "donations", DONATION_SUMMARY_COLUMNS, today)
            : donAmbigIds.length > 0
              ? fetchByIds(db, "donations", tenant, DONATION_SUMMARY_COLUMNS, donAmbigIds)
              : Promise.resolve([]),
          expFallback
            ? financeRows(db, tenant, "expenses", EXPENSE_SUMMARY_COLUMNS, today)
            : expAmbigIds.length > 0
              ? fetchByIds(db, "expenses", tenant, EXPENSE_SUMMARY_COLUMNS, expAmbigIds)
              : Promise.resolve([]),
          bazFallback
            ? financeRows(db, tenant, "bazar_expenses", BAZAR_SUMMARY_COLUMNS, today)
            : bazAmbigIds.length > 0
              ? fetchByIds(db, "bazar_expenses", tenant, BAZAR_SUMMARY_COLUMNS, bazAmbigIds)
              : Promise.resolve([]),
          feeFallback
            ? Promise.all([
                getFeeMetadata(tenant, {
                  slices: ["fee_types", "payments"],
                  includeReferencedBillFunds: true,
                  through: today,
                }),
                financeRows(db, tenant, "fees", LEGACY_FEE_COLUMNS, today),
              ]).then(([feeData, legacy]) => ({
                payments: reconcilePayments(feeData.payments || [], legacy, true),
                bills: feeData.student_fees || [],
                feeTypes: feeData.fee_types || [],
              }))
            : feeAmbigIds.length > 0
              ? (async () => {
                  const [ambigPayRows, ftRows] = await Promise.all([
                    fetchByIds(
                      db,
                      "fee_payments",
                      tenant,
                      `${FEE_PAYMENT_COLUMNS}, fee_payment_allocations(${FEE_PAYMENT_ALLOCATION_COLUMNS})`,
                      feeAmbigIds,
                    ),
                    db
                      .from("fee_types")
                      .select(FEE_TYPE_COLUMNS)
                      .eq("madrasa_id", tenant)
                      .then((r: any) => r.data || []),
                  ]);
                  const normalizedPays = ambigPayRows.map((p: any) => ({
                    ...p,
                    total_amount_received: Number(p?.total_amount_received) || 0,
                    allocations: Array.isArray(p?.fee_payment_allocations)
                      ? p.fee_payment_allocations
                      : Array.isArray(p?.allocations)
                        ? p.allocations
                        : [],
                  }));
                  const neededBillIds = Array.from(
                    new Set(
                      normalizedPays
                        .flatMap((p: any) => p.allocations || [])
                        .map((a: any) => a?.student_fee_id)
                        .filter(Boolean)
                        .map(String),
                    ),
                  );
                  const refBills =
                    neededBillIds.length > 0
                      ? await fetchByIds(
                          db,
                          "student_fees",
                          tenant,
                          STUDENT_FEE_FUND_REF_COLUMNS,
                          neededBillIds,
                        )
                      : [];
                  return {
                    payments: normalizedPays,
                    bills: refBills,
                    feeTypes: ftRows,
                  };
                })()
              : Promise.resolve({ payments: [] as any[], bills: [] as any[], feeTypes: [] as any[] }),
        ]);

        // Restrict metadata streams ONLY to the sources that actually fell back to JS
        // so we never double-count clean SQL rows with metadata mirrors
        const scopedMeta: Record<string, any> = {};
        if (donFallback || expFallback) {
          if (Array.isArray(meta.mahfils)) scopedMeta.mahfils = meta.mahfils;
        }
        if (donFallback) {
          if (Array.isArray(meta.life_member_donors)) scopedMeta.life_member_donors = meta.life_member_donors;
          if (Array.isArray(meta.donor_subscription_payments))
            scopedMeta.donor_subscription_payments = meta.donor_subscription_payments;
          if (Array.isArray(meta.donation_box_logs)) scopedMeta.donation_box_logs = meta.donation_box_logs;
          if (Array.isArray(meta.online_donations)) scopedMeta.online_donations = meta.online_donations;
          if (Array.isArray(meta.qurbani_leather_records))
            scopedMeta.qurbani_leather_records = meta.qurbani_leather_records;
          if (Array.isArray(meta.leather_batches)) scopedMeta.leather_batches = meta.leather_batches;
        }
        if (bazFallback && Array.isArray(meta.boarding_bazar_logs)) {
          scopedMeta.boarding_bazar_logs = meta.boarding_bazar_logs;
        }

        const residual = dashboardFinance(
          {
            funds,
            journals: [], // journals already accounted for 100% accurately in SQL
            donations: resDonations,
            expenses: resExpenses,
            bazar: resBazar,
            meta: scopedMeta,
            payments: resFeeSlice.payments,
            bills: resFeeSlice.bills,
            feeTypes: resFeeSlice.feeTypes,
          },
          today,
        );

        return mergeSqlAndResidualDashboardFinance(rpcData, residual);
      }
    } catch {
      // Fail-soft fallback when SQL RPC migration hasn't been run yet
    }
  }

  // Fail-soft fallback: date-bounded, split-slice readBooks (never pulls fee_structures,
  // audit_logs, waivers, full student_fees, or future-dated rows)
  const fallbackReader =
    options?.fallbackReadFees ||
    ((t: string) =>
      getFeeMetadata(t, {
        slices: ["fee_types", "payments"],
        includeReferencedBillFunds: true,
        through: today,
      }));
  const books = await readBooks(tenant, fallbackReader, false, { through: today });
  return dashboardFinance(books, today);
}
