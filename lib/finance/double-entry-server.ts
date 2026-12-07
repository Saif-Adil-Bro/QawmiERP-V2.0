import { createAdminClient } from "@/lib/supabase/admin";
import { logAuditEvent, type AuditEventInput } from "@/lib/audit-log";
import { toDhakaDateString } from "@/lib/date-utils";
import type { FundItem } from "@/lib/fund-utils";
import type { FeeType } from "@/lib/fee-management";
import { formatJournalVoucherNo } from "./journal";
import {
  buildDefaultChartOfAccountsSeed,
  buildOpeningBalanceLines,
  buildReversalLines,
  computeAccountLedger,
  computeTrialBalance,
  fromPoisha,
  GL_REF_KEYS,
  isMissingGlSchemaError,
  slugifyExpenseHead,
  toPoisha,
  validateBalancedLines,
  type GlAccount,
  type GlAccountLedgerRow,
  type GlJournalEntry,
  type GlJournalLine,
  type GlPostingLineInput,
  type GlSourceType,
  type GlTrialBalanceReport,
} from "./double-entry";

export interface PostJournalEntryInput {
  madrasaId: string;
  entryDate: string;
  narration: string;
  sourceType: GlSourceType;
  sourceId?: string | null;
  createdBy?: string | null;
  reversalOf?: string | null;
  lines: GlPostingLineInput[];
}

export interface PostJournalEntryResult {
  ok: boolean;
  entryId?: string;
  skippedPreMigration?: boolean;
  alreadyPosted?: boolean;
  error?: string;
}

/**
 * Checks whether Round 14 GL tables (`gl_accounts`, `gl_journal_entries`,
 * `gl_journal_lines`) exist in the database.
 */
export async function checkGlSchemaReady(dbClient?: any): Promise<boolean> {
  try {
    const db = dbClient || (await createAdminClient());
    if (typeof db?.from !== "function") return false;
    const { error } = await db.from("gl_accounts").select("id").limit(1);
    if (error && isMissingGlSchemaError(error)) return false;
    return !error;
  } catch (err) {
    if (isMissingGlSchemaError(err)) return false;
    return false;
  }
}

/**
 * Idempotently seeds the default Chart of Accounts for a madrasa on first use
 * and returns all active accounts for that madrasa.
 * Pre-migration safe: returns `{ schemaReady: false, accounts: [] }` if tables are absent.
 */
export async function ensureChartOfAccountsSeeded(
  madrasaId: string,
  dbClient?: any,
  seedContext?: {
    funds?: FundItem[];
    feeTypes?: FeeType[];
    expenseHeads?: Array<{ name: string }>;
  }
): Promise<{ schemaReady: boolean; accounts: GlAccount[] }> {
  if (!madrasaId) return { schemaReady: true, accounts: [] };
  const db = dbClient || (await createAdminClient());
  if (typeof db?.from !== "function") {
    return { schemaReady: false, accounts: [] };
  }

  const eqQuery = db.from("gl_accounts")?.select?.("*")?.eq?.("madrasa_id", madrasaId);
  if (typeof eqQuery?.order !== "function") {
    return { schemaReady: false, accounts: [] };
  }

  const { data: existing, error: readError } = await eqQuery.order("code", {
    ascending: true,
  });

  if (readError) {
    if (isMissingGlSchemaError(readError)) {
      return { schemaReady: false, accounts: [] };
    }
    throw new Error(`চার্ট অব অ্যাকাউন্টস পড়া যায়নি: ${readError.message}`);
  }

  const existingList: GlAccount[] = Array.isArray(existing) ? existing : [];
  const existingRefKeys = new Set(
    existingList.map((a) => a.ref_key).filter((k): k is string => Boolean(k))
  );
  const existingCodes = new Set(existingList.map((a) => a.code));

  const seed = buildDefaultChartOfAccountsSeed({
    madrasaId,
    funds: seedContext?.funds,
    feeTypes: seedContext?.feeTypes,
    expenseHeads: seedContext?.expenseHeads,
  });

  const missing = seed.filter(
    (s) => !existingRefKeys.has(s.ref_key) && !existingCodes.has(s.code)
  );

  if (missing.length > 0) {
    const { error: insertError } = await db.from("gl_accounts").insert(missing);
    if (insertError && !String(insertError.code || "").includes("23505")) {
      if (isMissingGlSchemaError(insertError)) {
        return { schemaReady: false, accounts: [] };
      }
      throw new Error(`চার্ট অব অ্যাকাউন্টস সিড করা যায়নি: ${insertError.message}`);
    }
    const { data: reloaded, error: reloadErr } = await db
      .from("gl_accounts")
      .select("*")
      .eq("madrasa_id", madrasaId)
      .order("code", { ascending: true });
    if (reloadErr) {
      throw new Error(`চার্ট অব অ্যাকাউন্টস রি-লোড করা যায়নি: ${reloadErr.message}`);
    }
    return { schemaReady: true, accounts: Array.isArray(reloaded) ? reloaded : [] };
  }

  return { schemaReady: true, accounts: existingList };
}

/**
 * Single double-entry posting service.
 * Enforces Σdebit == Σcredit before touching the database, skips cleanly when
 * Round 14 GL tables are not yet created (pre-migration safety), and rolls back
 * the journal header if inserting lines fails so no half-posted entry can exist.
 */
export async function postJournalEntry(
  input: PostJournalEntryInput,
  dbClient?: any
): Promise<PostJournalEntryResult> {
  if (!input.madrasaId) {
    return { ok: false, error: "মাদরাসা আইডি আবশ্যক।" };
  }

  const check = validateBalancedLines(input.lines);
  if (!check.ok) {
    return { ok: false, error: check.error };
  }

  const db = dbClient || (await createAdminClient());

  const { data: header, error: headerError } = await db
    .from("gl_journal_entries")
    .insert({
      madrasa_id: input.madrasaId,
      entry_date: input.entryDate || toDhakaDateString(),
      narration: String(input.narration || "জার্নাল এন্ট্রি").trim().slice(0, 500),
      source_type: input.sourceType,
      source_id: input.sourceId || null,
      created_by: input.createdBy || null,
      reversal_of: input.reversalOf || null,
    })
    .select("id")
    .single();

  if (headerError) {
    if (isMissingGlSchemaError(headerError)) {
      return { ok: true, skippedPreMigration: true };
    }
    return {
      ok: false,
      error: `জেনারেল লেজার এন্ট্রি সংরক্ষণ ব্যর্থ: ${headerError.message}`,
    };
  }

  if (!header?.id) {
    return { ok: false, error: "জেনারেল লেজার এন্ট্রি আইডি পাওয়া যায়নি।" };
  }

  const entryId = String(header.id);
  const lineRows = input.lines.map((l) => ({
    madrasa_id: input.madrasaId,
    entry_id: entryId,
    account_id: l.accountId,
    debit: fromPoisha(toPoisha(l.debit)),
    credit: fromPoisha(toPoisha(l.credit)),
    line_memo: l.memo ? String(l.memo).trim().slice(0, 300) : null,
  }));

  const { error: linesError } = await db.from("gl_journal_lines").insert(lineRows);
  if (linesError) {
    // Rollback header so we never leave an orphan/half-posted entry
    await db
      .from("gl_journal_entries")
      .delete()
      .eq("id", entryId)
      .eq("madrasa_id", input.madrasaId);
    return {
      ok: false,
      error: `জেনারেল লেজার লাইন সংরক্ষণ ব্যর্থ: ${linesError.message}`,
    };
  }

  return { ok: true, entryId };
}

/**
 * Immutable reversal: posts a new balanced entry with swapped Dr/Cr lines
 * referencing `reversal_of = originalEntryId`. Rejects double-reversal and
 * enforces strict tenant isolation.
 */
