import { createAdminClient } from "@/lib/supabase/admin";
import { isMissingTableError, logAuditEvent } from "@/lib/audit-log";
import {
  getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting,
} from "@/lib/structured-config";
import { toDhakaDateString, toDhakaDateStringFrom } from "@/lib/date-utils";
import { classifyBoardingCategory } from "@/lib/finance/boarding-charges";
import { billPeriodKey } from "@/lib/finance/bill-period";
import {
  detectDueCalculationMismatches,
  detectDuplicateVouchers,
  detectExcessiveWaivers,
  detectFeeAgreementMismatches,
  detectMovingAverageZScoreAnomalies,
  detectNegativeFundBalances,
  detectPaymentVoidSpikes,
  detectUnbilledActiveStudents,
  detectUnverifiedFundRecords,
  isStudentExemptFromMonthlyInvoice,
  resolveLatestEligibleBillingPeriod,
  type AnomalySeverity,
  type AnomalyStatus,
  type DetectedAnomaly,
  type TimeSeriesPoint,
  type WaiverRecord,
} from "@/lib/anomaly-detection";
import { getFeeMetadata } from "@/lib/fee-store";
import { readBooks } from "@/lib/finance/read-books";
import { ledgerEntries, money } from "@/lib/finance/entries";
import { journalLegs } from "@/lib/finance/journal";
import { isVoidedExpense } from "@/lib/fund-utils";

const FALLBACK_NAMESPACE = "anomaly";
const FALLBACK_KEY = "financial_anomalies";

export interface FinancialAnomalyRecord {
  id: string;
  madrasa_id: string;
  anomaly_type: string;
  severity: AnomalySeverity;
  status: AnomalyStatus;
  dedup_key?: string | null;
  title: string;
  description?: string | null;
  entity_type?: string | null;
  entity_id?: string | null;
  metric_value?: number | null;
  baseline_value?: number | null;
  z_score?: number | null;
  detected_date?: string | null;
  metadata?: Record<string, unknown>;
  detected_at: string;
  resolved_by?: string | null;
  resolved_by_name?: string | null;
  resolved_at?: string | null;
  resolution_notes?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface AnomalyCheckSummary {
  key: string;
  label: string;
  scannedCount: number;
  detectedCount: number;
  scope: string;
  status?: "ok" | "skipped" | "error";
  error?: string;
  note?: string;
}

export interface AnomalyScanResult {
  ok: boolean;
  scannedAt: string;
  lookbackDays?: number;
  detectedCount: number;
  newlyCreatedCount: number;
  deduplicatedCount: number;
  anomalies: FinancialAnomalyRecord[];
  checkSummaries?: AnomalyCheckSummary[];
  checkErrors?: Array<{ checkKey: string; label: string; error: string }>;
}

function formatQueryError(err: unknown): string {
  if (!err) return "";
  if (typeof err === "string") return err;
  if (typeof err === "object" && "message" in err && (err as any).message) {
    return String((err as any).message);
  }
  return "ডাটাবেস যাচাই ব্যর্থ হয়েছে";
}

async function readFallbackAnomalies(
  madrasaId: string
): Promise<FinancialAnomalyRecord[]> {
  const res = await getStructuredMadrasaSetting<FinancialAnomalyRecord[]>(
    madrasaId,
    FALLBACK_NAMESPACE,
    FALLBACK_KEY
  );
  return Array.isArray(res.value) ? res.value : [];
}

async function writeFallbackAnomalies(
  madrasaId: string,
  records: FinancialAnomalyRecord[]
): Promise<void> {
  await saveStructuredMadrasaSetting(
    madrasaId,
    FALLBACK_NAMESPACE,
    FALLBACK_KEY,
    records
  );
}

function buildDailySeries(
  rows: Array<{ dateRaw?: string | null; amount?: number | null; label?: string }>,
  category: string
): TimeSeriesPoint[] {
  const byDate = new Map<string, number>();
  for (const r of rows) {
    const d = toDhakaDateStringFrom(r.dateRaw);
    if (!d) continue;
    const amt = Number(r.amount || 0);
    if (!Number.isFinite(amt) || amt <= 0) continue;
    byDate.set(d, (byDate.get(d) || 0) + amt);
  }
  return Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, amount]) => ({
      date,
      value: amount,
      amount,
      entityId: date,
      category,
    }));
}

/**
 * Runs all Feature 3.2 statistical & rule-based anomaly detectors for a single madrasa,
 * deduplicates open alerts via `dedup_key`, persists to `financial_anomalies`
 * (with `isMissingTableError` fallback), and emits immutable `WARNING`/`CRITICAL`
 * `ANOMALY_DETECTED` events to `system_audit_logs`.
 */
