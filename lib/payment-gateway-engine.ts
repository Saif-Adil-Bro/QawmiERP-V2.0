/**
 * Production-Ready Real Payment Gateway Engine for Bangladeshi Gateways:
 * - SSLCOMMERZ (Hosted Checkout & IPN Validation)
 * - bKash (Tokenized Checkout API)
 * - Shurjopay & AamarPay
 *
 * Enforces strict credentials checking:
 * If credentials are missing, placeholder, or invalid, returns explicit errors and aborts payment.
 */

import { createHash } from "node:crypto";
import type { PaymentGatewayConfig, PaymentGatewayProvider } from "./payment-gateway";

export interface GatewaySessionRequest {
  tran_id: string;
  amount: number;
  currency?: string;
  cus_name: string;
  cus_email?: string;
  cus_phone: string;
  cus_add1?: string;
  cus_city?: string;
  cus_postcode?: string;
  cus_country?: string;
  product_name: string;
  product_category: string;
  success_url: string;
  fail_url: string;
  cancel_url: string;
  ipn_url?: string;
  payment_channel?: string;
  custom_data?: Record<string, any>;
}

export interface GatewaySessionResponse {
  success: boolean;
  status: "SUCCESS" | "FAILED" | "PENDING_VERIFICATION";
  gateway_url?: string;
  session_key?: string;
  redirect_url?: string;
  error?: string;
  provider: PaymentGatewayProvider;
  raw_response?: any;
}

export interface GatewayValidationResponse {
  is_valid: boolean;
  tran_id: string;
  val_id?: string;
  amount: number;
  card_type?: string;
  bank_tran_id?: string;
  status: "VALID" | "FAILED" | "CANCELLED" | "UNATTEMPTED";
  error_message?: string;
  unavailable?: boolean;
  currency?: string;
}

// Reject partial parses and sub-poisha amounts; do not round a different charge to a match.
export function bdtPoisha(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const m = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(String(value).trim());
  return m ? Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0")) : null;
}

export function matchesVerifiedPayment(v: GatewayValidationResponse, reference: string, expected: number, validationId: string) {
  const due = bdtPoisha(expected);
  return !!reference && !!validationId && v.is_valid && v.status === "VALID" && v.tran_id === reference &&
    v.val_id === validationId && v.currency === "BDT" && due !== null && due > 0 && bdtPoisha(v.amount) === due;
}

// Bind receipts to the merchant + mode that actually opened checkout, not a mutable
// active-provider setting. Rotating the password of the same store preserves the binding.
export function sslCommerzAccount(config?: PaymentGatewayConfig) {
  const ssl = config?.sslcommerz;
  const id = typeof ssl?.store_id === "string" ? ssl.store_id.trim() : "";
  const password = typeof ssl?.store_passwd === "string" ? ssl.store_passwd.trim() : "";
  if (!config || !ssl || !id || !password || id === "testbox_madrasa" || password === "testbox_secret" ||
      !["SANDBOX", "LIVE"].includes(config.environment) || ssl.is_live !== (config.environment === "LIVE")) return null;
  return {
    scope: `${config.environment}:${createHash("sha256").update(id).digest("hex")}`,
    origin: ssl.is_live ? "https://securepay.sslcommerz.com" : "https://sandbox.sslcommerz.com",
  };
}

// Never send a staging callback to a hardcoded production site or to a request Host.
export function paymentCallbackOrigin(value = process.env.NEXT_PUBLIC_APP_URL) {
  try {
    const u = new URL(value || "");
    return u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash &&
      u.pathname === "/" && u.hostname !== "your-domain.com" ? u.origin : null;
  } catch { return null; }
}

/**
 * 1. Validate if credentials exist and are not empty or obvious placeholders
 */
