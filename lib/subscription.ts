import { toDhakaDateString, toDhakaDateStringFrom } from "@/lib/date-utils";
import { sanitizeModuleIdList } from "@/lib/module-access";
import type { NotificationChannel } from "@/lib/notifications/channels";

/**
 * ============================================================================
 * Batch 29 — Subscription, Trial, Plan & Effective Access Rules (Pure / Client-Safe)
 * ============================================================================
 *
 * Strictly pure TypeScript (safe to import from client components, server
 * components, server actions, route handlers, and unit tests).
 * All date comparisons use Asia/Dhaka calendar days (UTC+06:00, no DST):
 * a subscription ending on date D remains valid for the ENTIRE Dhaka day D
 * until 23:59:59+06:00, transitioning only after midnight (00:00:00 of D+1).
 */

export type SubscriptionStatus =
  | "trial"
  | "paid"
  | "unpaid"
  | "suspended"
  | "free"
  | "lifetime";

export type SubscriptionPhase =
  | "trial"
  | "paid"
  | "grace"
  | "expired"
  | "free"
  | "lifetime"
  | "suspended";

export type SubscriptionAccess = "full" | "read_only" | "blocked";

export type ExpiryBehavior = "read_only" | "blocked" | "warn_only";

export type BillingCycle = "monthly" | "yearly" | "custom";

export type PaymentMethod =
  | "bkash"
  | "nagad"
  | "bank"
  | "cash"
  | "sslcommerz"
  | "other";

export type PaymentDurationPreset = "1m" | "3m" | "6m" | "1y" | "custom";

export type SubscriptionEventType =
  | "created"
  | "status_changed"
  | "trial_extended"
  | "payment_recorded"
  | "payment_voided"
  | "plan_changed"
  | "reminder_sent"
  | "expired"
  | "grace_started"
  | "read_only_started"
  | "override_changed"
  | "period_updated"
  | "note_updated";

export interface SubscriptionPlanRecord {
  id: string;
  slug: string;
  name_bn: string;
  name_en: string;
  description_bn: string | null;
  student_limit: number | null;
  teacher_limit: number | null;
  branch_limit: number | null;
  allowed_modules: string[] | null;
  price_monthly: number | null;
  price_yearly: number | null;
  trial_days: number | null;
  grace_days: number | null;
  expiry_behavior: ExpiryBehavior | null;
  is_active: boolean;
  is_default_trial: boolean;
  sort_order: number;
  created_at?: string;
  updated_at?: string;
}

export interface MadrasaSubscriptionRecord {
  id: string;
  madrasa_id: string;
  plan_id: string | null;
  status: SubscriptionStatus;
  trial_started_at: string | null;
  trial_ends_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  grace_ends_at: string | null;
  student_limit_override: number | null;
  price_override_monthly: number | null;
  discount_percent: number | null;
  discount_note: string | null;
  expiry_behavior_override: ExpiryBehavior | null;
  enforcement_override: "off" | null;
  billing_cycle: BillingCycle | null;
  next_billing_date: string | null;
  auto_renew_note: string | null;
  grandfathered: boolean;
  admin_note: string | null;
  status_changed_at: string | null;
  status_changed_by: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface SubscriptionPaymentRecord {
  id: string;
  receipt_no: string;
  madrasa_id: string;
  subscription_id: string;
  amount: number;
  currency: string;
  method: PaymentMethod;
  transaction_ref: string | null;
  paid_at: string;
  period_start: string;
  period_end: string;
  plan_id: string | null;
  recorded_by: string | null;
  recorded_by_email: string | null;
  note: string | null;
  is_void: boolean;
  voided_at?: string | null;
  voided_by?: string | null;
  void_reason?: string | null;
  created_at: string;
}

export interface SubscriptionEventRecord {
  id: string;
  madrasa_id: string;
  event_type: SubscriptionEventType;
  old_value: Record<string, any> | null;
  new_value: Record<string, any> | null;
  actor_id: string | null;
  actor_email: string | null;
  note: string | null;
  metadata?: Record<string, any> | null;
  created_at: string;
}

export interface SubscriptionPlatformSettings {
  trialDaysDefault: number;
  graceDaysDefault: number;
  expiryBehaviorDefault: ExpiryBehavior;
  reminderDays: number[];
  enforcementEnabled: boolean;
  whatsappNumber: string;
  contactHoursBn: string;
  bannerShowDaysBefore: number;
  /** Paid channels are OFF by default for subscription reminders (Spec §5). */
  reminderEnableWhatsapp: boolean;
  reminderEnableSms: boolean;
}

export interface SubscriptionBanner {
  level: "info" | "warning" | "danger";
  messageBn: string;
}

export interface EffectiveSubscription {
  status: SubscriptionStatus;
  phase: SubscriptionPhase;
  access: SubscriptionAccess;
  daysLeft: number | null;
  endsAt: string | null;
  graceEndsAt: string | null;
  studentLimit: number | null;
  allowedModules: string[] | null;
  expiryBehavior: ExpiryBehavior;
  enforcementBypassed: boolean;
  grandfathered: boolean;
  planId: string | null;
  planSlug: string | null;
  planNameBn: string | null;
  banner: SubscriptionBanner | null;
}

export const PLATFORM_SETTING_KEYS = {
  TRIAL_DAYS_DEFAULT: "subscription.trial_days_default",
  GRACE_DAYS_DEFAULT: "subscription.grace_days_default",
  EXPIRY_BEHAVIOR_DEFAULT: "subscription.expiry_behavior_default",
  REMINDER_DAYS: "subscription.reminder_days",
  ENFORCEMENT_ENABLED: "subscription.enforcement_enabled",
  WHATSAPP_NUMBER: "subscription.whatsapp_number",
  CONTACT_HOURS_BN: "subscription.contact_hours_bn",
  BANNER_SHOW_DAYS_BEFORE: "subscription.banner_show_days_before",
  REMINDER_ENABLE_WHATSAPP: "subscription.reminder_enable_whatsapp",
  REMINDER_ENABLE_SMS: "subscription.reminder_enable_sms",
} as const;

/** Internal cursor key in `platform_settings` tracking the last clean daily lifecycle run. */
export const SUBSCRIPTION_LIFECYCLE_LAST_RUN_KEY = "subscription.lifecycle_last_run_at";
export const SUBSCRIPTION_LIFECYCLE_DAILY_HOUR_DHAKA = 9;
export const SUBSCRIPTION_REMINDER_EVENT_NAME = "subscription_expiry_reminder";

export const DEFAULT_SUBSCRIPTION_SETTINGS: Readonly<SubscriptionPlatformSettings> = {
  trialDaysDefault: 30,
  graceDaysDefault: 7,
  expiryBehaviorDefault: "read_only",
  reminderDays: [7, 3, 1, 0],
  enforcementEnabled: true,
  whatsappNumber: "01600989555",
  contactHoursBn: "সকাল ৯টা – রাত ৯টা",
  bannerShowDaysBefore: 14,
  reminderEnableWhatsapp: false,
  reminderEnableSms: false,
};

export const SUBSCRIPTION_READ_ONLY_CODE = "SUBSCRIPTION_READ_ONLY";
export const SUBSCRIPTION_BLOCKED_CODE = "SUBSCRIPTION_BLOCKED";
export const SUBSCRIPTION_SUSPENDED_CODE = "SUBSCRIPTION_SUSPENDED";
export const SUBSCRIPTION_STUDENT_LIMIT_CODE = "SUBSCRIPTION_STUDENT_LIMIT_REACHED";

/**
 * Single centralized exemption list for `read_only` subscription enforcement (Spec §4.2).
 * Write-guard module keys listed here remain allowed even when a madrasa's
 * subscription access is `read_only` (e.g. own-account password/profile operations).
 * Pure read-only guard keys (ending with `"Read"` or `"bi"`) are also always allowed
 * in `read_only` mode so viewing pages, reports, exports, and printing keep working.
 */
export const READ_ONLY_ALLOWED_WRITE_MODULES: ReadonlySet<string> = new Set([
  "self_profile",
  "self_password",
]);

/**
 * Pure read-only `ModuleKey` values that do NOT end in `"Read"` (e.g. `"bi"`).
 * Kept centrally here so adding/removing read exemptions requires editing one file.
 */
export const READ_ONLY_PURE_READ_MODULE_KEYS: ReadonlySet<string> = new Set([
  "bi",
]);

/**
 * Returns true if a `writeGuard(moduleKey)` call is allowed while the tenant's
 * effective subscription access is `read_only` (never applies to `blocked`).
 */
export function isReadOnlyAllowedActionModule(moduleKey: string | null | undefined): boolean {
  const key = String(moduleKey || "").trim();
  if (!key) return false;
  if (READ_ONLY_ALLOWED_WRITE_MODULES.has(key)) return true;
  if (READ_ONLY_PURE_READ_MODULE_KEYS.has(key)) return true;
  if (key.endsWith("Read")) return true;
  return false;
}

/**
 * Admin roles allowed to see the subscription/billing dashboard banner (Spec §4.1).
 * Teachers, accountants, office staff, and guardian/student portals do NOT see billing banners.
 */
export const SUBSCRIPTION_BANNER_ADMIN_ROLES: ReadonlySet<string> = new Set([
  "super_admin",
  "admin",
  "muhtamim",
]);

export function canSeeSubscriptionBanner(roles: Iterable<string | null | undefined>): boolean {
  for (const r of roles) {
    const clean = String(r || "").trim().toLowerCase();
    if (clean && SUBSCRIPTION_BANNER_ADMIN_ROLES.has(clean)) {
      return true;
    }
  }
  return false;
}

export interface DashboardSubscriptionBannerData {
  level: "info" | "warning" | "danger";
  phase: SubscriptionPhase;
  access: SubscriptionAccess;
  messageBn: string;
  whatsappUrl: string;
  whatsappNumber: string;
  contactHoursBn: string;
}

export const SUBSCRIPTION_STATUS_VALUES: readonly SubscriptionStatus[] = [
  "trial",
  "paid",
  "unpaid",
  "suspended",
  "free",
  "lifetime",
];

export const EXPIRY_BEHAVIOR_VALUES: readonly ExpiryBehavior[] = [
  "read_only",
  "blocked",
  "warn_only",
];

export const PAYMENT_METHOD_VALUES: readonly PaymentMethod[] = [
  "bkash",
  "nagad",
  "bank",
  "cash",
  "sslcommerz",
  "other",
];

export const BILLING_CYCLE_VALUES: readonly BillingCycle[] = [
  "monthly",
  "yearly",
  "custom",
];

export const SUBSCRIPTION_STATUS_LABEL_BN: Readonly<Record<SubscriptionStatus, string>> = {
  trial: "ফ্রি ট্রায়াল",
  paid: "পেইড (সক্রিয়)",
  unpaid: "বকেয়া (Unpaid)",
  suspended: "স্থগিত (বিলিং)",
  free: "ফ্রি",
  lifetime: "আজীবন (Lifetime)",
};

export const SUBSCRIPTION_PHASE_LABEL_BN: Readonly<Record<SubscriptionPhase, string>> = {
  trial: "ট্রায়াল চলছে",
  paid: "পেইড সক্রিয়",
  grace: "গ্রেস পিরিয়ড",
  expired: "মেয়াদোত্তীর্ণ",
  free: "ফ্রি",
  lifetime: "আজীবন",
  suspended: "বিলিং স্থগিত",
};

export const SUBSCRIPTION_ACCESS_LABEL_BN: Readonly<Record<SubscriptionAccess, string>> = {
  full: "পূর্ণ অ্যাক্সেস",
  read_only: "শুধু দেখার মোড (Read-only)",
  blocked: "সম্পূর্ণ বন্ধ (Blocked)",
};

export const EXPIRY_BEHAVIOR_LABEL_BN: Readonly<Record<ExpiryBehavior, string>> = {
  read_only: "শুধু দেখার মোড (Read-only)",
  blocked: "সম্পূর্ণ বন্ধ (Blocked)",
  warn_only: "শুধু সতর্কবার্তা (Warn-only)",
};

export const PAYMENT_METHOD_LABEL_BN: Readonly<Record<PaymentMethod, string>> = {
  bkash: "বিকাশ (bKash)",
  nagad: "নগদ (Nagad)",
  bank: "ব্যাংক ট্রান্সফার",
  cash: "নগদ টাকা (Cash)",
  sslcommerz: "SSLCommerz",
  other: "অন্যান্য",
};

export const BILLING_CYCLE_LABEL_BN: Readonly<Record<BillingCycle, string>> = {
  monthly: "মাসিক",
  yearly: "বার্ষিক",
  custom: "কাস্টম মেয়াদ",
};

export const SUBSCRIPTION_EVENT_LABEL_BN: Readonly<Record<SubscriptionEventType, string>> = {
  created: "সাবস্ক্রিপশন তৈরি",
  status_changed: "অবস্থা পরিবর্তন",
  trial_extended: "ট্রায়াল বর্ধিত",
  payment_recorded: "পেমেন্ট নথিভুক্ত",
  payment_voided: "পেমেন্ট বাতিল (Void)",
  plan_changed: "প্যাকেজ পরিবর্তন",
  reminder_sent: "রিমাইন্ডার পাঠানো হয়েছে",
  expired: "মেয়াদ শেষ",
  grace_started: "গ্রেস পিরিয়ড শুরু",
  read_only_started: "Read-only চালু",
  override_changed: "কাস্টম ওভাররাইড পরিবর্তন",
  period_updated: "মেয়াদ / গ্রেস তারিখ পরিবর্তন",
  note_updated: "অ্যাডমিন নোট হালনাগাদ",
};

const BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];

