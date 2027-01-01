"use server";

import { isFcmConfigured } from "@/lib/notifications/fcm";
import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeGuard } from "@/lib/action-authorization";
import { isMissingTableError } from "@/lib/audit-log";
import { getStructuredMadrasaSetting, saveStructuredMadrasaSetting } from "@/lib/structured-config";
import {
  dispatchNotification,
  processNotificationQueue,
} from "@/lib/notifications/orchestrator";
import type { NotificationChannel } from "@/lib/notifications/channels";
import {
  ALL_NOTIFICATION_CHANNELS,
  DEFAULT_NOTIFICATION_SETTINGS,
  getMadrasaNotificationSettings,
  saveMadrasaNotificationSettings,
  type MadrasaNotificationSettings,
} from "@/lib/notifications/settings";
import {
  getTelegramGatewayStatus,
  type TelegramGatewayStatus,
} from "@/lib/notifications/telegram";
import { isResendConfigured, isSmtpConfigured } from "@/lib/email-sender";

export interface NotificationTemplateInput {
  id?: string;
  template_key: string;
  event_name: string;
  title: string;
  title_bn?: string | null;
  channel: NotificationChannel;
  subject?: string | null;
  body: string;
  variables?: string[];
  is_active?: boolean;
}

export interface NotificationGatewayStatusSummary {
  telegram: TelegramGatewayStatus;
  email: {
    smtpConfigured: boolean;
    resendConfigured: boolean;
  };
  push: { configured: boolean };
  whatsapp: { configured: boolean };
}

const FALLBACK_TEMPLATES_KEY = "notification_templates";
const FALLBACK_QUEUE_KEY = "notification_queue";
const ALLOWED_CHANNELS = new Set<NotificationChannel>(ALL_NOTIFICATION_CHANNELS);

const NOTIFICATION_TEMPLATE_LIST_COLUMNS =
  "id, madrasa_id, template_key, title, title_bn, event_name, channel, subject, body, variables, is_active, created_at, updated_at";
const NOTIFICATION_QUEUE_LIST_COLUMNS =
  "id, madrasa_id, event_name, channel, recipient_user_id, recipient_student_id, recipient_phone, recipient_email, subject, body, status, attempts, max_attempts, last_error, sent_at, created_at, updated_at";

