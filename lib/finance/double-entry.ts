/**
 * Pure domain logic for Formal Double-Entry Accounting (Phase 1: COA + GL).
 * Zero DB / Next.js side effects — safe to import anywhere and unit-test directly.
 */

import { DEFAULT_FUNDS, type FundItem } from "@/lib/fund-utils";
import { DEFAULT_FEE_TYPES, type FeeType } from "@/lib/fee-management";

export type GlAccountType = "asset" | "liability" | "fund" | "income" | "expense";

export type GlSourceType =
  | "OPENING"
  | "FEE_CHARGE"
  | "FEE_PAYMENT"
  | "EXPENSE"
  | "DONATION"
  | "FUND_TRANSFER"
  | "BAZAR"
  | "SALARY_ACCRUAL"
  | "JOURNAL_ADJUST"
  | "LIBRARY_FINE"
  | "SHOP_SALE"
  | "LOAN_GIVEN"
  | "LOAN_TAKEN"
  | "LOAN_REPAYMENT_IN"
  | "LOAN_REPAYMENT_OUT"
  | "REVERSAL"
  | "MANUAL";

export interface GlAccount {
  id: string;
  madrasa_id: string;
  code: string;
  name_bn: string;
  name_en?: string | null;
  account_type: GlAccountType;
  fund_id?: string | null;
  ref_key?: string | null;
  is_system: boolean;
  is_active: boolean;
  created_at?: string;
}

export interface GlAccountSeedInput {
  madrasa_id: string;
  code: string;
  name_bn: string;
  name_en: string;
  account_type: GlAccountType;
  fund_id: string | null;
  ref_key: string;
  is_system: boolean;
  is_active: boolean;
}

export interface GlJournalEntry {
  id: string;
  madrasa_id: string;
  entry_date: string;
  narration: string;
  source_type: GlSourceType | string;
  source_id?: string | null;
  created_by?: string | null;
  reversal_of?: string | null;
  created_at?: string;
}

export interface GlJournalLine {
  id: string;
  madrasa_id: string;
  entry_id: string;
  account_id: string;
  debit: number;
  credit: number;
  line_memo?: string | null;
  created_at?: string;
}

export interface GlPostingLineInput {
  accountId: string;
  debit: number;
  credit: number;
  memo?: string;
}

export interface GlTrialBalanceRow {
  account: GlAccount;
  totalDebit: number;
  totalCredit: number;
  /** Net debit column on the trial balance (>= 0) */
  debitBalance: number;
  /** Net credit column on the trial balance (>= 0) */
  creditBalance: number;
  /** Signed natural balance: asset/expense = Dr - Cr; liability/fund/income = Cr - Dr */
  signedBalance: number;
}

export interface GlTrialBalanceReconciliation {
  rawDebitTotal: number;
  rawCreditTotal: number;
  rawBalanced: boolean;
  rawDifference: number;
  orphanLineCount: number;
  orphanAccountLineCount: number;
  unbalancedEntryIds: string[];
  reconciled: boolean;
}

export interface GlTrialBalanceReport {
  rows: GlTrialBalanceRow[];
  totalDebit: number;
  totalCredit: number;
  isBalanced: boolean;
  difference: number;
  reconciliation?: GlTrialBalanceReconciliation;
}

export interface GlAccountLedgerRow {
  lineId: string;
  entryId: string;
  entryDate: string;
  narration: string;
  sourceType: string;
  sourceId: string | null;
  reversalOf: string | null;
  lineMemo: string | null;
  debit: number;
  credit: number;
  runningBalance: number;
}

export const GL_ACCOUNT_TYPE_LABELS_BN: Record<GlAccountType, string> = {
  asset: "সম্পদ (Asset)",
  liability: "দায় (Liability)",
  fund: "তহবিল / মূলধন (Fund)",
  income: "আয় (Income)",
  expense: "ব্যয় (Expense)",
};

