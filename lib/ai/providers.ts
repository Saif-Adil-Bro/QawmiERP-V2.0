import { toDhakaDateString } from "@/lib/date-utils";

/**
 * ============================================================================
 * Batch 31A — AI Provider Abstraction, SSRF Validator, Settings & Quota (Pure)
 * ============================================================================
 *
 * Strictly pure TypeScript — safe to import from BOTH client components
 * (`/dashboard/settings/ai`, Platform panel) and server modules
 * (`lib/ai/provider-server.ts`, route handlers, server actions).
 * ZERO Node.js or server-only imports here.
 */

export type AiProviderKind = "gemini" | "openrouter" | "custom";
export type MadrasaAiProviderChoice = "platform_default" | AiProviderKind;
export type AiFeatureKind = "assistant" | "question_builder";

export const AI_PROVIDERS: readonly AiProviderKind[] = [
  "gemini",
  "openrouter",
  "custom",
] as const;

export const MADRASA_AI_PROVIDER_CHOICES: readonly MadrasaAiProviderChoice[] = [
  "platform_default",
  "gemini",
  "openrouter",
  "custom",
] as const;

export const AI_FEATURES: readonly AiFeatureKind[] = [
  "assistant",
  "question_builder",
] as const;

/** Default OpenAI-compatible endpoints (no new SDK dependency needed). */
export const AI_DEFAULT_ENDPOINTS: Readonly<Record<"gemini" | "openrouter", string>> = {
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  openrouter: "https://openrouter.ai/api/v1",
};

/** Default model suggestions (never hardcoded at runtime — overridden by setting/env). */
export const AI_DEFAULT_MODELS: Readonly<Record<AiProviderKind, string>> = {
  gemini: "gemini-2.5-flash",
  openrouter: "openrouter/free",
  custom: "",
};

/** Standard upstream timeout (Spec §2: 60s). */
export const AI_REQUEST_TIMEOUT_MS = 60_000;

/** Lightweight connection-test timeout. */
export const AI_CONNECTION_TEST_TIMEOUT_MS = 15_000;

export const AI_PROVIDER_META: Readonly<
  Record<
    AiProviderKind,
    {
      provider: AiProviderKind;
      labelBn: string;
      shortLabel: string;
      envVars: readonly string[];
      descriptionBn: string;
    }
  >
> = {
  gemini: {
    provider: "gemini",
    labelBn: "Google Gemini (OpenAI-Compatible)",
    shortLabel: "Gemini",
    envVars: ["GEMINI_API_KEY"],
    descriptionBn:
      "Google AI Studio-এর Gemini Flash মডেল (OpenAI-compatible endpoint, নতুন SDK ছাড়াই)।",
  },
  openrouter: {
    provider: "openrouter",
    labelBn: "OpenRouter",
    shortLabel: "OpenRouter",
    envVars: ["OPENROUTER_API_KEY"],
    descriptionBn:
      "OpenRouter API-এর মাধ্যমে ফ্রি/পেইড মডেল (বিদ্যমান OPENROUTER_API_KEY ও AI_MODEL_NAME)।",
  },
  custom: {
    provider: "custom",
    labelBn: "Custom (OpenAI-Compatible HTTPS API)",
    shortLabel: "Custom API",
    envVars: ["AI_CUSTOM_API_KEY"],
    descriptionBn:
      "যেকোনো নিরাপদ HTTPS OpenAI-compatible এন্ডপয়েন্ট (যেমন Groq, Together, DeepSeek ইত্যাদি)।",
  },
};

export const AI_PLATFORM_SETTING_KEYS = {
  DEFAULT_PROVIDER: "ai.default_provider",
  GEMINI_MODEL: "ai.gemini_model",
  OPENROUTER_MODEL: "ai.openrouter_model",
  CUSTOM_NAME: "ai.custom_name",
  CUSTOM_BASE_URL: "ai.custom_base_url",
  CUSTOM_MODEL: "ai.custom_model",
  FALLBACK_ENABLED: "ai.fallback_enabled",
  SHOW_PROVIDER_BADGE: "ai.show_provider_badge",
  QUOTA_MADRASA_DAILY: "ai.quota_madrasa_daily",
  QUOTA_USER_DAILY: "ai.quota_user_daily",
  QUOTA_BUILDER_MADRASA_DAILY: "ai.quota_builder_madrasa_daily",
  QUOTA_OWN_KEY_USER_DAILY: "ai.quota_own_key_user_daily",
} as const;

export interface AiPlatformSettings {
  defaultProvider: AiProviderKind;
  geminiModel: string;
  openrouterModel: string;
  customName: string;
  customBaseUrl: string;
  customModel: string;
  /** Platform-key fallback toggle (default ON; own-key failures NEVER fall back to platform key). */
  fallbackEnabled: boolean;
  /** Optional UI badge showing which provider answered. */
  showProviderBadge: boolean;
  /** Default daily request cap per madrasa when using platform key (Spec §4: 100). */
  quotaMadrasaDaily: number;
  /** Default daily request cap per user when using platform key (Spec §4: 30). */
  quotaUserDaily: number;
  /** Default daily question-builder cap per madrasa when using platform key (Spec §4: 20). */
  quotaBuilderMadrasaDaily: number;
  /** Abuse-protection per-user daily cap when madrasa uses its OWN API key (Spec §4: 60). */
  quotaOwnKeyUserDaily: number;
}