export async function reverseJournalEntry(
  params: {
    madrasaId: string;
    originalEntryId: string;
    reason?: string;
    actorId?: string | null;
    reversalDate?: string;
  },
  dbClient?: any
): Promise<PostJournalEntryResult> {
  const db = dbClient || (await createAdminClient());

  const { data: original, error: origErr } = await db
    .from("gl_journal_entries")
    .select("*")
    .eq("id", params.originalEntryId)
    .eq("madrasa_id", params.madrasaId)
    .maybeSingle();

  if (origErr) {
    if (isMissingGlSchemaError(origErr)) {
      return { ok: true, skippedPreMigration: true };
    }
    return { ok: false, error: `মূল জার্নাল পড়া যায়নি: ${origErr.message}` };
  }
  if (!original?.id) {
    return { ok: false, error: "মূল জার্নাল এন্ট্রি খুঁজে পাওয়া যায়নি।" };
  }

  // Prevent reversing an already-reversed entry
  const { data: existingRev } = await db
    .from("gl_journal_entries")
    .select("id")
    .eq("madrasa_id", params.madrasaId)
    .eq("reversal_of", original.id)
    .maybeSingle();

  if (existingRev?.id) {
    return { ok: false, error: "এই জার্নাল এন্ট্রি ইতিমধ্যেই রিভার্স করা হয়েছে।" };
  }

  const { data: origLines, error: linesErr } = await db
    .from("gl_journal_lines")
    .select("*")
    .eq("entry_id", original.id)
    .eq("madrasa_id", params.madrasaId);

  if (linesErr || !Array.isArray(origLines) || origLines.length < 2) {
    return { ok: false, error: "মূল জার্নালের লাইন পাওয়া যায়নি।" };
  }

  const revLines = buildReversalLines(origLines);
  const cleanReason = String(params.reason || "").trim();
  const narration = cleanReason
    ? `রিভার্সাল (${original.narration}) — কারণ: ${cleanReason}`
    : `রিভার্সাল: ${original.narration}`;

  return postJournalEntry(
    {
      madrasaId: params.madrasaId,
      entryDate: params.reversalDate || toDhakaDateString(),
      narration,
      sourceType: "REVERSAL",
      sourceId: original.id,
      createdBy: params.actorId || null,
      reversalOf: original.id,
      lines: revLines,
    },
    db
  );
}

/**
 * Idempotent, pre-migration-safe GL auto-reversal for voided source records
 * (EXPENSE, BAZAR, DONATION, FEE_PAYMENT).
 *   - If Round 14 GL tables do not exist -> `{ ok: true, skippedPreMigration: true }`
 *   - If no GL entry was posted for `(sourceType, sourceId)` -> `{ ok: true, noOriginalEntry: true }`
 *   - If the GL entry was ALREADY reversed (e.g. manually in GL view) -> `{ ok: true, alreadyReversed: true }`
 *   - Otherwise posts exactly one balanced reversal entry via `reverseJournalEntry`.
 */
export async function reverseGlForSource(
  params: {
    madrasaId: string;
    sourceType: GlSourceType;
    sourceId: string;
    reason?: string;
    actorId?: string | null;
    reversalDate?: string;
  },
  dbClient?: any
): Promise<
  PostJournalEntryResult & {
    alreadyReversed?: boolean;
    noOriginalEntry?: boolean;
  }