export function toBnNumber(n: number | string): string {
  return String(n).replace(/\d/g, (d) => BN_DIGITS[Number(d)] ?? d);
}

export function formatSubscriptionDateBn(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) {
    const raw = String(value);
    return raw.length >= 10 ? raw.slice(0, 10) : raw;
  }
  try {
    return new Intl.DateTimeFormat("bn-BD", {
      timeZone: "Asia/Dhaka",
      year: "numeric",
      month: "long",
      day: "numeric",
    }).format(d);
  } catch {
    return toDhakaDateString(d) || "—";
  }
}

export function formatSubscriptionDateShortBn(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat("bn-BD", {
      timeZone: "Asia/Dhaka",
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(d);
  } catch {
    return toDhakaDateString(d) || "—";
  }
}

export function formatSubscriptionDateTimeBn(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat("bn-BD", {
      timeZone: "Asia/Dhaka",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 16);
  }
}

// -----------------------------------------------------------------------------
// Asia/Dhaka Day Arithmetic (UTC+06:00, DST-free)
// -----------------------------------------------------------------------------

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Converts a Dhaka calendar date (YYYY-MM-DD, ISO string, or Date) to a whole UTC day index. */
export function dhakaDayNumber(value: string | Date | null | undefined): number | null {
  const dateStr = toDhakaDateStringFrom(value);
  if (!dateStr || !ISO_DATE_RE.test(dateStr)) return null;
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return null;
  const ms = Date.UTC(y, m - 1, d);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    return null;
  }
  return Math.floor(ms / 86_400_000);
}

/**
 * Signed difference in Asia/Dhaka calendar days: `day(target) - day(from)`.
 * - `> 0`: target date is in the future
 * - `0`: target date is TODAY in Asia/Dhaka (still valid until Dhaka midnight)
 * - `< 0`: target date has passed (Dhaka midnight crossed)
 */
export function diffDhakaDays(
  target: string | Date | null | undefined,
  from: string | Date = new Date()
): number | null {
  const t = dhakaDayNumber(target);
  const f = dhakaDayNumber(from);
  if (t === null || f === null) return null;
  return t - f;
}