export const DEFAULT_AI_PLATFORM_SETTINGS: Readonly<AiPlatformSettings> = {
  defaultProvider: "gemini",
  geminiModel: AI_DEFAULT_MODELS.gemini,
  openrouterModel: AI_DEFAULT_MODELS.openrouter,
  customName: "",
  customBaseUrl: "",
  customModel: "",
  fallbackEnabled: true,
  showProviderBadge: true,
  quotaMadrasaDaily: 100,
  quotaUserDaily: 30,
  quotaBuilderMadrasaDaily: 20,
  quotaOwnKeyUserDaily: 60,
};

export interface AiProviderConfigStatus {
  provider: AiProviderKind;
  configured: boolean;
  envVars: string[];
  noteBn: string;
}

/**
 * Client-safe representation of a madrasa's AI settings.
 * NEVER carries `api_key_encrypted` or any plaintext key — only `hasApiKey` + `maskedKeyLast4`.
 */
export interface MadrasaAiSettingsPublic {
  madrasaId: string;
  provider: MadrasaAiProviderChoice;
  model: string;
  baseUrl: string;
  hasApiKey: boolean;
  /** Masked display like `"••••1a2b"` or `null` when no key is stored. */
  maskedKey: string | null;
  quotaMadrasaDailyOverride: number | null;
  quotaUserDailyOverride: number | null;
  quotaBuilderDailyOverride: number | null;
  updatedAt: string | null;
}

export interface MadrasaAiSettingsInternal {
  madrasaId: string;
  provider: MadrasaAiProviderChoice;
  model: string | null;
  baseUrl: string | null;
  apiKeyEncrypted: string | null;
  apiKeyLast4: string | null;
  quotaMadrasaDailyOverride: number | null;
  quotaUserDailyOverride: number | null;
  quotaBuilderDailyOverride: number | null;
  updatedAt: string | null;
}

export interface AiDailyUsageCounts {
  madrasaTotal: number;
  madrasaBuilder: number;
  userTotal: number;
  userOwnKeyTotal: number;
}

export interface AiEffectiveQuotaLimits {
  madrasaDaily: number;
  userDaily: number;
  builderDaily: number;
  ownKeyUserDaily: number;
}

export interface AiQuotaDecision {
  allowed: boolean;
  code?: "AI_MADRASA_QUOTA_EXCEEDED" | "AI_USER_QUOTA_EXCEEDED" | "AI_BUILDER_QUOTA_EXCEEDED" | "AI_OWN_KEY_RATE_LIMIT";
  error?: string;
  usesOwnKey: boolean;
  counts: AiDailyUsageCounts;
  limits: AiEffectiveQuotaLimits;
  remainingMadrasa: number | null;
  remainingUser: number;
  remainingBuilder: number | null;
  failSoft?: boolean;
}

export interface PlatformAiUsageSummary {
  schemaReady: boolean;
  dhakaDate: string;
  dhakaMonth: string;
  todayTotal: number;
  monthTotal: number;
  byProviderToday: Record<AiProviderKind, number>;
  byProviderMonth: Record<AiProviderKind, number>;
  byMadrasa: Array<{
    madrasaId: string;
    madrasaName: string;
    todayCount: number;
    monthCount: number;
    ownKeyMonthCount: number;
    platformKeyMonthCount: number;
  }>;
}

// =============================================================================
// Normalizers & Masking Helpers
// =============================================================================

export function normalizeAiProviderKind(
  raw: unknown,
  fallback: AiProviderKind = "gemini"
): AiProviderKind {
  const clean = String(raw ?? "").trim().toLowerCase();
  if (clean === "gemini" || clean === "google" || clean === "google_gemini") return "gemini";
  if (clean === "openrouter" || clean === "open_router") return "openrouter";
  if (clean === "custom" || clean === "openai_compatible") return "custom";
  return fallback;
}

export function parseAiProviderKindStrict(raw: unknown): AiProviderKind | null {
  const clean = String(raw ?? "").trim().toLowerCase();
  if (clean === "gemini") return "gemini";
  if (clean === "openrouter") return "openrouter";
  if (clean === "custom") return "custom";
  return null;
}

export function normalizeMadrasaAiProviderChoice(
  raw: unknown,
  fallback: MadrasaAiProviderChoice = "platform_default"
): MadrasaAiProviderChoice {
  const clean = String(raw ?? "").trim().toLowerCase();
  if (clean === "platform_default" || clean === "default" || clean === "") {
    return "platform_default";
  }
  const strict = parseAiProviderKindStrict(clean);
  return strict || fallback;
}

