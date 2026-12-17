import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
  parsePagination,
} from "@/lib/mobile-api";
import { readJsonStore, writeJsonStore } from "@/lib/madrasa-store";
import { logAuditEvent } from "@/lib/audit-log";
import { toDhakaDateStringFrom } from "@/lib/date-utils";
import {
  type AssetCategory,
  type AssetCondition,
  type AssetItem,
  VALID_ASSET_CATEGORIES,
  VALID_ASSET_CONDITIONS,
  generateNextAssetCode,
  getAssetCategoryName,
} from "@/lib/inventory";

export const dynamic = "force-dynamic";

function readUnifiedInventoryItems(store: Record<string, any>): AssetItem[] {
  const canonical: AssetItem[] = Array.isArray(store.inventory?.items)
    ? store.inventory.items
    : [];
  const legacy: any[] = Array.isArray(store.inventory_items)
    ? store.inventory_items
    : [];
  if (legacy.length === 0) return canonical;

  const seen = new Set(canonical.map((i) => String(i.id)));
  const merged: AssetItem[] = [...canonical];
  for (const item of legacy) {
    if (!item || typeof item !== "object") continue;
    const id = String(item.id || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    merged.push(item as AssetItem);
  }
  return merged;
}

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "inventory",
    requireWrite: false,
    allowPortalRoles: false,
  });
  if (!auth.ok) return auth.response;

  try {
    const store = await readJsonStore(auth.ctx.madrasaId, "meta");
    let list = readUnifiedInventoryItems(store);

    const { page, limit, search, from, to } = parsePagination(req);
    if (search) {
      const q = search.toLowerCase();
      list = list.filter((item: any) =>
        ["name", "asset_code", "category", "category_name", "room_location", "voucher_no"].some(
          (f) => String(item?.[f] || "").toLowerCase().includes(q),
        ),
      );
    }

    const total = list.length;
    const paged = list.slice(from, to + 1);
    return mobileSuccess(
      paged,
      "Success",
      { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
      200,
      req,
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "inventory",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();
    if (!body || typeof body !== "object") {
      return mobileError("Invalid JSON body", 400, "INVALID_BODY");
    }

    if ("id" in body && body.id !== undefined) {
      return mobileError("ক্লায়েন্ট-নির্ধারিত আইডি গ্রহণযোগ্য নয়।", 400, "FORBIDDEN_FIELD");
    }

    const name = String(body.name || "").trim();
    if (!name) return mobileError("সম্পদের নাম আবশ্যক।", 400, "VALIDATION_ERROR");

    const category = (body.category || "GENERAL") as AssetCategory;
    if (!VALID_ASSET_CATEGORIES.has(category)) {
      return mobileError("বৈধ ক্যাটাগরি নির্বাচন করুন।", 400, "VALIDATION_ERROR");
    }

    const rawQty = body.total_qty !== undefined ? body.total_qty : body.quantity;
    const totalQty = Number(rawQty ?? 1);
    if (!Number.isFinite(totalQty) || !Number.isInteger(totalQty) || totalQty < 1) {
      return mobileError("মোট সংখ্যা কমপক্ষে ১ (পূর্ণ সংখ্যা) হতে হবে।", 400, "VALIDATION_ERROR");
    }

    const rawPrice =
      body.purchase_price_per_unit !== undefined
        ? body.purchase_price_per_unit
        : body.unit_price;
    const unitPrice = rawPrice !== undefined && rawPrice !== null ? Number(rawPrice) : 0;
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      return mobileError("একক মূল্য ০ বা তার বেশি হতে হবে।", 400, "VALIDATION_ERROR");
    }

    const condition = (body.condition || "GOOD") as AssetCondition;
    if (!VALID_ASSET_CONDITIONS.has(condition)) {
      return mobileError("সম্পদের অবস্থা (condition) সঠিক নয়।", 400, "VALIDATION_ERROR");
    }

    const store = await readJsonStore(auth.ctx.madrasaId, "meta");
    if (!store.inventory || typeof store.inventory !== "object") {
      store.inventory = { items: [], allocations: [], maintenance: [] };
    }
    if (!Array.isArray(store.inventory.items)) {
      store.inventory.items = [];
    }

    const now = new Date().toISOString();
    const assetCode = generateNextAssetCode(store.inventory.items, category);

    const newItem: AssetItem = {
      id: `ast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      asset_code: assetCode,
      name,
      category,
      category_name: String(body.category_name || "").trim() || getAssetCategoryName(category),
      total_qty: totalQty,
      allocated_qty: 0,
      in_stock_qty: totalQty,
      damaged_qty: 0,
      condition,
      purchase_date: String(body.purchase_date || "").trim() || toDhakaDateStringFrom(now),
      purchase_price_per_unit: unitPrice,
      total_value: totalQty * unitPrice,
      vendor_or_donor: String(body.vendor_or_donor || "").trim(),
      voucher_no: String(body.voucher_no || "").trim(),
      room_location: String(body.room_location || body.location || "").trim() || "প্রধান গুদাম",
      description: String(body.description || "").trim(),
      is_archived: false,
      created_at: now,
      updated_at: now,
    };

    store.inventory.items.unshift(newItem);
    const saved = await writeJsonStore(auth.ctx.madrasaId, "meta", store);
    if (!saved) {
      return mobileError("সম্পদ সংরক্ষণ করতে ব্যর্থ হয়েছে।", 500, "STORE_WRITE_FAILED");
    }

    await logAuditEvent({
      madrasaId: auth.ctx.madrasaId,
      actorId: auth.ctx.userId,
      actorName: auth.ctx.permCtx?.profile?.fullName || auth.ctx.email || "স্টাফ",
      actorEmail: auth.ctx.email || null,
      actorRole: auth.ctx.role || null,
      module: "inventory",
      action: "ASSET_CREATED",
      entityType: "inventory_asset",
      entityId: newItem.id,
      entityLabel: `${newItem.asset_code} — ${newItem.name}`,
      summary: `মোবাইল API থেকে স্থায়ী সম্পদ যুক্ত হয়েছে: ${newItem.name} (${newItem.asset_code})।`,
      newValue: newItem as unknown as Record<string, unknown>,
    });

    return mobileSuccess(newItem, "Created successfully", undefined, 201, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
