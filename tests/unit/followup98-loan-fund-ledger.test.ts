import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  journalLegs,
  journalNames,
  resolveJournalCategory,
  type Journal,
} from "@/lib/finance/journal";
import { resolveLoanDisplayNo } from "@/lib/loans";

const tenant = "madrasa-loan-ledger-98";
const devFund = {
  id: "fund-dev",
  name: "উন্নয়ন ফান্ড",
  code: "DEV",
  category: "Development",
  is_active: true,
};

let mockBooks: any = {};

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: vi.fn(async () => ({
    allowed: true,
    userId: "admin-1",
    madrasaId: tenant,
    roles: ["super_admin"],
    permissions: ["finance.view", "salary.view"],
    logAudit: async () => {},
  })),
  salaryAccess: () => true,
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: vi.fn(async () => tenant),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({})),
  createAdminClient: vi.fn(async () => ({})),
  getAuthUser: vi.fn(async () => ({ id: "admin-1", email: "admin@test.org" })),
}));

vi.mock("@/lib/data-access-guards", () => ({
  getCurrentUserMaskingContext: vi.fn(async () => ({ allowUnmasked: true })),
}));

vi.mock("@/lib/finance/read-books", () => ({
  readBooks: vi.fn(async () => mockBooks),
}));

vi.mock("@/lib/fee-store", () => ({
  getFeeMetadata: vi.fn(async () => ({
    fee_types: [],
    fee_structures: [],
    student_fees: [],
    payments: [],
    discounts: [],
    audit_logs: [],
    receipt_counter: 0,
    student_profiles: {},
  })),
}));

import { getFundLedgerData, getFundOverview } from "@/app/actions/zakat";

describe("FOLLOWUP98 Part B — Loan journal category mapping", () => {
  it("maps the three loan memo prefixes to specific Bengali loan categories", () => {
    expect(resolveJournalCategory("ADJUST_IN", "[ঋণ গ্রহণ] করিম সাহেব — ভবন নির্মাণ (LN-00001)")).toBe(
      "ঋণ গ্রহণ"
    );
    expect(resolveJournalCategory("ADJUST_OUT", "[ঋণ প্রদান] মাওলানা হাসান — চিকিৎসা (LN-00002)")).toBe(
      "ঋণ প্রদান"
    );
    expect(resolveJournalCategory("ADJUST_IN", "[ঋণ পরিশোধ] মাওলানা হাসান — কিস্তি (LP-00001)")).toBe(
      "ঋণ পরিশোধ"
    );
    expect(resolveJournalCategory("ADJUST_OUT", "[ঋণ পরিশোধ] করিম সাহেব — কিস্তি (LP-00002)")).toBe(
      "ঋণ পরিশোধ"
    );
  });

  it("keeps existing generic labels for transfer, opening, and non-loan adjustments", () => {
    expect(resolveJournalCategory("TRANSFER", "সাধারণ থেকে উন্নয়ন")).toBe(journalNames.TRANSFER);
    expect(resolveJournalCategory("OPENING", "বছরের শুরু")).toBe(journalNames.OPENING);
    expect(resolveJournalCategory("ADJUST_IN", "হিসাব সমন্বয়")).toBe(journalNames.ADJUST_IN);
    expect(resolveJournalCategory("ADJUST_OUT", "ব্যাংক চার্জ সমন্বয়")).toBe(
      journalNames.ADJUST_OUT
    );
  });

  it("applies loan categories inside journalLegs while preserving notes and JV- voucher_no", () => {
    const journals: Journal[] = [
      {
        id: "loan-uuid-1",
        posting_date: "2026-12-01",
        kind: "ADJUST_IN",
        from_fund: null,
        to_fund: devFund.id,
        amount: 5000,
        reason: "[ঋণ গ্রহণ] হাজী সাহেব — নির্মাণ (LN-00001)",
      },
      {
        id: "loan-uuid-2",
        posting_date: "2026-12-02",
        kind: "ADJUST_OUT",
        from_fund: devFund.id,
        to_fund: null,
        amount: 1200,
        reason: "[ঋণ পরিশোধ] হাজী সাহেব — প্রথম কিস্তি (LP-00001)",
      },
      {
        id: "adj-uuid-3",
        posting_date: "2026-12-03",
        kind: "ADJUST_IN",
        from_fund: null,
        to_fund: devFund.id,
        amount: 300,
        reason: "সাধারণ সমন্বয়",
      },
    ];

    const legs = journalLegs(journals, [devFund as any]);
    expect(legs).toHaveLength(3);
    expect(legs[0]).toMatchObject({
      voucher_no: "JV-loan-uuid-1",
      category: "ঋণ গ্রহণ",
      notes: "[ঋণ গ্রহণ] হাজী সাহেব — নির্মাণ (LN-00001)",
      type: "JOURNAL_IN",
      delta: 5000,
    });
    expect(legs[1]).toMatchObject({
      voucher_no: "JV-loan-uuid-2",
      category: "ঋণ পরিশোধ",
      notes: "[ঋণ পরিশোধ] হাজী সাহেব — প্রথম কিস্তি (LP-00001)",
      type: "JOURNAL_OUT",
      delta: -1200,
    });
    expect(legs[2]).toMatchObject({
      voucher_no: "JV-adj-uuid-3",
      category: "জমা সমন্বয়",
      notes: "সাধারণ সমন্বয়",
      type: "JOURNAL_IN",
      delta: 300,
    });
  });
});