export const GL_SOURCE_LABELS_BN: Record<string, string> = {
  OPENING: "প্রারম্ভিক স্থিতি",
  FEE_CHARGE: "ছাত্র ফি চার্জ",
  FEE_PAYMENT: "ফি আদায়",
  EXPENSE: "খরচ ভাউচার",
  DONATION: "অনুদান / দান",
  FUND_TRANSFER: "ফান্ড স্থানান্তর",
  BAZAR: "বোর্ডিং বাজার",
  SALARY_ACCRUAL: "বেতন বকেয়া (অ্যাক্রুয়াল)",
  JOURNAL_ADJUST: "ফান্ড সমন্বয় জার্নাল",
  LIBRARY_FINE: "লাইব্রেরি জরিমানা",
  SHOP_SALE: "দোকান / ক্যান্টিন বিক্রয়",
  LOAN_GIVEN: "ঋণ প্রদান (কর্জে হাসানা)",
  LOAN_TAKEN: "ঋণ গ্রহণ",
  LOAN_REPAYMENT_IN: "প্রদত্ত ঋণ আদায়",
  LOAN_REPAYMENT_OUT: "গৃহীত ঋণ পরিশোধ",
  REVERSAL: "রিভার্সাল (সংশোধনী)",
  MANUAL: "ম্যানুয়াল জার্নাল",
};

export const GL_REF_KEYS = {
  FEE_RECEIVABLES: "ar:student_fees",
  ASSET_LOANS_RECEIVABLE: "asset:loans_receivable",
  LIABILITY_SALARY_PAYABLE: "liability:salary_payable",
  LIABILITY_LOANS_PAYABLE: "liability:loans_payable",
  OPENING_AR_RESERVE: "fund:opening_ar",
  BOARDING_FUND_ID: "fund-boarding",
  EXPENSE_BAZAR: "expense:head:boarding_bazar",
  EXPENSE_SALARY: "expense:head:salary",
  EXPENSE_GENERAL: "expense:head:general",
  EXPENSE_ADJUSTMENT: "expense:adjustment",
  INCOME_FEE_GENERIC: "income:fee:generic",
  INCOME_LIBRARY_FINE: "income:library_fine",
  INCOME_SHOP_SALE: "income:shop_sale",
  INCOME_ADJUSTMENT: "income:adjustment",
  cashForFund: (fundId: string) => `cash:${fundId}`,
  fundBalanceForFund: (fundId: string) => `fund:${fundId}`,
  donationIncomeForFund: (fundId: string) => `income:donation:${fundId}`,
  feeIncomeForType: (feeTypeId: string) => `income:fee:${feeTypeId}`,
  expenseForHead: (headSlug: string) => `expense:head:${headSlug}`,
};

export function toPoisha(amount: number): number {
  return Math.round(Number(amount || 0) * 100);
}

export function fromPoisha(poisha: number): number {
  const val = Math.round(poisha) / 100;
  return val === 0 ? 0 : val;
}

/**
 * Normalizes an expense head name into a deterministic ref_key slug.
 */
export function slugifyExpenseHead(name: string): string {
  const cleaned = String(name || "").trim().toLowerCase();
  if (!cleaned) return "general";
  if (cleaned.includes("বাজার") || cleaned.includes("bazar")) return "boarding_bazar";
  // Keep ASCII alphanumerics + Bengali Unicode block so Bangla head names stay unique
  const slug = cleaned
    .replace(/[^a-z0-9\u0980-\u09ff]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return slug || "general";
}

/**
 * Detects Postgres / PostgREST errors indicating Round 14 GL tables have not
 * been created yet (pre-migration safety).
 */
export function isMissingGlSchemaError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: string; message?: string; details?: string; hint?: string };
  const code = String(err.code || "");
  const text = `${err.message || ""} ${err.details || ""} ${err.hint || ""}`.toLowerCase();
  if (code === "42P01" || code === "PGRST205") return true;
  return (
    (text.includes("gl_accounts") ||
      text.includes("gl_journal_entries") ||
      text.includes("gl_journal_lines")) &&
    (text.includes("does not exist") ||
      text.includes("schema cache") ||
      text.includes("could not find"))
  );
}