> {
  if (!params.madrasaId || !params.sourceId) {
    return { ok: true, noOriginalEntry: true };
  }
  const db = dbClient || (await createAdminClient());
  if (typeof db?.from !== "function") {
    return { ok: true, skippedPreMigration: true };
  }

  const { data: original, error: origErr } = await db
    .from("gl_journal_entries")
    .select("id")
    .eq("madrasa_id", params.madrasaId)
    .eq("source_type", params.sourceType)
    .eq("source_id", params.sourceId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (origErr) {
    if (isMissingGlSchemaError(origErr)) {
      return { ok: true, skippedPreMigration: true };
    }
    return {
      ok: false,
      error: `জেনারেল লেজার এন্ট্রি যাচাই ব্যর্থ: ${origErr.message}`,
    };
  }

  if (!original?.id) {
    return { ok: true, noOriginalEntry: true };
  }

  // Idempotency: if already reversed (manually or earlier), skip without error
  const { data: existingRev, error: revCheckErr } = await db
    .from("gl_journal_entries")
    .select("id")
    .eq("madrasa_id", params.madrasaId)
    .eq("reversal_of", original.id)
    .maybeSingle();

  if (revCheckErr && !isMissingGlSchemaError(revCheckErr)) {
    return {
      ok: false,
      error: `রিভার্সাল অবস্থা যাচাই ব্যর্থ: ${revCheckErr.message}`,
    };
  }

  if (existingRev?.id) {
    return {
      ok: true,
      entryId: String(existingRev.id),
      alreadyReversed: true,
    };
  }

  return reverseJournalEntry(
    {
      madrasaId: params.madrasaId,
      originalEntryId: String(original.id),
      reason: params.reason,
      actorId: params.actorId,
      reversalDate: params.reversalDate,
    },
    db
  );
}

/**
 * Checks whether an active (unreversed) GL journal entry already exists for
 * `(madrasaId, sourceType, sourceId)`. Used as a structural idempotency guard
 * against double-posting (e.g. origin+mirror fundraising flows, SSLCommerz
 * success+IPN retries, or replayed journal IDs) and to check whether a payroll
 * record was accrued before disbursement.
 */
async function findUnreversedGlEntryId(
  madrasaId: string,
  sourceType: GlSourceType,
  sourceId: string | null | undefined,
  db: any
): Promise<string | null> {
  if (!madrasaId || !sourceId || typeof db?.from !== "function") return null;

  const { data: candidates, error } = await db
    .from("gl_journal_entries")
    .select("id")
    .eq("madrasa_id", madrasaId)
    .eq("source_type", sourceType)
    .eq("source_id", sourceId)
    .order("created_at", { ascending: false })
    .limit(5);

  if (error || !Array.isArray(candidates) || candidates.length === 0) return null;

  for (const row of candidates) {
    if (!row?.id) continue;
    const { data: rev } = await db
      .from("gl_journal_entries")
      .select("id")
      .eq("madrasa_id", madrasaId)
      .eq("reversal_of", row.id)
      .maybeSingle();
    if (!rev?.id) return String(row.id);
  }

  return null;
}

/**
 * Helper to look up (or dynamically create) a tenant GL account by `ref_key`.
 */
async function resolveAccountByRef(
  madrasaId: string,
  accounts: GlAccount[],
  spec: {
    refKey: string;
    fallbackCodePrefix: string;
    nameBn: string;
    nameEn: string;
    accountType: GlAccount["account_type"];
    fundId?: string | null;
  },
  db: any
): Promise<GlAccount | null> {
  const found = accounts.find((a) => a.ref_key === spec.refKey);
  if (found) return found;

  // Compute next free numeric code in the series
  const usedCodes = new Set(accounts.map((a) => a.code));
  let codeNum = Number(spec.fallbackCodePrefix) || 5900;
  while (usedCodes.has(String(codeNum))) codeNum += 1;

  const { data: created, error } = await db
    .from("gl_accounts")
    .insert({
      madrasa_id: madrasaId,
      code: String(codeNum),
      name_bn: spec.nameBn,
      name_en: spec.nameEn,
      account_type: spec.accountType,
      fund_id: spec.fundId ?? null,
      ref_key: spec.refKey,
      is_system: false,
      is_active: true,
    })
    .select("*")
    .single();

  if (error || !created) return null;
  accounts.push(created);
  return created;
}

// ============================================================================
// PHASE-1 EVENT POSTING HELPERS (all delegate to `postJournalEntry`)
// ============================================================================

/**
 * 1. Fee invoice / charge generated:
 *    Dr Fee Receivables (ছাত্র বকেয়া)
 *    Cr Fee Income — <fee type> (grouped by fee_type_id)
 */
export async function postGlForFeeCharges(
  params: {
    madrasaId: string;
    date: string;
    billingPeriod: string;
    bills: Array<{
      fee_type_id?: string;
      fee_type_name?: string;
      fund_id?: string;
      payable_amount: number;
    }>;
    actorId?: string | null;
  },
  dbClient?: any
): Promise<PostJournalEntryResult> {
  const db = dbClient || (await createAdminClient());
  const seeded = await ensureChartOfAccountsSeeded(params.madrasaId, db);
  if (!seeded.schemaReady) return { ok: true, skippedPreMigration: true };

  const accounts = [...seeded.accounts];
  const arAcc = accounts.find((a) => a.ref_key === GL_REF_KEYS.FEE_RECEIVABLES);
  if (!arAcc) return { ok: false, error: "ছাত্র বকেয়া (Fee Receivables) অ্যাকাউন্ট পাওয়া যায়নি।" };

  const byType = new Map<
    string,
    { feeTypeId: string; feeTypeName: string; fundId: string; poisha: number }
  >();
  let totalPoisha = 0;

  for (const b of params.bills) {
    const p = toPoisha(Number(b.payable_amount || 0));
    if (p <= 0) continue;
    const ftId = String(b.fee_type_id || "generic").trim();
    const cur = byType.get(ftId) || {
      feeTypeId: ftId,
      feeTypeName: String(b.fee_type_name || "ছাত্র ফি"),
      fundId: String(b.fund_id || "fund-general"),
      poisha: 0,
    };
    cur.poisha += p;
    byType.set(ftId, cur);
    totalPoisha += p;
  }

  if (totalPoisha <= 0) return { ok: true };

  const lines: GlPostingLineInput[] = [
    {
      accountId: arAcc.id,
      debit: fromPoisha(totalPoisha),
      credit: 0,
      memo: `ফি চার্জ (${params.billingPeriod})`,
    },
  ];

  for (const group of byType.values()) {
    const refKey =
      group.feeTypeId === "generic"
        ? GL_REF_KEYS.INCOME_FEE_GENERIC
        : GL_REF_KEYS.feeIncomeForType(group.feeTypeId);
    const incAcc = await resolveAccountByRef(
      params.madrasaId,
      accounts,
      {
        refKey,
        fallbackCodePrefix: "4150",
        nameBn: `ফি আয় — ${group.feeTypeName}`,
        nameEn: `Fee Income — ${group.feeTypeId}`,
        accountType: "income",
        fundId: group.fundId,
      },
      db
    );
    if (!incAcc) {
      return { ok: false, error: `ফি আয় অ্যাকাউন্ট তৈরি করা যায়নি (${group.feeTypeName})।` };
    }
    lines.push({
      accountId: incAcc.id,
      debit: 0,
      credit: fromPoisha(group.poisha),
      memo: `${group.feeTypeName} (${params.billingPeriod})`,
    });
  }

  return postJournalEntry(
    {
      madrasaId: params.madrasaId,
      entryDate: params.date || toDhakaDateString(),
      narration: `মাসিক ছাত্র ফি চার্জ — ${params.billingPeriod}`,
      sourceType: "FEE_CHARGE",
      sourceId: params.billingPeriod,
      createdBy: params.actorId || null,
      lines,
    },
    db
  );
}

/**
 * 2. Fee collection (receipt):
 *    Dr Cash — <fund> (grouped by fund across allocations)
 *    Cr Fee Receivables (ছাত্র বকেয়া)
 */
export async function postGlForFeePayment(
  params: {
    madrasaId: string;
    date: string;
    paymentId: string;
    receiptNo?: string;
    studentName?: string;
    totalAmount: number;
    fallbackFundId?: string;
    allocations?: Array<{ fund_id?: string; allocated_amount?: number }>;
    actorId?: string | null;
  },
  dbClient?: any
): Promise<PostJournalEntryResult> {
  const totalPoisha = toPoisha(Number(params.totalAmount || 0));
  if (totalPoisha <= 0) return { ok: true };

  const db = dbClient || (await createAdminClient());
  const seeded = await ensureChartOfAccountsSeeded(params.madrasaId, db);
  if (!seeded.schemaReady) return { ok: true, skippedPreMigration: true };

  const existingId = await findUnreversedGlEntryId(
    params.madrasaId,
    "FEE_PAYMENT",
    params.paymentId,
    db
  );
  if (existingId) return { ok: true, entryId: existingId, alreadyPosted: true };

  const accounts = [...seeded.accounts];
  const arAcc = accounts.find((a) => a.ref_key === GL_REF_KEYS.FEE_RECEIVABLES);
  if (!arAcc) return { ok: false, error: "ছাত্র বকেয়া অ্যাকাউন্ট পাওয়া যায়নি।" };

  const fallbackFund = String(params.fallbackFundId || "fund-general");
  const cashByFund = new Map<string, number>();
  let allocatedPoisha = 0;

  for (const a of params.allocations || []) {
    const p = toPoisha(Number(a.allocated_amount || 0));
    if (p <= 0) continue;
    const fId = String(a.fund_id || fallbackFund);
    cashByFund.set(fId, (cashByFund.get(fId) || 0) + p);
    allocatedPoisha += p;
  }

  if (allocatedPoisha < totalPoisha) {
    const rem = totalPoisha - allocatedPoisha;
    cashByFund.set(fallbackFund, (cashByFund.get(fallbackFund) || 0) + rem);
  }

  const lines: GlPostingLineInput[] = [];
  for (const [fundId, poisha] of cashByFund.entries()) {
    const cashAcc = await resolveAccountByRef(
      params.madrasaId,
      accounts,
      {
        refKey: GL_REF_KEYS.cashForFund(fundId),
        fallbackCodePrefix: "1050",
        nameBn: `ক্যাশ — ${fundId}`,
        nameEn: `Cash — ${fundId}`,
        accountType: "asset",
        fundId,
      },
      db
    );
    if (!cashAcc) return { ok: false, error: `ক্যাশ অ্যাকাউন্ট পাওয়া যায়নি (${fundId})।` };
    lines.push({
      accountId: cashAcc.id,
      debit: fromPoisha(poisha),
      credit: 0,
      memo: `ফি আদায় (${params.receiptNo || params.paymentId})`,
    });
  }

  lines.push({
    accountId: arAcc.id,
    debit: 0,
    credit: fromPoisha(totalPoisha),
    memo: `${params.studentName || "শিক্ষার্থী"} — রসিদ ${params.receiptNo || params.paymentId}`,
  });

  return postJournalEntry(
    {
      madrasaId: params.madrasaId,
      entryDate: params.date || toDhakaDateString(),
      narration: `ফি আদায় — ${params.studentName || "শিক্ষার্থী"} (রসিদ: ${params.receiptNo || params.paymentId})`,
      sourceType: "FEE_PAYMENT",
      sourceId: params.paymentId,
      createdBy: params.actorId || null,
      lines,
    },
    db
  );
}

/**
 * 3. Expense recorded:
 *    Dr Expense — <head>
 *    Cr Cash — <paying fund>
 */
export async function postGlForExpense(
  params: {
    madrasaId: string;
    date: string;
    expenseId: string;
    voucherNo?: string;
    category: string;
    fundId: string;
    amount: number;
    actorId?: string | null;
  },
  dbClient?: any
): Promise<PostJournalEntryResult> {
  const poisha = toPoisha(Number(params.amount || 0));
  if (poisha <= 0) return { ok: true };

  const db = dbClient || (await createAdminClient());
  const seeded = await ensureChartOfAccountsSeeded(params.madrasaId, db);
  if (!seeded.schemaReady) return { ok: true, skippedPreMigration: true };

  const existingId = await findUnreversedGlEntryId(
    params.madrasaId,
    "EXPENSE",
    params.expenseId,
    db
  );
  if (existingId) return { ok: true, entryId: existingId, alreadyPosted: true };

  const accounts = [...seeded.accounts];
  const slug = slugifyExpenseHead(params.category);
  const expAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.expenseForHead(slug),
      fallbackCodePrefix: "5100",
      nameBn: params.category || "সাধারণ ব্যয়",
      nameEn: params.category || "General Expense",
      accountType: "expense",
      fundId: null,
    },
    db
  );
  const cashAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.cashForFund(params.fundId || "fund-general"),
      fallbackCodePrefix: "1050",
      nameBn: `ক্যাশ — ${params.fundId || "fund-general"}`,
      nameEn: `Cash — ${params.fundId || "fund-general"}`,
      accountType: "asset",
      fundId: params.fundId || "fund-general",
    },
    db
  );

  if (!expAcc || !cashAcc) {
    return { ok: false, error: "খরচ বা ক্যাশ অ্যাকাউন্ট নির্ধারণ করা যায়নি।" };
  }

  const amt = fromPoisha(poisha);
  return postJournalEntry(
    {
      madrasaId: params.madrasaId,
      entryDate: params.date || toDhakaDateString(),
      narration: `খরচ ভাউচার (${params.voucherNo || params.expenseId}) — ${params.category}`,
      sourceType: "EXPENSE",
      sourceId: params.expenseId,
      createdBy: params.actorId || null,
      lines: [
        { accountId: expAcc.id, debit: amt, credit: 0, memo: params.category },
        {
          accountId: cashAcc.id,
          debit: 0,
          credit: amt,
          memo: `ভাউচার: ${params.voucherNo || params.expenseId}`,
        },
      ],
    },
    db
  );
}

/**
 * 4. Donation received:
 *    Dr Cash — <fund>
 *    Cr Donation Income — <fund>
 */
