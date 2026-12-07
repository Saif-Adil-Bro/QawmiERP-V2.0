"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { writeGuard } from "@/lib/action-authorization";
import { toDhakaDateString } from "@/lib/date-utils";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { createAdminClient } from "@/lib/supabase/server";
import { postingFund } from "@/lib/finance/funds";
import { changeVoucherStatus } from "@/lib/finance/voucher-status";
import { logAuditEvent } from "@/lib/audit-log";
import {
  getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting,
} from "@/lib/structured-config";
import { getFundChoices } from "@/app/actions/zakat";
import {
  applySaleStockDecrement,
  applySaleStockRestock,
  DEFAULT_SHOP_FUND,
  nextShopReceiptNo,
  normalizeShopPosSettings,
  normalizeShopProducts,
  normalizeShopSales,
  resolveShopSaleFund,
  roundShopMoney,
  SHOP_POS_SETTINGS_KEY,
  SHOP_POS_SETTINGS_NAMESPACE,
  validateAndBuildSaleLines,
  type ShopCartItemInput,
  type ShopPosSettings,
  type ShopProduct,
  type ShopSale,
  type ShopSaleLine,
} from "@/lib/shop-pos";
import {
  allocateLockedTenantSerial,
  withTenantSerialLock,
} from "@/lib/document-serials";

export interface ShopPosWorkspaceData {
  products: ShopProduct[];
  sales: ShopSale[];
  todayDate: string;
  madrasaName: string;
  incomeFundId?: string | null;
  resolvedFundName?: string;
  funds?: Array<{ id: string; name: string }>;
}

const POS_REVALIDATE_PATHS = [
  "/dashboard/inventory/shop",
  "/dashboard/inventory",
  "/dashboard/zakat/funds",
  "/dashboard/accounting",
  "/dashboard/accounting/reports",
  "/dashboard/accounting/ledger",
];

function revalidateShopPaths() {
  for (const path of POS_REVALIDATE_PATHS) {
    revalidatePath(path);
  }
}

function ensureInventoryBucket(meta: Record<string, any>) {
  if (!meta.inventory || typeof meta.inventory !== "object") {
    meta.inventory = { items: [], allocations: [], maintenance: [] };
  }
  if (!Array.isArray(meta.inventory.shop_products)) {
    meta.inventory.shop_products = [];
  }
  if (!Array.isArray(meta.inventory.shop_sales)) {
    meta.inventory.shop_sales = [];
  }
}

/**
 * Fetches shop products, sales history, Dhaka today date, madrasa name,
 * configured income fund setting, and active fund choices.
 */
export async function getShopPosData(): Promise<ShopPosWorkspaceData> {
  const guard = await writeGuard("inventory");
  if (!guard.allowed || !guard.madrasaId) {
    return {
      products: [],
      sales: [],
      todayDate: toDhakaDateString(),
      madrasaName: "মাদ্রাসা দোকান / ক্যান্টিন",
      incomeFundId: null,
      resolvedFundName: DEFAULT_SHOP_FUND.name,
      funds: [{ id: DEFAULT_SHOP_FUND.id, name: DEFAULT_SHOP_FUND.name }],
    };
  }

  try {
    const [meta, settingRes, activeFunds] = await Promise.all([
      getMadrasaMetadata(guard.madrasaId),
      getStructuredMadrasaSetting<ShopPosSettings>(
        guard.madrasaId,
        SHOP_POS_SETTINGS_NAMESPACE,
        SHOP_POS_SETTINGS_KEY
      ).catch(() => ({ found: false, value: null, source: "fallback" as const })),
      getFundChoices(false).catch(() => []),
    ]);

    const products = normalizeShopProducts(meta.inventory?.shop_products);
    const sales = normalizeShopSales(meta.inventory?.shop_sales);
    const madrasaName =
      String(meta?.madrasa_name || meta?.name || "").trim() ||
      "মাদ্রাসা দোকান / ক্যান্টিন";

    const settings = normalizeShopPosSettings(settingRes?.value);
    const fundsList = (Array.isArray(activeFunds) ? activeFunds : [])
      .filter((f) => f && f.id && f.name && f.is_active !== false)
      .map((f) => ({ id: String(f.id), name: String(f.name) }));

    if (!fundsList.some((f) => f.id === DEFAULT_SHOP_FUND.id)) {
      fundsList.unshift({
        id: DEFAULT_SHOP_FUND.id,
        name: DEFAULT_SHOP_FUND.name,
      });
    }

    const matchedFund = settings.income_fund_id
      ? fundsList.find((f) => f.id === settings.income_fund_id)
      : fundsList.find((f) => f.id === DEFAULT_SHOP_FUND.id);

    return {
      products,
      sales,
      todayDate: toDhakaDateString(),
      madrasaName,
      incomeFundId: settings.income_fund_id,
      resolvedFundName: matchedFund?.name || DEFAULT_SHOP_FUND.name,
      funds: fundsList,
    };
  } catch (error) {
    console.error("Error fetching shop POS data:", error);
    return {
      products: [],
      sales: [],
      todayDate: toDhakaDateString(),
      madrasaName: "মাদ্রাসা দোকান / ক্যান্টিন",
      incomeFundId: null,
      resolvedFundName: DEFAULT_SHOP_FUND.name,
      funds: [{ id: DEFAULT_SHOP_FUND.id, name: DEFAULT_SHOP_FUND.name }],
    };
  }
}

