import type { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
  parsePagination,
  type MobileWriteCheck,
} from "@/lib/mobile-api";
import { canManageFinance } from "./access";
import { DUPLICATE_FUND_CODE_ERROR_BN, fundCatalog } from "./funds";

const ALLOWED_FUND_CREATE_KEYS = new Set([
  "madrasa_id",
  "name",
  "code",
  "category",
  "description",
  "target_amount",
  "is_active",
  "sort_order",
]);

const ALLOWED_FUND_UPDATE_KEYS = new Set([
  "name",
  "code",
  "category",
  "description",
  "target_amount",
  "is_active",
  "sort_order",
]);

export async function readMobileFunds(req: NextRequest, id?: string) {
  const auth = await authenticateMobileRequest(req, {
    module: "zakat",
    requireWrite: false,
    allowPortalRoles: false,
  });
  if (!auth.ok) return auth.response;
  try {
    const catalog = await fundCatalog(auth.ctx.madrasaId, true);
    const { from, to, page, limit, search, searchParams } =
      parsePagination(req);
    const category = searchParams.get("category") || searchParams.get("type");
    // The registry's current_balance is only a historical cache, not a ledger total.
    const choices = catalog.map(
      ({
        id,
        name,
        code,
        category,
        is_active,
        description,
        target_amount,
      }) => ({
        id,
        name,
        code,
        category,
        is_active: is_active !== false,
        description,
        target_amount,
      }),
    );
    if (id) {
      const fund = choices.find((f) => f.id === id);
      return fund
        ? mobileSuccess(fund, "Success", undefined, 200, req)
        : mobileError("Fund not found", 404, "NOT_FOUND");
    }
    const list = choices.filter(
      (f) =>
        f.is_active &&
        (!category || category === f.category) &&
        `${f.name} ${f.code}`.toLowerCase().includes(search.toLowerCase()),
    );
    return mobileSuccess(
      list.slice(from, to + 1),
      "Success",
      {
        total: list.length,
        page,
        limit,
        totalPages: Math.ceil(list.length / limit),
      },
      200,
      req,
    );
  } catch (e: any) {
    return mobileError(e.message, 400, "FUND_CATALOG_ERROR");
  }
}

export const validateFundChange: MobileWriteCheck = async ({
  id,
  tenant,
  ctx,
  payload,
  operation,
}) => {
  if (operation === "delete") {
    return mobileError(
      "Archive the fund with is_active=false; keep its posting history",
      409,
      "ARCHIVE_FUND",
    );
  }
  if (
    ctx &&
    !canManageFinance(
      [ctx.role, ...(ctx.roles || [])],
      ctx.permissions || [],
      ctx.deniedPermissions || [],
    )
  ) {
    return mobileError(
      "ফান্ড তৈরি বা পরিবর্তনের অনুমতি আপনার নেই।",
      403,
      "PERMISSION_DENIED",
    );
  }
  if ("current_balance" in payload) {
    return mobileError(
      "Post a voucher instead of editing a balance",
      400,
      "INVALID_BALANCE",
    );
  }
  if ("is_default" in payload || "is_restricted" in payload) {
    return mobileError(
      "সুরক্ষিত ফান্ড বৈশিষ্ট্য (is_default/is_restricted) পরিবর্তন করা যাবে না।",
      400,
      "RESTRICTED_FIELD_FORBIDDEN",
    );
  }
  const allowedKeys = id ? ALLOWED_FUND_UPDATE_KEYS : ALLOWED_FUND_CREATE_KEYS;
  for (const key of Object.keys(payload)) {
    if (!allowedKeys.has(key)) {
      return mobileError(
        `ফান্ডের অগ্রহণযোগ্য ফিল্ড পাঠানো হয়েছে: ${key}`,
        400,
        "INVALID_FUND_FIELDS",
      );
    }
  }
  const catalog = await fundCatalog(tenant, true);
  const existing = id ? catalog.find((f) => f.id === id) : undefined;
  if (id && existing?.is_default) {
    return mobileError("Cannot edit a built-in fund", 409, "BUILT_IN_FUND");
  }
  if (id && "category" in payload) {
    const incomingCat = String(payload.category || "").trim().toLowerCase();
    const existingCat = String(existing?.category || "").trim().toLowerCase();
    if (incomingCat !== existingCat) {
      return mobileError(
        "বিদ্যমান ফান্ডের ক্যাটাগরি পরিবর্তন করা যাবে না।",
        409,
        "FUND_CATEGORY_IMMUTABLE",
      );
    }
    delete payload.category;
  }
  const rawCode = typeof payload.code === "string" ? payload.code.trim().toUpperCase() : "";
  if (
    rawCode &&
    catalog.some(
      (f) =>
        f.id !== id &&
        String(f.code || "").trim().toUpperCase() === rawCode,
    )
  ) {
    return mobileError(DUPLICATE_FUND_CODE_ERROR_BN, 409, "DUPLICATE_FUND_CODE");
  }
};