export function validateGatewayCredentials(
  provider: PaymentGatewayProvider,
  config: PaymentGatewayConfig
): { isValid: boolean; error?: string } {
  if (!config.is_enabled) {
    return {
      isValid: false,
      error: "অনলাইন পেমেন্ট গেটওয়ে বর্তমানে মাদ্রাসা অ্যাডমিন কর্তৃক নিষ্ক্রিয় রয়েছে।",
    };
  }

  switch (provider) {
    case "SSLCOMMERZ": {
      return sslCommerzAccount(config) ? { isValid: true } : {
        isValid: false,
        error: "SSLCommerz-এর নিজস্ব Store ID ও password দিন এবং Sandbox/Live মোড মিলিয়ে সেভ করুন।",
      };
    }

    case "BKASH_CHECKOUT": {
      const { app_key, app_secret, username, password } = config.bkash || {};
      if (!app_key || app_key.trim() === "" || !app_secret || app_secret.trim() === "") {
        return {
          isValid: false,
          error: "বিকাশ মার্চেন্ট App Key বা App Secret কনফিগার করা নেই। সঠিক ক্রেডেনশিয়ালস সংরক্ষণ করুন।",
        };
      }
      if (!username || !password) {
        return {
          isValid: false,
          error: "বিকাশ API ইউজারনেম বা পাসওয়ার্ড প্রদান করা হয়নি।",
        };
      }
      return { isValid: true };
    }

    case "SHURJOPAY": {
      const { merchant_username, merchant_password, merchant_prefix } =
        config.shurjopay || {};
      if (!merchant_username || !merchant_password || !merchant_prefix) {
        return {
          isValid: false,
          error: "Shurjopay মার্চেন্ট ইউজারনেম, পাসওয়ার্ড অথবা প্রিফিক্স অনুপস্থিত।",
        };
      }
      return { isValid: true };
    }

    case "AAMARPAY": {
      const { store_id, signature_key } = config.aamarpay || {};
      if (!store_id || !signature_key) {
        return {
          isValid: false,
          error: "AamarPay Store ID অথবা Signature Key কনফিগার করা নেই।",
        };
      }
      return { isValid: true };
    }

    case "DIRECT_ISLAMI_BANK": {
      const { account_number, account_name } = config.islami_bank || {};
      if (!account_number || account_number.trim() === "") {
        return {
          isValid: false,
          error: "ইসলামী ব্যাংক একাউন্ট নম্বর কনফিগার করা নেই।",
        };
      }
      return { isValid: true };
    }

    default:
      return { isValid: true };
  }
}

/**
 * 2. Initiate Real Payment Gateway Session with Provider API
 */