export async function postGlForDonation(
  params: {
    madrasaId: string;
    date: string;
    donationId: string;
    receiptNo?: string;
    fundId: string;
    fundName?: string;
    amount: number;
    donorLabel?: string;
    actorId?: string | null;
  },
  dbClient?: any
): Promise<PostJournalEntryResult> {
  const poisha = toPoisha(Number(params.amount || 0));
  if (poisha <= 0) return { ok: true };

  const db = dbClient || (await createAdminClient());
  const seeded = await ensureChartOfAccountsSeeded(params.madrasaId, db);
  if (!seeded.schemaReady) return { ok: true, skippedPreMigration: true };

  const existingId = await findUnreversedGlEntryId(
    params.madrasaId,
    "DONATION",
    params.donationId,
    db
  );
  if (existingId) return { ok: true, entryId: existingId, alreadyPosted: true };

  const accounts = [...seeded.accounts];
  const fId = params.fundId || "fund-general";
  const cashAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.cashForFund(fId),
      fallbackCodePrefix: "1050",
      nameBn: `ক্যাশ — ${params.fundName || fId}`,
      nameEn: `Cash — ${fId}`,
      accountType: "asset",
      fundId: fId,
    },
    db
  );
  const donAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.donationIncomeForFund(fId),
      fallbackCodePrefix: "4050",
      nameBn: `অনুদান আয় — ${params.fundName || fId}`,
      nameEn: `Donation Income — ${fId}`,
      accountType: "income",
      fundId: fId,
    },
    db
  );

  if (!cashAcc || !donAcc) {
    return { ok: false, error: "অনুদান বা ক্যাশ অ্যাকাউন্ট নির্ধারণ করা যায়নি।" };
  }

  const amt = fromPoisha(poisha);
  return postJournalEntry(
    {
      madrasaId: params.madrasaId,
      entryDate: params.date || toDhakaDateString(),
      narration: `অনুদান গ্রহণ — ${params.donorLabel || "সম্মানিত দাতা"} (রসিদ: ${params.receiptNo || params.donationId})`,
      sourceType: "DONATION",
      sourceId: params.donationId,
      createdBy: params.actorId || null,
      lines: [
        { accountId: cashAcc.id, debit: amt, credit: 0, memo: params.receiptNo || params.donationId },
        { accountId: donAcc.id, debit: 0, credit: amt, memo: params.donorLabel || "অনুদান" },
      ],
    },
    db
  );
}

/**
 * 5. Fund transfer (existing journal TRANSFER):
 *    Dr Cash — <to fund>
 *    Cr Cash — <from fund>
 */
export async function postGlForFundTransfer(
  params: {
    madrasaId: string;
    date: string;
    journalId: string;
    jvSeq?: number | string | null;
    fromFundId: string;
    toFundId: string;
    amount: number;
    reason?: string;
    actorId?: string | null;
  },
  dbClient?: any
): Promise<PostJournalEntryResult> {
  const poisha = toPoisha(Number(params.amount || 0));
  if (poisha <= 0) return { ok: true };

  const db = dbClient || (await createAdminClient());
  const seeded = await ensureChartOfAccountsSeeded(params.madrasaId, db);
  if (!seeded.schemaReady) return { ok: true, skippedPreMigration: true };

  const existingId = await findUnreversedGlEntryId(
    params.madrasaId,
    "FUND_TRANSFER",
    params.journalId,
    db
  );
  if (existingId) return { ok: true, entryId: existingId, alreadyPosted: true };

  const accounts = [...seeded.accounts];
  const fromCash = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.cashForFund(params.fromFundId),
      fallbackCodePrefix: "1050",
      nameBn: `ক্যাশ — ${params.fromFundId}`,
      nameEn: `Cash — ${params.fromFundId}`,
      accountType: "asset",
      fundId: params.fromFundId,
    },
    db
  );
  const toCash = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.cashForFund(params.toFundId),
      fallbackCodePrefix: "1050",
      nameBn: `ক্যাশ — ${params.toFundId}`,
      nameEn: `Cash — ${params.toFundId}`,
      accountType: "asset",
      fundId: params.toFundId,
    },
    db
  );

  if (!fromCash || !toCash) {
    return { ok: false, error: "ফান্ড স্থানান্তরের ক্যাশ অ্যাকাউন্ট পাওয়া যায়নি।" };
  }

  const amt = fromPoisha(poisha);
  const jvRef = formatJournalVoucherNo(params.journalId, params.jvSeq);
  return postJournalEntry(
    {
      madrasaId: params.madrasaId,
      entryDate: params.date || toDhakaDateString(),
      narration: `ফান্ড স্থানান্তর (${jvRef}): ${params.reason || ""}`.trim(),
      sourceType: "FUND_TRANSFER",
      sourceId: params.journalId,
      createdBy: params.actorId || null,
      lines: [
        { accountId: toCash.id, debit: amt, credit: 0, memo: `স্থানান্তর প্রাপ্তি (${params.fromFundId} → ${params.toFundId})` },
        { accountId: fromCash.id, debit: 0, credit: amt, memo: `স্থানান্তর প্রদান (${params.fromFundId} → ${params.toFundId})` },
      ],
    },
    db
  );
}

/**
 * 6. Boarding bazar expense (flows through `entries.ts`):
 *    Dr Expense — বোর্ডিং বাজার
 *    Cr Cash — <paying fund>
 */
export async function postGlForBazarExpense(
  params: {
    madrasaId: string;
    date: string;
    bazarId: string;
    fundId: string;
    amount: number;
    buyerName?: string;
    actorId?: string | null;
  },
  dbClient?: any
): Promise<PostJournalEntryResult> {
  const poisha = toPoisha(Number(params.amount || 0));
  if (poisha <= 0) return { ok: true };

  const db = dbClient || (await createAdminClient());
  const seeded = await ensureChartOfAccountsSeeded(params.madrasaId, db);
  if (!seeded.schemaReady) return { ok: true, skippedPreMigration: true };

  const existingId = await findUnreversedGlEntryId(
    params.madrasaId,
    "BAZAR",
    params.bazarId,
    db
  );
  if (existingId) return { ok: true, entryId: existingId, alreadyPosted: true };

  const accounts = [...seeded.accounts];
  const bazarExp = accounts.find((a) => a.ref_key === GL_REF_KEYS.EXPENSE_BAZAR);
  const fId = params.fundId || "fund-lillah";
  const cashAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.cashForFund(fId),
      fallbackCodePrefix: "1050",
      nameBn: `ক্যাশ — ${fId}`,
      nameEn: `Cash — ${fId}`,
      accountType: "asset",
      fundId: fId,
    },
    db
  );

  if (!bazarExp || !cashAcc) {
    return { ok: false, error: "বোর্ডিং বাজার বা ক্যাশ অ্যাকাউন্ট পাওয়া যায়নি।" };
  }

  const amt = fromPoisha(poisha);
  return postJournalEntry(
    {
      madrasaId: params.madrasaId,
      entryDate: params.date || toDhakaDateString(),
      narration: `বোর্ডিং বাজার খরচ — ${params.buyerName || "বাজার"}`,
      sourceType: "BAZAR",
      sourceId: params.bazarId,
      createdBy: params.actorId || null,
      lines: [
        { accountId: bazarExp.id, debit: amt, credit: 0, memo: params.buyerName || "বোর্ডিং বাজার" },
        { accountId: cashAcc.id, debit: 0, credit: amt, memo: `বোর্ডিং বাজার (${params.bazarId})` },
      ],
    },
    db
  );
}

// ============================================================================
// PHASE-2 EVENT POSTING HELPERS (non-TRANSFER journals, payroll accrual/payment)
// ============================================================================

/**
 * 7. Treasury OPENING journal (`recordJournal` with `kind = "OPENING"`):
 *    - Positive amount (> 0): Dr Cash — <fund> / Cr Fund Balance — <fund>
 *    - Negative amount (< 0): Dr Fund Balance — <fund> / Cr Cash — <fund>
 */