/**
 * Validates that a set of double-entry journal lines is non-empty, well-formed
 * (every line has strictly positive debit OR credit, never both), and strictly
 * balanced (Σdebit == Σcredit in exact integer poisha).
 */
export function validateBalancedLines(lines: GlPostingLineInput[]): {
  ok: boolean;
  totalDebit: number;
  totalCredit: number;
  error?: string;
} {
  if (!Array.isArray(lines) || lines.length < 2) {
    return {
      ok: false,
      totalDebit: 0,
      totalCredit: 0,
      error: "ডাবল-এন্ট্রি জার্নালে কমপক্ষে ২টি লাইন (ডেবিট ও ক্রেডিট) থাকতে হবে।",
    };
  }

  let debitPoisha = 0;
  let creditPoisha = 0;

  for (const line of lines) {
    if (!line.accountId || typeof line.accountId !== "string") {
      return {
        ok: false,
        totalDebit: 0,
        totalCredit: 0,
        error: "প্রতিটি লাইনে বৈধ অ্যাকাউন্ট আইডি থাকতে হবে।",
      };
    }
    const d = Number(line.debit || 0);
    const c = Number(line.credit || 0);
    if (!Number.isFinite(d) || !Number.isFinite(c) || d < 0 || c < 0) {
      return {
        ok: false,
        totalDebit: 0,
        totalCredit: 0,
        error: "ডেবিট/ক্রেডিট অঙ্ক ঋণাত্মক বা অবৈধ হতে পারবে না।",
      };
    }
    const dp = toPoisha(d);
    const cp = toPoisha(c);
    if ((dp > 0 && cp > 0) || (dp === 0 && cp === 0)) {
      return {
        ok: false,
        totalDebit: 0,
        totalCredit: 0,
        error: "প্রতিটি লাইনে শুধুমাত্র ডেবিট অথবা শুধুমাত্র ক্রেডিট অঙ্ক থাকতে হবে।",
      };
    }
    debitPoisha += dp;
    creditPoisha += cp;
  }

  if (debitPoisha === 0 || debitPoisha !== creditPoisha) {
    return {
      ok: false,
      totalDebit: fromPoisha(debitPoisha),
      totalCredit: fromPoisha(creditPoisha),
      error: `জার্নাল ব্যালেন্স মেলেনি: মোট ডেবিট ৳${fromPoisha(debitPoisha)} ≠ মোট ক্রেডিট ৳${fromPoisha(creditPoisha)}।`,
    };
  }

  return {
    ok: true,
    totalDebit: fromPoisha(debitPoisha),
    totalCredit: fromPoisha(creditPoisha),
  };
}

/**
 * Standard expense heads seeded in addition to any tenant-specific `treasury_heads`
 * or historical expense categories.
 */
export const DEFAULT_GL_EXPENSE_HEADS: Array<{ slug: string; name_bn: string; name_en: string }> = [
  { slug: "boarding_bazar", name_bn: "বোর্ডিং বাজার খরচ", name_en: "Boarding Bazar Expense" },
  { slug: "salary", name_bn: "শিক্ষক ও স্টাফ বেতন", name_en: "Staff & Teacher Salary" },
  { slug: "utilities", name_bn: "বিদ্যুৎ, গ্যাস ও পানি বিল", name_en: "Utility Bills" },
  { slug: "maintenance", name_bn: "মেরামত ও রক্ষণাবেক্ষণ", name_en: "Repairs & Maintenance" },
  { slug: "general", name_bn: "সাধারণ পরিচালন ব্যয়", name_en: "General Operating Expense" },
];

/**
 * Builds the deterministic, idempotent default Chart of Accounts for a madrasa
 * derived from its existing funds, fee types, and expense heads, plus a distinct
 * Boarding fund/income account (per 2026-11-24 standing decision: boarding != Lillah).
 */
