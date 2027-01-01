import type { EmailProviderPreference } from "@/lib/email-sender";
import type { NotificationChannel } from "@/lib/notifications/channels";

export const ALL_NOTIFICATION_CHANNELS: readonly NotificationChannel[] = [
  "push",
  "telegram",
  "whatsapp",
  "sms",
  "email",
  "in_app",
] as const;

export const DEFAULT_FALLBACK_CHAIN: NotificationChannel[] = [
  "push",
  "telegram",
  "whatsapp",
  "sms",
  "email",
  "in_app",
];

export const NOTIFICATION_SETTINGS_NAMESPACE = "notifications";
export const NOTIFICATION_CHANNEL_SETTINGS_KEY = "channel_settings";

export interface MadrasaNotificationSettings {
  channelOrder: NotificationChannel[];
  enabledChannels: Record<NotificationChannel, boolean>;
  emailProvider: EmailProviderPreference;
  emailFallbackToOther: boolean;
}

export const DEFAULT_NOTIFICATION_SETTINGS: MadrasaNotificationSettings = {
  channelOrder: [...DEFAULT_FALLBACK_CHAIN],
  enabledChannels: {
    push: true,
    telegram: true,
    whatsapp: true,
    sms: true,
    email: true,
    in_app: true,
  },
  emailProvider: "auto",
  emailFallbackToOther: true,
};

const VALID_CHANNEL_SET = new Set<string>(ALL_NOTIFICATION_CHANNELS);
const VALID_EMAIL_PROVIDERS = new Set<EmailProviderPreference>(["auto", "smtp", "resend"]);

const CONFIDENTIAL_OR_OTP_EVENT_RE =
  /(^|[._:\-\s])(otp|2fa|mfa|step[_-]?up|password[_.-]?reset|verification[_.-]?code|security[_.-]?code|pin[_.-]?reset|secret|confidential|student_health_alert)($|[._:\-\s])/i;

/**
 * Identifies confidential or OTP/security events that must NEVER be delivered via Telegram.
 */
export function isConfidentialOrOtpEvent(
  event?: string | null,
  opts?: { confidential?: boolean; metadata?: Record<string, unknown> | null },
): boolean {
  if (opts?.confidential === true) return true;
  const meta = opts?.metadata;
  if (meta && typeof meta === "object") {
    if (meta.confidential === true || meta.isOtp === true || meta.otp === true) {
      return true;
    }
    const cat = String(meta.category || meta.type || "").trim();
    if (cat && CONFIDENTIAL_OR_OTP_EVENT_RE.test(cat)) return true;
  }
  const ev = String(event || "").trim();
  if (!ev) return false;
  return CONFIDENTIAL_OR_OTP_EVENT_RE.test(ev);
}

/**
 * OTP / secret / confidential events must never go to push either (lock-screen
 * preview + third-party relay). Single deliberate exception: STUDENT_HEALTH_ALERT
 * is an existing guardian flow where staff explicitly choose push for a
 * server-verified linked guardian user — that behaviour is preserved.
 */
export function isPushUnsafeEvent(
  event?: string | null,
  opts?: { confidential?: boolean; metadata?: Record<string, unknown> | null },
): boolean {
  if (String(event || "").trim().toUpperCase() === "STUDENT_HEALTH_ALERT") {
    return false;
  }
  return isConfidentialOrOtpEvent(event, opts);
}

/**
 * Removes channels that are disallowed for a given event (e.g., strips `telegram`
 * for confidential/OTP events even when explicitly requested or configured first,
 * and strips `push` for OTP/secret/confidential events — see isPushUnsafeEvent).
 */
export function stripUnsafeChannelsForEvent(
  chain: NotificationChannel[],
  event?: string | null,
  opts?: { confidential?: boolean; metadata?: Record<string, unknown> | null },
): NotificationChannel[] {
  let next = [...chain];
  if (isConfidentialOrOtpEvent(event, opts)) {
    next = next.filter((ch) => ch !== "telegram");
  }
  if (isPushUnsafeEvent(event, opts)) {
    next = next.filter((ch) => ch !== "push");
  }
  return next;
}