/** Adds whole calendar days to a Dhaka YYYY-MM-DD string (or Date/ISO) and returns YYYY-MM-DD. */
export function addDhakaDays(value: string | Date, days: number): string {
  const dayNum = dhakaDayNumber(value);
  if (dayNum === null) {
    return toDhakaDateString(new Date());
  }
  const next = new Date((dayNum + Math.trunc(days)) * 86_400_000);
  const y = next.getUTCFullYear();
  const m = String(next.getUTCMonth() + 1).padStart(2, "0");
  const d = String(next.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Adds calendar months to a Dhaka YYYY-MM-DD date with clean month-end clamping (e.g. Jan 31 + 1m -> Feb 28/29). */
export function addDhakaMonths(value: string | Date, months: number): string {
  const dateStr = toDhakaDateStringFrom(value);
  if (!dateStr || !ISO_DATE_RE.test(dateStr)) {
    return toDhakaDateString(new Date());
  }
  const [y, m, d] = dateStr.split("-").map(Number);
  const totalMonths = y * 12 + (m - 1) + Math.trunc(months);
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonthIdx = ((totalMonths % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(targetYear, targetMonthIdx + 1, 0)).getUTCDate();
  const clampedDay = Math.min(d, maxDay);
  return `${String(targetYear).padStart(4, "0")}-${String(targetMonthIdx + 1).padStart(2, "0")}-${String(clampedDay).padStart(2, "0")}`;
}

/** Returns ISO UTC timestamp for 00:00:00.000+06:00 of the given Dhaka date. */
export function startOfDhakaDayIso(dateStr: string): string {
  const clean = toDhakaDateStringFrom(dateStr);
  if (!clean || !ISO_DATE_RE.test(clean)) {
    return new Date().toISOString();
  }
  return new Date(`${clean}T00:00:00.000+06:00`).toISOString();
}

/** Returns ISO UTC timestamp for 23:59:59.999+06:00 of the given Dhaka date (end of full day). */
export function endOfDhakaDayIso(dateStr: string): string {
  const clean = toDhakaDateStringFrom(dateStr);
  if (!clean || !ISO_DATE_RE.test(clean)) {
    return new Date().toISOString();
  }
  return new Date(`${clean}T23:59:59.999+06:00`).toISOString();
}

// -----------------------------------------------------------------------------
// Banner & Error Messages (Spec §4.1, §4.2, §4.4)
// -----------------------------------------------------------------------------

export function formatReadOnlyErrorMessageBn(whatsappNumber?: string | null): string {
  const wa = (whatsappNumber || DEFAULT_SUBSCRIPTION_SETTINGS.whatsappNumber).trim();
  return `মেয়াদ শেষ হওয়ায় নতুন তথ্য যোগ করা বন্ধ আছে। চালু করতে কর্তৃপক্ষের সাথে যোগাযোগ করুন (WhatsApp: ${wa})।`;
}

export function formatBlockedErrorMessageBn(whatsappNumber?: string | null): string {
  const wa = (whatsappNumber || DEFAULT_SUBSCRIPTION_SETTINGS.whatsappNumber).trim();
  return `সাবস্ক্রিপশনের মেয়াদ শেষ হওয়ায় এই মাদরাসার প্রবেশাধিকার সাময়িকভাবে বন্ধ আছে। চালু করতে কর্তৃপক্ষের সাথে যোগাযোগ করুন (WhatsApp: ${wa})।`;
}

export function formatSuspendedErrorMessageBn(whatsappNumber?: string | null): string {
  const wa = (whatsappNumber || DEFAULT_SUBSCRIPTION_SETTINGS.whatsappNumber).trim();
  return `বিলিং কারণে এই মাদরাসার সাবস্ক্রিপশন স্থগিত করা হয়েছে। পুনরায় চালু করতে কর্তৃপক্ষের সাথে যোগাযোগ করুন (WhatsApp: ${wa})।`;
}

export function formatStudentLimitErrorMessageBn(limit: number): string {
  return `আপনার প্যাকেজে সর্বোচ্চ ${toBnNumber(limit)} জন ছাত্র রাখা যায়। সীমা বাড়াতে যোগাযোগ করুন।`;
}

/**
 * Gentle, non-billing Bengali notice for teacher/guardian portal writes when a
 * madrasa is in read-only mode (Spec §4.1 & §6.4 — never show billing/WhatsApp details to parents/teachers).
 */
export function formatPortalReadOnlyErrorMessageBn(): string {
  return "প্রতিষ্ঠানের সেবা নবায়ন প্রক্রিয়াধীন থাকায় এই মুহূর্তে নতুন তথ্য পাঠানো সাময়িকভাবে বন্ধ আছে। অনুগ্রহ করে মাদরাসা কর্তৃপক্ষের সাথে যোগাযোগ করুন।";
}

/**
 * Polite public notice when online admission submission is closed due to read-only / suspended subscription (Spec §4.3).
 */
export function formatPublicAdmissionClosedMessageBn(): string {
  return "বর্তমানে এই মাদরাসার অনলাইন ভর্তি আবেদন সাময়িকভাবে বন্ধ আছে। অনুগ্রহ করে মাদরাসা অফিসের সাথে যোগাযোগ করুন।";
}

export function formatExpiringSoonBannerBn(
  status: "trial" | "paid",
  daysLeft: number,
  endsAt: string,
  whatsappNumber?: string | null
): string {
  const dateBn = formatSubscriptionDateBn(endsAt);
  const wa = (whatsappNumber || DEFAULT_SUBSCRIPTION_SETTINGS.whatsappNumber).trim();
  if (status === "trial") {
    if (daysLeft <= 0) {
      return `আপনার ফ্রি ট্রায়ালের আজ শেষ দিন (${dateBn} পর্যন্ত)। চালিয়ে যেতে WhatsApp-এ যোগাযোগ করুন (${wa})।`;
    }
    return `আপনার ফ্রি ট্রায়ালের আর ${toBnNumber(daysLeft)} দিন বাকি (${dateBn} পর্যন্ত)। চালিয়ে যেতে WhatsApp-এ যোগাযোগ করুন (${wa})।`;
  }
  if (daysLeft <= 0) {
    return `আপনার সাবস্ক্রিপশনের মেয়াদ আজ শেষ হচ্ছে (${dateBn} পর্যন্ত)। নিরবচ্ছিন্ন সেবার জন্য WhatsApp-এ নবায়ন করুন (${wa})।`;
  }
  return `আপনার সাবস্ক্রিপশনের মেয়াদ আর ${toBnNumber(daysLeft)} দিন বাকি (${dateBn} পর্যন্ত)। নবায়নের জন্য WhatsApp-এ যোগাযোগ করুন (${wa})।`;
}

export function formatGraceBannerBn(
  graceDaysLeft: number,
  graceEndsAt: string,
  whatsappNumber?: string | null
): string {
  const dateBn = formatSubscriptionDateBn(graceEndsAt);
  const wa = (whatsappNumber || DEFAULT_SUBSCRIPTION_SETTINGS.whatsappNumber).trim();
  if (graceDaysLeft <= 0) {
    return `মেয়াদ শেষ হয়েছে — আজ (${dateBn}) গ্রেস পিরিয়ডের শেষ দিন; নবায়ন না করলে আগামীকাল থেকে নতুন তথ্য যোগ করা বন্ধ হয়ে যাবে (WhatsApp: ${wa})।`;
  }
  return `মেয়াদ শেষ হয়েছে, আর ${toBnNumber(graceDaysLeft)} দিনের মধ্যে (${dateBn} পর্যন্ত) নবায়ন না করলে নতুন তথ্য যোগ করা বন্ধ হয়ে যাবে (WhatsApp: ${wa})।`;
}

export function formatReadOnlyBannerBn(whatsappNumber?: string | null): string {
  const wa = (whatsappNumber || DEFAULT_SUBSCRIPTION_SETTINGS.whatsappNumber).trim();
  return `মেয়াদ শেষ হওয়ায় নতুন তথ্য যোগ/বদল বন্ধ আছে। সব তথ্য দেখা ও print করা যাবে। চালু করতে WhatsApp করুন (${wa})।`;
}

export function formatWarnOnlyBannerBn(whatsappNumber?: string | null): string {
  const wa = (whatsappNumber || DEFAULT_SUBSCRIPTION_SETTINGS.whatsappNumber).trim();
  return `আপনার সাবস্ক্রিপশনের মেয়াদ শেষ হয়েছে। নিরবচ্ছিন্ন সেবার জন্য অনুগ্রহ করে দ্রুত নবায়ন করুন (WhatsApp: ${wa})।`;
}

export function buildSubscriptionWhatsAppUrl(
  whatsappNumber?: string | null,
  madrasaName?: string | null,
  slug?: string | null
): string {
  const raw = String(whatsappNumber || DEFAULT_SUBSCRIPTION_SETTINGS.whatsappNumber).replace(
    /[^\d]/g,
    ""
  );
  const normalized = raw.startsWith("0") ? `88${raw}` : raw || "8801600989555";
  const parts = ["আসসালামু আলাইকুম, QawmiERP সাবস্ক্রিপশন নবায়ন/চালু করার বিষয়ে যোগাযোগ করছি।"];
  if (madrasaName) parts.push(`মাদরাসা: ${madrasaName}`);
  if (slug) parts.push(`স্লাগ: ${slug}`);
  return `https://wa.me/${normalized}?text=${encodeURIComponent(parts.join(" "))}`;
}

// -----------------------------------------------------------------------------
// Normalization & Parsing Helpers
// -----------------------------------------------------------------------------

export function normalizeSubscriptionStatus(
  raw: unknown,
  fallback: SubscriptionStatus = "trial"
): SubscriptionStatus {
  const v = String(raw || "").trim().toLowerCase();
  if (
    v === "trial" ||
    v === "paid" ||
    v === "unpaid" ||
    v === "suspended" ||
    v === "free" ||
    v === "lifetime"
  ) {
    return v;
  }
  return fallback;
}

export function normalizeExpiryBehavior(
  raw: unknown,
  fallback: ExpiryBehavior | null = "read_only"
): ExpiryBehavior | null {
  if (raw === null || raw === undefined || raw === "") return fallback;
  const v = String(raw).trim().toLowerCase();
  if (v === "read_only" || v === "blocked" || v === "warn_only") {
    return v;
  }
  return fallback;
}

export function normalizePaymentMethod(raw: unknown): PaymentMethod | null {
  const v = String(raw || "").trim().toLowerCase();
  if (
    v === "bkash" ||
    v === "nagad" ||
    v === "bank" ||
    v === "cash" ||
    v === "sslcommerz" ||
    v === "other"
  ) {
    return v;
  }
  return null;
}

export function normalizeBillingCycle(raw: unknown): BillingCycle | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const v = String(raw).trim().toLowerCase();
  if (v === "monthly" || v === "yearly" || v === "custom") return v;
  return null;
}

export function normalizePlanSlug(raw: unknown): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function parseReminderDaysInput(raw: unknown): number[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === "string") {
    list = raw.split(/[,\s]+/).filter(Boolean);
  }
  const uniq = new Set<number>();
  for (const item of list) {
    const n = Number(item);
    if (Number.isInteger(n) && n >= 0 && n <= 365) {
      uniq.add(n);
    }
  }
  return Array.from(uniq).sort((a, b) => b - a);
}

export function mergeSubscriptionSettings(
  partial?: Partial<SubscriptionPlatformSettings> | null
): SubscriptionPlatformSettings {
  const s = partial || {};
  const trialDaysDefault =
    typeof s.trialDaysDefault === "number" &&
    Number.isFinite(s.trialDaysDefault) &&
    s.trialDaysDefault >= 0
      ? Math.trunc(s.trialDaysDefault)
      : DEFAULT_SUBSCRIPTION_SETTINGS.trialDaysDefault;
  const graceDaysDefault =
    typeof s.graceDaysDefault === "number" &&
    Number.isFinite(s.graceDaysDefault) &&
    s.graceDaysDefault >= 0
      ? Math.trunc(s.graceDaysDefault)
      : DEFAULT_SUBSCRIPTION_SETTINGS.graceDaysDefault;
  const expiryBehaviorDefault =
    normalizeExpiryBehavior(
      s.expiryBehaviorDefault,
      DEFAULT_SUBSCRIPTION_SETTINGS.expiryBehaviorDefault
    ) || DEFAULT_SUBSCRIPTION_SETTINGS.expiryBehaviorDefault;
  const reminderDays =
    Array.isArray(s.reminderDays) && s.reminderDays.length > 0
      ? parseReminderDaysInput(s.reminderDays)
      : [...DEFAULT_SUBSCRIPTION_SETTINGS.reminderDays];
  const enforcementEnabled =
    typeof s.enforcementEnabled === "boolean"
      ? s.enforcementEnabled
      : DEFAULT_SUBSCRIPTION_SETTINGS.enforcementEnabled;
  const whatsappNumber =
    typeof s.whatsappNumber === "string" && s.whatsappNumber.trim()
      ? s.whatsappNumber.trim()
      : DEFAULT_SUBSCRIPTION_SETTINGS.whatsappNumber;
  const contactHoursBn =
    typeof s.contactHoursBn === "string" && s.contactHoursBn.trim()
      ? s.contactHoursBn.trim()
      : DEFAULT_SUBSCRIPTION_SETTINGS.contactHoursBn;
  const bannerShowDaysBefore =
    typeof s.bannerShowDaysBefore === "number" &&
    Number.isFinite(s.bannerShowDaysBefore) &&
    s.bannerShowDaysBefore >= 0
      ? Math.trunc(s.bannerShowDaysBefore)
      : DEFAULT_SUBSCRIPTION_SETTINGS.bannerShowDaysBefore;
  const reminderEnableWhatsapp =
    typeof s.reminderEnableWhatsapp === "boolean"
      ? s.reminderEnableWhatsapp
      : DEFAULT_SUBSCRIPTION_SETTINGS.reminderEnableWhatsapp;
  const reminderEnableSms =
    typeof s.reminderEnableSms === "boolean"
      ? s.reminderEnableSms
      : DEFAULT_SUBSCRIPTION_SETTINGS.reminderEnableSms;

  return {
    trialDaysDefault,
    graceDaysDefault,
    expiryBehaviorDefault,
    reminderDays,
    enforcementEnabled,
    whatsappNumber,
    contactHoursBn,
    bannerShowDaysBefore,
    reminderEnableWhatsapp,
    reminderEnableSms,
  };
}

export function parsePlatformSettingsRows(
  rows: Array<{ key?: string; value?: unknown }> | null | undefined
): SubscriptionPlatformSettings {
  const partial: Partial<SubscriptionPlatformSettings> = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = String(row?.key || "");
    const val = row?.value;
    switch (key) {
      case PLATFORM_SETTING_KEYS.TRIAL_DAYS_DEFAULT:
        if (val !== null && val !== undefined && Number.isFinite(Number(val))) {
          partial.trialDaysDefault = Math.trunc(Number(val));
        }
        break;
      case PLATFORM_SETTING_KEYS.GRACE_DAYS_DEFAULT:
        if (val !== null && val !== undefined && Number.isFinite(Number(val))) {
          partial.graceDaysDefault = Math.trunc(Number(val));
        }
        break;
      case PLATFORM_SETTING_KEYS.EXPIRY_BEHAVIOR_DEFAULT: {
        const eb = normalizeExpiryBehavior(val, null);
        if (eb) partial.expiryBehaviorDefault = eb;
        break;
      }
      case PLATFORM_SETTING_KEYS.REMINDER_DAYS:
        if (Array.isArray(val) || typeof val === "string") {
          const parsed = parseReminderDaysInput(val);
          if (parsed.length > 0) partial.reminderDays = parsed;
        }
        break;
      case PLATFORM_SETTING_KEYS.ENFORCEMENT_ENABLED:
        if (typeof val === "boolean") {
          partial.enforcementEnabled = val;
        } else if (val === "true" || val === "false") {
          partial.enforcementEnabled = val === "true";
        }
        break;
      case PLATFORM_SETTING_KEYS.WHATSAPP_NUMBER:
        if (typeof val === "string" && val.trim()) {
          partial.whatsappNumber = val.trim();
        }
        break;
      case PLATFORM_SETTING_KEYS.CONTACT_HOURS_BN:
        if (typeof val === "string" && val.trim()) {
          partial.contactHoursBn = val.trim();
        }
        break;
      case PLATFORM_SETTING_KEYS.BANNER_SHOW_DAYS_BEFORE:
        if (val !== null && val !== undefined && Number.isFinite(Number(val))) {
          partial.bannerShowDaysBefore = Math.trunc(Number(val));
        }
        break;
      case PLATFORM_SETTING_KEYS.REMINDER_ENABLE_WHATSAPP:
        if (typeof val === "boolean") {
          partial.reminderEnableWhatsapp = val;
        } else if (val === "true" || val === "false") {
          partial.reminderEnableWhatsapp = val === "true";
        }
        break;
      case PLATFORM_SETTING_KEYS.REMINDER_ENABLE_SMS:
        if (typeof val === "boolean") {
          partial.reminderEnableSms = val;
        } else if (val === "true" || val === "false") {
          partial.reminderEnableSms = val === "true";
        }
        break;
      default:
        break;
    }
  }
  return mergeSubscriptionSettings(partial);
}