export async function postGlForJournalOpening(
  params: {
    madrasaId: string;
    date: string;
    journalId: string;
    jvSeq?: number | string | null;
    fundId: string;
    amount: number;
    reason?: string;
    actorId?: string | null;
  },
  dbClient?: any
): Promise<PostJournalEntryResult> {
  const poisha = toPoisha(Number(params.amount || 0));
  if (poisha === 0) return { ok: true };

  const db = dbClient || (await createAdminClient());
  const seeded = await ensureChartOfAccountsSeeded(params.madrasaId, db);
  if (!seeded.schemaReady) return { ok: true, skippedPreMigration: true };

  const sourceId = `jv:${params.journalId}`;
  const existingId = await findUnreversedGlEntryId(
    params.madrasaId,
    "OPENING",
    sourceId,
    db
  );
  if (existingId) return { ok: true, entryId: existingId, alreadyPosted: true };

  const accounts = [...seeded.accounts];
  const fId = params.fundId || "fund-general";
  const cashAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.cashForFund(fId),
      fallbackCodePrefix: "1050",
      nameBn: `ক্যাশ — ${fId}`,
      nameEn: `Cash — ${fId}`,
      accountType: "asset",
      fundId: fId,
    },
    db
  );
  const fundAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.fundBalanceForFund(fId),
      fallbackCodePrefix: "3050",
      nameBn: `তহবিল স্থিতি — ${fId}`,
      nameEn: `Fund Balance — ${fId}`,
      accountType: "fund",
      fundId: fId,
    },
    db
  );

  if (!cashAcc || !fundAcc) {
    return { ok: false, error: "প্রারম্ভিক জার্নালের ক্যাশ বা তহবিল অ্যাকাউন্ট পাওয়া যায়নি।" };
  }

  const absAmt = fromPoisha(Math.abs(poisha));
  const lines: GlPostingLineInput[] =
    poisha > 0
      ? [
          { accountId: cashAcc.id, debit: absAmt, credit: 0, memo: `প্রারম্ভিক স্থিতি (${fId})` },
          { accountId: fundAcc.id, debit: 0, credit: absAmt, memo: `প্রারম্ভিক তহবিল (${fId})` },
        ]
      : [
          { accountId: fundAcc.id, debit: absAmt, credit: 0, memo: `প্রারম্ভিক তহবিল ঘাটতি (${fId})` },
          { accountId: cashAcc.id, debit: 0, credit: absAmt, memo: `প্রারম্ভিক ক্যাশ ঘাটতি (${fId})` },
        ];

  const jvRef = formatJournalVoucherNo(params.journalId, params.jvSeq);
  return postJournalEntry(
    {
      madrasaId: params.madrasaId,
      entryDate: params.date || toDhakaDateString(),
      narration: `ফান্ড প্রারম্ভিক স্থিতি (${jvRef}): ${params.reason || ""}`.trim(),
      sourceType: "OPENING",
      sourceId,
      createdBy: params.actorId || null,
      lines,
    },
    db
  );
}

/**
 * 8. Treasury adjustment journals (`recordJournal` with `ADJUST_IN` / `ADJUST_OUT`):
 *    - ADJUST_IN:  Dr Cash — <fund> / Cr Adjustment Income (`income:adjustment`)
 *    - ADJUST_OUT: Dr Adjustment Expense (`expense:adjustment`) / Cr Cash — <fund>
 */
export async function postGlForJournalAdjustment(
  params: {
    madrasaId: string;
    date: string;
    journalId: string;
    jvSeq?: number | string | null;
    direction: "ADJUST_IN" | "ADJUST_OUT";
    fundId: string;
    amount: number;
    reason?: string;
    actorId?: string | null;
  },
  dbClient?: any
): Promise<PostJournalEntryResult> {
  const poisha = toPoisha(Number(params.amount || 0));
  if (poisha <= 0) return { ok: true };

  const db = dbClient || (await createAdminClient());
  const seeded = await ensureChartOfAccountsSeeded(params.madrasaId, db);
  if (!seeded.schemaReady) return { ok: true, skippedPreMigration: true };

  const existingId = await findUnreversedGlEntryId(
    params.madrasaId,
    "JOURNAL_ADJUST",
    params.journalId,
    db
  );
  if (existingId) return { ok: true, entryId: existingId, alreadyPosted: true };

  const accounts = [...seeded.accounts];
  const fId = params.fundId || "fund-general";
  const cashAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.cashForFund(fId),
      fallbackCodePrefix: "1050",
      nameBn: `ক্যাশ — ${fId}`,
      nameEn: `Cash — ${fId}`,
      accountType: "asset",
      fundId: fId,
    },
    db
  );
  if (!cashAcc) {
    return { ok: false, error: "সমন্বয় জার্নালের ক্যাশ অ্যাকাউন্ট পাওয়া যায়নি।" };
  }

  const amt = fromPoisha(poisha);
  const jvRef = formatJournalVoucherNo(params.journalId, params.jvSeq);
  if (params.direction === "ADJUST_IN") {
    const adjIncAcc = await resolveAccountByRef(
      params.madrasaId,
      accounts,
      {
        refKey: GL_REF_KEYS.INCOME_ADJUSTMENT,
        fallbackCodePrefix: "4290",
        nameBn: "সমন্বয় আয় (Adjustment Income)",
        nameEn: "Adjustment Income",
        accountType: "income",
        fundId: null,
      },
      db
    );
    if (!adjIncAcc) {
      return { ok: false, error: "সমন্বয় আয় অ্যাকাউন্ট পাওয়া যায়নি।" };
    }
    return postJournalEntry(
      {
        madrasaId: params.madrasaId,
        entryDate: params.date || toDhakaDateString(),
        narration: `ফান্ড সমন্বয় জমা (${jvRef}): ${params.reason || ""}`.trim(),
        sourceType: "JOURNAL_ADJUST",
        sourceId: params.journalId,
        createdBy: params.actorId || null,
        lines: [
          { accountId: cashAcc.id, debit: amt, credit: 0, memo: `সমন্বয় জমা (${fId})` },
          { accountId: adjIncAcc.id, debit: 0, credit: amt, memo: params.reason || "সমন্বয় আয়" },
        ],
      },
      db
    );
  }

  const adjExpAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.EXPENSE_ADJUSTMENT,
      fallbackCodePrefix: "5290",
      nameBn: "সমন্বয় ব্যয় (Adjustment Expense)",
      nameEn: "Adjustment Expense",
      accountType: "expense",
      fundId: null,
    },
    db
  );
  if (!adjExpAcc) {
    return { ok: false, error: "সমন্বয় ব্যয় অ্যাকাউন্ট পাওয়া যায়নি।" };
  }
  return postJournalEntry(
    {
      madrasaId: params.madrasaId,
      entryDate: params.date || toDhakaDateString(),
      narration: `ফান্ড সমন্বয় কর্তন (${jvRef}): ${params.reason || ""}`.trim(),
      sourceType: "JOURNAL_ADJUST",
      sourceId: params.journalId,
      createdBy: params.actorId || null,
      lines: [
        { accountId: adjExpAcc.id, debit: amt, credit: 0, memo: params.reason || "সমন্বয় ব্যয়" },
        { accountId: cashAcc.id, debit: 0, credit: amt, memo: `সমন্বয় কর্তন (${fId})` },
      ],
    },
    db
  );
}

/**
 * 9. Payroll accrual (`generateMonthlyPayroll` -> `finance_draft_payroll`):
 *    Dr Expense — শিক্ষক ও স্টাফ বেতন (`expense:head:salary`)
 *    Cr Liability — বকেয়া বেতন (`liability:salary_payable`)
 */
