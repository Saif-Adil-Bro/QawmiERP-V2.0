"use server";

import { writeGuard } from "@/lib/action-authorization";
import { isMissingTableError } from "@/lib/audit-log";
import { revalidatePath } from "next/cache";
import { createClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "./students";
import { getMadrasaMetadata, patchMadrasaMetadata } from "@/lib/sessions";
import { DEFAULT_SMS_TEMPLATES, SMSTemplate } from "@/lib/sms-template-helper";
import {
  DEFAULT_SMS_GATEWAY_CONFIG,
  SMSGatewayConfig,
  MRAM_ERROR_CODES,
  dispatchSMSGatewayRequest,
  isSMSGatewayConfigured,
  maskSMSApiKey,
  sanitizeSMSGatewayConfigForClient,
  validateSMSGatewayUrl,
} from "@/lib/sms-gateway";

export async function addNotice(formData: FormData) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("communication");
    if (!__authz.allowed) return __authz.fallback;
  }

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) throw new Error("Unauthorized");
  
  const finalMadrasaId = await getAuthMadrasaId(supabase, user);
  if (!finalMadrasaId) throw new Error("Madrasa ID not found");

  const title = formData.get("title") as string;
  const content = formData.get("content") as string;
  const target_audience = formData.get("target_audience") as string;

  const class_id = String(formData.get('class_id') || '') || null;
  if (!['All','Teachers','Students'].includes(target_audience)) throw new Error('প্রাপক নির্বাচন করুন।');
  if (class_id && !(await supabase.from('classes').select('id').eq('madrasa_id',finalMadrasaId).eq('id',class_id).maybeSingle()).data) throw new Error('অবৈধ জামাত।');
  const { error } = await supabase.from("notices").insert({
    madrasa_id: finalMadrasaId,
    title,
    content,
    target_audience, class_id,
  });

  if (error) {
    throw new Error(error.message);
  }

  revalidatePath("/dashboard/communication/notices");
  revalidatePath("/portal/notices");
  revalidatePath("/portal");
  revalidatePath("/teacher-portal/notices");
  revalidatePath("/teacher-portal");
}

export async function deleteNotice(id: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("communication");
    if (!__authz.allowed) return __authz.fallback;
  }

  const supabase = await createClient();
  const { error } = await supabase.from("notices").delete().eq("madrasa_id",await getAuthMadrasaId()).eq("id", id);
  
  if (error) {
    throw new Error(error.message);
  }

  revalidatePath("/dashboard/communication/notices");
  revalidatePath("/portal/notices");
  revalidatePath("/portal");
  revalidatePath("/teacher-portal/notices");
  revalidatePath("/teacher-portal");
}