export function normalizePlanRow(row: Record<string, any>): SubscriptionPlanRecord {
  const rawModules = row.allowed_modules;
  let allowedModules: string[] | null = null;
  if (Array.isArray(rawModules)) {
    allowedModules = sanitizeModuleIdList(rawModules);
  }
  return {
    id: String(row.id),
    slug: String(row.slug || ""),
    name_bn: String(row.name_bn || ""),
    name_en: String(row.name_en || ""),
    description_bn: row.description_bn != null ? String(row.description_bn) : null,
    student_limit:
      row.student_limit !== null && row.student_limit !== undefined
        ? Number(row.student_limit)
        : null,
    teacher_limit:
      row.teacher_limit !== null && row.teacher_limit !== undefined
        ? Number(row.teacher_limit)
        : null,
    branch_limit:
      row.branch_limit !== null && row.branch_limit !== undefined
        ? Number(row.branch_limit)
        : null,
    allowed_modules: allowedModules,
    price_monthly:
      row.price_monthly !== null && row.price_monthly !== undefined
        ? Number(row.price_monthly)
        : null,
    price_yearly:
      row.price_yearly !== null && row.price_yearly !== undefined
        ? Number(row.price_yearly)
        : null,
    trial_days:
      row.trial_days !== null && row.trial_days !== undefined ? Number(row.trial_days) : null,
    grace_days:
      row.grace_days !== null && row.grace_days !== undefined ? Number(row.grace_days) : null,
    expiry_behavior: normalizeExpiryBehavior(row.expiry_behavior, null),
    is_active: row.is_active !== false,
    is_default_trial: row.is_default_trial === true,
    sort_order: Number.isFinite(Number(row.sort_order)) ? Number(row.sort_order) : 0,
    created_at: row.created_at ? String(row.created_at) : undefined,
    updated_at: row.updated_at ? String(row.updated_at) : undefined,
  };
}

