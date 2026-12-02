import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  GL_REF_KEYS,
  buildDefaultChartOfAccountsSeed,
  validateBalancedLines,
} from "@/lib/finance/double-entry";
import {
  getGlAccountLedger,
  getGlOverviewStatus,
  getGlTrialBalance,
  postGlForBazarExpense,
  postGlForDonation,
  postGlForExpense,
  postGlForFeeCharges,
  postGlForFeePayment,
  postGlForFundTransfer,
  postJournalEntry,
  postOpeningBalanceJournal,
  reverseGlForSource,
  reverseJournalEntry,
} from "@/lib/finance/double-entry-server";
import { shouldEnforceStepUp } from "@/lib/permissions-server";
import type { AuditEventInput } from "@/lib/audit-log";

type GlFakeState = {
  gl_accounts: Array<Record<string, any>>;
  gl_journal_entries: Array<Record<string, any>>;
  gl_journal_lines: Array<Record<string, any>>;
  simulateMissingGlTables?: boolean;
};

function createGlFakeDb(state: GlFakeState) {
  let seq = 1;

  function queryTable(table: keyof Omit<GlFakeState, "simulateMissingGlTables">) {
    const filters: Array<(row: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingDelete = false;
    let limitCount: number | null = null;

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      if (state.simulateMissingGlTables) {
        return {
          data: null,
          error: {
            code: "42P01",
            message: `relation "public.${String(table)}" does not exist`,
          },
        };
      }

      const rows = state[table];

      if (pendingInsert) {
        const items = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        const inserted: Array<Record<string, any>> = [];
        for (const item of items) {
          const row = {
            id: item.id || `${String(table)}-${seq++}`,
            created_at: new Date(Date.now() + seq).toISOString(),
            ...item,
          };
          rows.push(row);
          inserted.push(row);
        }
        if (mode === "single" || mode === "maybeSingle") {
          return { data: inserted[0] ?? null, error: null };
        }
        return { data: inserted, error: null };
      }

      const matched = rows.filter((r) => filters.every((fn) => fn(r)));

      if (pendingDelete) {
        for (let i = rows.length - 1; i >= 0; i--) {
          if (filters.every((fn) => fn(rows[i]))) {
            rows.splice(i, 1);
          }
        }
        return { data: matched, error: null };
      }

      const sliced = limitCount !== null ? matched.slice(0, limitCount) : matched;
      if (mode === "single" || mode === "maybeSingle") {
        return { data: sliced[0] ?? null, error: null };
      }
      return { data: sliced, error: null };
    };

    const builder: any = {
      select: () => builder,
      insert: (payload: any) => {
        pendingInsert = payload;
        return builder;
      },
      delete: () => {
        pendingDelete = true;
        return builder;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      order: () => builder,
      limit: (n: number) => {
        limitCount = n;
        return builder;
      },
      single: () => run("single"),
      maybeSingle: () => run("maybeSingle"),
      then: (resolve: any, reject: any) => run("many").then(resolve, reject),
    };
    return builder;
  }

  return {
    from(table: string) {
      return queryTable(table as keyof Omit<GlFakeState, "simulateMissingGlTables">);
    },
  };
}

function makeEmptyGlState(): GlFakeState {
  return {
    gl_accounts: [],
    gl_journal_entries: [],
    gl_journal_lines: [],
  };
}

describe("FOLLOWUP29 — Formal Double-Entry Accounting (Phase 1: COA + GL + Trial Balance)", () => {
  it("1. reconciles opening balances on real test-tenant figures (dues 19,400; General -11,700, Lillah -1,000, Zakat +10,000) with ΣDr == ΣCr", async () => {
    const state = makeEmptyGlState();
    const db = createGlFakeDb(state);
    const audits: AuditEventInput[] = [];

    // Real test-tenant books:
    // charges 25,200 | collections 5,800 | dues 19,400
    // expenses 23,500 | donations 15,000 | total income 20,800 (net -2,700)
    // fund nets: General -11,700, Lillah -1,000, Zakat +10,000 (sum = -2,700)
    const openingRes = await postOpeningBalanceJournal(
      {
        madrasaId: "madrasa-muse-test",
        asOfDate: "2026-12-02",
        totalDue: 19400,
        fundNets: [
          { fundId: "fund-general", fundName: "সাধারণ ফান্ড", netBalance: -11700 },
          { fundId: "fund-lillah", fundName: "লিল্লাহ বোর্ডিং ফান্ড", netBalance: -1000 },
          { fundId: "fund-zakat", fundName: "যাকাত ফান্ড", netBalance: 10000 },
        ],
        actorId: "admin-1",
        actorEmail: "muse@test.com",
      },
      db,
      async (e) => {
        audits.push(e);
      }
    );

    expect(openingRes.ok).toBe(true);
    expect(openingRes.entryId).toBeTruthy();
    expect(audits).toHaveLength(1);
    expect(audits[0].action).toBe("GL_OPENING_BALANCES_POSTED");

    // Idempotent second activation does not duplicate the opening journal
    const secondTry = await postOpeningBalanceJournal(
      {
        madrasaId: "madrasa-muse-test",
        asOfDate: "2026-12-02",
        totalDue: 19400,
        fundNets: [
          { fundId: "fund-general", netBalance: -11700 },
          { fundId: "fund-lillah", netBalance: -1000 },
          { fundId: "fund-zakat", netBalance: 10000 },
        ],
      },
      db
    );
    expect(secondTry.ok).toBe(true);
    expect(secondTry.alreadyInitialized).toBe(true);
    expect(state.gl_journal_entries).toHaveLength(1);

    const { report } = await getGlTrialBalance("madrasa-muse-test", db);
    expect(report.isBalanced).toBe(true);
    expect(report.totalDebit).toBe(report.totalCredit);
    expect(report.totalDebit).toBe(42100); // 10,000 + 11,700 + 1,000 + 19,400

    const byRef = new Map(report.rows.map((r) => [r.account.ref_key, r]));

    // GL Fee Receivables == 19,400
    expect(byRef.get(GL_REF_KEYS.FEE_RECEIVABLES)?.signedBalance).toBe(19400);

    // Per-fund GL Cash nets == General -11,700, Lillah -1,000, Zakat +10,000
    expect(byRef.get(GL_REF_KEYS.cashForFund("fund-general"))?.signedBalance).toBe(-11700);
    expect(byRef.get(GL_REF_KEYS.cashForFund("fund-lillah"))?.signedBalance).toBe(-1000);
    expect(byRef.get(GL_REF_KEYS.cashForFund("fund-zakat"))?.signedBalance).toBe(10000);

    // Income & Expense accounts start at 0 at activation
    const incExpNonZero = report.rows.filter(
      (r) =>
        (r.account.account_type === "income" || r.account.account_type === "expense") &&
        r.signedBalance !== 0
    );
    expect(incExpNonZero).toHaveLength(0);
  });

  it("2. rejects unbalanced or malformed journal entries before touching the database", async () => {
    const state = makeEmptyGlState();
    const db = createGlFakeDb(state);

    const check = validateBalancedLines([
      { accountId: "acc-1", debit: 1000, credit: 0 },
      { accountId: "acc-2", debit: 0, credit: 900 },
    ]);
    expect(check.ok).toBe(false);

    const res = await postJournalEntry(
      {
        madrasaId: "madrasa-a",
        entryDate: "2026-12-02",
        narration: "Unbalanced test",
        sourceType: "MANUAL",
        lines: [
          { accountId: "acc-1", debit: 500, credit: 0 },
          { accountId: "acc-2", debit: 0, credit: 499.99 },
        ],
      },
      db
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain("মেলেনি");
    expect(state.gl_journal_entries).toHaveLength(0);
    expect(state.gl_journal_lines).toHaveLength(0);
  });

  it("3. posts balanced lines for every Phase-1 event and keeps per-fund nets, receivables & trial balance reconciled", async () => {
    const state = makeEmptyGlState();
    const db = createGlFakeDb(state);
    const tenant = "madrasa-muse-test";

    // Start from the real test-tenant opening balances
    await postOpeningBalanceJournal(
      {
        madrasaId: tenant,
        asOfDate: "2026-12-02",
        totalDue: 19400,
        fundNets: [
          { fundId: "fund-general", netBalance: -11700 },
          { fundId: "fund-lillah", netBalance: -1000 },
          { fundId: "fund-zakat", netBalance: 10000 },
        ],
      },
      db
    );

    // Event 1: Fee charge generated (+2,000 monthly tuition) -> Receivables 21,400
    const r1 = await postGlForFeeCharges(
      {
        madrasaId: tenant,
        date: "2026-12-02",
        billingPeriod: "2026-12",
        bills: [
          {
            fee_type_id: "ft_monthly",
            fee_type_name: "মাসিক বেতন",
            fund_id: "fund-general",
            payable_amount: 2000,
          },
        ],
      },
      db
    );
    expect(r1.ok).toBe(true);

    // Event 2: Fee payment collected (1,500 into General) -> Receivables 19,900, General Cash -10,200
    const r2 = await postGlForFeePayment(
      {
        madrasaId: tenant,
        date: "2026-12-02",
        paymentId: "pay-1",
        receiptNo: "MR-101",
        studentName: "তালেবুল ইলম",
        totalAmount: 1500,
        fallbackFundId: "fund-general",
        allocations: [{ fund_id: "fund-general", allocated_amount: 1500 }],
      },
      db
    );
    expect(r2.ok).toBe(true);

    // Event 3: Expense recorded (800 from General) -> General Cash -11,000
    const r3 = await postGlForExpense(
      {
        madrasaId: tenant,
        date: "2026-12-02",
        expenseId: "exp-1",
        voucherNo: "V-101",
        category: "বিদ্যুৎ বিল",
        fundId: "fund-general",
        amount: 800,
      },
      db
    );
    expect(r3.ok).toBe(true);

    // Event 4: Donation received (3,000 into Zakat) -> Zakat Cash +13,000
    const r4 = await postGlForDonation(
      {
        madrasaId: tenant,
        date: "2026-12-02",
        donationId: "don-1",
        receiptNo: "ZR-101",
        fundId: "fund-zakat",
        amount: 3000,
        donorLabel: "হাজী সাহেব",
      },
      db
    );
    expect(r4.ok).toBe(true);

    // Event 5: Fund transfer (2,000 Zakat -> Lillah) -> Zakat Cash +11,000, Lillah Cash +1,000
    const r5 = await postGlForFundTransfer(
      {
        madrasaId: tenant,
        date: "2026-12-02",
        journalId: "jv-1",
        fromFundId: "fund-zakat",
        toFundId: "fund-lillah",
        amount: 2000,
        reason: "লিল্লাহ বোর্ডিং সহায়তা",
      },
      db
    );
    expect(r5.ok).toBe(true);

    // Event 6: Boarding bazar expense (500 from Lillah) -> Lillah Cash +500
    const r6 = await postGlForBazarExpense(
      {
        madrasaId: tenant,
        date: "2026-12-02",
        bazarId: "baz-1",
        fundId: "fund-lillah",
        amount: 500,
        buyerName: "বাবুর্চি",
      },
      db
    );
    expect(r6.ok).toBe(true);

    const { report } = await getGlTrialBalance(tenant, db);
    expect(report.isBalanced).toBe(true);
    expect(report.totalDebit).toBe(report.totalCredit);

    const byRef = new Map(report.rows.map((r) => [r.account.ref_key, r]));
    expect(byRef.get(GL_REF_KEYS.FEE_RECEIVABLES)?.signedBalance).toBe(19900);
    expect(byRef.get(GL_REF_KEYS.cashForFund("fund-general"))?.signedBalance).toBe(-11000);
    expect(byRef.get(GL_REF_KEYS.cashForFund("fund-lillah"))?.signedBalance).toBe(500);
    expect(byRef.get(GL_REF_KEYS.cashForFund("fund-zakat"))?.signedBalance).toBe(11000);
    expect(byRef.get(GL_REF_KEYS.feeIncomeForType("ft_monthly"))?.signedBalance).toBe(2000);
    expect(byRef.get(GL_REF_KEYS.donationIncomeForFund("fund-zakat"))?.signedBalance).toBe(3000);
    expect(byRef.get(GL_REF_KEYS.EXPENSE_BAZAR)?.signedBalance).toBe(500);
  });

  it("4. immutable reversal restores pre-entry balances and blocks double reversal", async () => {
    const state = makeEmptyGlState();
    const db = createGlFakeDb(state);
    const tenant = "madrasa-rev";

    const exp = await postGlForExpense(
      {
        madrasaId: tenant,
        date: "2026-12-02",
        expenseId: "exp-mistake",
        voucherNo: "V-999",
        category: "স্টেশনারি",
        fundId: "fund-general",
        amount: 1200,
      },
      db
    );
    expect(exp.ok).toBe(true);

    const beforeRev = await getGlTrialBalance(tenant, db);
    const genCashBefore = beforeRev.report.rows.find(
      (r) => r.account.ref_key === GL_REF_KEYS.cashForFund("fund-general")
    );
    expect(genCashBefore?.signedBalance).toBe(-1200);

    // Reverse the mistaken expense
    const rev = await reverseJournalEntry(
      {
        madrasaId: tenant,
        originalEntryId: exp.entryId!,
        reason: "ভুল অঙ্ক",
        actorId: "admin-1",
      },
      db
    );
    expect(rev.ok).toBe(true);

    // Both original and reversal entries remain visible in the ledger
    expect(state.gl_journal_entries).toHaveLength(2);
    const afterRev = await getGlTrialBalance(tenant, db);
    expect(afterRev.report.isBalanced).toBe(true);
    const genCashAfter = afterRev.report.rows.find(
      (r) => r.account.ref_key === GL_REF_KEYS.cashForFund("fund-general")
    );
    expect(genCashAfter?.signedBalance).toBe(0);

    // Double reversal is rejected
    const secondRev = await reverseJournalEntry(
      {
        madrasaId: tenant,
        originalEntryId: exp.entryId!,
      },
      db
    );
    expect(secondRev.ok).toBe(false);
    expect(secondRev.error).toContain("ইতিমধ্যেই রিভার্স");
  });

  it("5. enforces strict tenant isolation across Trial Balance and General Ledger views", async () => {
    const state = makeEmptyGlState();
    const db = createGlFakeDb(state);

    await postGlForDonation(
      {
        madrasaId: "madrasa-alpha",
        date: "2026-12-02",
        donationId: "don-alpha",
        fundId: "fund-zakat",
        amount: 5000,
      },
      db
    );
    await postGlForDonation(
      {
        madrasaId: "madrasa-beta",
        date: "2026-12-02",
        donationId: "don-beta",
        fundId: "fund-zakat",
        amount: 99000,
      },
      db
    );

    const alphaTb = await getGlTrialBalance("madrasa-alpha", db);
    const alphaZakatCash = alphaTb.report.rows.find(
      (r) => r.account.ref_key === GL_REF_KEYS.cashForFund("fund-zakat")
    )!;
    expect(alphaZakatCash.signedBalance).toBe(5000);

    const alphaLedger = await getGlAccountLedger(
      "madrasa-alpha",
      alphaZakatCash.account.id,
      db
    );
    expect(alphaLedger.rows).toHaveLength(1);
    expect(alphaLedger.rows[0].debit).toBe(5000);
    expect(alphaLedger.recentEntries.every((e) => e.madrasa_id === "madrasa-alpha")).toBe(true);
  });

  it("6. is pre-migration safe (no-op when Round 14 GL tables are absent) and ships distinct Boarding accounts + plain-DDL Round 14 SQL", async () => {
    const state = makeEmptyGlState();
    state.simulateMissingGlTables = true;
    const db = createGlFakeDb(state);

    const status = await getGlOverviewStatus("madrasa-pre", db);
    expect(status.schemaReady).toBe(false);

    // Every money event returns ok + skippedPreMigration so existing flows work identically
    const expPre = await postGlForExpense(
      {
        madrasaId: "madrasa-pre",
        date: "2026-12-02",
        expenseId: "exp-pre",
        category: "সাধারণ ব্যয়",
        fundId: "fund-general",
        amount: 500,
      },
      db
    );
    expect(expPre.ok).toBe(true);
    expect(expPre.skippedPreMigration).toBe(true);

    // COA seed contains distinct Boarding fund & income accounts (separate from Lillah)
    const seed = buildDefaultChartOfAccountsSeed({ madrasaId: "madrasa-pre" });
    expect(seed.some((a) => a.ref_key === GL_REF_KEYS.cashForFund("fund-boarding"))).toBe(true);
    expect(seed.some((a) => a.ref_key === GL_REF_KEYS.fundBalanceForFund("fund-boarding"))).toBe(true);
    expect(seed.some((a) => a.ref_key === GL_REF_KEYS.feeIncomeForType("ft_hostel"))).toBe(true);

    // Round 14 SQL file is plain idempotent DDL with no functions
    const sqlPath = path.resolve(
      process.cwd(),
      "supabase_round14_double_entry_gl_migration.sql"
    );
    const sql = fs.readFileSync(sqlPath, "utf8");
    const nonComment = sql
      .split("\n")
      .filter((l) => !l.trim().startsWith("--"))
      .join("\n");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.gl_accounts");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.gl_journal_entries");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.gl_journal_lines");
    expect(nonComment).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION/i);
    expect(nonComment).not.toMatch(/SECURITY\s+DEFINER/i);
  });

  it("7. FOLLOWUP30: pins deleteExpense Step-Up/modal root cause and verifies GL auto-reversal on void (including already-reversed idempotency & pre-migration)", async () => {
    // (a) Pin the exact root cause: passing two CRITICAL permissions ["finance.delete", "finance.edit"]
    // triggered automatic Step-Up 2FA rejection; aligning with updateExpense/voidFeePayment
    // (["finance.delete", "fee.edit"]) completes without an unhandled Step-Up wall.
    expect(
      shouldEnforceStepUp({ permissions: ["finance.delete", "finance.edit"] }, true)
    ).toBe(true);
    expect(
      shouldEnforceStepUp({ permissions: ["finance.delete", "fee.edit"] }, true)
    ).toBe(false);

    const accountingSrc = fs.readFileSync(
      path.resolve(process.cwd(), "app/actions/accounting.ts"),
      "utf8"
    );
    expect(accountingSrc).toContain('permissions: ["finance.delete", "fee.edit"]');
    expect(accountingSrc).toContain("reverseGlForSource");

    const expensesClientSrc = fs.readFileSync(
      path.resolve(process.cwd(), "app/dashboard/accounting/expenses/ExpensesClient.tsx"),
      "utf8"
    );
    expect(expensesClientSrc).not.toContain("startDeleteTransition");
    expect(expensesClientSrc).toContain("{deleteError && (");

    // (b) Voiding an expense with a GL entry posts EXACTLY ONE reversal and restores balances
    const state = makeEmptyGlState();
    const db = createGlFakeDb(state);
    const tenant = "madrasa-void-test";

    const expPost = await postGlForExpense(
      {
        madrasaId: tenant,
        date: "2026-12-02",
        expenseId: "exp-100",
        voucherNo: "EXP-2612-001",
        category: "GL যাচাই",
        fundId: "fund-general",
        amount: 100,
      },
      db
    );
    expect(expPost.ok).toBe(true);
    expect(state.gl_journal_entries).toHaveLength(1);

    const autoRev = await reverseGlForSource(
      {
        madrasaId: tenant,
        sourceType: "EXPENSE",
        sourceId: "exp-100",
        reason: "ভুল এন্ট্রি বাতিল",
        actorId: "admin-1",
      },
      db
    );
    expect(autoRev.ok).toBe(true);
    expect(autoRev.alreadyReversed).toBeUndefined();
    expect(state.gl_journal_entries).toHaveLength(2);

    const tbAfterAutoRev = await getGlTrialBalance(tenant, db);
    expect(tbAfterAutoRev.report.isBalanced).toBe(true);
    const genCash = tbAfterAutoRev.report.rows.find(
      (r) => r.account.ref_key === GL_REF_KEYS.cashForFund("fund-general")
    );
    expect(genCash?.signedBalance).toBe(0);

    // (c) Idempotency (live EXP-2612-001 cleanup scenario): voiding an expense whose GL entry
    // was ALREADY reversed manually posts ZERO additional reversals and succeeds cleanly
    const secondAutoRev = await reverseGlForSource(
      {
        madrasaId: tenant,
        sourceType: "EXPENSE",
        sourceId: "exp-100",
        reason: "ভুল এন্ট্রি বাতিল",
        actorId: "admin-1",
      },
      db
    );
    expect(secondAutoRev.ok).toBe(true);
    expect(secondAutoRev.alreadyReversed).toBe(true);
    expect(state.gl_journal_entries).toHaveLength(2);

    // (d) Pre-migration safety: voiding with GL tables absent returns ok + skippedPreMigration
    const preState = makeEmptyGlState();
    preState.simulateMissingGlTables = true;
    const preRev = await reverseGlForSource(
      {
        madrasaId: tenant,
        sourceType: "EXPENSE",
        sourceId: "exp-pre-1",
        reason: "ভুল এন্ট্রি বাতিল",
      },
      createGlFakeDb(preState)
    );
    expect(preRev.ok).toBe(true);
    expect(preRev.skippedPreMigration).toBe(true);
  });
});
