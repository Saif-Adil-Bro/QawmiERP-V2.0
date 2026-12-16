export type SMSProvider =
  | "mram"
  | "greenweb"
  | "bulksmsbd"
  | "alphasms"
  | "elitbuzz"
  | "custom";

export interface SMSGatewayConfig {
  provider: SMSProvider;
  isEnabled: boolean;
  apiKey: string;
  senderId: string;
  apiEndpoint: string;
  httpMethod: "GET" | "POST_JSON" | "POST_FORM";
  unicode: boolean;
  
  // Specific Provider Parameters
  smsLabel?: "transactional" | "promotional";
  
  // Custom API field mappings
  apiKeyParamName?: string;
  phoneParamName?: string;
  messageParamName?: string;
  senderIdParamName?: string;
  extraParams?: Record<string, string>;
  customHeaders?: Record<string, string>;
  customBodyTemplate?: string;
  
  // Metadata & Diagnostics
  hasApiKey?: boolean;
  apiKeyMasked?: string;
  lastTestedAt?: string;
  lastTestStatus?: "success" | "failed";
  lastTestResponse?: string;
  cachedBalance?: string;
  balanceUpdatedAt?: string;
}

export interface SMSProviderPreset {
  id: SMSProvider;
  name: string;
  nameBangla: string;
  website: string;
  defaultEndpoint: string;
  defaultMethod: "GET" | "POST_JSON" | "POST_FORM";
  defaultSenderId: string;
  balanceEndpoint?: string;
  description: string;
  documentationUrl?: string;
}

export const MRAM_ERROR_CODES: Record<string, string> = {
  "1002": "Sender Id/Masking পাওয়া যায়নি (অনুমোদিত সেন্ডার আইডি ব্যবহার করুন)",
  "1003": "API Key পাওয়া যায়নি বা ভুল প্রদান করা হয়েছে",
  "1004": "স্প্যাম হিসেবে চিহ্নিত হয়েছে (SPAM SMS)",
  "1005": "সার্ভার ইন্টারনাল এরর (Internal Server Error)",
  "1006": "ব্যালেন্সের মেয়াদ পাওয়া যায়নি (Balance Validity Not Found)",
  "1007": "ব্যালেন্সের মেয়াদ শেষ হয়েছে (Balance Validity Expired)",
  "1008": "পর্যাপ্ত ব্যালেন্স নেই (Insufficient SMS Balance)",
  "1009": "অ্যাকাউন্ট নিষ্ক্রিয় (Inactive Account)",
  "1010": "সর্বোচ্চ লিমিট অতিক্রম করেছে (Max Limit Exceeded)",
  "1011": "মোবাইল নম্বরটি সঠিক নয় (Invalid Mobile Number)",
  "1012": "নম্বরটি ব্লক লিস্টে আছে (Number Blacklisted)",
  "1013": "ব্যালেন্সের মেয়াদ শেষ বা অপ্রাপ্য (Balance Validity Not Available)",
  "1014": "টেমপ্লেট ম্যাচ করেনি / অভ্যন্তরীণ এরর (No Matching Template)",
  "1015": "মেসেজের কন্টেন্ট ভ্যালিডেশন ব্যর্থ (SMS Content Validation Fails)",
  "1016": "আইপি অ্যাড্রেস বা সার্ভার অনুমোদিত নয় (IP Address Not Allowed - Mram প্যানেলে আপনার সার্ভার IP অনুমতি দিন)",
  "1017": "শিডিউল সময় সঠিক নয় (Invalid Schedule Date/Time)",
  "1018": "অ্যাকাউন্ট ডিজেবল করা হয়েছে (Account Disabled)",
};

