import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ledgerEntries } from "@/lib/finance/entries";
import { feePortions, receiptFunds } from "@/lib/finance/fee-portions";
import { periodLines } from "@/lib/finance/statement";
import {
  DEFAULT_FUNDS,
  REVIEW_FUND,
  storedFund,
  type FundItem,
} from "@/lib/fund-utils";
import { reconcilePayments } from "@/lib/portal/ledger";

// Realistic tenant catalog where zakat_funds rows use short Bengali names
// (overriding DEFAULT_FUNDS's bilingual parenthetical names).
const tenantFunds: FundItem[] = DEFAULT_FUNDS.map((f) => {
  if (f.id === "fund-general") return { ...f, name: "সাধারণ ফান্ড" };
  if (f.id === "fund-zakat") return { ...f, name: "যাকাত ফান্ড" };
  if (f.id === "fund-lillah") return { ...f, name: "লিল্লাহ বোর্ডিং ফান্ড" };
  if (f.id === "fund-dev") return { ...f, name: "মসজিদ ও উন্নয়ন ফান্ড" };
  return f;
});

const feeTypes = [
  {
    id: "ft_monthly",
    name: "মাসিক বেতন",
    fund_id: "fund-general",
    fund_name: "সাধারণ ফান্ড (General Fund)",
  },
  {
    id: "ft_hostel",
    name: "বোর্ডিং ফি",
    fund_id: "fund-lillah",
    fund_name: "লিল্লাহ বোর্ডিং ফান্ড (Lillah Fund)",
  },
];

const bills = [
  {
    id: "sf-monthly-1",
    student_id: "stu-1",
    fee_type_id: "ft_monthly",
    fund_id: "fund-general",
    fund_name: "সাধারণ ফান্ড",
  },
  {
    id: "sf-hostel-1",
    student_id: "stu-1",
    fee_type_id: "ft_hostel",
    fund_id: "fund-lillah",
    fund_name: "লিল্লাহ বোর্ডিং ফান্ড",
  },
];

