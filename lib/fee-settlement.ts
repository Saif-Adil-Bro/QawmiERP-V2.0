// Server-side fee posting. The public provider callback has its own entry point;
// a finance operator's browser cookie must never turn an IPN into manual approval.
import { revalidatePath } from "next/cache";
import { createAdminClient } from "./supabase/admin";
import { writeGuard } from "./action-authorization";
import { webIdentity, hasRole, linkedStudents } from "./portal/identity";
import { studentRoles, teacherRoles } from "./portal/rules";
import { getMadrasaMetadata } from "./sessions";
import { paymentTenant } from "./payment-return";
import {
  isOnlinePaymentIntentExpired,
  type OnlinePaymentTransaction,
  type PaymentGatewayConfig,
} from "./payment-gateway";
import {
  bdtPoisha,
  lookupSSLCommerzTransactionByTranId,
  matchesVerifiedPayment,
  sslCommerzAccount,
  validateSSLCommerzTransaction,
} from "./payment-gateway-engine";
import { toDhakaDateStringFrom } from "./date-utils";

export interface FeeVerificationInput {
  transaction_id: string;
  madrasa_id?: string;
  gateway_ref?: string;
  bank_tran_id?: string;
  payer_phone?: string;
  is_simulated?: boolean;
}
const refuse = (httpStatus: number, error: string) => ({ success: false as const, httpStatus, error });

