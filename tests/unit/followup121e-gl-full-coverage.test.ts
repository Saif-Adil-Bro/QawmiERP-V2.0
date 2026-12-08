import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { GL_REF_KEYS } from "@/lib/finance/double-entry";
import {
  ensureChartOfAccountsSeeded,
  getGlTrialBalance,
  isRawFundIdPlaceholder,
  postGlForBazarExpense,
  postGlForDonation,
  postGlForExpense,
  postGlForFeePayment,
  postGlForFundTransfer,
  postGlForJournalAdjustment,
  postGlForJournalOpening,
  postGlForLoanMovement,
  postGlForSalaryPayment,
  postGlForShopSale,
  reverseGlForSource,
  syncFundGlAccountNames,
} from "@/lib/finance/double-entry-server";
import { collectSingleFee } from "@/lib/finance/fee-api";
import { feeReceiptWrite } from "@/lib/finance/mobile-fees";
import { syncMobilePostingGl, validateMobilePosting } from "@/lib/finance/mobile-posting";
import { periodLines } from "@/lib/finance/statement";
import { DEFAULT_FUNDS, type FundItem } from "@/lib/fund-utils";

type FullFakeState = {
  gl_accounts: Array<Record<string, any>>;
  gl_journal_entries: Array<Record<string, any>>;
  gl_journal_lines: Array<Record<string, any>>;
  zakat_funds: Array<Record<string, any>>;
  madrasas: Array<Record<string, any>>;
  students: Array<Record<string, any>>;
  student_fees: Array<Record<string, any>>;
  fee_payments: Array<Record<string, any>>;
  fee_payment_allocations: Array<Record<string, any>>;
  donations: Array<Record<string, any>>;
  expenses: Array<Record<string, any>>;
  bazar_expenses: Array<Record<string, any>>;
  simulateMissingGlTables?: boolean;
};

function makeState(overrides?: Partial<FullFakeState>): FullFakeState {
  return {
    gl_accounts: [],
    gl_journal_entries: [],
    gl_journal_lines: [],
    zakat_funds: [],
    madrasas: [],
    students: [],
    student_fees: [],
    fee_payments: [],
    fee_payment_allocations: [],
    donations: [],
    expenses: [],
    bazar_expenses: [],
    ...overrides,
  };
}