export async function getServerOutboundIP(): Promise<string> {
  const __authz = await writeGuard("communication");
  if (!__authz.allowed) return "";

  try {
    const res = await fetch("https://api.ipify.org?format=json", {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return "অজানা";
    const data = await res.json();
    return data.ip || "অজানা";
  } catch {
    return "অজানা";
  }
}

export async function deleteNoticeAction(formData: FormData) {
  const id = formData.get("id") as string;
  if (id) {
    await deleteNotice(id);
  }
}

async function readInternalSMSGatewayConfig(madrasaId: string): Promise<SMSGatewayConfig> {
  const meta = await getMadrasaMetadata(madrasaId);
  if (meta?.sms_gateway && typeof meta.sms_gateway === "object") {
    return {
      ...DEFAULT_SMS_GATEWAY_CONFIG,
      ...meta.sms_gateway,
    };
  }
  return { ...DEFAULT_SMS_GATEWAY_CONFIG };
}

export async function getSMSTemplates(): Promise<SMSTemplate[]> {
  try {
    const __authz = await writeGuard("communication");
    if (!__authz.allowed || !__authz.madrasaId) return DEFAULT_SMS_TEMPLATES;
    const finalMadrasaId = __authz.madrasaId;

    const supabase = await createClient();
    const { data: customTemplates, error } = await supabase
      .from("sms_templates")
      .select("*")
      .eq("madrasa_id", finalMadrasaId)
      .order("created_at", { ascending: false });

    if (!error && Array.isArray(customTemplates)) {
      return customTemplates.length > 0
        ? [...customTemplates, ...DEFAULT_SMS_TEMPLATES]
        : DEFAULT_SMS_TEMPLATES;
    }

    if (error && isMissingTableError(error)) {
      const meta = await getMadrasaMetadata(finalMadrasaId);
      const metaTemplates: SMSTemplate[] = Array.isArray(meta?.sms_templates)
        ? meta.sms_templates
        : [];
      return metaTemplates.length > 0
        ? [...metaTemplates, ...DEFAULT_SMS_TEMPLATES]
        : DEFAULT_SMS_TEMPLATES;
    }

    return DEFAULT_SMS_TEMPLATES;
  } catch {
    return DEFAULT_SMS_TEMPLATES;
  }
}

export async function saveSMSTemplate(formData: FormData) {
  const __authz = await writeGuard("communication");
  if (!__authz.allowed) return __authz.fallback;
  const finalMadrasaId = __authz.madrasaId;
  if (!finalMadrasaId) return { error: "মাদ্রাসা আইডি পাওয়া যায়নি।" };

  const id = (formData.get("id") as string)?.trim() || "";
  const title = (formData.get("title") as string)?.trim();
  const category = (formData.get("category") as string) || "Custom";
  const category_bangla = (formData.get("category_bangla") as string) || "সাধারণ";
  const message_template = (formData.get("message_template") as string)?.trim();

  if (!title || !message_template) {
    return { error: "টেমপ্লেট শিরোনাম এবং মেসেজ কন্টেন্ট আবশ্যক" };
  }

  try {
    const supabase = await createClient();
    let tableMissing = false;

    if (id && !id.startsWith("tpl-")) {
      const { error } = await supabase
        .from("sms_templates")
        .update({
          title,
          category,
          category_bangla,
          message_template,
          updated_at: new Date().toISOString(),
        })
        .eq("id", id)
        .eq("madrasa_id", finalMadrasaId);

      if (error) {
        if (isMissingTableError(error)) {
          tableMissing = true;
        } else {
          return { error: `টেমপ্লেট আপডেট করা যায়নি: ${error.message}` };
        }
      }
    } else {
      const { error } = await supabase
        .from("sms_templates")
        .insert({
          madrasa_id: finalMadrasaId,
          title,
          category,
          category_bangla,
          message_template,
          is_default: false,
        });

      if (error) {
        if (isMissingTableError(error)) {
          tableMissing = true;
        } else {
          return { error: `টেমপ্লেট সংরক্ষণ করা যায়নি: ${error.message}` };
        }
      }
    }

    if (tableMissing) {
      const meta = await getMadrasaMetadata(finalMadrasaId, true);
      const list: SMSTemplate[] = Array.isArray(meta?.sms_templates)
        ? [...meta.sms_templates]
        : [];
      const nowIso = new Date().toISOString();
      let savedItem: SMSTemplate;
      if (id && !id.startsWith("tpl-")) {
        const idx = list.findIndex((t) => t.id === id);
        if (idx >= 0) {
          savedItem = {
            ...list[idx],
            title,
            category: category as SMSTemplate["category"],
            category_bangla,
            message_template,
          };
          list[idx] = savedItem;
        } else {
          return { error: "আপডেট করার জন্য টেমপ্লেট পাওয়া যায়নি।" };
        }
      } else {
        savedItem = {
          id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          title,
          category: category as SMSTemplate["category"],
          category_bangla,
          message_template,
          is_default: false,
          created_at: nowIso,
        };
        list.unshift(savedItem);
      }

      const saved = await patchMadrasaMetadata(finalMadrasaId, {
        sms_templates: list,
      });
      if (!saved) {
        return { error: "টেমপ্লেট সংরক্ষণ করা সম্ভব হয়নি। আবার চেষ্টা করুন।" };
      }

      revalidatePath("/dashboard/communication/sms");
      revalidatePath("/dashboard/communication/templates");
      return { success: true, template: savedItem };
    }

    revalidatePath("/dashboard/communication/sms");
    revalidatePath("/dashboard/communication/templates");
    return { success: true };
  } catch (err: any) {
    return { error: err?.message || "টেমপ্লেট সংরক্ষণ ব্যর্থ হয়েছে।" };
  }
}

export async function deleteSMSTemplate(id: string) {
  const __authz = await writeGuard("communication");
  if (!__authz.allowed) return __authz.fallback;
  const finalMadrasaId = __authz.madrasaId;
  if (!finalMadrasaId) return { error: "মাদ্রাসা আইডি পাওয়া যায়নি।" };

  if (!id || id.startsWith("tpl-")) {
    return { error: "ডিফল্ট সিস্টেম টেমপ্লেট মুছে ফেলা যাবে না" };
  }

  try {
    const supabase = await createClient();
    const { error } = await supabase
      .from("sms_templates")
      .delete()
      .eq("id", id)
      .eq("madrasa_id", finalMadrasaId);

    if (error) {
      if (isMissingTableError(error)) {
        const meta = await getMadrasaMetadata(finalMadrasaId, true);
        const list: SMSTemplate[] = Array.isArray(meta?.sms_templates)
          ? [...meta.sms_templates]
          : [];
        const nextList = list.filter((t) => t.id !== id);
        if (nextList.length === list.length) {
          return { error: "মুছে ফেলার জন্য টেমপ্লেট পাওয়া যায়নি।" };
        }
        const saved = await patchMadrasaMetadata(finalMadrasaId, {
          sms_templates: nextList,
        });
        if (!saved) {
          return { error: "টেমপ্লেট মুছে ফেলা সম্ভব হয়নি। আবার চেষ্টা করুন।" };
        }
      } else {
        return { error: `টেমপ্লেট মুছে ফেলা যায়নি: ${error.message}` };
      }
    }

    revalidatePath("/dashboard/communication/sms");
    revalidatePath("/dashboard/communication/templates");
    return { success: true };
  } catch (err: any) {
    return { error: err?.message || "টেমপ্লেট মুছে ফেলা ব্যর্থ হয়েছে।" };
  }
}

// -------------------------------------------------------------
// SMS GATEWAY & CUSTOM API CONFIGURATION
// -------------------------------------------------------------

export async function getSMSGatewayConfig(): Promise<SMSGatewayConfig & { error?: string }> {
  const __authz = await writeGuard("communication");
  if (!__authz.allowed || !__authz.madrasaId) {
    return {
      ...sanitizeSMSGatewayConfigForClient(DEFAULT_SMS_GATEWAY_CONFIG),
      error: !__authz.allowed
        ? __authz.error || "এসএমএস গেটওয়ে তথ্য দেখার অনুমতি নেই।"
        : "মাদ্রাসা আইডি পাওয়া যায়নি।",
    };
  }

  try {
    const raw = await readInternalSMSGatewayConfig(__authz.madrasaId);
    return sanitizeSMSGatewayConfigForClient(raw);
  } catch (e) {
    console.error("Error fetching SMS Gateway config:", e);
    return sanitizeSMSGatewayConfigForClient(DEFAULT_SMS_GATEWAY_CONFIG);
  }
}

export async function saveSMSGatewayConfig(
  config: Partial<SMSGatewayConfig> & { clearApiKey?: boolean }
) {
  const __authz = await writeGuard("communication");
  if (!__authz.allowed) return __authz.fallback;
  const madrasaId = __authz.madrasaId;
  if (!madrasaId) return { error: "মাদ্রাসা আইডি পাওয়া যায়নি।" };

  try {
    const currentGateway = await readInternalSMSGatewayConfig(madrasaId);
    const {
      customHeaders: _droppedHeaders,
      hasApiKey: _droppedHasKey,
      apiKeyMasked: _droppedMasked,
      clearApiKey,
      ...cleanIncoming
    } = config || {};

    const nextProvider = cleanIncoming.provider || currentGateway.provider || DEFAULT_SMS_GATEWAY_CONFIG.provider;
    const nextEndpoint = (
      cleanIncoming.apiEndpoint !== undefined
        ? cleanIncoming.apiEndpoint
        : currentGateway.apiEndpoint || DEFAULT_SMS_GATEWAY_CONFIG.apiEndpoint
    ).trim();

    if (nextEndpoint) {
      const urlCheck = validateSMSGatewayUrl(nextEndpoint, { provider: nextProvider });
      if (!urlCheck.valid) {
        return { error: urlCheck.error };
      }
    }

    const incomingKeyRaw =
      cleanIncoming.apiKey !== undefined ? String(cleanIncoming.apiKey).trim() : undefined;
    const isMaskedPlaceholder = Boolean(incomingKeyRaw && /^\*{4}/.test(incomingKeyRaw));
    const nextApiKey = clearApiKey
      ? ""
      : incomingKeyRaw && !isMaskedPlaceholder
        ? incomingKeyRaw
        : (currentGateway.apiKey || "").trim();

    const { customHeaders: _prevDropped, ...cleanCurrent } = currentGateway;
    const mergedGateway: SMSGatewayConfig = {
      ...DEFAULT_SMS_GATEWAY_CONFIG,
      ...cleanCurrent,
      ...cleanIncoming,
      provider: nextProvider,
      apiEndpoint: nextEndpoint,
      apiKey: nextApiKey,
      senderId: (
        cleanIncoming.senderId !== undefined
          ? cleanIncoming.senderId
          : currentGateway.senderId || ""
      ).trim(),
    };

    const saved = await patchMadrasaMetadata(madrasaId, {
      sms_gateway: mergedGateway,
    });
    if (!saved) {
      return { error: "গেটওয়ে কনফিগারেশন সংরক্ষণ করা যায়নি।" };
    }

    revalidatePath("/dashboard/communication/sms");
    return {
      success: true,
      config: sanitizeSMSGatewayConfigForClient(mergedGateway),
    };
  } catch (err: any) {
    return { error: err.message || "গেটওয়ে সংরক্ষণে সমস্যা হয়েছে" };
  }
}

/**
 * Test SMS Gateway Connection & Send Live Test Message
 */
export async function testSMSGateway(
  customConfig?: Partial<SMSGatewayConfig>,
  testPhone = "01812345678",
  testMessage = "টেস্ট এসএমএস: কওমি ম্যানেজার এসএমএস গেটওয়ে সফলভাবে কানেক্ট হয়েছে।"
) {
  const __authz = await writeGuard("communication");
  if (!__authz.allowed || !__authz.madrasaId) {
    return {
      success: false,
      error: !__authz.allowed
        ? __authz.error || "এসএমএস গেটওয়ে টেস্ট করার অনুমতি নেই।"
        : "মাদ্রাসা আইডি পাওয়া যায়নি।",
      rawResponse: "",
      statusCode: 403,
    };
  }
  const madrasaId = __authz.madrasaId;

  const current = await readInternalSMSGatewayConfig(madrasaId);
  const {
    customHeaders: _droppedHeaders,
    hasApiKey: _droppedHasKey,
    apiKeyMasked: _droppedMasked,
    ...cleanCustom
  } = customConfig || {};

  const incomingKey =
    cleanCustom.apiKey !== undefined ? String(cleanCustom.apiKey).trim() : "";
  const effectiveKey =
    incomingKey && !/^\*{4}/.test(incomingKey) ? incomingKey : (current.apiKey || "").trim();

  const { customHeaders: _prevDropped, ...cleanCurrent } = current;
  const config: SMSGatewayConfig = {
    ...cleanCurrent,
    ...cleanCustom,
    apiKey: effectiveKey,
  };

  const urlCheck = validateSMSGatewayUrl(config.apiEndpoint, { provider: config.provider });
  if (!urlCheck.valid) {
    return {
      success: false,
      error: urlCheck.error,
      rawResponse: "",
      statusCode: 400,
    };
  }

  if (!config.apiKey && config.provider !== "custom") {
    return {
      success: false,
      error: "অনুগ্রহ করে এপিআই কী (API Key / Token) প্রদান করুন",
      rawResponse: "API Key is missing",
      statusCode: 400,
    };
  }

  const startTime = Date.now();
  const result = await dispatchSMSGatewayRequest(config, testPhone, testMessage);
  const latencyMs = Date.now() - startTime;

  // Persist test result into metadata for status display without losing stored apiKey
  await patchMadrasaMetadata(madrasaId, {
    sms_gateway: {
      ...cleanCurrent,
      lastTestedAt: new Date().toISOString(),
      lastTestStatus: result.success ? "success" : "failed",
      lastTestResponse: String(result.rawResponse || "").substring(0, 300),
    },
  });

  return {
    ...result,
    latencyMs,
  };
}

/**
 * Check SMS Balance from supported Provider APIs
 */
export async function checkSMSBalance(customConfig?: Partial<SMSGatewayConfig>) {
  const __authz = await writeGuard("communication");
  if (!__authz.allowed || !__authz.madrasaId) {
    return {
      error: !__authz.allowed
        ? __authz.error || "ব্যালেন্স চেক করার অনুমতি নেই।"
        : "মাদ্রাসা আইডি পাওয়া যায়নি।",
    };
  }
  const madrasaId = __authz.madrasaId;

  try {
    const current = await readInternalSMSGatewayConfig(madrasaId);
    const incomingKey =
      customConfig?.apiKey !== undefined ? String(customConfig.apiKey).trim() : "";
    const effectiveKey =
      incomingKey && !/^\*{4}/.test(incomingKey) ? incomingKey : (current.apiKey || "").trim();
    const provider = customConfig?.provider || current.provider;

    if (!effectiveKey) {
      return { error: "এপিআই কী দেওয়া হয়নি" };
    }

    if (provider === "mram") {
      const url = `https://sms.mram.com.bd/miscapi/${encodeURIComponent(effectiveKey)}/getBalance`;
      const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000) });
      const text = (await res.text()).trim();

      if (MRAM_ERROR_CODES[text]) {
        return { error: `Mram ব্যালেন্স ত্রুটি: ${MRAM_ERROR_CODES[text]} (${text})` };
      }

      let balanceStr = text;
      try {
        const json = JSON.parse(text);
        if (json.balance !== undefined) balanceStr = `${json.balance} Credits`;
        else if (json.credit !== undefined) balanceStr = `${json.credit} Credits`;
      } catch {
        // raw number or string
      }

      return { success: true, balance: balanceStr, provider: "Mram SMS" };
    } else if (provider === "greenweb") {
      const url = `https://api.greenweb.com.bd/greb/api/balance.php?token=${encodeURIComponent(effectiveKey)}`;
      const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000) });
      const text = (await res.text()).trim();
      if (!res.ok || /error|invalid/i.test(text)) {
        return { error: text || "Greenweb ব্যালেন্স চেক ব্যর্থ হয়েছে" };
      }
      return { success: true, balance: text, provider: "Greenweb SMS" };
    } else if (provider === "bulksmsbd") {
      const url = `https://bulksmsbd.net/api/getBalanceApi?api_key=${encodeURIComponent(effectiveKey)}`;
      const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000) });
      const text = (await res.text()).trim();
      try {
        const json = JSON.parse(text);
        if (json?.response_code && String(json.response_code) !== "202") {
          return { error: json.error_message || json.message || `BulkSMSBD ত্রুটি: ${json.response_code}` };
        }
      } catch {}
      return { success: true, balance: text, provider: "BulkSMS BD" };
    }

    return { error: "এই প্রোভাইডারের জন্য স্বয়ংক্রিয় ব্যালেন্স চেক এপিআই সমর্থিত নয়" };
  } catch (e: any) {
    return { error: e.message || "ব্যালেন্স চেক ব্যর্থ হয়েছে" };
  }
}