export async function runFinancialAnomalyScan(
  madrasaId: string,
  opts?: {
    lookbackDays?: number;
    actorId?: string | null;
    actorName?: string | null;
  }
): Promise<AnomalyScanResult> {
  const nowIso = new Date().toISOString();
  if (!madrasaId) {
    return {
      ok: false,
      scannedAt: nowIso,
      detectedCount: 0,
      newlyCreatedCount: 0,
      deduplicatedCount: 0,
      anomalies: [],
      checkErrors: [],
    };
  }

  const lookbackDays = Math.max(7, Math.min(365, Number(opts?.lookbackDays ?? 60)));
  const cutoffDate = new Date(Date.now() - lookbackDays * 24 * 60 * 60 * 1000);
  const cutoffStr = toDhakaDateString(cutoffDate);

  const admin = await createAdminClient();

  const [bazarRes, expensesRes, waiversRes, approvalsRes, paymentsRes] =
    await Promise.all([
      admin
        .from("bazar_expenses")
        .select("id, amount, expense_date, items_details, created_at")
        .eq("madrasa_id", madrasaId)
        .neq("status", "VOID")
        .gte("expense_date", cutoffStr),
      admin
        .from("expenses")
        .select("id, category, amount, expense_date, description, status, created_at")
        .eq("madrasa_id", madrasaId)
        .gte("expense_date", cutoffStr),
      admin
        .from("fee_discount_waivers")
        .select("id, student_id, discount_type, value, status, approved_by, created_at")
        .eq("madrasa_id", madrasaId),
      admin
        .from("approval_requests")
        .select(
          "id, request_type, status, amount, requested_by, final_decision_by, requested_by_name, final_decision_by_name, created_at"
        )
        .eq("madrasa_id", madrasaId)
        .in("request_type", ["FEE_WAIVER", "FEE_DISCOUNT"]),
      admin
        .from("fee_payments")
        .select("id, total_amount_received, status, payment_date, created_at")
        .eq("madrasa_id", madrasaId),
    ]);

  const bazarError = bazarRes?.error ? formatQueryError(bazarRes.error) : "";
  const expensesError = expensesRes?.error ? formatQueryError(expensesRes.error) : "";
  const waiversError =
    waiversRes?.error && !isMissingTableError(waiversRes.error)
      ? formatQueryError(waiversRes.error)
      : "";
  const approvalsError =
    approvalsRes?.error && !isMissingTableError(approvalsRes.error)
      ? formatQueryError(approvalsRes.error)
      : "";
  const paymentsError =
    paymentsRes?.error && !isMissingTableError(paymentsRes.error)
      ? formatQueryError(paymentsRes.error)
      : "";

  const bazarRows = bazarError
    ? []
    : (bazarRes?.data || []).filter((b: any) => !isVoidedExpense(b));
  const expenseRows = expensesError
    ? []
    : (expensesRes?.data || []).filter((e: any) => !isVoidedExpense(e));
  const waiverRows = waiversError ? [] : waiversRes?.data || [];
  const approvalRows = approvalsError ? [] : approvalsRes?.data || [];
  const relationalPaymentRows = paymentsError ? [] : paymentsRes?.data || [];

  const detected: DetectedAnomaly[] = [];
  const checkSummaries: AnomalyCheckSummary[] = [];
  const checkErrors: Array<{ checkKey: string; label: string; error: string }> = [];
  const todayStr = toDhakaDateString();

  const recordCheckError = (checkKey: string, label: string, error: string) => {
    checkErrors.push({ checkKey, label, error });
  };

  // Load fee metadata + students upfront so payment-void check can also scan merged metadata payments
  let feeMeta: Awaited<ReturnType<typeof getFeeMetadata>> | null = null;
  let feeMetaError = "";
  let studentsRows: any[] = [];
  let studentsError = "";
  try {
    const [metaResult, studentsRes] = await Promise.all([
      getFeeMetadata(madrasaId).catch((err) => {
        feeMetaError = formatQueryError(err);
        return null;
      }),
      admin
        .from("students")
        .select("id, first_name, last_name, roll_number, class_id, class_name, classes(id, name)")
        .eq("madrasa_id", madrasaId),
    ]);
    feeMeta = metaResult;
    if (studentsRes?.error) {
      studentsError = formatQueryError(studentsRes.error);
    } else if (Array.isArray(studentsRes?.data)) {
      studentsRows = studentsRes.data;
    }
  } catch (err) {
    const msg = formatQueryError(err);
    if (!feeMetaError) feeMetaError = msg;
    if (!studentsError) studentsError = msg;
  }

  // 1. Boarding bazar spike (Moving Average + Z-Score)
  if (bazarError) {
    recordCheckError("BAZAR_SPIKE", "বোর্ডিং বাজার স্পাইক", bazarError);
    checkSummaries.push({
      key: "BAZAR_SPIKE",
      label: "বোর্ডিং বাজার স্পাইক",
      scannedCount: 0,
      detectedCount: 0,
      scope: `গত ${lookbackDays} দিন`,
      status: "error",
      error: bazarError,
    });
  } else {
    const bazarSeries = buildDailySeries(
      bazarRows.map((b: any) => ({
        dateRaw: b.expense_date || b.created_at,
        amount: b.amount,
      })),
      "Bazar"
    );
    const bazarAnoms = detectMovingAverageZScoreAnomalies(bazarSeries, {
      anomalyType: "BAZAR_SPIKE",
      entityType: "bazar_expenses",
      titlePrefix: "বোর্ডিং বাজার খরচে অস্বাভাবিক বৃদ্ধি",
    });
    detected.push(...bazarAnoms);
    checkSummaries.push({
      key: "BAZAR_SPIKE",
      label: "বোর্ডিং বাজার স্পাইক",
      scannedCount: bazarRows.length,
      detectedCount: bazarAnoms.length,
      scope: `গত ${lookbackDays} দিন`,
      status: "ok",
    });
  }

  // 2. General expense spike (Moving Average + Z-Score)
  if (expensesError) {
    recordCheckError("EXPENSE_SPIKE", "সাধারণ খরচ স্পাইক", expensesError);
    checkSummaries.push({
      key: "EXPENSE_SPIKE",
      label: "সাধারণ খরচ স্পাইক",
      scannedCount: 0,
      detectedCount: 0,
      scope: `গত ${lookbackDays} দিন`,
      status: "error",
      error: expensesError,
    });
  } else {
    const expenseSeries = buildDailySeries(
      expenseRows.map((e: any) => ({
        dateRaw: e.expense_date || e.created_at,
        amount: e.amount,
      })),
      "Expenses"
    );
    const expenseAnoms = detectMovingAverageZScoreAnomalies(expenseSeries, {
      anomalyType: "EXPENSE_SPIKE",
      entityType: "expenses",
      titlePrefix: "সাধারণ খরচে অস্বাভাবিক বৃদ্ধি",
    });
    detected.push(...expenseAnoms);
    checkSummaries.push({
      key: "EXPENSE_SPIKE",
      label: "সাধারণ খরচ স্পাইক",
      scannedCount: expenseRows.length,
      detectedCount: expenseAnoms.length,
      scope: `গত ${lookbackDays} দিন`,
      status: "ok",
    });
  }

  // 3. Same-day duplicate vouchers
  if (bazarError || expensesError) {
    const dupErr = [bazarError, expensesError].filter(Boolean).join("; ");
    recordCheckError("DUPLICATE_VOUCHER", "ডুপ্লিকেট ভাউচার", dupErr);
    checkSummaries.push({
      key: "DUPLICATE_VOUCHER",
      label: "ডুপ্লিকেট ভাউচার",
      scannedCount: 0,
      detectedCount: 0,
      scope: `গত ${lookbackDays} দিন`,
      status: "error",
      error: dupErr,
    });
  } else {
    const voucherCandidates = [
      ...expenseRows.map((e: any) => ({
        id: String(e.id),
        expense_date: e.expense_date || toDhakaDateStringFrom(e.created_at),
        category: e.category || "সাধারণ",
        amount: Number(e.amount || 0),
        description: e.description || "",
      })),
      ...bazarRows.map((b: any) => ({
        id: String(b.id),
        expense_date: b.expense_date || toDhakaDateStringFrom(b.created_at),
        category: "Bazar",
        amount: Number(b.amount || 0),
        description: b.items_details || "",
      })),
    ];
    const dupAnoms = detectDuplicateVouchers(voucherCandidates);
    detected.push(...dupAnoms);
    checkSummaries.push({
      key: "DUPLICATE_VOUCHER",
      label: "ডুপ্লিকেট ভাউচার",
      scannedCount: voucherCandidates.length,
      detectedCount: dupAnoms.length,
      scope: `গত ${lookbackDays} দিন`,
      status: "ok",
    });
  }

  // 4. Excessive fee waivers by user
  if (waiversError || approvalsError) {
    const errText = [waiversError, approvalsError].filter(Boolean).join("; ");
    recordCheckError("EXCESSIVE_WAIVER", "অতিরিক্ত ফি মওকুফ", errText);
    checkSummaries.push({
      key: "EXCESSIVE_WAIVER",
      label: "অতিরিক্ত ফি মওকুফ",
      scannedCount: 0,
      detectedCount: 0,
      scope: "মোট অনুমোদিত মওকুফ",
      status: "error",
      error: errText,
    });
  } else {
    const combinedWaivers: WaiverRecord[] = [
      ...waiverRows.map((w: any) => ({
        id: String(w.id),
        approved_by: w.approved_by,
        value: Number(w.value || 0),
        amount: Number(w.value || 0),
        status: w.status,
        created_at: w.created_at,
      })),
      ...approvalRows
        .filter((a: any) => String(a.status || "").toUpperCase() === "APPROVED")
        .map((a: any) => ({
          id: String(a.id),
          approved_by: a.final_decision_by || a.requested_by,
          actor_name: a.final_decision_by_name || a.requested_by_name || null,
          value: Number(a.amount || 0),
          amount: Number(a.amount || 0),
          status: a.status,
          created_at: a.created_at,
        })),
    ];
    const waiverAnoms = detectExcessiveWaivers(combinedWaivers);
    detected.push(...waiverAnoms);
    checkSummaries.push({
      key: "EXCESSIVE_WAIVER",
      label: "অতিরিক্ত ফি মওকুফ",
      scannedCount: combinedWaivers.length,
      detectedCount: waiverAnoms.length,
      scope: "মোট অনুমোদিত মওকুফ",
      status: "ok",
    });
  }

  // 5. Payment void/reversal spikes (uses real column `total_amount_received` + merged metadata payments)
  if (paymentsError) {
    recordCheckError("PAYMENT_VOID_SPIKE", "পেমেন্ট বাতিল স্পাইক", paymentsError);
    checkSummaries.push({
      key: "PAYMENT_VOID_SPIKE",
      label: "পেমেন্ট বাতিল স্পাইক",
      scannedCount: 0,
      detectedCount: 0,
      scope: "মোট পেমেন্ট রসিদ",
      status: "error",
      error: paymentsError,
    });
  } else {
    const mergedPaymentsById = new Map<string, any>();
    for (const p of feeMeta?.payments || []) {
      if (p?.id) mergedPaymentsById.set(String(p.id), p);
    }
    for (const p of relationalPaymentRows) {
      if (p?.id) mergedPaymentsById.set(String(p.id), p);
    }
    const mergedPaymentRows = Array.from(mergedPaymentsById.values());
    const voidAnoms = detectPaymentVoidSpikes(
      mergedPaymentRows.map((p: any) => ({
        id: String(p.id),
        status: p.status,
        amount: Number(p.total_amount_received ?? 0),
        payment_date: p.payment_date || toDhakaDateStringFrom(p.created_at),
        created_at: p.created_at,
      }))
    );
    detected.push(...voidAnoms);
    checkSummaries.push({
      key: "PAYMENT_VOID_SPIKE",
      label: "পেমেন্ট বাতিল স্পাইক",
      scannedCount: mergedPaymentRows.length,
      detectedCount: voidAnoms.length,
      scope: "মোট পেমেন্ট রসিদ",
      status: "ok",
    });
  }

  // 6 & 10. Negative Fund Balances & Unverified (Review-Bucket) Fund Records
  let scannedFunds = 0;
  let negFundAnoms: DetectedAnomaly[] = [];
  let scannedLedgerRecords = 0;
  let unverifiedFundAnoms: DetectedAnomaly[] = [];
  let booksError = "";

  if (feeMetaError || !feeMeta) {
    booksError = feeMetaError || "ফি মেটাডেটা লোড ব্যর্থ হয়েছে";
  } else {
    try {
      const books = await readBooks(madrasaId, async () => feeMeta!);
      const allEntries = ledgerEntries(books);
      scannedLedgerRecords = allEntries.length;
      const knownFundIds = new Set(books.funds.map((f) => f.id));

      const groups = new Map(
        books.funds.map((f) => [f.id, { income: 0, expense: 0 }])
      );
      for (const e of allEntries) {
        if (e.status === "VOID" || e.reason) continue;
        const g = groups.get(e.fund_id);
        if (!g) continue;
        if (e.income) g.income = money(g.income + e.amount);
        else g.expense = money(g.expense + e.amount);
      }
      const movement = new Map<string, number>();
      for (const leg of journalLegs(books.journals, books.funds)) {
        movement.set(leg.fund_id, money((movement.get(leg.fund_id) || 0) + leg.delta));
      }
      const fundSnapshots = books.funds.map((f) => {
        const g = groups.get(f.id) || { income: 0, expense: 0 };
        return {
          id: f.id,
          name: f.name,
          totalCollected: g.income,
          totalExpense: g.expense,
          currentBalance: money(g.income - g.expense + (movement.get(f.id) || 0)),
        };
      });
      scannedFunds = fundSnapshots.length;
      negFundAnoms = detectNegativeFundBalances(fundSnapshots, todayStr);
      detected.push(...negFundAnoms);

      unverifiedFundAnoms = detectUnverifiedFundRecords(
        allEntries,
        todayStr,
        knownFundIds
      );
      detected.push(...unverifiedFundAnoms);
    } catch (err) {
      booksError = formatQueryError(err);
    }
  }

  if (booksError) {
    recordCheckError("NEGATIVE_FUND_BALANCE", "ঋণাত্মক ফান্ড ব্যালেন্স", booksError);
    checkSummaries.push({
      key: "NEGATIVE_FUND_BALANCE",
      label: "ঋণাত্মক ফান্ড ব্যালেন্স",
      scannedCount: 0,
      detectedCount: 0,
      scope: "সকল সক্রিয় ফান্ড",
      status: "error",
      error: booksError,
    });
    recordCheckError("UNVERIFIED_FUND_RECORDS", "ফান্ড যাচাই বাকি রেকর্ড", booksError);
    checkSummaries.push({
      key: "UNVERIFIED_FUND_RECORDS",
      label: "ফান্ড যাচাই বাকি রেকর্ড",
      scannedCount: 0,
      detectedCount: 0,
      scope: "সকল সক্রিয় লেজার রেকর্ড",
      status: "error",
      error: booksError,
    });
  } else {
    checkSummaries.push({
      key: "NEGATIVE_FUND_BALANCE",
      label: "ঋণাত্মক ফান্ড ব্যালেন্স",
      scannedCount: scannedFunds,
      detectedCount: negFundAnoms.length,
      scope: "সকল সক্রিয় ফান্ড",
      status: "ok",
    });
    checkSummaries.push({
      key: "UNVERIFIED_FUND_RECORDS",
      label: "ফান্ড যাচাই বাকি রেকর্ড",
      scannedCount: scannedLedgerRecords,
      detectedCount: unverifiedFundAnoms.length,
      scope: "সকল সক্রিয় লেজার রেকর্ড",
      status: "ok",
    });
  }

  // 7, 8, 9. Student Fee Integrity Checks
  if (feeMetaError || !feeMeta) {
    const errMsg = feeMetaError || "ফি মেটাডেটা লোড ব্যর্থ হয়েছে";
    recordCheckError("FEE_AGREEMENT_MISMATCH", "চুক্তিবদ্ধ বনাম ধার্য ফি মিল", errMsg);
    recordCheckError("MISSING_STUDENT_INVOICE", "ইনভয়েসহীন সক্রিয় শিক্ষার্থী", errMsg);
    recordCheckError("DUE_CALCULATION_MISMATCH", "বকেয়া বনাম জেনারেট হিসাব", errMsg);
    checkSummaries.push(
      {
        key: "FEE_AGREEMENT_MISMATCH",
        label: "চুক্তিবদ্ধ বনাম ধার্য ফি মিল",
        scannedCount: 0,
        detectedCount: 0,
        scope: "মাসিক ফি চুক্তি",
        status: "error",
        error: errMsg,
      },
      {
        key: "MISSING_STUDENT_INVOICE",
        label: "ইনভয়েসহীন সক্রিয় শিক্ষার্থী",
        scannedCount: 0,
        detectedCount: 0,
        scope: "সর্বশেষ বিলিং মাস",
        status: "error",
        error: errMsg,
      },
      {
        key: "DUE_CALCULATION_MISMATCH",
        label: "বকেয়া বনাম জেনারেট হিসাব",
        scannedCount: 0,
        detectedCount: 0,
        scope: "সকল ফি ইনভয়েস",
        status: "error",
        error: errMsg,
      }
    );
  } else {
    const studentFees = feeMeta.student_fees || [];
    const scannedInvoices = studentFees.length;
    const studentProfiles = feeMeta.student_profiles || {};

    // 7. Fee Agreement vs Billed Monthly Amount
    const monthlyByStudentPeriod = new Map<
      string,
      { studentId: string; studentName: string; billingPeriod: string; total: number }
    >();
    const monthlyTypeIds = new Set(
      (feeMeta.fee_types || [])
        .filter((ft) => ft.frequency === "MONTHLY" || ft.code === "MONTHLY")
        .map((ft) => ft.id)
    );
    for (const inv of studentFees) {
      if (monthlyTypeIds.size > 0 && !monthlyTypeIds.has(inv.fee_type_id)) continue;
      const key = `${inv.student_id}::${inv.billing_period}`;
      const existing = monthlyByStudentPeriod.get(key) || {
        studentId: inv.student_id,
        studentName: inv.student_name || "শিক্ষার্থী",
        billingPeriod: inv.billing_period,
        total: 0,
      };
      existing.total += Number(inv.payable_amount || 0);
      monthlyByStudentPeriod.set(key, existing);
    }

    const agreementInputs: Array<{
      studentId: string;
      studentName: string;
      billingPeriod: string;
      agreedMonthlyTotal: number;
      billedMonthlyTotal: number;
    }> = [];
    for (const entry of monthlyByStudentPeriod.values()) {
      const prof: any = studentProfiles[entry.studentId];
      if (prof) {
        const isFree =
          prof.is_free === true ||
          prof.free_student === true ||
          prof.student_status === "SCHOLARSHIP" ||
          classifyBoardingCategory(prof.boarding_type) === "LILLAH";
        const agreedMonthlyTotal = isFree
          ? 0
          : prof.total_monthly_fee !== undefined &&
              prof.total_monthly_fee !== null &&
              prof.total_monthly_fee !== ""
            ? Number(prof.total_monthly_fee)
            : Math.max(
                0,
                Number(prof.monthly_fee || 0) +
                  Number(prof.khoraki_fee || 0) +
                  Number(prof.accommodation_fee || 0) +
                  Number(prof.transport_fee || 0) +
                  Number(prof.other_fee || 0) -
                  Number(prof.fee_discount || 0)
              );

        agreementInputs.push({
          studentId: entry.studentId,
          studentName: entry.studentName,
          billingPeriod: entry.billingPeriod,
          agreedMonthlyTotal,
          billedMonthlyTotal: entry.total,
        });
      }
    }
    const agreementAnoms = detectFeeAgreementMismatches(agreementInputs, todayStr);
    detected.push(...agreementAnoms);
    checkSummaries.push({
      key: "FEE_AGREEMENT_MISMATCH",
      label: "চুক্তিবদ্ধ বনাম ধার্য ফি মিল",
      scannedCount: agreementInputs.length,
      detectedCount: agreementAnoms.length,
      scope: "মাসিক ফি চুক্তি",
      status: "ok",
    });

    // 8. Unbilled Active Students in Latest Eligible (Current/Past) Billing Period
    if (studentsError) {
      recordCheckError(
        "MISSING_STUDENT_INVOICE",
        "ইনভয়েসহীন সক্রিয় শিক্ষার্থী",
        studentsError
      );
      checkSummaries.push({
        key: "MISSING_STUDENT_INVOICE",
        label: "ইনভয়েসহীন সক্রিয় শিক্ষার্থী",
        scannedCount: 0,
        detectedCount: 0,
        scope: "সর্বশেষ বিলিং মাস",
        status: "error",
        error: studentsError,
      });
    } else {
      const activeStudents = studentsRows.filter((s: any) => {
        const prof: any = studentProfiles[s.id];
        const stStatus = String(
          prof?.student_status || s.student_status || s.status || "ACTIVE"
        ).toUpperCase();
        return !["INACTIVE", "TC_ISSUED", "GRADUATED", "DROPPED", "ARCHIVED"].includes(
          stStatus
        );
      });
      const latestPeriod = resolveLatestEligibleBillingPeriod(
        studentFees.map((f) => f.billing_period),
        todayStr
      );
      const allDiscounts = Array.isArray(feeMeta.discounts) ? feeMeta.discounts : [];
      const billableActiveStudents = activeStudents.filter((s: any) => {
        const prof: any = studentProfiles[s.id];
        const studentDiscounts = allDiscounts.filter(
          (d: any) => String(d?.student_id || "") === String(s.id)
        );
        return !isStudentExemptFromMonthlyInvoice(s, prof, studentDiscounts);
      });

      if (!latestPeriod) {
        checkSummaries.push({
          key: "MISSING_STUDENT_INVOICE",
          label: "ইনভয়েসহীন সক্রিয় শিক্ষার্থী",
          scannedCount: 0,
          detectedCount: 0,
          scope: "কোনো বিলিং পিরিয়ড নেই",
          status: "skipped",
          note: "কোনো বিলিং পিরিয়ড নেই",
        });
      } else {
        let unbilledAnoms: DetectedAnomaly[] = [];
        if (billableActiveStudents.length > 0) {
          const billedIds = new Set(
            studentFees
              .filter((f) => billPeriodKey(f.billing_period || "") === latestPeriod)
              .map((f) => f.student_id)
          );
          unbilledAnoms = detectUnbilledActiveStudents(
            {
              latestPeriod,
              activeStudents: billableActiveStudents.map((s: any) => {
                const prof: any = studentProfiles[s.id];
                const clsObj = Array.isArray(s.classes) ? s.classes[0] : s.classes;
                return {
                  id: s.id,
                  name: `${s.first_name || ""} ${s.last_name || ""}`.trim() || "শিক্ষার্থী",
                  className: clsObj?.name || prof?.class_name || s.class_name || "",
                };
              }),
              billedStudentIds: billedIds,
            },
            todayStr
          );
          detected.push(...unbilledAnoms);
        }
        checkSummaries.push({
          key: "MISSING_STUDENT_INVOICE",
          label: "ইনভয়েসহীন সক্রিয় শিক্ষার্থী",
          scannedCount: billableActiveStudents.length,
          detectedCount: unbilledAnoms.length,
          scope: `সর্বশেষ বিলিং মাস (${latestPeriod})`,
          status: "ok",
        });
      }
    }

    // 9. Due vs Generated Formula Integrity
    const dueCalcAnoms = detectDueCalculationMismatches(
      studentFees.map((f) => ({
        id: f.id,
        studentName: f.student_name || "শিক্ষার্থী",
        billingPeriod: f.billing_period || "",
        feeTypeName: f.fee_type_name || "ফি",
        baseAmount: Number(f.base_amount || 0),
        discountAmount: Number(f.discount_amount || 0),
        fineAmount: Number(f.fine_amount || 0),
        payableAmount: Number(f.payable_amount || 0),
        paidAmount: Number(f.paid_amount || 0),
        dueAmount: Number(f.due_amount || 0),
      })),
      todayStr
    );
    detected.push(...dueCalcAnoms);
    checkSummaries.push({
      key: "DUE_CALCULATION_MISMATCH",
      label: "বকেয়া বনাম জেনারেট হিসাব",
      scannedCount: scannedInvoices,
      detectedCount: dueCalcAnoms.length,
      scope: "সকল ফি ইনভয়েস",
      status: "ok",
    });
  }

  // Deduplicate against existing OPEN/INVESTIGATING anomalies, and update existing open alerts with fresh metrics/descriptions (R3 / B27)
  let useFallback = false;
  const existingOpenByKey = new Map<string, string>();

  try {
    const { data: existingRows, error: existingErr } = await admin
      .from("financial_anomalies")
      .select("id, dedup_key, status")
      .eq("madrasa_id", madrasaId)
      .in("status", ["OPEN", "INVESTIGATING"]);

    if (existingErr) {
      if (isMissingTableError(existingErr)) {
        useFallback = true;
      }
    } else if (Array.isArray(existingRows)) {
      for (const r of existingRows) {
        if (r.dedup_key) existingOpenByKey.set(String(r.dedup_key), String(r.id));
      }
    }
  } catch {
    useFallback = true;
  }

  if (useFallback) {
    const fb = await readFallbackAnomalies(madrasaId);
    for (const r of fb) {
      if (
        (r.status === "OPEN" || r.status === "INVESTIGATING") &&
        r.dedup_key
      ) {
        existingOpenByKey.set(r.dedup_key, r.id);
      }
    }
  }

  const newDetected = detected.filter((d) => !existingOpenByKey.has(d.dedupKey));
  const existingDetected = detected.filter((d) => existingOpenByKey.has(d.dedupKey));
  const persistedNew: FinancialAnomalyRecord[] = [];

  // R3 ফিক্স: বিদ্যমান খোলা অ্যালার্টগুলোর অঙ্ক ও বিবরণ সর্বশেষ লেজার অনুযায়ী হালনাগাদ করা
  if (existingDetected.length > 0 && !useFallback) {
    try {
      await Promise.all(
        existingDetected.map((d) => {
          const existingId = existingOpenByKey.get(d.dedupKey);
          if (!existingId) return Promise.resolve();
          return admin
            .from("financial_anomalies")
            .update({
              severity: d.severity,
              title: d.title,
              description: d.description,
              metric_value: d.metricValue,
              baseline_value: d.baselineValue,
              z_score: d.zScore,
              detected_date: d.detectedDate || null,
              metadata: d.metadata,
              updated_at: nowIso,
            })
            .eq("madrasa_id", madrasaId)
            .eq("id", existingId);
        })
      );
    } catch {
      // non-fatal if update fails in mock env
    }
  }

  if (newDetected.length > 0 || (useFallback && existingDetected.length > 0)) {
    if (!useFallback && newDetected.length > 0) {
      const insertPayload = newDetected.map((d) => ({
        madrasa_id: madrasaId,
        anomaly_type: d.anomalyType,
        severity: d.severity,
        status: "OPEN" as AnomalyStatus,
        dedup_key: d.dedupKey,
        title: d.title,
        description: d.description,
        entity_type: d.entityType,
        entity_id: d.entityId,
        metric_value: d.metricValue,
        baseline_value: d.baselineValue,
        z_score: d.zScore,
        detected_date: d.detectedDate || null,
        metadata: d.metadata,
        detected_at: nowIso,
        updated_at: nowIso,
      }));

      const { data: inserted, error: insertErr } = await admin
        .from("financial_anomalies")
        .insert(insertPayload)
        .select("*");

      if (insertErr) {
        if (isMissingTableError(insertErr)) {
          useFallback = true;
        } else {
          console.error("financial_anomalies insert error:", insertErr.message);
        }
      } else if (Array.isArray(inserted)) {
        persistedNew.push(...(inserted as FinancialAnomalyRecord[]));
      }
    }

    if (useFallback) {
      const fb = await readFallbackAnomalies(madrasaId);
      const existingByDedup = new Map(existingDetected.map((d) => [d.dedupKey, d]));
      const updatedFb = fb.map((r) => {
        if (
          (r.status === "OPEN" || r.status === "INVESTIGATING") &&
          r.dedup_key &&
          existingByDedup.has(r.dedup_key)
        ) {
          const d = existingByDedup.get(r.dedup_key)!;
          return {
            ...r,
            severity: d.severity,
            title: d.title,
            description: d.description,
            metric_value: d.metricValue,
            baseline_value: d.baselineValue,
            z_score: d.zScore,
            detected_date: d.detectedDate,
            metadata: d.metadata,
            updated_at: nowIso,
          };
        }
        return r;
      });
      const fbRecords: FinancialAnomalyRecord[] = newDetected.map((d, idx) => ({
        id: `anom-fb-${Date.now()}-${idx}`,
        madrasa_id: madrasaId,
        anomaly_type: d.anomalyType,
        severity: d.severity,
        status: "OPEN",
        dedup_key: d.dedupKey,
        title: d.title,
        description: d.description,
        entity_type: d.entityType,
        entity_id: d.entityId,
        metric_value: d.metricValue,
        baseline_value: d.baselineValue,
        z_score: d.zScore,
        detected_date: d.detectedDate,
        metadata: d.metadata,
        detected_at: nowIso,
        created_at: nowIso,
        updated_at: nowIso,
      }));
      await writeFallbackAnomalies(madrasaId, [...fbRecords, ...updatedFb]);
      persistedNew.push(...fbRecords);
    }

    // Emit immutable WARNING/CRITICAL audit events for newly detected anomalies
    for (const anom of persistedNew) {
      await logAuditEvent({
        madrasaId,
        actorId: opts?.actorId ?? null,
        actorName: opts?.actorName ?? "আর্থিক অসঙ্গতি ডিটেক্টর",
        module: "anomaly",
        action: "ANOMALY_DETECTED",
        entityType: "financial_anomalies",
        entityId: anom.id,
        entityLabel: anom.title,
        summary: anom.title,
        metadata: {
          anomaly_type: anom.anomaly_type,
          dedup_key: anom.dedup_key,
          metric_value: anom.metric_value,
          baseline_value: anom.baseline_value,
          z_score: anom.z_score,
        },
        severity: anom.severity === "CRITICAL" ? "CRITICAL" : "WARNING",
      });
    }
  }

  return {
    ok: true,
    scannedAt: nowIso,
    lookbackDays,
    detectedCount: detected.length,
    newlyCreatedCount: persistedNew.length,
    deduplicatedCount: detected.length - newDetected.length,
    anomalies: persistedNew,
    checkSummaries,
    checkErrors,
  };
}

