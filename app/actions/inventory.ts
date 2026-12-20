"use server";
import { postingFund, postingError } from "@/lib/finance/funds";
import { isRestrictedFund } from "@/lib/fund-utils";
import { changeVoucherStatus } from "@/lib/finance/voucher-status";
import { toDhakaDateString, toDhakaDateStringFrom } from "@/lib/date-utils";
import { writeGuard } from "@/lib/action-authorization";
import { revalidatePath } from "next/cache";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "@/app/actions/students";
import {
  AssetItem,
  AssetAllocation,
  MaintenanceRecord,
  AssetCategory,
  AssetCondition,
  VALID_ASSET_CATEGORIES,
  VALID_ASSET_CONDITIONS,
  generateNextAssetCode,
  getAssetCategoryName,
  mergeCanonicalAndLegacyInventoryItems,
  hydrateCanonicalInventoryItemsInPlace,
} from "@/lib/inventory";

export interface InventoryMetadata {
  items: AssetItem[];
  allocations: AssetAllocation[];
  maintenance: MaintenanceRecord[];
}

async function getAuthenticatedMadrasaId(): Promise<string | null> {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return null;
    return await getAuthMadrasaId(supabase, user);
  } catch {
    return null;
  }
}

export async function getInventoryData(): Promise<InventoryMetadata> {
  const __authz = await writeGuard("inventory");
  if (!__authz.allowed) return { items: [], allocations: [], maintenance: [] };

  const madrasaId = await getAuthenticatedMadrasaId();
  if (!madrasaId) {
    return { items: [], allocations: [], maintenance: [] };
  }

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const inv = meta.inventory || {};
    const { items } = mergeCanonicalAndLegacyInventoryItems(meta);
    return {
      items,
      allocations: Array.isArray(inv.allocations) ? inv.allocations : [],
      maintenance: Array.isArray(inv.maintenance) ? inv.maintenance : [],
    };
  } catch (error) {
    console.error("Error fetching inventory data:", error);
    return { items: [], allocations: [], maintenance: [] };
  }
}

