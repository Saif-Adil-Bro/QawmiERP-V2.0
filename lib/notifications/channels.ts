import { createAdminClient } from "@/lib/supabase/admin";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import {
  getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting,
} from "@/lib/structured-config";
import {
  isFcmConfigured,
  sanitizeFcmData,
  sendFcmV1ToToken,
} from "@/lib/notifications/fcm";
import { hasSmsReceipt, type SMSGatewayConfig } from "@/lib/sms-gateway";
import type { EmailProviderPreference } from "@/lib/email-sender";
import {
  isConfidentialOrOtpEvent,
  isPushUnsafeEvent,
} from "@/lib/notifications/policy";
import {
  isTelegramBotConfigured,
  resolveTelegramChatIds,
  sendTelegramMessage,
} from "@/lib/notifications/telegram";

export type NotificationChannel = "push" | "telegram" | "whatsapp" | "sms" | "email" | "in_app";

export interface ChannelSendInput {
  madrasaId: string;
  channel: NotificationChannel;
  recipientUserId?: string | null;
  recipientStudentId?: string | null;
  recipientPhone?: string | null;
  recipientEmail?: string | null;
  recipientToken?: string | null;
  recipientTokens?: string[] | null;
  subject?: string | null;
  body: string;
  event?: string;
  confidential?: boolean;
  emailProvider?: EmailProviderPreference;
  emailFallbackToOther?: boolean;
  metadata?: Record<string, unknown>;
}

export interface ChannelSendResult {
  ok: boolean;
  channel: NotificationChannel;
  provider: string;
  messageId?: string;
  error?: string;
  response?: unknown;
}

/**
 * Normalizes Bangladeshi mobile numbers into international `8801XXXXXXXXX` format
 * for WhatsApp Cloud API and SMS gateways.
 */
export function normalizeBangladeshiPhone(phone: string | null | undefined): string {
  if (!phone) return "";
  // Convert Bangla digits to ASCII digits first
  const banglaDigits = "০১২৩৪৫৬৭৮৯";
  const ascii = String(phone).replace(/[০-৯]/g, (d) => String(banglaDigits.indexOf(d)));
  const digits = ascii.replace(/[^0-9]/g, "");
  if (!digits) return "";
  if (digits.startsWith("8801") && digits.length >= 13) return digits;
  if (digits.startsWith("01") && digits.length === 11) return `88${digits}`;
  if (digits.startsWith("1") && digits.length === 10) return `880${digits}`;
  if (digits.startsWith("88001")) return `880${digits.slice(4)}`;
  return digits;
}

async function resolveDeviceTokens(input: ChannelSendInput): Promise<string[]> {
  if (Array.isArray(input.recipientTokens) && input.recipientTokens.length > 0) {
    const cleaned = input.recipientTokens.map((t) => String(t || "").trim()).filter(Boolean);
    if (cleaned.length > 0) return cleaned;
  }
  if (input.recipientToken && input.recipientToken.trim()) {
    return [input.recipientToken.trim()];
  }
  if (!input.madrasaId || (!input.recipientUserId && !input.recipientStudentId)) {
    return [];
  }

  try {
    const admin = await createAdminClient();
    let query = admin
      .from("notification_device_tokens")
      .select("token")
      .eq("madrasa_id", input.madrasaId)
      .eq("is_active", true);

    if (input.recipientUserId) {
      query = query.eq("user_id", input.recipientUserId);
    } else if (input.recipientStudentId) {
      query = query.eq("student_id", input.recipientStudentId);
    }

    const { data, error } = await query.limit(50);
    if (!error && Array.isArray(data) && data.length > 0) {
      return data
        .map((r: any) => String(r.token || r.device_token || "").trim())
        .filter(Boolean);
    }
  } catch {
    // ignore missing table / lookup failure — fallback store below
  }

  // Fallback store: tokens registered while notification_device_tokens was
  // missing live in the structured madrasa setting (see push-tokens route).
  try {
    const fb = await getStructuredMadrasaSetting<any[]>(
      input.madrasaId,
      "notifications",
      "notification_device_tokens",
    );
    const list = Array.isArray(fb.value) ? fb.value : [];
    return list
      .filter((t: any) => {
        if (!t || t.is_active === false) return false;
        if (input.recipientUserId) return String(t.user_id || "") === input.recipientUserId;
        return String(t.student_id || "") === input.recipientStudentId;
      })
      .map((t: any) => String(t.token || t.device_token || "").trim())
      .filter(Boolean)
      .slice(0, 50);
  } catch {
    return [];
  }
}

