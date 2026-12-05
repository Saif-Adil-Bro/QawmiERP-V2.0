import { describe, expect, it } from "vitest";
import { reconcilePayments, studentLedger } from "@/lib/portal/ledger";
import {
  buildCanonicalStudentFeeStats,
  reconcileRiskRecordsWithLiveFees,
} from "@/lib/early-warning-service";
import type { StudentRiskScoreRecord } from "@/lib/early-warning";
import {
  allocateLockedTenantSerial,
  computeNextSerial,
  formatSequentialNo,
  maxSerialForPrefix,
  withTenantSerialLock,
} from "@/lib/document-serials";
import { makeLoanReceiptNo, nextLoanReceiptNo } from "@/lib/loans";
import { makeShopReceiptNo, nextShopReceiptNo } from "@/lib/shop-pos";
import { nextVoucherNumber } from "@/lib/finance/voucher-numbers";
import type {
  MadrasaFeeData as FeeMetadata,
  FeePayment as FeePaymentRecord,
  StudentFee as StudentFeeRecord,
} from "@/lib/fee-management";

describe("FOLLOWUP80 — Part A: Guardian portal paid-history completeness", () => {
  const tenantId = "1a61e28a-0935-4b77-a478-23cdb2bfb3be";
  const studentId = "9ea80fa7-4c4d-4e8f-8a2b-743dfe1aa3dd";
  const sessionId = "sess-2026-27";

  const makeBill = (
    id: string,
    billingPeriod: string,
    paidAmount: number,
    dueAmount: number,
    status: StudentFeeRecord["status"],
  ): StudentFeeRecord => ({
    id,
    madrasa_id: tenantId,
    session_id: sessionId,
    student_id: studentId,
    student_name: "আবদুল্লাহ আল আমিন",
    student_roll: "MUSE-480004",
    class_id: "cls-1",
    class_name: "মেশকাত",
    fee_type_id: "ft_monthly",
    fee_type_name: "মাসিক বেতন",
    fund_id: "fund-general",
    fund_name: "সাধারণ ফান্ড",
    billing_period: billingPeriod,
    due_date: `${billingPeriod}-10`,
    base_amount: 1000,
    discount_amount: 0,
    fine_amount: 0,
    payable_amount: 1000,
    paid_amount: paidAmount,
    due_amount: dueAmount,
    status,
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-12-05T00:00:00Z",
  });

  // Live Abdullah scenario:
  // 1) Nov 2026 cash payment in meta.payments (MR-2026-00101, ৳1,000, db_fee_id: legacy-fee-nov)
  // 2) Dec 2026 online payment in public.fee_payments (MR-2026-00101 pre-FOLLOWUP79 serial collision, ৳1,000, db_fee_id: legacy-fee-dec)
  // 3) Jan 2027 online payment in public.fee_payments (MR-2026-00107 post-FOLLOWUP79, ৳1,000, db_fee_id: legacy-fee-jan)
  // 4) A VOID payment that must remain excluded
  const novCashPayment: FeePaymentRecord = {
    id: "pay_cash_nov_2026",
    receipt_no: "MR-2026-00101",
    madrasa_id: tenantId,
    student_id: studentId,
    session_id: sessionId,
    student_name: "আবদুল্লাহ আল আমিন",
    student_roll: "MUSE-480004",
    class_name: "মেশকাত",
    fund_id: "fund-general",
    fund_name: "সাধারণ ফান্ড",
    total_amount_received: 1000,
    payment_date: "2026-11-05",
    payment_method: "Cash",
    discount_total: 0,
    fine_total: 0,
    advance_amount: 0,
    allocations: [
      {
        student_fee_id: "bill-nov-2026",
        fee_type_id: "ft_monthly",
        fee_type_name: "মাসিক বেতন",
        billing_period: "2026-11",
        allocated_amount: 1000,
        discount_applied: 0,
        fund_id: "fund-general",
        fund_name: "সাধারণ ফান্ড",
      },
    ],
    collector_name: "admin@madrasa.org",
    status: "COMPLETED",
    db_fee_id: "legacy-fee-nov",
    created_at: "2026-11-05T08:30:00Z",
  };

  const decOnlinePayment: FeePaymentRecord = {
    id: `online:${tenantId}:TXN-1733400001-DEC`,
    receipt_no: "MR-2026-00101", // pre-FOLLOWUP79 cross-store serial collision with novCashPayment
    madrasa_id: tenantId,
    student_id: studentId,
    session_id: "online",
    student_name: "আবদুল্লাহ আল আমিন",
    student_roll: "MUSE-480004",
    class_name: "মেশকাত",
    fund_id: "fund-general",
    fund_name: "সাধারণ ফান্ড",
    total_amount_received: 1000,
    payment_date: "2026-12-05",
    payment_method: "bKash",
    transaction_ref: "VAL-DEC-001",
    discount_total: 0,
    fine_total: 0,
    advance_amount: 0,
    allocations: [
      {
        student_fee_id: "",
        fee_type_id: "ft_monthly",
        fee_type_name: "মাসিক বেতন",
        billing_period: "2026-12",
        allocated_amount: 1000,
        discount_applied: 0,
        fund_id: "fund-general",
        fund_name: "সাধারণ ফান্ড",
      },
    ],
    collector_name: "অনলাইন গেটওয়ে",
    status: "COMPLETED",
    db_fee_id: "legacy-fee-dec",
    notes: "[অনলাইন ট্রানজেকশন ID: TXN-1733400001-DEC]",
    created_at: "2026-12-05T10:15:00Z",
  };

  const janOnlinePayment: FeePaymentRecord = {
    id: `online:${tenantId}:TXN-1733400002-JAN`,
    receipt_no: "MR-2026-00107",
    madrasa_id: tenantId,
    student_id: studentId,
    session_id: sessionId,
    student_name: "আবদুল্লাহ আল আমিন",
    student_roll: "MUSE-480004",
    class_name: "মেশকাত",
    fund_id: "fund-general",
    fund_name: "সাধারণ ফান্ড",
    total_amount_received: 1000,
    payment_date: "2026-12-05",
    payment_method: "Nagad",
    transaction_ref: "VAL-JAN-002",
    discount_total: 0,
    fine_total: 0,
    advance_amount: 0,
    allocations: [
      {
        student_fee_id: "",
        fee_type_id: "ft_monthly",
        fee_type_name: "মাসিক বেতন",
        billing_period: "2027-01",
        allocated_amount: 1000,
        discount_applied: 0,
        fund_id: "fund-general",
        fund_name: "সাধারণ ফান্ড",
      },
    ],
    collector_name: "অনলাইন গেটওয়ে",
    status: "COMPLETED",
    db_fee_id: "legacy-fee-jan",
    notes: "[অনলাইন ট্রানজেকশন ID: TXN-1733400002-JAN]",
    created_at: "2026-12-05T14:20:00Z",
  };

  const voidPayment: FeePaymentRecord = {
    ...novCashPayment,
    id: "pay_void_old",
    receipt_no: "MR-2026-00102",
    status: "VOID",
    db_fee_id: undefined,
    notes: "[VOID: ভুল এন্ট্রি]",
  };

  const legacyRows = [
    {
      id: "legacy-fee-nov",
      madrasa_id: tenantId,
      student_id: studentId,
      amount: 1000,
      fee_type: "Monthly",
      payment_date: "2026-11-05",
      notes: "[রিসিট: MR-2026-00101]",
    },
    {
      id: "legacy-fee-dec",
      madrasa_id: tenantId,
      student_id: studentId,
      amount: 1000,
      fee_type: "Monthly",
      payment_date: "2026-12-05",
      notes: "[অনলাইন পেমেন্ট: MR-2026-00101 | Trx: TXN-1733400001-DEC]",
    },
    {
      id: "legacy-fee-jan",
      madrasa_id: tenantId,
      student_id: studentId,
      amount: 1000,
      fee_type: "Monthly",
      payment_date: "2026-12-05",
      notes: "[অনলাইন পেমেন্ট: MR-2026-00107 | Trx: TXN-1733400002-JAN]",
    },
  ];

  function createFakeLedgerDb(params: {
    sqlPayments: FeePaymentRecord[];
    legacyFees: typeof legacyRows;
  }) {
    const tables: Record<string, any[]> = {
      student_fees: [],
      fee_structures: [],
      fee_payments: params.sqlPayments,
      fees: params.legacyFees,
      fee_discount_waivers: [],
    };
    return {
      from(table: string) {
        let rows = [...(tables[table] || [])];
        const builder: any = {
          select() {
            return builder;
          },
          eq(col: string, val: any) {
            rows = rows.filter((r) => String(r[col]) === String(val));
            return builder;
          },
          order() {
            return builder;
          },
          range(start: number, end: number) {
            rows = rows.slice(start, end + 1);
            return builder;
          },
          limit(n: number) {
            rows = rows.slice(0, n);
            return Promise.resolve({ data: rows, error: null });
          },
          then(onFulfilled: any, onRejected?: any) {
            return Promise.resolve({ data: rows, error: null }).then(
              onFulfilled,
              onRejected,
            );
          },
        };
        return builder;
      },
    };
  }

  it("includes 1 metadata cash payment + 2 relational online payments across billing periods (total_paid = 3000, 3 rows, VOID excluded)", async () => {
    const metadata: FeeMetadata = {
      fee_types: [],
      fee_structures: [],
      student_fees: [
        makeBill("bill-nov-2026", "2026-11", 1000, 0, "PAID"),
        makeBill("bill-dec-2026", "2026-12", 1000, 0, "PAID"),
        makeBill("bill-jan-2027", "2027-01", 1000, 0, "PAID"),
      ],
      payments: [novCashPayment, voidPayment],
      discounts: [],
      audit_logs: [],
      receipt_counter: 107,
    };

    const fakeDb = createFakeLedgerDb({
      sqlPayments: [janOnlinePayment, decOnlinePayment],
      legacyFees: legacyRows,
    });

    // Portal call pattern (no sessionId filter) AND explicit sessionId filter must both return all 3 completed payments
    for (const sid of [undefined, sessionId]) {
      const ledger = await studentLedger(fakeDb, tenantId, studentId, metadata, sid);
      expect(ledger.payments).toHaveLength(3);
      expect(ledger.total_paid).toBe(3000);
      expect(ledger.total_due).toBe(0);
      expect(ledger.payments.map((p: any) => p.id)).toEqual([
        janOnlinePayment.id,
        decOnlinePayment.id,
        novCashPayment.id,
      ]);
      // Latest receipt is MR-2026-00107
      expect(ledger.payments[0]?.receipt_no).toBe("MR-2026-00107");
      // VOID payment is never included
      expect(ledger.payments.some((p: any) => p.status === "VOID")).toBe(false);
    }
  });

  it("still flags genuine same-store duplicate receipt_no conflicts in reconcilePayments", () => {
    const dupCash1: FeePaymentRecord = {
      ...novCashPayment,
      id: "cash-dup-1",
      db_fee_id: "legacy-fee-nov",
    };
    const dupCash2: FeePaymentRecord = {
      ...novCashPayment,
      id: "cash-dup-2",
      db_fee_id: "legacy-fee-dec",
    };
    const visible = reconcilePayments([dupCash1, dupCash2], legacyRows.slice(0, 2), false);
    expect(visible).toHaveLength(0);
    const review = reconcilePayments([dupCash1, dupCash2], legacyRows.slice(0, 2), true);
    expect(review.every((p) => Boolean(p.finance_review_reason))).toBe(true);
  });
});