describe("FOLLOWUP121-D — Fee receipts and valid donations resolve to their real fund", () => {
  it("resolves MR-2026-00101/102/103 and ZR-2026-0004 to their real funds instead of REVIEW_FUND", () => {
    const payments = [
      // MR-2026-00101: allocation carries bilingual DEFAULT_FUNDS name while tenant catalog has short Bengali name
      {
        id: "pay-101",
        receipt_no: "MR-2026-00101",
        student_id: "stu-1",
        payment_date: "2026-04-01",
        status: "COMPLETED",
        total_amount_received: 1000,
        allocations: [
          {
            student_fee_id: "sf-monthly-1",
            fee_type_id: "ft_monthly",
            fee_type_name: "মাসিক বেতন",
            allocated_amount: 1000,
            fund_id: "fund-general",
            fund_name: "সাধারণ ফান্ড (General Fund)",
          },
        ],
      },
      // MR-2026-00102: allocation has bare SQL default fund_id='fund-general' with fund_name=null, confirmed via fee_type_id
      {
        id: "pay-102",
        receipt_no: "MR-2026-00102",
        student_id: "stu-1",
        payment_date: "2026-04-02",
        status: "COMPLETED",
        total_amount_received: 1500,
        allocations: [
          {
            fee_type_id: "ft_monthly",
            fee_type_name: "মাসিক বেতন",
            allocated_amount: 1500,
            fund_id: "fund-general",
            fund_name: null,
          },
        ],
      },
      // MR-2026-00103: allocation lacks fund_id/fund_name, determinable via student_fee_id -> bill (fund-lillah)
      {
        id: "pay-103",
        receipt_no: "MR-2026-00103",
        student_id: "stu-1",
        payment_date: "2026-04-03",
        status: "COMPLETED",
        total_amount_received: 2000,
        allocations: [
          {
            student_fee_id: "sf-hostel-1",
            fee_type_name: "বোর্ডিং ফি",
            allocated_amount: 2000,
          },
        ],
      },
    ];

    const donations = [
      // ZR-2026-0004: valid Zakat donation with bilingual fund_name + generic donation_type "অনুদান"
      {
        id: "don-zr-0004",
        receipt_no: "ZR-2026-0004",
        donation_date: "2026-04-04",
        amount: 5000,
        fund_id: "fund-zakat",
        fund_name: "যাকাত ফান্ড (Zakat Fund)",
        donation_type: "অনুদান",
        status: "COMPLETED",
      },
      // Decomposed Bengali Unicode (U+09AF + U+09BC "য়") vs precomposed U+09DF "য়" in catalog
      {
        id: "don-dev-nfc",
        receipt_no: "ZR-2026-0005",
        donation_date: "2026-04-05",
        amount: 3000,
        fund_id: "fund-dev",
        fund_name: "মসজিদ ও \u0989\u09a8\u09cd\u09a8\u09af\u09bc\u09a8 ফান্ড",
        status: "COMPLETED",
      },
    ];

    const entries = ledgerEntries({
      funds: tenantFunds,
      donations,
      expenses: [],
      bazar: [],
      meta: {},
      payments,
      bills,
      feeTypes,
    });

    expect(entries.some((e) => e.fund_id === REVIEW_FUND.id)).toBe(false);
    expect(entries.find((e) => e.voucher_no === "MR-2026-00101")?.fund_id).toBe("fund-general");
    expect(entries.find((e) => e.voucher_no === "MR-2026-00102")?.fund_id).toBe("fund-general");
    expect(entries.find((e) => e.voucher_no === "MR-2026-00103")?.fund_id).toBe("fund-lillah");
    expect(entries.find((e) => e.voucher_no === "ZR-2026-0004")?.fund_id).toBe("fund-zakat");
    expect(entries.find((e) => e.voucher_no === "ZR-2026-0005")?.fund_id).toBe("fund-dev");

    // periodLines also resolves identically when bills & feeTypes are forwarded
    const lines = periodLines({
      funds: tenantFunds,
      start: "2026-04-01",
      end: "2026-04-30",
      donations,
      expenses: [],
      bazar: [],
      meta: {},
      payments,
      bills,
      feeTypes,
    });
    expect(lines.find((l) => l.fundId === REVIEW_FUND.id)).toBeUndefined();
    expect(lines.find((l) => l.fundId === "fund-general")?.totalIncome).toBe(2500);
    expect(lines.find((l) => l.fundId === "fund-lillah")?.totalIncome).toBe(2000);
    expect(lines.find((l) => l.fundId === "fund-zakat")?.totalIncome).toBe(5000);
    expect(lines.find((l) => l.fundId === "fund-dev")?.totalIncome).toBe(3000);
  });

  it("fixes reconcilePayments false positives (non-COMPLETED active legacy status & multi-head mirrors) while keeping genuine conflicts flagged", () => {
    // 1. Legacy payment with missing/PAID status paired with legacy fees row status='PAID' -> NOT falsely flagged
    const paidStored = {
      id: "pay-legacy-status",
      receipt_no: "MR-2026-00104",
      student_id: "stu-1",
      status: "PAID",
      db_fee_id: "fee-104",
      total_amount_received: 800,
    };
    const paidLegacy = {
      id: "fee-104",
      student_id: "stu-1",
      status: "PAID",
      amount: 800,
      notes: "[রসিদ নং: MR-2026-00104]",
    };
    const reconciled1 = reconcilePayments([paidStored], [paidLegacy], true);
    expect(reconciled1).toHaveLength(1);
    expect(reconciled1[0].finance_review_reason).toBeUndefined();

    // 2. Clean multi-head legacy mirror (2 fees rows for same student & receipt summing to 1500) -> matched cleanly
    const multiHeadPayment = {
      id: "pay-multi-head",
      receipt_no: "MR-2026-00105",
      student_id: "stu-1",
      status: "COMPLETED",
      total_amount_received: 1500,
    };
    const legacyHeads = [
      { id: "fee-105a", student_id: "stu-1", amount: 1000, notes: "[রিসিট: MR-2026-00105] বেতন" },
      { id: "fee-105b", student_id: "stu-1", amount: 500, notes: "[রিসিট: MR-2026-00105] বোর্ডিং" },
    ];
    const reconciled2 = reconcilePayments([multiHeadPayment], legacyHeads, true);
    expect(reconciled2).toHaveLength(1);
    expect(reconciled2[0].id).toBe("pay-multi-head");
    expect(reconciled2[0].finance_review_reason).toBeUndefined();

    // 3. Multi-head rows with WRONG sum (1400 !== 1500) -> STILL flagged as conflict!
    const badHeads = [
      { id: "fee-106a", student_id: "stu-1", amount: 1000, notes: "[রিসিট: MR-2026-00106]" },
      { id: "fee-106b", student_id: "stu-1", amount: 400, notes: "[রিসিট: MR-2026-00106]" },
    ];
    const reconciledBad = reconcilePayments(
      [{ ...multiHeadPayment, id: "pay-bad-sum", receipt_no: "MR-2026-00106" }],
      badHeads,
      true,
    );
    expect(reconciledBad.every((r) => Boolean(r.finance_review_reason))).toBe(true);

    // 4. Active vs VOID status disagreement -> STILL flagged!
    const voidConflict = reconcilePayments(
      [{ ...paidStored, id: "pay-void-mismatch", status: "COMPLETED", db_fee_id: "fee-void-1" }],
      [{ ...paidLegacy, id: "fee-void-1", status: "VOID" }],
      true,
    );
    expect(voidConflict[0].finance_review_reason).toBeTruthy();
  });

  it("never weakens genuine ambiguous or contradictory receipt protection — those stay in REVIEW_FUND", () => {
    // 1. Bare SQL default on donation with no fund_name or donation_type -> undefined (REVIEW_FUND)
    expect(
      storedFund(tenantFunds, { fund_id: "fund-general", fund_name: null, donation_type: null }),
    ).toBeUndefined();

    // 2. Contradictory fund_id vs donation_type -> undefined (REVIEW_FUND)
    expect(
      storedFund(tenantFunds, { fund_id: "fund-general", donation_type: "Zakat" }),
    ).toBeUndefined();

    // 3. Contradictory allocation: bare fund-general on allocation while linked bill is fund-lillah -> stays REVIEW_FUND
    const conflictReceipt = {
      id: "pay-conflict",
      total_amount_received: 2000,
      allocations: [
        {
          student_fee_id: "sf-hostel-1",
          allocated_amount: 2000,
          fund_id: "fund-general",
          fund_name: null,
        },
      ],
    };
    expect(receiptFunds(conflictReceipt, tenantFunds, { bills, feeTypes })).toEqual([
      { id: REVIEW_FUND.id, name: REVIEW_FUND.name, amount: 2000 },
    ]);

    // 4. Free-text fee_type_name ("Hostel") with NO foreign key and NO fund_id -> stays REVIEW_FUND
    const untaggedReceipt = {
      id: "pay-untagged",
      total_amount_received: 500,
      allocations: [{ fee_type_name: "Hostel", allocated_amount: 500 }],
    };
    expect(feePortions(untaggedReceipt, tenantFunds, { bills, feeTypes })[0].fund).toBeUndefined();
  });

  it("exposes REVIEW_FUND as a selectable option in Accounting Reports page when review bucket has entries/balance", () => {
    const reportsPageSrc = readFileSync(
      resolve(process.cwd(), "app/dashboard/accounting/reports/page.tsx"),
      "utf8",
    );
    expect(reportsPageSrc).toContain("REVIEW_FUND");
    expect(reportsPageSrc).toContain("hasReviewBucket");
    expect(reportsPageSrc).toContain("filterFunds.map");
  });
});
