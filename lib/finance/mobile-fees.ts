import {
  mobileError,
  mobileSuccess,
  type MobileWriteCheck,
} from "@/lib/mobile-api";
import { canRestoreVoidedFinance, financeAdminDeleteRoles } from "./access";
import * as feeStore from "@/lib/fee-store";
import { billingSession } from "./billing-session";
import { saveUnpaidBill, InvoiceConflict } from "./invoice";
import { collectSingleFee } from "./fee-api";

function getOptionalFeeStoreFn<K extends keyof typeof feeStore>(
  key: K,
): (typeof feeStore)[K] | undefined {
  try {
    const fn = feeStore[key];
    return typeof fn === "function" ? fn : undefined;
  } catch {
    return undefined;
  }
}

export const feeReceiptWrite: MobileWriteCheck = async ({
  db,
  tenant,
  actor,
  ctx,
  id,
  operation,
  payload,
}) => {
  try {
    if (!id) {
      return mobileSuccess(
        await collectSingleFee(db, tenant, actor, payload),
        "Posted",
        undefined,
        201,
      );
    }
    const status = operation === "delete" ? "VOID" : payload.status;
    if (
      !["VOID", "COMPLETED"].includes(String(status)) ||
      Object.keys(payload).some((k) => !["reason", "status"].includes(k)) ||
      typeof payload.reason !== "string" ||
      !payload.reason.trim()
    ) {
      return mobileError(
        "Only a reasoned void or restoration is allowed",
        400,
        "INVALID_VOUCHER_CHANGE",
      );
    }

    if (ctx) {
      const allRoles = [ctx.role, ...(ctx.roles || [])].map((r) => String(r).toLowerCase());
      const denied = new Set(ctx.deniedPermissions || []);
      if (status === "COMPLETED") {
        if (!canRestoreVoidedFinance(allRoles, ctx.permissions || [], ctx.deniedPermissions || [])) {
          return mobileError(
            "বাতিল রসিদ পুনরুদ্ধারের অনুমতি আপনার নেই।",
            403,
            "RESTORE_FORBIDDEN",
          );
        }
      } else if (status === "VOID") {
        const hasAdminRole = allRoles.some((r) => financeAdminDeleteRoles.includes(r));
        const hasFinanceDelete =
          !denied.has("finance.delete") &&
          ((ctx.permissions || []).includes("finance.delete") || hasAdminRole);
        const hasFeeEditAdmin =
          !denied.has("fee.edit") &&
          (ctx.permissions || []).includes("fee.edit") &&
          hasAdminRole;
        if (denied.has("finance.delete") || (!hasFinanceDelete && !hasFeeEditAdmin)) {
          return mobileError(
            "রসিদ বাতিলের অনুমতি আপনার নেই।",
            403,
            "PERMISSION_DENIED",
          );
        }
      }
    }

    const { error } = await db.rpc("finance_fee_status", {
      p_tenant: tenant,
      p_actor: actor,
      p_id: id,
      p_status: status,
      p_reason: payload.reason.trim(),
    });
    const isAlreadyVoidRetry =
      status === "VOID" &&
      Boolean(error) &&
      /already\s+void|already\s+cancelled|ইতিমধ্যে\s+বাতিল/i.test(String(error?.message || ""));
    if (error && !isAlreadyVoidRetry) {
      return mobileError(error.message, 409, "FEE_STATUS_ERROR");
    }
    getOptionalFeeStoreFn("invalidateFeeStoreCache")?.(tenant);

    const {
      reverseGlForSource,
      postGlForFeePayment,
      recordGlPendingSync,
      clearGlPendingSync,
    } = await import("./double-entry-server");

    if (status === "VOID") {
      const glRev = await reverseGlForSource(
        {
          madrasaId: tenant,
          sourceType: "FEE_PAYMENT",
          sourceId: id,
          reason: payload.reason.trim(),
          actorId: actor,
        },
        db,
      );
      if (!glRev.ok) {
        await recordGlPendingSync(
          {
            madrasaId: tenant,
            sourceType: "FEE_PAYMENT",
            sourceId: id,
            operation: "REVERSE",
            error: glRev.error || "GL reversal failed",
            actorId: actor,
          },
          db,
        );
        return mobileError(
          glRev.error || "জেনারেল লেজার রিভার্সাল ব্যর্থ হয়েছে।",
          500,
          "GL_REVERSAL_ERROR",
        );
      }
      await clearGlPendingSync({ madrasaId: tenant, sourceType: "FEE_PAYMENT", sourceId: id }, db);
    } else if (status === "COMPLETED") {
      const { data: restoredPayment } = await db
        .from("fee_payments")
        .select("id, receipt_no, student_name, payment_date, total_amount_received, fund_id, fund_name")
        .eq("madrasa_id", tenant)
        .eq("id", id)
        .maybeSingle();

      let paymentToPost: any = restoredPayment;
      let allocationsToPost: any[] = [];

      if (restoredPayment) {
        const { data: restoredAllocs } = await db
          .from("fee_payment_allocations")
          .select("fund_id, fund_name, allocated_amount")
          .eq("payment_id", id);
        allocationsToPost = Array.isArray(restoredAllocs) ? restoredAllocs : [];
      } else {
        const getMeta = getOptionalFeeStoreFn("getFeeMetadata");
        if (getMeta) {
          const meta = await getMeta(tenant);
          const metaPayment = (meta?.payments || []).find((p: any) => p.id === id);
          if (metaPayment) {
            paymentToPost = metaPayment;
            allocationsToPost = Array.isArray(metaPayment.allocations)
              ? metaPayment.allocations.map((a: any) => ({
                  fund_id: a.fund_id,
                  fund_name: a.fund_name,
                  allocated_amount: Number(a.allocated_amount ?? a.amount ?? 0),
                }))
              : [];
          }
        }
      }

      if (paymentToPost && Number(paymentToPost.total_amount_received || 0) > 0) {
        const { toDhakaDateString } = await import("@/lib/date-utils");
        const glPost = await postGlForFeePayment(
          {
            madrasaId: tenant,
            date: paymentToPost.payment_date || toDhakaDateString(),
            paymentId: id,
            receiptNo: paymentToPost.receipt_no || undefined,
            studentName: paymentToPost.student_name || undefined,
            totalAmount: Number(paymentToPost.total_amount_received || 0),
            fallbackFundId: paymentToPost.fund_id || "fund-general",
            fallbackFundName: paymentToPost.fund_name || undefined,
            allocations: allocationsToPost,
            actorId: actor,
          },
          db,
        );
        if (!glPost.ok) {
          await recordGlPendingSync(
            {
              madrasaId: tenant,
              sourceType: "FEE_PAYMENT",
              sourceId: id,
              operation: "POST",
              error: glPost.error || "GL post failed on restore",
              actorId: actor,
            },
            db,
          );
          return mobileError(
            glPost.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।",
            500,
            "GL_POST_ERROR",
          );
        }
        await clearGlPendingSync({ madrasaId: tenant, sourceType: "FEE_PAYMENT", sourceId: id }, db);
      }
    }

    return mobileSuccess(
      { id, status, ...(isAlreadyVoidRetry ? { healed: true } : {}) },
      "Saved",
    );
  } catch (e: any) {
    return mobileError(e.message, 400, "INVALID_FEE_RECEIPT");
  }
};
// A compatibility mirror is not a second payment API. A legacy-only receipt needs manual review.
export const legacyFeeWrite: MobileWriteCheck = async (ctx) =>
  ctx.id
    ? mobileError(
        "Use the identified fee payment; legacy mirrors are read only",
        409,
        "LEGACY_RECEIPT",
      )
    : feeReceiptWrite(ctx);

