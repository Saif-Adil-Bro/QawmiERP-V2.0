import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconcilePayments, studentLedger } from "@/lib/portal/ledger";
import { feeReturnNotice } from "@/lib/payment-return";
import {
  DEFAULT_GATEWAY_CONFIG,
} from "@/lib/payment-gateway";
import {
  lookupSSLCommerzTransactionByTranId,
  sslCommerzAccount,
  validateSSLCommerzTransaction,
} from "@/lib/payment-gateway-engine";
import { verifyInteractiveFee } from "@/lib/fee-settlement";

const h = vi.hoisted(() => ({
  identity: vi.fn(),
  linked: vi.fn(),
  guard: vi.fn(),
  read: vi.fn(),
  client: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@/lib/portal/identity", () => ({
  webIdentity: h.identity,
  linkedStudents: h.linked,
  hasRole: (i: { role: string }, roles: string[]) => roles.includes(i.role),
}));
vi.mock("@/lib/action-authorization", () => ({ writeGuard: h.guard }));
vi.mock("@/lib/sessions", () => ({ getMadrasaMetadata: h.read }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: h.client }));

function makeDb(tables: Record<string, any[]>) {
  return {
    from: (name: string) => {
      let data = (tables[name] || []).map((r) => ({ madrasa_id: "tenant-1", ...r }));
      const q: any = {
        select: () => q,
        order: () => q,
        eq: (k: string, v: any) => {
          data = data.filter((r) => r[k] === v);
          return q;
        },
        range: (a: number, b: number) =>
          Promise.resolve({ data: data.slice(a, b + 1), error: null }),
        limit: (n: number) =>
          Promise.resolve({ data: data.slice(0, n), error: null }),
      };
      return q;
    },
  };
}

