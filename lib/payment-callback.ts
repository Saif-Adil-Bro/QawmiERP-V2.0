import { createAdminClient } from "./supabase/admin";
import {
  matchesVerifiedPayment,
  sslCommerzAccount,
  validateSSLCommerzTransaction,
} from "./payment-gateway-engine";
import { getMadrasaMetadata } from "./sessions";
import { verifySslFeeCallback } from "./fee-settlement";
import { paymentForm, paymentTenant } from "./payment-return";
import { logAuditEvent } from "./audit-log";
import type { OnlineDonation } from "./fundraising-types";

type Outcome = {
  ok: boolean;
  httpStatus: number;
  path: "/portal/fees" | "/donate";
  params: Record<string, string>;
};
/** Both the browser return and IPN must verify the same tenant's pending transaction. */
export async function verifyPaymentCallback(req: Request): Promise<Outcome> {
  const { id, validationId: valId, path } = await paymentForm(req);
  const fail = (error: string, httpStatus = 400): Outcome => ({
    ok: false,
    httpStatus,
    path,
    params: { error },
  });
  const tenants = new URL(req.url).searchParams.getAll("tenant");
  const tenant = tenants.length === 1 && paymentTenant(tenants[0]);
  if (!tenant || !id || !valId) return fail("প্রতিষ্ঠান বা ট্রানজেকশন যাচাইয়ের তথ্য অসম্পূর্ণ।");
  if (path === "/portal/fees") {
    const result = await verifySslFeeCallback(tenant, id, valId);
    if (!result.success) return fail(result.error, result.httpStatus);
    return {
      ok: true,
      httpStatus: 200,
      path,
      params: {
        student_id: result.student_id,
        receipt: result.receipt_no,
        success: "true",
        txn: id,
      },
    };
  }
  const meta = await getMadrasaMetadata(tenant, true);
  const matches = (meta.online_donations || []).filter(
    (d: OnlineDonation) =>
      d.madrasa_id === tenant &&
      d.trx_id === id &&
      d.gateway_provider === "SSLCOMMERZ" &&
      ["PENDING", "VERIFIED"].includes(d.status),
  );
  if (matches.length !== 1) return fail("অনুদান পাওয়া যায়নি।");
  const d = matches[0],
    config = meta.payment_gateway_config;
  if (!config) return fail("গেটওয়ে কনফিগারেশন মেলেনি।", 409);
  const account = sslCommerzAccount(config);
  const historicalReceipt = d.status === "VERIFIED" && !d.sslcommerz_scope;
  if (!account || (!historicalReceipt && d.sslcommerz_scope !== account.scope)) {
    return fail("চেকআউটের মার্চেন্ট ও মোড যাচাই হয়নি। গেটওয়ে স্টেটমেন্ট মিলিয়ে দেখুন।", 409);
  }
  const verified = await validateSSLCommerzTransaction(valId, config);
  if (verified.unavailable) return fail("গেটওয়ে যাচাই এখন করা যায়নি।", 503);
  if (!matchesVerifiedPayment(verified, id, d.amount, valId)) return fail("অনুদান যাচাই হয়নি।");
  const db = await createAdminClient();
  const { data: receipt, error } = await db.rpc("confirm_portal_donation_return", {
    p_tenant: tenant,
    p_expected: d,
    p_ref: valId,
  });
  if (error || !receipt) return fail("অনুদানের অবস্থা নিশ্চিত হয়নি।", error?.code === "P0001" ? 409 : 503);
  // Mirror verified gateway donation into double-entry GL (idempotent across success + IPN callbacks).
  try {
    const glMod = await import("./finance/double-entry-server");
    const { toDhakaDateString } = await import("./date-utils");
    const glRes = await glMod.postGlForDonation(
      {
        madrasaId: tenant,
        date: d.donation_date || toDhakaDateString(),
        donationId: d.id,
        receiptNo: String(receipt),
        fundId: d.fund_id || "fund-general",
        fundName: d.fund_category,
        amount: Number(d.amount),
        donorLabel: d.donor_name || "অনলাইন দাতা",
        actorId: null,
      },
      db,
    );
    if (!glRes.ok) {
      if (typeof glMod.recordGlPendingSync === "function") {
        await glMod.recordGlPendingSync(
          {
            madrasaId: tenant,
            sourceType: "DONATION",
            sourceId: d.id,
            operation: "POST",
            error: glRes.error || "GL_POST_FAILED",
            actorId: null,
          },
          db,
        );
      }
      await logAuditEvent({
        madrasaId: tenant,
        module: "finance",
        action: "ONLINE_DONATION_GL_SYNC_FAILED",
        entityType: "online_donation",
        entityId: d.id,
        entityLabel: String(receipt),
        severity: "WARNING",
        summary: `অনলাইন অনুদান ${String(receipt)} নিশ্চিত হয়েছে কিন্তু GL পোস্টিং ব্যর্থ: ${glRes.error || "অজানা ত্রুটি"}`,
      }).catch(() => {});
    } else if (!glRes.skippedPreMigration && typeof glMod.clearGlPendingSync === "function") {
      await glMod.clearGlPendingSync(tenant, "DONATION", d.id).catch(() => {});
    }
  } catch (glErr: any) {
    try {
      const glMod = await import("./finance/double-entry-server");
      if (typeof glMod.recordGlPendingSync === "function") {
        await glMod.recordGlPendingSync(
          {
            madrasaId: tenant,
            sourceType: "DONATION",
            sourceId: d.id,
            operation: "POST",
            error: glErr?.message || "GL_UNAVAILABLE",
            actorId: null,
          },
          db,
        );
      }
    } catch {}
    await logAuditEvent({
      madrasaId: tenant,
      module: "finance",
      action: "ONLINE_DONATION_GL_SYNC_FAILED",
      entityType: "online_donation",
      entityId: d.id,
      entityLabel: String(receipt),
      severity: "WARNING",
      summary: `অনলাইন অনুদান ${String(receipt)} নিশ্চিত হয়েছে কিন্তু GL পোস্টিংয়ে ত্রুটি ঘটেছে`,
    }).catch(() => {});
  }
  return { ok: true, httpStatus: 200, path, params: { receipt, success: "true", txn: id } };
}
