import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  computeLoanSummary,
  countDueInstalments,
  type LoanPaymentRecord,
  type LoanRecord,
} from "@/lib/loans";
import {
  GL_REF_KEYS,
  buildDefaultChartOfAccountsSeed,
} from "@/lib/finance/double-entry";
import { getGlTrialBalance } from "@/lib/finance/double-entry-server";
import { dashboardFinance } from "@/lib/finance/dashboard";

type FakeLoanState = {
  activeMadrasaId: string;
  activeUserId: string;
  metadataByTenant: Record<string, Record<string, any>>;
  gl_accounts: Array<Record<string, any>>;
  gl_journal_entries: Array<Record<string, any>>;
  gl_journal_lines: Array<Record<string, any>>;
  treasury_epochs: Array<Record<string, any>>;
  donationRpcs: Array<Record<string, any>>;
  treasuryJournalRpcs: Array<Record<string, any>>;
  voucherStatusCalls: Array<Record<string, any>>;
  audits: Array<Record<string, any>>;
  spendableBalance: number;
};

const stHolder: { current: FakeLoanState } = {
  current: {
    activeMadrasaId: "m-loan-a",
    activeUserId: "user-acc-1",
    metadataByTenant: {},
    gl_accounts: [],
    gl_journal_entries: [],
    gl_journal_lines: [],
    treasury_epochs: [],
    donationRpcs: [],
    treasuryJournalRpcs: [],
    voucherStatusCalls: [],
    audits: [],
    spendableBalance: 100000,
  },
};

function createFakeDb() {
  let seq = 1;

  function queryTable(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;
    let limitCount: number | null = null;
    let orderCol: string | null = null;
    let orderAsc = true;

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      const st = stHolder.current;
      const rows: Array<Record<string, any>> = (st as any)[table] || [];

      if (pendingInsert) {
        const items = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        const inserted: Array<Record<string, any>> = [];
        for (const item of items) {
          const row = {
            id: item.id || `${table}-${seq++}`,
            created_at: new Date(Date.now() + seq).toISOString(),
            ...item,
          };
          rows.push(row);
          inserted.push(row);
        }
        return mode === "single" || mode === "maybeSingle"
          ? { data: inserted[0] ?? null, error: null }
          : { data: inserted, error: null };
      }

      let matched = rows.filter((r) => filters.every((fn) => fn(r)));

      if (pendingUpdate) {
        for (const row of matched) {
          Object.assign(row, pendingUpdate);
        }
        return mode === "single" || mode === "maybeSingle"
          ? { data: matched[0] ?? null, error: null }
          : { data: matched, error: null };
      }

      if (orderCol) {
        const col = orderCol;
        matched = [...matched].sort((a, b) => {
          const av = String(a[col] ?? "");
          const bv = String(b[col] ?? "");
          return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }

      const sliced = limitCount !== null ? matched.slice(0, limitCount) : matched;
      return mode === "single" || mode === "maybeSingle"
        ? { data: sliced[0] ?? null, error: null }
        : { data: sliced, error: null };
    };

    const builder: any = {
      select: () => builder,
      insert: (payload: any) => {
        pendingInsert = payload;
        return builder;
      },
      update: (payload: any) => {
        pendingUpdate = payload;
        return builder;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      is: (col: string, val: any) => {
        filters.push((r) => (val === null ? r[col] == null : r[col] === val));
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
    rpc: vi.fn(async (name: string, args: any) => {
      if (name === "finance_receive_donation") {
        stHolder.current.donationRpcs.push(args);
        return {
          data: {
            receipt: {
              id: `10000000-0000-4000-8000-${String(stHolder.current.donationRpcs.length).padStart(12, "0")}`,
            },
          },
          error: null,
        };
      }
      if (name === "treasury_post_journal") {
        stHolder.current.treasuryJournalRpcs.push(args);
        return { data: args.k, error: null };
      }
      return { data: null, error: null };
    }),
    from(table: string) {
      return queryTable(table);
    },
  };
}

const fakeDb = createFakeDb();

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => fakeDb),
  createAdminClient: vi.fn(async () => fakeDb),
  getAuthUser: vi.fn(async () => ({
    id: stHolder.current.activeUserId,
    email: "accountant@test.com",
  })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(async () => fakeDb),
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: vi.fn(async () => ({
    allowed: true,
    madrasaId: stHolder.current.activeMadrasaId,
    userId: stHolder.current.activeUserId,
    actorEmail: "accountant@test.com",
    actorName: "Accountant",
  })),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async (madrasaId: string) => {
    const existing = stHolder.current.metadataByTenant[madrasaId] || {};
    return structuredClone(existing);
  }),
  saveMadrasaMetadata: vi.fn(async (madrasaId: string, meta: Record<string, any>) => {
    stHolder.current.metadataByTenant[madrasaId] = structuredClone(meta);
    return true;
  }),
}));