export function parseMadrasaAiProviderChoiceStrict(
  raw: unknown
): MadrasaAiProviderChoice | null {
  const clean = String(raw ?? "").trim().toLowerCase();
  if (clean === "platform_default") return "platform_default";
  return parseAiProviderKindStrict(clean);
}

/**
 * Extracts strictly the last 4 visible characters of an API key (never prefix/full key).
 */
export function extractApiKeyLast4(rawKey: string | null | undefined): string | null {
  const clean = String(rawKey || "").trim();
  if (!clean) return null;
  if (clean.length <= 4) return "****";
  return clean.slice(-4);
}

export function formatMaskedApiKey(last4: string | null | undefined): string | null {
  const clean = String(last4 || "").trim();
  if (!clean) return null;
  return `••••${clean.slice(-4)}`;
}

export function toPublicMadrasaAiSettings(
  madrasaId: string,
  row: MadrasaAiSettingsInternal | null | undefined
): MadrasaAiSettingsPublic {
  if (!row) {
    return {
      madrasaId,
      provider: "platform_default",
      model: "",
      baseUrl: "",
      hasApiKey: false,
      maskedKey: null,
      quotaMadrasaDailyOverride: null,
      quotaUserDailyOverride: null,
      quotaBuilderDailyOverride: null,
      updatedAt: null,
    };
  }
  const hasKey = Boolean(row.apiKeyEncrypted);
  return {
    madrasaId,
    provider: normalizeMadrasaAiProviderChoice(row.provider, "platform_default"),
    model: String(row.model || "").trim(),
    baseUrl: String(row.baseUrl || "").trim(),
    hasApiKey: hasKey,
    maskedKey: hasKey ? formatMaskedApiKey(row.apiKeyLast4 || "****") : null,
    quotaMadrasaDailyOverride: row.quotaMadrasaDailyOverride,
    quotaUserDailyOverride: row.quotaUserDailyOverride,
    quotaBuilderDailyOverride: row.quotaBuilderDailyOverride,
    updatedAt: row.updatedAt || null,
  };
}

function parseIntSetting(raw: unknown, fallback: number, min = 0, max = 100_000): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.trunc(n);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function parseBoolSetting(raw: unknown, fallback: boolean): boolean {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const s = raw.trim().toLowerCase();
    if (s === "true" || s === "1" || s === "yes") return true;
    if (s === "false" || s === "0" || s === "no") return false;
  }
  if (typeof raw === "number") return raw !== 0;
  return fallback;
}

export function mergeAiPlatformSettings(
  partial?: Partial<AiPlatformSettings> | null
): AiPlatformSettings {
  const p = partial || {};
  return {
    defaultProvider: normalizeAiProviderKind(
      p.defaultProvider,
      DEFAULT_AI_PLATFORM_SETTINGS.defaultProvider
    ),
    geminiModel:
      typeof p.geminiModel === "string" && p.geminiModel.trim()
        ? p.geminiModel.trim()
        : DEFAULT_AI_PLATFORM_SETTINGS.geminiModel,
    openrouterModel:
      typeof p.openrouterModel === "string" && p.openrouterModel.trim()
        ? p.openrouterModel.trim()
        : DEFAULT_AI_PLATFORM_SETTINGS.openrouterModel,
    customName: typeof p.customName === "string" ? p.customName.trim().slice(0, 80) : "",
    customBaseUrl: typeof p.customBaseUrl === "string" ? p.customBaseUrl.trim() : "",
    customModel: typeof p.customModel === "string" ? p.customModel.trim().slice(0, 120) : "",
    fallbackEnabled:
      typeof p.fallbackEnabled === "boolean"
        ? p.fallbackEnabled
        : DEFAULT_AI_PLATFORM_SETTINGS.fallbackEnabled,
    showProviderBadge:
      typeof p.showProviderBadge === "boolean"
        ? p.showProviderBadge
        : DEFAULT_AI_PLATFORM_SETTINGS.showProviderBadge,
    quotaMadrasaDaily: parseIntSetting(
      p.quotaMadrasaDaily,
      DEFAULT_AI_PLATFORM_SETTINGS.quotaMadrasaDaily
    ),
    quotaUserDaily: parseIntSetting(
      p.quotaUserDaily,
      DEFAULT_AI_PLATFORM_SETTINGS.quotaUserDaily
    ),
    quotaBuilderMadrasaDaily: parseIntSetting(
      p.quotaBuilderMadrasaDaily,
      DEFAULT_AI_PLATFORM_SETTINGS.quotaBuilderMadrasaDaily
    ),
    quotaOwnKeyUserDaily: parseIntSetting(
      p.quotaOwnKeyUserDaily,
      DEFAULT_AI_PLATFORM_SETTINGS.quotaOwnKeyUserDaily
    ),
  };
}

