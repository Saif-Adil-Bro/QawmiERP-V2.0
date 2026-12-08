import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { periodLines } from "@/lib/finance/statement";
import { REVIEW_FUND, type DonorItem, type FundItem } from "@/lib/fund-utils";
import {
  normalizeDonorType,
  summarizeZakatReportDonations,
} from "@/lib/zakat-report-totals";

const tenant = "madrasa-f121c";

const fundsFixture: FundItem[] = [
  { id: "fund-general", name: "সাধারণ ফান্ড", code: "GEN", category: "General", is_active: true },
  { id: "fund-zakat", name: "যাকাত ফান্ড", code: "ZKT", category: "Zakat", is_active: true },
  { id: "fund-lillah", name: "লিল্লাহ ফান্ড", code: "LIL", category: "Lillah", is_active: true },
];

const donorsFixture: DonorItem[] = [
  { id: "donor-m1", name: "মাসিক দাতা ১", donor_type: "Monthly" },
  { id: "donor-a1", name: "আজীবন দাতা ১", donor_type: "Annual" },
  { id: "donor-o1", name: "এককালীন দাতা ১", donor_type: "OneTime" },
];

let mockBooks: any = {};

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: vi.fn(async () => ({
    allowed: true,
    userId: "admin-121c",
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

vi.mock("@/lib/supabase/server", () => {
  const fakeDb = {
    from: (table: string) => ({
      select: () => ({
        eq: () => {
          const rows =
            table === "donors"
              ? donorsFixture.map((d) => ({ ...d, madrasa_id: tenant }))
              : [];
          const res = { data: rows, error: null };
          return {
            order: async () => res,
            range: async () => res,
            then: (resolve: any) => Promise.resolve(res).then(resolve),
          };
        },
      }),
    }),
  };
  return {
    createClient: vi.fn(async () => fakeDb),
    createAdminClient: vi.fn(async () => fakeDb),
    getAuthUser: vi.fn(async () => ({ id: "admin-121c", email: "admin@test.org" })),
  };
});

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async () => ({})),
  saveMadrasaMetadata: vi.fn(async () => true),
}));

vi.mock("@/lib/data-access-guards", () => ({
  getCurrentUserMaskingContext: vi.fn(async () => ({ allowUnmasked: true })),
  maskDonorSensitiveFields: (d: any) => d,
}));

