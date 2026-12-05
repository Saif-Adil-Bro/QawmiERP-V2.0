"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { writeGuard } from "@/lib/action-authorization";
import { toDhakaDateString } from "@/lib/date-utils";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { createAdminClient } from "@/lib/supabase/server";
import { fundCatalog, postingError, postingFund } from "@/lib/finance/funds";
import { readBooks } from "@/lib/finance/read-books";
import { spendable } from "@/lib/finance/daybook";
import { getFeeMetadata } from "@/lib/fee-store";
import { logAuditEvent } from "@/lib/audit-log";
import {
  computeLoanSummary,
  nextLoanReceiptNo,
  normalizeLoanStore,
  roundLoanMoney,
  type LoanDirection,
  type LoanPartyType,
  type LoanPaymentRecord,
  type LoanRecord,
} from "@/lib/loans";
import {
  allocateLockedTenantSerial,
  withTenantSerialLock,
} from "@/lib/document-serials";

export interface LoanStaffOption {
  id: string;
  name: string;
  designation?: string;
}

export interface LoanFundOption {
  id: string;
  name: string;
}

export interface LoansWorkspaceData {
  loans: LoanRecord[];
  payments: LoanPaymentRecord[];
  staff: LoanStaffOption[];
  funds: LoanFundOption[];
  todayDate: string;
  madrasaName: string;
}

const LOAN_REVALIDATE_PATHS = [
  "/dashboard/accounting/loans",
  "/dashboard/accounting",
  "/dashboard/accounting/reports",
  "/dashboard/accounting/ledger",
  "/dashboard/accounting/journals",
  "/dashboard/zakat/funds",
];

function revalidateLoanPaths() {
  for (const path of LOAN_REVALIDATE_PATHS) {
    revalidatePath(path);
  }
}

/**
 * Resolves a fund for loan movements (defaults to General fund).
 */
async function resolveLoanFund(
  madrasaId: string,
  fundIdRaw?: string | null
): Promise<{ id: string; name: string }> {
  const targetId = String(fundIdRaw || "fund-general").trim() || "fund-general";
  let fund = {
    id: targetId,
    name: targetId === "fund-general" ? "সাধারণ ফান্ড" : targetId,
  };
  try {
    const resolved = await postingFund(madrasaId, targetId, "deposit");
    if (resolved?.id) fund = { id: resolved.id, name: resolved.name };
  } catch {
    // Fallback to canonical General fund id/name when legacy RPC is absent in unit tests
  }
  return fund;
}

/**
 * Money-IN seam for loans (`taken` receipt, `given` repayment received, and `given` loan void offset):
 * Uses `treasury_post_journal` with `kind_ = 'ADJUST_IN'` (from_fund = null, to_fund = fundId).
 *
 * WHY this seam (FOLLOWUP47B):
 *   - Increases the fund's cash balance in `dashboardFinance.balance`, `periodLines.closingBalance`,
 *     and `spendable()` (via `journalLegs`) WITHOUT creating a donation ledger entry or inflating
 *     dashboard `totalIncome` / `todayIncome` (loan principal is NOT income).
 *   - Paired with `postGlForLoanMovement` (Dr Cash—<fund> / Cr 2210 or Cr 1210), keeping the
 *     double-entry GL strictly balance-sheet accurate.
 */
async function postLoanMoneyIn(params: {
  adminClient: any;
  madrasaId: string;
  actorId: string;
  journalId: string;
  fundId: string;
  amount: number;
  date: string;
  memo: string;
}): Promise<{ ok: true; fundTxnRef: string } | { ok: false; error: string }> {
  const { data: key, error } = await params.adminClient.rpc("treasury_post_journal", {
    t: params.madrasaId,
    a: params.actorId,
    k: params.journalId,
    d: params.date,
    kind_: "ADJUST_IN",
    src: null,
    dst: params.fundId,
    n: params.amount,
    memo: params.memo.slice(0, 500),
    rev: null,
    available: null,
  });

  if (error) {
    return {
      ok: false,
      error: `ফান্ড জার্নাল (টাকা গ্রহণ) পোস্টিং ব্যর্থ: ${postingError(error)}`,
    };
  }

  return { ok: true, fundTxnRef: String(key || params.journalId) };
}