/**
 * Persists the Shop / Canteen POS income fund choice in `madrasa_settings`
 * (`namespace: "inventory"`, `setting_key: "shop_pos"`).
 */
export async function saveShopPosSettings(input: {
  income_fund_id: string | null;
}): Promise<{
  success?: boolean;
  income_fund_id?: string | null;
  fund_name?: string;
  error?: string;
}> {
  const guard = await writeGuard("inventory");
  if (!guard.allowed) return guard.fallback as { error: string };
  if (!guard.madrasaId) return { error: "অননুমোদিত অ্যাক্সেস।" };

  const normalized = normalizeShopPosSettings(input);
  let resolvedFundName: string = DEFAULT_SHOP_FUND.name;

  if (normalized.income_fund_id) {
    try {
      const checked = await postingFund(
        guard.madrasaId,
        normalized.income_fund_id,
        "deposit"
      );
      resolvedFundName = checked.name || normalized.income_fund_id;
    } catch (err: any) {
      return {
        error:
          err?.message ||
          "নির্বাচিত ফান্ডটি সক্রিয় নয় বা জমা গ্রহণের জন্য অনুমোদিত নয়।",
      };
    }
  }

  try {
    const saved = await saveStructuredMadrasaSetting(
      guard.madrasaId,
      SHOP_POS_SETTINGS_NAMESPACE,
      SHOP_POS_SETTINGS_KEY,
      normalized,
      guard.userId || null
    );
    if (!saved.ok) {
      return { error: "ফান্ড সেটিংস সংরক্ষণ করা যায়নি।" };
    }

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: guard.userId || null,
      actorEmail: guard.actorEmail || null,
      module: "inventory",
      action: "SHOP_POS_SETTINGS_UPDATED",
      entityType: "shop_pos_settings",
      entityId: SHOP_POS_SETTINGS_KEY,
      entityLabel: resolvedFundName,
      summary: `দোকান বিক্রির আয়ের ফান্ড হালনাগাদ করা হয়েছে: ${resolvedFundName}`,
      newValue: {
        income_fund_id: normalized.income_fund_id,
        fund_name: resolvedFundName,
      },
    });

    revalidatePath("/dashboard/inventory/shop");
    return {
      success: true,
      income_fund_id: normalized.income_fund_id,
      fund_name: resolvedFundName,
    };
  } catch (error: any) {
    return {
      error: error?.message || "ফান্ড সেটিংস সংরক্ষণ ব্যর্থ হয়েছে।",
    };
  }
}

/**
 * Creates a new shop/canteen product inside `meta.inventory.shop_products`.
 */
