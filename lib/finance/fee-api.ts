import { postingError, postingFund } from "./funds";
import * as feeStore from "@/lib/fee-store";
import { toDhakaDateString } from "@/lib/date-utils";
import { BOARDING_RESTRICTED_FUND_NOTE_BN } from "@/lib/fee-type-ui";
import { isFeePaymentItemRestrictedFundBlocked } from "@/lib/fund-utils";
import type { createAdminClient } from "@/lib/supabase/admin";

// Single-line mobile/AI collections use the same transaction as the cashier.
// An invoice can supply its configured fund; an unallocated deposit needs a selection.
export async function collectSingleFee(
  db: Awaited<ReturnType<typeof createAdminClient>>,
  tenant: string,
  actor: string,
  input: Record<string, any>,
) {
  if (
    input.allocations ||
    input.fee_allocations ||
    Number(input.discount_amount) ||
    Number(input.discount_total) ||
    Number(input.fine_amount) ||
    Number(input.fine_total) ||
    Number(input.advance_amount)
  )
    throw new Error("বহু খাত বা ছাড়ের জন্য ফি আদায় ফর্ম ব্যবহার করুন।");
  const amount = Number(input.total_amount_received ?? input.amount),
    student = input.student_id;
  if (typeof student !== "string" || !(amount > 0 && Number.isFinite(amount)))
    throw new Error("শিক্ষার্থী ও আদায়ের অঙ্ক আবশ্যক।");
  if (
    input.idempotency_key !== undefined &&
    input.idempotency_key !== null &&
    String(input.idempotency_key).trim() === ""
  ) {
    throw new Error("বৈধ idempotency_key দিন।");
  }
  const { data: pupil, error: err } = await db
    .from("students")
    .select("first_name,last_name,roll_number,class_name")
    .eq("madrasa_id", tenant)
    .eq("id", student)
    .single();
  if (err || !pupil) throw new Error("শিক্ষার্থী পাওয়া যায়নি।");
  const getOptionalFeeStoreFn = <K extends keyof typeof feeStore>(
    key: K,
  ): (typeof feeStore)[K] | undefined => {
    try {
      const fn = feeStore[key];
      return typeof fn === "function" ? fn : undefined;
    } catch {
      return undefined;
    }
  };
  let bill: any;
  let cachedFeeMeta: any = null;
  const loadFeeMeta = async () => {
    if (cachedFeeMeta !== null) return cachedFeeMeta;
    const getMetaFn = getOptionalFeeStoreFn("getFeeMetadata");
    cachedFeeMeta = getMetaFn ? await getMetaFn(tenant).catch(() => null) : null;
    return cachedFeeMeta;
  };
  if (input.student_fee_id) {
    const res = await db
      .from("student_fees")
      .select("*")
      .eq("madrasa_id", tenant)
      .eq("student_id", student)
      .eq("id", input.student_fee_id)
      .maybeSingle();
    if (res.error) throw new Error("শিক্ষার্থীর বিল পড়া যায়নি।");
    bill = res.data;
    if (!bill) {
      const { data: legacy, error } = await db.rpc("finance_json_fee_rows", {
        t: tenant,
        k: "student_fees",
      });
      if (error) throw Error(postingError(error));
      bill = legacy?.find(
        (b: any) => b.id === input.student_fee_id && b.student_id === student,
      );
    }
    if (!bill) {
      const feeMeta = await loadFeeMeta();
      bill = feeMeta?.student_fees?.find(
        (b: any) => b.id === input.student_fee_id && b.student_id === student,
      );
    }
    if (!bill) throw Error("শিক্ষার্থীর বিল মেলেনি।");
  }
  const f = await postingFund(
    tenant,
    input.fund_id || bill?.fund_id,
    "deposit",
    "",
    "",
    input.fund_id ? input.fund_name : bill?.fund_name,
  );
  // FOLLOWUP152 Part C: Server-verify fee type/category against restricted funds
  let catalogFt: any = null;
  const targetFeeTypeId = bill?.fee_type_id || input.fee_type_id;
  if (targetFeeTypeId) {
    const feeMeta = await loadFeeMeta();
    catalogFt = feeMeta?.fee_types?.find(
      (ft: any) => String(ft.id) === String(targetFeeTypeId),
    );
  }
  if (
    isFeePaymentItemRestrictedFundBlocked(
      {
        fee_type_name:
          bill?.fee_type_name || input.fee_type_name || input.fee_type || "",
        fee_type_code: catalogFt?.code || input.fee_type_code,
        category: catalogFt?.category || bill?.category || input.category,
        billing_period: bill?.billing_period || input.billing_period,
      },
      f,
      catalogFt,
    )
  ) {
    throw new Error(BOARDING_RESTRICTED_FUND_NOTE_BN);
  }

  // FOLLOWUP152 Part D: Never trust client-supplied receipt_no — always let
  // finance_collect_fee server-allocate the canonical tenant receipt serial.
  const id = crypto.randomUUID();
  const idempotencyKey =
    input.idempotency_key !== undefined && input.idempotency_key !== null
      ? String(input.idempotency_key).trim()
      : undefined;
  const payment = {
    id,
    madrasa_id: tenant,
    receipt_no: undefined,
    student_id: student,
    session_id: bill?.session_id || "default",
    student_name: [pupil.first_name, pupil.last_name].filter(Boolean).join(" "),
    student_roll: pupil.roll_number,
    class_name: pupil.class_name,
    payment_date: input.payment_date || toDhakaDateString(),
    payment_method: input.payment_method || "Unknown",
    total_amount_received: amount,
    fund_id: f.id,
    fund_name: f.name,
    idempotency_key: idempotencyKey,
    notes: input.notes,
    allocations: [
      {
        fund_id: f.id,
        fund_name: f.name,
        allocated_amount: amount,
        student_fee_id: bill?.id,
        fee_type_id: bill?.fee_type_id,
        fee_type_name: bill?.fee_type_name || "Fee",
        billing_period: bill?.billing_period,
      },
    ],
  };
  const promoteFn = getOptionalFeeStoreFn(
    "promoteMetadataBillsForRelationalWrite",
  );
  const rollbackFn = getOptionalFeeStoreFn("rollbackPromotedMetadataBills");
  const invalidateFn = getOptionalFeeStoreFn("invalidateFeeStoreCache");
  const promo =
    bill && promoteFn
      ? await promoteFn(tenant, [bill], db)
      : { promotedIds: [] as string[] };
  const { data, error } = await db.rpc("finance_collect_fee", {
    p_tenant: tenant,
    p_actor: actor,p_operator:actor,
    p: payment,
    p_expected: bill
      ? {
          [bill.id]: {
            paid_amount: bill.paid_amount,
            due_amount: bill.due_amount,
          },
        }
      : {},
  });
  if (error || !data?.receipt_no || (data.id !== id && !data.already_posted)) {
    if (promo.promotedIds.length > 0 && rollbackFn) {
      await rollbackFn(tenant, promo.promotedIds, db);
    }
    throw new Error(
      error ? postingError(error) : "রসিদ নিশ্চিত হয়নি। তালিকা যাচাই করুন।",
    );
  }
  if (data.already_posted && promo.promotedIds.length > 0 && rollbackFn) {
    await rollbackFn(tenant, promo.promotedIds, db);
  }
  invalidateFn?.(tenant);

  const {
    postGlForFeePayment,
    recordGlPendingSync,
    clearGlPendingSync,
  } = await import("./double-entry-server");
  const glRes = await postGlForFeePayment(
    {
      madrasaId: tenant,
      date: payment.payment_date,
      paymentId: String(data.id),
      receiptNo: data.receipt_no,
      studentName: payment.student_name,
      totalAmount: Number(data.total_amount_received ?? amount),
      fallbackFundId: f.id,
      fallbackFundName: f.name,
      allocations: payment.allocations,
      actorId: actor,
    },
    db,
  );
  if (!glRes.ok) {
    await recordGlPendingSync(
      {
        madrasaId: tenant,
        sourceType: "FEE_PAYMENT",
        sourceId: String(data.id),
        operation: "POST",
        reason: glRes.error || "MOBILE_FEE_GL_POST_FAILED",
      },
      db,
    );
    throw new Error(glRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।");
  }
  await clearGlPendingSync(tenant, "FEE_PAYMENT", String(data.id), db);

  return data;
}