export function buildDefaultChartOfAccountsSeed(params: {
  madrasaId: string;
  funds?: FundItem[];
  feeTypes?: FeeType[];
  expenseHeads?: Array<{ name: string }>;
}): GlAccountSeedInput[] {
  const { madrasaId } = params;
  const seed: GlAccountSeedInput[] = [];
  const usedRefKeys = new Set<string>();
  const usedCodes = new Set<string>();

  const pushUnique = (item: GlAccountSeedInput) => {
    if (usedRefKeys.has(item.ref_key) || usedCodes.has(item.code)) return;
    usedRefKeys.add(item.ref_key);
    usedCodes.add(item.code);
    seed.push(item);
  };

  // Merge tenant funds with DEFAULT_FUNDS so core categories are always present
  const fundMap = new Map<string, FundItem>();
  for (const f of DEFAULT_FUNDS) fundMap.set(f.id, f);
  for (const f of params.funds || []) {
    if (f?.id && f.id !== "__review__") fundMap.set(f.id, f);
  }
  const allFunds = [...fundMap.values()];

  // 1xxx — Assets: Cash account PER FUND + distinct Boarding Cash + Fee Receivables
  let cashCode = 1001;
  for (const f of allFunds) {
    pushUnique({
      madrasa_id: madrasaId,
      code: String(cashCode++),
      name_bn: `ক্যাশ — ${f.name}`,
      name_en: `Cash — ${f.code || f.category || f.name || f.id}`,
      account_type: "asset",
      fund_id: f.id,
      ref_key: GL_REF_KEYS.cashForFund(f.id),
      is_system: true,
      is_active: true,
    });
  }

  // Distinct Boarding Fund Cash account (director standing decision: boarding != Lillah)
  pushUnique({
    madrasa_id: madrasaId,
    code: String(cashCode++),
    name_bn: "ক্যাশ — বোর্ডিং ফান্ড (আলাদা)",
    name_en: "Cash — Boarding Fund",
    account_type: "asset",
    fund_id: GL_REF_KEYS.BOARDING_FUND_ID,
    ref_key: GL_REF_KEYS.cashForFund(GL_REF_KEYS.BOARDING_FUND_ID),
    is_system: true,
    is_active: true,
  });

  // Fee Receivables (ছাত্র বকেয়া)
  pushUnique({
    madrasa_id: madrasaId,
    code: "1200",
    name_bn: "ছাত্র বকেয়া (Fee Receivables)",
    name_en: "Student Fee Receivables",
    account_type: "asset",
    fund_id: null,
    ref_key: GL_REF_KEYS.FEE_RECEIVABLES,
    is_system: true,
    is_active: true,
  });

  // Loans Receivable (ঋণ প্রাপ্য)
  pushUnique({
    madrasa_id: madrasaId,
    code: "1210",
    name_bn: "ঋণ প্রাপ্য (Loans Receivable)",
    name_en: "Loans Receivable",
    account_type: "asset",
    fund_id: null,
    ref_key: GL_REF_KEYS.ASSET_LOANS_RECEIVABLE,
    is_system: true,
    is_active: true,
  });

  // 2xxx — Liabilities: Salary Payable (বকেয়া বেতন) & Loans Payable (ঋণ দায়)
  pushUnique({
    madrasa_id: madrasaId,
    code: "2010",
    name_bn: "বকেয়া বেতন (Salary Payable)",
    name_en: "Salary Payable",
    account_type: "liability",
    fund_id: null,
    ref_key: GL_REF_KEYS.LIABILITY_SALARY_PAYABLE,
    is_system: true,
    is_active: true,
  });

  pushUnique({
    madrasa_id: madrasaId,
    code: "2210",
    name_bn: "ঋণ দায় (Loans Payable)",
    name_en: "Loans Payable",
    account_type: "liability",
    fund_id: null,
    ref_key: GL_REF_KEYS.LIABILITY_LOANS_PAYABLE,
    is_system: true,
    is_active: true,
  });

  // 3xxx — Fund Balances (Equity/Fund): one per fund + distinct Boarding Fund + Opening AR Reserve
  let fundCode = 3001;
  for (const f of allFunds) {
    pushUnique({
      madrasa_id: madrasaId,
      code: String(fundCode++),
      name_bn: `তহবিল স্থিতি — ${f.name}`,
      name_en: `Fund Balance — ${f.code || f.category || f.name || f.id}`,
      account_type: "fund",
      fund_id: f.id,
      ref_key: GL_REF_KEYS.fundBalanceForFund(f.id),
      is_system: true,
      is_active: true,
    });
  }

  pushUnique({
    madrasa_id: madrasaId,
    code: String(fundCode++),
    name_bn: "তহবিল স্থিতি — বোর্ডিং ফান্ড",
    name_en: "Fund Balance — Boarding Fund",
    account_type: "fund",
    fund_id: GL_REF_KEYS.BOARDING_FUND_ID,
    ref_key: GL_REF_KEYS.fundBalanceForFund(GL_REF_KEYS.BOARDING_FUND_ID),
    is_system: true,
    is_active: true,
  });

  pushUnique({
    madrasa_id: madrasaId,
    code: "3090",
    name_bn: "ছাত্র বকেয়া তহবিল (প্রারম্ভিক)",
    name_en: "Opening Fee Receivables Reserve",
    account_type: "fund",
    fund_id: null,
    ref_key: GL_REF_KEYS.OPENING_AR_RESERVE,
    is_system: true,
    is_active: true,
  });

  // 4xxx — Income: Donation income per fund (4001..), Fee income per fee type (4101..), Generic Fee Income
  let donIncCode = 4001;
  for (const f of allFunds) {
    pushUnique({
      madrasa_id: madrasaId,
      code: String(donIncCode++),
      name_bn: `অনুদান আয় — ${f.name}`,
      name_en: `Donation Income — ${f.code || f.category || f.name || f.id}`,
      account_type: "income",
      fund_id: f.id,
      ref_key: GL_REF_KEYS.donationIncomeForFund(f.id),
      is_system: true,
      is_active: true,
    });
  }

  const feeTypes =
    params.feeTypes && params.feeTypes.length > 0 ? params.feeTypes : DEFAULT_FEE_TYPES;
  let feeIncCode = 4101;
  for (const ft of feeTypes) {
    if (!ft?.id) continue;
    pushUnique({
      madrasa_id: madrasaId,
      code: String(feeIncCode++),
      name_bn: `ফি আয় — ${ft.name}`,
      name_en: `Fee Income — ${ft.code || ft.id}`,
      account_type: "income",
      fund_id: ft.fund_id || "fund-general",
      ref_key: GL_REF_KEYS.feeIncomeForType(ft.id),
      is_system: true,
      is_active: true,
    });
  }

  // Ensure a distinct Boarding Fee Income account always exists even if tenant customized fee_types
  pushUnique({
    madrasa_id: madrasaId,
    code: String(feeIncCode++),
    name_bn: "ফি আয় — বোর্ডিং ও খাবার ফি",
    name_en: "Fee Income — Boarding & Food",
    account_type: "income",
    fund_id: GL_REF_KEYS.BOARDING_FUND_ID,
    ref_key: GL_REF_KEYS.feeIncomeForType("ft_hostel"),
    is_system: true,
    is_active: true,
  });

  pushUnique({
    madrasa_id: madrasaId,
    code: "4199",
    name_bn: "অন্যান্য ছাত্র ফি আয়",
    name_en: "Other Student Fee Income",
    account_type: "income",
    fund_id: "fund-general",
    ref_key: GL_REF_KEYS.INCOME_FEE_GENERIC,
    is_system: true,
    is_active: true,
  });

  pushUnique({
    madrasa_id: madrasaId,
    code: "4210",
    name_bn: "লাইব্রেরি জরিমানা আয় (Library Fines)",
    name_en: "Library Fine Income",
    account_type: "income",
    fund_id: "fund-general",
    ref_key: GL_REF_KEYS.INCOME_LIBRARY_FINE,
    is_system: true,
    is_active: true,
  });

  pushUnique({
    madrasa_id: madrasaId,
    code: "4220",
    name_bn: "দোকান বিক্রয় আয়",
    name_en: "Shop / Canteen Sales Income",
    account_type: "income",
    fund_id: "fund-general",
    ref_key: GL_REF_KEYS.INCOME_SHOP_SALE,
    is_system: true,
    is_active: true,
  });

  pushUnique({
    madrasa_id: madrasaId,
    code: "4290",
    name_bn: "সমন্বয় আয় (Adjustment Income)",
    name_en: "Adjustment Income",
    account_type: "income",
    fund_id: null,
    ref_key: GL_REF_KEYS.INCOME_ADJUSTMENT,
    is_system: true,
    is_active: true,
  });

  // 5xxx — Expense: default heads + tenant expense heads + Adjustment Expense
  let expCode = 5001;
  for (const h of DEFAULT_GL_EXPENSE_HEADS) {
    pushUnique({
      madrasa_id: madrasaId,
      code: String(expCode++),
      name_bn: h.name_bn,
      name_en: h.name_en,
      account_type: "expense",
      fund_id: null,
      ref_key: GL_REF_KEYS.expenseForHead(h.slug),
      is_system: true,
      is_active: true,
    });
  }

  for (const h of params.expenseHeads || []) {
    const cleanName = String(h?.name || "").trim();
    if (!cleanName) continue;
    const slug = slugifyExpenseHead(cleanName);
    pushUnique({
      madrasa_id: madrasaId,
      code: String(expCode++),
      name_bn: cleanName,
      name_en: cleanName,
      account_type: "expense",
      fund_id: null,
      ref_key: GL_REF_KEYS.expenseForHead(slug),
      is_system: false,
      is_active: true,
    });
  }

  pushUnique({
    madrasa_id: madrasaId,
    code: "5290",
    name_bn: "সমন্বয় ব্যয় (Adjustment Expense)",
    name_en: "Adjustment Expense",
    account_type: "expense",
    fund_id: null,
    ref_key: GL_REF_KEYS.EXPENSE_ADJUSTMENT,
    is_system: true,
    is_active: true,
  });

  return seed;
}

