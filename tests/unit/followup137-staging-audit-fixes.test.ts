import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { DEFAULT_FUNDS, REVIEW_FUND, type FundItem } from "@/lib/fund-utils";
import { isDonationIncomeEntry, ledgerEntries, type Books } from "@/lib/finance/entries";
import { dashboardFinance } from "@/lib/finance/dashboard";
import { aggregateFundOverview, aggregateZakatReportStats } from "@/lib/zakat-report-totals";
import {
  detectPaymentVoidSpikes,
  detectUnverifiedFundRecords,
} from "@/lib/anomaly-detection";
import {
  classifyStudentDivision,
  classifyStudentFeeCategory,
  computeDivisionBreakdown,
  matchesStudentDivisionFilter,
} from "@/lib/student-utils";
import { mergeMadrasaMetadataPatch } from "@/lib/sessions";
import { getFullDemoDataset } from "@/lib/demo-data";
import { reconcilePayments, studentLedger } from "@/lib/portal/ledger";
import { notices as queryPortalNotices } from "@/lib/portal/queries";
import {
  extractHolidayRefId,
  resolveNoticeHolidayDisplay,
  stripHolidayRefTag,
} from "@/lib/holidays";
import { projectSinglePublicNotice } from "@/lib/public-website";
import {
  isValidPublicImageUrl,
  SafePublicLogo,
} from "@/components/public-website/SafePublicImage";

// ---------------------------------------------------------------------------
// PART A — Donation audit excludes student fee receipts
// ---------------------------------------------------------------------------

describe("FOLLOWUP137 Part A — Donation audit excludes student fee receipts", () => {
  const funds: FundItem[] = [
    { id: "fund-general", name: "সাধারণ ফান্ড (General Fund)", code: "GEN", category: "General", is_active: true },
    { id: "fund-zakat", name: "যাকাত ফান্ড (Zakat Fund)", code: "ZKT", category: "Zakat", is_active: true },
  ];

  it("mixed fee + donation ledger: donation audit contains donations only and totals equal donation rows", () => {
    const books: Books = {
      funds,
      donations: [
        {
          id: "don-1",
          madrasa_id: "m1",
          donor_id: "donor-1",
          fund_id: "fund-zakat",
          fund_name: "যাকাত ফান্ড (Zakat Fund)",
          amount: 12000,
          donation_date: "2026-12-10",
          receipt_no: "ZR-2026-0001",
          status: "COMPLETED",
          donors: { id: "donor-1", name: "হাজী করিম", donor_type: "Annual" },
        },
        {
          id: "don-2",
          madrasa_id: "m1",
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড (General Fund)",
          amount: 3000,
          donation_date: "2026-12-11",
          receipt_no: "ZR-2026-0002",
          status: "COMPLETED",
          donors: { name: "আব্দুল্লাহ", donor_type: "OneTime" },
        },
      ],
      expenses: [],
      bazar: [],
      meta: {},
      payments: [
        {
          id: "pay-1",
          receipt_no: "MR-2026-0001",
          student_id: "stu-1",
          student_name: "আহমেদ",
          total_amount_received: 4000,
          payment_date: "2026-12-12",
          status: "COMPLETED",
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড (General Fund)",
          allocations: [
            {
              fee_type_name: "মাসিক বেতন",
              allocated_amount: 4000,
              fund_id: "fund-general",
              fund_name: "সাধারণ ফান্ড (General Fund)",
            },
          ],
        },
      ],
    };

    const allEntries = ledgerEntries(books);
    // Fund ledger still includes the student fee entry
    expect(allEntries.some((e) => e.source === "fee")).toBe(true);

    // Donation filter excludes fee entries
    const donationEntries = allEntries.filter(isDonationIncomeEntry);
    expect(donationEntries).toHaveLength(2);
    expect(donationEntries.every((e) => e.source !== "fee")).toBe(true);

    const incomeDonations = donationEntries.map((e) => ({
      id: e.id,
      amount: e.amount,
      donation_type: e.fund_name,
      fund_id: e.fund_id,
      fund_name: e.fund_name,
      donation_date: e.date,
      receipt_no: e.voucher_no,
      status: e.status,
      donors: { id: e.donor_id, name: e.source_or_recipient, donor_type: e.donor_type as any },
    }));

    const stats = aggregateZakatReportStats({
      funds,
      entries: allEntries,
      legs: [],
      donors: [{ id: "donor-1", name: "হাজী করিম", donor_type: "Annual" }],
      incomeDonations,
    });

    expect(stats.grandTotal).toBe(15000);
    expect(stats.totalCollectionsCount).toBe(2);
    expect(stats.recentDonations).toHaveLength(2);
    expect(stats.fundBreakdown.reduce((s, f) => s + f.total, 0)).toBe(15000);
    expect(stats.feeCollectionTotal).toBe(4000);
    expect(
      stats.donorTypeStats.monthly.collected +
        stats.donorTypeStats.annual.collected +
        stats.donorTypeStats.oneTime.collected,
    ).toBe(stats.grandTotal);
  });

  it("fee-only tenant: donation audit is empty and totals are ৳0 while feeCollectionTotal stays separate", () => {
    const books: Books = {
      funds,
      donations: [],
      expenses: [],
      bazar: [],
      meta: {},
      payments: [
        {
          id: "pay-only-1",
          receipt_no: "MR-2026-0001",
          student_id: "stu-1",
          student_name: "আহমেদ",
          total_amount_received: 6800,
          payment_date: "2026-12-12",
          status: "COMPLETED",
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড (General Fund)",
          allocations: [
            {
              fee_type_name: "মাসিক বেতন",
              allocated_amount: 6800,
              fund_id: "fund-general",
              fund_name: "সাধারণ ফান্ড (General Fund)",
            },
          ],
        },
      ],
    };

    const allEntries = ledgerEntries(books);
    expect(allEntries.filter(isDonationIncomeEntry)).toEqual([]);

    const stats = aggregateZakatReportStats({
      funds,
      entries: allEntries,
      legs: [],
      donors: [],
      incomeDonations: [],
    });

    expect(stats.grandTotal).toBe(0);
    expect(stats.totalCollectionsCount).toBe(0);
    expect(stats.recentDonations).toEqual([]);
    expect(stats.fundBreakdown.every((f) => f.total === 0)).toBe(true);
    expect(stats.feeCollectionTotal).toBe(6800);
  });
});