export async function createAssetItem(data: {
  name: string;
  category: AssetCategory;
  category_name?: string;
  total_qty: number;
  condition?: AssetCondition;
  purchase_date?: string;
  purchase_price_per_unit?: number;
  vendor_or_donor?: string;
  voucher_no?: string;
  room_location?: string;
  description?: string;
}) {
  const __authz = await writeGuard("inventory");
  if (!__authz.allowed) return __authz.fallback;

  const madrasaId = await getAuthenticatedMadrasaId();
  if (!madrasaId) return { error: "অননুমোদিত অ্যাক্সেস" };

  const cleanName = String(data?.name || "").trim();
  const totalQty = Number(data?.total_qty);
  const unitPrice =
    data?.purchase_price_per_unit !== undefined && data?.purchase_price_per_unit !== null
      ? Number(data.purchase_price_per_unit)
      : 0;
  const condition: AssetCondition = data?.condition || "GOOD";

  if (!cleanName) {
    return { error: "সম্পদের নাম আবশ্যক।" };
  }
  if (!VALID_ASSET_CATEGORIES.has(data?.category)) {
    return { error: "বৈধ ক্যাটাগরি নির্বাচন করুন।" };
  }
  if (!Number.isFinite(totalQty) || !Number.isInteger(totalQty) || totalQty < 1) {
    return { error: "মোট সংখ্যা কমপক্ষে ১ (পূর্ণ সংখ্যা) হতে হবে।" };
  }
  if (!Number.isFinite(unitPrice) || unitPrice < 0) {
    return { error: "একক মূল্য ০ বা তার বেশি হতে হবে।" };
  }
  if (!VALID_ASSET_CONDITIONS.has(condition)) {
    return { error: "সম্পদের অবস্থা (condition) সঠিক নয়।" };
  }

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    hydrateCanonicalInventoryItemsInPlace(meta);

    const assetCode = generateNextAssetCode(meta.inventory.items, data.category);
    const now = new Date().toISOString();

    const newItem: AssetItem = {
      id: `ast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      asset_code: assetCode,
      name: cleanName,
      category: data.category,
      category_name: data.category_name?.trim() || getAssetCategoryName(data.category),
      total_qty: totalQty,
      allocated_qty: 0,
      in_stock_qty: totalQty,
      damaged_qty: 0,
      condition,
      purchase_date: data.purchase_date || toDhakaDateStringFrom(now),
      purchase_price_per_unit: unitPrice,
      total_value: totalQty * unitPrice,
      vendor_or_donor: data.vendor_or_donor?.trim() || "",
      voucher_no: data.voucher_no?.trim() || "",
      room_location: data.room_location?.trim() || "প্রধান গুদাম",
      description: data.description?.trim() || "",
      is_archived: false,
      created_at: now,
      updated_at: now,
    };

    meta.inventory.items.unshift(newItem);
    const saved = await saveMadrasaMetadata(madrasaId, meta, {
      deleteKeys: ["inventory_items"],
    });
    if (!saved) {
      return { error: "সম্পদ সংরক্ষণ করতে ব্যর্থ হয়েছে।" };
    }

    await __authz.logAudit({
      action: "ASSET_CREATED",
      entityType: "inventory_asset",
      entityId: newItem.id,
      entityLabel: `${newItem.asset_code} — ${newItem.name}`,
      summary: `নতুন স্থায়ী সম্পদ যুক্ত করা হয়েছে: ${newItem.name} (${newItem.asset_code}, সংখ্যা: ${newItem.total_qty})।`,
      newValue: newItem as unknown as Record<string, unknown>,
    });

    revalidatePath("/dashboard/inventory");
    return { success: true, item: newItem };
  } catch (error: any) {
    return { error: error.message || "সম্পদ সংরক্ষণ করতে ব্যর্থ হয়েছে" };
  }
}

export async function updateAssetItem(
  id: string,
  data: Partial<AssetItem>
) {
  const __authz = await writeGuard("inventory");
  if (!__authz.allowed) return __authz.fallback;

  const madrasaId = await getAuthenticatedMadrasaId();
  if (!madrasaId) return { error: "অননুমোদিত অ্যাক্সেস" };

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const items = hydrateCanonicalInventoryItemsInPlace(meta);
    if (items.length === 0) return { error: "ইনভেন্টরি ডেটা পাওয়া যায়নি" };

    const index = items.findIndex((i: AssetItem) => i.id === id);
    if (index === -1) return { error: "সম্পদ পাওয়া যায়নি" };

    const existing: AssetItem = meta.inventory.items[index];
    const allocatedQty = Number(existing.allocated_qty || 0);
    const damagedQty = Number(existing.damaged_qty || 0);

    const nextName =
      data.name !== undefined ? String(data.name).trim() : existing.name;
    if (!nextName) return { error: "সম্পদের নাম খালি রাখা যাবে না।" };

    const nextCategory =
      data.category !== undefined ? data.category : existing.category;
    if (!VALID_ASSET_CATEGORIES.has(nextCategory)) {
      return { error: "বৈধ ক্যাটাগরি নির্বাচন করুন।" };
    }

    const nextCondition =
      data.condition !== undefined ? data.condition : existing.condition;
    if (!VALID_ASSET_CONDITIONS.has(nextCondition)) {
      return { error: "সম্পদের অবস্থা (condition) সঠিক নয়।" };
    }

    const totalQty =
      data.total_qty !== undefined ? Number(data.total_qty) : existing.total_qty;
    if (!Number.isFinite(totalQty) || !Number.isInteger(totalQty) || totalQty < 0) {
      return { error: "মোট সংখ্যা অবশ্যই ০ বা তার বেশি পূর্ণ সংখ্যা হতে হবে।" };
    }
    if (totalQty < allocatedQty + damagedQty) {
      return {
        error: `মোট সংখ্যা ইতিমধ্যে বরাদ্দকৃত ও নষ্ট (${allocatedQty + damagedQty} টি) সংখ্যার চেয়ে কম হতে পারবে না`,
      };
    }

    const unitPrice =
      data.purchase_price_per_unit !== undefined
        ? Number(data.purchase_price_per_unit)
        : Number(existing.purchase_price_per_unit || 0);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      return { error: "একক মূল্য ০ বা তার বেশি হতে হবে।" };
    }

    // Strict field whitelist — never allow client overwrite of id, asset_code, allocated_qty, damaged_qty, created_at
    const updated: AssetItem = {
      ...existing,
      name: nextName,
      category: nextCategory,
      category_name:
        data.category_name !== undefined
          ? String(data.category_name).trim() || getAssetCategoryName(nextCategory)
          : data.category !== undefined
            ? getAssetCategoryName(nextCategory)
            : existing.category_name,
      total_qty: totalQty,
      in_stock_qty: totalQty - allocatedQty - damagedQty,
      allocated_qty: allocatedQty,
      damaged_qty: damagedQty,
      condition: nextCondition,
      purchase_date:
        data.purchase_date !== undefined
          ? String(data.purchase_date || existing.purchase_date)
          : existing.purchase_date,
      purchase_price_per_unit: unitPrice,
      total_value: totalQty * unitPrice,
      vendor_or_donor:
        data.vendor_or_donor !== undefined
          ? String(data.vendor_or_donor || "").trim()
          : existing.vendor_or_donor,
      voucher_no:
        data.voucher_no !== undefined
          ? String(data.voucher_no || "").trim()
          : existing.voucher_no,
      room_location:
        data.room_location !== undefined
          ? String(data.room_location || "").trim()
          : existing.room_location,
      description:
        data.description !== undefined
          ? String(data.description || "").trim()
          : existing.description,
      updated_at: new Date().toISOString(),
    };

    meta.inventory.items[index] = updated;
    const saved = await saveMadrasaMetadata(madrasaId, meta, {
      deleteKeys: ["inventory_items"],
    });
    if (!saved) {
      return { error: "সম্পদের তথ্য সংরক্ষণ করতে ব্যর্থ হয়েছে।" };
    }

    await __authz.logAudit({
      action: "ASSET_UPDATED",
      entityType: "inventory_asset",
      entityId: updated.id,
      entityLabel: `${updated.asset_code} — ${updated.name}`,
      summary: `সম্পদ হালনাগাদ করা হয়েছে: ${updated.name} (মোট: ${updated.total_qty}, স্টক: ${updated.in_stock_qty})।`,
      oldValue: existing as unknown as Record<string, unknown>,
      newValue: updated as unknown as Record<string, unknown>,
    });

    revalidatePath("/dashboard/inventory");
    return { success: true, item: updated };
  } catch (error: any) {
    return { error: error.message || "আপডেট করতে ব্যর্থ হয়েছে" };
  }
}

export async function deleteAssetItem(id: string) {
  const __authz = await writeGuard("inventory");
  if (!__authz.allowed) return __authz.fallback;

  const madrasaId = await getAuthenticatedMadrasaId();
  if (!madrasaId) return { error: "অননুমোদিত অ্যাক্সেস" };

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const items = hydrateCanonicalInventoryItemsInPlace(meta);
    if (items.length === 0) return { error: "ইনভেন্টরি ডেটা পাওয়া যায়নি" };

    const target = items.find((i: AssetItem) => i.id === id);
    if (!target) return { error: "সম্পদ পাওয়া যায়নি।" };

    const allocations: AssetAllocation[] = Array.isArray(meta.inventory.allocations)
      ? meta.inventory.allocations
      : [];
    const hasActiveAllocation = allocations.some(
      (a) => a.asset_id === id && a.status === "ACTIVE",
    );
    if (hasActiveAllocation || Number(target.allocated_qty || 0) > 0) {
      return {
        error: "সক্রিয় বরাদ্দ থাকা অবস্থায় সম্পদটি মুছে ফেলা যাবে না। আগে সকল বরাদ্দ ফেরত নিন।",
      };
    }

    meta.inventory.items = meta.inventory.items.filter((i: AssetItem) => i.id !== id);
    meta.inventory.allocations = allocations.filter((a) => a.asset_id !== id);

    const saved = await saveMadrasaMetadata(madrasaId, meta, {
      deleteKeys: ["inventory_items"],
    });
    if (!saved) {
      return { error: "সম্পদ মুছে ফেলার পরিবর্তন সংরক্ষণ করা যায়নি।" };
    }

    await __authz.logAudit({
      action: "ASSET_DELETED",
      entityType: "inventory_asset",
      entityId: target.id,
      entityLabel: `${target.asset_code} — ${target.name}`,
      summary: `সম্পদ মুছে ফেলা হয়েছে: ${target.name} (${target.asset_code})।`,
      oldValue: target as unknown as Record<string, unknown>,
      severity: "WARNING",
    });

    revalidatePath("/dashboard/inventory");
    return { success: true };
  } catch (error: any) {
    return { error: error.message || "সম্পদ মুছে ফেলতে ব্যর্থ হয়েছে" };
  }
}

export async function archiveAssetItem(id: string) {
  const __authz = await writeGuard("inventory");
  if (!__authz.allowed) return __authz.fallback;

  const madrasaId = await getAuthenticatedMadrasaId();
  if (!madrasaId) return { error: "অননুমোদিত অ্যাক্সেস" };

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const items = hydrateCanonicalInventoryItemsInPlace(meta);
    if (items.length === 0) return { error: "ইনভেন্টরি ডেটা পাওয়া যায়নি" };

    const item = items.find((i: AssetItem) => i.id === id);
    if (!item) return { error: "সম্পদ পাওয়া যায়নি" };

    item.is_archived = !item.is_archived;
    item.updated_at = new Date().toISOString();

    const saved = await saveMadrasaMetadata(madrasaId, meta, {
      deleteKeys: ["inventory_items"],
    });
    if (!saved) {
      return { error: "আর্কাইভ স্ট্যাটাস সংরক্ষণ করা যায়নি।" };
    }

    await __authz.logAudit({
      action: item.is_archived ? "ASSET_ARCHIVED" : "ASSET_UNARCHIVED",
      entityType: "inventory_asset",
      entityId: item.id,
      entityLabel: `${item.asset_code} — ${item.name}`,
      summary: item.is_archived
        ? `সম্পদ আর্কাইভ করা হয়েছে: ${item.name}।`
        : `সম্পদ পুনরায় সক্রিয় করা হয়েছে: ${item.name}।`,
    });

    revalidatePath("/dashboard/inventory");
    return { success: true, is_archived: item.is_archived };
  } catch (error: any) {
    return { error: error.message || "আর্কাইভ করতে ব্যর্থ হয়েছে" };
  }
}

export async function allocateAsset(data: {
  asset_id: string;
  location_or_room: string;
  assigned_to_person?: string;
  quantity: number;
  remarks?: string;
}) {
  const __authz = await writeGuard("inventory");
  if (!__authz.allowed) return __authz.fallback;

  const madrasaId = await getAuthenticatedMadrasaId();
  if (!madrasaId) return { error: "অননুমোদিত অ্যাক্সেস" };

  const location = String(data?.location_or_room || "").trim();
  if (!location) return { error: "বরাদ্দের স্থান বা কক্ষ উল্লেখ করুন।" };

  const reqQty = Number(data?.quantity);
  if (!Number.isFinite(reqQty) || !Number.isInteger(reqQty) || reqQty < 1) {
    return { error: "বরাদ্দ সংখ্যা অবশ্যই ১ বা তার বেশি পূর্ণ সংখ্যা হতে হবে" };
  }

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const items = hydrateCanonicalInventoryItemsInPlace(meta);
    if (items.length === 0) return { error: "ইনভেন্টরি ডেটা পাওয়া যায়নি" };

    const item = items.find((i: AssetItem) => i.id === data.asset_id);
    if (!item) return { error: "সম্পদ নির্বাচন সঠিক নয়" };
    if (item.is_archived) return { error: "আর্কাইভকৃত সম্পদ বরাদ্দ দেওয়া যাবে না।" };

    if (item.in_stock_qty < reqQty) {
      return { error: `স্টকে পর্যাপ্ত পরিমাণ নেই! বর্তমানে স্টকে আছে: ${item.in_stock_qty} টি` };
    }

    const now = new Date().toISOString();
    const newAllocation: AssetAllocation = {
      id: `alc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      asset_id: item.id,
      asset_name: item.name,
      asset_code: item.asset_code,
      location_or_room: location,
      assigned_to_person: data.assigned_to_person?.trim() || "",
      quantity: reqQty,
      allocation_date: toDhakaDateStringFrom(now),
      status: "ACTIVE",
      remarks: data.remarks?.trim() || "",
    };

    item.allocated_qty += reqQty;
    item.in_stock_qty -= reqQty;
    item.updated_at = now;

    meta.inventory.allocations = meta.inventory.allocations || [];
    meta.inventory.allocations.unshift(newAllocation);

    const saved = await saveMadrasaMetadata(madrasaId, meta, {
      deleteKeys: ["inventory_items"],
    });
    if (!saved) {
      return { error: "বরাদ্দ সংরক্ষণ করতে ব্যর্থ হয়েছে।" };
    }

    await __authz.logAudit({
      action: "ASSET_ALLOCATED",
      entityType: "inventory_allocation",
      entityId: newAllocation.id,
      entityLabel: `${item.asset_code} → ${location}`,
      summary: `${item.name} (${reqQty} টি) "${location}"-এ বরাদ্দ দেওয়া হয়েছে।`,
      newValue: newAllocation as unknown as Record<string, unknown>,
    });

    revalidatePath("/dashboard/inventory");
    return { success: true, allocation: newAllocation };
  } catch (error: any) {
    return { error: error.message || "বরাদ্দ দিতে ব্যর্থ হয়েছে" };
  }
}

