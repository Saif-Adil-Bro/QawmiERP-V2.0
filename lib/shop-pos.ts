/**
 * Pure domain logic for Shop / Canteen POS (দোকান বিক্রয়) inside the inventory module.
 * Zero DB / Next.js side effects — safe to import anywhere and unit-test directly.
 */

import { computeNextSerial, formatSequentialNo } from "./document-serials";
import { isRestrictedFund } from "./fund-utils";

export const VALID_SHOP_PAYMENT_METHODS = new Set([
  "Cash",
  "bKash",
  "Nagad",
  "Bank",
]);

export const SHOP_PRODUCT_UNITS = [
  "টি",
  "প্যাকেট",
  "কেজি",
  "বোতল",
  "লিটার",
  "বক্স",
] as const;

export interface ShopProduct {
  id: string;
  name: string;
  unit: string;
  sale_price: number;
  stock_qty: number;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface ShopSaleLine {
  product_id: string;
  name: string;
  qty: number;
  unit_price: number;
  line_total: number;
}

export interface ShopSaleVoidInfo {
  at: string;
  by: string;
  reason: string;
}

export const SHOP_POS_SETTINGS_NAMESPACE = "inventory";
export const SHOP_POS_SETTINGS_KEY = "shop_pos";

export const DEFAULT_SHOP_FUND = {
  id: "fund-general",
  name: "সাধারণ ফান্ড",
} as const;

export interface ShopPosSettings {
  income_fund_id: string | null;
}

export function normalizeShopPosSettings(raw: unknown): ShopPosSettings {
  if (!raw || typeof raw !== "object") {
    return { income_fund_id: null };
  }
  const rawId = (raw as Record<string, unknown>).income_fund_id;
  if (typeof rawId !== "string") {
    return { income_fund_id: null };
  }
  const clean = rawId.trim();
  return { income_fund_id: clean || null };
}

/**
 * Resolves the destination fund for a Shop / Canteen POS sale.
 * Strict rules (no silent fallback on invalid/archived/restricted configured fund):
 * 1. Rejects restricted funds (Zakat / Fitra / Lillah / Goraba) with a clear error.
 * 2. If `configuredFundId` is explicitly set and missing, archived, disallowed, or restricted,
 *    throws a clear error blocking the sale so money is never silently rerouted.
 * 3. When unset (`null`/blank), resolves `fund-general` via `postingFundFn`.
 */
export async function resolveShopSaleFund(
  madrasaId: string,
  configuredFundId: string | null | undefined,
  postingFundFn: (
    tenant: string,
    id: unknown,
    use: "deposit"
  ) => Promise<{ id: string; name: string; type?: string | null; is_restricted?: boolean | null }>
): Promise<{ id: string; name: string }> {
  const cleanId =
    typeof configuredFundId === "string" ? configuredFundId.trim() : "";

  const targetId = cleanId || DEFAULT_SHOP_FUND.id;
  if (isRestrictedFund({ id: targetId, name: targetId })) {
    throw new Error(
      "যাকাত, ফিতরা, লিল্লাহ বা গোরাবা ফান্ডে দোকান বিক্রয়ের আয় জমা করা যাবে না। অনুগ্রহ করে সেটিংস থেকে বৈধ ফান্ড নির্বাচন করুন।"
    );
  }

  let resolved: { id: string; name: string; type?: string | null; is_restricted?: boolean | null };
  try {
    resolved = await postingFundFn(madrasaId, targetId, "deposit");
  } catch (err: any) {
    throw new Error(
      err?.message ||
        "নির্বাচিত দোকান বিক্রয় ফান্ডটি সক্রিয় নয় বা অনুমোদিত নয়। অনুগ্রহ করে সেটিংস থেকে বৈধ ফান্ড নির্বাচন করুন।"
    );
  }

  if (!resolved?.id) {
    throw new Error(
      "নির্বাচিত দোকান বিক্রয় ফান্ডটি খুঁজে পাওয়া যায়নি। অনুগ্রহ করে সেটিংস থেকে বৈধ ফান্ড নির্বাচন করুন।"
    );
  }

  if (isRestrictedFund(resolved)) {
    throw new Error(
      "যাকাত, ফিতরা, লিল্লাহ বা গোরাবা ফান্ডে দোকান বিক্রয়ের আয় জমা করা যাবে না। অনুগ্রহ করে সেটিংস থেকে বৈধ ফান্ড নির্বাচন করুন।"
    );
  }

  return {
    id: resolved.id,
    name: resolved.name || (resolved.id === DEFAULT_SHOP_FUND.id ? DEFAULT_SHOP_FUND.name : resolved.id),
  };
}

export interface ShopSale {
  id: string;
  receipt_no: string;
  lines: ShopSaleLine[];
  total: number;
  date: string; // YYYY-MM-DD (Asia/Dhaka)
  recorded_by: string; // User ID string
  recorded_by_name?: string;
  payment_method?: string;
  fund_id?: string | null;
  fund_name?: string | null;
  fund_receipt_id?: string | null;
  gl_entry_id?: string | null;
  voided?: ShopSaleVoidInfo;
}

export interface ShopCartItemInput {
  product_id: string;
  qty: number;
}

export function roundShopMoney(value: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

/**
 * Formats a sequential POS receipt number (`POS-00001`, `POS-00002`, ...).
 */
export function makeShopReceiptNo(sequence: number | string = 1): string {
  const num = typeof sequence === "number" ? sequence : Number.parseInt(String(sequence), 10);
  return formatSequentialNo("POS-", Number.isFinite(num) && num >= 1 ? num : 1, 5);
}

/**
 * Computes the next per-tenant sequential POS receipt number (`POS-00001`)
 * from existing sales and any stored counter, continuing seamlessly from
 * legacy sales without renumbering historical records.
 */
export function nextShopReceiptNo(
  sales: Array<{ receipt_no?: string | null } | string>,
  storedCounter?: number | null,
): { receiptNo: string; nextCounter: number; floor: number } {
  const res = computeNextSerial(
    "POS-",
    sales.map((s) => (typeof s === "string" ? s : s?.receipt_no)),
    {
      storedCounter,
      minExistingCount: sales.length,
      minDigits: 5,
    },
  );
  return { receiptNo: res.number, nextCounter: res.nextCounter, floor: res.floor };
}

/**
 * Normalizes untrusted `meta.inventory.shop_products` array.
 */
export function normalizeShopProducts(raw: unknown): ShopProduct[] {
  if (!Array.isArray(raw)) return [];
  const out: ShopProduct[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = String(r.id || "").trim();
    const name = String(r.name || "").trim();
    if (!id || !name) continue;
    out.push({
      id,
      name,
      unit: String(r.unit || "টি").trim() || "টি",
      sale_price: Math.max(0, roundShopMoney(Number(r.sale_price ?? 0))),
      stock_qty: Math.max(0, Math.floor(Number(r.stock_qty ?? 0) || 0)),
      is_active: r.is_active !== false,
      created_at: typeof r.created_at === "string" ? r.created_at : undefined,
      updated_at: typeof r.updated_at === "string" ? r.updated_at : undefined,
    });
  }
  return out;
}

/**
 * Normalizes untrusted `meta.inventory.shop_sales` array.
 */
export function normalizeShopSales(raw: unknown): ShopSale[] {
  if (!Array.isArray(raw)) return [];
  const out: ShopSale[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = String(r.id || "").trim();
    if (!id) continue;
    const rawLines = Array.isArray(r.lines) ? r.lines : [];
    const lines: ShopSaleLine[] = rawLines
      .filter((l): l is Record<string, unknown> => Boolean(l && typeof l === "object"))
      .map((l) => {
        const qty = Math.max(0, Math.floor(Number(l.qty ?? 0) || 0));
        const unit_price = Math.max(0, roundShopMoney(Number(l.unit_price ?? 0)));
        const line_total = roundShopMoney(Number(l.line_total ?? qty * unit_price));
        return {
          product_id: String(l.product_id || ""),
          name: String(l.name || "পণ্য"),
          qty,
          unit_price,
          line_total,
        };
      });
    const rawVoided =
      r.voided && typeof r.voided === "object"
        ? (r.voided as Record<string, unknown>)
        : null;
    const voided: ShopSaleVoidInfo | undefined =
      rawVoided && typeof rawVoided.at === "string"
        ? {
            at: rawVoided.at,
            by: String(rawVoided.by || ""),
            reason: String(rawVoided.reason || ""),
          }
        : undefined;

    out.push({
      id,
      receipt_no: String(r.receipt_no || makeShopReceiptNo(out.length + 1)),
      lines,
      total: roundShopMoney(Number(r.total ?? 0)),
      date: String(r.date || ""),
      recorded_by: String(r.recorded_by || ""),
      recorded_by_name:
        typeof r.recorded_by_name === "string" ? r.recorded_by_name : undefined,
      payment_method:
        typeof r.payment_method === "string" ? r.payment_method : "Cash",
      fund_id: typeof r.fund_id === "string" ? r.fund_id : null,
      fund_name: typeof r.fund_name === "string" ? r.fund_name : null,
      fund_receipt_id:
        typeof r.fund_receipt_id === "string" ? r.fund_receipt_id : null,
      gl_entry_id: typeof r.gl_entry_id === "string" ? r.gl_entry_id : null,
      voided,
    });
  }
  return out;
}

/**
 * Validates every cart line against active products & available stock, aggregates duplicate
 * product rows, and computes exact line totals + grand total.
 * If ANY line fails validation, refuses the WHOLE sale with a clear Bengali message naming the product.
 */
export function validateAndBuildSaleLines(
  products: ShopProduct[],
  cart: ShopCartItemInput[]
):
  | { ok: true; lines: ShopSaleLine[]; total: number }
  | { ok: false; error: string } {
  if (!Array.isArray(cart) || cart.length === 0) {
    return { ok: false, error: "বিক্রয়ের জন্য কমপক্ষে একটি পণ্য কার্টে যোগ করুন।" };
  }

  const productById = new Map(products.map((p) => [p.id, p]));

  // Aggregate quantities per product_id in insertion order so duplicate lines cannot bypass stock checks
  const aggregated = new Map<string, number>();
  for (const rawLine of cart) {
    const productId = String(rawLine?.product_id || "").trim();
    if (!productId) {
      return { ok: false, error: "অবৈধ পণ্য নির্বাচন করা হয়েছে।" };
    }
    const product = productById.get(productId);
    if (!product) {
      return { ok: false, error: `পণ্য খুঁজে পাওয়া যায়নি (${productId})।` };
    }
    const qtyNum = Number(rawLine?.qty);
    if (!Number.isFinite(qtyNum) || !Number.isInteger(qtyNum) || qtyNum < 1) {
      return {
        ok: false,
        error: `‘${product.name}’ পণ্যের পরিমাণ কমপক্ষে ১ (পূর্ণ সংখ্যা) হতে হবে।`,
      };
    }
    aggregated.set(productId, (aggregated.get(productId) || 0) + qtyNum);
  }

  const lines: ShopSaleLine[] = [];
  let total = 0;

  for (const [productId, qty] of aggregated.entries()) {
    const product = productById.get(productId)!;

    if (!product.is_active) {
      return {
        ok: false,
        error: `‘${product.name}’ পণ্যটি বর্তমানে নিষ্ক্রিয় রয়েছে — বিক্রয় সম্ভব নয়।`,
      };
    }

    if (product.sale_price <= 0) {
      return {
        ok: false,
        error: `‘${product.name}’ পণ্যের বিক্রয়মূল্য ০-এর বেশি হতে হবে।`,
      };
    }

    if (product.stock_qty < qty) {
      return {
        ok: false,
        error: `‘${product.name}’ পণ্যের পর্যাপ্ত স্টক নেই (মজুদ: ${product.stock_qty} ${product.unit}, চাওয়া হয়েছে: ${qty} ${product.unit})।`,
      };
    }

    const unit_price = roundShopMoney(product.sale_price);
    const line_total = roundShopMoney(unit_price * qty);
    total = roundShopMoney(total + line_total);

    lines.push({
      product_id: product.id,
      name: product.name,
      qty,
      unit_price,
      line_total,
    });
  }

  if (total <= 0) {
    return { ok: false, error: "মোট বিক্রয়মূল্য ০-এর বেশি হতে হবে।" };
  }

  return { ok: true, lines, total };
}

/**
 * Pure helper: decrements `stock_qty` for each sold line.
 */
export function applySaleStockDecrement(
  products: ShopProduct[],
  lines: ShopSaleLine[],
  nowIso: string
): ShopProduct[] {
  const qtyByProduct = new Map<string, number>();
  for (const line of lines) {
    qtyByProduct.set(
      line.product_id,
      (qtyByProduct.get(line.product_id) || 0) + line.qty
    );
  }

  return products.map((product) => {
    const dec = qtyByProduct.get(product.id);
    if (!dec) return product;
    return {
      ...product,
      stock_qty: Math.max(0, product.stock_qty - dec),
      updated_at: nowIso,
    };
  });
}

/**
 * Pure helper: restocks `stock_qty` for each line when a sale is voided.
 */
export function applySaleStockRestock(
  products: ShopProduct[],
  lines: ShopSaleLine[],
  nowIso: string
): ShopProduct[] {
  const qtyByProduct = new Map<string, number>();
  for (const line of lines) {
    qtyByProduct.set(
      line.product_id,
      (qtyByProduct.get(line.product_id) || 0) + line.qty
    );
  }

  return products.map((product) => {
    const inc = qtyByProduct.get(product.id);
    if (!inc) return product;
    return {
      ...product,
      stock_qty: product.stock_qty + inc,
      updated_at: nowIso,
    };
  });
}