vi.mock("@/lib/finance/funds", () => ({
  postingFund: vi.fn(async (_t: string, id: string) => ({
    id: id || "fund-general",
    name: id === "fund-general" ? "সাধারণ ফান্ড" : id,
  })),
  fundCatalog: vi.fn(async () => [{ id: "fund-general", name: "সাধারণ ফান্ড" }]),
  postingError: (e: { message: string }) => e.message,
}));

vi.mock("@/lib/finance/read-books", () => ({
  readBooks: vi.fn(async () => ({
    funds: [{ id: "fund-general", name: "সাধারণ ফান্ড" }],
    donations: [],
    expenses: [],
    bazar: [],
    meta: {},
    payments: [],
    journals: [],
  })),
}));

vi.mock("@/lib/finance/daybook", () => ({
  spendable: vi.fn(() => stHolder.current.spendableBalance),
}));

vi.mock("@/lib/fee-store", () => ({
  getFeeMetadata: vi.fn(async () => ({})),
}));

vi.mock("@/lib/finance/voucher-status", () => ({
  changeVoucherStatus: vi.fn(
    async (
      tenant: string,
      actor: string,
      id: string,
      income: boolean,
      reason: string,
      voiding: boolean
    ) => {
      stHolder.current.voucherStatusCalls.push({
        tenant,
        actor,
        id,
        income,
        reason,
        voiding,
      });
      return true;
    }
  ),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async (evt: Record<string, any>) => {
    stHolder.current.audits.push(evt);
  }),
}));

