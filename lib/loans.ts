/**
 * Pure domain logic for Loan Management (ঋণ ব্যবস্থাপনা / কর্জে হাসানা) inside the accounting area.
 * Principal-only (strictly zero interest fields, rates, or calculations).
 * Zero DB / Next.js side effects — safe to import anywhere and unit-test directly.
 */

import { computeNextSerial, formatSequentialNo } from "./document-serials";

export type LoanDirection = "given" | "taken";
export type LoanPartyType = "staff" | "other";
export type LoanStatus = "active" | "settled" | "overdue" | "voided";

export interface LoanVoidInfo {
  at: string;
  by: string;
  reason: string;
}

export interface LoanRecord {
  id: string;
  receipt_no?: string;
  direction: LoanDirection;
  party_type: LoanPartyType;
  staff_id?: string | null;
  party_name: string;
  purpose: string;
  principal: number;
  fund_id: string; // defaults to "fund-general"
  disbursed_date: string; // YYYY-MM-DD (Asia/Dhaka)
  instalment_amount?: number | null; // optional monthly instalment
  instalment_day?: number | null; // optional 1–28
  created_by: string; // user ID string
  fund_txn_ref?: string | null;
  gl_entry_id?: string | null;
  void_reversal_ref?: string | null;
  notes?: string;
  voided?: LoanVoidInfo;
  created_at?: string;
}

export interface LoanPaymentRecord {
  id: string;
  receipt_no?: string;
  loan_id: string;
  date: string; // YYYY-MM-DD (Asia/Dhaka)
  amount: number;
  fund_txn_ref?: string | null;
  gl_entry_id?: string | null;
  recorded_by: string; // user ID string
  notes?: string;
  created_at?: string;
}

export interface LoanStoreMetadata {
  loans: LoanRecord[];
  payments: LoanPaymentRecord[];
  loan_counter?: number;
  payment_counter?: number;
}

export interface LoanComputedSummary {
  paid: number;
  balance: number;
  status: LoanStatus;
  dueInstalmentsCount: number;
  expectedPaid: number;
  overdueAmount: number;
}