/**
 * Money-OUT seam for loans (`given` disbursement, `taken` repayment paid, and `taken` loan void offset):
 * Uses `treasury_post_journal` with `kind_ = 'ADJUST_OUT'` (from_fund = fundId, to_fund = null).
 *
 * WHY this seam:
 *   - Reduces the fund's cash balance in `dashboardFinance.balance`, `periodLines.closingBalance`,
 *     and `spendable()` (via `journalLegs`) WITH concurrency lock (`treasury_epochs`) and
 *     sufficient-balance check (`available >= n`) + restricted-fund protection.
 *   - Does NOT write to `expenses` and does NOT inflate dashboard `totalExpense` / `todayExpense`.
 *   - Paired with `postGlForLoanMovement` (Dr 1210 or Dr 2210 / Cr Cash—<fund>) instead of
 *     `postGlForJournalAdjustment`, keeping the double-entry GL strictly balance-sheet accurate.
 */
async function postLoanMoneyOut(params: {
  adminClient: any;
  madrasaId: string;
  actorId: string;
  journalId: string;
  fundId: string;
  amount: number;
  date: string;
  memo: string;
}): Promise<{ ok: true; fundTxnRef: string } | { ok: false; error: string }> {
  const { data: epochRow, error: epochErr } = await params.adminClient
    .from("treasury_epochs")
    .select("revision")
    .eq("madrasa_id", params.madrasaId)
    .maybeSingle();

  if (epochErr && !["PGRST116", "42P01"].includes(epochErr.code || "")) {
    return { ok: false, error: `ফান্ড রিভিশন যাচাই ব্যর্থ: ${epochErr.message}` };
  }

  const rev = Number(epochRow?.revision || 0);
  const books = await readBooks(params.madrasaId, getFeeMetadata);
  const available = spendable(books, params.fundId, params.date);

  if (available < params.amount) {
    return {
      ok: false,
      error: `ফান্ডে পর্যাপ্ত স্থিতি নেই (উপলব্ধ: ৳${available}, প্রয়োজন: ৳${params.amount})।`,
    };
  }

  const { data: key, error } = await params.adminClient.rpc("treasury_post_journal", {
    t: params.madrasaId,
    a: params.actorId,
    k: params.journalId,
    d: params.date,
    kind_: "ADJUST_OUT",
    src: params.fundId,
    dst: null,
    n: params.amount,
    memo: params.memo.slice(0, 500),
    rev,
    available,
  });

  if (error) {
    return {
      ok: false,
      error: `ফান্ড জার্নাল (টাকা প্রদান) পোস্টিং ব্যর্থ: ${postingError(error)}`,
    };
  }

  return { ok: true, fundTxnRef: String(key || params.journalId) };
}

/**
 * Fetches all loans, payments, staff options, unrestricted funds, and Dhaka today date
 * scoped strictly to the authenticated caller's madrasa metadata.
 */