/**
 * Builds balanced opening journal lines from the existing single-entry books:
 *   - For each fund with positive net N > 0:
 *       Dr Cash—<fund> N  /  Cr Fund Balance—<fund> N
 *   - For each fund with negative net N < 0 (deficit / overdraft):
 *       Dr Fund Balance—<fund> |N|  /  Cr Cash—<fund> |N|
 *     (Produces negative signed Cash balance and negative signed Fund Balance,
 *      keeping ΣDr == ΣCr while faithfully mirroring negative fund nets.)
 *   - For total student fee dues D > 0:
 *       Dr Fee Receivables D  /  Cr Opening Fee Receivables Reserve D
 *   - Income & Expense accounts start at 0 from the activation date.
 */
export function buildOpeningBalanceLines(params: {
  accounts: GlAccount[];
  totalDue: number;
  fundNets: Array<{ fundId: string; fundName?: string; netBalance: number }>;
}): { lines: GlPostingLineInput[]; missingAccounts: string[] } {
  const byRef = new Map<string, GlAccount>();
  for (const a of params.accounts) {
    if (a.ref_key) byRef.set(a.ref_key, a);
  }

  const lines: GlPostingLineInput[] = [];
  const missingAccounts: string[] = [];

  for (const fn of params.fundNets) {
    const poisha = toPoisha(fn.netBalance);
    if (poisha === 0) continue;

    const cashAcc = byRef.get(GL_REF_KEYS.cashForFund(fn.fundId));
    const fundAcc = byRef.get(GL_REF_KEYS.fundBalanceForFund(fn.fundId));
    if (!cashAcc || !fundAcc) {
      missingAccounts.push(fn.fundId);
      continue;
    }

    const absAmount = fromPoisha(Math.abs(poisha));
    if (poisha > 0) {
      lines.push({
        accountId: cashAcc.id,
        debit: absAmount,
        credit: 0,
        memo: `প্রারম্ভিক ক্যাশ স্থিতি — ${fn.fundName || fn.fundId}`,
      });
      lines.push({
        accountId: fundAcc.id,
        debit: 0,
        credit: absAmount,
        memo: `প্রারম্ভিক তহবিল স্থিতি — ${fn.fundName || fn.fundId}`,
      });
    } else {
      // Negative fund net: debit fund equity (accumulated deficit), credit cash (overdraft/draw)
      lines.push({
        accountId: fundAcc.id,
        debit: absAmount,
        credit: 0,
        memo: `প্রারম্ভিক তহবিল ঘাটতি (ঋণাত্মক) — ${fn.fundName || fn.fundId}`,
      });
      lines.push({
        accountId: cashAcc.id,
        debit: 0,
        credit: absAmount,
        memo: `প্রারম্ভিক ক্যাশ ঘাটতি (ঋণাত্মক) — ${fn.fundName || fn.fundId}`,
      });
    }
  }

  const duePoisha = toPoisha(params.totalDue);
  if (duePoisha > 0) {
    const arAcc = byRef.get(GL_REF_KEYS.FEE_RECEIVABLES);
    const arReserveAcc = byRef.get(GL_REF_KEYS.OPENING_AR_RESERVE);
    if (!arAcc || !arReserveAcc) {
      missingAccounts.push(GL_REF_KEYS.FEE_RECEIVABLES);
    } else {
      const dueAmt = fromPoisha(duePoisha);
      lines.push({
        accountId: arAcc.id,
        debit: dueAmt,
        credit: 0,
        memo: "প্রারম্ভিক ছাত্র বকেয়া (Receivables)",
      });
      lines.push({
        accountId: arReserveAcc.id,
        debit: 0,
        credit: dueAmt,
        memo: "প্রারম্ভিক ছাত্র বকেয়া তহবিল",
      });
    }
  }

  return { lines, missingAccounts };
}