export function parseAiPlatformSettingsRows(
  rows: Array<{ key?: unknown; value?: unknown }> | null | undefined
): AiPlatformSettings {
  const map = new Map<string, unknown>();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row && typeof row.key === "string") {
      map.set(row.key, row.value);
    }
  }

  return mergeAiPlatformSettings({
    defaultProvider: map.has(AI_PLATFORM_SETTING_KEYS.DEFAULT_PROVIDER)
      ? normalizeAiProviderKind(
          map.get(AI_PLATFORM_SETTING_KEYS.DEFAULT_PROVIDER),
          DEFAULT_AI_PLATFORM_SETTINGS.defaultProvider
        )
      : undefined,
    geminiModel: map.has(AI_PLATFORM_SETTING_KEYS.GEMINI_MODEL)
      ? String(map.get(AI_PLATFORM_SETTING_KEYS.GEMINI_MODEL) ?? "")
      : undefined,
    openrouterModel: map.has(AI_PLATFORM_SETTING_KEYS.OPENROUTER_MODEL)
      ? String(map.get(AI_PLATFORM_SETTING_KEYS.OPENROUTER_MODEL) ?? "")
      : undefined,
    customName: map.has(AI_PLATFORM_SETTING_KEYS.CUSTOM_NAME)
      ? String(map.get(AI_PLATFORM_SETTING_KEYS.CUSTOM_NAME) ?? "")
      : undefined,
    customBaseUrl: map.has(AI_PLATFORM_SETTING_KEYS.CUSTOM_BASE_URL)
      ? String(map.get(AI_PLATFORM_SETTING_KEYS.CUSTOM_BASE_URL) ?? "")
      : undefined,
    customModel: map.has(AI_PLATFORM_SETTING_KEYS.CUSTOM_MODEL)
      ? String(map.get(AI_PLATFORM_SETTING_KEYS.CUSTOM_MODEL) ?? "")
      : undefined,
    fallbackEnabled: map.has(AI_PLATFORM_SETTING_KEYS.FALLBACK_ENABLED)
      ? parseBoolSetting(
          map.get(AI_PLATFORM_SETTING_KEYS.FALLBACK_ENABLED),
          DEFAULT_AI_PLATFORM_SETTINGS.fallbackEnabled
        )
      : undefined,
    showProviderBadge: map.has(AI_PLATFORM_SETTING_KEYS.SHOW_PROVIDER_BADGE)
      ? parseBoolSetting(
          map.get(AI_PLATFORM_SETTING_KEYS.SHOW_PROVIDER_BADGE),
          DEFAULT_AI_PLATFORM_SETTINGS.showProviderBadge
        )
      : undefined,
    quotaMadrasaDaily: map.has(AI_PLATFORM_SETTING_KEYS.QUOTA_MADRASA_DAILY)
      ? parseIntSetting(
          map.get(AI_PLATFORM_SETTING_KEYS.QUOTA_MADRASA_DAILY),
          DEFAULT_AI_PLATFORM_SETTINGS.quotaMadrasaDaily
        )
      : undefined,
    quotaUserDaily: map.has(AI_PLATFORM_SETTING_KEYS.QUOTA_USER_DAILY)
      ? parseIntSetting(
          map.get(AI_PLATFORM_SETTING_KEYS.QUOTA_USER_DAILY),
          DEFAULT_AI_PLATFORM_SETTINGS.quotaUserDaily
        )
      : undefined,
    quotaBuilderMadrasaDaily: map.has(AI_PLATFORM_SETTING_KEYS.QUOTA_BUILDER_MADRASA_DAILY)
      ? parseIntSetting(
          map.get(AI_PLATFORM_SETTING_KEYS.QUOTA_BUILDER_MADRASA_DAILY),
          DEFAULT_AI_PLATFORM_SETTINGS.quotaBuilderMadrasaDaily
        )
      : undefined,
    quotaOwnKeyUserDaily: map.has(AI_PLATFORM_SETTING_KEYS.QUOTA_OWN_KEY_USER_DAILY)
      ? parseIntSetting(
          map.get(AI_PLATFORM_SETTING_KEYS.QUOTA_OWN_KEY_USER_DAILY),
          DEFAULT_AI_PLATFORM_SETTINGS.quotaOwnKeyUserDaily
        )
      : undefined,
  });
}

// =============================================================================
// Strict SSRF Validator for Custom AI Base URLs (Spec §2)
// =============================================================================

export type CustomAiUrlValidationResult =
  | { valid: true; normalizedUrl: string; hostname: string }
  | { valid: false; error: string };

/**
 * Checks whether an IPv4 address string falls in a private, loopback, link-local,
 * CGNAT, multicast, or otherwise non-routable range.
 */
export function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return true;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : NaN));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = nums;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud IMDS
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 0 && nums[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && nums[2] === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && nums[2] === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && nums[2] === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast & reserved (224.0.0.0/4, 240.0.0.0/4)
  return false;
}

/**
 * Checks whether an IPv6 address string is loopback, unspecified, link-local,
 * unique-local (fc00::/7), multicast, or IPv4-mapped private/loopback.
 */
