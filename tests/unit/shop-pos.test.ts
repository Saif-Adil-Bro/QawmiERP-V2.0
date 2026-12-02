import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  makeShopReceiptNo,
  validateAndBuildSaleLines,
  type ShopProduct,
} from "@/lib/shop-pos";
import {
  GL_REF_KEYS,
  buildDefaultChartOfAccountsSeed,
} from "@/lib/finance/double-entry";
import { getGlTrialBalance } from "@/lib/finance/double-entry-server";

type FakeShopState = {
  activeMadrasaId: string;
  activeUserId: string;
  metadataByTenant: Record<string, Record<string, any>>;
  saveCountByTenant: Record<string, number>;
  gl_accounts: Array<Record<string, any>>;
  gl_journal_entries: Array<Record<string, any>>;
  gl_journal_lines: Array<Record<string, any>>;
  donationRpcs: Array<Record<string, any>>;
  voucherStatusCalls: Array<Record<string, any>>;
  audits: Array<Record<string, any>>;
  failDonationRpc?: string | null;
};

const stHolder: { current: FakeShopState } = {
  current: {
    activeMadrasaId: "m-shop-a",
    activeUserId: "user-cashier-1",
    metadataByTenant: {},
    saveCountByTenant: {},
    gl_accounts: [],
    gl_journal_entries: [],
    gl_journal_lines: [],
    donationRpcs: [],
    voucherStatusCalls: [],
    audits: [],
    failDonationRpc: null,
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
        if (stHolder.current.failDonationRpc) {
          return {
            data: null,
            error: { message: stHolder.current.failDonationRpc },
          };
        }
        stHolder.current.donationRpcs.push(args);
        return {
          data: {
            receipt: {
              id: `00000000-0000-4000-8000-${String(stHolder.current.donationRpcs.length).padStart(12, "0")}`,
            },
          },
          error: null,
        };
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
    email: "cashier@test.com",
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
    actorEmail: "cashier@test.com",
    actorName: "Cashier",
  })),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async (madrasaId: string) => {
    const existing = stHolder.current.metadataByTenant[madrasaId] || {};
    return structuredClone(existing);
  }),
  saveMadrasaMetadata: vi.fn(async (madrasaId: string, meta: Record<string, any>) => {
    stHolder.current.metadataByTenant[madrasaId] = structuredClone(meta);
    stHolder.current.saveCountByTenant[madrasaId] =
      (stHolder.current.saveCountByTenant[madrasaId] || 0) + 1;
    return true;
  }),
}));