/**
 * Deletes dead registration tokens (FCM UNREGISTERED / sender mismatch) from
 * both stores, scoped to the madrasa. Fail-soft: cleanup errors never block
 * delivery reporting.
 */
export async function deleteInvalidDeviceTokens(
  madrasaId: string,
  tokens: string[],
): Promise<void> {
  const dead = [...new Set(tokens.map((t) => String(t || "").trim()).filter(Boolean))];
  if (!madrasaId || dead.length === 0) return;
  try {
    const admin = await createAdminClient();
    await admin
      .from("notification_device_tokens")
      .delete()
      .eq("madrasa_id", madrasaId)
      .in("token", dead);
  } catch {
    // ignore missing table / delete failure
  }
  try {
    const fb = await getStructuredMadrasaSetting<any[]>(
      madrasaId,
      "notifications",
      "notification_device_tokens",
    );
    const list = Array.isArray(fb.value) ? fb.value : [];
    if (list.length === 0) return;
    const next = list.filter(
      (t: any) => !dead.includes(String(t?.token || t?.device_token || "").trim()),
    );
    if (next.length !== list.length) {
      await saveStructuredMadrasaSetting(
        madrasaId,
        "notifications",
        "notification_device_tokens",
        next,
      );
    }
  } catch {
    // ignore fallback cleanup failure
  }
}

export async function sendPushNotification(input: ChannelSendInput): Promise<ChannelSendResult> {
  // OTP / secret / confidential payloads never go to push (lock-screen preview).
  if (
    isPushUnsafeEvent(input.event, {
      confidential: input.confidential,
      metadata: input.metadata,
    })
  ) {
    return {
      ok: false,
      channel: "push",
      provider: "fcm",
      error: "Confidential/OTP notifications are not permitted on push",
    };
  }

  // Fail-soft: no Firebase service account configured -> skip push, the
  // orchestrator continues with telegram/whatsapp/sms/email/in_app.
  if (!isFcmConfigured()) {
    return {
      ok: false,
      channel: "push",
      provider: "fcm",
      error: "FCM service account is not configured",
    };
  }

  const tokens = await resolveDeviceTokens(input);
  if (tokens.length === 0) {
    return {
      ok: false,
      channel: "push",
      provider: "fcm",
      error: "No active device token for recipient",
    };
  }

  const title = input.subject || "কওমি ইআরপি নোটিফিকেশন";
  const data = sanitizeFcmData(input.event, input.metadata);
  let firstMessageId: string | undefined;
  let firstResponse: unknown;
  let lastError = "FCM delivery failed for all tokens";
  const invalidTokens: string[] = [];

  for (const token of tokens) {
    const res = await sendFcmV1ToToken({ token, title, body: input.body, data });
    if (res.ok) {
      if (!firstMessageId && !firstResponse) {
        firstMessageId = res.messageId;
        firstResponse = res.response;
      }
    } else {
      if (res.invalidToken) invalidTokens.push(token);
      if (res.error) lastError = res.error;
    }
  }

  if (invalidTokens.length > 0) {
    await deleteInvalidDeviceTokens(input.madrasaId, invalidTokens);
  }

  if (firstMessageId !== undefined || firstResponse !== undefined) {
    return {
      ok: true,
      channel: "push",
      provider: "fcm",
      messageId: firstMessageId,
      response: firstResponse,
    };
  }

  return {
    ok: false,
    channel: "push",
    provider: "fcm",
    error: lastError,
  };
}