describe("FOLLOWUP98 Part A — getFundLedgerData and getFundOverview totals include journal legs", () => {
  beforeEach(() => {
    mockBooks = {
      funds: [devFund],
      donations: [
        {
          id: "don-1",
          madrasa_id: tenant,
          fund_id: devFund.id,
          fund_name: devFund.name,
          amount: 3000,
          donation_date: "2026-12-01",
          receipt_no: "DON-001",
          donor_name: "দাতা ১",
          status: "COMPLETED",
        },
        {
          id: "don-void",
          madrasa_id: tenant,
          fund_id: devFund.id,
          fund_name: devFund.name,
          amount: 999,
          donation_date: "2026-12-01",
          receipt_no: "DON-002",
          donor_name: "বাতিল দাতা",
          status: "VOID",
        },
      ],
      expenses: [
        {
          id: "exp-1",
          madrasa_id: tenant,
          fund_id: devFund.id,
          fund_name: devFund.name,
          amount: 500,
          expense_date: "2026-12-02",
          voucher_no: "EXP-001",
          category: "মেরামত",
          status: "COMPLETED",
        },
      ],
      bazar: [],
      payments: [],
      meta: {},
      journals: [
        {
          id: "ln-taken-1",
          posting_date: "2026-12-03",
          kind: "ADJUST_IN",
          from_fund: null,
          to_fund: devFund.id,
          amount: 5000,
          reason: "[ঋণ গ্রহণ] করিম সাহেব — নির্মাণ (LN-00001)",
        },
        {
          id: "ln-repay-1",
          posting_date: "2026-12-04",
          kind: "ADJUST_OUT",
          from_fund: devFund.id,
          to_fund: null,
          amount: 1500,
          reason: "[ঋণ পরিশোধ] করিম সাহেব — কিস্তি ১ (LP-00001)",
        },
      ],
    };
  });

  it("includes loan journal legs in getFundLedgerData totalInflow/totalOutflow while preserving exact currentBalance and VOID exclusion", async () => {
    const ledger = await getFundLedgerData(devFund.id);

    // Donations (3000, VOID 999 excluded) + Loan taken (5000) = 8000
    expect(ledger.totalInflow).toBe(8000);
    // Expense (500) + Loan repayment out (1500) = 2000
    expect(ledger.totalOutflow).toBe(2000);
    // Balance unchanged: 3000 - 500 + 5000 - 1500 = 6000 === 8000 - 2000
    expect(ledger.currentBalance).toBe(6000);
    expect(ledger.totalInflow - ledger.totalOutflow).toBe(ledger.currentBalance);

    // Loan rows carry recognized Bengali categories
    const takenRow = ledger.transactions.find((t) => t.voucher_no === "JV-ln-taken-1");
    const repayRow = ledger.transactions.find((t) => t.voucher_no === "JV-ln-repay-1");
    expect(takenRow?.category).toBe("ঋণ গ্রহণ");
    expect(repayRow?.category).toBe("ঋণ পরিশোধ");
  });

  it("keeps getFundOverview income/expense strictly ledger-based with loan journals separated as movement while preserving exact current_balance", async () => {
    const overview = await getFundOverview();
    const fund = overview.funds.find((f) => f.id === devFund.id)!;

    // FOLLOWUP121-C: journals are movement (matching periodLines), NOT income/expense
    expect(fund.total_collected).toBe(3000);
    expect(fund.total_expense).toBe(500);
    expect(fund.journal_in).toBe(5000);
    expect(fund.journal_out).toBe(1500);
    expect(fund.net_movement).toBe(3500);
    expect(fund.current_balance).toBe(6000);
    // Journals must never be counted as donations
    expect(fund.donations_count).toBe(1);
  });
});

describe("FOLLOWUP98 Part C — Loan number display resolution", () => {
  it("shows persisted LN- receipt_no when present and derives legacy LN-<8-hex> for older UUID loans", () => {
    expect(
      resolveLoanDisplayNo({ id: "0226f0d9-aaaa-bbbb-cccc-1234567890ab", receipt_no: "LN-00005" })
    ).toBe("LN-00005");

    expect(
      resolveLoanDisplayNo({ id: "0226f0d9-aaaa-bbbb-cccc-1234567890ab" })
    ).toBe("LN-0226F0D9");

    expect(resolveLoanDisplayNo({ id: "" })).toBe("");
  });
});