// ---------------------------------------------------------------------------
// PART B — Anomaly scanner (schema fix, loud errors, UNVERIFIED_FUND_RECORDS, no-period)
// ---------------------------------------------------------------------------

describe("FOLLOWUP137 Part B — Anomaly scanner fixes", () => {
  it("detectUnverifiedFundRecords flags active review-bucket entries with exact count and total, ignoring VOID", () => {
    const anoms = detectUnverifiedFundRecords(
      [
        {
          id: "e1",
          fund_id: REVIEW_FUND.id,
          amount: 1500,
          date: "2026-12-14",
          voucher_no: "MR-2026-0001",
          income: true,
          source: "fee",
          status: "COMPLETED",
          reason: "ফান্ডের তথ্য অনুপস্থিত",
        },
        {
          id: "e2",
          fund_id: "fund-unknown",
          amount: 2500,
          date: "2026-12-14",
          voucher_no: "MR-2026-0002",
          income: true,
          source: "fee",
          status: "COMPLETED",
        },
        {
          id: "e-void",
          fund_id: REVIEW_FUND.id,
          amount: 9999,
          date: "2026-12-14",
          voucher_no: "MR-VOID",
          income: true,
          source: "fee",
          status: "VOID",
          reason: "বাতিল",
        },
        {
          id: "e-ok",
          fund_id: "fund-general",
          amount: 5000,
          date: "2026-12-14",
          voucher_no: "ZR-001",
          income: true,
          source: "donation",
          status: "COMPLETED",
        },
      ],
      "2026-12-16",
      new Set(["fund-general"]),
    );

    expect(anoms).toHaveLength(1);
    expect(anoms[0].anomalyType).toBe("UNVERIFIED_FUND_RECORDS");
    expect(anoms[0].metricValue).toBe(4000);
    expect((anoms[0].metadata as any).count).toBe(2);
    expect((anoms[0].metadata as any).totalAmount).toBe(4000);
  });

  it("detectPaymentVoidSpikes handles VOIDED status alongside VOID/REVERSED", () => {
    const anoms = detectPaymentVoidSpikes(
      [
        { id: "p1", status: "VOIDED", amount: 1500, payment_date: "2026-12-15" },
        { id: "p2", status: "VOID", amount: 1200, payment_date: "2026-12-15" },
        { id: "p3", status: "REVERSED", amount: 1800, payment_date: "2026-12-15" },
      ],
      { maxVoidCountPerDay: 3 },
    );
    expect(anoms).toHaveLength(1);
    expect((anoms[0].metadata as any).voidAmount).toBe(4500);
  });

  it("runFinancialAnomalyScan uses fee_payments.total_amount_received, omits approval_requests.requester_id, surfaces query errors loudly, detects UNVERIFIED_FUND_RECORDS, and marks no-period MISSING_STUDENT_INVOICE as skipped", async () => {
    vi.resetModules();
    const capturedSelects: Record<string, string> = {};

    const makeChain = (table: string, result: { data: any; error: any }) => {
      const chain: any = {
        select(sel: string) {
          capturedSelects[table] = sel;
          return chain;
        },
        eq() { return chain; },
        neq() { return chain; },
        gte() { return chain; },
        in() { return chain; },
        order() { return chain; },
        limit() { return chain; },
        insert() { return chain; },
        update() { return chain; },
        then(resolve: any, reject: any) {
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return chain;
    };

    const mockAdmin = {
      from: (table: string) => {
        if (table === "bazar_expenses") {
          return makeChain(table, {
            data: null,
            error: { code: "42703", message: "simulated bazar query failure" },
          });
        }
        if (table === "fee_payments") {
          return makeChain(table, {
            data: [
              { id: "fp1", status: "VOID", total_amount_received: 1500, payment_date: "2026-12-15", created_at: "2026-12-15T10:00:00Z" },
              { id: "fp2", status: "REVERSED", total_amount_received: 2000, payment_date: "2026-12-15", created_at: "2026-12-15T10:05:00Z" },
              { id: "fp3", status: "VOIDED", total_amount_received: 500, payment_date: "2026-12-15", created_at: "2026-12-15T10:10:00Z" },
            ],
            error: null,
          });
        }
        if (table === "students") {
          return makeChain(table, {
            data: [{ id: "s1", first_name: "আহমেদ", last_name: "আলী", class_name: "হিফজ" }],
            error: null,
          });
        }
        if (table === "financial_anomalies") {
          return makeChain(table, { data: [], error: { code: "42P01", message: "relation does not exist" } });
        }
        return makeChain(table, { data: [], error: null });
      },
    };

    vi.doMock("@/lib/supabase/admin", () => ({
      createAdminClient: vi.fn(async () => mockAdmin),
    }));
    vi.doMock("@/lib/structured-config", () => ({
      getStructuredMadrasaSetting: vi.fn(async () => ({ found: false, value: [] })),
      saveStructuredMadrasaSetting: vi.fn(async () => ({ ok: true })),
    }));
    vi.doMock("@/lib/audit-log", async (importOriginal) => {
      const orig: any = await importOriginal();
      return { ...orig, logAuditEvent: vi.fn(async () => {}) };
    });
    vi.doMock("@/lib/fee-store", () => ({
      getFeeMetadata: vi.fn(async () => ({
        fee_types: [],
        fee_structures: [],
        student_fees: [], // NO billing periods at all -> must surface explicit "কোনো বিলিং পিরিয়ড নেই"
        payments: [],
        discounts: [],
        audit_logs: [],
        receipt_counter: 0,
        student_profiles: {},
      })),
    }));
    vi.doMock("@/lib/finance/read-books", () => ({
      readBooks: vi.fn(async () => ({
        funds: DEFAULT_FUNDS,
        donations: [
          {
            id: "d-rev",
            amount: 3200,
            donation_date: "2026-12-15",
            receipt_no: "ZR-REV-1",
            fund_id: "fund-nonexistent",
            status: "COMPLETED",
          },
        ],
        expenses: [],
        bazar: [],
        meta: {},
        payments: [],
        journals: [],
      })),
    }));

    const { runFinancialAnomalyScan } = await import("@/lib/anomaly-detection-service");
    const result = await runFinancialAnomalyScan("tenant-b");

    // Schema fixes verified:
    expect(capturedSelects["fee_payments"]).toContain("total_amount_received");
    expect(capturedSelects["fee_payments"]).not.toMatch(/\bamount\b/);
    expect(capturedSelects["approval_requests"]).not.toContain("requester_id");
    expect(capturedSelects["approval_requests"]).toContain("requested_by");

    // PAYMENT_VOID_SPIKE detected with total_amount_received = 4,000
    const voidAnom = result.anomalies.find((a) => a.anomaly_type === "PAYMENT_VOID_SPIKE");
    expect(voidAnom).toBeDefined();
    expect((voidAnom?.metadata as any)?.voidAmount).toBe(4000);

    // UNVERIFIED_FUND_RECORDS detected for parked ৳3,200 donation
    const revAnom = result.anomalies.find((a) => a.anomaly_type === "UNVERIFIED_FUND_RECORDS");
    expect(revAnom).toBeDefined();
    expect((revAnom?.metadata as any)?.count).toBe(1);
    expect((revAnom?.metadata as any)?.totalAmount).toBe(3200);

    // No silent error swallowing: BAZAR_SPIKE & DUPLICATE_VOUCHER report error explicitly
    expect(result.checkErrors?.some((e) => e.checkKey === "BAZAR_SPIKE")).toBe(true);
    const bazarSummary = result.checkSummaries?.find((c) => c.key === "BAZAR_SPIKE");
    expect(bazarSummary?.status).toBe("error");
    expect(bazarSummary?.error).toContain("simulated bazar query failure");

    // MISSING_STUDENT_INVOICE with no periods reports explicit skipped state
    const missingSummary = result.checkSummaries?.find((c) => c.key === "MISSING_STUDENT_INVOICE");
    expect(missingSummary?.status).toBe("skipped");
    expect(missingSummary?.scope).toBe("কোনো বিলিং পিরিয়ড নেই");
    expect(missingSummary?.note).toBe("কোনো বিলিং পিরিয়ড নেই");

    vi.doUnmock("@/lib/supabase/admin");
    vi.doUnmock("@/lib/structured-config");
    vi.doUnmock("@/lib/audit-log");
    vi.doUnmock("@/lib/fee-store");
    vi.doUnmock("@/lib/finance/read-books");
  });
});

// ---------------------------------------------------------------------------
// PART C — Review money reconciles across Overview, Dashboard, and Funds page
// ---------------------------------------------------------------------------

describe("FOLLOWUP137 Part C — Review money reconciles across all pages", () => {
  it("one review-flagged receipt reconciles identically across payments, overview, dashboard, and funds with review visible once", () => {
    const funds: FundItem[] = [
      { id: "fund-general", name: "সাধারণ ফান্ড (General Fund)", code: "GEN", category: "General", is_active: true },
    ];
    const verifiedPayment = {
      id: "pay-ok",
      receipt_no: "MR-2026-0001",
      student_id: "s1",
      student_name: "আহমেদ",
      total_amount_received: 2000,
      payment_date: "2026-12-10",
      status: "COMPLETED",
      fund_id: "fund-general",
      fund_name: "সাধারণ ফান্ড (General Fund)",
      allocations: [
        { fee_type_name: "মাসিক বেতন", allocated_amount: 2000, fund_id: "fund-general", fund_name: "সাধারণ ফান্ড (General Fund)" },
      ],
    };
    const reviewPayment = {
      id: "pay-rev",
      receipt_no: "MR-2026-0002",
      student_id: "s2",
      student_name: "মাহমুদ",
      total_amount_received: 1500,
      payment_date: "2026-12-11",
      status: "COMPLETED",
      // Missing fund metadata -> parked in review
      allocations: [{ fee_type_name: "মাসিক বেতন", allocated_amount: 1500 }],
      finance_review_reason: "ফি রসিদ ও পুরোনো খাতার পরিচয় যাচাই প্রয়োজন",
    };

    // 1. Payments page total === Overview total === verified + review
    const paymentsPageActive = reconcilePayments([verifiedPayment, reviewPayment], [], true);
    const paymentsPageTotal = paymentsPageActive.reduce((s, p) => s + Number(p.total_amount_received || 0), 0);
    const verifiedTotal = paymentsPageActive
      .filter((p) => !p.finance_review_reason)
      .reduce((s, p) => s + Number(p.total_amount_received || 0), 0);
    const reviewTotal = paymentsPageActive
      .filter((p) => Boolean(p.finance_review_reason))
      .reduce((s, p) => s + Number(p.total_amount_received || 0), 0);
    expect(paymentsPageTotal).toBe(3500);
    expect(verifiedTotal).toBe(2000);
    expect(reviewTotal).toBe(1500);
    expect(verifiedTotal + reviewTotal).toBe(paymentsPageTotal);

    // 2. Dashboard fund balance vs Funds page confirmed balance vs ledger net balance
    const books: Books = {
      funds,
      donations: [],
      expenses: [
        {
          id: "exp-1",
          amount: 500,
          expense_date: "2026-12-12",
          description: "[FUND: fund-general | সাধারণ ফান্ড (General Fund)] বিদ্যুৎ বিল",
        },
      ],
      bazar: [],
      meta: {},
      payments: paymentsPageActive,
      journals: [],
    };
    const dash = dashboardFinance(books, "2026-12-16");
    const fundOverview = aggregateFundOverview({
      funds,
      entries: ledgerEntries(books),
      legs: [],
    });

    const fundsPageConfirmedNet = fundOverview.funds.reduce(
      (s, f) => s + Number(f.current_balance || 0),
      0,
    );
    // Confirmed fund balance: 2,000 - 500 = 1,500 on BOTH dashboard and Funds page
    expect(dash.balance).toBe(1500);
    expect(fundsPageConfirmedNet).toBe(1500);
    // Review money excluded from confirmed balance, shown separately ONCE: 1,500
    expect(dash.reviewBalance).toBe(1500);
    expect(dash.reviewCount).toBe(1);
    expect(fundOverview.reviewTotals.current_balance).toBe(1500);
    // Exact reconciliation: dashboard confirmed + review === ledger net (3,500 - 500 = 3,000)
    expect(dash.balance + dash.reviewBalance).toBe(dash.ledgerNetBalance);
    expect(dash.ledgerNetBalance).toBe(3000);
  });
});

// ---------------------------------------------------------------------------
// PART D — Student division breakdown sums to total + explicit isFree rule
// ---------------------------------------------------------------------------

describe("FOLLOWUP137 Part D — Student division breakdown & explicit free classifier", () => {
  it("division breakdown includes ইবতেদায়ী and সাধারণ and always sums to 100% of total students", () => {
    const demo = getFullDemoDataset("m-demo", "u-demo");
    const breakdown = computeDivisionBreakdown(demo.students);

    expect(breakdown.total).toBe(10);
    expect(breakdown.ibtedayiCount).toBe(1);
    expect(
      breakdown.hifzCount +
        breakdown.kitabCount +
        breakdown.nooraniCount +
        breakdown.nazeraCount +
        breakdown.ibtedayiCount +
        breakdown.generalCount,
    ).toBe(breakdown.total);

    // Custom/unrecognized class maps to visible সাধারণ bucket and still sums to total
    const withCustom = [
      ...demo.students,
      { id: "stu-custom", class_name: "বিশেষ কম্পিউটার কোর্স" },
    ];
    const customBreakdown = computeDivisionBreakdown(withCustom);
    expect(customBreakdown.generalCount).toBe(1);
    expect(
      customBreakdown.hifzCount +
        customBreakdown.kitabCount +
        customBreakdown.nooraniCount +
        customBreakdown.nazeraCount +
        customBreakdown.ibtedayiCount +
        customBreakdown.generalCount,
    ).toBe(11);

    expect(classifyStudentDivision({ class_name: "ইবতেদায়ি ১ম বর্ষ" })).toBe("ইবতেদায়ী");
    expect(matchesStudentDivisionFilter("ইবতেদায়ী", "IBTEDAYI")).toBe(true);
    expect(matchesStudentDivisionFilter("সাধারণ", "GENERAL")).toBe(true);
    expect(matchesStudentDivisionFilter("ইবতেদায়ী", "GENERAL")).toBe(false);
  });

  it("missing/zero fee fields alone NEVER classify a student as লিল্লাহ_ফ্রি; explicit profile is required", () => {
    expect(classifyStudentFeeCategory({ id: "s-empty" })).toBe("পেইং");
    expect(
      classifyStudentFeeCategory({
        id: "s-zero",
        monthly_fee: 0,
        khoraki_fee: 0,
        total_monthly_fee: 0,
      }),
    ).toBe("পেইং");
    expect(
      classifyStudentFeeCategory({
        id: "s-lillah",
        boarding_type: "লিল্লাহ",
      }),
    ).toBe("লিল্লাহ_ফ্রি");
    expect(
      classifyStudentFeeCategory({
        id: "s-free-flag",
        is_free: true,
      }),
    ).toBe("লিল্লাহ_ফ্রি");
    expect(
      classifyStudentFeeCategory({
        id: "s-scholarship",
        student_status: "SCHOLARSHIP",
      }),
    ).toBe("লিল্লাহ_ফ্রি");
    expect(
      classifyStudentFeeCategory({
        id: "s-100-discount",
        monthly_fee: 1500,
        fee_discount: 1500,
      }),
    ).toBe("লিল্লাহ_ফ্রি");
    expect(
      classifyStudentFeeCategory({
        id: "s-half",
        boarding_type: "হাফ-ফ্রি",
      }),
    ).toBe("মওকুফপ্রাপ্ত");
  });
});

// ---------------------------------------------------------------------------
// PART E — Metadata save merge-preserve & widget-save safety
// ---------------------------------------------------------------------------

describe("FOLLOWUP137 Part E — Metadata save must not wipe unrelated keys", () => {
  it("mergeMadrasaMetadataPatch preserves absent keys by default and removes only explicit deleteKeys", () => {
    const existing = {
      sessions: [{ id: "s1", name: "১৪৪৭" }],
      student_profiles: { stu1: { monthly_fee: 1500 } },
      payments: [{ id: "p1", total_amount_received: 1500 }],
      funds: [{ id: "fake-1", balance: 999999 }],
    } as any;

    const partial = mergeMadrasaMetadataPatch(existing, {
      dashboard_widgets: [{ id: "w1", enabled: true }],
    });
    expect(partial.sessions).toEqual(existing.sessions);
    expect(partial.student_profiles).toEqual(existing.student_profiles);
    expect(partial.payments).toEqual(existing.payments);
    expect(partial.dashboard_widgets).toHaveLength(1);

    const withDelete = mergeMadrasaMetadataPatch(
      existing,
      { reg_no: "MM-1995" },
      { deleteKeys: ["funds"] },
    );
    expect("funds" in withDelete).toBe(false);
    expect(withDelete.sessions).toEqual(existing.sessions);
    expect(withDelete.reg_no).toBe("MM-1995");
  });

  it("saveTenantWidgets fallback reads existing metadata strictly and never passes partial-only blob", async () => {
    vi.resetModules();
    const existingMeta = {
      sessions: [{ id: "s1", name: "১৪৪৭" }],
      payments: [{ id: "p1", total_amount_received: 2000 }],
    };
    let savedArg: any = null;

    vi.doMock("@/lib/structured-config", () => ({
      getStructuredMadrasaSetting: vi.fn(async () => ({ found: false, value: null })),
      saveStructuredMadrasaSetting: vi.fn(async () => ({ ok: false, storage: "fallback" })),
    }));
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async (_id: string, strict?: boolean) => {
        expect(strict).toBe(true);
        return { ...existingMeta };
      }),
      saveMadrasaMetadata: vi.fn(async (_id: string, payload: any) => {
        savedArg = payload;
        return true;
      }),
    }));

    const { saveTenantWidgets } = await import("@/lib/widgets/service");
    await saveTenantWidgets("tenant-e", []);

    expect(savedArg).not.toBeNull();
    expect(savedArg.sessions).toEqual(existingMeta.sessions);
    expect(savedArg.payments).toEqual(existingMeta.payments);
    expect(Array.isArray(savedArg.dashboard_widgets)).toBe(true);

    vi.doUnmock("@/lib/structured-config");
    vi.doUnmock("@/lib/sessions");
  });
});