export async function sendTelegramNotification(input: ChannelSendInput): Promise<ChannelSendResult> {
  if (
    isConfidentialOrOtpEvent(input.event, {
      confidential: input.confidential,
      metadata: input.metadata,
    })
  ) {
    return {
      ok: false,
      channel: "telegram",
      provider: "telegram-bot",
      error: "Confidential/OTP notifications are not permitted on Telegram",
    };
  }

  if (!isTelegramBotConfigured()) {
    return {
      ok: false,
      channel: "telegram",
      provider: "telegram-bot",
      error: "TELEGRAM_BOT_TOKEN is not configured",
    };
  }

  const chatIds = await resolveTelegramChatIds({
    madrasaId: input.madrasaId,
    recipientUserId: input.recipientUserId,
    recipientStudentId: input.recipientStudentId,
  });

  if (chatIds.length === 0) {
    return {
      ok: false,
      channel: "telegram",
      provider: "telegram-bot",
      error: "No active Telegram link for recipient",
    };
  }

  const subject = String(input.subject || "").trim();
  const body = String(input.body || "").trim();
  const text = subject && body && !body.startsWith(subject) ? `${subject}\n\n${body}` : body || subject;

  let firstSuccessId: string | undefined;
  let firstSuccessResp: unknown;
  let lastError = "Telegram delivery failed";

  for (const chatId of chatIds) {
    const res = await sendTelegramMessage(chatId, text);
    if (res.ok) {
      if (!firstSuccessId) {
        firstSuccessId = res.messageId;
        firstSuccessResp = res.response;
      }
    } else if (res.error) {
      lastError = res.error;
    }
  }

  if (firstSuccessId !== undefined || firstSuccessResp !== undefined) {
    return {
      ok: true,
      channel: "telegram",
      provider: "telegram-bot",
      messageId: firstSuccessId,
      response: firstSuccessResp,
    };
  }

  return {
    ok: false,
    channel: "telegram",
    provider: "telegram-bot",
    error: lastError,
  };
}

export async function sendWhatsAppNotification(input: ChannelSendInput): Promise<ChannelSendResult> {
  const token = (process.env.WHATSAPP_ACCESS_TOKEN || "").trim();
  const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || "").trim();
  const apiVersion = (process.env.WHATSAPP_API_VERSION || "v20.0").trim() || "v20.0";

  if (!token || !phoneNumberId) {
    return {
      ok: false,
      channel: "whatsapp",
      provider: "meta-whatsapp",
      error: "WhatsApp Cloud API credentials are not configured",
    };
  }

  const toPhone = normalizeBangladeshiPhone(input.recipientPhone);
  if (!toPhone || toPhone.length < 11) {
    return {
      ok: false,
      channel: "whatsapp",
      provider: "meta-whatsapp",
      error: "Invalid or missing recipient phone number",
    };
  }

  try {
    const endpoint = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;
    const res = await fetch(endpoint, {
      signal: AbortSignal.timeout(12000),
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: toPhone,
        type: "text",
        text: {
          preview_url: false,
          body: input.body,
        },
      }),
    });

    const text = await res.text();
    let parsed: any = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // keep raw text
    }

    if (!res.ok || (input.event === "STUDENT_HEALTH_ALERT" && !parsed?.messages?.[0]?.id)) {
      return {
        ok: false,
        channel: "whatsapp",
        provider: "meta-whatsapp",
        error: parsed?.error?.message || `WhatsApp HTTP ${res.status}`,
        response: parsed,
      };
    }

    return {
      ok: true,
      channel: "whatsapp",
      provider: "meta-whatsapp",
      messageId: parsed?.messages?.[0]?.id,
      response: parsed,
    };
  } catch (err: any) {
    return {
      ok: false,
      channel: "whatsapp",
      provider: "meta-whatsapp",
      error: err?.message || "WhatsApp request failed",
    };
  }
}