/**
 * Retrieve Mram SMS API Key using Account Username and Password.
 * Saves the key directly on the server and returns only masked status (never raw apiKey).
 */
export async function retrieveMramApiKey(username: string, pass: string) {
  const __authz = await writeGuard("communication");
  if (!__authz.allowed || !__authz.madrasaId) {
    return {
      error: !__authz.allowed
        ? __authz.error || "API Key সংগ্রহের অনুমতি নেই।"
        : "মাদ্রাসা আইডি পাওয়া যায়নি।",
    };
  }
  const madrasaId = __authz.madrasaId;

  try {
    if (!username || !pass) {
      return { error: "ব্যবহারকারী ইউজারনেম ও পাসওয়ার্ড আবশ্যক" };
    }

    const cleanUser = username.trim();
    const cleanPass = pass.trim();
    const url = `https://sms.mram.com.bd/getkey/${encodeURIComponent(cleanUser)}/${encodeURIComponent(cleanPass)}`;

    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10000) });
    const responseText = (await res.text()).trim();

    if (
      !res.ok ||
      responseText.toLowerCase().includes("invalid") ||
      responseText.toLowerCase().includes("error") ||
      responseText.length < 5
    ) {
      return {
        error: `API Key রিট্রিভ ব্যর্থ হয়েছে: ${responseText || "ভুল ইউজারনেম বা পাসওয়ার্ড"}`,
      };
    }

    // Store the retrieved key directly on the server — never return plaintext apiKey to client
    const currentGateway = await readInternalSMSGatewayConfig(madrasaId);
    const { customHeaders: _prevDropped, ...cleanCurrent } = currentGateway;
    const updatedGateway: SMSGatewayConfig = {
      ...DEFAULT_SMS_GATEWAY_CONFIG,
      ...cleanCurrent,
      provider: "mram",
      apiEndpoint: "https://sms.mram.com.bd/smsapi",
      apiKey: responseText,
    };
    const saved = await patchMadrasaMetadata(madrasaId, {
      sms_gateway: updatedGateway,
    });
    if (!saved) {
      return { error: "সংগৃহীত API Key সংরক্ষণ করা যায়নি।" };
    }

    revalidatePath("/dashboard/communication/sms");
    return {
      success: true,
      hasApiKey: true,
      apiKeyMasked: maskSMSApiKey(responseText),
      config: sanitizeSMSGatewayConfigForClient(updatedGateway),
    };
  } catch (err: any) {
    return { error: err.message || "Mram সার্ভার সংযোগে সমস্যা হয়েছে" };
  }
}