export async function returnAssetAllocation(allocationId: string, returnQty?: number) {
  const __authz = await writeGuard("inventory");
  if (!__authz.allowed) return __authz.fallback;

  const madrasaId = await getAuthenticatedMadrasaId();
  if (!madrasaId) return { error: "অননুমোদিত অ্যাক্সেস" };

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    hydrateCanonicalInventoryItemsInPlace(meta);
    if (!Array.isArray(meta.inventory?.allocations)) return { error: "বরাদ্দ তথ্য পাওয়া যায়নি" };

    const alloc = meta.inventory.allocations.find((a: AssetAllocation) => a.id === allocationId);
    if (!alloc) return { error: "বরাদ্দ রেকর্ড পাওয়া যায়নি" };
    if (alloc.status === "RETURNED") return { error: "এই বরাদ্দ আগেই ফেরত নেওয়া হয়েছে" };
    if (alloc.status !== "ACTIVE") return { error: "কেবল সক্রিয় বরাদ্দ ফেরত নেওয়া যাবে।" };

    let qtyToReturn = alloc.quantity;
    if (returnQty !== undefined) {
      const parsed = Number(returnQty);
      if (
        !Number.isFinite(parsed) ||
        !Number.isInteger(parsed) ||
        parsed < 1 ||
        parsed > alloc.quantity
      ) {
        return {
          error: `ফেরত সংখ্যা ১ থেকে ${alloc.quantity}-এর মধ্যে পূর্ণ সংখ্যা হতে হবে।`,
        };
      }
      qtyToReturn = parsed;
    }

    const item = meta.inventory.items?.find((i: AssetItem) => i.id === alloc.asset_id);
    const now = new Date().toISOString();

    if (item) {
      item.allocated_qty = Math.max(0, Number(item.allocated_qty || 0) - qtyToReturn);
      const maxInStock = Math.max(0, Number(item.total_qty || 0) - Number(item.damaged_qty || 0));
      item.in_stock_qty = Math.min(maxInStock, Number(item.in_stock_qty || 0) + qtyToReturn);
      item.updated_at = now;
    }

    if (qtyToReturn < alloc.quantity) {
      // Partial return: keep allocation ACTIVE with remaining unreturned quantity
      alloc.quantity = alloc.quantity - qtyToReturn;
      alloc.status = "ACTIVE";
    } else {
      alloc.status = "RETURNED";
      alloc.return_date = toDhakaDateString();
    }

    const saved = await saveMadrasaMetadata(madrasaId, meta, {
      deleteKeys: ["inventory_items"],
    });
    if (!saved) {
      return { error: "বরাদ্দ ফেরতের তথ্য সংরক্ষণ করা যায়নি।" };
    }

    await __authz.logAudit({
      action: "ASSET_RETURNED",
      entityType: "inventory_allocation",
      entityId: alloc.id,
      entityLabel: `${alloc.asset_code} (${qtyToReturn} টি ফেরত)`,
      summary: `${alloc.asset_name}-এর ${qtyToReturn} টি ফেরত নেওয়া হয়েছে (অবস্থা: ${alloc.status}, অবশিষ্ট বরাদ্দ: ${alloc.status === "ACTIVE" ? alloc.quantity : 0})।`,
      newValue: { returned_qty: qtyToReturn, remaining_qty: alloc.status === "ACTIVE" ? alloc.quantity : 0, status: alloc.status },
    });

    revalidatePath("/dashboard/inventory");
    return { success: true, allocation: alloc };
  } catch (error: any) {
    return { error: error.message || "বরাদ্দ ফেরত নিতে ব্যর্থ হয়েছে" };
  }
}