describe("FOLLOWUP79 — Online-payment read parity", () => {
  it("deduplicates an online payment against its db_fee_id legacy mirror row even under a receipt serial collision", () => {
    const onlinePayment = {
      id: "online:tenant-1:TXN-847ea4c2",
      db_fee_id: "legacy-online-1",
      madrasa_id: "tenant-1",
      student_id: "abdullah",
      receipt_no: "MR-2026-00101",
      payment_method: "Other",
      payment_date: "2026-12-05",
      total_amount_received: 1000,
      status: "COMPLETED",
      allocations: [{ fee_type_name: "মাসিক বেতন", allocated_amount: 1000 }],
    };
    const cashPayment = {
      id: "cash-meta-1",
      db_fee_id: "legacy-cash-1",
      madrasa_id: "tenant-1",
      student_id: "other-student",
      receipt_no: "MR-2026-00101",
      payment_method: "Cash",
      payment_date: "2026-11-01",
      total_amount_received: 500,
      status: "COMPLETED",
      allocations: [{ fee_type_name: "মাসিক বেতন", allocated_amount: 500 }],
    };
    const legacyRows = [
      {
        id: "legacy-online-1",
        madrasa_id: "tenant-1",
        student_id: "abdullah",
        amount: 1000,
        payment_date: "2026-12-05",
        fee_type: "Monthly",
        notes: "[অনলাইন পেমেন্ট: MR-2026-00101 | Trx: TXN-847ea4c2]",
      },
      {
        id: "legacy-cash-1",
        madrasa_id: "tenant-1",
        student_id: "other-student",
        amount: 500,
        payment_date: "2026-11-01",
        fee_type: "Monthly",
        notes: "[রসিদ: MR-2026-00101]",
      },
    ];

    const merged = reconcilePayments([onlinePayment, cashPayment], legacyRows, true);
    expect(merged).toHaveLength(2);
    const abdullahRows = merged.filter((p) => p.student_id === "abdullah");
    expect(abdullahRows).toHaveLength(1);
    expect(abdullahRows[0]).toMatchObject({
      id: "online:tenant-1:TXN-847ea4c2",
      payment_method: "Other",
      total_amount_received: 1000,
    });
    const totalIncome = merged.reduce((sum, p) => sum + Number(p.total_amount_received || 0), 0);
    expect(totalIncome).toBe(1500);
  });

  it("keeps metadata bills visible in studentLedger hybrid mode when relational online payments exist, and preserves migrated-tenant empty ledger authority", async () => {
    const dbHybrid = makeDb({
      student_fees: [],
      fee_structures: [],
      fee_payments: [
        {
          id: "online:tenant-1:TXN-1",
          db_fee_id: "leg-1",
          student_id: "abdullah",
          receipt_no: "MR-2026-00201",
          payment_date: "2026-12-05",
          payment_method: "bKash",
          total_amount_received: 1000,
          status: "COMPLETED",
          fee_payment_allocations: [
            { student_fee_id: null, fee_type_name: "মাসিক বেতন", allocated_amount: 1000 },
          ],
        },
      ],
      fees: [
        {
          id: "leg-1",
          student_id: "abdullah",
          amount: 1000,
          payment_date: "2026-12-05",
          notes: "[অনলাইন পেমেন্ট: MR-2026-00201 | Trx: TXN-1]",
        },
      ],
      fee_discount_waivers: [],
    });
    const metaHybrid = {
      student_fees: [
        {
          id: "bill-dec",
          student_id: "abdullah",
          billing_period: "2026-12",
          payable_amount: 1000,
          paid_amount: 1000,
          due_amount: 0,
          status: "PAID",
        },
        {
          id: "bill-jan",
          student_id: "abdullah",
          billing_period: "2027-01",
          payable_amount: 1000,
          paid_amount: 0,
          due_amount: 1000,
          status: "UNPAID",
        },
        {
          id: "bill-sibling",
          student_id: "sibling",
          billing_period: "2027-01",
          payable_amount: 800,
          paid_amount: 0,
          due_amount: 800,
          status: "UNPAID",
        },
      ],
      payments: [],
      discounts: [],
    };

    const abdullahLedger = await studentLedger(dbHybrid, "tenant-1", "abdullah", metaHybrid);
    expect(abdullahLedger.fees).toHaveLength(2);
    expect(abdullahLedger.total_payable).toBe(2000);
    expect(abdullahLedger.total_due).toBe(1000);
    expect(abdullahLedger.payments).toHaveLength(1);
    expect(abdullahLedger.total_paid).toBe(1000);
    expect(abdullahLedger.payments[0].id).toBe("online:tenant-1:TXN-1");

    // Another student on the same metadata-bill tenant must also keep seeing their metadata bills.
    const siblingLedger = await studentLedger(dbHybrid, "tenant-1", "sibling", metaHybrid);
    expect(siblingLedger.fees).toHaveLength(1);
    expect(siblingLedger.total_due).toBe(800);

    // FOLLOWUP140 + FOLLOWUP137 Part G2: on a mixed tenant where another student has relational
    // bills, Abdullah's un-tombstoned metadata bills remain visible (relational wins on same id),
    // while explicitly tombstoned metadata bills (`deleted_meta_student_fee_ids`) stay hidden.
    const dbMixed = makeDb({
      student_fees: [
        { id: "rel-other", student_id: "someone-else", due_amount: 500, payable_amount: 500 },
      ],
      fee_structures: [],
      fee_payments: [],
      fees: [],
      fee_discount_waivers: [],
    });
    const mixedLedger = await studentLedger(dbMixed, "tenant-1", "abdullah", metaHybrid);
    expect(mixedLedger.fees).toHaveLength(2);
    expect(mixedLedger.total_due).toBe(1000);

    const tombstonedLedger = await studentLedger(dbMixed, "tenant-1", "abdullah", {
      ...metaHybrid,
      deleted_meta_student_fee_ids: ["bill-dec", "bill-jan"],
    });
    expect(tombstonedLedger.fees).toEqual([]);
    expect(tombstonedLedger.total_due).toBe(0);
  });

  it("confirms portal return notice via online_transactions when metadata payments lack the online row, while keeping child/tenant/non-void guards strict", () => {
    const tenant = "1a61e28a-0935-4b77-a478-23cdb2bfb3be";
    const q = { success: "true", txn: "TXN-847", receipt: "MR-2026-00201" };
    const onlineTxns = [
      {
        transaction_id: "TXN-847",
        madrasa_id: tenant,
        student_id: "abdullah",
        status: "SUCCESS",
        receipt_no: "MR-2026-00201",
      },
    ];

    expect(feeReturnNotice(q, tenant, "abdullah", [], onlineTxns)).toEqual({
      confirmed: true,
      message: "ফি জমা হয়েছে। রসিদ নম্বর: MR-2026-00201",
    });
    // Another child cannot confirm using Abdullah's settled online transaction.
    expect(feeReturnNotice(q, tenant, "other-child", [], onlineTxns)?.confirmed).toBe(false);
    // Another tenant cannot confirm.
    expect(feeReturnNotice(q, "b0000000-0000-4000-8000-000000000001", "abdullah", [], onlineTxns)?.confirmed).toBe(false);
    // A VOIDed ledger row blocks confirmation even if online_transactions still shows SUCCESS.
    expect(
      feeReturnNotice(
        q,
        tenant,
        "abdullah",
        [
          {
            id: `online:${tenant}:TXN-847`,
            student_id: "abdullah",
            status: "VOID",
            receipt_no: "MR-2026-00201",
          },
        ],
        onlineTxns,
      )?.confirmed,
    ).toBe(false);
  });
});