export function isPrivateOrReservedIpv6(rawIp: string): boolean {
  const ip = rawIp.replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  if (!ip) return true;
  if (ip === "::" || ip === "::1") return true;
  if (ip.startsWith("fe8") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb")) {
    return true; // fe80::/10 link-local
  }
  if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // fc00::/7 unique local
  if (ip.startsWith("ff")) return true; // multicast
  if (ip.startsWith("::ffff:")) {
    const tail = ip.slice("::ffff:".length);
    if (/^\d+\.\d+\.\d+\.\d+$/.test(tail)) {
      return isPrivateOrReservedIpv4(tail);
    }
    // Hex-encoded mapped IPv4 e.g. ::ffff:7f00:1
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const mapped = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return isPrivateOrReservedIpv4(mapped);
    }
    return true;
  }
  if (ip.startsWith("2001:db8:")) return true; // documentation
  return false;
}

export function isDisallowedIpAddress(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, "").trim();
  if (clean.includes(":")) return isPrivateOrReservedIpv6(clean);
  return isPrivateOrReservedIpv4(clean);
}

/**
 * Validates a Custom AI OpenAI-compatible Base URL against SSRF (Spec §2):
 * - Strictly `https:` protocol only (no `http:`, `file:`, `javascript:`, etc.)
 * - No embedded credentials (`user:pass@host`)
 * - Rejects `localhost`, `*.localhost`, `*.local`, `*.internal`, cloud metadata hosts,
 *   single-label internal hostnames, all private/loopback/link-local/reserved IPv4 & IPv6,
 *   and alternative integer/octal/hex IP encodings.
 */
export function validateCustomAiBaseUrl(rawUrl: unknown): CustomAiUrlValidationResult {
  const raw = String(rawUrl ?? "").trim();
  if (!raw) {
    return { valid: false, error: "Custom API-এর জন্য একটি বৈধ https:// Base URL দিন।" };
  }
  if (raw.length > 512) {
    return { valid: false, error: "Base URL সর্বোচ্চ ৫১২ অক্ষরের মধ্যে হতে হবে।" };
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { valid: false, error: "Base URL-এর ফরম্যাট সঠিক নয়। https:// দিয়ে শুরু করুন।" };
  }

  if (parsed.protocol !== "https:") {
    return {
      valid: false,
      error: "নিরাপত্তার কারণে Custom AI Base URL অবশ্যই https:// হতে হবে।",
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      error: "Base URL-এ ইউজারনেম বা পাসওয়ার্ড দেওয়া যাবে না।",
    };
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) {
    return { valid: false, error: "Base URL-এ বৈধ ডোমেইন নাম পাওয়া যায়নি।" };
  }

  // Block localhost, local domains, metadata endpoints, and single-label internal hosts
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localdomain") ||
    host === "metadata" ||
    host === "metadata.google.internal" ||
    host === "host.docker.internal" ||
    host === "gateway.docker.internal"
  ) {
    return {
      valid: false,
      error: "নিরাপত্তার কারণে localhost বা লোকাল/ইন্টারনাল হোস্ট অনুমোদিত নয়।",
    };
  }

  // Block IPv6 literals outright (e.g. [::1], [fc00::1], [fe80::1])
  if (host.startsWith("[") || host.includes(":")) {
    return {
      valid: false,
      error: "নিরাপত্তার কারণে সরাসরি IPv6 ঠিকানা অনুমোদিত নয়; পাবলিক HTTPS ডোমেইন দিন।",
    };
  }

  // Block numeric/hex/octal IP encodings (e.g. 2130706433, 0x7f000001) and raw IPv4 addresses
  // that fall in private/loopback/link-local/reserved ranges (and raw numeric IPv4 in general if private)
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return {
      valid: false,
      error: "নিরাপত্তার কারণে সরাসরি সংখ্যাভিত্তিক IP ঠিকানা অনুমোদিত নয়।",
    };
  }

  if (/^[\d.]+$/.test(host)) {
    // Reject octal/ambiguous IPv4 segments (leading 0 like 0177.0.0.1) or any private/reserved IPv4
    const segs = host.split(".");
    if (
      segs.length !== 4 ||
      segs.some((s) => s.length > 1 && s.startsWith("0")) ||
      isPrivateOrReservedIpv4(host)
    ) {
      return {
        valid: false,
        error: "নিরাপত্তার কারণে প্রাইভেট, লুপব্যাক বা লোকাল IP ঠিকানা অনুমোদিত নয়।",
      };
    }
  } else if (!host.includes(".")) {
    // Single-label hostname like `https://ollama/v1` or `https://api`
    return {
      valid: false,
      error: "বৈধ পাবলিক ডোমেইন নাম (যেমন https://api.example.com/v1) দিন।",
    };
  }

  // Normalize without query/hash and without trailing slash
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  const normalizedUrl = `${parsed.origin}${cleanPath}`;

  return {
    valid: true,
    normalizedUrl,
    hostname: host,
  };
}

// =============================================================================
// Pure Provider Resolution Order (Spec §2)
// =============================================================================

export interface ResolvedAiEndpoint {
  provider: AiProviderKind;
  providerLabel: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  source: "madrasa" | "platform" | "env_fallback";
  usesOwnKey: boolean;
}