function createFullFakeDb(state: FullFakeState) {
  let seq = 1;

  function queryTable(table: string) {
    const filters: Array<(row: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: Record<string, any> | null = null;
    let pendingDelete = false;
    let limitCount: number | null = null;
    let orderCol: string | null = null;
    let orderAsc = true;

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      if (state.simulateMissingGlTables && table.startsWith("gl_")) {
        return {
          data: null,
          error: {
            code: "42P01",
            message: `relation "public.${table}" does not exist`,
          },
        };
      }

      const rows: Array<Record<string, any>> = (state as any)[table] || [];

      if (pendingInsert) {
        const items = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        const inserted: Array<Record<string, any>> = [];
        for (const item of items) {
          const row = {
            id: item.id || `${table}-${seq++}`,
            created_at: new Date(Date.now() + seq * 10).toISOString(),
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

      if (pendingUpdate) {
        for (const row of matched) {
          Object.assign(row, pendingUpdate);
        }
        if (mode === "single" || mode === "maybeSingle") {
          return { data: matched[0] ?? null, error: null };
        }
        return { data: matched, error: null };
      }

      if (pendingDelete) {
        for (let i = rows.length - 1; i >= 0; i--) {
          if (filters.every((fn) => fn(rows[i]))) rows.splice(i, 1);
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
      update: (payload: Record<string, any>) => {
        pendingUpdate = payload;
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
    rpc: vi.fn(async (fn: string, args: Record<string, any>) => {
      if (fn === "finance_posting_fund") {
        const fid = String(args.p_id || args.p_fund || "fund-general");
        const found =
          state.zakat_funds.find((f) => f.id === fid && f.madrasa_id === args.p_tenant) ||
          DEFAULT_FUNDS.find((f) => f.id === fid);
        if (!found) return { data: null, error: { message: "Fund not found" } };
        return { data: found, error: null };
      }
      if (fn === "finance_collect_fee") {
        const p = args.p;
        const receiptNo = p.receipt_no || `MR-2026-0000${seq++}`;
        const existing = state.fee_payments.find((fp) => fp.id === p.id);
        if (existing) {
          return { data: { ...existing, already_posted: true }, error: null };
        }
        const saved = { ...p, receipt_no: receiptNo, status: "COMPLETED" };
        state.fee_payments.push(saved);
        for (const a of p.allocations || []) {
          state.fee_payment_allocations.push({ payment_id: p.id, ...a });
        }
        return { data: saved, error: null };
      }
      if (fn === "finance_fee_status") {
        const fp = state.fee_payments.find(
          (row) => row.id === args.p_id && row.madrasa_id === args.p_tenant,
        );
        if (!fp) return { data: null, error: { message: "Fee payment not found" } };
        fp.status = args.p_status;
        return { data: true, error: null };
      }
      if (fn === "finance_change_voucher") {
        return { data: true, error: null };
      }
      return { data: null, error: null };
    }),
    from(table: string) {
      return queryTable(table);
    },
  };
}

const adminDbHolder: { current: any } = { current: null };
const mockChangeVoucherStatus = vi.fn(async (..._args: any[]) => true);

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(async () => adminDbHolder.current),
}));

vi.mock("@/lib/finance/voucher-status", () => ({
  changeVoucherStatus: (...args: any[]) => mockChangeVoucherStatus(...args),
}));

const MADRASA_ID = "madrasa-f121e";
const CUSTOM_FUND_ID = "fund-f7459826-1111-4222-8333-444455556666";
const CUSTOM_FUND_NAME = "উন্নয়ন ও মসজিদ তহবিল";
const CUSTOM_FUND_CODE = "DEV";

describe("FOLLOWUP121-E — GL posting wired into all money flows & custom fund naming", () => {
  beforeEach(() => {
    adminDbHolder.current = null;
    mockChangeVoucherStatus.mockClear();
  });

  it("1. names custom-fund GL accounts using real fund display names (never raw UUIDs) and heals existing placeholder rows", async () => {
    expect(isRawFundIdPlaceholder(CUSTOM_FUND_ID, CUSTOM_FUND_ID)).toBe(true);
    expect(isRawFundIdPlaceholder(`ক্যাশ — ${CUSTOM_FUND_ID}`, CUSTOM_FUND_ID)).toBe(true);
    expect(isRawFundIdPlaceholder(`ক্যাশ — ${CUSTOM_FUND_NAME}`, CUSTOM_FUND_ID)).toBe(false);

    const state = makeState({
      zakat_funds: [
        {
          id: CUSTOM_FUND_ID,
          madrasa_id: MADRASA_ID,
          name: CUSTOM_FUND_NAME,
          code: CUSTOM_FUND_CODE,
          category: "Development",
          is_active: true,
        },
      ],
    });
    const db = createFullFakeDb(state);
    adminDbHolder.current = db;

    // Post across multiple flows WITHOUT passing fundName — must still resolve real name from DB
    const expRes = await postGlForExpense(
      {
        madrasaId: MADRASA_ID,
        date: "2026-12-07",
        expenseId: "exp-custom-1",
        voucherNo: "EXP-001",
        category: "নির্মাণ সামগ্রী",
        fundId: CUSTOM_FUND_ID,
        amount: 4000,
      },
      db,
    );
    expect(expRes.ok).toBe(true);

    const donRes = await postGlForDonation(
      {
        madrasaId: MADRASA_ID,
        date: "2026-12-07",
        donationId: "don-custom-1",
        receiptNo: "ZR-001",
        fundId: CUSTOM_FUND_ID,
        amount: 10000,
      },
      db,
    );
    expect(donRes.ok).toBe(true);

    const openRes = await postGlForJournalOpening(
      {
        madrasaId: MADRASA_ID,
        date: "2026-12-01",
        journalId: "jv-open-1",
        jvSeq: 1,
        fundId: CUSTOM_FUND_ID,
        amount: 25000,
        reason: "প্রারম্ভিক স্থিতি",
      },
      db,
    );
    expect(openRes.ok).toBe(true);

    const xferRes = await postGlForFundTransfer(
      {
        madrasaId: MADRASA_ID,
        date: "2026-12-07",
        journalId: "jv-xfer-1",
        jvSeq: 2,
        fromFundId: CUSTOM_FUND_ID,
        toFundId: "fund-general",
        amount: 3000,
        reason: "অভ্যন্তরীণ স্থানান্তর",
      },
      db,
    );
    expect(xferRes.ok).toBe(true);

    const bazarRes = await postGlForBazarExpense(
      {
        madrasaId: MADRASA_ID,
        date: "2026-12-07",
        bazarId: "baz-custom-1",
        fundId: CUSTOM_FUND_ID,
        amount: 1500,
        buyerName: "হাফেজ করিম",
      },
      db,
    );
    expect(bazarRes.ok).toBe(true);

    const adjRes = await postGlForJournalAdjustment(
      {
        madrasaId: MADRASA_ID,
        date: "2026-12-07",
        journalId: "jv-adj-1",
        jvSeq: 3,
        direction: "ADJUST_IN",
        fundId: CUSTOM_FUND_ID,
        amount: 500,
        reason: "অডিট সমন্বয়",
      },
      db,
    );
    expect(adjRes.ok).toBe(true);

    const salRes = await postGlForSalaryPayment(
      {
        madrasaId: MADRASA_ID,
        date: "2026-12-07",
        expenseId: "exp-sal-1",
        payrollRecordId: "pay-1",
        fundId: CUSTOM_FUND_ID,
        amount: 2000,
      },
      db,
    );
    expect(salRes.ok).toBe(true);

    const shopRes = await postGlForShopSale(
      {
        madrasaId: MADRASA_ID,
        date: "2026-12-07",
        saleId: "sale-1",
        fundId: CUSTOM_FUND_ID,
        amount: 750,
      },
      db,
    );
    expect(shopRes.ok).toBe(true);

    const loanRes = await postGlForLoanMovement(
      {
        madrasaId: MADRASA_ID,
        date: "2026-12-07",
        movementType: "LOAN_GIVEN",
        sourceId: "loan-1",
        fundId: CUSTOM_FUND_ID,
        amount: 1000,
      },
      db,
    );
    expect(loanRes.ok).toBe(true);

    const cashAcc = state.gl_accounts.find(
      (a) => a.ref_key === GL_REF_KEYS.cashForFund(CUSTOM_FUND_ID),
    );
    const donAcc = state.gl_accounts.find(
      (a) => a.ref_key === GL_REF_KEYS.donationIncomeForFund(CUSTOM_FUND_ID),
    );
    const fundAcc = state.gl_accounts.find(
      (a) => a.ref_key === GL_REF_KEYS.fundBalanceForFund(CUSTOM_FUND_ID),
    );

    expect(cashAcc?.name_bn).toBe(`ক্যাশ — ${CUSTOM_FUND_NAME}`);
    expect(cashAcc?.name_en).toBe(`Cash — ${CUSTOM_FUND_CODE}`);
    expect(donAcc?.name_bn).toBe(`অনুদান আয় — ${CUSTOM_FUND_NAME}`);
    expect(donAcc?.name_en).toBe(`Donation Income — ${CUSTOM_FUND_CODE}`);
    expect(fundAcc?.name_bn).toBe(`তহবিল স্থিতি — ${CUSTOM_FUND_NAME}`);
    expect(fundAcc?.name_en).toBe(`Fund Balance — ${CUSTOM_FUND_CODE}`);

    // Zero raw UUID fund IDs in ANY GL account display name
    for (const acc of state.gl_accounts) {
      expect(String(acc.name_bn)).not.toContain("fund-f7459826");
      expect(String(acc.name_en || "")).not.toContain("fund-f7459826");
    }

    // Now test healing of legacy pre-existing UUID-named accounts
    const legacyState = makeState({
      zakat_funds: [
        {
          id: CUSTOM_FUND_ID,
          madrasa_id: MADRASA_ID,
          name: CUSTOM_FUND_NAME,
          code: CUSTOM_FUND_CODE,
          category: "Development",
          is_active: true,
        },
      ],
      gl_accounts: [
        {
          id: "acc-legacy-cash",
          madrasa_id: MADRASA_ID,
          code: "1050",
          name_bn: `ক্যাশ — ${CUSTOM_FUND_ID}`,
          name_en: `Cash — ${CUSTOM_FUND_ID}`,
          account_type: "asset",
          fund_id: CUSTOM_FUND_ID,
          ref_key: GL_REF_KEYS.cashForFund(CUSTOM_FUND_ID),
          is_system: false,
          is_active: true,
        },
        {
          id: "acc-legacy-don",
          madrasa_id: MADRASA_ID,
          code: "4050",
          name_bn: `অনুদান আয় — ${CUSTOM_FUND_ID}`,
          name_en: `Donation Income — ${CUSTOM_FUND_ID}`,
          account_type: "income",
          fund_id: CUSTOM_FUND_ID,
          ref_key: GL_REF_KEYS.donationIncomeForFund(CUSTOM_FUND_ID),
          is_system: false,
          is_active: true,
        },
      ],
    });
    const legacyDb = createFullFakeDb(legacyState);
    const healed = await ensureChartOfAccountsSeeded(MADRASA_ID, legacyDb);
    expect(healed.schemaReady).toBe(true);
    expect(
      legacyState.gl_accounts.find((a) => a.id === "acc-legacy-cash"),
    ).toMatchObject({
      name_bn: `ক্যাশ — ${CUSTOM_FUND_NAME}`,
      name_en: `Cash — ${CUSTOM_FUND_CODE}`,
    });
    expect(
      legacyState.gl_accounts.find((a) => a.id === "acc-legacy-don"),
    ).toMatchObject({
      name_bn: `অনুদান আয় — ${CUSTOM_FUND_NAME}`,
      name_en: `Donation Income — ${CUSTOM_FUND_CODE}`,
    });

    // Test rename sync (`syncFundGlAccountNames`)
    await syncFundGlAccountNames(
      MADRASA_ID,
      CUSTOM_FUND_ID,
      "মসজিদ কমপ্লেক্স তহবিল",
      "MOSQUE",
      legacyDb,
    );
    expect(
      legacyState.gl_accounts.find((a) => a.id === "acc-legacy-cash"),
    ).toMatchObject({
      name_bn: "ক্যাশ — মসজিদ কমপ্লেক্স তহবিল",
      name_en: "Cash — MOSQUE",
    });

    const tb = await getGlTrialBalance(MADRASA_ID, db);
    expect(tb.report.isBalanced).toBe(true);
    expect(tb.report.difference).toBe(0);
  });

  it("2. wires collectSingleFee (Mobile/AI) and mobile feeReceiptWrite (void & unvoid) into GL idempotently", async () => {
    const state = makeState({
      zakat_funds: [
        {
          id: CUSTOM_FUND_ID,
          madrasa_id: MADRASA_ID,
          name: CUSTOM_FUND_NAME,
          code: CUSTOM_FUND_CODE,
          category: "Development",
          is_active: true,
        },
      ],
      students: [
        {
          id: "stu-1",
          madrasa_id: MADRASA_ID,
          first_name: "আব্দুল্লাহ",
          last_name: "আহমদ",
          roll_number: "101",
          class_name: "মিশকাত",
        },
      ],
    });
    const db = createFullFakeDb(state);
    adminDbHolder.current = db;

    // Collect fee via collectSingleFee to the custom fund
    const collected = await collectSingleFee(db as any, MADRASA_ID, "user-1", {
      student_id: "stu-1",
      amount: 1800,
      fund_id: CUSTOM_FUND_ID,
      payment_date: "2026-12-07",
      payment_method: "Cash",
    });
    expect(collected?.id).toBeTruthy();

    const feeEntries = state.gl_journal_entries.filter(
      (e) => e.source_type === "FEE_PAYMENT" && e.source_id === collected.id,
    );
    expect(feeEntries).toHaveLength(1);

    const customCashAcc = state.gl_accounts.find(
      (a) => a.ref_key === GL_REF_KEYS.cashForFund(CUSTOM_FUND_ID),
    );
    expect(customCashAcc?.name_bn).toBe(`ক্যাশ — ${CUSTOM_FUND_NAME}`);

    // Retry postGlForFeePayment on the same paymentId -> strictly idempotent
    const retry = await postGlForFeePayment(
      {
        madrasaId: MADRASA_ID,
        date: "2026-12-07",
        paymentId: collected.id,
        receiptNo: collected.receipt_no,
        totalAmount: 1800,
        fallbackFundId: CUSTOM_FUND_ID,
        fallbackFundName: CUSTOM_FUND_NAME,
      },
      db,
    );
    expect(retry.ok).toBe(true);
    expect(retry.alreadyPosted).toBe(true);
    expect(
      state.gl_journal_entries.filter(
        (e) => e.source_type === "FEE_PAYMENT" && e.source_id === collected.id,
      ),
    ).toHaveLength(1);

    let tb = await getGlTrialBalance(MADRASA_ID, db);
    expect(tb.report.isBalanced).toBe(true);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.cashForFund(CUSTOM_FUND_ID))
        ?.signedBalance,
    ).toBe(1800);

    // Mobile VOID -> reverses GL cleanly to 0
    const voidRes = await feeReceiptWrite({
      db: db as any,
      tenant: MADRASA_ID,
      actor: "user-1",
      id: collected.id,
      operation: "delete",
      payload: { reason: "ভুল রসিদ বাতিল" },
    });
    expect(voidRes?.status).toBe(200);
    expect(
      state.gl_journal_entries.filter((e) => e.source_type === "REVERSAL"),
    ).toHaveLength(1);

    tb = await getGlTrialBalance(MADRASA_ID, db);
    expect(tb.report.isBalanced).toBe(true);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.cashForFund(CUSTOM_FUND_ID))
        ?.signedBalance,
    ).toBe(0);

    // Mobile UNVOID (COMPLETED) -> re-posts GL cleanly back to 1800
    const unvoidRes = await feeReceiptWrite({
      db: db as any,
      tenant: MADRASA_ID,
      actor: "user-1",
      id: collected.id,
      payload: { status: "COMPLETED", reason: "ভুলক্রমে বাতিল হয়েছিল" },
    });
    expect(unvoidRes?.status).toBe(200);

    tb = await getGlTrialBalance(MADRASA_ID, db);
    expect(tb.report.isBalanced).toBe(true);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.cashForFund(CUSTOM_FUND_ID))
        ?.signedBalance,
    ).toBe(1800);
  });

  it("3. wires mobile donation, expense, and bazar create/edit/void into GL while keeping Trial Balance balanced", async () => {
    const state = makeState({
      zakat_funds: [
        {
          id: CUSTOM_FUND_ID,
          madrasa_id: MADRASA_ID,
          name: CUSTOM_FUND_NAME,
          code: CUSTOM_FUND_CODE,
          category: "Development",
          is_active: true,
        },
      ],
    });
    const db = createFullFakeDb(state);
    adminDbHolder.current = db;

    const ctx: any = { madrasaId: MADRASA_ID, userId: "mobile-user-1" };

    // 3a. Mobile Donation create -> edit amount (5000 -> 6500) -> void
    const donCreate = syncMobilePostingGl("deposit", "create");
    const donUpdate = syncMobilePostingGl("deposit", "update");
    expect(
      await donCreate(
        {
          id: "mob-don-1",
          amount: 5000,
          donation_date: "2026-12-07",
          fund_id: CUSTOM_FUND_ID,
          fund_name: CUSTOM_FUND_NAME,
          receipt_no: "ZR-M-01",
          donors: { name: "হাজী সাহেব" },
        },
        ctx,
        db,
      ),
    ).toBe(true);

    expect(
      await donUpdate(
        {
          id: "mob-don-1",
          amount: 6500,
          donation_date: "2026-12-07",
          fund_id: CUSTOM_FUND_ID,
          fund_name: CUSTOM_FUND_NAME,
          receipt_no: "ZR-M-01",
          donors: { name: "হাজী সাহেব" },
        },
        ctx,
        db,
      ),
    ).toBe(true);

    let tb = await getGlTrialBalance(MADRASA_ID, db);
    expect(tb.report.isBalanced).toBe(true);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.cashForFund(CUSTOM_FUND_ID))
        ?.signedBalance,
    ).toBe(6500);

    // 3b. Mobile Bazar create (2000) -> edit (2500) -> void via validateMobilePosting delete
    const bazCreate = syncMobilePostingGl("bazar", "create");
    const bazUpdate = syncMobilePostingGl("bazar", "update");
    expect(
      await bazCreate(
        {
          id: "mob-baz-1",
          amount: 2000,
          expense_date: "2026-12-07",
          fund_id: "fund-lillah",
          fund_name: "লিল্লাহ বোর্ডিং ফান্ড",
          buyer_name: "মোঃ সেলিম",
        },
        ctx,
        db,
      ),
    ).toBe(true);
    expect(
      await bazUpdate(
        {
          id: "mob-baz-1",
          amount: 2500,
          expense_date: "2026-12-07",
          fund_id: "fund-lillah",
          fund_name: "লিল্লাহ বোর্ডিং ফান্ড",
          buyer_name: "মোঃ সেলিম",
        },
        ctx,
        db,
      ),
    ).toBe(true);

    tb = await getGlTrialBalance(MADRASA_ID, db);
    expect(tb.report.isBalanced).toBe(true);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.EXPENSE_BAZAR)
        ?.signedBalance,
    ).toBe(2500);

    // Mobile delete (void) on bazar reverses the 2500 GL entry cleanly
    const bazDelete = validateMobilePosting("bazar");
    const bazDelRes = await bazDelete({
      db: db as any,
      tenant: MADRASA_ID,
      actor: "mobile-user-1",
      id: "mob-baz-1",
      operation: "delete",
      payload: { reason: "ডুপ্লিকেট বাজার এন্ট্রি" },
    });
    expect(bazDelRes?.status).toBe(200);

    tb = await getGlTrialBalance(MADRASA_ID, db);
    expect(tb.report.isBalanced).toBe(true);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.EXPENSE_BAZAR)
        ?.signedBalance,
    ).toBe(0);

    // Voided donation passed to syncMobilePostingGl is safely skipped
    expect(
      await donUpdate(
        {
          id: "mob-don-void",
          status: "VOID",
          amount: 9999,
          fund_id: CUSTOM_FUND_ID,
        },
        ctx,
        db,
      ),
    ).toBe(true);
    expect(
      state.gl_journal_entries.some((e) => e.source_id === "mob-don-void"),
    ).toBe(false);
  });

  it("4. keeps single-entry fund-book totals 100% unchanged by GL postings and verifies all server action wiring", async () => {
    const customFund: FundItem = {
      id: CUSTOM_FUND_ID,
      madrasa_id: MADRASA_ID,
      name: CUSTOM_FUND_NAME,
      code: CUSTOM_FUND_CODE,
      category: "Development",
      is_active: true,
    };
    const funds = [...DEFAULT_FUNDS, customFund];

    // Fund books computed before and after GL postings remain strictly identical
    const donations = [
      {
        id: "don-1",
        amount: 12000,
        donation_date: "2026-12-07",
        fund_id: CUSTOM_FUND_ID,
        fund_name: CUSTOM_FUND_NAME,
        status: "ACTIVE",
      },
    ];
    const expenses = [
      {
        id: "exp-1",
        amount: 3500,
        expense_date: "2026-12-07",
        category: "বিদ্যুৎ বিল",
        fund_id: CUSTOM_FUND_ID,
        fund_name: CUSTOM_FUND_NAME,
        status: "ACTIVE",
      },
    ];

    const booksBefore = periodLines({
      funds,
      start: "2026-12-01",
      end: "2026-12-31",
      donations,
      expenses,
      bazar: [],
      meta: {},
      payments: [],
      journals: [],
    });

    const state = makeState({ zakat_funds: [customFund] });
    const db = createFullFakeDb(state);
    await postGlForDonation(
      {
        madrasaId: MADRASA_ID,
        date: "2026-12-07",
        donationId: "don-1",
        fundId: CUSTOM_FUND_ID,
        fundName: CUSTOM_FUND_NAME,
        amount: 12000,
      },
      db,
    );
    await postGlForExpense(
      {
        madrasaId: MADRASA_ID,
        date: "2026-12-07",
        expenseId: "exp-1",
        category: "বিদ্যুৎ বিল",
        fundId: CUSTOM_FUND_ID,
        fundName: CUSTOM_FUND_NAME,
        amount: 3500,
      },
      db,
    );

    // Reverse then re-post simulates unvoid cycle cleanly
    const rev = await reverseGlForSource(
      { madrasaId: MADRASA_ID, sourceType: "EXPENSE", sourceId: "exp-1", reason: "void" },
      db,
    );
    expect(rev.ok).toBe(true);
    const repost = await postGlForExpense(
      {
        madrasaId: MADRASA_ID,
        date: "2026-12-07",
        expenseId: "exp-1",
        category: "বিদ্যুৎ বিল",
        fundId: CUSTOM_FUND_ID,
        fundName: CUSTOM_FUND_NAME,
        amount: 3500,
      },
      db,
    );
    expect(repost.ok).toBe(true);
    expect(repost.alreadyPosted).toBeUndefined();

    const booksAfter = periodLines({
      funds,
      start: "2026-12-01",
      end: "2026-12-31",
      donations,
      expenses,
      bazar: [],
      meta: {},
      payments: [],
      journals: [],
    });

    expect(booksAfter).toEqual(booksBefore);
    const customBook = booksAfter.find((l) => l.fundId === CUSTOM_FUND_ID);
    const tb = await getGlTrialBalance(MADRASA_ID, db);
    const customGlCash = tb.report.rows.find(
      (r) => r.account.ref_key === GL_REF_KEYS.cashForFund(CUSTOM_FUND_ID),
    );
    expect(tb.report.isBalanced).toBe(true);
    expect(customBook?.closingBalance).toBe(8500);
    expect(customGlCash?.signedBalance).toBe(8500);

    // Structural wiring assertions across all previously-unwired money flow modules
    const read = (rel: string) =>
      fs.readFileSync(path.join(process.cwd(), rel), "utf8");

    expect(read("app/actions/accounting.ts")).toContain("reverseGlForSource");
    expect(read("app/actions/accounting.ts")).toContain("postGlForExpense");
    expect(read("app/actions/boarding.ts")).toContain("postGlForBazarExpense");
    expect(read("app/actions/boarding.ts")).toContain("postGlForFeeCharges");
    expect(read("app/actions/inventory.ts")).toContain("postGlForExpense");
    expect(read("app/actions/zakat.ts")).toContain("syncFundGlAccountNames");
    expect(read("app/actions/zakat.ts")).toContain("postGlForBazarExpense");
    expect(read("app/actions/fee-management.ts")).toContain("postGlForFeePayment");
    expect(read("lib/finance/fee-api.ts")).toContain("postGlForFeePayment");
    expect(read("lib/finance/mobile-fees.ts")).toContain("reverseGlForSource");
    expect(read("lib/finance/mobile-fees.ts")).toContain("postGlForFeePayment");
    expect(read("lib/finance/mobile-posting.ts")).toContain("syncMobilePostingGl");
    expect(read("app/api/mobile/donations/route.ts")).toContain("syncMobilePostingGl");
    expect(read("app/api/mobile/donations/[id]/route.ts")).toContain("syncMobilePostingGl");
    expect(read("app/api/mobile/expenses/[id]/route.ts")).toContain("syncMobilePostingGl");
    expect(read("app/api/mobile/boarding/bazar/route.ts")).toContain("syncMobilePostingGl");
    expect(read("app/api/mobile/boarding/bazar/[id]/route.ts")).toContain("syncMobilePostingGl");
  });
});