export const SMS_PROVIDER_PRESETS: SMSProviderPreset[] = [
  {
    id: "mram",
    name: "Mram SMS (sms.mram.com.bd)",
    nameBangla: "এমরাম এসএমএস (Mram SMS)",
    website: "https://mram.com.bd",
    defaultEndpoint: "https://sms.mram.com.bd/smsapi",
    defaultMethod: "GET",
    defaultSenderId: "",
    balanceEndpoint: "https://sms.mram.com.bd/miscapi/{apiKey}/getBalance",
    description: "জনপ্রিয় ও নির্ভরযোগ্য বাংলাদেশি এসএমএস গেটওয়ে (মাস্কিং ও নন-মাস্কিং)।",
    documentationUrl: "https://mram.com.bd/api-doc",
  },
  {
    id: "greenweb",
    name: "Greenweb SMS (greenweb.com.bd)",
    nameBangla: "গ্রিনওয়েব এসএমএস (Greenweb)",
    website: "https://greenweb.com.bd",
    defaultEndpoint: "https://api.greenweb.com.bd/api.php",
    defaultMethod: "GET",
    defaultSenderId: "",
    balanceEndpoint: "https://api.greenweb.com.bd/greb/api/balance.php",
    description: "সবচেয়ে জনপ্রিয় দ্রুতগতির এসএমএস এপিআই গেটওয়ে।",
    documentationUrl: "https://greenweb.com.bd/sms-api",
  },
  {
    id: "bulksmsbd",
    name: "BulkSMS BD (bulksmsbd.net)",
    nameBangla: "বাল্ক এসএমএস বিডি (BulkSMS BD)",
    website: "https://bulksmsbd.net",
    defaultEndpoint: "https://bulksmsbd.net/api/smsapi",
    defaultMethod: "GET",
    defaultSenderId: "",
    balanceEndpoint: "https://bulksmsbd.net/api/getBalanceApi",
    description: "দ্রুত ডেলিভারি ও রিয়েল-টাইম ব্যালেন্স ট্র্যাকিং যুক্ত এপিআই।",
    documentationUrl: "https://bulksmsbd.net/developers",
  },
  {
    id: "alphasms",
    name: "Alpha SMS / SMS4BD (alpha.net.bd)",
    nameBangla: "আলফা এসএমএস (Alpha SMS)",
    website: "https://alpha.net.bd",
    defaultEndpoint: "https://api.sms4bd.net/api/v1/send",
    defaultMethod: "POST_JSON",
    defaultSenderId: "",
    description: "আলফা নেটওয়ার্কের সুরক্ষিত এসএমএস প্ল্যাটফর্ম।",
  },
  {
    id: "elitbuzz",
    name: "ElitBuzz / Diana Host (elitbuzz-bd.com)",
    nameBangla: "এলিটবাজ এসএমএস (ElitBuzz)",
    website: "https://elitbuzz-bd.com",
    defaultEndpoint: "https://msg.elitbuzz-bd.com/smsapi",
    defaultMethod: "GET",
    defaultSenderId: "",
    description: "টেলিকম অনুমোদিত শক্তিশালী বাল্ক এসএমএস গেটওয়ে।",
  },
  {
    id: "custom",
    name: "Custom REST / HTTP SMS API",
    nameBangla: "কাস্টম এসএমএস এপিআই (Custom API)",
    website: "",
    defaultEndpoint: "https://your-sms-gateway.com/api/send",
    defaultMethod: "GET",
    defaultSenderId: "",
    description: "যেকোনো দেশি/বিদেশি এসএমএস সার্ভারের GET বা POST API এন্ডপয়েন্ট লিঙ্ক করুন।",
  },
];

export const DEFAULT_SMS_GATEWAY_CONFIG: SMSGatewayConfig = {
  provider: "mram",
  isEnabled: false,
  apiKey: "",
  senderId: "",
  apiEndpoint: "https://sms.mram.com.bd/smsapi",
  httpMethod: "GET",
  unicode: true,
  smsLabel: "transactional",
  apiKeyParamName: "api_key",
  phoneParamName: "contacts",
  messageParamName: "msg",
  senderIdParamName: "senderid",
};

/**
 * Standardize Bangladeshi phone number to either 01XXXXXXXXX or 8801XXXXXXXXX
 */