vi.mock("@/lib/finance/read-books", () => ({
  readBooks: vi.fn(async (_t: string, _rf: any, incomeOnly = false) =>
    incomeOnly
      ? { ...mockBooks, expenses: [], bazar: [], journals: [] }
      : mockBooks,
  ),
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

import {
  getDonations,
  getFundOverview,
  getZakatReportStats,
} from "@/app/actions/zakat";
import ReportsClient from "@/app/dashboard/zakat/reports/ReportsClient";

describe("FOLLOWUP121-C — Zakat report single-source totals & journals as movement", () => {
  beforeEach(() => {
    // Fixture reproducing F119 R1 conditions:
    // - Active income: Monthly 10,000 + Annual 12,000 + OneTime 6,305 + 2 review-bucket receipts (200 + 300 = 500) = 28,805
    // - Voided donation (5,000) excluded everywhere
    // - Active expenses: 20,000 (General) + 7,100 (Zakat) = 27,100 -> Collection - Expense = +1,705
    // - Journals: Transfer 2,000 (General -> Lillah, net 0 across funds) + Loan Given ADJUST_OUT 3,000 (General)
    //   -> Total net movement = -3,000
    //   -> Net balance = 28,805 - 27,100 + (-3,000) = -1,295 (exact reconciliation!)
    mockBooks = {
      funds: fundsFixture,
      donations: [
        {
          id: "d-m1",
          madrasa_id: tenant,
          donor_id: "donor-m1",
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড",
          amount: 10000,
          donation_date: "2026-04-01",
          receipt_no: "ZR-2026-0001",
          status: "COMPLETED",
          donors: { id: "donor-m1", name: "মাসিক দাতা ১", donor_type: "Monthly" },
        },
        {
          id: "d-a1",
          madrasa_id: tenant,
          donor_id: "donor-a1",
          fund_id: "fund-zakat",
          fund_name: "যাকাত ফান্ড",
          amount: 12000,
          donation_date: "2026-04-02",
          receipt_no: "ZR-2026-0002",
          status: "COMPLETED",
          donors: { id: "donor-a1", name: "আজীবন দাতা ১", donor_type: "Annual" },
        },
        {
          id: "d-o1",
          madrasa_id: tenant,
          donor_id: "donor-o1",
          fund_id: "fund-lillah",
          fund_name: "লিল্লাহ ফান্ড",
          amount: 6305,
          donation_date: "2026-04-03",
          receipt_no: "ZR-2026-0003",
          status: "COMPLETED",
          donors: { id: "donor-o1", name: "এককালীন দাতা ১", donor_type: "OneTime" },
        },
        {
          id: "d-void",
          madrasa_id: tenant,
          donor_id: "donor-m1",
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড",
          amount: 5000,
          donation_date: "2026-04-04",
          receipt_no: "ZR-2026-0004",
          status: "VOID",
          donors: { id: "donor-m1", name: "মাসিক দাতা ১", donor_type: "Monthly" },
        },
        // TWO review-bucket receipts (missing fund_id) — BOTH must be accounted for in fundBreakdown & netBalance
        {
          id: "d-rev-1",
          madrasa_id: tenant,
          fund_id: "fund-deleted-unknown",
          amount: 200,
          donation_date: "2026-04-05",
          receipt_no: "ZR-2026-0005",
          status: "COMPLETED",
          donors: { name: "অনিশ্চিত দাতা ১" },
        },
        {
          id: "d-rev-2",
          madrasa_id: tenant,
          fund_id: "fund-deleted-unknown",
          amount: 300,
          donation_date: "2026-04-06",
          receipt_no: "ZR-2026-0006",
          status: "COMPLETED",
          donors: { name: "অনিশ্চিত দাতা ২" },
        },
      ],
      expenses: [
        {
          id: "exp-1",
          madrasa_id: tenant,
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড",
          amount: 20000,
          expense_date: "2026-04-07",
          voucher_no: "EXP-001",
          category: "বেতন",
          status: "COMPLETED",
        },
        {
          id: "exp-2",
          madrasa_id: tenant,
          fund_id: "fund-zakat",
          fund_name: "যাকাত ফান্ড",
          amount: 7100,
          expense_date: "2026-04-08",
          voucher_no: "EXP-002",
          category: "বৃত্তি",
          status: "COMPLETED",
        },
      ],
      bazar: [],
      payments: [],
      meta: {},
      journals: [
        {
          id: "j-transfer-1",
          posting_date: "2026-04-09",
          kind: "TRANSFER",
          from_fund: "fund-general",
          to_fund: "fund-lillah",
          amount: 2000,
          reason: "বোর্ডিং সহায়তা স্থানান্তর",
        },
        {
          id: "j-loan-1",
          posting_date: "2026-04-10",
          kind: "ADJUST_OUT",
          from_fund: "fund-general",
          to_fund: null,
          amount: 3000,
          reason: "[ঋণ প্রদান] মাওলানা হাসান — জরুরি (LN-00001)",
        },
      ],
    };
  });

  it("loadFundOverview agrees identically with periodLines — journals are separate movement, NOT income/expense", async () => {
    const overview = await getFundOverview();
    const lines = periodLines({
      funds: mockBooks.funds,
      start: "2026-01-01",
      end: "2026-12-31",
      donations: mockBooks.donations,
      expenses: mockBooks.expenses,
      bazar: mockBooks.bazar,
      meta: mockBooks.meta,
      payments: mockBooks.payments,
      journals: mockBooks.journals,
    });

    for (const f of overview.funds) {
      const line = lines.find((l) => l.fundId === f.id)!;
      expect(f.total_collected).toBe(line.totalIncome);
      expect(f.total_expense).toBe(line.totalExpense);
      expect(f.net_movement).toBe(line.movement || 0);
      expect(f.current_balance).toBe(line.closingBalance);
    }

    // Specifically verify General fund: 10,000 income, 20,000 expense, -5,000 movement (transfer -2,000 + loan -3,000) -> -15,000 balance
    const gen = overview.funds.find((f) => f.id === "fund-general")!;
    expect(gen).toMatchObject({
      total_collected: 10000,
      total_expense: 20000,
      journal_in: 0,
      journal_out: 5000,
      net_movement: -5000,
      current_balance: -15000,
    });

    // Lillah fund: 6,305 income, 0 expense, +2,000 transfer movement -> 8,305 balance (NOT 8,305 collected!)
    const lillah = overview.funds.find((f) => f.id === "fund-lillah")!;
    expect(lillah).toMatchObject({
      total_collected: 6305,
      total_expense: 0,
      journal_in: 2000,
      journal_out: 0,
      net_movement: 2000,
      current_balance: 8305,
    });
  });

  it("proves single-source agreement across header grandTotal, donor-type cards, per-fund table, movement, netBalance, and collection log", async () => {
    const [stats, donations] = await Promise.all([
      getZakatReportStats(),
      getDonations(),
    ]);
    expect(stats).not.toBeNull();

    const donorTypeMap = new Map(
      donorsFixture.map((d) => [d.id, normalizeDonorType(d.donor_type)]),
    );
    const logSummary = summarizeZakatReportDonations(donations, donorTypeMap);

    // 1. Header total collection === collection log active total === sum(donorTypeStats) === sum(fundBreakdown.total)
    const donorTypeSum =
      stats!.donorTypeStats.monthly.collected +
      stats!.donorTypeStats.annual.collected +
      stats!.donorTypeStats.oneTime.collected;
    const fundTotalSum = stats!.fundBreakdown.reduce((s, f) => s + f.total, 0);

    expect(stats!.grandTotal).toBe(28805);
    expect(logSummary.totalAmount).toBe(28805);
    expect(donorTypeSum).toBe(28805);
    expect(fundTotalSum).toBe(28805);

    // 2. Donor-type breakdown matches log summary identically (including donor_type preserved on getDonations)
    expect(stats!.donorTypeStats.monthly.collected).toBe(10000);
    expect(stats!.donorTypeStats.annual.collected).toBe(12000);
    expect(stats!.donorTypeStats.oneTime.collected).toBe(6805); // 6305 + 200 + 300
    expect(logSummary.monthlyAmount).toBe(stats!.donorTypeStats.monthly.collected);
    expect(logSummary.annualAmount).toBe(stats!.donorTypeStats.annual.collected);
    expect(logSummary.oneTimeAmount).toBe(stats!.donorTypeStats.oneTime.collected);
    expect(donations.find((d) => d.id === "d-m1")?.donors?.donor_type).toBe("Monthly");
    expect(donations.find((d) => d.id === "d-a1")?.donors?.donor_type).toBe("Annual");

    // 3. BOTH review-bucket receipts (200 + 300 = 500) aggregated into ONE REVIEW_FUND row (no silent drop)
    const reviewRow = stats!.fundBreakdown.find((f) => f.id === REVIEW_FUND.id);
    expect(reviewRow).toMatchObject({
      total: 500,
      expense: 0,
      netMovement: 0,
      netBalance: 500,
      count: 2,
    });

    // 4. Expense, journal movement, and net balance reconcile to exact taka:
    //    28,805 - 27,100 + (-3,000) = -1,295 (NO unexplained 1,705 vs -1,295 mismatch!)
    const fundExpenseSum = stats!.fundBreakdown.reduce((s, f) => s + f.expense, 0);
    const fundMovementSum = stats!.fundBreakdown.reduce((s, f) => s + f.netMovement, 0);
    const fundNetSum = stats!.fundBreakdown.reduce((s, f) => s + f.netBalance, 0);

    expect(stats!.totalExpense).toBe(27100);
    expect(fundExpenseSum).toBe(27100);
    expect(stats!.totalMovement).toBe(-3000);
    expect(fundMovementSum).toBe(-3000);
    expect(stats!.netBalance).toBe(-1295);
    expect(fundNetSum).toBe(-1295);
    expect(stats!.grandTotal - stats!.totalExpense + stats!.totalMovement).toBe(stats!.netBalance);

    // 5. Every single fund row obeys total - expense + netMovement === netBalance
    for (const fb of stats!.fundBreakdown) {
      expect(fb.total - fb.expense + fb.netMovement).toBe(fb.netBalance);
    }

    // 6. Active receipt count matches across header, log, and sum of fundBreakdown counts
    const fundCountSum = stats!.fundBreakdown.reduce((s, f) => s + f.count, 0);
    expect(stats!.totalCollectionsCount).toBe(5);
    expect(logSummary.activeCount).toBe(5);
    expect(fundCountSum).toBe(5);

    // 7. ReportsClient renders unified totals, journal movement indicator, and review bucket filter option
    const html = renderToStaticMarkup(
      React.createElement(ReportsClient, {
        stats,
        funds: fundsFixture,
        donors: donorsFixture,
        donations,
        madrasaInfo: { name: "টেস্ট মাদরাসা" },
      }),
    );
    expect(html).toContain("২৮,৮০৫");
    expect(html).toContain("জার্নাল সমন্বয়");
    expect(html).toContain("৩,০০০");
    expect(html).toContain(REVIEW_FUND.name);
  });
});