export function normalizeSubscriptionRow(row: Record<string, any>): MadrasaSubscriptionRecord {
  return {
    id: String(row.id),
    madrasa_id: String(row.madrasa_id),
    plan_id: row.plan_id ? String(row.plan_id) : null,
    status: normalizeSubscriptionStatus(row.status, "trial"),
    trial_started_at: row.trial_started_at ? String(row.trial_started_at) : null,
    trial_ends_at: row.trial_ends_at ? String(row.trial_ends_at) : null,
    current_period_start: row.current_period_start ? String(row.current_period_start) : null,
    current_period_end: row.current_period_end ? String(row.current_period_end) : null,
    grace_ends_at: row.grace_ends_at ? String(row.grace_ends_at) : null,
    student_limit_override:
      row.student_limit_override !== null && row.student_limit_override !== undefined
        ? Number(row.student_limit_override)
        : null,
    price_override_monthly:
      row.price_override_monthly !== null && row.price_override_monthly !== undefined
        ? Number(row.price_override_monthly)
        : null,
    discount_percent:
      row.discount_percent !== null && row.discount_percent !== undefined
        ? Number(row.discount_percent)
        : null,
    discount_note: row.discount_note != null ? String(row.discount_note) : null,
    expiry_behavior_override: normalizeExpiryBehavior(row.expiry_behavior_override, null),
    enforcement_override: row.enforcement_override === "off" ? "off" : null,
    billing_cycle: normalizeBillingCycle(row.billing_cycle),
    next_billing_date: row.next_billing_date ? String(row.next_billing_date).slice(0, 10) : null,
    auto_renew_note: row.auto_renew_note != null ? String(row.auto_renew_note) : null,
    grandfathered: row.grandfathered === true,
    admin_note: row.admin_note != null ? String(row.admin_note) : null,
    status_changed_at: row.status_changed_at ? String(row.status_changed_at) : null,
    status_changed_by: row.status_changed_by ? String(row.status_changed_by) : null,
    created_at: row.created_at ? String(row.created_at) : undefined,
    updated_at: row.updated_at ? String(row.updated_at) : undefined,
  };
}

// -----------------------------------------------------------------------------
// Sequential Payment Receipt Serial (`SUB-00001`, platform-wide max+1)
// -----------------------------------------------------------------------------

export function parsePaymentReceiptSeq(receiptNo: string | null | undefined): number {
  const m = /^SUB-(\d+)$/i.exec(String(receiptNo || "").trim());
  if (!m) return 0;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

export function formatPaymentReceiptNo(nextSeq: number): string {
  const safe = Math.max(1, Math.trunc(nextSeq));
  return `SUB-${String(safe).padStart(5, "0")}`;
}

// -----------------------------------------------------------------------------
// Payment Period Computation (Asia/Dhaka dates)
// -----------------------------------------------------------------------------

export interface ComputePaymentPeriodInput {
  /** Existing paid period end (if still active in future, renewal extends seamlessly without losing days). */
  currentPeriodEnd?: string | null;
  /** Payment receipt date (ISO or YYYY-MM-DD or Date); defaults to `now`. */
  paidAt?: string | Date | null;
  duration: PaymentDurationPreset;
  customStartDate?: string | null;
  customEndDate?: string | null;
  now?: Date;
}

export interface ComputedPaymentPeriod {
  periodStart: string;
  periodEnd: string;
  nextBillingDate: string;
  billingCycle: BillingCycle;
  startDateDhaka: string;
  endDateDhaka: string;
}

export function computePaymentPeriod(
  input: ComputePaymentPeriodInput
): { ok: true; data: ComputedPaymentPeriod } | { ok: false; error: string } {
  const now = input.now || new Date();
  const baseDay = toDhakaDateStringFrom(input.paidAt || now) || toDhakaDateString(now);

  if (input.duration === "custom") {
    const startDay = toDhakaDateStringFrom(input.customStartDate || baseDay);
    const endDay = toDhakaDateStringFrom(input.customEndDate);
    if (!startDay || !ISO_DATE_RE.test(startDay) || dhakaDayNumber(startDay) === null) {
      return { ok: false, error: "সঠিক শুরুর তারিখ দিন।" };
    }
    if (!endDay || !ISO_DATE_RE.test(endDay) || dhakaDayNumber(endDay) === null) {
      return { ok: false, error: "সঠিক শেষের তারিখ দিন।" };
    }
    if ((diffDhakaDays(endDay, startDay) ?? -1) < 0) {
      return { ok: false, error: "শেষের তারিখ শুরুর তারিখের আগে হতে পারবে না।" };
    }
    return {
      ok: true,
      data: {
        periodStart: startOfDhakaDayIso(startDay),
        periodEnd: endOfDhakaDayIso(endDay),
        nextBillingDate: addDhakaDays(endDay, 1),
        billingCycle: "custom",
        startDateDhaka: startDay,
        endDateDhaka: endDay,
      },
    };
  }

  const monthsByPreset: Record<Exclude<PaymentDurationPreset, "custom">, number> = {
    "1m": 1,
    "3m": 3,
    "6m": 6,
    "1y": 12,
  };
  const months = monthsByPreset[input.duration];
  if (!months) {
    return { ok: false, error: "অবৈধ মেয়াদ নির্বাচন করা হয়েছে।" };
  }

  // If currently within an active paid period (>= baseDay in Dhaka), extend seamlessly from the day after currentPeriodEnd
  const existingEndDay = input.currentPeriodEnd
    ? toDhakaDateStringFrom(input.currentPeriodEnd)
    : "";
  const hasActiveFuturePeriod =
    Boolean(existingEndDay) && (diffDhakaDays(existingEndDay, baseDay) ?? -1) >= 0;

  let startDay: string;
  let endDay: string;

  if (hasActiveFuturePeriod) {
    startDay = addDhakaDays(existingEndDay, 1);
    endDay = addDhakaMonths(existingEndDay, months);
  } else {
    startDay = baseDay;
    // Inclusive calendar month: starting Jan 1 for 1m ends Jan 31 (next billing Feb 1);
    // starting Jan 15 for 1m ends Feb 14 (next billing Feb 15).
    const nextBilling = addDhakaMonths(startDay, months);
    endDay = addDhakaDays(nextBilling, -1);
  }

  const billingCycle: BillingCycle =
    input.duration === "1m" ? "monthly" : input.duration === "1y" ? "yearly" : "custom";

  return {
    ok: true,
    data: {
      periodStart: startOfDhakaDayIso(startDay),
      periodEnd: endOfDhakaDayIso(endDay),
      nextBillingDate: addDhakaDays(endDay, 1),
      billingCycle,
      startDateDhaka: startDay,
      endDateDhaka: endDay,
    },
  };
}

// -----------------------------------------------------------------------------
// Schema Missing Detection (Fail-Soft Pre-Migration)
// -----------------------------------------------------------------------------

export function isSubscriptionSchemaMissingError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || err.details || "");
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    code === "42703" ||
    code === "PGRST204" ||
    /does not exist|could not find the table|relation .* does not exist|schema cache/i.test(msg)
  );
}