export async function createRealGatewaySession(
  req: GatewaySessionRequest,
  config: PaymentGatewayConfig
): Promise<GatewaySessionResponse> {
  const provider = config.active_provider || "SSLCOMMERZ";
  const credCheck = validateGatewayCredentials(provider, config);

  if (!credCheck.isValid) {
    return {
      success: false,
      status: "FAILED",
      provider,
      error: credCheck.error,
    };
  }

  try {
    // -------------------------------------------------------------
    // Provider A: SSLCOMMERZ
    // -------------------------------------------------------------
    if (provider === "SSLCOMMERZ") {
      const endpoint = `${sslCommerzAccount(config)!.origin}/gwprocess/v4/api.php`;

      const formData = new URLSearchParams();
      formData.append("store_id", config.sslcommerz.store_id.trim());
      formData.append("store_passwd", config.sslcommerz.store_passwd.trim());
      formData.append("total_amount", req.amount.toFixed(2));
      formData.append("currency", req.currency || "BDT");
      formData.append("tran_id", req.tran_id);
      formData.append("success_url", req.success_url);
      formData.append("fail_url", req.fail_url);
      formData.append("cancel_url", req.cancel_url);
      if (req.ipn_url) formData.append("ipn_url", req.ipn_url);

      // Customer Details
      formData.append("cus_name", req.cus_name || "সম্মানিত অভিভাবক/দাতা");
      formData.append("cus_email", req.cus_email || "madrasa_pay@example.com");
      formData.append("cus_phone", req.cus_phone || "01700000000");
      formData.append("cus_add1", req.cus_add1 || "ঢাকা, বাংলাদেশ");
      formData.append("cus_city", req.cus_city || "ঢাকা");
      formData.append("cus_postcode", req.cus_postcode || "1216");
      formData.append("cus_country", "Bangladesh");

      // Product Details
      formData.append("product_name", req.product_name || "Madrasa Fee / Donation");
      formData.append("product_category", req.product_category || "Education");
      formData.append("product_profile", "general");
      formData.append("shipping_method", "NO");
      formData.append("num_of_item", "1");

      // Custom parameters to pass context
      if (req.custom_data) {
        formData.append("value_a", JSON.stringify(req.custom_data).slice(0, 250));
      }

      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: formData.toString(),
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        cache: "no-store",
      });

      if (!res.ok) {
        return {
          success: false,
          status: "FAILED",
          provider,
          error: `SSLCommerz সার্ভার সংযোগে ত্রুটি (${res.status}: ${res.statusText})। দয়া করে ক্রেডেনশিয়ালস যাচাই করুন।`,
        };
      }

      const data = await res.json().catch(() => null);

      if (!data) {
        return {
          success: false,
          status: "FAILED",
          provider,
          error: "SSLCommerz থেকে অবৈধ বা খালি রেসপন্স এসেছে।",
        };
      }

      if (data.status === "SUCCESS" && data.GatewayPageURL) {
        return {
          success: true,
          status: "SUCCESS",
          gateway_url: data.GatewayPageURL,
          session_key: data.sessionkey,
          redirect_url: data.GatewayPageURL,
          provider,
          raw_response: data,
        };
      } else {
        const errorReason =
          data.failedreason ||
          data.message ||
          "SSLCommerz সেশন তৈরিতে ব্যর্থ হয়েছে। স্টোর আইডি অথবা পাসওয়ার্ড ভুল হতে পারে।";
        return {
          success: false,
          status: "FAILED",
          provider,
          error: `SSLCommerz এরর: ${errorReason}`,
          raw_response: data,
        };
      }
    }

    // -------------------------------------------------------------
    // Provider B: bKash Direct Checkout (Tokenized API)
    // -------------------------------------------------------------
    if (provider === "BKASH_CHECKOUT") {
      const isLive = config.environment === "LIVE" && config.bkash.is_live;
      const baseUrl = isLive
        ? "https://tokenized.pay.bka.sh/v1.2.0-beta"
        : "https://tokenized.sandbox.bka.sh/v1.2.0-beta";

      // Step 1: Grant Token
      const tokenRes = await fetch(`${baseUrl}/tokenized/checkout/token/grant`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          username: config.bkash.username.trim(),
          password: config.bkash.password.trim(),
        },
        body: JSON.stringify({
          app_key: config.bkash.app_key.trim(),
          app_secret: config.bkash.app_secret.trim(),
        }),
        cache: "no-store",
      });

      const tokenData = await tokenRes.json().catch(() => null);

      if (!tokenRes.ok || !tokenData?.id_token) {
        return {
          success: false,
          status: "FAILED",
          provider,
          error: `বিকাশ অথেন্টিকেশন ব্যর্থ: ${tokenData?.statusMessage || "বিকাশ অ্যাপ কী বা সিক্রেট সঠিক নয়।"}`
        };
      }

      const idToken = tokenData.id_token;

      // Step 2: Create Payment
      const createRes = await fetch(`${baseUrl}/tokenized/checkout/create`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: idToken,
          "X-APP-Key": config.bkash.app_key.trim(),
        },
        body: JSON.stringify({
          mode: "0011",
          payerReference: req.cus_phone || "01700000000",
          callbackURL: req.success_url,
          amount: req.amount.toFixed(2),
          currency: "BDT",
          intent: "sale",
          merchantInvoiceNumber: req.tran_id,
        }),
        cache: "no-store",
      });

      const createData = await createRes.json().catch(() => null);

      if (createData?.bkashURL) {
        return {
          success: true,
          status: "SUCCESS",
          gateway_url: createData.bkashURL,
          session_key: createData.paymentID,
          redirect_url: createData.bkashURL,
          provider,
          raw_response: createData,
        };
      } else {
        return {
          success: false,
          status: "FAILED",
          provider,
          error: `বিকাশ পেমেন্ট ক্রিয়েশন এরর: ${createData?.statusMessage || "পেমেন্ট ইউআরএল পাওয়া যায়নি।"}`,
          raw_response: createData,
        };
      }
    }

    // -------------------------------------------------------------
    // Provider C: AamarPay
    // -------------------------------------------------------------
    if (provider === "AAMARPAY") {
      const isLive = config.environment === "LIVE" && config.aamarpay.is_live;
      const endpoint = isLive
        ? "https://secure.aamarpay.com/jsonpost.php"
        : "https://sandbox.aamarpay.com/jsonpost.php";

      const payload = {
        store_id: config.aamarpay.store_id.trim(),
        signature_key: config.aamarpay.signature_key.trim(),
        tran_id: req.tran_id,
        amount: req.amount.toFixed(2),
        currency: "BDT",
        desc: req.product_name || "Madrasa Payment",
        cus_name: req.cus_name,
        cus_email: req.cus_email || "test@example.com",
        cus_phone: req.cus_phone,
        cus_add1: "Dhaka",
        cus_city: "Dhaka",
        cus_country: "Bangladesh",
        success_url: req.success_url,
        fail_url: req.fail_url,
        cancel_url: req.cancel_url,
        type: "json",
      };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        cache: "no-store",
      });

      const data = await res.json().catch(() => null);
      if (data?.result === "true" && data?.payment_url) {
        return {
          success: true,
          status: "SUCCESS",
          gateway_url: data.payment_url,
          redirect_url: data.payment_url,
          provider,
          raw_response: data,
        };
      } else {
        return {
          success: false,
          status: "FAILED",
          provider,
          error: `AamarPay এরর: ${data?.status || "সেশন তৈরি করতে পারেনি। ক্রেডেনশিয়ালস পরীক্ষা করুন।"}`,
          raw_response: data,
        };
      }
    }

    // -------------------------------------------------------------
    // Provider D: ShurjoPay (Bangladesh Bank PSO Approved)
    // -------------------------------------------------------------
    if (provider === "SHURJOPAY") {
      const isLive = config.environment === "LIVE" && config.shurjopay?.is_live;
      const baseUrl = isLive
        ? "https://engine.shurjopayment.com/api"
        : "https://sandbox.shurjopayment.com/api";

      // Step 1: Obtain Token
      const tokenRes = await fetch(`${baseUrl}/get_token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: config.shurjopay.merchant_username.trim(),
          password: config.shurjopay.merchant_password.trim(),
        }),
        cache: "no-store",
      });

      const tokenData = await tokenRes.json().catch(() => null);

      if (!tokenRes.ok || !tokenData?.token) {
        return {
          success: false,
          status: "FAILED",
          provider,
          error: `ShurjoPay অথেন্টিকেশন ব্যর্থ: ${tokenData?.message || "মার্চেন্ট ইউজারনেম বা পাসওয়ার্ড সঠিক নয়।"}`
        };
      }

      // Step 2: Initiate Payment Session
      const payRes = await fetch(`${baseUrl}/secret-pay`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenData.token}`,
        },
        body: JSON.stringify({
          prefix: config.shurjopay.merchant_prefix?.trim() || "MDR",
          token: tokenData.token,
          return_url: req.success_url,
          cancel_url: req.cancel_url,
          store_id: tokenData.store_id || "1",
          amount: req.amount.toFixed(2),
          order_id: req.tran_id,
          currency: "BDT",
          customer_name: req.cus_name || "সম্মানিত অভিভাবক",
          customer_address: req.cus_add1 || "ঢাকা",
          customer_email: req.cus_email || "guardian@madrasa.edu",
          customer_phone: req.cus_phone || "01700000000",
          customer_city: req.cus_city || "ঢাকা",
          customer_post_code: req.cus_postcode || "1216",
          client_ip: "127.0.0.1",
        }),
        cache: "no-store",
      });

      const payData = await payRes.json().catch(() => null);

      if (payData?.checkout_url) {
        return {
          success: true,
          status: "SUCCESS",
          gateway_url: payData.checkout_url,
          session_key: payData.sp_order_id || req.tran_id,
          redirect_url: payData.checkout_url,
          provider,
          raw_response: payData,
        };
      } else {
        return {
          success: false,
          status: "FAILED",
          provider,
          error: `ShurjoPay সেশন তৈরিতে ব্যর্থ: ${payData?.message || "চেকআউট ইউআরএল পাওয়া যায়নি।"}`,
          raw_response: payData,
        };
      }
    }

    // -------------------------------------------------------------
    // Provider E: Direct Islami Bank (IBBL & CellFin Direct)
    // -------------------------------------------------------------
    if (provider === "DIRECT_ISLAMI_BANK") {
      const { account_number, account_name, branch_name } = config.islami_bank || {};
      if (!account_number || account_number.trim() === "") {
        return {
          success: false,
          status: "FAILED",
          provider,
          error: "ইসলামী ব্যাংক হিসাব নম্বর প্রদান করা হয়নি।",
        };
      }

      // Direct Bank/CellFin generates direct instruction session
      return {
        success: true,
        status: "SUCCESS",
        gateway_url: req.success_url || "/portal/fees",
        session_key: `IBBL-${req.tran_id}`,
        redirect_url: req.success_url || "/portal/fees",
        provider,
        raw_response: {
          mode: "MANUAL_BANK_TRANSFER",
          bank: "Islami Bank Bangladesh PLC",
          account_name,
          account_number,
          branch_name,
          tran_id: req.tran_id,
        },
      };
    }

    // Default Fallback
    return {
      success: false,
      status: "FAILED",
      provider,
      error: `অসমর্থিত গেটওয়ে প্রোভাইডার: ${provider}`,
    };
  } catch (err: any) {
    console.error("Gateway API Network Error:", err);
    return {
      success: false,
      status: "FAILED",
      provider,
      error: `পেমেন্ট গেটওয়ে সার্ভারের সাথে সংযোগ বিচ্ছিন্ন: ${err.message || "নেটওয়ার্ক টাইমআউট বা হোস্ট ত্রুটি।"}`,
    };
  }
}