export function normalizePhoneNumber(rawPhone: string, withCountryCode = false): string {
  if (!rawPhone) return "";
  
  // Convert any Bengali digits to English
  const bengaliDigits = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
  let phone = String(rawPhone).trim();
  for (let i = 0; i < 10; i++) {
    phone = phone.replaceAll(bengaliDigits[i], String(i));
  }

  // Remove non-digit characters
  phone = phone.replace(/\D/g, "");

  // If starts with 880, extract 11 digit local
  if (phone.startsWith("880") && phone.length >= 13) {
    phone = phone.substring(2); // starts with 0
  } else if (phone.length === 10 && phone.startsWith("1")) {
    phone = "0" + phone;
  }

  if (withCountryCode) {
    if (phone.startsWith("0")) {
      return "88" + phone;
    }
    return phone.startsWith("88") ? phone : "880" + phone;
  }

  return phone;
}

/** A 200 may contain a provider rejection (e.g. MRAM 1007 or BulkSMSBD 10xx).
 * For clinical alerts require a positive submission receipt, not just an HTTP success. */
export function hasSmsReceipt(body: string): boolean {
  const text = body.trim();
  if (!text || MRAM_ERROR_CODES[text]) return false;
  try {
    const obj = JSON.parse(text);
    if (obj && typeof obj === 'object') {
      if (obj.error || obj.success === false || /fail|reject|error|invalid|denied/i.test(String(obj.status))) return false;
      if (obj.response_code != null) return String(obj.response_code) === '202';
      return obj.success === true || !!obj.message_id || !!obj.sid || /^(ok|success|accepted|queued|sent)$/i.test(String(obj.status));
    }
  } catch { /* plain-text receipts */ }
  return !/error|invalid|fail|reject|denied|insufficient|unsuccessful/i.test(text) && (/^(ok\b|success\b|sms submitted\b|accepted\b|queued\b|1001$)/i.test(text) || /^\d{6,}$/.test(text));
}

export function maskSMSApiKey(apiKey?: string | null): string {
  const clean = String(apiKey || "").trim();
  if (!clean) return "";
  if (clean.length <= 4) return "****";
  return `****${clean.slice(-4)}`;
}

/**
 * Strips plaintext secrets and custom headers before returning gateway config
 * to any client component, RSC prop, or server-action response.
 */
export function sanitizeSMSGatewayConfigForClient(
  config?: Partial<SMSGatewayConfig> | null
): SMSGatewayConfig {
  const merged: SMSGatewayConfig = {
    ...DEFAULT_SMS_GATEWAY_CONFIG,
    ...(config || {}),
  };
  const rawKey = String(merged.apiKey || "").trim();
  const hasKey = Boolean(rawKey || merged.hasApiKey);
  const { customHeaders: _droppedHeaders, ...safeRest } = merged;
  return {
    ...safeRest,
    apiKey: "",
    hasApiKey: hasKey,
    apiKeyMasked: rawKey ? maskSMSApiKey(rawKey) : hasKey ? merged.apiKeyMasked || "****" : "",
  };
}

export function isSMSGatewayConfigured(config?: Partial<SMSGatewayConfig> | null): boolean {
  if (!config || !config.isEnabled) return false;
  const endpoint = String(config.apiEndpoint || "").trim();
  if (!endpoint) return false;
  const hasKey = Boolean(String(config.apiKey || "").trim() || config.hasApiKey);
  if (config.provider === "custom") return true;
  return hasKey;
}

const PRESET_ALLOWED_HOSTS: Partial<Record<SMSProvider, string[]>> = {
  mram: ["sms.mram.com.bd"],
  greenweb: ["api.greenweb.com.bd"],
  bulksmsbd: ["bulksmsbd.net"],
  alphasms: ["api.sms4bd.net"],
  elitbuzz: ["msg.elitbuzz-bd.com"],
};