async function resolveSmsConfig(madrasaId: string): Promise<{
  apiUrl: string;
  apiKey: string;
  senderId: string;
  httpMethod: "GET" | "POST_JSON" | "POST_FORM";
  apiKeyParamName: string;
  phoneParamName: string;
  messageParamName: string;
  senderIdParamName: string;
} | null> {
  // 1. Check madrasa_settings structured config
  try {
    const setting = await getStructuredMadrasaSetting<Partial<SMSGatewayConfig>>(
      madrasaId,
      "communication",
      "sms_gateway"
    );
    const cfg = setting.found ? setting.value : null;
    if (cfg && cfg.isEnabled !== false && cfg.apiEndpoint && cfg.apiKey) {
      return {
        apiUrl: cfg.apiEndpoint,
        apiKey: cfg.apiKey,
        senderId: cfg.senderId || "",
        httpMethod: cfg.httpMethod || "GET",
        apiKeyParamName: cfg.apiKeyParamName || "api_key",
        phoneParamName: cfg.phoneParamName || "contacts",
        messageParamName: cfg.messageParamName || "msg",
        senderIdParamName: cfg.senderIdParamName || "senderid",
      };
    }
  } catch {
    // fallback to env
  }

  // 2. Fallback to environment variables
  const envUrl = (process.env.SMS_API_URL || "").trim();
  const envKey = (process.env.SMS_API_KEY || "").trim();
  const envSender = (process.env.SMS_SENDER_ID || "").trim();

  if (envUrl && envKey) {
    return {
      apiUrl: envUrl,
      apiKey: envKey,
      senderId: envSender,
      httpMethod: "POST_JSON",
      apiKeyParamName: "api_key",
      phoneParamName: "to",
      messageParamName: "message",
      senderIdParamName: "sender_id",
    };
  }

  return null;
}

export async function sendSmsNotification(input: ChannelSendInput): Promise<ChannelSendResult> {
  const toPhone = normalizeBangladeshiPhone(input.recipientPhone);
  if (!toPhone || toPhone.length < 11) {
    return {
      ok: false,
      channel: "sms",
      provider: "sms-gateway",
      error: "Invalid or missing recipient phone number",
    };
  }

  const config = await resolveSmsConfig(input.madrasaId);
  if (!config) {
    return {
      ok: false,
      channel: "sms",
      provider: "sms-gateway",
      error: "SMS gateway is not configured",
    };
  }

  try {
    let res: Response;
    if (config.httpMethod === "GET") {
      const url = new URL(config.apiUrl);
      url.searchParams.set(config.apiKeyParamName, config.apiKey);
      url.searchParams.set(config.phoneParamName, toPhone);
      url.searchParams.set(config.messageParamName, input.body);
      if (config.senderId) {
        url.searchParams.set(config.senderIdParamName, config.senderId);
      }
      res = await fetch(url.toString(), { method: "GET", signal: AbortSignal.timeout(12000) });
    } else if (config.httpMethod === "POST_FORM") {
      const form = new URLSearchParams();
      form.set(config.apiKeyParamName, config.apiKey);
      form.set(config.phoneParamName, toPhone);
      form.set(config.messageParamName, input.body);
      if (config.senderId) {
        form.set(config.senderIdParamName, config.senderId);
      }
      res = await fetch(config.apiUrl, {
        signal: AbortSignal.timeout(12000),
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      });
    } else {
      res = await fetch(config.apiUrl, {
        signal: AbortSignal.timeout(12000),
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          [config.apiKeyParamName]: config.apiKey,
          [config.phoneParamName]: toPhone,
          [config.messageParamName]: input.body,
          ...(config.senderId ? { [config.senderIdParamName]: config.senderId } : {}),
        }),
      });
    }

    const text = await res.text();
    if (!res.ok || (input.event === "STUDENT_HEALTH_ALERT" && !hasSmsReceipt(text))) {
      return {
        ok: false,
        channel: "sms",
        provider: "sms-gateway",
        error: `SMS HTTP ${res.status}`,
        response: text,
      };
    }

    return {
      ok: true,
      channel: "sms",
      provider: "sms-gateway",
      response: text,
    };
  } catch (err: any) {
    return {
      ok: false,
      channel: "sms",
      provider: "sms-gateway",
      error: err?.message || "SMS request failed",
    };
  }
}