/**
 * Get Delivery Report from Mram SMS
 * Endpoint: https://sms.mram.com.bd/miscapi/(API Key)/getDLR/(SMS SHOOT ID or getAll)
 */
export async function getMramDeliveryReport(apiKey?: string, shootId = "getAll") {
  const __authz = await writeGuard("communication");
  if (!__authz.allowed || !__authz.madrasaId) {
    return {
      error: !__authz.allowed
        ? __authz.error || "ডেলিভারি রিপোর্ট দেখার অনুমতি নেই।"
        : "মাদ্রাসা আইডি পাওয়া যায়নি।",
    };
  }
  const madrasaId = __authz.madrasaId;

  try {
    const config = await readInternalSMSGatewayConfig(madrasaId);
    const incomingKey = apiKey ? apiKey.trim() : "";
    const key = incomingKey && !/^\*{4}/.test(incomingKey) ? incomingKey : config.apiKey;
    if (!key) return { error: "API Key প্রয়োজন" };

    const url = `https://sms.mram.com.bd/miscapi/${encodeURIComponent(key.trim())}/getDLR/${encodeURIComponent(shootId.trim())}`;
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10000) });
    const text = (await res.text()).trim();

    if (MRAM_ERROR_CODES[text]) {
      return { error: MRAM_ERROR_CODES[text] };
    }

    let reportData = text;
    try {
      reportData = JSON.parse(text);
    } catch {}

    return {
      success: true,
      data: reportData,
    };
  } catch (e: any) {
    return { error: e.message || "ডেলিভারি রিপোর্ট আনতে সমস্যা হয়েছে" };
  }
}