/**
 * 3. Validate Transaction with SSLCommerz Validator API
 */
export async function validateSSLCommerzTransaction(
  val_id: string,
  config: PaymentGatewayConfig,
): Promise<GatewayValidationResponse> {
  const failure = (unavailable = false, error_message?: string): GatewayValidationResponse => ({
    is_valid: false,
    status: "FAILED",
    tran_id: "",
    amount: 0,
    unavailable,
    error_message,
  });
  const account = sslCommerzAccount(config);
  const trimmedValId = typeof val_id === "string" ? val_id.trim() : "";
  if (!account || !trimmedValId) return failure(false, "SSLCommerz কনফিগারেশন বা ভ্যালিডেশন আইডি অনুপস্থিত।");
  try {
    const query = new URLSearchParams({
      val_id: trimmedValId,
      store_id: config.sslcommerz.store_id.trim(),
      store_passwd: config.sslcommerz.store_passwd.trim(),
      format: "json",
    });
    // The query contains merchant credentials. Never follow redirects, log the URL
    // or return a transport exception to a browser/IPN client.
    const res = await fetch(`${account.origin}/validator/api/validationserverAPI.php?${query}`, {
      method: "GET",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      return failure(
        res.status >= 500 || res.status === 429 || res.status === 408,
        `SSLCommerz ভ্যালিডেটর HTTP ত্রুটি (${res.status})।`,
      );
    }
    const data = await res.json();
    const rawStatus = String(data?.status || "").trim().toUpperCase();
    const tranId = typeof data?.tran_id === "string" ? data.tran_id.trim() : "";
    const returnedValId = typeof data?.val_id === "string" ? data.val_id.trim() : "";
    const currency = String(data?.currency || data?.currency_type || "").trim().toUpperCase();
    const poisha = bdtPoisha(data?.amount);
    if (
      !data ||
      !["VALID", "VALIDATED"].includes(rawStatus) ||
      !tranId ||
      returnedValId !== trimmedValId ||
      currency !== "BDT" ||
      poisha === null ||
      poisha === 0
    ) {
      const gwMsg =
        typeof data?.error === "string" && data.error.trim()
          ? data.error.trim()
          : typeof data?.failedreason === "string" && data.failedreason.trim()
          ? data.failedreason.trim()
          : rawStatus
          ? `গেটওয়ে স্ট্যাটাস: ${rawStatus}`
          : "অবৈধ গেটওয়ে রেসপন্স";
      return failure(false, gwMsg);
    }
    return {
      is_valid: true,
      status: "VALID",
      tran_id: tranId,
      val_id: returnedValId,
      amount: poisha / 100,
      bank_tran_id: typeof data.bank_tran_id === "string" ? data.bank_tran_id.trim() || undefined : undefined,
      currency,
    };
  } catch {
    return failure(true, "SSLCommerz ভ্যালিডেশন সার্ভারে সংযোগ করা যায়নি।");
  }
}

/**
 * 4. Query SSLCommerz Merchant Transaction API by merchant tran_id
 * Used by authorized admin recovery when val_id was never captured (e.g. missed IPN/callback)
 * or when the operator supplies an SSLCommerz invoice / bank_tran_id instead of val_id.
 */
export async function lookupSSLCommerzTransactionByTranId(
  tran_id: string,
  config: PaymentGatewayConfig,
  expectedAmount?: number,
  hintRef?: string,
): Promise<GatewayValidationResponse> {
  const failure = (unavailable = false, error_message?: string): GatewayValidationResponse => ({
    is_valid: false,
    status: "FAILED",
    tran_id: "",
    amount: 0,
    unavailable,
    error_message,
  });
  const account = sslCommerzAccount(config);
  const trimmedTranId = typeof tran_id === "string" ? tran_id.trim() : "";
  if (!account || !trimmedTranId) {
    return failure(false, "SSLCommerz কনফিগারেশন বা ট্রানজেকশন আইডি অনুপস্থিত।");
  }
  try {
    const query = new URLSearchParams({
      tran_id: trimmedTranId,
      store_id: config.sslcommerz.store_id.trim(),
      store_passwd: config.sslcommerz.store_passwd.trim(),
      format: "json",
    });
    const res = await fetch(`${account.origin}/validator/api/merchantTransIDvalidationAPI.php?${query}`, {
      method: "GET",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      return failure(
        res.status >= 500 || res.status === 429 || res.status === 408,
        `SSLCommerz ট্রানজেকশন কুয়েরি HTTP ত্রুটি (${res.status})।`,
      );
    }
    const data = await res.json();
    const elements: any[] = Array.isArray(data?.element) ? data.element : [];
    if (elements.length === 0) {
      const apiStatus = typeof data?.APIConnect === "string" ? data.APIConnect : "";
      return failure(
        false,
        `SSLCommerz গেটওয়েতে এই ট্রানজেকশনটি (${trimmedTranId}) পাওয়া যায়নি${apiStatus ? ` (${apiStatus})` : ""}।`,
      );
    }
    const expectedPoisha = expectedAmount !== undefined ? bdtPoisha(expectedAmount) : null;
    const validMatches = elements.filter((el) => {
      const status = String(el?.status || "").trim().toUpperCase();
      const elTranId = String(el?.tran_id || "").trim();
      const elValId = String(el?.val_id || "").trim();
      const currency = String(el?.currency || el?.currency_type || "").trim().toUpperCase();
      const poisha = bdtPoisha(el?.amount);
      if (!["VALID", "VALIDATED"].includes(status)) return false;
      if (elTranId !== trimmedTranId || !elValId || currency !== "BDT" || poisha === null || poisha <= 0)
        return false;
      if (expectedPoisha !== null && poisha !== expectedPoisha) return false;
      return true;
    });
    if (validMatches.length === 0) {
      const statuses = Array.from(
        new Set(elements.map((el) => String(el?.status || "UNKNOWN").trim().toUpperCase())),
      ).join(", ");
      return failure(
        false,
        `SSLCommerz গেটওয়েতে এই ট্রানজেকশনটির কোনো বৈধ সফল পেমেন্ট পাওয়া যায়নি (গেটওয়ে স্ট্যাটাস: ${statuses})।`,
      );
    }
    const trimmedHint = typeof hintRef === "string" ? hintRef.trim() : "";
    let chosen =
      (trimmedHint
        ? validMatches.find(
            (el) =>
              String(el?.val_id || "").trim() === trimmedHint ||
              String(el?.bank_tran_id || "").trim() === trimmedHint,
          )
        : undefined) ?? (validMatches.length === 1 ? validMatches[0] : undefined);
    if (!chosen) {
      return failure(
        false,
        "গেটওয়েতে একাধিক বৈধ রেকর্ড পাওয়া গেছে; সঠিক val_id বা bank_tran_id দিন।",
      );
    }
    const poisha = bdtPoisha(chosen.amount)!;
    return {
      is_valid: true,
      status: "VALID",
      tran_id: String(chosen.tran_id).trim(),
      val_id: String(chosen.val_id).trim(),
      amount: poisha / 100,
      bank_tran_id:
        typeof chosen.bank_tran_id === "string" ? chosen.bank_tran_id.trim() || undefined : undefined,
      currency: String(chosen.currency || chosen.currency_type || "BDT").trim().toUpperCase(),
    };
  } catch {
    return failure(true, "SSLCommerz ট্রানজেকশন কুয়েরি সার্ভারে সংযোগ করা যায়নি।");
  }
}