export function roundLoanMoney(value: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

/**
 * Formats a sequential loan or loan-payment receipt number (`LN-00001`, `LP-00001`).
 */
export function makeLoanReceiptNo(
  prefix: "LN" | "LP",
  sequence: number | string = 1,
): string {
  const num = typeof sequence === "number" ? sequence : Number.parseInt(String(sequence), 10);
  return formatSequentialNo(`${prefix}-`, Number.isFinite(num) && num >= 1 ? num : 1, 5);
}

/**
 * Resolves the display loan number (`LN-…`) for a loan card without mutating stored data:
 * - Uses persisted `receipt_no` when present (e.g. `LN-00001`).
 * - Falls back to the legacy UUID-derived `LN-<8-char>` code (e.g. `LN-0226F0D9`)
 *   used in journal memos and GL entries for loans created before sequential numbering.
 */
export function resolveLoanDisplayNo(
  loan: Pick<LoanRecord, "id" | "receipt_no"> | null | undefined,
): string {
  if (!loan) return "";
  const stored = typeof loan.receipt_no === "string" ? loan.receipt_no.trim() : "";
  if (stored) return stored;
  const clean = String(loan.id || "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 8)
    .toUpperCase();
  return clean ? `LN-${clean}` : "";
}

/**
 * Computes the next per-tenant sequential loan (`LN-00001`) or loan-payment (`LP-00001`)
 * number from the existing store and optional persisted counter, continuing seamlessly
 * from existing records without renumbering historical entries.
 */
export function nextLoanReceiptNo(
  prefix: "LN" | "LP",
  storeOrList: LoanStoreMetadata | Array<{ receipt_no?: string | null } | string>,
  externalCounter?: number | null,
): { receiptNo: string; nextCounter: number; floor: number } {
  const isLoan = prefix === "LN";
  const isArray = Array.isArray(storeOrList);
  const records = isArray
    ? storeOrList
    : isLoan
      ? storeOrList.loans
      : storeOrList.payments;
  const storedCounter = Math.max(
    isArray
      ? 0
      : Number(isLoan ? storeOrList.loan_counter ?? 0 : storeOrList.payment_counter ?? 0) || 0,
    Number(externalCounter ?? 0) || 0,
  );
  const existingNumbers = records.map((r) =>
    typeof r === "string" ? r : r?.receipt_no,
  );
  const res = computeNextSerial(`${prefix}-`, existingNumbers, {
    storedCounter,
    minExistingCount: records.length,
    minDigits: 5,
  });
  return { receiptNo: res.number, nextCounter: res.nextCounter, floor: res.floor };
}

/**
 * Counts how many monthly instalment dates (day `instalmentDay` in 1–28) fall
 * strictly AFTER `disbursedDate` and ON OR BEFORE `todayDate`.
 * Example: disbursed 2026-01-10, instalment_day = 5, today = 2026-03-06
 *   -> scheduled dates: 2026-02-05, 2026-03-05 -> count = 2.
 */
export function countDueInstalments(
  disbursedDate: string,
  instalmentDay: number,
  todayDate: string
): number {
  if (!disbursedDate || !todayDate) return 0;
  if (!Number.isInteger(instalmentDay) || instalmentDay < 1 || instalmentDay > 28) {
    return 0;
  }
  if (todayDate <= disbursedDate) return 0;

  const startParts = disbursedDate.split("-").map(Number);
  const endParts = todayDate.split("-").map(Number);
  if (startParts.length !== 3 || endParts.length !== 3) return 0;
  const [sy, sm] = startParts;
  const [ey, em] = endParts;
  if (!Number.isFinite(sy) || !Number.isFinite(sm) || !Number.isFinite(ey) || !Number.isFinite(em)) {
    return 0;
  }

  let count = 0;
  let y = sy;
  let m = sm;
  const pad2 = (n: number) => String(n).padStart(2, "0");

  // Guard max 600 months (50 years) to prevent runaway loops on malformed dates
  for (let iter = 0; iter < 600; iter++) {
    if (y > ey || (y === ey && m > em)) break;
    const dueDate = `${String(y).padStart(4, "0")}-${pad2(m)}-${pad2(instalmentDay)}`;
    if (dueDate > disbursedDate && dueDate <= todayDate) {
      count += 1;
    }
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }

  return count;
}

/**
 * Derives balance and status for a loan:
 *   - Balance = max(0, principal - Σ payments)
 *   - Status:
 *       1. "voided"  if loan.voided is set
 *       2. "settled" if balance <= 0
 *       3. "overdue" if instalment_amount > 0 && instalment_day (1–28) is set,
 *          at least 1 monthly instalment date has passed after disbursed_date on/before todayDate,
 *          and total paid < min(principal, dueInstalmentsCount * instalment_amount)
 *       4. "active"  otherwise
 */
export function computeLoanSummary(
  loan: LoanRecord,
  payments: LoanPaymentRecord[],
  todayDate: string
): LoanComputedSummary {
  const paid = roundLoanMoney(
    payments
      .filter((p) => p.loan_id === loan.id)
      .reduce((sum, p) => sum + Math.max(0, Number(p.amount || 0)), 0)
  );
  const principal = roundLoanMoney(Math.max(0, Number(loan.principal || 0)));
  const balance = roundLoanMoney(Math.max(0, principal - paid));

  if (loan.voided) {
    return {
      paid,
      balance: 0,
      status: "voided",
      dueInstalmentsCount: 0,
      expectedPaid: 0,
      overdueAmount: 0,
    };
  }

  if (balance <= 0) {
    return {
      paid,
      balance: 0,
      status: "settled",
      dueInstalmentsCount: 0,
      expectedPaid: principal,
      overdueAmount: 0,
    };
  }

  const instAmt =
    loan.instalment_amount && Number(loan.instalment_amount) > 0
      ? roundLoanMoney(Number(loan.instalment_amount))
      : 0;
  const instDay =
    loan.instalment_day && Number.isInteger(Number(loan.instalment_day))
      ? Number(loan.instalment_day)
      : 0;

  let dueInstalmentsCount = 0;
  let expectedPaid = 0;
  let overdueAmount = 0;
  let status: LoanStatus = "active";

  if (instAmt > 0 && instDay >= 1 && instDay <= 28) {
    dueInstalmentsCount = countDueInstalments(
      loan.disbursed_date,
      instDay,
      todayDate
    );
    expectedPaid = Math.min(
      principal,
      roundLoanMoney(dueInstalmentsCount * instAmt)
    );
    if (dueInstalmentsCount >= 1 && paid < expectedPaid) {
      status = "overdue";
      overdueAmount = roundLoanMoney(expectedPaid - paid);
    }
  }

  return {
    paid,
    balance,
    status,
    dueInstalmentsCount,
    expectedPaid,
    overdueAmount,
  };
}

/**
 * Safe normalizer for `meta.loans`.
 */
export function normalizeLoanStore(raw: unknown): LoanStoreMetadata {
  if (!raw || typeof raw !== "object") {
    return { loans: [], payments: [] };
  }
  const obj = raw as Record<string, unknown>;
  const rawLoans = Array.isArray(obj.loans) ? obj.loans : [];
  const rawPayments = Array.isArray(obj.payments) ? obj.payments : [];

  const loans: LoanRecord[] = [];
  for (const item of rawLoans) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = String(r.id || "").trim();
    const party_name = String(r.party_name || "").trim();
    if (!id || !party_name) continue;
    const direction: LoanDirection =
      r.direction === "taken" ? "taken" : "given";
    const party_type: LoanPartyType =
      r.party_type === "staff" ? "staff" : "other";
    const rawVoided =
      r.voided && typeof r.voided === "object"
        ? (r.voided as Record<string, unknown>)
        : null;

    loans.push({
      id,
      receipt_no:
        typeof r.receipt_no === "string" && r.receipt_no.trim()
          ? r.receipt_no.trim()
          : undefined,
      direction,
      party_type,
      staff_id: typeof r.staff_id === "string" ? r.staff_id : null,
      party_name,
      purpose: String(r.purpose || "").trim(),
      principal: roundLoanMoney(Math.max(0, Number(r.principal ?? 0))),
      fund_id: String(r.fund_id || "fund-general").trim() || "fund-general",
      disbursed_date: String(r.disbursed_date || "").trim(),
      instalment_amount:
        r.instalment_amount != null && Number(r.instalment_amount) > 0
          ? roundLoanMoney(Number(r.instalment_amount))
          : null,
      instalment_day:
        r.instalment_day != null &&
        Number.isInteger(Number(r.instalment_day)) &&
        Number(r.instalment_day) >= 1 &&
        Number(r.instalment_day) <= 28
          ? Number(r.instalment_day)
          : null,
      created_by: String(r.created_by || ""),
      fund_txn_ref:
        typeof r.fund_txn_ref === "string" ? r.fund_txn_ref : null,
      gl_entry_id: typeof r.gl_entry_id === "string" ? r.gl_entry_id : null,
      ...(typeof r.void_reversal_ref === "string" && r.void_reversal_ref.trim()
        ? { void_reversal_ref: r.void_reversal_ref.trim() }
        : {}),
      notes: typeof r.notes === "string" ? r.notes : "",
      voided:
        rawVoided && typeof rawVoided.at === "string"
          ? {
              at: rawVoided.at,
              by: String(rawVoided.by || ""),
              reason: String(rawVoided.reason || ""),
            }
          : undefined,
      created_at: typeof r.created_at === "string" ? r.created_at : undefined,
    });
  }

  const payments: LoanPaymentRecord[] = [];
  for (const item of rawPayments) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = String(r.id || "").trim();
    const loan_id = String(r.loan_id || "").trim();
    if (!id || !loan_id) continue;
    payments.push({
      id,
      receipt_no:
        typeof r.receipt_no === "string" && r.receipt_no.trim()
          ? r.receipt_no.trim()
          : undefined,
      loan_id,
      date: String(r.date || "").trim(),
      amount: roundLoanMoney(Math.max(0, Number(r.amount ?? 0))),
      fund_txn_ref:
        typeof r.fund_txn_ref === "string" ? r.fund_txn_ref : null,
      gl_entry_id: typeof r.gl_entry_id === "string" ? r.gl_entry_id : null,
      recorded_by: String(r.recorded_by || ""),
      notes: typeof r.notes === "string" ? r.notes : "",
      created_at: typeof r.created_at === "string" ? r.created_at : undefined,
    });
  }

  const loanCounter = Number(obj.loan_counter);
  const paymentCounter = Number(obj.payment_counter);
  return {
    loans,
    payments,
    ...(Number.isSafeInteger(loanCounter) && loanCounter > 0
      ? { loan_counter: loanCounter }
      : {}),
    ...(Number.isSafeInteger(paymentCounter) && paymentCounter > 0
      ? { payment_counter: paymentCounter }
      : {}),
  };
}