export function verifySslFeeCallback(tenant: string, transactionId: string, validationId: string) {
  return complete(
    { madrasa_id: tenant, transaction_id: transactionId, gateway_ref: validationId },
    "ssl-callback",
  );
}
export function verifyInteractiveFee(input: FeeVerificationInput) {
  return complete(input, "interactive");
}
async function complete(input: FeeVerificationInput, source: "ssl-callback" | "interactive") {
  try {
    const identity = source === "interactive" ? await webIdentity() : null;
    const family = Boolean(identity && hasRole(identity, studentRoles));
    if (
      source === "interactive" &&
      (!identity ||
        (!family && hasRole(identity, teacherRoles)) ||
        (input.madrasa_id !== undefined && paymentTenant(input.madrasa_id) !== identity.tenant))
    ) {
      return refuse(403, "যাচাইয়ের অনুমতি নেই।");
    }
    const tenant = identity?.tenant ?? paymentTenant(input.madrasa_id);
    if (
      !tenant ||
      typeof input.transaction_id !== "string" ||
      !input.transaction_id ||
      input.transaction_id.length > 255
    )
      return refuse(400, "ট্রানজেকশনের প্রতিষ্ঠান বা রেফারেন্স নেই।");
    if (identity && !family) {
      const guard = await writeGuard("finance");
      if (!guard.allowed || guard.madrasaId !== tenant) return refuse(403, "যাচাইয়ের অনুমতি নেই।");
    }
    const meta = await getMadrasaMetadata(tenant, true);
    const matches: OnlinePaymentTransaction[] = (meta.online_transactions ?? []).filter(
      (t: OnlinePaymentTransaction) => t.transaction_id === input.transaction_id && t.madrasa_id === tenant,
    );
    if (matches.length !== 1) return refuse(400, "ট্রানজেকশন পাওয়া যায়নি।");
    const txn = matches[0];
    const ssl = txn.provider === "SSLCOMMERZ";
    const simulated = source === "interactive" && input.is_simulated === true;
    if (
      family &&
      (!identity || !ssl || simulated || (await linkedStudents(identity, txn.student_id)).child?.id !== txn.student_id)
    ) {
      return refuse(403, "এই শিক্ষার্থীর পেমেন্ট যাচাইয়ের অনুমতি নেই।");
    }
    if (isOnlinePaymentIntentExpired(txn)) {
      return refuse(409, "এই পেমেন্ট সেশনের মেয়াদ শেষ হয়ে গেছে। অনুগ্রহ করে নতুন করে পেমেন্ট শুরু করুন।");
    }
    if (!["PENDING", "SUCCESS"].includes(txn.status)) return refuse(409, "ট্রানজেকশনের অবস্থা মিলিয়ে দেখুন।");
    if (source === "ssl-callback" && !ssl) return refuse(400, "এটি SSLCommerz ফি পেমেন্ট নয়।");
    const config: PaymentGatewayConfig | undefined = meta.payment_gateway_config;
    let reference: string, bankReference: string | null;
    if (ssl) {
      // Compare the effective stored config, not the UI defaults. Unbound historical
      // pending intents require reconciliation. Already-posted receipts may be ACKed
      // only with the same verified reference and a matching completed SQL receipt.
      const account = sslCommerzAccount(config);
      if (simulated) return refuse(403, "গেটওয়েতে খোলা চেকআউটে সিমুলেশন দিয়ে ফি জমা হয় না।");
      const historicalReceipt = txn.status === "SUCCESS" && !txn.sslcommerz_scope;
      if (!account || (!historicalReceipt && txn.sslcommerz_scope !== account.scope)) {
        return refuse(409, "চেকআউটের মার্চেন্ট ও মোড যাচাই হয়নি। গেটওয়ে স্টেটমেন্ট মিলিয়ে দেখুন।");
      }
      const principal = bdtPoisha(txn.amount),
        fee = bdtPoisha(txn.convenience_fee ?? 0);
      if (
        principal === null ||
        principal <= 0 ||
        fee === null ||
        bdtPoisha(txn.total_payable) !== principal + fee
      ) {
        return refuse(409, "ফি ও গেটওয়ে চার্জের হিসাব মেলেনি।");
      }
      const providedRef = typeof input.gateway_ref === "string" ? input.gateway_ref.trim() : "";
      if (providedRef.length > 255) return refuse(400, "গেটওয়ে ভ্যালিডেশন আইডি সঠিক নয়।");
      const canLookupByTranId = source === "interactive" && !family;
      if (!config || (!providedRef && !canLookupByTranId)) {
        return refuse(400, "গেটওয়ে ভ্যালিডেশন আইডি নেই।");
      }
      let effectiveValId = providedRef;
      let proof = providedRef
        ? await validateSSLCommerzTransaction(providedRef, config)
        : await lookupSSLCommerzTransactionByTranId(txn.transaction_id, config, txn.total_payable);
      if (proof.unavailable) return refuse(503, "গেটওয়ে যাচাই এখন করা যায়নি। নতুন পেমেন্ট করবেন না।");
      if (!proof.is_valid && canLookupByTranId && providedRef) {
        // Admin may have entered the SSLCommerz invoice / bank_tran_id instead of val_id.
        const lookedUp = await lookupSSLCommerzTransactionByTranId(
          txn.transaction_id,
          config,
          txn.total_payable,
          providedRef,
        );
        if (lookedUp.unavailable) return refuse(503, "গেটওয়ে যাচাই এখন করা যায়নি। নতুন পেমেন্ট করবেন না।");
        if (lookedUp.is_valid && lookedUp.val_id) {
          effectiveValId = lookedUp.val_id;
          proof = await validateSSLCommerzTransaction(effectiveValId, config);
          if (proof.unavailable) return refuse(503, "গেটওয়ে যাচাই এখন করা যায়নি। নতুন পেমেন্ট করবেন না।");
        } else if (lookedUp.error_message) {
          proof = lookedUp;
        }
      } else if (!providedRef && proof.is_valid && proof.val_id) {
        effectiveValId = proof.val_id;
        proof = await validateSSLCommerzTransaction(effectiveValId, config);
        if (proof.unavailable) return refuse(503, "গেটওয়ে যাচাই এখন করা যায়নি। নতুন পেমেন্ট করবেন না।");
      }
      if (!effectiveValId || !matchesVerifiedPayment(proof, txn.transaction_id, txn.total_payable, effectiveValId)) {
        const detail = proof.error_message ? ` (${proof.error_message})` : "";
        return refuse(400, `গেটওয়ে যাচাই, রেফারেন্স, মুদ্রা বা অঙ্ক মেলেনি।${detail}`);
      }
      reference = proof.val_id!;
      bankReference = proof.bank_tran_id ?? null; // never bank_tran_id from the browser/notification
    } else {
      if (!identity || family) return refuse(403, "যাচাইয়ের অনুমতি নেই।");
      if (simulated && (config?.environment !== "SANDBOX" || config.sandbox_test_mode !== true))
        return refuse(403, "টেস্ট পেমেন্ট অনুমোদিত নয়।");
      reference = simulated ? `SIMULATED:${txn.transaction_id}` : input.gateway_ref || txn.transaction_id;
      bankReference = simulated ? null : input.bank_tran_id || null;
    }
    const db = await createAdminClient();
    const { data, error } = await db.rpc("settle_portal_fee_intent", {
      p_tenant: tenant,
      p_expected: txn,
      p_ref: reference,
      p_bank: bankReference,
    });
    if (error || !data?.receipt_no) {
      const conflict = ["P0001", "P0002", "P0003", "23505", "23503"].includes(error?.code ?? "");
      const msg = String(error?.message || "");
      let friendly = "রসিদ নিশ্চিত হয়নি। আবার টাকা না দিয়ে বকেয়া ও গেটওয়ে স্টেটমেন্ট মিলিয়ে দেখুন।";
      if (msg.includes("Bill balance changed")) {
        friendly = "সংশ্লিষ্ট বিলের বকেয়া অঙ্ক ইতিমধ্যেই পরিবর্তিত বা পরিশোধিত হয়েছে। বকেয়া ও গেটওয়ে স্টেটমেন্ট মিলিয়ে দেখুন।";
      } else if (msg.includes("Bill unavailable")) {
        friendly = "সংশ্লিষ্ট বিলটি আর বকেয়া অবস্থায় পাওয়া যায়নি। বিলের তালিকা যাচাই করুন।";
      } else if (msg.includes("Missing checkout reservation") || msg.includes("Checkout terms changed")) {
        friendly = "এই ট্রানজেকশনটির চেকআউট রিজার্ভেশন বা শর্ত মেলেনি (পুরোনো বা অসম্পূর্ণ চেকআউট)। গেটওয়ে স্টেটমেন্ট দেখে ম্যানুয়াল সমন্বয় করুন।";
      } else if (msg.includes("Unbound or already claimed checkout")) {
        friendly = "এই গেটওয়ে ভ্যালিডেশন আইডিটি ইতিমধ্যেই অন্য রসিদে ব্যবহৃত হয়েছে।";
      } else if (msg.includes("Checkout fund/period changed") || msg.includes("হিসাবকাল লক করা আছে")) {
        friendly = "হিসাবকাল লক বা ফান্ডের তথ্য পরিবর্তিত হয়েছে। হিসাবকাল ও ফান্ড যাচাই করুন।";
      }
      return refuse(conflict ? 409 : 503, friendly);
    }
    const receipt: string = data.receipt_no;
    const confirmed = {
      success: true as const,
      receipt_no: receipt,
      transaction_id: txn.transaction_id,
      student_id: txn.student_id,
    };
    const paymentDate = toDhakaDateStringFrom(new Date().toISOString());
    // Mirror the committed online fee receipt into the double-entry GL (idempotent on paymentId,
    // so retries / IPN replays self-heal if an earlier attempt exited before GL without double-posting).
    try {
      const { postGlForFeePayment } = await import("./finance/double-entry-server");
      const glRes = await postGlForFeePayment(
        {
          madrasaId: tenant,
          date: paymentDate,
          paymentId: `online:${tenant}:${txn.transaction_id}`,
          receiptNo: receipt,
          studentName: txn.student_name,
          totalAmount: Number(txn.amount),
          fallbackFundId: "fund-general",
          allocations: (txn.allocations || []).map((a) => ({
            fund_id: (a as { fund_id?: string }).fund_id,
            fund_name: (a as { fund_name?: string }).fund_name,
            allocated_amount: a.allocated_amount,
          })),
          actorId: identity?.user || null,
        },
        db,
      );
      if (!glRes.ok) {
        console.warn("Online fee receipt committed; GL posting returned error:", glRes.error);
      }
    } catch {
      console.warn("Online fee receipt committed; GL posting unavailable.");
    }
    if (data.already_paid) return { ...confirmed, already_paid: true };
    // Ancillary delivery cannot turn a committed receipt into a payment failure.
    try {
      for (const path of [
        "/dashboard/accounting",
        "/dashboard/accounting/fees",
        "/dashboard/accounting/payments",
        "/dashboard/accounting/due",
        "/portal/fees",
      ])
        revalidatePath(path);
    } catch {
      console.warn("Fee receipt committed; page revalidation unavailable.");
    }
    try {
      const { dispatchWebhookEvent } = await import("./webhooks/dispatcher");
      await dispatchWebhookEvent(tenant, "payment.confirmed", {
        receipt_no: receipt,
        transaction_id: txn.transaction_id,
        student_id: txn.student_id,
        student_name: txn.student_name,
        amount: txn.amount,
        payment_channel: txn.payment_channel,
        payment_date: paymentDate,
        status: "COMPLETED",
      });
    } catch {
      console.warn("Fee receipt committed; webhook dispatch unavailable.");
    }
    return {
      ...confirmed,
      amount: txn.amount,
      student_name: txn.student_name,
      payment_channel: txn.payment_channel,
      payment_date: paymentDate,
      message: "ফি পেমেন্টের রসিদ নিশ্চিত হয়েছে।",
    };
  } catch {
    return refuse(503, "ফি যাচাই সম্পন্ন হয়নি। নতুন পেমেন্ট না করে স্টেটমেন্ট মিলিয়ে দেখুন।");
  }
}