export async function createShopProduct(input: {
  name: string;
  unit: string;
  sale_price: number;
  stock_qty: number;
}): Promise<{ success?: boolean; product?: ShopProduct; error?: string }> {
  const guard = await writeGuard("inventory");
  if (!guard.allowed) return guard.fallback as { error: string };
  if (!guard.madrasaId) return { error: "অননুমোদিত অ্যাক্সেস।" };

  const name = String(input?.name || "").trim();
  const unit = String(input?.unit || "টি").trim() || "টি";
  const salePrice = roundShopMoney(Number(input?.sale_price));
  const stockQty = Math.floor(Number(input?.stock_qty ?? 0));

  if (!name) return { error: "পণ্যের নাম আবশ্যক।" };
  if (!Number.isFinite(salePrice) || salePrice <= 0) {
    return { error: "বিক্রয়মূল্য ০-এর বেশি হতে হবে।" };
  }
  if (!Number.isFinite(stockQty) || stockQty < 0) {
    return { error: "স্টক সংখ্যা ০ বা তার বেশি হতে হবে।" };
  }

  try {
    const meta = await getMadrasaMetadata(guard.madrasaId);
    ensureInventoryBucket(meta);
    const products = normalizeShopProducts(meta.inventory.shop_products);

    const nowIso = new Date().toISOString();
    const product: ShopProduct = {
      id: `shp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
      name,
      unit,
      sale_price: salePrice,
      stock_qty: stockQty,
      is_active: true,
      created_at: nowIso,
      updated_at: nowIso,
    };

    meta.inventory.shop_products = [product, ...products];
    await saveMadrasaMetadata(guard.madrasaId, meta);

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: guard.userId || null,
      actorEmail: guard.actorEmail || null,
      module: "inventory",
      action: "SHOP_PRODUCT_CREATED",
      entityType: "shop_product",
      entityId: product.id,
      entityLabel: product.name,
      summary: `দোকানের নতুন পণ্য যোগ করা হয়েছে: ${product.name} (৳${product.sale_price}/${product.unit}, স্টক: ${product.stock_qty})`,
      newValue: product as unknown as Record<string, unknown>,
    });

    revalidatePath("/dashboard/inventory/shop");
    return { success: true, product };
  } catch (error: any) {
    return { error: error?.message || "পণ্য সংরক্ষণ ব্যর্থ হয়েছে।" };
  }
}

/**
 * Updates product details (name, unit, sale_price, is_active).
 */
export async function updateShopProduct(
  productId: string,
  input: {
    name?: string;
    unit?: string;
    sale_price?: number;
    is_active?: boolean;
  }
): Promise<{ success?: boolean; product?: ShopProduct; error?: string }> {
  const guard = await writeGuard("inventory");
  if (!guard.allowed) return guard.fallback as { error: string };
  if (!guard.madrasaId) return { error: "অননুমোদিত অ্যাক্সেস।" };

  const id = String(productId || "").trim();
  if (!id) return { error: "পণ্য আইডি আবশ্যক।" };

  try {
    const meta = await getMadrasaMetadata(guard.madrasaId);
    ensureInventoryBucket(meta);
    const products = normalizeShopProducts(meta.inventory.shop_products);
    const idx = products.findIndex((p) => p.id === id);
    if (idx === -1) return { error: "পণ্য খুঁজে পাওয়া যায়নি।" };

    const prev = products[idx];
    const nextName =
      input.name !== undefined ? String(input.name).trim() : prev.name;
    const nextUnit =
      input.unit !== undefined
        ? String(input.unit).trim() || prev.unit
        : prev.unit;
    const nextPrice =
      input.sale_price !== undefined
        ? roundShopMoney(Number(input.sale_price))
        : prev.sale_price;
    const nextActive =
      input.is_active !== undefined ? Boolean(input.is_active) : prev.is_active;

    if (!nextName) return { error: "পণ্যের নাম খালি রাখা যাবে না।" };
    if (!Number.isFinite(nextPrice) || nextPrice <= 0) {
      return { error: "বিক্রয়মূল্য ০-এর বেশি হতে হবে।" };
    }

    const updated: ShopProduct = {
      ...prev,
      name: nextName,
      unit: nextUnit,
      sale_price: nextPrice,
      is_active: nextActive,
      updated_at: new Date().toISOString(),
    };

    products[idx] = updated;
    meta.inventory.shop_products = products;
    await saveMadrasaMetadata(guard.madrasaId, meta);

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: guard.userId || null,
      actorEmail: guard.actorEmail || null,
      module: "inventory",
      action: "SHOP_PRODUCT_UPDATED",
      entityType: "shop_product",
      entityId: updated.id,
      entityLabel: updated.name,
      summary: `দোকানের পণ্য আপডেট করা হয়েছে: ${updated.name} (৳${updated.sale_price}/${updated.unit}, স্ট্যাটাস: ${updated.is_active ? "সক্রিয়" : "নিষ্ক্রিয়"})`,
      oldValue: prev as unknown as Record<string, unknown>,
      newValue: updated as unknown as Record<string, unknown>,
    });

    revalidatePath("/dashboard/inventory/shop");
    return { success: true, product: updated };
  } catch (error: any) {
    return { error: error?.message || "পণ্য আপডেট ব্যর্থ হয়েছে।" };
  }
}

/**
 * Restocks an existing product (`stock_qty += addQty`).
 */
export async function restockShopProduct(
  productId: string,
  addQty: number
): Promise<{ success?: boolean; product?: ShopProduct; error?: string }> {
  const guard = await writeGuard("inventory");
  if (!guard.allowed) return guard.fallback as { error: string };
  if (!guard.madrasaId) return { error: "অননুমোদিত অ্যাক্সেস।" };

  const id = String(productId || "").trim();
  const qty = Number(addQty);
  if (!id) return { error: "পণ্য আইডি আবশ্যক।" };
  if (!Number.isFinite(qty) || !Number.isInteger(qty) || qty < 1) {
    return { error: "রিস্টক পরিমাণ কমপক্ষে ১ (পূর্ণ সংখ্যা) হতে হবে।" };
  }

  try {
    const meta = await getMadrasaMetadata(guard.madrasaId);
    ensureInventoryBucket(meta);
    const products = normalizeShopProducts(meta.inventory.shop_products);
    const idx = products.findIndex((p) => p.id === id);
    if (idx === -1) return { error: "পণ্য খুঁজে পাওয়া যায়নি।" };

    const prev = products[idx];
    const updated: ShopProduct = {
      ...prev,
      stock_qty: prev.stock_qty + qty,
      updated_at: new Date().toISOString(),
    };

    products[idx] = updated;
    meta.inventory.shop_products = products;
    await saveMadrasaMetadata(guard.madrasaId, meta);

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: guard.userId || null,
      actorEmail: guard.actorEmail || null,
      module: "inventory",
      action: "SHOP_PRODUCT_UPDATED",
      entityType: "shop_product",
      entityId: updated.id,
      entityLabel: updated.name,
      summary: `দোকানের পণ্য রিস্টক: ${updated.name} (+${qty} ${updated.unit}, নতুন স্টক: ${updated.stock_qty})`,
      oldValue: { stock_qty: prev.stock_qty },
      newValue: { stock_qty: updated.stock_qty, added_qty: qty },
    });

    revalidatePath("/dashboard/inventory/shop");
    return { success: true, product: updated };
  } catch (error: any) {
    return { error: error?.message || "রিস্টক ব্যর্থ হয়েছে।" };
  }
}

/**
 * Internal helper mirroring `collectFineInternal` in `app/actions/library.ts`.
 * Posts shop sale proceeds ONCE into:
 *   1. General fund books via `finance_receive_donation` RPC (no custom `donation_type`)
 *   2. Double-entry GL via `postGlForShopSale` (`Dr Cash—General / Cr 4220 দোকান বিক্রয় আয়`,
 *      `source_type = SHOP_SALE`, `source_id = saleId`, idempotency-guarded)
 *
 * Returns `{ ok: true, fundReceiptId, glEntryId }` only when BOTH postings succeed.
 */
async function collectShopSaleInternal(params: {
  madrasaId: string;
  saleId: string;
  receiptNo: string;
  date: string;
  total: number;
  lines: ShopSaleLine[];
  paymentMethod: string;
  actorId: string | null;
}): Promise<
  | {
      ok: true;
      fundId: string;
      fundName: string;
      fundReceiptId: string | null;
      glEntryId: string | null;
    }
  | { ok: false; error: string }
> {
  const adminClient = await createAdminClient();

  // 1. Resolve configured shop income fund (falling back to fund-general if unset/missing/archived)
  const settingRes = await getStructuredMadrasaSetting<ShopPosSettings>(
    params.madrasaId,
    SHOP_POS_SETTINGS_NAMESPACE,
    SHOP_POS_SETTINGS_KEY
  ).catch(() => ({ found: false, value: null, source: "fallback" as const }));
  const shopSettings = normalizeShopPosSettings(settingRes?.value);

  const fund = await resolveShopSaleFund(
    params.madrasaId,
    shopSettings.income_fund_id,
    (tenant, id, use) => postingFund(tenant, id, use)
  );

  const itemSummary = params.lines
    .map((l) => `${l.name} ×${l.qty}`)
    .join(", ")
    .slice(0, 180);
  const notes = `[দোকান বিক্রয়] ${itemSummary} | রসিদ: ${params.receiptNo}`;

  // IMPORTANT (FOLLOWUP34): do NOT pass any custom `donation_type`; the `finance_guard_posting` trigger rejects it.
  const { data: posted, error: fundErr } = await adminClient.rpc(
    "finance_receive_donation",
    {
      t: params.madrasaId,
      p_operator: params.actorId,
      p_method: params.paymentMethod,
      p_donor: null,
      p_receipt: {
        donor_id: null,
        member_id: null,
        amount: params.total,
        fund_id: fund.id,
        fund_name: fund.name,
        donation_date: params.date,
        receipt_no: params.receiptNo,
        notes,
      },
    }
  );

  if (fundErr) {
    return {
      ok: false,
      error: `ফান্ড খতিয়ানে বিক্রয় পোস্টিং ব্যর্থ: ${fundErr.message}`,
    };
  }

  const fundReceiptId: string | null = posted?.receipt?.id
    ? String(posted.receipt.id)
    : null;

  // 2. Post ONCE into double-entry GL (Dr Cash—<resolved fund> / Cr 4220 দোকান বিক্রয় আয়)
  const { postGlForShopSale } = await import("@/lib/finance/double-entry-server");
  const glRes = await postGlForShopSale(
    {
      madrasaId: params.madrasaId,
      date: params.date,
      saleId: params.saleId,
      amount: params.total,
      receiptNo: params.receiptNo,
      itemSummary,
      fundId: fund.id,
      fundName: fund.name,
      actorId: params.actorId,
    },
    adminClient
  );

  if (!glRes.ok) {
    return {
      ok: false,
      error: glRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।",
    };
  }

  return {
    ok: true,
    fundId: fund.id,
    fundName: fund.name,
    fundReceiptId,
    glEntryId: glRes.entryId || null,
  };
}

/**
 * Records a Shop / Canteen POS sale.
 * Strict posting order:
 *   1. Validate ALL cart lines (active, qty >= 1, stock sufficient) — refuse whole sale on any failure.
 *   2. Post to resolved fund via `finance_receive_donation` RPC (no custom `donation_type`).
 *   3. Post to GL via `postGlForShopSale` (`Dr Cash—<fund> / Cr 4220`, `SHOP_SALE`).
 *   4. ONLY after BOTH postings succeed: decrement stock and append sale record in ONE metadata save.
 *   5. Emit `SHOP_SALE_RECORDED` audit log and revalidate paths.
 */
export async function recordShopSale(input: {
  lines: ShopCartItemInput[];
  paymentMethod?: string;
  saleId?: string;
}): Promise<{ success?: boolean; sale?: ShopSale; error?: string }> {
  const guard = await writeGuard("inventory");
  if (!guard.allowed) return guard.fallback as { error: string };
  if (!guard.madrasaId) return { error: "অননুমোদিত অ্যাক্সেস।" };

  const madrasaId = guard.madrasaId;
  const actorId = guard.userId ? String(guard.userId) : "";
  const paymentMethod = String(input?.paymentMethod || "Cash").trim() || "Cash";

  try {
    return await withTenantSerialLock(`${madrasaId}:POS`, async () => {
      const meta = await getMadrasaMetadata(madrasaId);
      ensureInventoryBucket(meta);
      const products = normalizeShopProducts(meta.inventory.shop_products);
      const existingSales = normalizeShopSales(meta.inventory.shop_sales);

      // 1. Validate EVERY line before any money posting or stock change
      const validated = validateAndBuildSaleLines(products, input?.lines || []);
      if (!validated.ok) {
        return { error: validated.error };
      }

      const saleId =
        String(input?.saleId || "").trim() || crypto.randomUUID();

      // Prevent duplicate recording if the same saleId was already persisted
      const existing = existingSales.find((s) => s.id === saleId);
      if (existing) {
        return { success: true, sale: existing };
      }

      const adminClient = await createAdminClient();
      const storedCounter = Math.max(
        Number(meta.inventory.shop_sale_counter || 0),
        Number(meta.document_counters?.POS || 0),
      );
      const localSerial = nextShopReceiptNo(existingSales, storedCounter);
      const allocated = await allocateLockedTenantSerial({
        adminClient,
        madrasaId,
        series: "POS",
        prefix: "POS-",
        localFloor: localSerial.floor,
        minDigits: 5,
      });
      const receiptNo = allocated.number;

      const today = toDhakaDateString();

      // 2 & 3. Post to resolved fund FIRST, then Double-Entry GL SECOND
      const posted = await collectShopSaleInternal({
        madrasaId,
        saleId,
        receiptNo,
        date: today,
        total: validated.total,
        lines: validated.lines,
        paymentMethod,
        actorId: actorId || null,
      });

      if (!posted.ok) {
        // Do NOT change stock or append sale when fund/GL posting fails
        return { error: posted.error };
      }

      // 4. Only after BOTH postings succeed: decrement stock + append sale in ONE metadata save
      const nowIso = new Date().toISOString();
      const updatedProducts = applySaleStockDecrement(
        products,
        validated.lines,
        nowIso
      );

      const saleRecord: ShopSale = {
        id: saleId,
        receipt_no: receiptNo,
        lines: validated.lines,
        total: validated.total,
        date: today,
        recorded_by: actorId,
        recorded_by_name: guard.actorName || guard.actorEmail || undefined,
        payment_method: paymentMethod,
        fund_id: posted.fundId,
        fund_name: posted.fundName,
        fund_receipt_id: posted.fundReceiptId,
        gl_entry_id: posted.glEntryId,
      };

      meta.inventory.shop_products = updatedProducts;
      meta.inventory.shop_sales = [saleRecord, ...existingSales];
      meta.inventory.shop_sale_counter = Math.max(
        Number(meta.inventory.shop_sale_counter || 0),
        allocated.nextCounter,
      );
      meta.document_counters = {
        ...(meta.document_counters || {}),
        POS: Math.max(Number(meta.document_counters?.POS || 0), allocated.nextCounter),
      };
      await saveMadrasaMetadata(madrasaId, meta);

      // 5. Audit log
      await logAuditEvent({
        madrasaId,
        actorId: actorId || null,
        actorEmail: guard.actorEmail || null,
        module: "inventory",
        action: "SHOP_SALE_RECORDED",
        entityType: "shop_sale",
        entityId: saleRecord.id,
        entityLabel: saleRecord.receipt_no,
        summary: `দোকান বিক্রয় সম্পন্ন: রসিদ ${saleRecord.receipt_no}, মোট ৳${saleRecord.total} (${saleRecord.lines.length}টি আইটেম)`,
        newValue: {
          receipt_no: saleRecord.receipt_no,
          total: saleRecord.total,
          date: saleRecord.date,
          payment_method: paymentMethod,
          fund_receipt_id: saleRecord.fund_receipt_id,
          gl_entry_id: saleRecord.gl_entry_id,
          lines: saleRecord.lines,
        },
      });

      revalidateShopPaths();
      return { success: true, sale: saleRecord };
    });
  } catch (error: any) {
    return { error: error?.message || "বিক্রয় সংরক্ষণ ব্যর্থ হয়েছে।" };
  }
}

/**
 * Voids a previously recorded Shop / Canteen POS sale:
 *   1. Voids the General fund donation receipt via `changeVoucherStatus` (same path as FOLLOWUP30).
 *   2. Reverses the double-entry GL journal via `reverseGlForSource(sourceType: "SHOP_SALE")`.
 *   3. Only after BOTH succeed: restocks sold lines and marks the sale `voided` in ONE metadata save.
 *   4. Emits `SHOP_SALE_VOIDED` audit log.
 */
export async function voidShopSale(
  saleId: string,
  reason: string
): Promise<{ success?: boolean; sale?: ShopSale; error?: string }> {
  const guard = await writeGuard("inventory");
  if (!guard.allowed) return guard.fallback as { error: string };
  if (!guard.madrasaId || !guard.userId) return { error: "অননুমোদিত অ্যাক্সেস।" };

  const id = String(saleId || "").trim();
  const cleanReason = String(reason || "").trim();
  if (!id) return { error: "বিক্রয় আইডি আবশ্যক।" };
  if (!cleanReason) return { error: "বাতিলের কারণ উল্লেখ করুন।" };

  try {
    const meta = await getMadrasaMetadata(guard.madrasaId);
    ensureInventoryBucket(meta);
    const products = normalizeShopProducts(meta.inventory.shop_products);
    const sales = normalizeShopSales(meta.inventory.shop_sales);

    const idx = sales.findIndex((s) => s.id === id);
    if (idx === -1) return { error: "বিক্রয় রেকর্ড খুঁজে পাওয়া যায়নি।" };

    const sale = sales[idx];
    if (sale.voided) {
      return { error: "এই বিক্রয় রসিদটি ইতিমধ্যেই বাতিল করা হয়েছে।" };
    }
    if (!sale.fund_receipt_id) {
      return {
        error:
          "মূল ফান্ড রসিদ আইডি না থাকায় এই বিক্রয় স্বয়ংক্রিয়ভাবে বাতিল করা যাচ্ছে না।",
      };
    }

    const actorId = String(guard.userId);

    // 1. Void the fund receipt in SQL & roll back General fund balance
    const voucherVoided = await changeVoucherStatus(
      guard.madrasaId,
      actorId,
      sale.fund_receipt_id,
      true,
      `[দোকান বিক্রয় বাতিল: ${sale.receipt_no}] ${cleanReason}`,
      true
    );
    if (!voucherVoided) {
      return { error: "ফান্ড খতিয়ানে মূল বিক্রয় রসিদ খুঁজে পাওয়া যায়নি।" };
    }

    // 2. Reverse the GL journal entry for SHOP_SALE
    const adminClient = await createAdminClient();
    const { reverseGlForSource } = await import("@/lib/finance/double-entry-server");
    const glRev = await reverseGlForSource(
      {
        madrasaId: guard.madrasaId,
        sourceType: "SHOP_SALE",
        sourceId: sale.id,
        reason: `দোকান বিক্রয় বাতিল (${sale.receipt_no}): ${cleanReason}`,
        actorId,
      },
      adminClient
    );
    if (!glRev.ok) {
      return {
        error: glRev.error || "জেনারেল লেজার রিভার্সাল ব্যর্থ হয়েছে।",
      };
    }

    // 3. Only after BOTH succeed: restock lines & mark sale voided in ONE metadata save
    const nowIso = new Date().toISOString();
    const restockedProducts = applySaleStockRestock(products, sale.lines, nowIso);
    const updatedSale: ShopSale = {
      ...sale,
      voided: {
        at: nowIso,
        by: actorId,
        reason: cleanReason,
      },
    };

    sales[idx] = updatedSale;
    meta.inventory.shop_products = restockedProducts;
    meta.inventory.shop_sales = sales;
    await saveMadrasaMetadata(guard.madrasaId, meta);

    // 4. Audit log
    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId,
      actorEmail: guard.actorEmail || null,
      module: "inventory",
      action: "SHOP_SALE_VOIDED",
      entityType: "shop_sale",
      entityId: updatedSale.id,
      entityLabel: updatedSale.receipt_no,
      summary: `দোকান বিক্রয় বাতিল ও স্টক ফেরত: রসিদ ${updatedSale.receipt_no}, মোট ৳${updatedSale.total} — কারণ: ${cleanReason}`,
      oldValue: { total: sale.total, voided: null },
      newValue: {
        receipt_no: updatedSale.receipt_no,
        total: updatedSale.total,
        voided: updatedSale.voided,
        fund_receipt_id: updatedSale.fund_receipt_id,
      },
      severity: "WARNING",
    });

    revalidateShopPaths();
    return { success: true, sale: updatedSale };
  } catch (error: any) {
    return { error: error?.message || "বিক্রয় বাতিল ব্যর্থ হয়েছে।" };
  }
}