describe("FOLLOWUP79 — SSLCommerz admin recovery & validation visibility", () => {
  const tenant = "1a61e28a-0935-4b77-a478-23cdb2bfb3be";
  const config = {
    ...DEFAULT_GATEWAY_CONFIG,
    sslcommerz: { store_id: "sandbox-store", store_passwd: "sandbox-pass", is_live: false },
  };
  const txn = {
    transaction_id: "TXN-314211f4832b797a378b0c8c",
    madrasa_id: tenant,
    student_id: "abdullah",
    student_name: "আবদুল্লাহ",
    status: "PENDING",
    provider: "SSLCOMMERZ",
    amount: 1000,
    convenience_fee: 0,
    total_payable: 1000,
    payment_channel: "Card / Other",
    sslcommerz_scope: sslCommerzAccount(config)!.scope,
    allocations: [{ student_fee_id: "bill-1", allocated_amount: 1000 }],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    h.identity.mockResolvedValue({ tenant, role: "admin", user: "admin-1" });
    h.guard.mockResolvedValue({ allowed: true, madrasaId: tenant });
    h.read.mockResolvedValue({
      online_transactions: [txn],
      payment_gateway_config: config,
    });
    h.client.mockResolvedValue({ rpc: h.rpc });
    h.rpc.mockResolvedValue({ data: { receipt_no: "MR-2026-00202", already_paid: false }, error: null });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("accepts currency_type='BDT' in validateSSLCommerzTransaction and recovers via merchantTransIDvalidationAPI when admin supplies an invoice/bank_tran_id or leaves val_id blank", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("validationserverAPI.php") && url.includes("val_id=26120571837oqke79YONcp6VKv")) {
        return Response.json({ status: "INVALID_TRANSACTION", error: "Invalid Validation ID" });
      }
      if (url.includes("merchantTransIDvalidationAPI.php")) {
        return Response.json({
          APIConnect: "DONE",
          no_of_trans_found: 1,
          element: [
            {
              status: "VALIDATED",
              tran_id: txn.transaction_id,
              val_id: "REAL-VAL-ID-999",
              bank_tran_id: "26120571837oqke79YONcp6VKv",
              amount: "1000.00",
              currency_type: "BDT",
            },
          ],
        });
      }
      if (url.includes("validationserverAPI.php") && url.includes("val_id=REAL-VAL-ID-999")) {
        return Response.json({
          status: "VALIDATED",
          tran_id: txn.transaction_id,
          val_id: "REAL-VAL-ID-999",
          bank_tran_id: "26120571837oqke79YONcp6VKv",
          amount: "1000.00",
          currency_type: "BDT",
        });
      }
      return Response.json({ status: "FAILED" }, { status: 400 });
    });
    vi.stubGlobal("fetch", fetchMock);

    // Direct validation accepts currency_type without currency field.
    const direct = await validateSSLCommerzTransaction("REAL-VAL-ID-999", config);
    expect(direct).toMatchObject({
      is_valid: true,
      val_id: "REAL-VAL-ID-999",
      currency: "BDT",
      amount: 1000,
    });

    // Direct lookup by tran_id matches bank_tran_id hint.
    const found = await lookupSSLCommerzTransactionByTranId(
      txn.transaction_id,
      config,
      1000,
      "26120571837oqke79YONcp6VKv",
    );
    expect(found).toMatchObject({ is_valid: true, val_id: "REAL-VAL-ID-999" });

    // Admin supplying the invoice/bank_tran_id recovers and settles with the real val_id.
    const resWithInvoice = await verifyInteractiveFee({
      transaction_id: txn.transaction_id,
      gateway_ref: "26120571837oqke79YONcp6VKv",
    });
    expect(resWithInvoice).toMatchObject({
      success: true,
      receipt_no: "MR-2026-00202",
    });
    expect(h.rpc).toHaveBeenCalledWith(
      "settle_portal_fee_intent",
      expect.objectContaining({
        p_tenant: tenant,
        p_ref: "REAL-VAL-ID-999",
        p_bank: "26120571837oqke79YONcp6VKv",
      }),
    );

    // Admin omitting val_id also recovers via tran_id lookup + validator confirmation.
    const resBlankRef = await verifyInteractiveFee({
      transaction_id: txn.transaction_id,
    });
    expect(resBlankRef).toMatchObject({
      success: true,
      receipt_no: "MR-2026-00202",
    });
  });

  it("surfaces a clear visible reason when SSLCommerz reports FAILED or settlement rejects a changed bill balance", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          APIConnect: "DONE",
          no_of_trans_found: 1,
          element: [{ status: "FAILED", tran_id: txn.transaction_id, amount: "1000.00" }],
        }),
      ),
    );
    const failedRes = await verifyInteractiveFee({ transaction_id: txn.transaction_id });
    expect(failedRes).toMatchObject({ success: false, httpStatus: 400 });
    expect("error" in failedRes ? failedRes.error : "").toContain("FAILED");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          status: "VALID",
          tran_id: txn.transaction_id,
          val_id: "REAL-VAL-ID-999",
          bank_tran_id: "bank-1",
          amount: "1000.00",
          currency: "BDT",
        }),
      ),
    );
    h.rpc.mockResolvedValue({
      data: null,
      error: { code: "P0001", message: "Bill balance changed; reconciliation required" },
    });
    const balanceRes = await verifyInteractiveFee({
      transaction_id: txn.transaction_id,
      gateway_ref: "REAL-VAL-ID-999",
    });
    expect(balanceRes).toMatchObject({ success: false, httpStatus: 409 });
    expect("error" in balanceRes ? balanceRes.error : "").toContain(
      "বকেয়া অঙ্ক ইতিমধ্যেই পরিবর্তিত বা পরিশোধিত",
    );
  });
});