export type ResolveAiPlanResult =
  | {
      ok: true;
      primary: ResolvedAiEndpoint;
      /** Optional secondary platform provider (ONLY populated when platform key + fallbackEnabled). */
      fallback: ResolvedAiEndpoint | null;
      showProviderBadge: boolean;
    }
  | {
      ok: false;
      code: "AI_NOT_CONFIGURED";
      error: string;
    };

function buildPlatformEndpoint(
  provider: AiProviderKind,
  platformSettings: AiPlatformSettings,
  env: Record<string, string | undefined>,
  source: "platform" | "env_fallback"
): ResolvedAiEndpoint | null {
  if (provider === "gemini") {
    const key = (env.GEMINI_API_KEY || "").trim();
    if (!key) return null;
    const model =
      platformSettings.geminiModel.trim() ||
      (env.GEMINI_MODEL_NAME || "").trim() ||
      AI_DEFAULT_MODELS.gemini;
    return {
      provider: "gemini",
      providerLabel: AI_PROVIDER_META.gemini.shortLabel,
      baseUrl: AI_DEFAULT_ENDPOINTS.gemini,
      model,
      apiKey: key,
      source,
      usesOwnKey: false,
    };
  }

  if (provider === "openrouter") {
    const key = (env.OPENROUTER_API_KEY || "").trim();
    if (!key) return null;
    const baseUrl = (env.AI_BASE_URL || "").trim().replace(/\/+$/, "") || AI_DEFAULT_ENDPOINTS.openrouter;
    const model =
      platformSettings.openrouterModel.trim() ||
      (env.AI_MODEL_NAME || "").trim() ||
      AI_DEFAULT_MODELS.openrouter;
    return {
      provider: "openrouter",
      providerLabel: AI_PROVIDER_META.openrouter.shortLabel,
      baseUrl,
      model,
      apiKey: key,
      source,
      usesOwnKey: false,
    };
  }

  if (provider === "custom") {
    const key = (env.AI_CUSTOM_API_KEY || "").trim();
    const urlCheck = validateCustomAiBaseUrl(platformSettings.customBaseUrl);
    const model = platformSettings.customModel.trim();
    if (!key || !urlCheck.valid || !model) return null;
    return {
      provider: "custom",
      providerLabel: platformSettings.customName.trim() || AI_PROVIDER_META.custom.shortLabel,
      baseUrl: urlCheck.normalizedUrl,
      model,
      apiKey: key,
      source,
      usesOwnKey: false,
    };
  }

  return null;
}

/**
 * Pure resolution order (Spec §2):
 *   1. Madrasa's own setting (provider != 'platform_default' + decrypted API key present;
 *      for `custom`, SSRF-valid HTTPS base URL + model required). Own key NEVER gets a
 *      platform fallback so billing/cost boundaries stay unambiguous.
 *   2. Platform default provider (`platformSettings.defaultProvider`) using server env key.
 *      If `platformSettings.fallbackEnabled`, attaches secondary configured platform provider.
 *   3. Env fallback when platform default is unconfigured: Gemini key first, else OpenRouter key.
 *   4. Nothing configured -> fail-soft `{ ok: false, code: "AI_NOT_CONFIGURED", error }` (never throws).
 */