export async function postGlForSalaryAccrual(
  params: {
    madrasaId: string;
    date: string;
    payrollRecordId: string;
    staffName: string;
    month: string;
    year: string;
    amount: number;
    actorId?: string | null;
  },
  dbClient?: any
): Promise<PostJournalEntryResult> {
  const poisha = toPoisha(Number(params.amount || 0));
  if (poisha <= 0) return { ok: true };

  const db = dbClient || (await createAdminClient());
  const seeded = await ensureChartOfAccountsSeeded(params.madrasaId, db);
  if (!seeded.schemaReady) return { ok: true, skippedPreMigration: true };

  const existingId = await findUnreversedGlEntryId(
    params.madrasaId,
    "SALARY_ACCRUAL",
    params.payrollRecordId,
    db
  );
  if (existingId) return { ok: true, entryId: existingId, alreadyPosted: true };

  const accounts = [...seeded.accounts];
  const salaryExpAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.EXPENSE_SALARY,
      fallbackCodePrefix: "5002",
      nameBn: "শিক্ষক ও স্টাফ বেতন",
      nameEn: "Staff & Teacher Salary",
      accountType: "expense",
      fundId: null,
    },
    db
  );
  const salaryPayableAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.LIABILITY_SALARY_PAYABLE,
      fallbackCodePrefix: "2010",
      nameBn: "বকেয়া বেতন (Salary Payable)",
      nameEn: "Salary Payable",
      accountType: "liability",
      fundId: null,
    },
    db
  );

  if (!salaryExpAcc || !salaryPayableAcc) {
    return { ok: false, error: "বেতন ব্যয় বা বকেয়া বেতন অ্যাকাউন্ট পাওয়া যায়নি।" };
  }

  const amt = fromPoisha(poisha);
  const periodLabel = `${params.month}/${params.year}`;
  return postJournalEntry(
    {
      madrasaId: params.madrasaId,
      entryDate: params.date || toDhakaDateString(),
      narration: `মাসিক বেতন বকেয়া (অ্যাক্রুয়াল) — ${params.staffName} (${periodLabel})`,
      sourceType: "SALARY_ACCRUAL",
      sourceId: params.payrollRecordId,
      createdBy: params.actorId || null,
      lines: [
        { accountId: salaryExpAcc.id, debit: amt, credit: 0, memo: `বেতন ব্যয় (${periodLabel})` },
        { accountId: salaryPayableAcc.id, debit: 0, credit: amt, memo: `${params.staffName} (${periodLabel})` },
      ],
    },
    db
  );
}

/**
 * 10. Payroll disbursement (`processSalaryPayment` -> `finance_pay_salary`):
 *    - If an unreversed `SALARY_ACCRUAL` entry exists for `payrollRecordId`:
 *        Dr Liability — বকেয়া বেতন (`liability:salary_payable`)
 *        Cr Cash — <fund>
 *    - Otherwise (historical pre-Phase-2 PENDING payroll draft, no backfill):
 *        Dr Expense — শিক্ষক ও স্টাফ বেতন (`expense:head:salary`)
 *        Cr Cash — <fund>
 *    Posted with `sourceType: "EXPENSE"`, `sourceId: expenseId` so voiding the
 *    salary expense voucher automatically reverses the GL entry once.
 */
export async function postGlForSalaryPayment(
  params: {
    madrasaId: string;
    date: string;
    expenseId: string;
    payrollRecordId: string;
    fundId?: string;
    amount: number;
    description?: string;
    actorId?: string | null;
  },
  dbClient?: any
): Promise<PostJournalEntryResult> {
  const poisha = toPoisha(Number(params.amount || 0));
  if (poisha <= 0) return { ok: true };

  const db = dbClient || (await createAdminClient());
  const seeded = await ensureChartOfAccountsSeeded(params.madrasaId, db);
  if (!seeded.schemaReady) return { ok: true, skippedPreMigration: true };

  const existingId = await findUnreversedGlEntryId(
    params.madrasaId,
    "EXPENSE",
    params.expenseId,
    db
  );
  if (existingId) return { ok: true, entryId: existingId, alreadyPosted: true };

  const accounts = [...seeded.accounts];
  const fId = params.fundId || "fund-general";
  const cashAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.cashForFund(fId),
      fallbackCodePrefix: "1050",
      nameBn: `ক্যাশ — ${fId}`,
      nameEn: `Cash — ${fId}`,
      accountType: "asset",
      fundId: fId,
    },
    db
  );
  if (!cashAcc) {
    return { ok: false, error: "বেতন পরিশোধের ক্যাশ অ্যাকাউন্ট পাওয়া যায়নি।" };
  }

  const accrualEntryId = await findUnreversedGlEntryId(
    params.madrasaId,
    "SALARY_ACCRUAL",
    params.payrollRecordId,
    db
  );

  const debitAcc = accrualEntryId
    ? await resolveAccountByRef(
        params.madrasaId,
        accounts,
        {
          refKey: GL_REF_KEYS.LIABILITY_SALARY_PAYABLE,
          fallbackCodePrefix: "2010",
          nameBn: "বকেয়া বেতন (Salary Payable)",
          nameEn: "Salary Payable",
          accountType: "liability",
          fundId: null,
        },
        db
      )
    : await resolveAccountByRef(
        params.madrasaId,
        accounts,
        {
          refKey: GL_REF_KEYS.EXPENSE_SALARY,
          fallbackCodePrefix: "5002",
          nameBn: "শিক্ষক ও স্টাফ বেতন",
          nameEn: "Staff & Teacher Salary",
          accountType: "expense",
          fundId: null,
        },
        db
      );

  if (!debitAcc) {
    return { ok: false, error: "বেতন ডেবিট অ্যাকাউন্ট নির্ধারণ করা যায়নি।" };
  }

  const amt = fromPoisha(poisha);
  return postJournalEntry(
    {
      madrasaId: params.madrasaId,
      entryDate: params.date || toDhakaDateString(),
      narration: params.description || `স্টাফ বেতন পরিশোধ (${params.payrollRecordId})`,
      sourceType: "EXPENSE",
      sourceId: params.expenseId,
      createdBy: params.actorId || null,
      lines: [
        {
          accountId: debitAcc.id,
          debit: amt,
          credit: 0,
          memo: accrualEntryId ? `বকেয়া বেতন পরিশোধ (${params.payrollRecordId})` : "স্টাফ বেতন",
        },
        {
          accountId: cashAcc.id,
          debit: 0,
          credit: amt,
          memo: `বেতন ভাউচার (${params.expenseId})`,
        },
      ],
    },
    db
  );
}

/**
 * 11. Collected library overdue fine:
 *    Dr Cash — General (`cash:fund-general`)
 *    Cr Library Fine Income (`4210`, `income:library_fine`)
 *    Protected by `findUnreversedGlEntryId` on `("LIBRARY_FINE", issueId)` so
 *    repeat collect calls never double-post.
 */
export async function postGlForLibraryFine(
  params: {
    madrasaId: string;
    date: string;
    issueId: string;
    amount: number;
    bookTitle?: string;
    studentName?: string;
    receiptNo?: string;
    actorId?: string | null;
  },
  dbClient?: any
): Promise<PostJournalEntryResult> {
  const poisha = toPoisha(Number(params.amount || 0));
  if (poisha <= 0) return { ok: true };

  const db = dbClient || (await createAdminClient());
  const seeded = await ensureChartOfAccountsSeeded(params.madrasaId, db);
  if (!seeded.schemaReady) return { ok: true, skippedPreMigration: true };

  const existingId = await findUnreversedGlEntryId(
    params.madrasaId,
    "LIBRARY_FINE",
    params.issueId,
    db
  );
  if (existingId) return { ok: true, entryId: existingId, alreadyPosted: true };

  const accounts = [...seeded.accounts];
  const cashAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.cashForFund("fund-general"),
      fallbackCodePrefix: "1001",
      nameBn: "ক্যাশ — সাধারণ ফান্ড",
      nameEn: "Cash — fund-general",
      accountType: "asset",
      fundId: "fund-general",
    },
    db
  );
  const fineIncAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.INCOME_LIBRARY_FINE,
      fallbackCodePrefix: "4210",
      nameBn: "লাইব্রেরি জরিমানা আয় (Library Fines)",
      nameEn: "Library Fine Income",
      accountType: "income",
      fundId: "fund-general",
    },
    db
  );

  if (!cashAcc || !fineIncAcc) {
    return { ok: false, error: "লাইব্রেরি জরিমানা বা ক্যাশ অ্যাকাউন্ট পাওয়া যায়নি।" };
  }

  const amt = fromPoisha(poisha);
  const label = [params.bookTitle, params.studentName].filter(Boolean).join(" — ");
  return postJournalEntry(
    {
      madrasaId: params.madrasaId,
      entryDate: params.date || toDhakaDateString(),
      narration: `লাইব্রেরি বিলম্ব জরিমানা আদায়${label ? ` — ${label}` : ""}${params.receiptNo ? ` (${params.receiptNo})` : ""}`,
      sourceType: "LIBRARY_FINE",
      sourceId: params.issueId,
      createdBy: params.actorId || null,
      lines: [
        {
          accountId: cashAcc.id,
          debit: amt,
          credit: 0,
          memo: params.receiptNo || `লাইব্রেরি জরিমানা (${params.issueId})`,
        },
        {
          accountId: fineIncAcc.id,
          debit: 0,
          credit: amt,
          memo: label || "লাইব্রেরি বিলম্ব জরিমানা",
        },
      ],
    },
    db
  );
}