// -----------------------------------------------------------------------------
// Core Pure Evaluator — Spec §2.6 `computeEffectiveSubscription`
// -----------------------------------------------------------------------------

export function computeEffectiveSubscription(
  subscription: MadrasaSubscriptionRecord | null | undefined,
  plan: SubscriptionPlanRecord | null | undefined,
  settings?: Partial<SubscriptionPlatformSettings> | null,
  now: Date = new Date()
): EffectiveSubscription {
  const cfg = mergeSubscriptionSettings(settings);

  // Fail-soft when no subscription row exists: treat as grandfathered lifetime with full access
  if (!subscription) {
    return {
      status: "lifetime",
      phase: "lifetime",
      access: "full",
      daysLeft: null,
      endsAt: null,
      graceEndsAt: null,
      studentLimit: null,
      allowedModules: null,
      expiryBehavior: cfg.expiryBehaviorDefault,
      enforcementBypassed: false,
      grandfathered: true,
      planId: null,
      planSlug: null,
      planNameBn: null,
      banner: null,
    };
  }

  const status = normalizeSubscriptionStatus(subscription.status, "trial");
  const studentLimit =
    subscription.student_limit_override !== null &&
    subscription.student_limit_override !== undefined
      ? subscription.student_limit_override
      : plan?.student_limit ?? null;
  const allowedModules =
    plan && Array.isArray(plan.allowed_modules) ? [...plan.allowed_modules] : null;
  const expiryBehavior: ExpiryBehavior =
    normalizeExpiryBehavior(
      subscription.expiry_behavior_override,
      normalizeExpiryBehavior(plan?.expiry_behavior, cfg.expiryBehaviorDefault)
    ) || cfg.expiryBehaviorDefault;
  const graceDays =
    plan?.grace_days !== null && plan?.grace_days !== undefined
      ? Math.max(0, Math.trunc(plan.grace_days))
      : cfg.graceDaysDefault;
  const enforcementBypassed =
    subscription.enforcement_override === "off" || cfg.enforcementEnabled === false;

  const base = {
    status,
    studentLimit,
    allowedModules,
    expiryBehavior,
    enforcementBypassed,
    grandfathered: subscription.grandfathered === true,
    planId: plan?.id ?? subscription.plan_id ?? null,
    planSlug: plan?.slug ?? null,
    planNameBn: plan?.name_bn ?? null,
  };

  // 1. Free / Lifetime -> always full access, no expiry, no banner
  if (status === "free" || status === "lifetime") {
    return {
      ...base,
      phase: status,
      access: "full",
      daysLeft: null,
      endsAt: null,
      graceEndsAt: null,
      banner: null,
    };
  }

  // 2. Billing-suspended -> blocked unless enforcement is bypassed (kill switch / override off)
  if (status === "suspended") {
    return {
      ...base,
      phase: "suspended",
      access: enforcementBypassed ? "full" : "blocked",
      daysLeft: null,
      endsAt: subscription.current_period_end || subscription.trial_ends_at || null,
      graceEndsAt: subscription.grace_ends_at || null,
      banner: enforcementBypassed
        ? null
        : {
            level: "danger",
            messageBn: formatSuspendedErrorMessageBn(cfg.whatsappNumber),
          },
    };
  }

  // Helper for post-grace expired access + banner based on expiryBehavior
  const buildExpiredResult = (
    endsAt: string | null,
    graceEndsAt: string | null,
    daysLeft: number | null
  ): EffectiveSubscription => {
    if (enforcementBypassed) {
      return {
        ...base,
        phase: "expired",
        access: "full",
        daysLeft,
        endsAt,
        graceEndsAt,
        banner: null,
      };
    }
    if (expiryBehavior === "blocked") {
      return {
        ...base,
        phase: "expired",
        access: "blocked",
        daysLeft,
        endsAt,
        graceEndsAt,
        banner: {
          level: "danger",
          messageBn: formatBlockedErrorMessageBn(cfg.whatsappNumber),
        },
      };
    }
    if (expiryBehavior === "warn_only") {
      return {
        ...base,
        phase: "expired",
        access: "full",
        daysLeft,
        endsAt,
        graceEndsAt,
        banner: {
          level: "warning",
          messageBn: formatWarnOnlyBannerBn(cfg.whatsappNumber),
        },
      };
    }
    return {
      ...base,
      phase: "expired",
      access: "read_only",
      daysLeft,
      endsAt,
      graceEndsAt,
      banner: {
        level: "danger",
        messageBn: formatReadOnlyBannerBn(cfg.whatsappNumber),
      },
    };
  };

  // 3. Stored status `unpaid` -> behaves as post-grace expired (spec §2.6)
  if (status === "unpaid") {
    const refEnd = subscription.current_period_end || subscription.trial_ends_at || null;
    const days = refEnd ? diffDhakaDays(refEnd, now) : null;
    return buildExpiredResult(refEnd, subscription.grace_ends_at || null, days);
  }

  // 4. `trial` or `paid` -> evaluate against Asia/Dhaka end date + grace window
  const endsAt = status === "trial" ? subscription.trial_ends_at : subscription.current_period_end;
  if (!endsAt) {
    return {
      ...base,
      phase: status,
      access: "full",
      daysLeft: null,
      endsAt: null,
      graceEndsAt: subscription.grace_ends_at || null,
      banner: null,
    };
  }

  const endDayStr = toDhakaDateStringFrom(endsAt);
  const computedGraceEndsAt =
    subscription.grace_ends_at ||
    (endDayStr && graceDays > 0 ? endOfDhakaDayIso(addDhakaDays(endDayStr, graceDays)) : endsAt);

  const daysToEnd = diffDhakaDays(endsAt, now);
  if (daysToEnd === null) {
    // Malformed date in DB -> fail-soft full access
    return {
      ...base,
      phase: status,
      access: "full",
      daysLeft: null,
      endsAt,
      graceEndsAt: computedGraceEndsAt,
      banner: null,
    };
  }

  // 4a. Within period (including full final Dhaka day when daysToEnd === 0)
  if (daysToEnd >= 0) {
    let banner: SubscriptionBanner | null = null;
    if (!enforcementBypassed && daysToEnd <= cfg.bannerShowDaysBefore) {
      banner = {
        level: daysToEnd <= 3 ? "warning" : "info",
        messageBn: formatExpiringSoonBannerBn(status, daysToEnd, endsAt, cfg.whatsappNumber),
      };
    }
    return {
      ...base,
      phase: status,
      access: "full",
      daysLeft: daysToEnd,
      endsAt,
      graceEndsAt: computedGraceEndsAt,
      banner,
    };
  }

  // 4b. Past period end -> check grace window (including full final grace Dhaka day)
  const hasGraceWindow = Boolean(subscription.grace_ends_at) || graceDays > 0;
  if (hasGraceWindow && computedGraceEndsAt) {
    const daysToGraceEnd = diffDhakaDays(computedGraceEndsAt, now);
    if (daysToGraceEnd !== null && daysToGraceEnd >= 0) {
      return {
        ...base,
        phase: "grace",
        access: "full",
        daysLeft: daysToGraceEnd,
        endsAt,
        graceEndsAt: computedGraceEndsAt,
        banner: enforcementBypassed
          ? null
          : {
              level: "danger",
              messageBn: formatGraceBannerBn(daysToGraceEnd, computedGraceEndsAt, cfg.whatsappNumber),
            },
      };
    }
  }

  // 4c. Grace ended -> expired according to expiryBehavior
  return buildExpiredResult(endsAt, computedGraceEndsAt, daysToEnd);
}

