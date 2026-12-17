import { NextRequest } from "next/server";
import { authenticateMobileRequest, mobileError, mobileSuccess } from "@/lib/mobile-api";
import { readJsonStore, writeJsonStore } from "@/lib/madrasa-store";
import { logAuditEvent } from "@/lib/audit-log";
import {
  type AssetAllocation,
  type AssetCategory,
  type AssetCondition,
  type AssetItem,
  VALID_ASSET_CATEGORIES,
  VALID_ASSET_CONDITIONS,
  getAssetCategoryName,
} from "@/lib/inventory";

export const dynamic = "force-dynamic";

const IMMUTABLE_FIELDS = ["id", "madrasa_id", "asset_code", "allocated_qty", "damaged_qty", "created_at"];

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateMobileRequest(req, {
    module: "inventory",
    requireWrite: false,
    allowPortalRoles: false,
  });
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    const store = await readJsonStore(auth.ctx.madrasaId, "meta");
    const items: AssetItem[] = Array.isArray(store.inventory?.items) ? store.inventory.items : [];
    const found =
      items.find((i) => String(i.id) === id) ||
      (Array.isArray(store.inventory_items)
        ? store.inventory_items.find((i: any) => String(i?.id) === id)
        : undefined);
    if (!found) return mobileError("সম্পদ খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    return mobileSuccess(found, "Success", undefined, 200, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

async function updateHandler(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateMobileRequest(req, {
    module: "inventory",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    const body = await req.json();
    if (!body || typeof body !== "object") {
      return mobileError("Invalid JSON body", 400, "INVALID_BODY");
    }

    const blockedField = IMMUTABLE_FIELDS.find((f) => f in body);
    if (blockedField) {
      return mobileError(
        `এই ফিল্ড সরাসরি পরিবর্তন করা যাবে না: ${blockedField}`,
        403,
        "IMMUTABLE_FIELD",
      );
    }

    const store = await readJsonStore(auth.ctx.madrasaId, "meta");
    if (!Array.isArray(store.inventory?.items)) {
      return mobileError("সম্পদ খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    }

    const idx = store.inventory.items.findIndex((i: AssetItem) => String(i.id) === id);
    if (idx === -1) return mobileError("সম্পদ খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");

    const existing: AssetItem = store.inventory.items[idx];
    const allocatedQty = Number(existing.allocated_qty || 0);
    const damagedQty = Number(existing.damaged_qty || 0);

    const nextName =
      body.name !== undefined ? String(body.name).trim() : existing.name;
    if (!nextName) return mobileError("সম্পদের নাম খালি রাখা যাবে না।", 400, "VALIDATION_ERROR");

    const nextCategory = (
      body.category !== undefined ? body.category : existing.category
    ) as AssetCategory;
    if (!VALID_ASSET_CATEGORIES.has(nextCategory)) {
      return mobileError("বৈধ ক্যাটাগরি নির্বাচন করুন।", 400, "VALIDATION_ERROR");
    }

    const nextCondition = (
      body.condition !== undefined ? body.condition : existing.condition
    ) as AssetCondition;
    if (!VALID_ASSET_CONDITIONS.has(nextCondition)) {
      return mobileError("সম্পদের অবস্থা (condition) সঠিক নয়।", 400, "VALIDATION_ERROR");
    }

    const rawQty =
      body.total_qty !== undefined
        ? body.total_qty
        : body.quantity !== undefined
          ? body.quantity
          : existing.total_qty;
    const totalQty = Number(rawQty);
    if (!Number.isFinite(totalQty) || !Number.isInteger(totalQty) || totalQty < 0) {
      return mobileError("মোট সংখ্যা ০ বা তার বেশি পূর্ণ সংখ্যা হতে হবে।", 400, "VALIDATION_ERROR");
    }
    if (totalQty < allocatedQty + damagedQty) {
      return mobileError(
        `মোট সংখ্যা ইতিমধ্যে বরাদ্দকৃত ও নষ্ট (${allocatedQty + damagedQty} টি) সংখ্যার চেয়ে কম হতে পারবে না।`,
        400,
        "VALIDATION_ERROR",
      );
    }

    const rawPrice =
      body.purchase_price_per_unit !== undefined
        ? body.purchase_price_per_unit
        : body.unit_price !== undefined
          ? body.unit_price
          : existing.purchase_price_per_unit;
    const unitPrice = Number(rawPrice ?? 0);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      return mobileError("একক মূল্য ০ বা তার বেশি হতে হবে।", 400, "VALIDATION_ERROR");
    }

    const updated: AssetItem = {
      ...existing,
      name: nextName,
      category: nextCategory,
      category_name:
        body.category_name !== undefined
          ? String(body.category_name).trim() || getAssetCategoryName(nextCategory)
          : body.category !== undefined
            ? getAssetCategoryName(nextCategory)
            : existing.category_name,
      total_qty: totalQty,
      in_stock_qty: totalQty - allocatedQty - damagedQty,
      allocated_qty: allocatedQty,
      damaged_qty: damagedQty,
      condition: nextCondition,
      purchase_date:
        body.purchase_date !== undefined
          ? String(body.purchase_date || existing.purchase_date)
          : existing.purchase_date,
      purchase_price_per_unit: unitPrice,
      total_value: totalQty * unitPrice,
      vendor_or_donor:
        body.vendor_or_donor !== undefined
          ? String(body.vendor_or_donor || "").trim()
          : existing.vendor_or_donor,
      voucher_no:
        body.voucher_no !== undefined
          ? String(body.voucher_no || "").trim()
          : existing.voucher_no,
      room_location:
        body.room_location !== undefined || body.location !== undefined
          ? String(body.room_location ?? body.location ?? "").trim()
          : existing.room_location,
      description:
        body.description !== undefined
          ? String(body.description || "").trim()
          : existing.description,
      updated_at: new Date().toISOString(),
    };

    store.inventory.items[idx] = updated;
    const saved = await writeJsonStore(auth.ctx.madrasaId, "meta", store);
    if (!saved) {
      return mobileError("সম্পদ হালনাগাদ সংরক্ষণ করতে ব্যর্থ হয়েছে।", 500, "STORE_WRITE_FAILED");
    }

    await logAuditEvent({
      madrasaId: auth.ctx.madrasaId,
      actorId: auth.ctx.userId,
      actorName: auth.ctx.permCtx?.profile?.fullName || auth.ctx.email || "স্টাফ",
      actorEmail: auth.ctx.email || null,
      actorRole: auth.ctx.role || null,
      module: "inventory",
      action: "ASSET_UPDATED",
      entityType: "inventory_asset",
      entityId: updated.id,
      entityLabel: `${updated.asset_code} — ${updated.name}`,
      summary: `মোবাইল API থেকে স্থায়ী সম্পদ হালনাগাদ হয়েছে: ${updated.name}।`,
      oldValue: existing as unknown as Record<string, unknown>,
      newValue: updated as unknown as Record<string, unknown>,
    });

    return mobileSuccess(updated, "Updated successfully", undefined, 200, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateMobileRequest(req, {
    module: "inventory",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    const store = await readJsonStore(auth.ctx.madrasaId, "meta");
    if (!Array.isArray(store.inventory?.items)) {
      return mobileError("সম্পদ খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    }

    const target = store.inventory.items.find((i: AssetItem) => String(i.id) === id);
    if (!target) return mobileError("সম্পদ খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");

    const allocations: AssetAllocation[] = Array.isArray(store.inventory.allocations)
      ? store.inventory.allocations
      : [];
    const hasActiveAllocation = allocations.some(
      (a) => a.asset_id === id && a.status === "ACTIVE",
    );
    if (hasActiveAllocation || Number(target.allocated_qty || 0) > 0) {
      return mobileError(
        "সক্রিয় বরাদ্দ থাকা অবস্থায় সম্পদটি মুছে ফেলা যাবে না। আগে সকল বরাদ্দ ফেরত নিন।",
        409,
        "ACTIVE_ALLOCATION_EXISTS",
      );
    }

    store.inventory.items = store.inventory.items.filter((i: AssetItem) => String(i.id) !== id);
    store.inventory.allocations = allocations.filter((a) => a.asset_id !== id);
    const saved = await writeJsonStore(auth.ctx.madrasaId, "meta", store);
    if (!saved) {
      return mobileError("সম্পদ মুছে ফেলা সংরক্ষণ করতে ব্যর্থ হয়েছে।", 500, "STORE_WRITE_FAILED");
    }

    await logAuditEvent({
      madrasaId: auth.ctx.madrasaId,
      actorId: auth.ctx.userId,
      actorName: auth.ctx.permCtx?.profile?.fullName || auth.ctx.email || "স্টাফ",
      actorEmail: auth.ctx.email || null,
      actorRole: auth.ctx.role || null,
      module: "inventory",
      action: "ASSET_DELETED",
      entityType: "inventory_asset",
      entityId: target.id,
      entityLabel: `${target.asset_code} — ${target.name}`,
      summary: `মোবাইল API থেকে স্থায়ী সম্পদ মুছে ফেলা হয়েছে: ${target.name} (${target.asset_code})।`,
      oldValue: target as unknown as Record<string, unknown>,
      severity: "WARNING",
    });

    return mobileSuccess({ id, deleted: true }, "Deleted successfully");
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

export { updateHandler as PATCH, updateHandler as PUT };