/**
 * Lists financial/boarding anomalies scoped strictly to `madrasaId`.
 */
export async function getFinancialAnomalies(
  madrasaId: string,
  filters?: { status?: string; severity?: string; limit?: number }
): Promise<FinancialAnomalyRecord[]> {
  if (!madrasaId) return [];

  try {
    const admin = await createAdminClient();
    let query = admin
      .from("financial_anomalies")
      .select("*")
      .eq("madrasa_id", madrasaId)
      .order("detected_at", { ascending: false });

    if (filters?.status && filters.status !== "ALL") {
      query = query.eq("status", filters.status.toUpperCase());
    }
    if (filters?.severity && filters.severity !== "ALL") {
      query = query.eq("severity", filters.severity.toUpperCase());
    }
    if (filters?.limit && filters.limit > 0) {
      query = query.limit(filters.limit);
    }

    const { data, error } = await query;
    if (!error && Array.isArray(data)) {
      return data as FinancialAnomalyRecord[];
    }
    if (error && !isMissingTableError(error)) {
      console.error("getFinancialAnomalies error:", error.message);
      return [];
    }
  } catch {
    // fallback below
  }

  let list = await readFallbackAnomalies(madrasaId);
  list = list.filter((r) => r.madrasa_id === madrasaId);
  if (filters?.status && filters.status !== "ALL") {
    const target = filters.status.toUpperCase();
    list = list.filter((r) => r.status === target);
  }
  if (filters?.severity && filters.severity !== "ALL") {
    const target = filters.severity.toUpperCase();
    list = list.filter((r) => r.severity === target);
  }
  list.sort((a, b) =>
    String(b.detected_at || "").localeCompare(String(a.detected_at || ""))
  );
  if (filters?.limit && filters.limit > 0) {
    list = list.slice(0, filters.limit);
  }
  return list;
}