describe("FOLLOWUP80 — Part B: Early-warning due mismatch after online metadata payment", () => {
  const tenantId = "1a61e28a-0935-4b77-a478-23cdb2bfb3be";
  const studentId = "9ea80fa7-4c4d-4e8f-8a2b-743dfe1aa3dd";

  const stalePersistedRow: StudentRiskScoreRecord = {
    id: "risk-abdullah",
    madrasa_id: tenantId,
    student_id: studentId,
    student_name: "আবদুল্লাহ আল আমিন",
    class_id: "cls-1",
    class_name: "মেশকাত",
    roll_number: "MUSE-480004",
    parent_phone: "01700000000",
    attendance_score: 0,
    academic_score: 0,
    fee_score: 20,
    composite_score: 20,
    risk_level: "LOW",
    factors: [
      "২টি কিস্তির ফি বকেয়া রয়েছে",
      "বকেয়া পরিমাণ: ২,০০০",
    ],
    recommendations: [
      "অভিভাবককে বকেয়া ফি পরিশোধের রিমাইন্ডার পাঠান অথবা লিল্লাহ/বৃত্তি মওকুফ পর্যালোচনা করুন।",
    ],
    intervention_status: "PENDING",
    last_calculated_at: "2026-12-04T00:00:00Z",
  };

  it("excludes metadata bills paid via relational online payment immediately and updates installment count and due amount", () => {
    // Dec 2026 bill was paid online (due_amount: 0, status: PAID); only Jan 2027 remains unpaid (due_amount: 1000)
    const feeBookAfterDecOnlinePayment: FeeMetadata = {
      fee_types: [],
      fee_structures: [],
      student_fees: [
        {
          id: "bill-dec-2026",
          madrasa_id: tenantId,
          session_id: "2026",
          student_id: studentId,
          student_name: "আবদুল্লাহ আল আমিন",
          student_roll: "MUSE-480004",
          class_id: "cls-1",
          class_name: "মেশকাত",
          fee_type_id: "ft_monthly",
          fee_type_name: "মাসিক বেতন",
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড",
          billing_period: "2026-12",
          due_date: "2026-12-10",
          base_amount: 1000,
          discount_amount: 0,
          fine_amount: 0,
          payable_amount: 1000,
          paid_amount: 1000,
          due_amount: 0,
          status: "PAID",
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-05T10:15:00Z",
        },
        {
          id: "bill-jan-2027",
          madrasa_id: tenantId,
          session_id: "2026",
          student_id: studentId,
          student_name: "আবদুল্লাহ আল আমিন",
          student_roll: "MUSE-480004",
          class_id: "cls-1",
          class_name: "মেশকাত",
          fee_type_id: "ft_monthly",
          fee_type_name: "মাসিক বেতন",
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড",
          billing_period: "2027-01",
          due_date: "2027-01-10",
          base_amount: 1000,
          discount_amount: 0,
          fine_amount: 0,
          payable_amount: 1000,
          paid_amount: 0,
          due_amount: 1000,
          status: "UNPAID",
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
        },
      ],
      payments: [],
      discounts: [],
      audit_logs: [],
      receipt_counter: 101,
    };

    const statsAfterDec = buildCanonicalStudentFeeStats(
      feeBookAfterDecOnlinePayment.student_fees,
      "2026-12-05",
    );
    expect(statsAfterDec.get(studentId)).toEqual({
      overdueCount: 1,
      overdueAmount: 1000,
      totalPayable: 2000,
      maxOverdueDays: 0,
      allPaid: false,
    });

    const [reconciledAfterDec] = reconcileRiskRecordsWithLiveFees(
      [stalePersistedRow],
      feeBookAfterDecOnlinePayment,
      "2026-12-05",
    );
    expect(reconciledAfterDec.fee_score).toBeGreaterThan(0);
    expect(reconciledAfterDec.factors.some((f: string) => f.includes("১টি"))).toBe(true);
    expect(reconciledAfterDec.factors.some((f: string) => f.includes("১,০০০"))).toBe(true);
    expect(reconciledAfterDec.factors.some((f: string) => f.includes("২টি"))).toBe(false);
    expect(reconciledAfterDec.factors.some((f: string) => f.includes("২,০০০"))).toBe(false);

    // After Jan 2027 is ALSO paid online -> due drops to 0, fee_score becomes 0, stale fee factors disappear
    const feeBookAllPaid: FeeMetadata = {
      ...feeBookAfterDecOnlinePayment,
      student_fees: (feeBookAfterDecOnlinePayment.student_fees || []).map((b: StudentFeeRecord) => ({
        ...b,
        paid_amount: 1000,
        due_amount: 0,
        status: "PAID" as const,
      })),
    };

    const [reconciledAllPaid] = reconcileRiskRecordsWithLiveFees(
      [stalePersistedRow],
      feeBookAllPaid,
      "2026-12-05",
    );
    expect(reconciledAllPaid.fee_score).toBe(0);
    expect(reconciledAllPaid.composite_score).toBe(0);
    expect(reconciledAllPaid.risk_level).toBe("LOW");
    expect(reconciledAllPaid.factors).toEqual([
      "স্বাভাবিক একাডেমিক ও হাজিরা অগ্রগতি",
    ]);
  });
});