// -----------------------------------------------------------------------------
// Shared Platform Panel DTOs (pure types; safe for client components)
// -----------------------------------------------------------------------------

export interface MadrasaSubscriptionBundle {
  schemaReady: boolean;
  subscription: MadrasaSubscriptionRecord | null;
  plan: SubscriptionPlanRecord | null;
  settings: SubscriptionPlatformSettings;
  effective: EffectiveSubscription;
}

export interface PlatformSubscriptionListRow {
  madrasa_id: string;
  madrasa_name: string;
  slug: string | null;
  contact_email: string | null;
  platform_status: string;
  student_count: number;
  subscription: MadrasaSubscriptionRecord | null;
  plan: SubscriptionPlanRecord | null;
  effective: EffectiveSubscription;
  last_payment: {
    id: string;
    receipt_no: string;
    amount: number;
    method: PaymentMethod;
    paid_at: string;
  } | null;
}

export interface PlatformSubscriptionsSummary {
  totalMadrasas: number;
  trialCount: number;
  paidCount: number;
  unpaidCount: number;
  graceCount: number;
  readOnlyCount: number;
  suspendedCount: number;
  freeOrLifetimeCount: number;
  expiringThisMonthCount: number;
  collectedThisMonthAmount: number;
}

export interface PlatformSubscriptionDetailData {
  schemaReady: boolean;
  subscription: MadrasaSubscriptionRecord | null;
  plan: SubscriptionPlanRecord | null;
  effective: EffectiveSubscription;
  settings: SubscriptionPlatformSettings;
  plans: SubscriptionPlanRecord[];
  payments: SubscriptionPaymentRecord[];
  events: SubscriptionEventRecord[];
  studentCount: number;
  websiteSlug: string | null;
}

// -----------------------------------------------------------------------------
// Batch 29C: Reminder Due Evaluation, Dedup, Bengali Templates, Channels & CSV
// (Strictly pure & client-safe)
// -----------------------------------------------------------------------------

export interface DhakaClockParts {
  dateStr: string;
  hour: number;
  minute: number;
}