export async function getLoansWorkspaceData(): Promise<LoansWorkspaceData> {
  const guard = await writeGuard("financeRead");
  const todayDate = toDhakaDateString();
  if (!guard.allowed || !guard.madrasaId) {
    return {
      loans: [],
      payments: [],
      staff: [],
      funds: [{ id: "fund-general", name: "সাধারণ ফান্ড" }],
      todayDate,
      madrasaName: "মাদ্রাসা",
    };
  }

  try {
    const [meta, rawFunds] = await Promise.all([
      getMadrasaMetadata(guard.madrasaId),
      fundCatalog(guard.madrasaId, true).catch(() => [
        { id: "fund-general", name: "সাধারণ ফান্ড" } as any,
      ]),
    ]);

    const store = normalizeLoanStore(meta.loans);
    const madrasaName =
      String(meta?.madrasa_name || meta?.name || "").trim() || "মাদ্রাসা";

    // Filter out restricted funds (Zakat/Lillah/Fitrah/Kaffara) for loan disbursement choices; always include fund-general
    const unrestrictedFunds: LoanFundOption[] = rawFunds
      .filter((f: any) => {
        if (f.id === "fund-general") return true;
        const cat = String(f.category || "").toUpperCase();
        return !["ZAKAT", "LILLAH", "FITRAH", "KAFFARA", "SADQAH_WAJIB"].includes(cat) && !f.is_restricted;
      })
      .map((f: any) => ({ id: String(f.id), name: String(f.name || f.id) }));

    if (!unrestrictedFunds.some((f) => f.id === "fund-general")) {
      unrestrictedFunds.unshift({ id: "fund-general", name: "সাধারণ ফান্ড" });
    }

    // Load staff options cleanly without touching payroll
    let staff: LoanStaffOption[] = [];
    try {
      const { getStaffRoster } = await import("@/app/actions/staff");
      const roster = await getStaffRoster();
      staff = (roster || [])
        .map((m: any) => ({
          id: String(m.id),
          name: `${m.first_name || ""} ${m.last_name || ""}`.trim() || String(m.id),
          designation: m.designation ? String(m.designation) : undefined,
        }))
        .filter((s) => s.id && s.name);
    } catch {
      staff = [];
    }

    return {
      loans: store.loans,
      payments: store.payments,
      staff,
      funds: unrestrictedFunds,
      todayDate,
      madrasaName,
    };
  } catch (error) {
    console.error("Error fetching loans workspace data:", error);
    return {
      loans: [],
      payments: [],
      staff: [],
      funds: [{ id: "fund-general", name: "সাধারণ ফান্ড" }],
      todayDate,
      madrasaName: "মাদ্রাসা",
    };
  }
}

/**
 * Creates a new principal-only loan (কর্জে হাসানা):
 *   - direction = "given":
 *       1. Fund book OUT via `treasury_post_journal` (`ADJUST_OUT`) — no expense misclassification
 *       2. GL via `postGlForLoanMovement` (`LOAN_GIVEN`: Dr 1210 ঋণ প্রাপ্য / Cr Cash—<fund>)
 *   - direction = "taken":
 *       1. Fund book IN via `treasury_post_journal` (`ADJUST_IN`, memo `"[ঋণ গ্রহণ]"`) — no income misclassification
 *       2. GL via `postGlForLoanMovement` (`LOAN_TAKEN`: Dr Cash—<fund> / Cr 2210 ঋণ দায়)
 *   3. Only after BOTH succeed: save loan into `meta.loans.loans` and log `LOAN_CREATED`.
 */