describe("FOLLOWUP47 — Loan Management (ঋণ ব্যবস্থাপনা / কর্জে হাসানা)", () => {
  beforeEach(() => {
    fakeDb.rpc.mockClear();
    stHolder.current = {
      activeMadrasaId: "m-loan-a",
      activeUserId: "user-acc-1",
      metadataByTenant: {},
      gl_accounts: [],
      gl_journal_entries: [],
      gl_journal_lines: [],
      treasury_epochs: [{ madrasa_id: "m-loan-a", revision: 1 }],
      donationRpcs: [],
      treasuryJournalRpcs: [],
      voucherStatusCalls: [],
      audits: [],
      spendableBalance: 100000,
    };
  });

  it("1. balance & status derivation: active, overdue (behind monthly instalment schedule), caught up, settled, and voided", () => {
    const baseLoan: LoanRecord = {
      id: "ln-1",
      direction: "given",
      party_type: "staff",
      staff_id: "st-1",
      party_name: "মাওলানা করিম",
      purpose: "পারিবারিক প্রয়োজন",
      principal: 10000,
      fund_id: "fund-general",
      disbursed_date: "2026-01-10",
      instalment_amount: 2000,
      instalment_day: 5,
      created_by: "user-1",
    };

    // Before first instalment date (2026-02-05) -> 0 due -> active
    expect(countDueInstalments("2026-01-10", 5, "2026-02-04")).toBe(0);
    expect(computeLoanSummary(baseLoan, [], "2026-02-04")).toMatchObject({
      paid: 0,
      balance: 10000,
      status: "active",
      overdueAmount: 0,
    });

    // After 2 instalment dates (2026-02-05, 2026-03-05) with only 2000 paid -> overdue by 2000
    const pay1: LoanPaymentRecord = {
      id: "p1",
      loan_id: "ln-1",
      date: "2026-02-05",
      amount: 2000,
      recorded_by: "user-1",
    };
    expect(countDueInstalments("2026-01-10", 5, "2026-03-06")).toBe(2);
    expect(computeLoanSummary(baseLoan, [pay1], "2026-03-06")).toMatchObject({
      paid: 2000,
      balance: 8000,
      status: "overdue",
      expectedPaid: 4000,
      overdueAmount: 2000,
    });

    // Catching up (total paid 4000 >= expected 4000) -> active
    const pay2: LoanPaymentRecord = {
      id: "p2",
      loan_id: "ln-1",
      date: "2026-03-06",
      amount: 2000,
      recorded_by: "user-1",
    };
    expect(computeLoanSummary(baseLoan, [pay1, pay2], "2026-03-06")).toMatchObject({
      paid: 4000,
      balance: 6000,
      status: "active",
      overdueAmount: 0,
    });

    // Full principal repaid -> settled
    const pay3: LoanPaymentRecord = {
      id: "p3",
      loan_id: "ln-1",
      date: "2026-04-01",
      amount: 6000,
      recorded_by: "user-1",
    };
    expect(computeLoanSummary(baseLoan, [pay1, pay2, pay3], "2026-04-01")).toMatchObject({
      paid: 10000,
      balance: 0,
      status: "settled",
    });

    // Voided loan
    expect(
      computeLoanSummary(
        { ...baseLoan, voided: { at: "2026-01-11", by: "u1", reason: "ভুল" } },
        [],
        "2026-03-06"
      ).status
    ).toBe("voided");
  });

  it("2. overpayment refusal: refuses payment exceeding remaining balance with clear Bengali error and zero postings", async () => {
    const { createLoan, recordLoanPayment } = await import("@/app/actions/loans");

    const created = await createLoan({
      id: "loan-overpay-1",
      direction: "given",
      party_type: "staff",
      party_name: "হাফেজ সাঈদ",
      purpose: "চিকিৎসা",
      principal: 5000,
      disbursed_date: "2026-01-15",
    });
    expect(created.success).toBe(true);

    const rpcsBefore = stHolder.current.donationRpcs.length;
    const glBefore = stHolder.current.gl_journal_entries.length;

    const over = await recordLoanPayment({
      loan_id: "loan-overpay-1",
      amount: 5500,
      date: "2026-02-01",
    });
    expect(over.error).toContain("বকেয়া");
    expect(stHolder.current.donationRpcs.length).toBe(rpcsBefore);
    expect(stHolder.current.gl_journal_entries.length).toBe(glBefore);
  });

  it("3. all 4 movement types post exactly once to fund book + correct GL Dr/Cr accounts (1210/2210) with balanced trial balance", async () => {
    const { createLoan, recordLoanPayment } = await import("@/app/actions/loans");

    // A) GIVEN disbursement -> treasury_post_journal ADJUST_OUT + GL Dr 1210 / Cr Cash
    const givenLoan = await createLoan({
      id: "loan-given-1",
      direction: "given",
      party_type: "staff",
      staff_id: "st-1",
      party_name: "মাওলানা রশিদ",
      purpose: "অগ্রিম",
      principal: 10000,
      disbursed_date: "2026-01-10",
    });
    expect(givenLoan.success).toBe(true);
    expect(stHolder.current.treasuryJournalRpcs).toHaveLength(1);
    expect(stHolder.current.treasuryJournalRpcs[0]).toMatchObject({
      kind_: "ADJUST_OUT",
      src: "fund-general",
      dst: null,
      n: 10000,
    });

    // B) GIVEN repayment received -> treasury_post_journal ADJUST_IN + GL Dr Cash / Cr 1210
    const givenRepay = await recordLoanPayment({
      id: "pay-given-1",
      loan_id: "loan-given-1",
      amount: 4000,
      date: "2026-02-05",
    });
    expect(givenRepay.success).toBe(true);
    expect(stHolder.current.treasuryJournalRpcs).toHaveLength(2);
    expect(stHolder.current.treasuryJournalRpcs[1]).toMatchObject({
      kind_: "ADJUST_IN",
      src: null,
      dst: "fund-general",
      n: 4000,
    });
    expect(stHolder.current.treasuryJournalRpcs[1].memo).toMatch(/^\[ঋণ পরিশোধ\]/);
    expect(givenRepay.payment?.fund_txn_ref).toBe("pay-given-1");

    // C) TAKEN receipt -> treasury_post_journal ADJUST_IN + GL Dr Cash / Cr 2210
    const takenLoan = await createLoan({
      id: "loan-taken-1",
      direction: "taken",
      party_type: "other",
      party_name: "হাজী সাহেব",
      purpose: "ভবন নির্মাণ",
      principal: 25000,
      disbursed_date: "2026-01-12",
    });
    expect(takenLoan.success).toBe(true);
    expect(stHolder.current.treasuryJournalRpcs).toHaveLength(3);
    expect(stHolder.current.treasuryJournalRpcs[2]).toMatchObject({
      kind_: "ADJUST_IN",
      src: null,
      dst: "fund-general",
      n: 25000,
    });
    expect(stHolder.current.treasuryJournalRpcs[2].memo).toMatch(/^\[ঋণ গ্রহণ\]/);
    expect(takenLoan.loan?.fund_txn_ref).toBe("loan-taken-1");

    // D) TAKEN repayment paid -> treasury_post_journal ADJUST_OUT + GL Dr 2210 / Cr Cash
    const takenRepay = await recordLoanPayment({
      id: "pay-taken-1",
      loan_id: "loan-taken-1",
      amount: 10000,
      date: "2026-02-15",
    });
    expect(takenRepay.success).toBe(true);
    expect(stHolder.current.treasuryJournalRpcs).toHaveLength(4);
    expect(stHolder.current.treasuryJournalRpcs[3]).toMatchObject({
      kind_: "ADJUST_OUT",
      src: "fund-general",
      dst: null,
      n: 10000,
    });

    // ZERO calls to finance_receive_donation across all 4 movements
    expect(stHolder.current.donationRpcs).toHaveLength(0);

    // Verify all 4 GL source types posted ONCE each
    expect(stHolder.current.gl_journal_entries.map((e) => e.source_type)).toEqual([
      "LOAN_GIVEN",
      "LOAN_REPAYMENT_IN",
      "LOAN_TAKEN",
      "LOAN_REPAYMENT_OUT",
    ]);

    // Verify Trial Balance:
    //   1210 Loans Receivable = 10000 - 4000 = 6000 (debit)
    //   2210 Loans Payable    = 25000 - 10000 = 15000 (credit)
    //   Cash—General          = -10000 + 4000 + 25000 - 10000 = +9000 (debit)
    const tb = await getGlTrialBalance("m-loan-a", fakeDb);
    expect(tb.report.isBalanced).toBe(true);
    const acc1210 = tb.report.rows.find(
      (r) => r.account.ref_key === GL_REF_KEYS.ASSET_LOANS_RECEIVABLE
    );
    const acc2210 = tb.report.rows.find(
      (r) => r.account.ref_key === GL_REF_KEYS.LIABILITY_LOANS_PAYABLE
    );
    const accCash = tb.report.rows.find(
      (r) => r.account.ref_key === GL_REF_KEYS.cashForFund("fund-general")
    );
    expect(acc1210?.account.code).toBe("1210");
    expect(acc1210?.signedBalance).toBe(6000);
    expect(acc2210?.account.code).toBe("2210");
    expect(acc2210?.signedBalance).toBe(15000);
    expect(accCash?.signedBalance).toBe(9000);

    // Repeat call with same IDs -> idempotent no-op
    const repeatCreate = await createLoan({
      id: "loan-given-1",
      direction: "given",
      party_type: "staff",
      party_name: "মাওলানা রশিদ",
      purpose: "অগ্রিম",
      principal: 10000,
    });
    expect(repeatCreate.success).toBe(true);
    expect(stHolder.current.gl_journal_entries).toHaveLength(4);
  });

  it("4. void rules: refuses void when payments exist or taken-loan cash is spent; voids 0-payment given & taken loans via symmetric treasury offsets + GL reversal", async () => {
    const { createLoan, recordLoanPayment, voidLoan } = await import(
      "@/app/actions/loans"
    );

    // Loan with a payment -> void refused
    await createLoan({
      id: "ln-with-pay",
      direction: "given",
      party_type: "staff",
      party_name: "উস্তাদ ১",
      purpose: "প্রয়োজন",
      principal: 3000,
    });
    await recordLoanPayment({
      id: "pay-1",
      loan_id: "ln-with-pay",
      amount: 1000,
    });
    const refused = await voidLoan("ln-with-pay", "বাতিল চেষ্টা");
    expect(refused.error).toContain("পরিশোধ");

    // 0-payment TAKEN loan -> if cash was spent meanwhile (spendable < principal), refuse void cleanly
    await createLoan({
      id: "ln-taken-void",
      direction: "taken",
      party_type: "other",
      party_name: "দাতা ২",
      purpose: "ভুল এন্ট্রি",
      principal: 5000,
    });
    stHolder.current.spendableBalance = 2000;
    const voidTakenInsufficient = await voidLoan("ln-taken-void", "ভুল এন্ট্রি");
    expect(voidTakenInsufficient.error).toContain("পর্যাপ্ত স্থিতি নেই");

    // Restore sufficient spendable balance -> void succeeds via offsetting ADJUST_OUT + reverseGlForSource(LOAN_TAKEN)
    stHolder.current.spendableBalance = 100000;
    const voidTaken = await voidLoan("ln-taken-void", "ভুল এন্ট্রি");
    expect(voidTaken.success).toBe(true);
    expect(stHolder.current.voucherStatusCalls).toHaveLength(0);
    expect(stHolder.current.treasuryJournalRpcs.at(-1)).toMatchObject({
      kind_: "ADJUST_OUT",
      src: "fund-general",
      dst: null,
      n: 5000,
    });

    // 0-payment GIVEN loan -> voided via offsetting ADJUST_IN + reverseGlForSource(LOAN_GIVEN)
    await createLoan({
      id: "ln-given-void",
      direction: "given",
      party_type: "staff",
      party_name: "উস্তাদ ৩",
      purpose: "ভুল এন্ট্রি",
      principal: 4000,
    });
    const voidGiven = await voidLoan("ln-given-void", "ভুল এন্ট্রি");
    expect(voidGiven.success).toBe(true);
    expect(stHolder.current.treasuryJournalRpcs.at(-1)).toMatchObject({
      kind_: "ADJUST_IN",
      src: null,
      dst: "fund-general",
      n: 4000,
    });
    expect(
      stHolder.current.audits.filter((a) => a.action === "LOAN_VOIDED")
    ).toHaveLength(2);
  });

  it("5. COA seed includes 1210 ঋণ প্রাপ্য (asset:loans_receivable) and 2210 ঋণ দায় (liability:loans_payable)", () => {
    const seed = buildDefaultChartOfAccountsSeed({ madrasaId: "m-seed" });
    const a1210 = seed.find((a) => a.code === "1210");
    const l2210 = seed.find((a) => a.code === "2210");

    expect(a1210).toMatchObject({
      code: "1210",
      account_type: "asset",
      ref_key: "asset:loans_receivable",
      is_system: true,
    });
    expect(a1210?.name_bn).toContain("ঋণ প্রাপ্য");

    expect(l2210).toMatchObject({
      code: "2210",
      account_type: "liability",
      ref_key: "liability:loans_payable",
      is_system: true,
    });
    expect(l2210?.name_bn).toContain("ঋণ দায়");
  });

  it("6. metadata tenant isolation: loans and payments live strictly under the caller's madrasa metadata", async () => {
    const { createLoan, recordLoanPayment, getLoansWorkspaceData } = await import(
      "@/app/actions/loans"
    );

    stHolder.current.activeMadrasaId = "m-tenant-A";
    const createdA = await createLoan({
      id: "ln-tenant-a",
      direction: "given",
      party_type: "staff",
      party_name: "উস্তাদ এ",
      purpose: "প্রয়োজন",
      principal: 6000,
    });
    expect(createdA.success).toBe(true);

    // Switch to tenant B -> sees 0 loans and cannot record payment against tenant A's loan
    stHolder.current.activeMadrasaId = "m-tenant-B";
    const dataB = await getLoansWorkspaceData();
    expect(dataB.loans).toHaveLength(0);
    expect(dataB.payments).toHaveLength(0);

    const crossPay = await recordLoanPayment({
      loan_id: "ln-tenant-a",
      amount: 1000,
    });
    expect(crossPay.error).toBeDefined();
  });

  it("7. FOLLOWUP47B regression guard: loan money-IN never calls finance_receive_donation and never inflates dashboard totalIncome", async () => {
    const { createLoan, recordLoanPayment } = await import("@/app/actions/loans");

    // Borrow ৳2,000 (taken) + lend ৳1,000 (given) + receive ৳500 repayment (given repayment IN)
    await createLoan({
      id: "ln-reg-taken",
      direction: "taken",
      party_type: "other",
      party_name: "দাতা ক",
      purpose: "জরুরি",
      principal: 2000,
      disbursed_date: "2026-03-01",
    });
    await createLoan({
      id: "ln-reg-given",
      direction: "given",
      party_type: "staff",
      party_name: "উস্তাদ খ",
      purpose: "জরুরি",
      principal: 1000,
      disbursed_date: "2026-03-01",
    });
    await recordLoanPayment({
      id: "pay-reg-in",
      loan_id: "ln-reg-given",
      amount: 500,
      date: "2026-03-02",
    });

    // Zero donation RPCs created
    expect(stHolder.current.donationRpcs).toHaveLength(0);
    expect(stHolder.current.treasuryJournalRpcs).toHaveLength(3);

    // Feed the resulting treasury_journals into dashboardFinance -> totalIncome & totalExpense stay 0, balance = +1500
    const journals = stHolder.current.treasuryJournalRpcs.map((j) => ({
      id: String(j.k),
      posting_date: String(j.d),
      kind: j.kind_,
      from_fund: j.src,
      to_fund: j.dst,
      amount: j.n,
      reason: String(j.memo),
    }));
    const dash = dashboardFinance(
      {
        funds: [{ id: "fund-general", name: "সাধারণ ফান্ড" } as any],
        donations: [],
        expenses: [],
        bazar: [],
        meta: {},
        payments: [],
        journals,
      },
      "2026-03-05"
    );
    expect(dash.totalIncome).toBe(0);
    expect(dash.totalExpense).toBe(0);
    expect(dash.balance).toBe(1500);

    // Static guard: app/actions/loans.ts must not reference finance_receive_donation at all
    const loansActionSrc = readFileSync(
      resolve(process.cwd(), "app/actions/loans.ts"),
      "utf8"
    );
    expect(loansActionSrc).not.toContain("finance_receive_donation");
  });
});
