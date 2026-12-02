import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  GL_REF_KEYS,
  buildDefaultChartOfAccountsSeed,
} from "@/lib/finance/double-entry";
import {
  getGlTrialBalance,
  postGlForDonation,
  postGlForExpense,
  postGlForFeePayment,
  postGlForFundTransfer,
  postGlForJournalAdjustment,
  postGlForJournalOpening,
  postGlForSalaryAccrual,
  postGlForSalaryPayment,
  reverseGlForSource,
} from "@/lib/finance/double-entry-server";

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
    let orderCol: string | null = null;
    let orderAsc = true;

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

      let matched = rows.filter((r) => filters.every((fn) => fn(r)));
      if (orderCol) {
        const col = orderCol;
        matched = [...matched].sort((a, b) => {
          const av = String(a[col] ?? "");
          const bv = String(b[col] ?? "");
          return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }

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
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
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
    rpc: vi.fn(async () => ({ data: null, error: null })),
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

const adminDbHolder: { current: ReturnType<typeof createGlFakeDb> | null } = {
  current: null,
};

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(async () => adminDbHolder.current),
}));

describe("FOLLOWUP31 — Double-Entry Phase 2 (Fundraising, Gateway, Payroll, Non-TRANSFER Journals)", () => {
  beforeEach(() => {
    adminDbHolder.current = null;
  });

  it("1. seeds the 3 new Phase-2 system accounts idempotently (2010 Salary Payable, 4290 Adjustment Income, 5290 Adjustment Expense)", () => {
    const seed = buildDefaultChartOfAccountsSeed({ madrasaId: "m-p2" });
    const byRef = new Map(seed.map((s) => [s.ref_key, s]));

    expect(byRef.get(GL_REF_KEYS.LIABILITY_SALARY_PAYABLE)).toMatchObject({
      code: "2010",
      account_type: "liability",
      is_system: true,
    });
    expect(byRef.get(GL_REF_KEYS.INCOME_ADJUSTMENT)).toMatchObject({
      code: "4290",
      account_type: "income",
      is_system: true,
    });
    expect(byRef.get(GL_REF_KEYS.EXPENSE_ADJUSTMENT)).toMatchObject({
      code: "5290",
      account_type: "expense",
      is_system: true,
    });
  });

  it("2. posts mahfil surplus & deficit settlements via postCollection ONCE (no double-post when origin + mirror both exercise) and reverses idempotently on void", async () => {
    const state = makeEmptyGlState();
    const db = createGlFakeDb(state);
    adminDbHolder.current = db;

    const { postCollection } = await import("@/lib/finance/funds");

    // 2a. Mahfil surplus deposit -> Dr Cash—fund-general / Cr Donation Income—fund-general
    const surplusRecordId = "11111111-1111-4111-8111-111111111111";
    await postCollection("m-p2", { mahfils: [] }, { mahfils: [] }, "donation", {
      id: surplusRecordId,
      fund_id: "fund-general",
      fund_name: "সাধারণ ফান্ড",
      amount: 12000,
      date: "2026-12-02",
      receipt_no: "MHF-SUR-001",
      notes: "মাহফিল উদ্বৃত্ত জমা",
      tender: { operator: "u-1", method: "Cash" },
    });

    // Simulate a mirrored donation hook also trying to post the same accounting_record_id
    const mirrorDup = await postGlForDonation(
      {
        madrasaId: "m-p2",
        date: "2026-12-02",
        donationId: surplusRecordId,
        receiptNo: "MHF-SUR-001",
        fundId: "fund-general",
        amount: 12000,
      },
      db
    );
    expect(mirrorDup.ok).toBe(true);
    expect(mirrorDup.alreadyPosted).toBe(true);
    expect(
      state.gl_journal_entries.filter(
        (e) => e.source_type === "DONATION" && e.source_id === surplusRecordId
      )
    ).toHaveLength(1);

    // 2b. Mahfil deficit cover -> Dr Expense—মাহফিল ঘাটতি সমন্বয় / Cr Cash—fund-general
    const deficitRecordId = "22222222-2222-4222-8222-222222222222";
    await postCollection("m-p2", { mahfils: [] }, { mahfils: [] }, "mahfil_deficit", {
      id: deficitRecordId,
      fund_id: "fund-general",
      fund_name: "সাধারণ ফান্ড",
      amount: 4500,
      date: "2026-12-02",
      receipt_no: "MHF-DEF-001",
      notes: "মাহফিল ঘাটতি পূরণ",
      tender: { operator: "u-1", method: "Cash" },
    });

    // Simulate a mirrored expense hook also trying to post the same accounting_record_id
    const deficitDup = await postGlForExpense(
      {
        madrasaId: "m-p2",
        date: "2026-12-02",
        expenseId: deficitRecordId,
        voucherNo: "MHF-DEF-001",
        category: "মাহফিল ঘাটতি সমন্বয়",
        fundId: "fund-general",
        amount: 4500,
      },
      db
    );
    expect(deficitDup.ok).toBe(true);
    expect(deficitDup.alreadyPosted).toBe(true);
    expect(
      state.gl_journal_entries.filter(
        (e) => e.source_type === "EXPENSE" && e.source_id === deficitRecordId
      )
    ).toHaveLength(1);

    let tb = await getGlTrialBalance("m-p2", db);
    expect(tb.report.isBalanced).toBe(true);
    const cashRow = tb.report.rows.find(
      (r) => r.account.ref_key === GL_REF_KEYS.cashForFund("fund-general")
    );
    expect(cashRow?.signedBalance).toBe(7500); // +12,000 - 4,500

    // 2c. Void mahfil surplus via postCollection("void_surplus") -> reverses ONCE
    await postCollection("m-p2", { mahfils: [] }, { mahfils: [] }, "void_surplus", {
      id: surplusRecordId,
      fund_id: "fund-general",
      fund_name: "সাধারণ ফান্ড",
      amount: 12000,
      date: "2026-12-02",
      receipt_no: "MHF-SUR-001",
      notes: "মাহফিল সমন্বয় বাতিল",
    });
    // Repeat void -> idempotent, still 1 reversal
    const repeatRev = await reverseGlForSource(
      { madrasaId: "m-p2", sourceType: "DONATION", sourceId: surplusRecordId },
      db
    );
    expect(repeatRev.ok).toBe(true);
    expect(repeatRev.alreadyReversed).toBe(true);

    tb = await getGlTrialBalance("m-p2", db);
    expect(tb.report.isBalanced).toBe(true);
    const cashAfterVoid = tb.report.rows.find(
      (r) => r.account.ref_key === GL_REF_KEYS.cashForFund("fund-general")
    );
    expect(cashAfterVoid?.signedBalance).toBe(-4500);
  });

  it("3. posts mirrored fundraising flows (donation box, donor subscription, Qurbani leather sale + transport) ONCE with zero double-counting", async () => {
    const state = makeEmptyGlState();
    const db = createGlFakeDb(state);
    adminDbHolder.current = db;

    const { postCollection } = await import("@/lib/finance/funds");

    // 3a. Donation box collection via postCollection + duplicate mirror call -> 1 GL entry
    const boxVoucherId = "33333333-3333-4333-8333-333333333333";
    await postCollection("m-p2", { donation_box_logs: [] }, { donation_box_logs: [] }, "donation", {
      id: boxVoucherId,
      fund_id: "fund-lillah",
      fund_name: "লিল্লাহ বোর্ডিং ফান্ড",
      amount: 3200,
      date: "2026-12-02",
      receipt_no: "BOX-REC-001",
      notes: "[দানবাক্স কালেকশন] বক্স: BOX-001",
      tender: { operator: "u-1", method: "Cash" },
    });
    const boxDup = await postGlForDonation(
      {
        madrasaId: "m-p2",
        date: "2026-12-02",
        donationId: boxVoucherId,
        receiptNo: "BOX-REC-001",
        fundId: "fund-lillah",
        amount: 3200,
      },
      db
    );
    expect(boxDup.alreadyPosted).toBe(true);
    expect(
      state.gl_journal_entries.filter((e) => e.source_id === boxVoucherId)
    ).toHaveLength(1);

    // 3b. Qurbani leather sale (via postCollection) + leather transport cost (via postGlForExpense with leather_exp_<id>)
    const leatherVoucherId = "44444444-4444-4444-8444-444444444444";
    const leatherId = "lth_1001";
    await postCollection(
      "m-p2",
      { qurbani_leather_records: [] },
      { qurbani_leather_records: [] },
      "donation",
      {
        id: leatherVoucherId,
        fund_id: "fund-lillah",
        fund_name: "লিল্লাহ বোর্ডিং ফান্ড",
        amount: 25000,
        date: "2026-12-02",
        receipt_no: "LTH-REC-001",
        notes: "[কুরবানির চামড়া বিক্রয়] গরু",
        tender: { operator: "u-1", method: "Cash" },
      }
    );
    const transportRes = await postGlForExpense(
      {
        madrasaId: "m-p2",
        date: "2026-12-02",
        expenseId: `leather_exp_${leatherId}`,
        voucherNo: `EXP-LTH-${leatherId}`,
        category: "চামড়া পরিবহন ও শ্রমিক মজুরি",
        fundId: "fund-lillah",
        amount: 1800,
        actorId: "u-1",
      },
      db
    );
    expect(transportRes.ok).toBe(true);

    const tb = await getGlTrialBalance("m-p2", db);
    expect(tb.report.isBalanced).toBe(true);
    const lillahCash = tb.report.rows.find(
      (r) => r.account.ref_key === GL_REF_KEYS.cashForFund("fund-lillah")
    );
    // 3,200 (box) + 25,000 (leather sale) - 1,800 (leather transport) = 26,400
    expect(lillahCash?.signedBalance).toBe(26400);

    // Voiding leather transport via Fund Ledger (sourceType EXPENSE, sourceId leather_exp_<id>)
    const voidTransport = await reverseGlForSource(
      {
        madrasaId: "m-p2",
        sourceType: "EXPENSE",
        sourceId: `leather_exp_${leatherId}`,
        reason: "ভুল খরচ এন্ট্রি",
      },
      db
    );
    expect(voidTransport.ok).toBe(true);
    const tbAfter = await getGlTrialBalance("m-p2", db);
    const lillahAfter = tbAfter.report.rows.find(
      (r) => r.account.ref_key === GL_REF_KEYS.cashForFund("fund-lillah")
    );
    expect(lillahAfter?.signedBalance).toBe(28200);
  });

  it("4. gateway model (verified immediate-settlement reality): online fee settlement & SSLCommerz donation post balanced entries idempotently across success+IPN", async () => {
    const state = makeEmptyGlState();
    const db = createGlFakeDb(state);

    // 4a. Online fee payment settled by settle_portal_fee_intent (id = online:<tenant>:<trx>)
    const onlinePaymentId = "online:m-p2:TXN-abc123";
    const feeFirst = await postGlForFeePayment(
      {
        madrasaId: "m-p2",
        date: "2026-12-02",
        paymentId: onlinePaymentId,
        receiptNo: "MR-2026-00101",
        studentName: "আব্দুল্লাহ",
        totalAmount: 2500,
        fallbackFundId: "fund-general",
        allocations: [
          { fund_id: "fund-general", allocated_amount: 1500 },
          { fund_id: "fund-boarding", allocated_amount: 1000 },
        ],
      },
      db
    );
    expect(feeFirst.ok).toBe(true);

    // Duplicate callback / IPN retry -> idempotent, no second entry
    const feeRetry = await postGlForFeePayment(
      {
        madrasaId: "m-p2",
        date: "2026-12-02",
        paymentId: onlinePaymentId,
        receiptNo: "MR-2026-00101",
        studentName: "আব্দুল্লাহ",
        totalAmount: 2500,
        fallbackFundId: "fund-general",
        allocations: [
          { fund_id: "fund-general", allocated_amount: 1500 },
          { fund_id: "fund-boarding", allocated_amount: 1000 },
        ],
      },
      db
    );
    expect(feeRetry.ok).toBe(true);
    expect(feeRetry.alreadyPosted).toBe(true);
    expect(
      state.gl_journal_entries.filter((e) => e.source_id === onlinePaymentId)
    ).toHaveLength(1);

    // 4b. Online donation confirmed via SSLCommerz (both success redirect + IPN fire)
    const onlineDonId = "onl_1700000000_abcd";
    const donSuccess = await postGlForDonation(
      {
        madrasaId: "m-p2",
        date: "2026-12-02",
        donationId: onlineDonId,
        receiptNo: "DON-2026-0001",
        fundId: "fund-zakat",
        fundName: "যাকাত ফান্ড",
        amount: 5000,
        donorLabel: "অনলাইন দাতা",
      },
      db
    );
    expect(donSuccess.ok).toBe(true);

    const donIpn = await postGlForDonation(
      {
        madrasaId: "m-p2",
        date: "2026-12-02",
        donationId: onlineDonId,
        receiptNo: "DON-2026-0001",
        fundId: "fund-zakat",
        fundName: "যাকাত ফান্ড",
        amount: 5000,
        donorLabel: "অনলাইন দাতা",
      },
      db
    );
    expect(donIpn.ok).toBe(true);
    expect(donIpn.alreadyPosted).toBe(true);
    expect(
      state.gl_journal_entries.filter((e) => e.source_id === onlineDonId)
    ).toHaveLength(1);

    const tb = await getGlTrialBalance("m-p2", db);
    expect(tb.report.isBalanced).toBe(true);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.cashForFund("fund-general"))
        ?.signedBalance
    ).toBe(1500);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.cashForFund("fund-boarding"))
        ?.signedBalance
    ).toBe(1000);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.cashForFund("fund-zakat"))
        ?.signedBalance
    ).toBe(5000);
  });

  it("5. payroll accrual + disbursement model: Dr Salary Expense / Cr Salary Payable at draft, Dr Salary Payable / Cr Cash at payment, and direct Dr Salary Expense for pre-Phase-2 drafts", async () => {
    const state = makeEmptyGlState();
    const db = createGlFakeDb(state);

    // 5a. New monthly payroll drafted (generateMonthlyPayroll)
    const accrualRes = await postGlForSalaryAccrual(
      {
        madrasaId: "m-p2",
        date: "2026-12-01",
        payrollRecordId: "sal_stf1_2026_12",
        staffName: "মাওলানা আব্দুর রহমান",
        month: "12",
        year: "2026",
        amount: 15000,
        actorId: "admin-1",
      },
      db
    );
    expect(accrualRes.ok).toBe(true);

    let tb = await getGlTrialBalance("m-p2", db);
    expect(tb.report.isBalanced).toBe(true);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.EXPENSE_SALARY)?.signedBalance
    ).toBe(15000);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.LIABILITY_SALARY_PAYABLE)
        ?.signedBalance
    ).toBe(15000);

    // 5b. Salary disbursed (processSalaryPayment) -> clears Salary Payable & credits Cash—fund-general
    const payRes = await postGlForSalaryPayment(
      {
        madrasaId: "m-p2",
        date: "2026-12-05",
        expenseId: "exp-sal-1",
        payrollRecordId: "sal_stf1_2026_12",
        fundId: "fund-general",
        amount: 15000,
        description: "স্টাফ বেতন: মাওলানা আব্দুর রহমান - 12/2026",
        actorId: "admin-1",
      },
      db
    );
    expect(payRes.ok).toBe(true);

    tb = await getGlTrialBalance("m-p2", db);
    expect(tb.report.isBalanced).toBe(true);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.LIABILITY_SALARY_PAYABLE)
        ?.signedBalance
    ).toBe(0);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.EXPENSE_SALARY)?.signedBalance
    ).toBe(15000);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.cashForFund("fund-general"))
        ?.signedBalance
    ).toBe(-15000);

    // 5c. Pre-Phase-2 historical PENDING draft (NO accrual entry in GL) -> Dr Salary Expense / Cr Cash (never negative liability!)
    const legacyPayRes = await postGlForSalaryPayment(
      {
        madrasaId: "m-p2",
        date: "2026-12-06",
        expenseId: "exp-sal-legacy",
        payrollRecordId: "sal_stf2_2026_11",
        fundId: "fund-general",
        amount: 10000,
        actorId: "admin-1",
      },
      db
    );
    expect(legacyPayRes.ok).toBe(true);

    tb = await getGlTrialBalance("m-p2", db);
    expect(tb.report.isBalanced).toBe(true);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.LIABILITY_SALARY_PAYABLE)
        ?.signedBalance
    ).toBe(0);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.EXPENSE_SALARY)?.signedBalance
    ).toBe(25000);

    // 5d. Direct salary-category expense voucher also lands on expense:head:salary
    const directSalaryExp = await postGlForExpense(
      {
        madrasaId: "m-p2",
        date: "2026-12-07",
        expenseId: "exp-sal-direct",
        category: "Salary",
        fundId: "fund-general",
        amount: 2000,
      },
      db
    );
    expect(directSalaryExp.ok).toBe(true);
    tb = await getGlTrialBalance("m-p2", db);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.EXPENSE_SALARY)?.signedBalance
    ).toBe(27000);
  });

  it("6. non-TRANSFER treasury journals: OPENING (positive & negative), ADJUST_IN, ADJUST_OUT, plus idempotency and non-duplicated TRANSFER", async () => {
    const state = makeEmptyGlState();
    const db = createGlFakeDb(state);

    // 6a. OPENING positive -> Dr Cash / Cr Fund Balance
    const openPos = await postGlForJournalOpening(
      {
        madrasaId: "m-p2",
        date: "2026-12-01",
        journalId: "jv-open-1",
        fundId: "fund-general",
        amount: 20000,
        reason: "প্রারম্ভিক ক্যাশ",
      },
      db
    );
    expect(openPos.ok).toBe(true);

    // 6b. OPENING negative (signed direction) -> Dr Fund Balance / Cr Cash
    const openNeg = await postGlForJournalOpening(
      {
        madrasaId: "m-p2",
        date: "2026-12-01",
        journalId: "jv-open-2",
        fundId: "fund-lillah",
        amount: -3000,
        reason: "প্রারম্ভিক ঘাটতি",
      },
      db
    );
    expect(openNeg.ok).toBe(true);

    // 6c. ADJUST_IN -> Dr Cash / Cr Adjustment Income (4290)
    const adjIn = await postGlForJournalAdjustment(
      {
        madrasaId: "m-p2",
        date: "2026-12-02",
        journalId: "jv-adj-in-1",
        direction: "ADJUST_IN",
        fundId: "fund-general",
        amount: 1200,
        reason: "ব্যাংক রিফান্ড সমন্বয়",
      },
      db
    );
    expect(adjIn.ok).toBe(true);

    // 6d. ADJUST_OUT -> Dr Adjustment Expense (5290) / Cr Cash
    const adjOut = await postGlForJournalAdjustment(
      {
        madrasaId: "m-p2",
        date: "2026-12-02",
        journalId: "jv-adj-out-1",
        direction: "ADJUST_OUT",
        fundId: "fund-general",
        amount: 450,
        reason: "ক্যাশ ঘাটতি সমন্বয়",
      },
      db
    );
    expect(adjOut.ok).toBe(true);

    // Replay ADJUST_IN with same journalId -> idempotent, no duplicate
    const adjInReplay = await postGlForJournalAdjustment(
      {
        madrasaId: "m-p2",
        date: "2026-12-02",
        journalId: "jv-adj-in-1",
        direction: "ADJUST_IN",
        fundId: "fund-general",
        amount: 1200,
        reason: "ব্যাংক রিফান্ড সমন্বয়",
      },
      db
    );
    expect(adjInReplay.alreadyPosted).toBe(true);

    // TRANSFER still posts cleanly and idempotently
    const transfer1 = await postGlForFundTransfer(
      {
        madrasaId: "m-p2",
        date: "2026-12-02",
        journalId: "jv-trf-1",
        fromFundId: "fund-general",
        toFundId: "fund-lillah",
        amount: 5000,
        reason: "বোর্ডিং সহায়তা",
      },
      db
    );
    expect(transfer1.ok).toBe(true);
    const transferReplay = await postGlForFundTransfer(
      {
        madrasaId: "m-p2",
        date: "2026-12-02",
        journalId: "jv-trf-1",
        fromFundId: "fund-general",
        toFundId: "fund-lillah",
        amount: 5000,
        reason: "বোর্ডিং সহায়তা",
      },
      db
    );
    expect(transferReplay.alreadyPosted).toBe(true);

    const tb = await getGlTrialBalance("m-p2", db);
    expect(tb.report.isBalanced).toBe(true);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.cashForFund("fund-general"))
        ?.signedBalance
    ).toBe(15750); // 20,000 + 1,200 - 450 - 5,000
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.cashForFund("fund-lillah"))
        ?.signedBalance
    ).toBe(2000); // -3,000 + 5,000
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.INCOME_ADJUSTMENT)
        ?.signedBalance
    ).toBe(1200);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.EXPENSE_ADJUSTMENT)
        ?.signedBalance
    ).toBe(450);
  });

  it("7. pre-migration safety: all Phase-2 GL helpers no-op cleanly when Round 14 GL tables do not exist", async () => {
    const state: GlFakeState = {
      ...makeEmptyGlState(),
      simulateMissingGlTables: true,
    };
    const db = createGlFakeDb(state);

    const results = await Promise.all([
      postGlForJournalOpening(
        {
          madrasaId: "m-pre",
          date: "2026-12-02",
          journalId: "jv-1",
          fundId: "fund-general",
          amount: 1000,
        },
        db
      ),
      postGlForJournalAdjustment(
        {
          madrasaId: "m-pre",
          date: "2026-12-02",
          journalId: "jv-2",
          direction: "ADJUST_IN",
          fundId: "fund-general",
          amount: 500,
        },
        db
      ),
      postGlForSalaryAccrual(
        {
          madrasaId: "m-pre",
          date: "2026-12-02",
          payrollRecordId: "sal_1",
          staffName: "শিক্ষক",
          month: "12",
          year: "2026",
          amount: 8000,
        },
        db
      ),
      postGlForSalaryPayment(
        {
          madrasaId: "m-pre",
          date: "2026-12-02",
          expenseId: "exp-1",
          payrollRecordId: "sal_1",
          fundId: "fund-general",
          amount: 8000,
        },
        db
      ),
    ]);

    for (const r of results) {
      expect(r.ok).toBe(true);
      expect(r.skippedPreMigration).toBe(true);
    }
  });
});