export async function createLoan(input: {
  id?: string;
  direction: LoanDirection;
  party_type: LoanPartyType;
  staff_id?: string | null;
  party_name: string;
  purpose: string;
  principal: number;
  fund_id?: string;
  disbursed_date?: string;
  instalment_amount?: number | null;
  instalment_day?: number | null;
  notes?: string;
  payment_method?: string;
}): Promise<{ success?: boolean; loan?: LoanRecord; error?: string }> {
  const guard = await writeGuard("finance");
  if (!guard.allowed) return guard.fallback as { error: string };
  if (!guard.madrasaId || !guard.userId) return { error: "অননুমোদিত অ্যাক্সেস।" };

  const direction: LoanDirection =
    input?.direction === "taken" ? "taken" : "given";
  const partyType: LoanPartyType =
    input?.party_type === "staff" ? "staff" : "other";
  const partyName = String(input?.party_name || "").trim();
  const purpose = String(input?.purpose || "").trim();
  const principal = roundLoanMoney(Number(input?.principal));
  const today = toDhakaDateString();
  const disbursedDate = String(input?.disbursed_date || today).trim() || today;
  const notes = String(input?.notes || "").trim();

  if (!partyName) return { error: "পক্ষের নাম (স্টাফ বা ব্যক্তি/প্রতিষ্ঠান) আবশ্যক।" };
  if (!purpose) return { error: "ঋণের উদ্দেশ্য উল্লেখ করুন।" };
  if (!Number.isFinite(principal) || principal <= 0) {
    return { error: "মূলধনের পরিমাণ ০-এর বেশি হতে হবে।" };
  }
  if (disbursedDate > today) {
    return { error: "ভবিষ্যতের তারিখে ঋণ এন্ট্রি করা যাবে না।" };
  }

  let instalmentAmount: number | null = null;
  let instalmentDay: number | null = null;
  if (input?.instalment_amount != null && Number(input.instalment_amount) > 0) {
    instalmentAmount = roundLoanMoney(Number(input.instalment_amount));
    if (instalmentAmount > principal) {
      return { error: "মাসিক কিস্তির পরিমাণ মোট মূলধনের চেয়ে বেশি হতে পারবে না।" };
    }
    const dayNum = Number(input?.instalment_day);
    if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > 28) {
      return { error: "কিস্তির তারিখ ১ থেকে ২৮-এর মধ্যে পূর্ণ সংখ্যা হতে হবে।" };
    }
    instalmentDay = dayNum;
  }

  const madrasaId = guard.madrasaId;
  try {
    return await withTenantSerialLock(`${madrasaId}:LN`, async () => {
      const meta = await getMadrasaMetadata(madrasaId);
      const store = normalizeLoanStore(meta.loans);

      const loanId = String(input?.id || "").trim() || crypto.randomUUID();
      const existing = store.loans.find((l) => l.id === loanId);
      if (existing) {
        return { success: true, loan: existing };
      }

      const actorId = String(guard.userId);
      const fund = await resolveLoanFund(madrasaId, input?.fund_id);
      const adminClient = await createAdminClient();
      const localSerial = nextLoanReceiptNo(
        "LN",
        store,
        Number(meta.document_counters?.LN || 0),
      );
      const allocated = await allocateLockedTenantSerial({
        adminClient,
        madrasaId,
        series: "LN",
        prefix: "LN-",
        localFloor: localSerial.floor,
        minDigits: 5,
      });
      const receiptNo = allocated.number;

      // 1. Fund book movement FIRST
      let fundTxnRef: string | null = null;
      if (direction === "given") {
        const outRes = await postLoanMoneyOut({
          adminClient,
          madrasaId,
          actorId,
          journalId: loanId,
          fundId: fund.id,
          amount: principal,
          date: disbursedDate,
          memo: `[ঋণ প্রদান] ${partyName} — ${purpose} (${receiptNo})`,
        });
        if (!outRes.ok) return { error: outRes.error };
        fundTxnRef = outRes.fundTxnRef;
      } else {
        const inRes = await postLoanMoneyIn({
          adminClient,
          madrasaId,
          actorId,
          journalId: loanId,
          fundId: fund.id,
          amount: principal,
          date: disbursedDate,
          memo: `[ঋণ গ্রহণ] ${partyName} — ${purpose} (${receiptNo})${notes ? ` | ${notes}` : ""}`,
        });
        if (!inRes.ok) return { error: inRes.error };
        fundTxnRef = inRes.fundTxnRef;
      }

      // 2. Double-entry GL movement SECOND
      const { postGlForLoanMovement } = await import(
        "@/lib/finance/double-entry-server"
      );
      const glRes = await postGlForLoanMovement(
        {
          madrasaId,
          date: disbursedDate,
          movementType: direction === "given" ? "LOAN_GIVEN" : "LOAN_TAKEN",
          sourceId: loanId,
          fundId: fund.id,
          fundName: fund.name,
          amount: principal,
          partyName,
          receiptNo,
          actorId,
        },
        adminClient
      );
      if (!glRes.ok) {
        return { error: glRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।" };
      }

      // 3. Persist loan ONLY after both fund + GL succeed
      const loan: LoanRecord = {
        id: loanId,
        receipt_no: receiptNo,
        direction,
        party_type: partyType,
        staff_id: partyType === "staff" ? String(input?.staff_id || "") || null : null,
        party_name: partyName,
        purpose,
        principal,
        fund_id: fund.id,
        disbursed_date: disbursedDate,
        instalment_amount: instalmentAmount,
        instalment_day: instalmentDay,
        created_by: actorId,
        fund_txn_ref: fundTxnRef,
        gl_entry_id: glRes.entryId || null,
        notes,
        created_at: new Date().toISOString(),
      };

      meta.loans = {
        loans: [loan, ...store.loans],
        payments: store.payments,
        loan_counter: Math.max(store.loan_counter || 0, allocated.nextCounter),
        ...(store.payment_counter ? { payment_counter: store.payment_counter } : {}),
      };
      meta.document_counters = {
        ...(meta.document_counters || {}),
        LN: Math.max(Number(meta.document_counters?.LN || 0), allocated.nextCounter),
      };
      await saveMadrasaMetadata(madrasaId, meta);

      // 4. Audit log
      await logAuditEvent({
        madrasaId,
        actorId,
        actorEmail: guard.actorEmail || null,
        module: "finance",
        action: "LOAN_CREATED",
        entityType: "loan",
        entityId: loan.id,
        entityLabel: `${direction === "given" ? "প্রদত্ত ঋণ" : "গৃহীত ঋণ"} — ${partyName} (${receiptNo})`,
        summary: `${direction === "given" ? "ঋণ প্রদান" : "ঋণ গ্রহণ"}: ${partyName}, মূলধন ৳${principal} (${receiptNo})`,
        newValue: {
          id: loan.id,
          receipt_no: receiptNo,
          direction,
          party_name: partyName,
          principal,
          fund_id: fund.id,
          disbursed_date: disbursedDate,
          fund_txn_ref: fundTxnRef,
          gl_entry_id: glRes.entryId || null,
        },
      });

      revalidateLoanPaths();
      return { success: true, loan };
    });
  } catch (error: any) {
    return { error: error?.message || "ঋণ সংরক্ষণ ব্যর্থ হয়েছে।" };
  }
}