function isPrivateOrReservedIpv4Text(host: string): boolean {
  // Reject integer/hex/octal shorthand IPv4 notations (e.g. 2130706433, 0x7f000001, 0177.0.0.1)
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true;
  const rawParts = host.split(".");
  if (rawParts.length === 4 && rawParts.every((p) => /^(0x[0-9a-f]+|\d+)$/i.test(p))) {
    if (rawParts.some((p) => /^0\d+/.test(p) || /^0x/i.test(p))) return true;
    const parts = rawParts.map((p) => Number(p));
    if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

function isPrivateOrReservedIpv6Text(host: string): boolean {
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (!normalized.includes(":")) return false;
  if (normalized === "::" || normalized === "::1") return true;
  if (normalized.startsWith("::ffff:")) {
    const v4Part = normalized.slice(7);
    return isPrivateOrReservedIpv4Text(v4Part) || /^[0-9a-f]{1,4}:[0-9a-f]{1,4}$/i.test(v4Part);
  }
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
  if (/^fe[89ab][0-9a-f]?(:|$)/i.test(normalized)) return true;
  return false;
}

/**
 * Validates SMS gateway endpoint URLs against SSRF vectors (HTTPS-only, blocks
 * loopback/private/link-local/metadata hosts & IPs, rejects URL credentials,
 * and binds preset providers to their official hostnames).
 */
export function validateSMSGatewayUrl(
  rawUrl: string,
  options?: { provider?: SMSProvider }
): { valid: true; url: URL } | { valid: false; error: string } {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    return { valid: false, error: "এপিআই এন্ডপয়েন্ট ইউআরএল দেওয়া হয়নি।" };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: "অবৈধ SMS গেটওয়ে URL ফরম্যাট।" };
  }

  if (parsed.protocol.toLowerCase() !== "https:") {
    return { valid: false, error: "নিরাপত্তার জন্য শুধুমাত্র HTTPS URL অনুমোদিত।" };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: "URL-এ ইউজারনেম বা পাসওয়ার্ড যুক্ত করা অনুমোদিত নয়।" };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname === "metadata" ||
    hostname === "metadata.google.internal" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    !hostname.includes(".")
  ) {
    return { valid: false, error: "লোকালহোস্ট বা অভ্যন্তরীণ ঠিকানা অনুমোদিত নয় (SSRF সুরক্ষা)।" };
  }

  if (isPrivateOrReservedIpv4Text(hostname) || isPrivateOrReservedIpv6Text(hostname)) {
    return { valid: false, error: "প্রাইভেট বা লুপব্যাক IP ঠিকানা অনুমোদিত নয় (SSRF সুরক্ষা)।" };
  }

  const provider = options?.provider;
  if (provider && provider !== "custom") {
    const allowedHosts = PRESET_ALLOWED_HOSTS[provider];
    if (allowedHosts && !allowedHosts.includes(hostname)) {
      return {
        valid: false,
        error: `নির্বাচিত প্রোভাইডারের (${provider}) জন্য শুধুমাত্র অফিসিয়াল ডোমেইন (${allowedHosts.join(", ")}) অনুমোদিত।`,
      };
    }
  }

  return { valid: true, url: parsed };
}