/** Extracts Asia/Dhaka (UTC+06:00, DST-free) calendar date, hour, and minute. */
export function getDhakaClockParts(date: Date = new Date()): DhakaClockParts {
  const shifted = new Date(date.getTime() + 6 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return {
    dateStr: `${y}-${m}-${d}`,
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

/**
 * Daily 09:00 AM Asia/Dhaka due check for platform-level `subscription_lifecycle` job (Spec §5).
 * - Before 09:00 AM Asia/Dhaka -> NOT due (`false`).
 * - At or after 09:00 AM Asia/Dhaka -> due (`true`) unless a clean run already completed
 *   today at or after 09:00 AM Dhaka (`lastRunAt`).
 */
export function isSubscriptionLifecycleDailyDue(
  now: Date = new Date(),
  lastRunAt?: string | null,
  dailyHourDhaka: number = SUBSCRIPTION_LIFECYCLE_DAILY_HOUR_DHAKA
): boolean {
  const current = getDhakaClockParts(now);
  if (current.hour < dailyHourDhaka) {
    return false;
  }
  if (!lastRunAt) {
    return true;
  }
  const parsedLast = new Date(lastRunAt);
  if (Number.isNaN(parsedLast.getTime())) {
    return true;
  }
  const last = getDhakaClockParts(parsedLast);
  if (last.dateStr === current.dateStr && last.hour >= dailyHourDhaka) {
    return false;
  }
  return true;
}

export interface SubscriptionReminderDueMatch {
  due: boolean;
  phase: "trial" | "paid" | null;
  daysLeft: number | null;
  endsAt: string | null;
  endsAtDate: string | null;
}

/**
 * Evaluates whether a madrasa subscription is due for a scheduled expiry reminder today
 * in Asia/Dhaka calendar days (Spec §5: matches `settings.reminderDays`, default [7, 3, 1, 0]).
 * Skips bypassed (kill switch off / override off), free, lifetime, suspended, and already-expired rows.
 */
export function resolveSubscriptionReminderDue(
  subscription: MadrasaSubscriptionRecord | null | undefined,
  plan: SubscriptionPlanRecord | null | undefined,
  settingsInput?: Partial<SubscriptionPlatformSettings> | null,
  now: Date = new Date()
): SubscriptionReminderDueMatch {
  if (!subscription) {
    return { due: false, phase: null, daysLeft: null, endsAt: null, endsAtDate: null };
  }
  const settings = mergeSubscriptionSettings(settingsInput);
  const effective = computeEffectiveSubscription(subscription, plan, settings, now);
  if (effective.enforcementBypassed) {
    return { due: false, phase: null, daysLeft: null, endsAt: null, endsAtDate: null };
  }
  if (subscription.status !== "trial" && subscription.status !== "paid") {
    return { due: false, phase: null, daysLeft: null, endsAt: null, endsAtDate: null };
  }

  const endsAt =
    subscription.status === "trial"
      ? subscription.trial_ends_at
      : subscription.current_period_end;
  if (!endsAt) {
    return { due: false, phase: subscription.status, daysLeft: null, endsAt: null, endsAtDate: null };
  }

  const daysLeft = diffDhakaDays(endsAt, now);
  const endsAtDate = toDhakaDateStringFrom(endsAt) || null;
  if (daysLeft === null || daysLeft < 0 || !endsAtDate) {
    return { due: false, phase: subscription.status, daysLeft, endsAt, endsAtDate };
  }

  const due = settings.reminderDays.includes(daysLeft);
  return {
    due,
    phase: subscription.status,
    daysLeft,
    endsAt,
    endsAtDate,
  };
}

export function buildSubscriptionReminderDedupKey(
  endsAtDate: string,
  reminderDay: number
): string {
  return `${String(endsAtDate || "").trim()}:${Math.trunc(reminderDay)}`;
}

/**
 * Checks whether an automatic `reminder_sent` event has already been recorded for
 * `(madrasaId, endsAtDate, reminderDay)` so reminders are strictly sent once per milestone.
 */
export function hasReminderAlreadySent(
  events: Array<{
    madrasa_id?: string | null;
    event_type?: string | null;
    metadata?: Record<string, any> | null;
  }>,
  madrasaId: string,
  endsAtDate: string,
  reminderDay: number
): boolean {
  const targetKey = buildSubscriptionReminderDedupKey(endsAtDate, reminderDay);
  for (const ev of events) {
    if (String(ev?.madrasa_id || "") !== madrasaId) continue;
    if (String(ev?.event_type || "") !== "reminder_sent") continue;
    const meta = ev?.metadata && typeof ev.metadata === "object" ? ev.metadata : null;
    if (!meta || meta.manual === true) continue;
    if (String(meta.dedup_key || "") === targetKey) return true;
    if (
      String(meta.ends_at_date || "") === endsAtDate &&
      meta.reminder_day !== undefined &&
      meta.reminder_day !== null &&
      Number(meta.reminder_day) === reminderDay
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether a lifecycle housekeeping event (`expired`, `grace_started`, `read_only_started`)
 * has already been written for `(madrasaId, eventType, milestoneDate)`.
 */
export function hasLifecycleEventForDate(
  events: Array<{
    madrasa_id?: string | null;
    event_type?: string | null;
    metadata?: Record<string, any> | null;
  }>,
  madrasaId: string,
  eventType: "expired" | "grace_started" | "read_only_started",
  milestoneDate: string
): boolean {
  for (const ev of events) {
    if (String(ev?.madrasa_id || "") !== madrasaId) continue;
    if (String(ev?.event_type || "") !== eventType) continue;
    const meta = ev?.metadata && typeof ev.metadata === "object" ? ev.metadata : null;
    if (!meta) continue;
    if (
      String(meta.milestone_date || "") === milestoneDate ||
      String(meta.period_end_date || "") === milestoneDate ||
      String(meta.grace_end_date || "") === milestoneDate
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Builds the Bengali subscription expiry reminder subject & body (Spec §5).
 * Strictly omits monetary amounts / Taka figures so Telegram and all channels receive
 * only a general renewal notice pointing admins to the dashboard panel & WhatsApp contact.
 */
export function buildSubscriptionReminderMessageBn(params: {
  madrasaName: string;
  status: SubscriptionStatus;
  endsAt?: string | null;
  daysLeft?: number | null;
  whatsappNumber?: string | null;
  contactHoursBn?: string | null;
}): { subject: string; body: string } {
  const name = String(params.madrasaName || "আপনার মাদরাসা").trim();
  const wa = (params.whatsappNumber || DEFAULT_SUBSCRIPTION_SETTINGS.whatsappNumber).trim();
  const hours = params.contactHoursBn?.trim() ? `, ${params.contactHoursBn.trim()}` : "";
  const isTrial = params.status === "trial";
  const label = isTrial ? "ফ্রি ট্রায়াল" : "সাবস্ক্রিপশন";
  const dateBn = params.endsAt ? formatSubscriptionDateBn(params.endsAt) : "";

  const subject = isTrial
    ? `সাবস্ক্রিপশন রিমাইন্ডার — ফ্রি ট্রায়ালের মেয়াদ (${name})`
    : `সাবস্ক্রিপশন রিমাইন্ডার — মেয়াদ নবায়ন (${name})`;

  if (params.endsAt && typeof params.daysLeft === "number" && Number.isFinite(params.daysLeft)) {
    const d = Math.trunc(params.daysLeft);
    if (d > 0) {
      return {
        subject,
        body: `আসসালামু আলাইকুম, "${name}"-এর ${label}-এর আর ${toBnNumber(d)} দিন বাকি (${dateBn} পর্যন্ত)। নিরবচ্ছিন্ন সেবার জন্য ড্যাশবোর্ড প্যানেল দেখুন এবং নবায়ন করতে কর্তৃপক্ষের সাথে যোগাযোগ করুন (WhatsApp: ${wa}${hours})।`,
      };
    }
    if (d === 0) {
      return {
        subject,
        body: `আসসালামু আলাইকুম, "${name}"-এর ${label}-এর আজ শেষ দিন (${dateBn} পর্যন্ত)। নিরবচ্ছিন্ন সেবার জন্য ড্যাশবোর্ড প্যানেল দেখুন এবং নবায়ন করতে কর্তৃপক্ষের সাথে যোগাযোগ করুন (WhatsApp: ${wa}${hours})।`,
      };
    }
    return {
      subject,
      body: `আসসালামু আলাইকুম, "${name}"-এর ${label}-এর মেয়াদ ${dateBn} তারিখে শেষ হয়েছে (${toBnNumber(Math.abs(d))} দিন অতিক্রান্ত)। সেবা পুনরায় পূর্ণভাবে চালু রাখতে ড্যাশবোর্ড প্যানেল দেখুন এবং যোগাযোগ করুন (WhatsApp: ${wa}${hours})।`,
    };
  }

  return {
    subject,
    body: `আসসালামু আলাইকুম, "${name}"-এর সাবস্ক্রিপশন হালনাগাদ তথ্যের জন্য অনুগ্রহ করে ড্যাশবোর্ড প্যানেল দেখুন এবং প্রয়োজনে কর্তৃপক্ষের সাথে যোগাযোগ করুন (WhatsApp: ${wa}${hours})।`,
  };
}

/**
 * Resolves reminder delivery channels for a madrasa (Spec §5):
 * - Always delivers `in_app` to admin users.
 * - Filters the madrasa's configured external channel chain to exclude paid channels
 *   (`whatsapp`, `sms`) by default unless explicitly opted-in via platform settings.
 */
export function resolveSubscriptionReminderChannels(
  configuredChain: readonly NotificationChannel[],
  platformSettings: Pick<
    SubscriptionPlatformSettings,
    "reminderEnableWhatsapp" | "reminderEnableSms"
  >
): { inApp: boolean; externalChannels: NotificationChannel[] } {
  const seen = new Set<NotificationChannel>();
  const externalChannels: NotificationChannel[] = [];
  for (const ch of configuredChain) {
    if (ch === "in_app") continue;
    if (ch === "whatsapp" && !platformSettings.reminderEnableWhatsapp) continue;
    if (ch === "sms" && !platformSettings.reminderEnableSms) continue;
    if (!seen.has(ch)) {
      seen.add(ch);
      externalChannels.push(ch);
    }
  }
  return {
    inApp: true,
    externalChannels,
  };
}

function escapeCsvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  // Neutralize spreadsheet formula injection on untrusted text values
  if (/^[=+@\t\r]/.test(text) || /^-[^\d]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/**
 * Exports filtered/selected platform subscription rows as UTF-8 BOM CSV (Spec §3.1).
 */
export function buildPlatformSubscriptionsCsv(rows: readonly PlatformSubscriptionListRow[]): string {
  const header = [
    "মাদরাসা আইডি",
    "মাদরাসার নাম",
    "স্লাগ",
    "যোগাযোগ ইমেইল",
    "অবস্থা",
    "কার্যকর অ্যাক্সেস",
    "প্যাকেজ",
    "ছাত্র সংখ্যা",
    "ছাত্র সীমা",
    "মেয়াদ শেষ",
    "গ্রেস শেষ",
    "বাকি দিন",
    "শেষ পেমেন্ট (টাকা)",
    "শেষ পেমেন্ট মাধ্যম",
    "শেষ পেমেন্ট তারিখ",
    "এনফোর্সমেন্ট বাইপাস",
  ];

  const lines: string[] = [header.map(escapeCsvCell).join(",")];
  for (const row of rows) {
    const endsAtDate = row.effective.endsAt ? toDhakaDateStringFrom(row.effective.endsAt) : "";
    const graceEndDate = row.effective.graceEndsAt
      ? toDhakaDateStringFrom(row.effective.graceEndsAt)
      : "";
    const lastPayDate = row.last_payment?.paid_at
      ? toDhakaDateStringFrom(row.last_payment.paid_at)
      : "";
    const daysLeftVal =
      row.effective.phase === "free" || row.effective.phase === "lifetime"
        ? "সীমাহীন"
        : row.effective.daysLeft !== null
          ? String(row.effective.daysLeft)
          : "";

    const cols = [
      row.madrasa_id,
      row.madrasa_name,
      row.slug || "",
      row.contact_email || "",
      SUBSCRIPTION_PHASE_LABEL_BN[row.effective.phase],
      SUBSCRIPTION_ACCESS_LABEL_BN[row.effective.access],
      row.plan?.name_bn || (row.effective.grandfathered ? "Grandfathered" : "কাস্টম"),
      String(row.student_count),
      row.effective.studentLimit !== null ? String(row.effective.studentLimit) : "সীমাহীন",
      endsAtDate,
      graceEndDate,
      daysLeftVal,
      row.last_payment ? String(row.last_payment.amount) : "",
      row.last_payment ? PAYMENT_METHOD_LABEL_BN[row.last_payment.method] : "",
      lastPayDate,
      row.effective.enforcementBypassed ? "হ্যাঁ" : "না",
    ];
    lines.push(cols.map(escapeCsvCell).join(","));
  }

  return `\uFEFF${lines.join("\r\n")}`;
}