/**
 * 12. Shop / Canteen POS Sale (দোকান বিক্রয়):
 *    Dr Cash — General (`cash:fund-general`)
 *    Cr Shop / Canteen Sales Income (`4220`, `income:shop_sale`)
 *    Protected by `findUnreversedGlEntryId` on `("SHOP_SALE", saleId)` so
 *    repeat calls never double-post.
 */
export async function postGlForShopSale(
  params: {
    madrasaId: string;
    date: string;
    saleId: string;
    amount: number;
    receiptNo?: string;
    itemSummary?: string;
    fundId?: string;
    fundName?: string;
    actorId?: string | null;
  },
  dbClient?: any
): Promise<PostJournalEntryResult> {
  const poisha = toPoisha(Number(params.amount || 0));
  if (poisha <= 0) return { ok: true };

  const db = dbClient || (await createAdminClient());
  const seeded = await ensureChartOfAccountsSeeded(params.madrasaId, db);
  if (!seeded.schemaReady) return { ok: true, skippedPreMigration: true };

  const existingId = await findUnreversedGlEntryId(
    params.madrasaId,
    "SHOP_SALE",
    params.saleId,
    db
  );
  if (existingId) return { ok: true, entryId: existingId, alreadyPosted: true };

  const accounts = [...seeded.accounts];
  const effectiveFundId = params.fundId || "fund-general";
  const effectiveFundName =
    params.fundName ||
    (effectiveFundId === "fund-general" ? "সাধারণ ফান্ড" : effectiveFundId);
  const cashAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.cashForFund(effectiveFundId),
      fallbackCodePrefix: effectiveFundId === "fund-general" ? "1001" : "1050",
      nameBn: `ক্যাশ — ${effectiveFundName}`,
      nameEn: `Cash — ${effectiveFundId}`,
      accountType: "asset",
      fundId: effectiveFundId,
    },
    db
  );
  const shopIncAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.INCOME_SHOP_SALE,
      fallbackCodePrefix: "4220",
      nameBn: "দোকান বিক্রয় আয়",
      nameEn: "Shop / Canteen Sales Income",
      accountType: "income",
      fundId: "fund-general",
    },
    db
  );

  if (!cashAcc || !shopIncAcc) {
    return { ok: false, error: "দোকান বিক্রয় আয় বা ক্যাশ অ্যাকাউন্ট পাওয়া যায়নি।" };
  }

  const amt = fromPoisha(poisha);
  const summary = params.itemSummary ? ` — ${params.itemSummary}` : "";
  return postJournalEntry(
    {
      madrasaId: params.madrasaId,
      entryDate: params.date || toDhakaDateString(),
      narration: `দোকান / ক্যান্টিন বিক্রয়${summary}${params.receiptNo ? ` (${params.receiptNo})` : ""}`,
      sourceType: "SHOP_SALE",
      sourceId: params.saleId,
      createdBy: params.actorId || null,
      lines: [
        {
          accountId: cashAcc.id,
          debit: amt,
          credit: 0,
          memo: params.receiptNo || `দোকান বিক্রয় (${params.saleId})`,
        },
        {
          accountId: shopIncAcc.id,
          debit: 0,
          credit: amt,
          memo: params.itemSummary || "দোকান / ক্যান্টিন বিক্রয় আয়",
        },
      ],
    },
    db
  );
}

/**
 * 13. Loan Management (ঋণ ব্যবস্থাপনা / কর্জে হাসানা — principal only):
 *    - LOAN_GIVEN:         Dr 1210 ঋণ প্রাপ্য (asset:loans_receivable) / Cr Cash — <fund>
 *    - LOAN_TAKEN:         Dr Cash — <fund> / Cr 2210 ঋণ দায় (liability:loans_payable)
 *    - LOAN_REPAYMENT_IN:  Dr Cash — <fund> / Cr 1210 ঋণ প্রাপ্য (asset:loans_receivable)
 *    - LOAN_REPAYMENT_OUT: Dr 2210 ঋণ দায় (liability:loans_payable) / Cr Cash — <fund>
 *    Protected by `findUnreversedGlEntryId` on `(movementType, sourceId)`.
 */
export async function postGlForLoanMovement(
  params: {
    madrasaId: string;
    date: string;
    movementType: "LOAN_GIVEN" | "LOAN_TAKEN" | "LOAN_REPAYMENT_IN" | "LOAN_REPAYMENT_OUT";
    sourceId: string;
    fundId: string;
    fundName?: string;
    amount: number;
    partyName?: string;
    receiptNo?: string;
    actorId?: string | null;
  },
  dbClient?: any
): Promise<PostJournalEntryResult> {
  const poisha = toPoisha(Number(params.amount || 0));
  if (poisha <= 0) return { ok: true };

  const db = dbClient || (await createAdminClient());
  const seeded = await ensureChartOfAccountsSeeded(params.madrasaId, db);
  if (!seeded.schemaReady) return { ok: true, skippedPreMigration: true };

  const existingId = await findUnreversedGlEntryId(
    params.madrasaId,
    params.movementType,
    params.sourceId,
    db
  );
  if (existingId) return { ok: true, entryId: existingId, alreadyPosted: true };

  const accounts = [...seeded.accounts];
  const fundId = String(params.fundId || "fund-general").trim() || "fund-general";
  const cashAcc = await resolveAccountByRef(
    params.madrasaId,
    accounts,
    {
      refKey: GL_REF_KEYS.cashForFund(fundId),
      fallbackCodePrefix: fundId === "fund-general" ? "1001" : "1090",
      nameBn: `ক্যাশ — ${params.fundName || (fundId === "fund-general" ? "সাধারণ ফান্ড" : fundId)}`,
      nameEn: `Cash — ${fundId}`,
      accountType: "asset",
      fundId,
    },
    db
  );

  const isReceivable =
    params.movementType === "LOAN_GIVEN" || params.movementType === "LOAN_REPAYMENT_IN";
  const counterAcc = isReceivable
    ? await resolveAccountByRef(
        params.madrasaId,
        accounts,
        {
          refKey: GL_REF_KEYS.ASSET_LOANS_RECEIVABLE,
          fallbackCodePrefix: "1210",
          nameBn: "ঋণ প্রাপ্য (Loans Receivable)",
          nameEn: "Loans Receivable",
          accountType: "asset",
          fundId: null,
        },
        db
      )
    : await resolveAccountByRef(
        params.madrasaId,
        accounts,
        {
          refKey: GL_REF_KEYS.LIABILITY_LOANS_PAYABLE,
          fallbackCodePrefix: "2210",
          nameBn: "ঋণ দায় (Loans Payable)",
          nameEn: "Loans Payable",
          accountType: "liability",
          fundId: null,
        },
        db
      );

  if (!cashAcc || !counterAcc) {
    return { ok: false, error: "ঋণ বা ক্যাশ অ্যাকাউন্ট পাওয়া যায়নি।" };
  }

  const amt = fromPoisha(poisha);
  const partyLabel = params.partyName ? ` — ${params.partyName}` : "";
  const refSuffix = params.receiptNo ? ` (${params.receiptNo})` : "";

  const narrationMap: Record<typeof params.movementType, string> = {
    LOAN_GIVEN: `ঋণ প্রদান${partyLabel}${refSuffix}`,
    LOAN_TAKEN: `ঋণ গ্রহণ${partyLabel}${refSuffix}`,
    LOAN_REPAYMENT_IN: `প্রদত্ত ঋণ আদায়${partyLabel}${refSuffix}`,
    LOAN_REPAYMENT_OUT: `গৃহীত ঋণ পরিশোধ${partyLabel}${refSuffix}`,
  };

  const cashIsDebit =
    params.movementType === "LOAN_TAKEN" || params.movementType === "LOAN_REPAYMENT_IN";

  return postJournalEntry(
    {
      madrasaId: params.madrasaId,
      entryDate: params.date || toDhakaDateString(),
      narration: narrationMap[params.movementType],
      sourceType: params.movementType,
      sourceId: params.sourceId,
      createdBy: params.actorId || null,
      lines: cashIsDebit
        ? [
            {
              accountId: cashAcc.id,
              debit: amt,
              credit: 0,
              memo: params.receiptNo || narrationMap[params.movementType],
            },
            {
              accountId: counterAcc.id,
              debit: 0,
              credit: amt,
              memo: params.partyName || narrationMap[params.movementType],
            },
          ]
        : [
            {
              accountId: counterAcc.id,
              debit: amt,
              credit: 0,
              memo: params.partyName || narrationMap[params.movementType],
            },
            {
              accountId: cashAcc.id,
              debit: 0,
              credit: amt,
              memo: params.receiptNo || narrationMap[params.movementType],
            },
          ],
    },
    db
  );
}