// ---------------------------------------------------------------------------
// PART F — Demo seed shape, zero review reconciliation, loud failure & idempotency
// ---------------------------------------------------------------------------

describe("FOLLOWUP137 Part F — Demo seed shape & reconciliation", () => {
  it("produces canonical metadata shapes, zero fake funds, khoraki->General (never Lillah), and 3 receipts = ৳6,800 with zero review", () => {
    const dataset = getFullDemoDataset("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222");
    const meta: any = dataset.metadata;

    // F1: payments key (NOT fee_payments), 3 receipts incl. MR-2026-0003, all allocations to fund-general
    expect("fee_payments" in meta).toBe(false);
    expect(Array.isArray(meta.payments)).toBe(true);
    expect(meta.payments).toHaveLength(3);
    expect(meta.payments.map((p: any) => p.receipt_no)).toEqual([
      "MR-2026-0001",
      "MR-2026-0002",
      "MR-2026-0003",
    ]);
    for (const p of meta.payments) {
      expect(p.fund_id).toBe("fund-general");
      for (const a of p.allocations) {
        expect(a.fund_id).toBe("fund-general");
        expect(String(a.fund_name || "").toLowerCase()).not.toContain("lillah");
        expect(String(a.fund_name || "")).not.toContain("লিল্লাহ");
      }
    }

    // reconcilePayments over seed = 3 receipts, ৳6,800, ZERO review (MR-2026-0001 Pass 1.5!)
    const reconciled = reconcilePayments(meta.payments, dataset.fees, true);
    expect(reconciled).toHaveLength(3);
    expect(reconciled.reduce((s, p) => s + Number(p.total_amount_received || 0), 0)).toBe(6800);
    expect(reconciled.filter((p) => Boolean(p.finance_review_reason))).toHaveLength(0);

    // F2: staff_members matches canonical StaffMember reader shape
    expect(meta.staff_members).toHaveLength(6);
    for (const st of meta.staff_members) {
      expect(st.personal?.first_name).toBeTruthy();
      expect(st.contact?.phone).toBeTruthy();
      expect(st.employment?.designation).toBeTruthy();
      expect(st.employment?.category_id).toBeTruthy();
      expect(st.employment?.department_id).toBeTruthy();
      expect(typeof st.salary?.basic_salary).toBe("number");
      expect(typeof st.salary?.net_salary).toBe("number");
      expect(["BANK", "CASH"]).toContain(st.salary?.payment_method);
      expect(st.id_card?.verification_token).toBeTruthy();
    }

    // F3: [seq:1..8] on all 8 classes, class_teachers, fee_structures, established_year + reg_no
    expect(dataset.classes).toHaveLength(8);
    dataset.classes.forEach((c, idx) => {
      expect(c.description.startsWith(`[seq:${idx + 1}] `)).toBe(true);
    });
    expect(Object.keys(meta.class_teachers)).toHaveLength(8);
    expect(meta.fee_structures.length).toBeGreaterThanOrEqual(2);
    expect(meta.established_year).toBeTruthy();
    expect(meta.reg_no).toBeTruthy();
    expect(String(meta.reg_no).trim().startsWith("{")).toBe(false);

    // F4: no fake metadata funds, khoraki routes to General NEVER Lillah
    expect("funds" in meta).toBe(false);
    const khoraki = meta.fee_types.find((ft: any) => ft.id === "ft_khoraki");
    expect(khoraki?.fund_id).toBe("fund-general");
    expect(khoraki?.category).toBe("BOARDING");

    // Full ledger reconciliation over demo seed = ZERO review rows across ALL books!
    const books: Books = {
      funds: DEFAULT_FUNDS,
      donations: dataset.donations,
      expenses: dataset.expenses,
      bazar: dataset.bazar_expenses,
      meta,
      payments: reconciled,
      bills: meta.student_fees,
      feeTypes: meta.fee_types,
      journals: [],
    };
    const entries = ledgerEntries(books);
    expect(entries.filter((e) => Boolean(e.reason) || e.fund_id === REVIEW_FUND.id)).toEqual([]);

    const overview = aggregateFundOverview({ funds: DEFAULT_FUNDS, entries, legs: [] });
    const dash = dashboardFinance(books, "2099-12-31");
    expect(overview.review).toEqual([]);
    expect(dash.reviewBalance).toBe(0);
    expect(dash.balance).toBe(
      overview.funds.reduce((s, f) => s + Number(f.current_balance || 0), 0),
    );
  });

  it("ensureDemoMadrasaExists fails loudly when a table seed fails", async () => {
    vi.resetModules();
    const prevFlag = process.env.ALLOW_DEMO_SEED;
    process.env.ALLOW_DEMO_SEED = "true";
    const mockAdmin = {
      from: (table: string) => {
        if (table === "madrasas") {
          const demoRow = {
            id: "demo-m-1",
            name: "মাদ্রাসাতুল মুসলিমিন",
            contact_email: "demo@qawmierp.com",
            registration_no: JSON.stringify({ is_demo: true, prefix: "MM" }),
          };
          const q: any = {
            eq: () => q,
            or: () => q,
            maybeSingle: async () => ({ data: demoRow, error: null }),
          };
          return {
            select: () => q,
            update: () => ({ eq: async () => ({ error: null }) }),
          };
        }
        if (table === "classes") {
          return {
            upsert: async () => ({ error: { message: "upsert failed" } }),
            delete: () => ({ eq: async () => ({ error: null }) }),
            insert: async () => ({ error: { message: "insert also failed" } }),
          };
        }
        return {
          upsert: async () => ({ error: null }),
          delete: () => ({ eq: async () => ({ error: null }) }),
          insert: async () => ({ error: null }),
        };
      },
      auth: {
        admin: {
          listUsers: async () => ({
            data: { users: [{ id: "demo-u-1", email: "demo@qawmierp.com" }] },
            error: null,
          }),
          updateUserById: async () => ({ error: null }),
        },
      },
    };

    vi.doMock("@/lib/supabase/admin", () => ({
      createAdminClient: vi.fn(async () => mockAdmin),
    }));
    vi.doMock("@/lib/sessions", () => ({
      saveMadrasaMetadata: vi.fn(async () => true),
    }));
    vi.doMock("next/cache", () => ({
      revalidatePath: vi.fn(),
    }));

    try {
      const { ensureDemoMadrasaExists } = await import("@/app/actions/demo-seed");
      const res = await ensureDemoMadrasaExists();
      expect(res.success).toBe(false);
      expect(res.error).toContain("classes");
      expect(res.error).toContain("insert also failed");
    } finally {
      if (prevFlag === undefined) delete process.env.ALLOW_DEMO_SEED;
      else process.env.ALLOW_DEMO_SEED = prevFlag;
      vi.doUnmock("@/lib/supabase/admin");
      vi.doUnmock("@/lib/sessions");
      vi.doUnmock("next/cache");
    }
  });
});