/**
 * Builds exact reversing lines by swapping debit <-> credit on every original line.
 */
export function buildReversalLines(
  originalLines: Array<{ account_id: string; debit: number; credit: number; line_memo?: string | null }>
): GlPostingLineInput[] {
  return originalLines.map((l) => ({
    accountId: l.account_id,
    debit: fromPoisha(toPoisha(Number(l.credit || 0))),
    credit: fromPoisha(toPoisha(Number(l.debit || 0))),
    memo: l.line_memo ? `রিভার্সাল: ${l.line_memo}` : "রিভার্সাল এন্ট্রি",
  }));
}

/**
 * Computes the Trial Balance across all accounts and lines for a single madrasa.
 */
export function computeTrialBalance(
  accounts: GlAccount[],
  lines: GlJournalLine[],
  entries?: Array<Pick<GlJournalEntry, "id">>
): GlTrialBalanceReport {
  const accountIds = new Set(accounts.map((a) => a.id));
  const entryIds = entries ? new Set(entries.map((e) => e.id)) : null;

  const totals = new Map<string, { debitPoisha: number; creditPoisha: number }>();
  const entryTotals = new Map<string, { debitPoisha: number; creditPoisha: number }>();
  let rawDebitPoisha = 0;
  let rawCreditPoisha = 0;
  let orphanAccountLineCount = 0;
  let orphanLineCount = 0;

  for (const l of lines) {
    const dp = toPoisha(Number(l.debit || 0));
    const cp = toPoisha(Number(l.credit || 0));
    rawDebitPoisha += dp;
    rawCreditPoisha += cp;

    const missingAccount = !accountIds.has(l.account_id);
    const missingEntry = entryIds !== null && (!l.entry_id || !entryIds.has(l.entry_id));
    if (missingAccount) orphanAccountLineCount += 1;
    if (missingAccount || missingEntry) orphanLineCount += 1;

    const cur = totals.get(l.account_id) || { debitPoisha: 0, creditPoisha: 0 };
    cur.debitPoisha += dp;
    cur.creditPoisha += cp;
    totals.set(l.account_id, cur);

    if (l.entry_id) {
      const eCur = entryTotals.get(l.entry_id) || { debitPoisha: 0, creditPoisha: 0 };
      eCur.debitPoisha += dp;
      eCur.creditPoisha += cp;
      entryTotals.set(l.entry_id, eCur);
    }
  }

  const unbalancedEntryIds: string[] = [];
  for (const [entryId, agg] of entryTotals.entries()) {
    if (agg.debitPoisha !== agg.creditPoisha) {
      unbalancedEntryIds.push(entryId);
    }
  }

  let grandDebitPoisha = 0;
  let grandCreditPoisha = 0;

  const sortedAccounts = [...accounts].sort((a, b) => a.code.localeCompare(b.code));
  const rows: GlTrialBalanceRow[] = sortedAccounts.map((account) => {
    const agg = totals.get(account.id) || { debitPoisha: 0, creditPoisha: 0 };
    const netDrMinusCr = agg.debitPoisha - agg.creditPoisha;
    const debitBalancePoisha = netDrMinusCr > 0 ? netDrMinusCr : 0;
    const creditBalancePoisha = netDrMinusCr < 0 ? -netDrMinusCr : 0;
    grandDebitPoisha += debitBalancePoisha;
    grandCreditPoisha += creditBalancePoisha;

    const isDebitNatural =
      account.account_type === "asset" || account.account_type === "expense";
    const signedPoisha = isDebitNatural ? netDrMinusCr : -netDrMinusCr;

    return {
      account,
      totalDebit: fromPoisha(agg.debitPoisha),
      totalCredit: fromPoisha(agg.creditPoisha),
      debitBalance: fromPoisha(debitBalancePoisha),
      creditBalance: fromPoisha(creditBalancePoisha),
      signedBalance: fromPoisha(signedPoisha),
    };
  });

  const rawBalanced = rawDebitPoisha === rawCreditPoisha;
  const trialBalanced = grandDebitPoisha === grandCreditPoisha;

  return {
    rows,
    totalDebit: fromPoisha(grandDebitPoisha),
    totalCredit: fromPoisha(grandCreditPoisha),
    isBalanced: trialBalanced && rawBalanced && orphanLineCount === 0 && unbalancedEntryIds.length === 0,
    difference: fromPoisha(grandDebitPoisha - grandCreditPoisha),
    reconciliation: {
      rawDebitTotal: fromPoisha(rawDebitPoisha),
      rawCreditTotal: fromPoisha(rawCreditPoisha),
      rawBalanced,
      rawDifference: fromPoisha(rawDebitPoisha - rawCreditPoisha),
      orphanLineCount,
      orphanAccountLineCount,
      unbalancedEntryIds,
      reconciled:
        trialBalanced &&
        rawBalanced &&
        orphanLineCount === 0 &&
        unbalancedEntryIds.length === 0,
    },
  };
}