export function resolveAiProviderPlan(input: {
  platformSettings: AiPlatformSettings;
  madrasaSetting?: {
    provider: MadrasaAiProviderChoice;
    model?: string | null;
    baseUrl?: string | null;
    decryptedApiKey?: string | null;
  } | null;
  env: Record<string, string | undefined>;
}): ResolveAiPlanResult {
  const { platformSettings, madrasaSetting, env } = input;

  // 1. Madrasa's own configured provider + key
  if (
    madrasaSetting &&
    madrasaSetting.provider &&
    madrasaSetting.provider !== "platform_default" &&
    madrasaSetting.decryptedApiKey &&
    madrasaSetting.decryptedApiKey.trim()
  ) {
    const ownKey = madrasaSetting.decryptedApiKey.trim();
    const p = madrasaSetting.provider;

    if (p === "gemini") {
      const model =
        String(madrasaSetting.model || "").trim() ||
        platformSettings.geminiModel.trim() ||
        (env.GEMINI_MODEL_NAME || "").trim() ||
        AI_DEFAULT_MODELS.gemini;
      return {
        ok: true,
        primary: {
          provider: "gemini",
          providerLabel: AI_PROVIDER_META.gemini.shortLabel,
          baseUrl: AI_DEFAULT_ENDPOINTS.gemini,
          model,
          apiKey: ownKey,
          source: "madrasa",
          usesOwnKey: true,
        },
        fallback: null,
        showProviderBadge: platformSettings.showProviderBadge,
      };
    }

    if (p === "openrouter") {
      const model =
        String(madrasaSetting.model || "").trim() ||
        platformSettings.openrouterModel.trim() ||
        (env.AI_MODEL_NAME || "").trim() ||
        AI_DEFAULT_MODELS.openrouter;
      return {
        ok: true,
        primary: {
          provider: "openrouter",
          providerLabel: AI_PROVIDER_META.openrouter.shortLabel,
          baseUrl: AI_DEFAULT_ENDPOINTS.openrouter,
          model,
          apiKey: ownKey,
          source: "madrasa",
          usesOwnKey: true,
        },
        fallback: null,
        showProviderBadge: platformSettings.showProviderBadge,
      };
    }

    if (p === "custom") {
      const urlCheck = validateCustomAiBaseUrl(madrasaSetting.baseUrl);
      const model = String(madrasaSetting.model || "").trim();
      if (urlCheck.valid && model) {
        return {
          ok: true,
          primary: {
            provider: "custom",
            providerLabel: AI_PROVIDER_META.custom.shortLabel,
            baseUrl: urlCheck.normalizedUrl,
            model,
            apiKey: ownKey,
            source: "madrasa",
            usesOwnKey: true,
          },
          fallback: null,
          showProviderBadge: platformSettings.showProviderBadge,
        };
      }
    }
  }

  // 2. Platform default provider
  const platformPrimary = buildPlatformEndpoint(
    platformSettings.defaultProvider,
    platformSettings,
    env,
    "platform"
  );
  if (platformPrimary) {
    let fallback: ResolvedAiEndpoint | null = null;
    if (platformSettings.fallbackEnabled) {
      const candidates: AiProviderKind[] =
        platformPrimary.provider === "gemini"
          ? ["openrouter", "custom"]
          : platformPrimary.provider === "openrouter"
            ? ["gemini", "custom"]
            : ["gemini", "openrouter"];
      for (const candidate of candidates) {
        const ep = buildPlatformEndpoint(candidate, platformSettings, env, "env_fallback");
        if (ep) {
          fallback = ep;
          break;
        }
      }
    }
    return {
      ok: true,
      primary: platformPrimary,
      fallback,
      showProviderBadge: platformSettings.showProviderBadge,
    };
  }

  // 3. Env fallback: Gemini first, else OpenRouter (Spec §2)
  const geminiFallback = buildPlatformEndpoint("gemini", platformSettings, env, "env_fallback");
  if (geminiFallback) {
    const openrouterSecondary = platformSettings.fallbackEnabled
      ? buildPlatformEndpoint("openrouter", platformSettings, env, "env_fallback")
      : null;
    return {
      ok: true,
      primary: geminiFallback,
      fallback: openrouterSecondary,
      showProviderBadge: platformSettings.showProviderBadge,
    };
  }

  const openrouterFallback = buildPlatformEndpoint(
    "openrouter",
    platformSettings,
    env,
    "env_fallback"
  );
  if (openrouterFallback) {
    return {
      ok: true,
      primary: openrouterFallback,
      fallback: null,
      showProviderBadge: platformSettings.showProviderBadge,
    };
  }

  // 4. Fail-soft AI disabled message
  return {
    ok: false,
    code: "AI_NOT_CONFIGURED",
    error:
      "AI সার্ভিস বর্তমানে চালু বা কনফিগার করা নেই। প্ল্যাটফর্ম অ্যাডমিন অথবা মাদ্রাসা AI সেটিংস থেকে API কী কনফিগার করুন।",
  };
}

// =============================================================================
// Pure Asia/Dhaka Day Window & Quota Evaluator (Spec §4)
// =============================================================================

export function getDhakaDayAndMonthBoundsUtc(now: Date = new Date()): {
  dhakaDate: string;
  dhakaMonth: string;
  dayStartIso: string;
  dayEndIso: string;
  monthStartIso: string;
} {
  const dhakaDate = toDhakaDateString(now);
  const dhakaMonth = dhakaDate.slice(0, 7);
  // Asia/Dhaka is fixed UTC+06:00 (no DST)
  const dayStartIso = new Date(`${dhakaDate}T00:00:00.000+06:00`).toISOString();
  const dayEndIso = new Date(`${dhakaDate}T23:59:59.999+06:00`).toISOString();
  const monthStartIso = new Date(`${dhakaMonth}-01T00:00:00.000+06:00`).toISOString();
  return {
    dhakaDate,
    dhakaMonth,
    dayStartIso,
    dayEndIso,
    monthStartIso,
  };
}

export function resolveEffectiveAiQuotaLimits(
  platformSettings: AiPlatformSettings,
  madrasaOverrides?: {
    quotaMadrasaDailyOverride?: number | null;
    quotaUserDailyOverride?: number | null;
    quotaBuilderDailyOverride?: number | null;
  } | null
): AiEffectiveQuotaLimits {
  return {
    madrasaDaily:
      typeof madrasaOverrides?.quotaMadrasaDailyOverride === "number" &&
      madrasaOverrides.quotaMadrasaDailyOverride >= 0
        ? Math.trunc(madrasaOverrides.quotaMadrasaDailyOverride)
        : platformSettings.quotaMadrasaDaily,
    userDaily:
      typeof madrasaOverrides?.quotaUserDailyOverride === "number" &&
      madrasaOverrides.quotaUserDailyOverride >= 0
        ? Math.trunc(madrasaOverrides.quotaUserDailyOverride)
        : platformSettings.quotaUserDaily,
    builderDaily:
      typeof madrasaOverrides?.quotaBuilderDailyOverride === "number" &&
      madrasaOverrides.quotaBuilderDailyOverride >= 0
        ? Math.trunc(madrasaOverrides.quotaBuilderDailyOverride)
        : platformSettings.quotaBuilderMadrasaDaily,
    ownKeyUserDaily: platformSettings.quotaOwnKeyUserDaily,
  };
}