// -------------------------------------------------------------
// CORE SMS SEND & LOG ACTIONS
// -------------------------------------------------------------

export async function sendSMS(formData: FormData) {
  const __authz = await writeGuard("communication");
  if (!__authz.allowed) return __authz.fallback;
  const finalMadrasaId = __authz.madrasaId;
  if (!finalMadrasaId) return { success: false, error: "মাদ্রাসা আইডি পাওয়া যায়নি।" };

  const supabase = await createClient();

  const recipient_name = formData.get("recipient_name") as string;
  const recipient_phone = formData.get("recipient_phone") as string;
  const message = formData.get("message") as string;
  const message_type = (formData.get("message_type") as string) || "General";

  if (!recipient_phone || !message) {
    throw new Error("মোবাইল নম্বর ও মেসেজ আবশ্যক");
  }

  // Check SMS Gateway config (internal unmasked key on server only)
  const gatewayConfig = await readInternalSMSGatewayConfig(finalMadrasaId);
  let deliveryStatus: "Sent" | "Failed" | "Simulated" = "Simulated";
  let gatewayResponseText = "";

  if (isSMSGatewayConfigured(gatewayConfig)) {
    const dispatchRes = await dispatchSMSGatewayRequest(gatewayConfig, recipient_phone, message);
    if (dispatchRes.success) {
      deliveryStatus = "Sent";
      gatewayResponseText = `Gateway (${gatewayConfig.provider}): ${dispatchRes.rawResponse.substring(0, 100)}`;
    } else {
      deliveryStatus = "Failed";
      const errReason =
        dispatchRes.error ||
        (MRAM_ERROR_CODES[dispatchRes.rawResponse]
          ? MRAM_ERROR_CODES[dispatchRes.rawResponse]
          : `গেইটওয়ে ত্রুটি: ${dispatchRes.rawResponse.substring(0, 150)}`);
      gatewayResponseText = errReason;
    }
  } else {
    deliveryStatus = "Simulated";
    gatewayResponseText =
      "এসএমএস গেটওয়ে কনফিগার করা হয়নি বা নিষ্ক্রিয় আছে (সিমুলেটেড — কোনো লাইভ এসএমএস পাঠানো হয়নি)।";
  }

  // Log honest status (`Simulated` stays `Simulated`, never fabricated as `Sent`)
  const { error } = await supabase.from("sms_logs").insert({
    madrasa_id: finalMadrasaId,
    recipient_name: recipient_name || "অজ্ঞাত",
    recipient_phone,
    message,
    message_type,
    status: deliveryStatus,
  });

  if (error) {
    console.error("SMS log error:", error.message);
  }

  revalidatePath("/dashboard/communication/sms");
  revalidatePath("/dashboard/communication/logs");
  return {
    success: deliveryStatus === "Sent",
    simulated: deliveryStatus === "Simulated",
    status: deliveryStatus,
    gatewayResponse: gatewayResponseText,
    error: deliveryStatus !== "Sent" ? gatewayResponseText : undefined,
  };
}