export async function getNotificationTemplatesAction() {
  const authz = await writeGuard("communication");
  if (!authz.allowed) return { error: authz.error || "অনুমতি নেই", templates: [] };
  if (!authz.madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি", templates: [] };

  const admin = await createAdminClient();
  const { data, error } = await admin
    .from("notification_templates")
    .select(NOTIFICATION_TEMPLATE_LIST_COLUMNS)
    .eq("madrasa_id", authz.madrasaId)
    .order("created_at", { ascending: false })
    .limit(200);

  if (!error) {
    return { templates: data || [], source: "sql" as const };
  }

  if (isMissingTableError(error)) {
    const fb = await getStructuredMadrasaSetting<any[]>(
      authz.madrasaId,
      "notifications",
      FALLBACK_TEMPLATES_KEY
    );
    return { templates: Array.isArray(fb.value) ? fb.value : [], source: "fallback" as const };
  }

  return { error: error.message, templates: [] };
}

export async function saveNotificationTemplateAction(input: NotificationTemplateInput) {
  const authz = await writeGuard("communication");
  if (!authz.allowed) return { error: authz.error || "অনুমতি নেই" };
  if (!authz.madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

  const templateKey = String(input.template_key || "").trim().slice(0, 120);
  const eventName = String(input.event_name || "").trim().slice(0, 120);
  const title = String(input.title || "").trim().slice(0, 200);
  const body = String(input.body || "").trim().slice(0, 2000);
  const channel = (input.channel || "sms") as NotificationChannel;

  if (!templateKey || !eventName || !title || !body) {
    return { error: "টেমপ্লেট কী, ইভেন্ট, শিরোনাম এবং বার্তা আবশ্যক।" };
  }
  if (!ALLOWED_CHANNELS.has(channel)) {
    return { error: "অবৈধ নোটিফিকেশন চ্যানেল।" };
  }

  const nowIso = new Date().toISOString();
  const record = {
    madrasa_id: authz.madrasaId,
    template_key: templateKey,
    event_name: eventName,
    title,
    title_bn: (input.title_bn ? String(input.title_bn).trim() : title).slice(0, 200),
    channel,
    subject: (input.subject ? String(input.subject).trim() : title).slice(0, 200),
    body,
    variables: Array.isArray(input.variables)
      ? input.variables.map((v) => String(v || "").trim().slice(0, 60)).filter(Boolean).slice(0, 30)
      : [],
    is_active: input.is_active !== false,
    created_by: authz.userId || null,
    updated_at: nowIso,
  };

  const admin = await createAdminClient();
  const upsertPayload: Record<string, any> = input.id ? { id: input.id, ...record } : record;
  const { data, error } = await admin
    .from("notification_templates")
    .upsert(upsertPayload, { onConflict: "madrasa_id,template_key,channel" })
    .select()
    .maybeSingle();

  if (!error) {
    await authz.logAudit({
      module: "notifications",
      action: "NOTIFICATION_TEMPLATE_SAVED",
      entityType: "notification_templates",
      entityId: data?.id || input.id || templateKey,
      entityLabel: title,
      summary: `নোটিফিকেশন টেমপ্লেট '${title}' (${input.channel}) সংরক্ষণ করা হয়েছে`,
      newValue: record,
    });
    revalidatePath("/dashboard/communication/orchestrator");
    return { success: true, template: data };
  }

  if (isMissingTableError(error)) {
    const fb = await getStructuredMadrasaSetting<any[]>(
      authz.madrasaId,
      "notifications",
      FALLBACK_TEMPLATES_KEY
    );
    const list = Array.isArray(fb.value) ? fb.value : [];
    const idx = list.findIndex(
      (t) =>
        (input.id && t.id === input.id) ||
        (t.template_key === templateKey && t.channel === record.channel)
    );
    const saved = {
      id: input.id || `tpl_${Date.now()}`,
      ...record,
      created_at: idx >= 0 ? list[idx].created_at : nowIso,
    };
    if (idx >= 0) list[idx] = saved;
    else list.unshift(saved);

    await saveStructuredMadrasaSetting(
      authz.madrasaId,
      "notifications",
      FALLBACK_TEMPLATES_KEY,
      list,
      authz.userId
    );
    await authz.logAudit?.({
      module: "notifications",
      action: "NOTIFICATION_TEMPLATE_SAVED",
      entityType: "notification_templates",
      entityId: saved.id,
      entityLabel: title,
      summary: `নোটিফিকেশন টেমপ্লেট '${title}' (${record.channel}) সংরক্ষণ করা হয়েছে`,
      newValue: record,
    });
    revalidatePath("/dashboard/communication/orchestrator");
    return { success: true, template: saved };
  }

  return { error: error.message };
}

export async function deleteNotificationTemplateAction(id: string) {
  const authz = await writeGuard("communication");
  if (!authz.allowed) return { error: authz.error || "অনুমতি নেই" };
  if (!authz.madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

  const admin = await createAdminClient();
  const { data: deleted, error } = await admin
    .from("notification_templates")
    .delete()
    .eq("id", id)
    .eq("madrasa_id", authz.madrasaId)
    .select("id, title")
    .maybeSingle();

  if (!error) {
    if (!deleted) return { error: "টেমপ্লেট পাওয়া যায়নি।" };
    await authz.logAudit?.({
      module: "notifications",
      action: "NOTIFICATION_TEMPLATE_DELETED",
      entityType: "notification_templates",
      entityId: id,
      entityLabel: deleted.title || id,
      summary: `নোটিফিকেশন টেমপ্লেট '${deleted.title || id}' মুছে ফেলা হয়েছে`,
      severity: "WARNING",
    });
    revalidatePath("/dashboard/communication/orchestrator");
    return { success: true };
  }

  if (isMissingTableError(error)) {
    const fb = await getStructuredMadrasaSetting<any[]>(
      authz.madrasaId,
      "notifications",
      FALLBACK_TEMPLATES_KEY
    );
    const prevList = Array.isArray(fb.value) ? fb.value : [];
    const target = prevList.find((t) => t.id === id);
    if (!target) return { error: "টেমপ্লেট পাওয়া যায়নি।" };
    const list = prevList.filter((t) => t.id !== id);
    await saveStructuredMadrasaSetting(
      authz.madrasaId,
      "notifications",
      FALLBACK_TEMPLATES_KEY,
      list,
      authz.userId
    );
    await authz.logAudit?.({
      module: "notifications",
      action: "NOTIFICATION_TEMPLATE_DELETED",
      entityType: "notification_templates",
      entityId: id,
      entityLabel: target.title || id,
      summary: `নোটিফিকেশন টেমপ্লেট '${target.title || id}' মুছে ফেলা হয়েছে`,
      severity: "WARNING",
    });
    revalidatePath("/dashboard/communication/orchestrator");
    return { success: true };
  }

  return { error: error.message };
}

export async function getNotificationQueueAction(limit = 50) {
  const authz = await writeGuard("communication");
  if (!authz.allowed) return { error: authz.error || "অনুমতি নেই", items: [] };
  if (!authz.madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি", items: [] };

  const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 50)));
  const admin = await createAdminClient();
  const { data, error } = await admin
    .from("notification_queue")
    .select(NOTIFICATION_QUEUE_LIST_COLUMNS)
    .eq("madrasa_id", authz.madrasaId)
    .order("created_at", { ascending: false })
    .limit(safeLimit);

  if (!error) {
    return { items: data || [], source: "sql" as const };
  }

  if (isMissingTableError(error)) {
    const fb = await getStructuredMadrasaSetting<any[]>(
      authz.madrasaId,
      "notifications",
      FALLBACK_QUEUE_KEY
    );
    return {
      items: (Array.isArray(fb.value) ? fb.value : []).slice(0, safeLimit),
      source: "fallback" as const,
    };
  }

  return { error: error.message, items: [] };
}

export async function processNotificationQueueAction(limit = 50) {
  const authz = await writeGuard("communication");
  if (!authz.allowed) return { error: authz.error || "অনুমতি নেই" };
  if (!authz.madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

  const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 50)));
  const summary = await processNotificationQueue(safeLimit, authz.madrasaId);
  await authz.logAudit?.({
    module: "notifications",
    action: "NOTIFICATION_QUEUE_PROCESSED",
    entityType: "notification_queue",
    entityId: authz.madrasaId,
    summary: `নোটিফিকেশন কিউ প্রসেস করা হয়েছে (মোট: ${summary.processed}, প্রেরিত: ${summary.sent})`,
    newValue: summary,
  });
  revalidatePath("/dashboard/communication/orchestrator");
  return { success: true, summary };
}