/**
 * Computes chronological General Ledger rows with running signed balance for one account.
 */
export function computeAccountLedger(
  account: GlAccount,
  entries: GlJournalEntry[],
  lines: GlJournalLine[]
): GlAccountLedgerRow[] {
  const entryMap = new Map(entries.map((e) => [e.id, e]));
  const isDebitNatural =
    account.account_type === "asset" || account.account_type === "expense";

  const accountLines = lines
    .filter((l) => l.account_id === account.id && entryMap.has(l.entry_id))
    .sort((a, b) => {
      const ea = entryMap.get(a.entry_id)!;
      const eb = entryMap.get(b.entry_id)!;
      const dc = String(ea.entry_date).localeCompare(String(eb.entry_date));
      if (dc !== 0) return dc;
      return String(ea.created_at || "").localeCompare(String(eb.created_at || ""));
    });

  let runningPoisha = 0;
  return accountLines.map((l) => {
    const e = entryMap.get(l.entry_id)!;
    const dp = toPoisha(Number(l.debit || 0));
    const cp = toPoisha(Number(l.credit || 0));
    runningPoisha += isDebitNatural ? dp - cp : cp - dp;

    return {
      lineId: l.id,
      entryId: e.id,
      entryDate: e.entry_date,
      narration: e.narration,
      sourceType: e.source_type,
      sourceId: e.source_id || null,
      reversalOf: e.reversal_of || null,
      lineMemo: l.line_memo || null,
      debit: fromPoisha(dp),
      credit: fromPoisha(cp),
      runningBalance: fromPoisha(runningPoisha),
    };
  });
}
