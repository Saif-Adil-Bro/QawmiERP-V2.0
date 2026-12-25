import { getStructuredMadrasaSetting, saveStructuredMadrasaSetting } from "@/lib/structured-config";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  type MadrasaNotificationSettings,
  normalizeNotificationSettings,
  NOTIFICATION_CHANNEL_SETTINGS_KEY,
  NOTIFICATION_SETTINGS_NAMESPACE,
  resolveEffectiveChannelChain,
} from "@/lib/notifications/policy";

export * from "@/lib/notifications/policy";

/**
 * Loads per-madrasa notification channel & email provider settings strictly scoped to `madrasaId`.
 * Fail-soft: if missing or unavailable, returns DEFAULT_NOTIFICATION_SETTINGS so existing madrasas stay unchanged.
 */
export async function getMadrasaNotificationSettings(
  madrasaId: string,
): Promise<{
  settings: MadrasaNotificationSettings;
  found: boolean;
  source: "sql" | "fallback";
}> {
  if (!madrasaId) {
    return {
      settings: normalizeNotificationSettings(DEFAULT_NOTIFICATION_SETTINGS),
      found: false,
      source: "fallback",
    };
  }

  const res = await getStructuredMadrasaSetting<Partial<MadrasaNotificationSettings>>(
    madrasaId,
    NOTIFICATION_SETTINGS_NAMESPACE,
    NOTIFICATION_CHANNEL_SETTINGS_KEY,
  );
  if (!res.found || !res.value) {
    return {
      settings: normalizeNotificationSettings(DEFAULT_NOTIFICATION_SETTINGS),
      found: false,
      source: res.source,
    };
  }

  return {
    settings: normalizeNotificationSettings(res.value),
    found: true,
    source: res.source,
  };
}

/**
 * Persists per-madrasa notification settings in `madrasa_settings` (namespace: "notifications", key: "channel_settings").
 * Requires at least one channel to remain enabled.
 */
export async function saveMadrasaNotificationSettings(
  madrasaId: string,
  input: Partial<MadrasaNotificationSettings>,
  updatedBy?: string | null,
): Promise<
  | { ok: true; settings: MadrasaNotificationSettings; storage: "sql" | "fallback" }
  | { ok: false; error: string }
> {
  if (!madrasaId) {
    return { ok: false, error: "মাদ্রাসা পাওয়া যায়নি।" };
  }

  const normalized = normalizeNotificationSettings(input);
  if (resolveEffectiveChannelChain(normalized).length === 0) {
    return { ok: false, error: "অন্তত একটি নোটিফিকেশন চ্যানেল সক্রিয় রাখতে হবে।" };
  }

  const saved = await saveStructuredMadrasaSetting(
    madrasaId,
    NOTIFICATION_SETTINGS_NAMESPACE,
    NOTIFICATION_CHANNEL_SETTINGS_KEY,
    normalized,
    updatedBy || null,
  );

  if (!saved.ok) {
    return { ok: false, error: "নোটিফিকেশন সেটিংস সংরক্ষণ করা যায়নি।" };
  }

  return { ok: true, settings: normalized, storage: saved.storage };
}