export async function sendTestNotificationAction(input: {
  event: string;
  recipientPhone?: string;
  recipientEmail?: string;
  recipientToken?: string;
  channels?: NotificationChannel[];
  subject?: string;
  body: string;
  variables?: Record<string, string | number | null | undefined>;
}) {
  const authz = await writeGuard("communication");
  if (!authz.allowed) return { error: authz.error || "অনুমতি নেই" };
  if (!authz.madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

  const result = await dispatchNotification(input.event || "test.notification", {
    madrasaId: authz.madrasaId,
    recipientUserId: authz.userId,
    recipientPhone: input.recipientPhone,
    recipientEmail: input.recipientEmail,
    recipientToken: input.recipientToken,
    channels: input.channels,
    subject: input.subject,
    body: input.body,
    variables: input.variables,
    actorId: authz.userId,
  });

  revalidatePath("/dashboard/communication/orchestrator");
  return { success: result.ok, result };
}

function readGatewayStatusSummary(): NotificationGatewayStatusSummary {
  return {
    telegram: getTelegramGatewayStatus(),
    email: {
      smtpConfigured: isSmtpConfigured(),
      resendConfigured: isResendConfigured(),
    },
    push: {
      configured: isFcmConfigured(),
    },
    whatsapp: {
      configured: Boolean(
        (process.env.WHATSAPP_ACCESS_TOKEN || "").trim() &&
          (process.env.WHATSAPP_PHONE_NUMBER_ID || "").trim(),
      ),
    },
  };
}

export async function getNotificationChannelSettingsAction(): Promise<{
  settings: MadrasaNotificationSettings;
  gatewayStatus: NotificationGatewayStatusSummary;
  source?: "sql" | "fallback";
  error?: string;
}> {
  const authz = await writeGuard("communication");
  if (!authz.allowed || !authz.madrasaId) {
    return {
      settings: DEFAULT_NOTIFICATION_SETTINGS,
      gatewayStatus: {
        telegram: { configured: false, webhookConfigured: false, botUsername: null, maskedToken: null },
        email: { smtpConfigured: false, resendConfigured: false },
        push: { configured: false },
        whatsapp: { configured: false },
      },
      error: !authz.allowed ? authz.error || "অনুমতি নেই" : "মাদ্রাসা পাওয়া যায়নি",
    };
  }

  const res = await getMadrasaNotificationSettings(authz.madrasaId);
  return {
    settings: res.settings,
    gatewayStatus: readGatewayStatusSummary(),
    source: res.source,
  };
}

export async function saveNotificationChannelSettingsAction(
  input: Partial<MadrasaNotificationSettings>,
): Promise<{
  success?: boolean;
  settings?: MadrasaNotificationSettings;
  storage?: "sql" | "fallback";
  error?: string;
}> {
  const authz = await writeGuard("communication");
  if (!authz.allowed) return { error: authz.error || "অনুমতি নেই" };
  if (!authz.madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

  const res = await saveMadrasaNotificationSettings(authz.madrasaId, input, authz.userId);
  if (!res.ok) {
    return { error: res.error };
  }

  await authz.logAudit?.({
    module: "notifications",
    action: "NOTIFICATION_CHANNEL_SETTINGS_SAVED",
    entityType: "madrasa_settings",
    entityId: authz.madrasaId,
    summary: "নোটিফিকেশন চ্যানেল অগ্রাধিকার ও ইমেইল প্রোভাইডার সেটিংস হালনাগাদ করা হয়েছে।",
    newValue: res.settings,
  });

  revalidatePath("/dashboard/communication/orchestrator");
  return { success: true, settings: res.settings, storage: res.storage };
}