function parseProviderResponse(
  provider: SMSProvider,
  resOk: boolean,
  rawBody: string
): { success: boolean; error?: string } {
  const bodyText = String(rawBody || "").trim();
  if (!resOk) {
    return { success: false, error: bodyText || "গেটওয়ে HTTP ত্রুটি ফেরত দিয়েছে।" };
  }
  if (!bodyText) {
    return { success: false, error: "গেটওয়ে খালি রেসপন্স দিয়েছে।" };
  }

  if (provider === "mram" || provider === "elitbuzz") {
    const exactCode = MRAM_ERROR_CODES[bodyText];
    const numericOnly = /^\d{4}$/.test(bodyText) ? bodyText : "";
    if (exactCode) {
      return { success: false, error: exactCode };
    }
    if (numericOnly && Number(numericOnly) >= 1002 && Number(numericOnly) <= 1099) {
      return { success: false, error: `গেটওয়ে ত্রুটি কোড: ${numericOnly}` };
    }
    const lower = bodyText.toLowerCase();
    if (
      lower.includes("invalid") ||
      lower.includes("error") ||
      lower.includes("failed") ||
      lower.includes("not allowed") ||
      lower.includes("insufficient")
    ) {
      return { success: false, error: bodyText };
    }
    const positive =
      lower.includes("sms submitted") ||
      lower.includes("success") ||
      bodyText === "1001" ||
      /^\d{6,}$/.test(bodyText) ||
      hasSmsReceipt(bodyText);
    return positive
      ? { success: true }
      : { success: false, error: `অজানা গেটওয়ে রেসপন্স: ${bodyText.slice(0, 150)}` };
  }

  if (provider === "greenweb") {
    const lower = bodyText.toLowerCase();
    if (
      lower.includes("error") ||
      lower.includes("invalid") ||
      lower.includes("insufficient") ||
      lower.includes("failed") ||
      lower.includes("not allowed")
    ) {
      return { success: false, error: bodyText };
    }
    const positive =
      /^ok\s*:/i.test(bodyText) ||
      lower.includes("sms sent successfully") ||
      hasSmsReceipt(bodyText);
    return positive
      ? { success: true }
      : { success: false, error: `Greenweb রেসপন্স অস্পষ্ট বা ব্যর্থ: ${bodyText.slice(0, 150)}` };
  }

  if (provider === "bulksmsbd") {
    try {
      const obj = JSON.parse(bodyText);
      if (obj && typeof obj === "object") {
        if (obj.response_code !== undefined && obj.response_code !== null) {
          const codeStr = String(obj.response_code).trim();
          if (codeStr === "202") {
            return { success: true };
          }
          const msg = obj.error_message || obj.message || MRAM_ERROR_CODES[codeStr] || `BulkSMSBD ত্রুটি কোড: ${codeStr}`;
          return { success: false, error: String(msg) };
        }
        if (obj.error || obj.success === false) {
          return { success: false, error: String(obj.error_message || obj.message || obj.error || bodyText) };
        }
      }
    } catch {
      // Plain text fallback below
    }
    if (MRAM_ERROR_CODES[bodyText] || (/^10\d{2}$/.test(bodyText) && bodyText !== "1001")) {
      return { success: false, error: MRAM_ERROR_CODES[bodyText] || `BulkSMSBD ত্রুটি কোড: ${bodyText}` };
    }
    return hasSmsReceipt(bodyText)
      ? { success: true }
      : { success: false, error: `BulkSMSBD রেসপন্স ব্যর্থ: ${bodyText.slice(0, 150)}` };
  }

  if (provider === "alphasms") {
    try {
      const obj = JSON.parse(bodyText);
      if (obj && typeof obj === "object") {
        // Alpha SMS / SMS4BD returns { error: 0, msg: "Request successfully submitted" } on success
        if (obj.error !== undefined && obj.error !== null) {
          const errNum = Number(obj.error);
          if (errNum === 0 && !/fail|reject|invalid|denied/i.test(String(obj.status || ""))) {
            return { success: true };
          }
          return {
            success: false,
            error: String(obj.msg || obj.message || `Alpha SMS ত্রুটি কোড: ${obj.error}`),
          };
        }
        if (obj.success === false || /fail|reject|error|invalid|denied/i.test(String(obj.status || ""))) {
          return { success: false, error: String(obj.msg || obj.message || bodyText) };
        }
        if (obj.success === true || /^(ok|success|accepted|queued|sent)$/i.test(String(obj.status || ""))) {
          return { success: true };
        }
      }
    } catch {
      // Non-JSON response
    }
    return hasSmsReceipt(bodyText)
      ? { success: true }
      : { success: false, error: `Alpha SMS রেসপন্স ব্যর্থ: ${bodyText.slice(0, 150)}` };
  }

  // Custom provider: reject documented rejection codes & JSON/text error payloads on HTTP 200
  if (MRAM_ERROR_CODES[bodyText] || (/^10\d{2}$/.test(bodyText) && bodyText !== "1001")) {
    return { success: false, error: MRAM_ERROR_CODES[bodyText] || `গেটওয়ে ত্রুটি কোড: ${bodyText}` };
  }
  try {
    const obj = JSON.parse(bodyText);
    if (obj && typeof obj === "object") {
      if (obj.success === false) {
        return { success: false, error: String(obj.error || obj.message || obj.msg || bodyText) };
      }
      if (obj.error !== undefined && obj.error !== null && obj.error !== false && obj.error !== 0 && obj.error !== "0") {
        return { success: false, error: String(obj.message || obj.msg || obj.error) };
      }
      if (obj.response_code !== undefined && obj.response_code !== null) {
        const codeStr = String(obj.response_code).trim();
        if (!["200", "201", "202", "0"].includes(codeStr)) {
          return { success: false, error: String(obj.error_message || obj.message || `ত্রুটি কোড: ${codeStr}`) };
        }
      }
      if (/fail|reject|error|invalid|denied/i.test(String(obj.status || ""))) {
        return { success: false, error: String(obj.message || obj.msg || obj.status) };
      }
      return { success: true };
    }
  } catch {
    // Plain text response
  }
  if (/error|invalid|fail|reject|denied|insufficient|unsuccessful/i.test(bodyText)) {
    return { success: false, error: bodyText.slice(0, 150) };
  }
  return { success: true };
}