export async function sendEmailNotification(input: ChannelSendInput): Promise<ChannelSendResult> {
  const toEmail = (input.recipientEmail || "").trim();
  if (!toEmail || !toEmail.includes("@")) {
    return {
      ok: false,
      channel: "email",
      provider: "resend",
      error: "Invalid or missing recipient email address",
    };
  }

  const { sendTransactionalEmail } = await import("@/lib/email-sender");
  const res = await sendTransactionalEmail({
    to: toEmail,
    subject: input.subject || "QawmiERP নোটিফিকেশন",
    text: input.body,
    preferredProvider: input.emailProvider,
    fallbackToOtherProvider: input.emailFallbackToOther,
  });

  if (!res.ok) {
    return {
      ok: false,
      channel: "email",
      provider: res.provider === "smtp" ? "smtp" : "resend",
      error: res.error || "Email request failed",
      response: res.response,
    };
  }

  return {
    ok: true,
    channel: "email",
    provider: res.provider === "smtp" ? "smtp" : "resend",
    messageId: res.messageId,
    response: res.response,
  };
}

export async function sendInAppNotification(input: ChannelSendInput): Promise<ChannelSendResult> {
  if (!input.madrasaId) {
    return {
      ok: false,
      channel: "in_app",
      provider: "madrasa-store",
      error: "Missing madrasaId for in_app notification",
    };
  }

  try {
    const id = `notif_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const nowIso = new Date().toISOString();
    const eventStr = input.event || "notification";
    const subjectStr = input.subject || "নোটিফিকেশন";
    const bodyStr = input.body || "";
    const record = {
      id,
      event: eventStr,
      recipient_user_id: input.recipientUserId || null,
      recipient_student_id: input.recipientStudentId || null,
      subject: subjectStr,
      body: bodyStr,
      title: subjectStr,
      description: bodyStr,
      timestamp: nowIso,
      link:
        (typeof input.metadata?.link === "string" && input.metadata.link.trim()) ||
        "/dashboard/notifications",
      category: eventStr.includes("fee") || eventStr.includes("payment")
        ? "PAYMENT"
        : eventStr.includes("admission")
        ? "ADMISSION"
        : eventStr.includes("attendance")
        ? "ATTENDANCE"
        : eventStr.includes("early_warning")
        ? "ACADEMIC"
        : "SYSTEM",
      status: "PENDING",
      severity:
        eventStr.includes("warning") ||
        eventStr.includes("alert") ||
        eventStr.includes("overdue") ||
        eventStr.includes("absent")
          ? "WARNING"
          : "INFO",
      sourceModule: eventStr.includes("early_warning")
        ? "আর্লি ওয়ার্নিং সিস্টেম"
        : "সিস্টেম নোটিফিকেশন",
      read: false,
      created_at: nowIso,
      metadata: input.metadata || {},
    };

    // Same merged metadata source as web/mobile notification readers;
    // writing only the dedicated column would be shadowed by the legacy blob.
    const currentMeta = await getMadrasaMetadata(input.madrasaId);
    const existing = Array.isArray(currentMeta.system_notifications)
      ? currentMeta.system_notifications
      : [];
    currentMeta.system_notifications = [record, ...existing].slice(0, 200);
    const updated = (await saveMadrasaMetadata(input.madrasaId, currentMeta))
      ? currentMeta
      : null;

    if (!updated) {
      return {
        ok: false,
        channel: "in_app",
        provider: "madrasa-store",
        error: "Failed to persist in-app notification",
      };
    }

    return {
      ok: true,
      channel: "in_app",
      provider: "madrasa-store",
      messageId: id,
    };
  } catch (err: any) {
    return {
      ok: false,
      channel: "in_app",
      provider: "madrasa-store",
      error: err?.message || "In-app notification failed",
    };
  }
}

export async function sendViaChannel(input: ChannelSendInput): Promise<ChannelSendResult> {
  switch (input.channel) {
    case "push":
      return sendPushNotification(input);
    case "telegram":
      return sendTelegramNotification(input);
    case "whatsapp":
      return sendWhatsAppNotification(input);
    case "sms":
      return sendSmsNotification(input);
    case "email":
      return sendEmailNotification(input);
    case "in_app":
      return sendInAppNotification(input);
    default:
      return {
        ok: false,
        channel: input.channel,
        provider: "unknown",
        error: `Unsupported channel: ${String(input.channel)}`,
      };
  }
}