// The invoice API can generate/amend an unpaid charge, but cannot accept cash,
// grant waivers, reassign pupils, or remove a bill with any receipt history.
export const mobileInvoice: MobileWriteCheck = async ({
  db,
  tenant,
  id,
  payload,
  operation,
}) => {
  try {
    const prior = id
      ? (await feeStore.getFeeMetadata(tenant)).student_fees?.find((b) => b.id === id)
      : null;
    if (id && !prior) return mobileError("Bill not found", 404, "NOT_FOUND");
    if (operation === "delete" && id && prior) {
      const promoteFn = getOptionalFeeStoreFn(
        "promoteMetadataBillsForRelationalWrite",
      );
      const rollbackFn = getOptionalFeeStoreFn("rollbackPromotedMetadataBills");
      const recordDeletedFn = getOptionalFeeStoreFn(
        "recordDeletedMetadataBillIds",
      );
      const invalidateFn = getOptionalFeeStoreFn("invalidateFeeStoreCache");
      const promo = promoteFn
        ? await promoteFn(tenant, [prior], db)
        : { promotedIds: [] as string[], updatedAtById: new Map<string, string>() };
      const syncedUpdatedAt = promo.updatedAtById.get(prior.id);
      const priorForRpc = syncedUpdatedAt
        ? { ...prior, updated_at: syncedUpdatedAt }
        : prior;
      const { error } = await db.rpc("finance_edit_bills", {
        p_tenant: tenant,
        p_changes: [{ id, before: priorForRpc, after: null }],
        p_audit: null,
      });
      if (error) {
        if (promo.promotedIds.length > 0 && rollbackFn) {
          await rollbackFn(tenant, promo.promotedIds, db);
        }
        return mobileError(error.message, 409, "BILL_CONFLICT");
      }
      await recordDeletedFn?.(tenant, [id], promo.promotedIds);
      invalidateFn?.(tenant);
      return mobileSuccess({ id, deleted: true }, "Saved");
    }
    const allowed = [
      "madrasa_id",
      "student_id",
      "fee_type_id",
      "session_id",
      "billing_period",
      "amount",
      "base_amount",
      "due_date",
      "fund_id",
      "fund_name",
    ];
    if (Object.keys(payload).some((k) => !allowed.includes(k)))
      throw Error(
        "Use the cashier or approval workflow to change paid amounts or discounts",
      );
    if (payload.session_id != null && typeof payload.session_id !== "string")
      throw Error("Invalid session");
    if (!prior)
      payload.session_id = await billingSession(
        db,
        tenant,
        payload.session_id as string | undefined,
        true,
      );
    const after = await saveUnpaidBill(db, tenant, payload, prior);
    return mobileSuccess(after, "Saved", undefined, id ? 200 : 201);
  } catch (e: any) {
    return e instanceof InvoiceConflict
      ? mobileError(e.message, 409, "BILL_CONFLICT")
      : mobileError(e.message, 400, "INVALID_BILL");
  }
};