// ---------------------------------------------------------------------------
// PART G — Mobile API portal scope (403) + Portal snapshot legacy fees merge
// ---------------------------------------------------------------------------

describe("FOLLOWUP137 Part G — Mobile portal scope & studentLedger legacy merge", () => {
  async function callMobileRouteAsPortalRole(
    routeImport: () => Promise<{ GET: (req: NextRequest) => Promise<Response> }>,
    url: string,
    role: "teacher" | "parent",
  ) {
    vi.resetModules();
    const mockAdmin = {
      from: (table: string) => {
        if (table === "users") {
          const chain: any = {
            select: () => chain,
            eq: () => chain,
            maybeSingle: async () => ({
              data: {
                id: `${role}-u1`,
                email: `${role}@test.edu`,
                madrasa_id: "11111111-1111-4111-8111-111111111111",
                role,
                full_name: role,
              },
              error: null,
            }),
          };
          return chain;
        }
        throw new Error(`Unexpected DB table query (${table}) for blocked portal role ${role}`);
      },
    };

    vi.doMock("@/lib/supabase/stateless", () => ({
      createStatelessSupabaseClient: vi.fn(() => ({
        auth: {
          getUser: vi.fn(async () => ({
            data: {
              user: {
                id: `${role}-u1`,
                email: `${role}@test.edu`,
                user_metadata: { madrasa_id: "11111111-1111-4111-8111-111111111111", role },
              },
            },
            error: null,
          })),
        },
      })),
    }));
    vi.doMock("@/lib/supabase/admin", () => ({
      createAdminClient: vi.fn(async () => mockAdmin),
    }));
    vi.doMock("@/lib/permissions-server", () => ({
      assertActiveAccount: vi.fn(async () => ({
        allowed: true,
        context: {
          role,
          roles: [role],
          profile: { primaryRole: role, fullName: role },
          summary: { effectivePermissions: ["students.view", "attendance.view", "notices.view"] },
        },
      })),
    }));
    vi.doMock("@/lib/current-app-session", () => ({
      authUnavailable: vi.fn(() => false),
      currentAppSession: vi.fn(async () => ({
        user_id: `${role}-u1`,
        madrasa_id: "11111111-1111-4111-8111-111111111111",
      })),
      SessionUnavailableError: class SessionUnavailableError extends Error {},
    }));
    vi.doMock("@/lib/platform-admin-server", () => ({
      checkMadrasaPlatformAccess: vi.fn(async () => ({ allowed: true })),
    }));

    const { GET } = await routeImport();
    const res = await GET(
      new NextRequest(url, { headers: { authorization: `Bearer ${role}-token` } }),
    );
    const body = await res.json();

    vi.doUnmock("@/lib/supabase/stateless");
    vi.doUnmock("@/lib/supabase/admin");
    vi.doUnmock("@/lib/permissions-server");
    vi.doUnmock("@/lib/current-app-session");
    vi.doUnmock("@/lib/platform-admin-server");

    return { status: res.status, body };
  }

  it("blocks teacher and parent tokens on generic /api/mobile/students, /attendance, and /notices with 403 PORTAL_SCOPE_REQUIRED", async () => {
    for (const role of ["teacher", "parent"] as const) {
      const studentsRes = await callMobileRouteAsPortalRole(
        () => import("@/app/api/mobile/students/route"),
        "https://staging.qawmierp.shop/api/mobile/students",
        role,
      );
      expect(studentsRes.status).toBe(403);
      expect(studentsRes.body.code).toBe("PORTAL_SCOPE_REQUIRED");

      const attendanceRes = await callMobileRouteAsPortalRole(
        () => import("@/app/api/mobile/attendance/route"),
        "https://staging.qawmierp.shop/api/mobile/attendance",
        role,
      );
      expect(attendanceRes.status).toBe(403);
      expect(attendanceRes.body.code).toBe("PORTAL_SCOPE_REQUIRED");

      const noticesRes = await callMobileRouteAsPortalRole(
        () => import("@/app/api/mobile/notices/route"),
        "https://staging.qawmierp.shop/api/mobile/notices",
        role,
      );
      expect(noticesRes.status).toBe(403);
      expect(noticesRes.body.code).toBe("PORTAL_SCOPE_REQUIRED");
    }
  });

  it("studentLedger merges legacy metadata + relational bills/payments without double-counting and respects tombstones", async () => {
    const db = {
      from: (table: string) => {
        const filters: Array<[string, any]> = [];
        const rowsMap: Record<string, any[]> = {
          student_fees: [
            { id: "sf-overlap", madrasa_id: "t1", student_id: "stu-1", billing_period: "2026-11", payable_amount: 1000, paid_amount: 1000, due_amount: 0, status: "PAID" },
            { id: "sf-rel-only", madrasa_id: "t1", student_id: "stu-1", billing_period: "2026-12", payable_amount: 1200, paid_amount: 0, due_amount: 1200, status: "UNPAID" },
          ],
          fee_payments: [
            { id: "p-rel", madrasa_id: "t1", student_id: "stu-1", receipt_no: "MR-1", total_amount_received: 1000, payment_date: "2026-11-10", status: "COMPLETED", fee_payment_allocations: [] },
          ],
          fees: [
            { id: "legacy-fee-1", madrasa_id: "t1", student_id: "stu-1", fee_type: "Monthly", amount: 500, payment_date: "2026-10-05", notes: "[রিসিট: MR-OLD-1]" },
          ],
          fee_discount_waivers: [],
        };
        const chain: any = {
          select: () => chain,
          eq(col: string, val: any) {
            filters.push([col, val]);
            return chain;
          },
          order: () => chain,
          range: async () => ({
            data: (rowsMap[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v)),
            error: null,
          }),
        };
        return chain;
      },
    };

    const meta = {
      student_fees: [
        // Stale metadata copy of sf-overlap (must lose to relational paid copy!)
        { id: "sf-overlap", student_id: "stu-1", billing_period: "2026-11", payable_amount: 1000, paid_amount: 0, due_amount: 1000, status: "UNPAID" },
        // Metadata-only unpaid bill (must survive!)
        { id: "sf-meta-only", student_id: "stu-1", billing_period: "2026-10", payable_amount: 800, paid_amount: 0, due_amount: 800, status: "UNPAID" },
        // Explicitly deleted metadata bill (must be excluded via tombstone!)
        { id: "sf-deleted", student_id: "stu-1", billing_period: "2026-09", payable_amount: 999, paid_amount: 0, due_amount: 999, status: "UNPAID" },
      ],
      deleted_meta_student_fee_ids: ["sf-deleted"],
      payments: [
        { id: "p-meta", student_id: "stu-1", receipt_no: "MR-0", total_amount_received: 400, payment_date: "2026-09-10", status: "COMPLETED", allocations: [] },
      ],
      discounts: [],
    };

    const ledger = await studentLedger(db, "t1", "stu-1", meta);
    expect(ledger.fees.map((f) => f.id).sort()).toEqual([
      "sf-meta-only",
      "sf-overlap",
      "sf-rel-only",
    ]);
    // Total due = 0 (sf-overlap rel won) + 1200 (sf-rel-only) + 800 (sf-meta-only) = 2000
    expect(ledger.total_due).toBe(2000);
    expect(ledger.total_payable).toBe(3000);
    // Total paid = 1000 (p-rel) + 400 (p-meta) + 500 (legacy fees) = 1900
    expect(ledger.total_paid).toBe(1900);
  });
});