vi.mock("@/lib/finance/funds", () => ({
  postingFund: vi.fn(async () => ({ id: "fund-general", name: "সাধারণ ফান্ড" })),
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

describe("FOLLOWUP46 — Shop / Canteen POS (দোকান বিক্রয়)", () => {
  beforeEach(() => {
    fakeDb.rpc.mockClear();
    stHolder.current = {
      activeMadrasaId: "m-shop-a",
      activeUserId: "user-cashier-1",
      metadataByTenant: {},
      saveCountByTenant: {},
      gl_accounts: [],
      gl_journal_entries: [],
      gl_journal_lines: [],
      donationRpcs: [],
      voucherStatusCalls: [],
      audits: [],
      failDonationRpc: null,
    };
  });

  it("1. cart total math: computes exact line totals, aggregates duplicate product rows, and builds deterministic POS receipt number", () => {
    const products: ShopProduct[] = [
      { id: "p1", name: "খাতা", unit: "টি", sale_price: 35.5, stock_qty: 10, is_active: true },
      { id: "p2", name: "কলম", unit: "টি", sale_price: 10, stock_qty: 20, is_active: true },
    ];

    const res = validateAndBuildSaleLines(products, [
      { product_id: "p1", qty: 2 },
      { product_id: "p2", qty: 3 },
      { product_id: "p1", qty: 1 }, // duplicate row -> aggregated to qty 3
    ]);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.lines).toHaveLength(2);
    expect(res.lines[0]).toMatchObject({
      product_id: "p1",
      qty: 3,
      unit_price: 35.5,
      line_total: 106.5,
    });
    expect(res.lines[1]).toMatchObject({
      product_id: "p2",
      qty: 3,
      unit_price: 10,
      line_total: 30,
    });
    expect(res.total).toBe(136.5);
    expect(makeShopReceiptNo("a1b2-c3d4-e5f6")).toBe("POS-A1B2C3D4");
  });

  it("2. insufficient-stock refusal: refuses the WHOLE sale with Bengali error naming the product and makes zero fund/GL/stock changes", async () => {
    const { createShopProduct, recordShopSale, getShopPosData } = await import(
      "@/app/actions/shop-pos"
    );

    const p1 = await createShopProduct({ name: "খাতা", unit: "টি", sale_price: 40, stock_qty: 10 });
    const p2 = await createShopProduct({ name: "বিস্কুট", unit: "প্যাকেট", sale_price: 15, stock_qty: 2 });
    expect(p1.success && p2.success).toBe(true);

    const res = await recordShopSale({
      lines: [
        { product_id: p1.product!.id, qty: 2 }, // plenty of stock
        { product_id: p2.product!.id, qty: 5 }, // exceeds stock of 2
      ],
    });

    expect(res.error).toBeDefined();
    expect(res.error).toContain("বিস্কুট");
    expect(stHolder.current.donationRpcs).toHaveLength(0);
    expect(stHolder.current.gl_journal_entries).toHaveLength(0);

    // Neither product had its stock decremented
    const data = await getShopPosData();
    expect(data.products.find((p) => p.id === p1.product!.id)?.stock_qty).toBe(10);
    expect(data.products.find((p) => p.id === p2.product!.id)?.stock_qty).toBe(2);
    expect(data.sales).toHaveLength(0);
  });

  it("3. posting order & failure guard: if fund RPC fails, NO GL entry is posted and NO stock is decremented", async () => {
    const { createShopProduct, recordShopSale, getShopPosData } = await import(
      "@/app/actions/shop-pos"
    );

    const p1 = await createShopProduct({ name: "চা", unit: "টি", sale_price: 10, stock_qty: 15 });
    stHolder.current.failDonationRpc = "simulated fund posting failure";

    const res = await recordShopSale({
      lines: [{ product_id: p1.product!.id, qty: 3 }],
    });

    expect(res.error).toContain("simulated fund posting failure");
    expect(stHolder.current.gl_journal_entries).toHaveLength(0);

    const data = await getShopPosData();
    expect(data.products.find((p) => p.id === p1.product!.id)?.stock_qty).toBe(15);
    expect(data.sales).toHaveLength(0);
  });

  it("4. exactly-once fund + GL posting (no custom donation_type), atomic stock decrement + sale append, and audit log", async () => {
    const { createShopProduct, recordShopSale, getShopPosData } = await import(
      "@/app/actions/shop-pos"
    );

    const p1 = await createShopProduct({ name: "খাতা", unit: "টি", sale_price: 50, stock_qty: 10 });
    const p2 = await createShopProduct({ name: "কলম", unit: "টি", sale_price: 10, stock_qty: 20 });

    const savesBeforeSale = stHolder.current.saveCountByTenant["m-shop-a"] || 0;
    const fixedSaleId = "sale-abc12345-uuid";

    const res = await recordShopSale({
      saleId: fixedSaleId,
      paymentMethod: "Cash",
      lines: [
        { product_id: p1.product!.id, qty: 2 },
        { product_id: p2.product!.id, qty: 3 },
      ],
    });

    expect(res.success).toBe(true);
    expect(res.sale?.receipt_no).toBe("POS-SALEABC1");
    expect(res.sale?.total).toBe(130);
    expect(res.sale?.recorded_by).toBe("user-cashier-1");
    expect(typeof res.sale?.recorded_by).toBe("string");
    expect(res.sale?.fund_receipt_id).toBeTruthy();

    // ONE metadata save for both stock decrement + sale record append
    expect(stHolder.current.saveCountByTenant["m-shop-a"]).toBe(savesBeforeSale + 1);

    // Fund RPC called ONCE, notes prefixed "[দোকান বিক্রয়]", NO custom donation_type (FOLLOWUP34)
    expect(stHolder.current.donationRpcs).toHaveLength(1);
    const rpcCall = stHolder.current.donationRpcs[0];
    expect(rpcCall.p_receipt.fund_id).toBe("fund-general");
    expect(rpcCall.p_receipt.amount).toBe(130);
    expect(rpcCall.p_receipt.receipt_no).toBe("POS-SALEABC1");
    expect(rpcCall.p_receipt.notes).toMatch(/^\[দোকান বিক্রয়\]/);
    expect("donation_type" in rpcCall.p_receipt).toBe(false);

    // GL posted ONCE: Dr Cash—General 130 / Cr 4220 দোকান বিক্রয় আয় 130, balanced trial balance
    expect(stHolder.current.gl_journal_entries).toHaveLength(1);
    expect(stHolder.current.gl_journal_entries[0].source_type).toBe("SHOP_SALE");
    expect(stHolder.current.gl_journal_entries[0].source_id).toBe(fixedSaleId);

    const tb = await getGlTrialBalance("m-shop-a", fakeDb);
    expect(tb.report.isBalanced).toBe(true);
    expect(tb.report.totalDebit).toBe(130);
    expect(tb.report.totalCredit).toBe(130);
    const shopIncRow = tb.report.rows.find(
      (r) => r.account.ref_key === GL_REF_KEYS.INCOME_SHOP_SALE
    );
    expect(shopIncRow?.account.code).toBe("4220");
    expect(shopIncRow?.creditBalance).toBe(130);

    // Stock decremented accurately
    const data = await getShopPosData();
    expect(data.products.find((p) => p.id === p1.product!.id)?.stock_qty).toBe(8);
    expect(data.products.find((p) => p.id === p2.product!.id)?.stock_qty).toBe(17);

    // Audit emitted
    expect(
      stHolder.current.audits.some(
        (a) => a.action === "SHOP_SALE_RECORDED" && a.entityLabel === "POS-SALEABC1"
      )
    ).toBe(true);

    // Repeat call with same saleId does NOT double-post
    const repeat = await recordShopSale({
      saleId: fixedSaleId,
      lines: [{ product_id: p1.product!.id, qty: 2 }],
    });
    expect(repeat.success).toBe(true);
    expect(stHolder.current.donationRpcs).toHaveLength(1);
    expect(stHolder.current.gl_journal_entries).toHaveLength(1);
  });

  it("5. voiding a sale voids fund receipt, reverses GL (SHOP_SALE), restocks lines, marks sale voided, and logs SHOP_SALE_VOIDED", async () => {
    const { createShopProduct, recordShopSale, voidShopSale, getShopPosData } = await import(
      "@/app/actions/shop-pos"
    );

    const p1 = await createShopProduct({ name: "মেসওয়াক", unit: "টি", sale_price: 20, stock_qty: 10 });
    const saleRes = await recordShopSale({
      saleId: "sale-void-001",
      lines: [{ product_id: p1.product!.id, qty: 4 }],
    });
    expect(saleRes.success).toBe(true);

    const voidRes = await voidShopSale("sale-void-001", "ভুল এন্ট্রি");
    expect(voidRes.success).toBe(true);
    expect(voidRes.sale?.voided?.reason).toBe("ভুল এন্ট্রি");

    // Fund voucher voided via changeVoucherStatus
    expect(stHolder.current.voucherStatusCalls).toHaveLength(1);
    expect(stHolder.current.voucherStatusCalls[0]).toMatchObject({
      tenant: "m-shop-a",
      id: saleRes.sale!.fund_receipt_id,
      income: true,
      voiding: true,
    });

    // GL reversed (original + reversal = 2 entries, net balance 0)
    expect(stHolder.current.gl_journal_entries).toHaveLength(2);
    expect(stHolder.current.gl_journal_entries[1].source_type).toBe("REVERSAL");
    const tb = await getGlTrialBalance("m-shop-a", fakeDb);
    expect(tb.report.isBalanced).toBe(true);
    const shopIncRow = tb.report.rows.find(
      (r) => r.account.ref_key === GL_REF_KEYS.INCOME_SHOP_SALE
    );
    expect(shopIncRow?.signedBalance || 0).toBe(0);

    // Stock restored back to 10
    const data = await getShopPosData();
    expect(data.products.find((p) => p.id === p1.product!.id)?.stock_qty).toBe(10);
    expect(
      stHolder.current.audits.some((a) => a.action === "SHOP_SALE_VOIDED")
    ).toBe(true);
  });

  it("6. COA seed includes 4220 দোকান বিক্রয় আয় (income:shop_sale) under General fund", () => {
    const seed = buildDefaultChartOfAccountsSeed({ madrasaId: "m-seed-check" });
    const acc = seed.find((a) => a.code === "4220");
    expect(acc).toBeDefined();
    expect(acc?.name_bn).toBe("দোকান বিক্রয় আয়");
    expect(acc?.ref_key).toBe("income:shop_sale");
    expect(acc?.account_type).toBe("income");
    expect(acc?.fund_id).toBe("fund-general");
    expect(acc?.is_system).toBe(true);
  });

  it("7. metadata tenant isolation: products and sales live strictly under the caller's madrasa metadata", async () => {
    const { createShopProduct, recordShopSale, getShopPosData } = await import(
      "@/app/actions/shop-pos"
    );

    // Madrasa A creates product + sale
    stHolder.current.activeMadrasaId = "m-tenant-A";
    const prodA = await createShopProduct({ name: "টুপি", unit: "টি", sale_price: 80, stock_qty: 5 });
    expect(prodA.success).toBe(true);
    const saleA = await recordShopSale({
      lines: [{ product_id: prodA.product!.id, qty: 1 }],
    });
    expect(saleA.success).toBe(true);

    // Switch to Madrasa B -> sees ZERO products and ZERO sales from Madrasa A
    stHolder.current.activeMadrasaId = "m-tenant-B";
    const dataB = await getShopPosData();
    expect(dataB.products).toHaveLength(0);
    expect(dataB.sales).toHaveLength(0);

    // Madrasa B cannot sell Madrasa A's product
    const crossSale = await recordShopSale({
      lines: [{ product_id: prodA.product!.id, qty: 1 }],
    });
    expect(crossSale.error).toBeDefined();
    expect(stHolder.current.metadataByTenant["m-tenant-A"].inventory.shop_products[0].stock_qty).toBe(4);
  });
});