/**
 * Updates the status (INVESTIGATING / RESOLVED / DISMISSED) of a financial anomaly
 * and records an `ANOMALY_RESOLVED` entry in `system_audit_logs`.
 */
export async function updateFinancialAnomalyStatus(params: {
  madrasaId: string;
  anomalyId: string;
  status: "INVESTIGATING" | "RESOLVED" | "DISMISSED";
  actorId: string;
  actorName?: string;
  resolutionNotes?: string;
}): Promise<{ ok: boolean; record?: FinancialAnomalyRecord; error?: string }> {
  const { madrasaId, anomalyId, status, actorId, actorName, resolutionNotes } =
    params;

  if (!madrasaId || !anomalyId) {
    return { ok: false, error: "মাদ্রাসা ও অ্যানোমালি আইডি প্রয়োজন।" };
  }

  const nowIso = new Date().toISOString();
  const admin = await createAdminClient();
  let updatedRecord: FinancialAnomalyRecord | undefined;

  try {
    const { data, error } = await admin
      .from("financial_anomalies")
      .update({
        status,
        resolved_by: actorId,
        resolved_by_name: actorName || null,
        resolved_at: nowIso,
        resolution_notes: resolutionNotes || null,
        updated_at: nowIso,
      })
      .eq("madrasa_id", madrasaId)
      .eq("id", anomalyId)
      .select("*")
      .maybeSingle();

    if (!error && data) {
      updatedRecord = data as FinancialAnomalyRecord;
    } else if (error && isMissingTableError(error)) {
      const fb = await readFallbackAnomalies(madrasaId);
      const idx = fb.findIndex(
        (r) => r.madrasa_id === madrasaId && r.id === anomalyId
      );
      if (idx >= 0) {
        fb[idx] = {
          ...fb[idx],
          status,
          resolved_by: actorId,
          resolved_by_name: actorName || null,
          resolved_at: nowIso,
          resolution_notes: resolutionNotes || null,
          updated_at: nowIso,
        };
        updatedRecord = fb[idx];
        await writeFallbackAnomalies(madrasaId, fb);
      }
    } else if (error) {
      return { ok: false, error: error.message };
    }
  } catch (err: any) {
    return { ok: false, error: err?.message || "অ্যানোমালি আপডেট ব্যর্থ হয়েছে।" };
  }

  const auditRes = await logAuditEvent({
    madrasaId,
    actorId,
    actorName: actorName || null,
    module: "anomaly",
    action: "ANOMALY_RESOLVED",
    entityType: "financial_anomalies",
    entityId: anomalyId,
    entityLabel: updatedRecord?.title || anomalyId,
    summary: `অ্যানোমালি স্ট্যাটাস আপডেট (${status}): ${
      updatedRecord?.title || anomalyId
    }`,
    metadata: {
      status,
      resolutionNotes: resolutionNotes || null,
    },
    severity: "INFO",
  });

  return {
    ok: true,
    record: updatedRecord,
    ...(auditRes && !auditRes.success
      ? { auditWarning: "অ্যানোমালি আপডেট হয়েছে, তবে অডিট লগ লেখা যায়নি।" }
      : {}),
  };
}