// ---------------------------------------------------------------------------
// PART H — Small display defects (broken logo fallback + [HOLIDAY_REF] stripping)
// ---------------------------------------------------------------------------

describe("FOLLOWUP137 Part H — Public logo resilience & HOLIDAY_REF cleanup", () => {
  it("SafePublicLogo rejects invalid/malformed URLs and renders initials fallback (or null with hideOnError)", () => {
    expect(isValidPublicImageUrl("https://cdn.example.com/logo.png")).toBe(true);
    expect(isValidPublicImageUrl("/images/logo.png")).toBe(true);
    expect(isValidPublicImageUrl("")).toBe(false);
    expect(isValidPublicImageUrl("javascript:alert(1)")).toBe(false);
    expect(isValidPublicImageUrl("not-a-valid-url")).toBe(false);
    expect(isValidPublicImageUrl("//evil.example.com/x.png")).toBe(false);

    const invalidFallbackHtml = renderToStaticMarkup(
      React.createElement(SafePublicLogo, {
        imageUrl: "javascript:alert(1)",
        madrasaName: "মাদ্রাসাতুল মুসলিমিন",
      }),
    );
    expect(invalidFallbackHtml).not.toContain("<img");
    expect(invalidFallbackHtml).toContain("public-logo-fallback");
    expect(invalidFallbackHtml).toContain("ম");

    const hiddenInvalidHtml = renderToStaticMarkup(
      React.createElement(SafePublicLogo, {
        imageUrl: "broken-relative-without-slash.png",
        madrasaName: "মাদ্রাসাতুল মুসলিমিন",
        hideOnError: true,
      }),
    );
    expect(hiddenInvalidHtml).toBe("");

    const validHtml = renderToStaticMarkup(
      React.createElement(SafePublicLogo, {
        imageUrl: "https://cdn.example.com/logo.png",
        madrasaName: "মাদ্রাসাতুল মুসলিমিন",
      }),
    );
    expect(validHtml).toContain("<img");
    expect(validHtml).toContain("https://cdn.example.com/logo.png");
  });

  it("extracts & strips [HOLIDAY_REF:...] across dashboard helper, portal queries, and public website projection", async () => {
    const rawContent = "আগামীকাল পবিত্র ঈদুল ফিতর উপলক্ষে মাদরাসা বন্ধ থাকবে।\n\n[HOLIDAY_REF:hol-eid-1447]";
    expect(extractHolidayRefId(rawContent)).toBe("hol-eid-1447");
    expect(stripHolidayRefTag(rawContent)).toBe("আগামীকাল পবিত্র ঈদুল ফিতর উপলক্ষে মাদরাসা বন্ধ থাকবে।");

    const resolved = resolveNoticeHolidayDisplay(rawContent, [
      { id: "hol-eid-1447", title: "ঈদুল ফিতর অবকাশ" },
    ]);
    expect(resolved.holidayRefId).toBe("hol-eid-1447");
    expect(resolved.holidayTitle).toBe("ঈদুল ফিতর অবকাশ");
    expect(resolved.cleanContent).not.toContain("HOLIDAY_REF");

    // Portal notices query keeps class-visibility filtering via HOLIDAY_REF, then strips raw tag
    const fakePortalDb = {
      from: () => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          in: () => chain,
          or: () => chain,
          is: () => chain,
          order: () => chain,
          range: async () => ({
            data: [
              { id: "n1", title: "ঈদের ছুটি", content: rawContent },
              { id: "n2", title: "অন্য জামাতের ছুটি", content: "বন্ধ [HOLIDAY_REF:hol-hidden]" },
            ],
            error: null,
          }),
        };
        return chain;
      },
    };
    const portalNotices = await queryPortalNotices(
      fakePortalDb,
      "t1",
      "Students",
      ["c1"],
      [{ id: "hol-eid-1447" }],
    );
    expect(portalNotices).toHaveLength(1);
    expect(portalNotices[0].id).toBe("n1");
    expect(portalNotices[0].content).not.toContain("HOLIDAY_REF");

    // Public website single-notice projection also strips raw tag
    const pubNotice = projectSinglePublicNotice(
      {
        id: "n1",
        madrasa_id: "t1",
        target_audience: "All",
        title: "ঈদের ছুটি",
        content: rawContent,
        created_at: "2026-12-16T00:00:00Z",
      },
      "t1",
      true,
    );
    expect(pubNotice).not.toBeNull();
    expect(pubNotice?.content).not.toContain("HOLIDAY_REF");
    expect(pubNotice?.content).toBe("আগামীকাল পবিত্র ঈদুল ফিতর উপলক্ষে মাদরাসা বন্ধ থাকবে।");
  });
});