export async function recordMaintenance(data: {
  asset_id: string;
  maintenance_date: string;
  issue_description: string;
  work_done: string;
  cost: number;
  technician_or_shop: string;
  voucher_no?: string;
  fund_id: string;
  payment_method?: string;
  auto_add_to_expense?: boolean;
}) {
  const __authz = await writeGuard("inventory");
  if (!__authz.allowed) return __authz.fallback;

  const madrasaId = await getAuthenticatedMadrasaId();
  if (!madrasaId) return { error: "অননুমোদিত অ্যাক্সেস" };

  const cost = Number(data?.cost);
  if (!Number.isFinite(cost) || cost <= 0) {
    return { error: "রক্ষণাবেক্ষণ খরচ অবশ্যই ০-এর বেশি হতে হবে।" };
  }
  const issueDesc = String(data?.issue_description || "").trim();
  const workDone = String(data?.work_done || "").trim();
  const technician = String(data?.technician_or_shop || "").trim();
  if (!issueDesc || !workDone || !technician) {
    return { error: "সমস্যার বিবরণ, সম্পাদিত কাজ এবং টেকনিশিয়ান/দোকানের নাম আবশ্যক।" };
  }

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const { items } = mergeCanonicalAndLegacyInventoryItems(meta);
    if (items.length === 0) return { error: "ইনভেন্টরি ডেটা পাওয়া যায়নি" };

    const item = items.find((i: AssetItem) => i.id === data.asset_id);
    if (!item) return { error: "সম্পদ পাওয়া যায়নি" };

    const now = new Date().toISOString();
    const posting = !!data.auto_add_to_expense && cost > 0;
    // Fund use is ALWAYS "expense" — never "deposit" — and restricted funds are blocked server-side.
    const fund =
      posting || data.fund_id
        ? await postingFund(madrasaId, data.fund_id, "expense", "Maintenance")
        : null;
    if (fund && isRestrictedFund(fund)) {
      return {
        error: "যাকাত, ফিতরা, লিল্লাহ বা গোরাবা ফান্ড থেকে রক্ষণাবেক্ষণ খরচ করা যাবে না।",
      };
    }

    const newRecord: MaintenanceRecord = {
      id: `mnt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      asset_id: item.id,
      asset_name: item.name,
      asset_code: item.asset_code,
      maintenance_date: data.maintenance_date || toDhakaDateStringFrom(now),
      issue_description: issueDesc,
      work_done: workDone,
      cost,
      technician_or_shop: technician,
      voucher_no: data.voucher_no?.trim() || "",
      fund_name: fund?.name || "",
      fund_id: fund?.id,
      auto_add_to_expense: !!data.auto_add_to_expense,
      created_at: now,
    };

    const db = await createAdminClient();
    const { data: record, error } = await db.rpc("finance_record_maintenance", {
      p_tenant: madrasaId,
      p_record: newRecord,
      p_operator: __authz.userId,
      p_method: data.payment_method || "Unknown",
    });
    if (error) return { error: postingError(error) };

    if (posting && record?.expense_id) {
      const { postGlForExpense } = await import("@/lib/finance/double-entry-server");
      const glRes = await postGlForExpense(
        {
          madrasaId,
          date: newRecord.maintenance_date,
          expenseId: String(record.expense_id),
          voucherNo: newRecord.voucher_no || undefined,
          category: "Maintenance",
          fundId: fund?.id || "fund-general",
          fundName: fund?.name || undefined,
          amount: cost,
          actorId: __authz.userId || null,
        },
        db,
      );
      if (!glRes.ok) {
        // Compensate: void the posted expense voucher & remove the maintenance entry so no orphan money remains
        let voucherVoidOk = false;
        try {
          const voided = await changeVoucherStatus(
            madrasaId,
            __authz.userId || "",
            String(record.expense_id),
            false,
            `[Maintenance GL posting failed compensation] ${glRes.error || ""}`.trim(),
            true,
          );
          voucherVoidOk = Boolean(voided);
        } catch {
          voucherVoidOk = false;
        }
        let metaRollbackOk = true;
        try {
          const rollbackMeta = await getMadrasaMetadata(madrasaId, true);
          hydrateCanonicalInventoryItemsInPlace(rollbackMeta);
          if (Array.isArray(rollbackMeta.inventory?.maintenance)) {
            rollbackMeta.inventory.maintenance = rollbackMeta.inventory.maintenance.filter(
              (m: MaintenanceRecord) => m.id !== newRecord.id,
            );
            metaRollbackOk = await saveMadrasaMetadata(madrasaId, rollbackMeta, {
              deleteKeys: ["inventory_items"],
            });
          }
        } catch {
          metaRollbackOk = false;
        }
        const baseErr =
          glRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হওয়ায় ব্যয় ভাউচার বাতিল করা হয়েছে।";
        if (voucherVoidOk && metaRollbackOk) {
          return { error: baseErr };
        }
        const failedParts = [
          !voucherVoidOk ? "ব্যয় ভাউচার বাতিল" : null,
          !metaRollbackOk ? "রক্ষণাবেক্ষণ রেকর্ড রোলব্যাক" : null,
        ].filter(Boolean);
        return {
          error: `${baseErr} (সতর্কতা: স্বয়ংক্রিয় সমন্বয় আংশিক/ব্যর্থ হয়েছে — ${failedParts.join(" ও ")} ব্যর্থ; ম্যানুয়াল সমন্বয় প্রয়োজন।)`,
        };
      }
    }

    await __authz.logAudit({
      action: "ASSET_MAINTENANCE_RECORDED",
      entityType: "inventory_maintenance",
      entityId: newRecord.id,
      entityLabel: `${item.asset_code} — ৳${cost}`,
      summary: `সম্পদ রক্ষণাবেক্ষণ রেকর্ড করা হয়েছে: ${item.name} (৳${cost}, ফান্ড: ${fund?.name || "—"})।`,
      newValue: newRecord as unknown as Record<string, unknown>,
    });

    revalidatePath("/dashboard/inventory");
    revalidatePath("/dashboard/accounting/expenses");
    revalidatePath("/dashboard/accounting/chart-of-accounts");
    revalidatePath("/dashboard/accounting/general-ledger");
    revalidatePath("/dashboard/accounting/trial-balance");
    return { success: true, record: record as MaintenanceRecord };
  } catch (error: any) {
    return { error: error.message || "রক্ষণাবেক্ষণ খরচ রেকর্ড করতে ব্যর্থ হয়েছে" };
  }
}

export async function deleteMaintenance(id: string) {
  const __authz = await writeGuard("inventory");
  if (!__authz.allowed) return __authz.fallback;

  const madrasaId = await getAuthenticatedMadrasaId();
  if (!madrasaId) return { error: "অননুমোদিত অ্যাক্সেস" };

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    hydrateCanonicalInventoryItemsInPlace(meta);
    if (!Array.isArray(meta.inventory?.maintenance)) return { error: "রেকর্ড পাওয়া যায়নি" };

    const target = meta.inventory.maintenance.find((r: MaintenanceRecord) => r.id === id);
    if (!target) return { error: "রক্ষণাবেক্ষণ রেকর্ড পাওয়া যায়নি।" };
    if (target.auto_add_to_expense && target.cost > 0) {
      return { error: "ব্যয় ভাউচারযুক্ত মেরামত রেকর্ড মোছা যাবে না।" };
    }

    meta.inventory.maintenance = meta.inventory.maintenance.filter(
      (m: MaintenanceRecord) => m.id !== id,
    );
    const saved = await saveMadrasaMetadata(madrasaId, meta, {
      deleteKeys: ["inventory_items"],
    });
    if (!saved) {
      return { error: "রক্ষণাবেক্ষণ রেকর্ড মুছে ফেলার পরিবর্তন সংরক্ষণ করা যায়নি।" };
    }

    await __authz.logAudit({
      action: "ASSET_MAINTENANCE_DELETED",
      entityType: "inventory_maintenance",
      entityId: target.id,
      entityLabel: `${target.asset_code} — ৳${target.cost}`,
      summary: `রক্ষণাবেক্ষণ রেকর্ড মুছে ফেলা হয়েছে: ${target.asset_name} (৳${target.cost})।`,
      oldValue: target as unknown as Record<string, unknown>,
      severity: "WARNING",
    });

    revalidatePath("/dashboard/inventory");
    return { success: true };
  } catch (error: any) {
    return { error: error.message || "রেকর্ড মুছতে ব্যর্থ হয়েছে" };
  }
}