function toBnDigits(n: number): string {
  const digits = "০১২৩৪৫৬৭৮৯";
  return String(Math.max(0, Math.trunc(n))).replace(/\d/g, (d) => digits[Number(d)] ?? d);
}

/**
 * Pure daily quota evaluator (Spec §4):
 * - Own API key: platform madrasa/builder quotas DO NOT apply; ONLY abuse-protection
 *   per-user daily rate limit (`ownKeyUserDaily`, default 60/day) applies.
 * - Platform key: enforces per-user daily limit (default 30), feature=question_builder
 *   daily madrasa limit (default 20), and total madrasa daily limit (default 100).
 */
export function evaluateAiQuota(input: {
  feature: AiFeatureKind;
  usesOwnKey: boolean;
  counts: AiDailyUsageCounts;
  limits: AiEffectiveQuotaLimits;
}): AiQuotaDecision {
  const { feature, usesOwnKey, counts, limits } = input;

  if (usesOwnKey) {
    const remainingUser = Math.max(0, limits.ownKeyUserDaily - counts.userOwnKeyTotal);
    if (counts.userOwnKeyTotal >= limits.ownKeyUserDaily) {
      return {
        allowed: false,
        code: "AI_OWN_KEY_RATE_LIMIT",
        error: `আজকের জন্য আপনার ব্যক্তিগত AI ব্যবহারের দৈনিক সীমা (${toBnDigits(limits.ownKeyUserDaily)} বার) পূর্ণ হয়ে গেছে। আগামীকাল ঢাকা সময় রাত ১২টার পর আবার চেষ্টা করুন।`,
        usesOwnKey: true,
        counts,
        limits,
        remainingMadrasa: null,
        remainingUser: 0,
        remainingBuilder: null,
      };
    }

    return {
      allowed: true,
      usesOwnKey: true,
      counts,
      limits,
      remainingMadrasa: null,
      remainingUser,
      remainingBuilder: null,
    };
  }

  const remainingMadrasa = Math.max(0, limits.madrasaDaily - counts.madrasaTotal);
  const remainingUser = Math.max(0, limits.userDaily - counts.userTotal);
  const remainingBuilder = Math.max(0, limits.builderDaily - counts.madrasaBuilder);

  if (counts.userTotal >= limits.userDaily) {
    return {
      allowed: false,
      code: "AI_USER_QUOTA_EXCEEDED",
      error: `আজকের জন্য আপনার দৈনিক AI কোটা (${toBnDigits(limits.userDaily)} বার) শেষ হয়ে গেছে। নিরবচ্ছিন্ন ব্যবহারের জন্য মাদ্রাসা AI সেটিংসে নিজস্ব API কী বসাতে পারেন অথবা আগামীকাল আবার চেষ্টা করুন।`,
      usesOwnKey: false,
      counts,
      limits,
      remainingMadrasa,
      remainingUser: 0,
      remainingBuilder,
    };
  }

  if (feature === "question_builder" && counts.madrasaBuilder >= limits.builderDaily) {
    return {
      allowed: false,
      code: "AI_BUILDER_QUOTA_EXCEEDED",
      error: `আজকের জন্য প্রতিষ্ঠানের AI প্রশ্ন বিল্ডার কোটা (${toBnDigits(limits.builderDaily)} বার) শেষ হয়ে গেছে। আরও ব্যবহারের জন্য মাদ্রাসা AI সেটিংসে নিজস্ব API কী যুক্ত করুন।`,
      usesOwnKey: false,
      counts,
      limits,
      remainingMadrasa,
      remainingUser,
      remainingBuilder: 0,
    };
  }

  if (counts.madrasaTotal >= limits.madrasaDaily) {
    return {
      allowed: false,
      code: "AI_MADRASA_QUOTA_EXCEEDED",
      error: `আজকের জন্য আপনার প্রতিষ্ঠানের দৈনিক AI কোটা (${toBnDigits(limits.madrasaDaily)} বার) শেষ হয়ে গেছে। সীমাহীন ব্যবহারের জন্য /dashboard/settings/ai থেকে নিজস্ব API কী বসাতে পারেন।`,
      usesOwnKey: false,
      counts,
      limits,
      remainingMadrasa: 0,
      remainingUser,
      remainingBuilder,
    };
  }

  return {
    allowed: true,
    usesOwnKey: false,
    counts,
    limits,
    remainingMadrasa,
    remainingUser,
    remainingBuilder,
  };
}