/**
 * Execute HTTP call to SMS Provider API
 */
export async function dispatchSMSGatewayRequest(
  config: SMSGatewayConfig,
  recipientPhone: string,
  messageText: string
): Promise<{ success: boolean; rawResponse: string; statusCode: number; error?: string }> {
  try {
    const rawDigits = normalizePhoneNumber(recipientPhone, false); // 01XXXXXXXXX
    const bdFullNumber = normalizePhoneNumber(recipientPhone, true); // 8801XXXXXXXXX

    const defaultPreset = SMS_PROVIDER_PRESETS.find((p) => p.id === config.provider);
    const rawEndpoint = String(
      config.apiEndpoint || (config.provider !== "custom" ? defaultPreset?.defaultEndpoint : "") || ""
    ).trim();

    const urlCheck = validateSMSGatewayUrl(rawEndpoint, { provider: config.provider });
    if (!urlCheck.valid) {
      return {
        success: false,
        rawResponse: urlCheck.error,
        statusCode: 400,
        error: urlCheck.error,
      };
    }

    // Provider Specific Handling
    if (config.provider === "mram") {
      const url = new URL(urlCheck.url.toString());
      url.searchParams.set("api_key", config.apiKey.trim());
      url.searchParams.set("type", config.unicode !== false ? "unicode" : "text");
      url.searchParams.set("contacts", bdFullNumber);
      if (config.senderId && config.senderId.trim()) {
        url.searchParams.set("senderid", config.senderId.trim());
      }
      url.searchParams.set("msg", messageText);
      url.searchParams.set("label", config.smsLabel || "transactional");

      const res = await fetch(url.toString(), {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(12000),
      });

      const bodyText = (await res.text()).trim();
      const parsed = parseProviderResponse("mram", res.ok, bodyText);
      return {
        success: parsed.success,
        rawResponse: bodyText,
        statusCode: res.status,
        error: parsed.error,
      };
    } else if (config.provider === "greenweb") {
      const url = new URL(urlCheck.url.toString());
      url.searchParams.set("token", config.apiKey);
      url.searchParams.set("to", bdFullNumber);
      url.searchParams.set("message", messageText);

      const res = await fetch(url.toString(), {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      const bodyText = (await res.text()).trim();
      const parsed = parseProviderResponse("greenweb", res.ok, bodyText);

      return {
        success: parsed.success,
        rawResponse: bodyText,
        statusCode: res.status,
        error: parsed.error,
      };
    } else if (config.provider === "bulksmsbd") {
      const url = new URL(urlCheck.url.toString());
      url.searchParams.set("api_key", config.apiKey);
      url.searchParams.set("type", config.unicode !== false ? "unicode" : "text");
      url.searchParams.set("number", rawDigits);
      if (config.senderId) {
        url.searchParams.set("senderid", config.senderId);
      }
      url.searchParams.set("message", messageText);

      const res = await fetch(url.toString(), {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      const bodyText = (await res.text()).trim();
      const parsed = parseProviderResponse("bulksmsbd", res.ok, bodyText);

      return {
        success: parsed.success,
        rawResponse: bodyText,
        statusCode: res.status,
        error: parsed.error,
      };
    } else if (config.provider === "alphasms") {
      const payload = {
        api_key: config.apiKey,
        sender_id: config.senderId,
        number: bdFullNumber,
        message: messageText,
      };

      const res = await fetch(urlCheck.url.toString(), {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });
      const bodyText = (await res.text()).trim();
      const parsed = parseProviderResponse("alphasms", res.ok, bodyText);

      return {
        success: parsed.success,
        rawResponse: bodyText,
        statusCode: res.status,
        error: parsed.error,
      };
    } else if (config.provider === "elitbuzz") {
      const url = new URL(urlCheck.url.toString());
      url.searchParams.set("api_key", config.apiKey);
      url.searchParams.set("type", config.unicode !== false ? "unicode" : "text");
      url.searchParams.set("contacts", bdFullNumber);
      if (config.senderId) {
        url.searchParams.set("senderid", config.senderId);
      }
      url.searchParams.set("msg", messageText);

      const res = await fetch(url.toString(), {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      const bodyText = (await res.text()).trim();
      const parsed = parseProviderResponse("elitbuzz", res.ok, bodyText);

      return {
        success: parsed.success,
        rawResponse: bodyText,
        statusCode: res.status,
        error: parsed.error,
      };
    } else {
      // Custom Generic API (validated HTTPS public URL, fixed safe headers only — no arbitrary headers)
      const apiKeyParam = config.apiKeyParamName || "api_key";
      const phoneParam = config.phoneParamName || "contacts";
      const msgParam = config.messageParamName || "msg";
      const senderIdParam = config.senderIdParamName || "senderid";

      if (config.httpMethod === "POST_JSON") {
        let bodyData: any = {
          [apiKeyParam]: config.apiKey,
          [phoneParam]: bdFullNumber,
          [msgParam]: messageText,
        };
        if (config.senderId) {
          bodyData[senderIdParam] = config.senderId;
        }
        if (config.extraParams) {
          bodyData = { ...bodyData, ...config.extraParams };
        }

        const res = await fetch(urlCheck.url.toString(), {
          method: "POST",
          redirect: "error",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(bodyData),
          signal: AbortSignal.timeout(10000),
        });
        const bodyText = (await res.text()).trim();
        const parsed = parseProviderResponse("custom", res.ok, bodyText);
        return {
          success: parsed.success,
          rawResponse: bodyText,
          statusCode: res.status,
          error: parsed.error,
        };
      } else if (config.httpMethod === "POST_FORM") {
        const formData = new URLSearchParams();
        formData.append(apiKeyParam, config.apiKey);
        formData.append(phoneParam, bdFullNumber);
        formData.append(msgParam, messageText);
        if (config.senderId) {
          formData.append(senderIdParam, config.senderId);
        }
        if (config.extraParams) {
          for (const [k, v] of Object.entries(config.extraParams)) {
            formData.append(k, v);
          }
        }

        const res = await fetch(urlCheck.url.toString(), {
          method: "POST",
          redirect: "error",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: formData.toString(),
          signal: AbortSignal.timeout(10000),
        });
        const bodyText = (await res.text()).trim();
        const parsed = parseProviderResponse("custom", res.ok, bodyText);
        return {
          success: parsed.success,
          rawResponse: bodyText,
          statusCode: res.status,
          error: parsed.error,
        };
      } else {
        // GET Request
        const url = new URL(urlCheck.url.toString());
        url.searchParams.set(apiKeyParam, config.apiKey);
        url.searchParams.set(phoneParam, bdFullNumber);
        url.searchParams.set(msgParam, messageText);
        if (config.senderId) {
          url.searchParams.set(senderIdParam, config.senderId);
        }
        if (config.extraParams) {
          for (const [k, v] of Object.entries(config.extraParams)) {
            url.searchParams.set(k, v);
          }
        }

        const res = await fetch(url.toString(), {
          method: "GET",
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        });
        const bodyText = (await res.text()).trim();
        const parsed = parseProviderResponse("custom", res.ok, bodyText);
        return {
          success: parsed.success,
          rawResponse: bodyText,
          statusCode: res.status,
          error: parsed.error,
        };
      }
    }
  } catch (err: any) {
    return {
      success: false,
      rawResponse: err.message || "Connection timeout / Network Error",
      statusCode: 500,
      error: err.message,
    };
  }
}