describe("FOLLOWUP80 — Part C: Sequential document numbering", () => {
  it("starts fresh series at 00001 (or 0001 for 4-digit series) with no random/UUID/timestamp fragments and no 100 floor", () => {
    expect(formatSequentialNo("MR-2026-", 1, 5)).toBe("MR-2026-00001");
    expect(makeLoanReceiptNo("LN", "a1b2c3d4-uuid")).toBe("LN-00001");
    expect(makeLoanReceiptNo("LP", "e5f6a7b8-uuid")).toBe("LP-00001");
    expect(makeShopReceiptNo("sale-uuid-1234")).toBe("POS-00001");
    expect(nextLoanReceiptNo("LN", [])).toEqual({
      receiptNo: "LN-00001",
      nextCounter: 1,
      floor: 0,
    });
    expect(nextLoanReceiptNo("LP", [])).toEqual({
      receiptNo: "LP-00001",
      nextCounter: 1,
      floor: 0,
    });
    expect(nextShopReceiptNo([])).toEqual({
      receiptNo: "POS-00001",
      nextCounter: 1,
      floor: 0,
    });
    expect(computeNextSerial("EXP-2612-", [], { minDigits: 4 }).number).toBe("EXP-2612-0001");
    expect(computeNextSerial("BV-2612", [], { minDigits: 4 }).number).toBe("BV-26120001");
    expect(computeNextSerial("LF-", [], { minDigits: 5 }).number).toBe("LF-00001");
    expect(computeNextSerial("MHF-2026-", [], { minDigits: 4 }).number).toBe("MHF-2026-0001");
  });

  it("continues existing series at max + 1 without renumbering older documents (including legacy hex records)", () => {
    // Existing sequential numbers continue at max + 1
    expect(nextLoanReceiptNo("LN", ["LN-00001", "LN-00004"], 2).receiptNo).toBe("LN-00005");
    expect(nextLoanReceiptNo("LP", ["LP-00009"], 9).receiptNo).toBe("LP-00010");
    expect(nextShopReceiptNo(["POS-00001", "POS-00007"], 7).receiptNo).toBe("POS-00008");
    expect(
      computeNextSerial("EXP-2612-", ["EXP-2612-001", "EXP-2612-0009"], { minDigits: 4 }).number,
    ).toBe("EXP-2612-0010");
    expect(
      computeNextSerial("BV-2612", ["BV-2612003", "BV-26120014"], { minDigits: 4 }).number,
    ).toBe("BV-26120015");

    // Legacy hex records that don't match numeric suffix still advance offset via record count
    expect(
      nextLoanReceiptNo("LN", ["LN-A1B2C3D4", "LN-E5F6A7B8"]).receiptNo,
    ).toBe("LN-00003");
    expect(
      nextShopReceiptNo(["POS-A1B2C3D4", "POS-11223344", "POS-99887766"]).receiptNo,
    ).toBe("POS-00004");
    expect(maxSerialForPrefix("MR-2026-", ["MR-2026-00101", "MR-2026-00107"])).toBe(107);
    expect(typeof nextVoucherNumber).toBe("function");
  });

  it("serializes two sequential/concurrent creates under withTenantSerialLock + allocateLockedTenantSerial so they never collide", async () => {
    const dbCounters: Record<string, number> = {};
    const mockAdminClient = {
      rpc: async (_fn: string, args: Record<string, unknown>) => {
        const key = `${args.p_tenant}:${args.p_series}`;
        const minFloor = Number(args.p_min_floor || 0);
        const current = dbCounters[key] || 0;
        const nextVal = Math.max(0, minFloor, current) + 1;
        dbCounters[key] = nextVal;
        return { data: nextVal, error: null };
      },
    };

    const results = await Promise.all([
      withTenantSerialLock("test-tenant:POS", () =>
        allocateLockedTenantSerial({
          adminClient: mockAdminClient,
          madrasaId: "test-tenant",
          series: "POS",
          prefix: "POS-",
          localFloor: 0,
        }),
      ),
      withTenantSerialLock("test-tenant:POS", () =>
        allocateLockedTenantSerial({
          adminClient: mockAdminClient,
          madrasaId: "test-tenant",
          series: "POS",
          prefix: "POS-",
          localFloor: 0,
        }),
      ),
    ]);

    expect(results.map((r) => r.number)).toEqual(["POS-00001", "POS-00002"]);
  });
});