export function normalizeNotificationSettings(raw: unknown): MadrasaNotificationSettings {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};

  const seen = new Set<NotificationChannel>();
  const channelOrder: NotificationChannel[] = [];
  if (Array.isArray(obj.channelOrder)) {
    for (const item of obj.channelOrder) {
      const ch = String(item || "").trim() as NotificationChannel;
      if (VALID_CHANNEL_SET.has(ch) && !seen.has(ch)) {
        seen.add(ch);
        channelOrder.push(ch);
      }
    }
  }
  for (const ch of DEFAULT_FALLBACK_CHAIN) {
    if (!seen.has(ch)) {
      seen.add(ch);
      channelOrder.push(ch);
    }
  }

  const rawEnabled =
    obj.enabledChannels && typeof obj.enabledChannels === "object" && !Array.isArray(obj.enabledChannels)
      ? (obj.enabledChannels as Record<string, unknown>)
      : {};
  const enabledChannels: Record<NotificationChannel, boolean> = {
    push: typeof rawEnabled.push === "boolean" ? rawEnabled.push : true,
    telegram: typeof rawEnabled.telegram === "boolean" ? rawEnabled.telegram : true,
    whatsapp: typeof rawEnabled.whatsapp === "boolean" ? rawEnabled.whatsapp : true,
    sms: typeof rawEnabled.sms === "boolean" ? rawEnabled.sms : true,
    email: typeof rawEnabled.email === "boolean" ? rawEnabled.email : true,
    in_app: typeof rawEnabled.in_app === "boolean" ? rawEnabled.in_app : true,
  };

  const rawProv = String(obj.emailProvider || "auto").trim().toLowerCase() as EmailProviderPreference;
  const emailProvider: EmailProviderPreference = VALID_EMAIL_PROVIDERS.has(rawProv)
    ? rawProv
    : "auto";

  const emailFallbackToOther =
    typeof obj.emailFallbackToOther === "boolean" ? obj.emailFallbackToOther : true;

  return {
    channelOrder,
    enabledChannels,
    emailProvider,
    emailFallbackToOther,
  };
}

export function resolveEffectiveChannelChain(
  settings: MadrasaNotificationSettings,
): NotificationChannel[] {
  return settings.channelOrder.filter((ch) => settings.enabledChannels[ch] !== false);
}

export function describeEmailProviderWarning(
  settings: Pick<MadrasaNotificationSettings, "emailProvider" | "emailFallbackToOther">,
  status: { smtpConfigured: boolean; resendConfigured: boolean },
): { warning: string | null; fallbackNote: string } {
  const { emailProvider, emailFallbackToOther } = settings;
  const { smtpConfigured, resendConfigured } = status;

  if (!smtpConfigured && !resendConfigured) {
    return {
      warning:
        "সতর্কতা: SMTP এবং Resend কোনোটিই সার্ভারে কনফিগার করা নেই। ইমেইল চ্যানেল ব্যর্থ হয়ে পরবর্তী চ্যানেলে ফলব্যাক হবে।",
      fallbackNote: "সার্ভার এনভায়রনমেন্টে SMTP বা RESEND_API_KEY যুক্ত করুন।",
    };
  }

  if (emailProvider === "resend" && !resendConfigured) {
    return {
      warning: emailFallbackToOther
        ? "সতর্কতা: নির্বাচিত প্রোভাইডার (Resend) সার্ভারে কনফিগার করা নেই — ইমেইল পাঠানোর সময় স্বয়ংক্রিয়ভাবে SMTP-তে ফলব্যাক হবে।"
        : "সতর্কতা: নির্বাচিত প্রোভাইডার (Resend) কনফিগার করা নেই এবং ফলব্যাক বন্ধ আছে — ইমেইল চ্যানেল ব্যর্থ হয়ে পরবর্তী চ্যানেলে যাবে।",
      fallbackNote: emailFallbackToOther
        ? "ফলব্যাক সক্রিয়: SMTP ব্যবহৃত হবে।"
        : "ফলব্যাক নিষ্ক্রিয়: ইমেইল পাঠানো হবে না।",
    };
  }

  if (emailProvider === "smtp" && !smtpConfigured) {
    return {
      warning: emailFallbackToOther
        ? "সতর্কতা: নির্বাচিত প্রোভাইডার (SMTP) সার্ভারে কনফিগার করা নেই — ইমেইল পাঠানোর সময় স্বয়ংক্রিয়ভাবে Resend-এ ফলব্যাক হবে।"
        : "সতর্কতা: নির্বাচিত প্রোভাইডার (SMTP) কনফিগার করা নেই এবং ফলব্যাক বন্ধ আছে — ইমেইল চ্যানেল ব্যর্থ হয়ে পরবর্তী চ্যানেলে যাবে।",
      fallbackNote: emailFallbackToOther
        ? "ফলব্যাক সক্রিয়: Resend ব্যবহৃত হবে।"
        : "ফলব্যাক নিষ্ক্রিয়: ইমেইল পাঠানো হবে না।",
    };
  }

  if (emailProvider === "resend") {
    return {
      warning: null,
      fallbackNote: emailFallbackToOther && smtpConfigured
        ? "Resend প্রাথমিক; ব্যর্থ হলে SMTP-তে ফলব্যাক হবে।"
        : "শুধুমাত্র Resend ব্যবহৃত হবে।",
    };
  }

  if (emailProvider === "smtp") {
    return {
      warning: null,
      fallbackNote: emailFallbackToOther && resendConfigured
        ? "SMTP প্রাথমিক; ব্যর্থ হলে Resend-এ ফলব্যাক হবে।"
        : "শুধুমাত্র SMTP ব্যবহৃত হবে।",
    };
  }

  return {
    warning: null,
    fallbackNote: "স্বয়ংক্রিয় মোড: SMTP কনফিগার থাকলে SMTP, নাহলে Resend ব্যবহৃত হবে।",
  };
}