export async function sendBulkSMS(
  messages: Array<{
    recipient_name: string;
    recipient_phone: string;
    message: string;
    message_type?: string;
  }>
) {
  const __authz = await writeGuard("communication");
  if (!__authz.allowed) return __authz.fallback;
  const finalMadrasaId = __authz.madrasaId;
  if (!finalMadrasaId) return { success: false, error: "মাদ্রাসা আইডি পাওয়া যায়নি।" };

  const supabase = await createClient();

  if (!messages || messages.length === 0) {
    return { error: "প্রাপকের তালিকা পাওয়া যায়নি" };
  }

  const gatewayConfig = await readInternalSMSGatewayConfig(finalMadrasaId);
  const isGatewayActive = isSMSGatewayConfigured(gatewayConfig);

  let successCount = 0;
  let failCount = 0;
  let simulatedCount = 0;
  let lastError = "";

  const logsToInsert = [];

  for (const m of messages) {
    let itemStatus: "Sent" | "Failed" | "Simulated" = "Simulated";

    if (isGatewayActive) {
      try {
        const res = await dispatchSMSGatewayRequest(gatewayConfig, m.recipient_phone, m.message);
        if (res.success) {
          successCount++;
          itemStatus = "Sent";
        } else {
          failCount++;
          itemStatus = "Failed";
          if (res.error) lastError = res.error;
        }
      } catch (e: any) {
        failCount++;
        itemStatus = "Failed";
        lastError = e.message || "সংযোগ বিচ্ছিন্ন";
      }
    } else {
      simulatedCount++;
      itemStatus = "Simulated";
    }

    logsToInsert.push({
      madrasa_id: finalMadrasaId,
      recipient_name: m.recipient_name || "অজ্ঞাত",
      recipient_phone: m.recipient_phone,
      message: m.message,
      message_type: m.message_type || "Bulk",
      status: itemStatus,
    });
  }

  try {
    await supabase.from("sms_logs").insert(logsToInsert);
  } catch (err) {
    console.error("Bulk SMS log insert error:", err);
  }

  revalidatePath("/dashboard/communication/sms");
  revalidatePath("/dashboard/communication/logs");

  return {
    success: isGatewayActive && successCount > 0,
    simulated: !isGatewayActive,
    count: messages.length,
    successCount,
    failCount,
    simulatedCount,
    lastError: lastError || undefined,
    error: !isGatewayActive
      ? "এসএমএস গেটওয়ে কনফিগার করা হয়নি বা নিষ্ক্রিয় আছে। কোনো লাইভ এসএমএস পাঠানো হয়নি।"
      : undefined,
    mode: isGatewayActive ? "Live Gateway" : "Simulated",
  };
}