/**
 * Records a principal repayment for an active/overdue loan:
 *   - Refuses overpayment (`amount > current balance`).
 *   - For `given` loan (repayment IN):
 *       1. `treasury_post_journal` (`ADJUST_IN`, memo `"[ঋণ পরিশোধ]"`) — no income misclassification
 *       2. GL `LOAN_REPAYMENT_IN`: Dr Cash—<fund> / Cr 1210 ঋণ প্রাপ্য
 *   - For `taken` loan (repayment OUT):
 *       1. `treasury_post_journal` (`ADJUST_OUT`) — no expense misclassification
 *       2. GL `LOAN_REPAYMENT_OUT`: Dr 2210 ঋণ দায় / Cr Cash—<fund>
 *   3. Persists payment to `meta.loans.payments` and emits `LOAN_PAYMENT_RECORDED`.
 */
export async function recordLoanPayment(input: {
  id?: string;
  loan_id: string;
  amount: number;
  date?: string;
  notes?: string;
  payment_method?: string;
}): Promise<{ success?: boolean; payment?: LoanPaymentRecord; error?: string }> {
  const guard = await writeGuard("finance");
  if (!guard.allowed) return guard.fallback as { error: string };
  if (!guard.madrasaId || !guard.userId) return { error: "অননুমোদিত অ্যাক্সেস।" };

  const loanId = String(input?.loan_id || "").trim();
  const amount = roundLoanMoney(Number(input?.amount));
  const today = toDhakaDateString();
  const payDate = String(input?.date || today).trim() || today;
  const notes = String(input?.notes || "").trim();

  if (!loanId) return { error: "ঋণ আইডি আবশ্যক।" };
  if (!Number.isFinite(amount) || amount <= 0) {
    return { error: "পরিশোধের পরিমাণ ০-এর বেশি হতে হবে।" };
  }
  if (payDate > today) {
    return { error: "ভবিষ্যতের তারিখে পরিশোধ এন্ট্রি করা যাবে না।" };
  }

  const madrasaId = guard.madrasaId;
  try {
    return await withTenantSerialLock(`${madrasaId}:LP`, async () => {
      const meta = await getMadrasaMetadata(madrasaId);
      const store = normalizeLoanStore(meta.loans);
      const loan = store.loans.find((l) => l.id === loanId);
      if (!loan) return { error: "ঋণ রেকর্ড খুঁজে পাওয়া যায়নি।" };
      if (loan.voided) return { error: "বাতিলকৃত ঋণে পরিশোধ যোগ করা যাবে না।" };

      const paymentId = String(input?.id || "").trim() || crypto.randomUUID();
      const existingPay = store.payments.find((p) => p.id === paymentId);
      if (existingPay) {
        return { success: true, payment: existingPay };
      }

      const summary = computeLoanSummary(loan, store.payments, today);
      if (summary.balance <= 0) {
        return { error: "এই ঋণটি ইতিমধ্যেই সম্পূর্ণ পরিশোধিত হয়েছে।" };
      }
      if (amount > summary.balance) {
        return {
          error: `পরিশোধের পরিমাণ (৳${amount}) বকেয়া স্থিতির (৳${summary.balance}) চেয়ে বেশি হতে পারবে না।`,
        };
      }

      const actorId = String(guard.userId);
      const fund = await resolveLoanFund(madrasaId, loan.fund_id);
      const adminClient = await createAdminClient();
      const localSerial = nextLoanReceiptNo(
        "LP",
        store,
        Number(meta.document_counters?.LP || 0),
      );
      const allocated = await allocateLockedTenantSerial({
        adminClient,
        madrasaId,
        series: "LP",
        prefix: "LP-",
        localFloor: localSerial.floor,
        minDigits: 5,
      });
      const receiptNo = allocated.number;

      // 1. Fund book movement FIRST
      let fundTxnRef: string | null = null;
      if (loan.direction === "given") {
        // Repayment received (money IN via treasury_post_journal ADJUST_IN)
        const inRes = await postLoanMoneyIn({
          adminClient,
          madrasaId,
          actorId,
          journalId: paymentId,
          fundId: fund.id,
          amount,
          date: payDate,
          memo: `[ঋণ পরিশোধ] ${loan.party_name} — ${loan.purpose} (${receiptNo})${notes ? ` | ${notes}` : ""}`,
        });
        if (!inRes.ok) return { error: inRes.error };
        fundTxnRef = inRes.fundTxnRef;
      } else {
        // Repayment paid (money OUT via treasury_post_journal ADJUST_OUT)
        const outRes = await postLoanMoneyOut({
          adminClient,
          madrasaId,
          actorId,
          journalId: paymentId,
          fundId: fund.id,
          amount,
          date: payDate,
          memo: `[ঋণ পরিশোধ] ${loan.party_name} — ${loan.purpose} (${receiptNo})`,
        });
        if (!outRes.ok) return { error: outRes.error };
        fundTxnRef = outRes.fundTxnRef;
      }

      // 2. Double-entry GL movement SECOND
      const { postGlForLoanMovement } = await import(
        "@/lib/finance/double-entry-server"
      );
      const glRes = await postGlForLoanMovement(
        {
          madrasaId,
          date: payDate,
          movementType:
            loan.direction === "given" ? "LOAN_REPAYMENT_IN" : "LOAN_REPAYMENT_OUT",
          sourceId: paymentId,
          fundId: fund.id,
          fundName: fund.name,
          amount,
          partyName: loan.party_name,
          receiptNo,
          actorId,
        },
        adminClient
      );
      if (!glRes.ok) {
        return { error: glRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।" };
      }

      // 3. Persist payment ONLY after both fund + GL succeed
      const payment: LoanPaymentRecord = {
        id: paymentId,
        receipt_no: receiptNo,
        loan_id: loan.id,
        date: payDate,
        amount,
        fund_txn_ref: fundTxnRef,
        gl_entry_id: glRes.entryId || null,
        recorded_by: actorId,
        notes,
        created_at: new Date().toISOString(),
      };

      meta.loans = {
        loans: store.loans,
        payments: [payment, ...store.payments],
        ...(store.loan_counter ? { loan_counter: store.loan_counter } : {}),
        payment_counter: Math.max(
          store.payment_counter || 0,
          allocated.nextCounter,
        ),
      };
      meta.document_counters = {
        ...(meta.document_counters || {}),
        LP: Math.max(Number(meta.document_counters?.LP || 0), allocated.nextCounter),
      };
      await saveMadrasaMetadata(madrasaId, meta);

      // 4. Audit log
      await logAuditEvent({
        madrasaId,
        actorId,
        actorEmail: guard.actorEmail || null,
        module: "finance",
        action: "LOAN_PAYMENT_RECORDED",
        entityType: "loan_payment",
        entityId: payment.id,
        entityLabel: `${loan.party_name} (${receiptNo})`,
        summary: `${loan.direction === "given" ? "প্রদত্ত ঋণ আদায়" : "গৃহীত ঋণ পরিশোধ"}: ${loan.party_name}, ৳${amount} (${receiptNo})`,
        newValue: {
          loan_id: loan.id,
          payment_id: payment.id,
          receipt_no: receiptNo,
          amount,
          date: payDate,
          remaining_balance: roundLoanMoney(summary.balance - amount),
          fund_txn_ref: fundTxnRef,
          gl_entry_id: glRes.entryId || null,
        },
      });

      revalidateLoanPaths();
      return { success: true, payment };
    });
  } catch (error: any) {
    return { error: error?.message || "পরিশোধ সংরক্ষণ ব্যর্থ হয়েছে।" };
  }
}

/**
 * Voids a loan ONLY when it has ZERO payments.
 *   - Refuses if any payment exists against the loan.
 *   - Reverses BOTH the fund-book leg (offsetting `ADJUST_OUT` guarded by spendable balance for taken,
 *     offsetting `ADJUST_IN` for given) AND the GL entry (`reverseGlForSource`).
 *   - Marks the loan voided in `meta.loans` and logs `LOAN_VOIDED`.
 */
export async function voidLoan(
  loanId: string,
  reason: string
): Promise<{ success?: boolean; loan?: LoanRecord; error?: string }> {
  const guard = await writeGuard("finance");
  if (!guard.allowed) return guard.fallback as { error: string };
  if (!guard.madrasaId || !guard.userId) return { error: "অননুমোদিত অ্যাক্সেস।" };

  const id = String(loanId || "").trim();
  const cleanReason = String(reason || "").trim();
  if (!id) return { error: "ঋণ আইডি আবশ্যক।" };
  if (!cleanReason) return { error: "বাতিলের কারণ উল্লেখ করুন।" };

  try {
    const meta = await getMadrasaMetadata(guard.madrasaId);
    const store = normalizeLoanStore(meta.loans);
    const idx = store.loans.findIndex((l) => l.id === id);
    if (idx === -1) return { error: "ঋণ রেকর্ড খুঁজে পাওয়া যায়নি।" };

    const loan = store.loans[idx];
    if (loan.voided) return { error: "এই ঋণটি ইতিমধ্যেই বাতিল করা হয়েছে।" };

    const hasPayments = store.payments.some((p) => p.loan_id === loan.id);
    if (hasPayments) {
      return {
        error:
          "এই ঋণের বিপরীতে ইতিমধ্যেই পরিশোধ রেকর্ড আছে, তাই এটি বাতিল বা মুছে ফেলা যাবে না।",
      };
    }

    if (!loan.fund_txn_ref) {
      return {
        error:
          "মূল ফান্ড লেনদেনের রেফারেন্স না থাকায় এই ঋণ স্বয়ংক্রিয়ভাবে বাতিল করা যাচ্ছে না।",
      };
    }

    const actorId = String(guard.userId);
    const adminClient = await createAdminClient();
    const today = toDhakaDateString();

    // 1. Reverse fund-book leg FIRST (symmetric treasury journal offsets)
    const reversalJournalId = crypto.randomUUID();
    if (loan.direction === "taken") {
      // Offsetting ADJUST_OUT (guarded by spendable balance — refuses if borrowed cash was already spent)
      const revRes = await postLoanMoneyOut({
        adminClient,
        madrasaId: guard.madrasaId,
        actorId,
        journalId: reversalJournalId,
        fundId: loan.fund_id,
        amount: loan.principal,
        date: today,
        memo: `[ঋণ গ্রহণ বাতিল] ${loan.party_name}: ${cleanReason}`,
      });
      if (!revRes.ok) return { error: revRes.error };
    } else {
      // Offsetting ADJUST_IN to restore fund cash balance without inflating totalIncome
      const revRes = await postLoanMoneyIn({
        adminClient,
        madrasaId: guard.madrasaId,
        actorId,
        journalId: reversalJournalId,
        fundId: loan.fund_id,
        amount: loan.principal,
        date: today,
        memo: `[ঋণ প্রদান বাতিল] ${loan.party_name}: ${cleanReason}`,
      });
      if (!revRes.ok) return { error: revRes.error };
    }

    // 2. Reverse GL entry SECOND
    const { reverseGlForSource } = await import(
      "@/lib/finance/double-entry-server"
    );
    const glRev = await reverseGlForSource(
      {
        madrasaId: guard.madrasaId,
        sourceType: loan.direction === "given" ? "LOAN_GIVEN" : "LOAN_TAKEN",
        sourceId: loan.id,
        reason: `ঋণ বাতিল (${loan.party_name}): ${cleanReason}`,
        actorId,
      },
      adminClient
    );
    if (!glRev.ok) {
      return { error: glRev.error || "জেনারেল লেজার রিভার্সাল ব্যর্থ হয়েছে।" };
    }

    // 3. Mark loan voided in metadata
    const updatedLoan: LoanRecord = {
      ...loan,
      voided: {
        at: new Date().toISOString(),
        by: actorId,
        reason: cleanReason,
      },
    };
    store.loans[idx] = updatedLoan;
    meta.loans = store;
    await saveMadrasaMetadata(guard.madrasaId, meta);

    // 4. Audit log
    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId,
      actorEmail: guard.actorEmail || null,
      module: "finance",
      action: "LOAN_VOIDED",
      entityType: "loan",
      entityId: updatedLoan.id,
      entityLabel: `${loan.direction === "given" ? "প্রদত্ত ঋণ" : "গৃহীত ঋণ"} — ${loan.party_name}`,
      summary: `ঋণ বাতিল: ${loan.party_name}, ৳${loan.principal} — কারণ: ${cleanReason}`,
      oldValue: { principal: loan.principal, voided: null },
      newValue: { voided: updatedLoan.voided },
      severity: "WARNING",
    });

    revalidateLoanPaths();
    return { success: true, loan: updatedLoan };
  } catch (error: any) {
    return { error: error?.message || "ঋণ বাতিল ব্যর্থ হয়েছে।" };
  }
}