// ============================================================================
// OPENING BALANCES (IDEMPOTENT ONE-TIME ACTIVATION)
// ============================================================================

export async function postOpeningBalanceJournal(
  params: {
    madrasaId: string;
    asOfDate: string;
    totalDue: number;
    fundNets: Array<{ fundId: string; fundName?: string; netBalance: number }>;
    funds?: FundItem[];
    feeTypes?: FeeType[];
    expenseHeads?: Array<{ name: string }>;
    actorId?: string | null;
    actorEmail?: string | null;
  },
  dbClient?: any,
  auditWriter: (input: AuditEventInput) => Promise<unknown> = logAuditEvent
): Promise<
  PostJournalEntryResult & { alreadyInitialized?: boolean }
> {
  const db = dbClient || (await createAdminClient());
  const seeded = await ensureChartOfAccountsSeeded(params.madrasaId, db, {
    funds: params.funds,
    feeTypes: params.feeTypes,
    expenseHeads: params.expenseHeads,
  });
  if (!seeded.schemaReady) {
    return {
      ok: false,
      skippedPreMigration: true,
      error: "ডাবল-এন্ট্রি সেটআপ বাকি আছে। প্রথমে supabase_round14_double_entry_gl_migration.sql রান করুন।",
    };
  }

  // Idempotency: at most ONE opening journal per madrasa
  const { data: existingOpening } = await db
    .from("gl_journal_entries")
    .select("id")
    .eq("madrasa_id", params.madrasaId)
    .eq("source_type", "OPENING")
    .maybeSingle();

  if (existingOpening?.id) {
    return {
      ok: true,
      entryId: String(existingOpening.id),
      alreadyInitialized: true,
    };
  }

  const { lines, missingAccounts } = buildOpeningBalanceLines({
    accounts: seeded.accounts,
    totalDue: params.totalDue,
    fundNets: params.fundNets,
  });

  if (missingAccounts.length > 0) {
    return {
      ok: false,
      error: `প্রারম্ভিক স্থিতির জন্য অ্যাকাউন্ট পাওয়া যায়নি: ${missingAccounts.join(", ")}`,
    };
  }

  if (lines.length === 0) {
    return {
      ok: false,
      error: "বর্তমান বইয়ে কোনো অ-শূন্য ফান্ড স্থিতি বা বকেয়া নেই।",
    };
  }

  const posted = await postJournalEntry(
    {
      madrasaId: params.madrasaId,
      entryDate: params.asOfDate || toDhakaDateString(),
      narration: `প্রারম্ভিক স্থিতি (Opening Balances) — ${params.asOfDate}`,
      sourceType: "OPENING",
      sourceId: `opening:${params.madrasaId}`,
      createdBy: params.actorId || null,
      lines,
    },
    db
  );

  if (posted.ok && posted.entryId) {
    await auditWriter({
      madrasaId: params.madrasaId,
      actorId: params.actorId || null,
      actorEmail: params.actorEmail || null,
      module: "finance",
      action: "GL_OPENING_BALANCES_POSTED",
      entityType: "gl_journal_entry",
      entityId: posted.entryId,
      entityLabel: `OPENING-${params.asOfDate}`,
      summary: `ডাবল-এন্ট্রি জেনারেল লেজারের প্রারম্ভিক স্থিতি (${params.asOfDate}) পোস্ট করা হয়েছে (বকেয়া ৳${params.totalDue})।`,
      newValue: {
        entry_id: posted.entryId,
        as_of_date: params.asOfDate,
        total_due: params.totalDue,
        fund_nets: params.fundNets,
      },
      severity: "INFO",
    });
  }

  return posted;
}

// ============================================================================
// READERS FOR COA, GENERAL LEDGER & TRIAL BALANCE (STRICTLY TENANT-SCOPED)
// ============================================================================

export async function getGlOverviewStatus(
  madrasaId: string,
  dbClient?: any
): Promise<{
  schemaReady: boolean;
  openingPosted: boolean;
  openingDate: string | null;
  journalCount: number;
}> {
  const db = dbClient || (await createAdminClient());
  const ready = await checkGlSchemaReady(db);
  if (!ready) {
    return { schemaReady: false, openingPosted: false, openingDate: null, journalCount: 0 };
  }

  const { data: entries } = await db
    .from("gl_journal_entries")
    .select("id, source_type, entry_date")
    .eq("madrasa_id", madrasaId);

  const list = Array.isArray(entries) ? entries : [];
  const opening = list.find((e: any) => e.source_type === "OPENING");

  return {
    schemaReady: true,
    openingPosted: Boolean(opening),
    openingDate: opening?.entry_date || null,
    journalCount: list.length,
  };
}

export async function getGlTrialBalance(
  madrasaId: string,
  dbClient?: any,
  seedContext?: {
    funds?: FundItem[];
    feeTypes?: FeeType[];
    expenseHeads?: Array<{ name: string }>;
  }
): Promise<{ schemaReady: boolean; report: GlTrialBalanceReport }> {
  const db = dbClient || (await createAdminClient());
  const seeded = await ensureChartOfAccountsSeeded(madrasaId, db, seedContext);
  if (!seeded.schemaReady) {
    return {
      schemaReady: false,
      report: { rows: [], totalDebit: 0, totalCredit: 0, isBalanced: true, difference: 0 },
    };
  }

  const { data: lines, error } = await db
    .from("gl_journal_lines")
    .select("*")
    .eq("madrasa_id", madrasaId);

  if (error) {
    if (isMissingGlSchemaError(error)) {
      return {
        schemaReady: false,
        report: { rows: [], totalDebit: 0, totalCredit: 0, isBalanced: true, difference: 0 },
      };
    }
    throw new Error(`ট্রায়াল ব্যালেন্স পড়া যায়নি: ${error.message}`);
  }

  return {
    schemaReady: true,
    report: computeTrialBalance(seeded.accounts, Array.isArray(lines) ? lines : []),
  };
}

export async function getGlAccountLedger(
  madrasaId: string,
  accountId: string,
  dbClient?: any,
  searchQuery?: string
): Promise<{
  schemaReady: boolean;
  accounts: GlAccount[];
  selectedAccount: GlAccount | null;
  rows: GlAccountLedgerRow[];
  recentEntries: GlJournalEntry[];
  reversedEntryIds: Set<string>;
}> {
  const db = dbClient || (await createAdminClient());
  const seeded = await ensureChartOfAccountsSeeded(madrasaId, db);
  if (!seeded.schemaReady) {
    return {
      schemaReady: false,
      accounts: [],
      selectedAccount: null,
      rows: [],
      recentEntries: [],
      reversedEntryIds: new Set(),
    };
  }

  const [entriesRes, linesRes] = await Promise.all([
    db
      .from("gl_journal_entries")
      .select("*")
      .eq("madrasa_id", madrasaId)
      .order("entry_date", { ascending: false }),
    db.from("gl_journal_lines").select("*").eq("madrasa_id", madrasaId),
  ]);

  const entries: GlJournalEntry[] = Array.isArray(entriesRes.data) ? entriesRes.data : [];
  const lines: GlJournalLine[] = Array.isArray(linesRes.data) ? linesRes.data : [];
  const reversedEntryIds = new Set(
    entries.map((e) => e.reversal_of).filter((id): id is string => Boolean(id))
  );

  const selectedAccount =
    seeded.accounts.find((a) => a.id === accountId) || seeded.accounts[0] || null;
  const allRows = selectedAccount
    ? computeAccountLedger(selectedAccount, entries, lines)
    : [];

  const q = String(searchQuery || "").trim().toLowerCase();
  const rows = q
    ? allRows.filter((r) =>
        [r.narration, r.lineMemo, r.sourceType, r.entryDate]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      )
    : allRows;

  const filteredEntries = q
    ? entries.filter((e) =>
        [e.narration, e.source_id, e.source_type, e.entry_date]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      )
    : entries;

  return {
    schemaReady: true,
    accounts: seeded.accounts,
    selectedAccount,
    rows,
    recentEntries: filteredEntries.slice(0, 30),
    reversedEntryIds,
  };
}
