import crypto from "node:crypto";
import dns from "node:dns/promises";
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { isMissingTableError, logAuditEvent, type AuditEventInput } from "@/lib/audit-log";
import type { PlatformAdminActor } from "@/lib/platform-admin";
import { isSubscriptionSchemaMissingError } from "@/lib/subscription";
import {
  AI_CONNECTION_TEST_TIMEOUT_MS,
  AI_DEFAULT_ENDPOINTS,
  AI_DEFAULT_MODELS,
  AI_PLATFORM_SETTING_KEYS,
  AI_PROVIDER_META,
  AI_PROVIDERS,
  AI_REQUEST_TIMEOUT_MS,
  DEFAULT_AI_PLATFORM_SETTINGS,
  evaluateAiQuota,
  extractApiKeyLast4,
  getDhakaDayAndMonthBoundsUtc,
  isDisallowedIpAddress,
  mergeAiPlatformSettings,
  normalizeAiProviderKind,
  normalizeMadrasaAiProviderChoice,
  parseAiPlatformSettingsRows,
  parseAiProviderKindStrict,
  parseMadrasaAiProviderChoiceStrict,
  resolveAiProviderPlan,
  resolveEffectiveAiQuotaLimits,
  toPublicMadrasaAiSettings,
  validateCustomAiBaseUrl,
  type AiDailyUsageCounts,
  type AiEffectiveQuotaLimits,
  type AiFeatureKind,
  type AiPlatformSettings,
  type AiProviderConfigStatus,
  type AiProviderKind,
  type AiQuotaDecision,
  type MadrasaAiProviderChoice,
  type MadrasaAiSettingsInternal,
  type MadrasaAiSettingsPublic,
  type PlatformAiUsageSummary,
  type ResolveAiPlanResult,
  type ResolvedAiEndpoint,
} from "@/lib/ai/providers";
import {
  AI_DEFAULT_MARKS_BY_TYPE,
  aiQuestionBuilderRequestSchema,
  buildAiQuestionBuilderPrompts,
  parseAndValidateAiQuestionDrafts,
  type AiQuestionBuilderRequest,
  type AiQuestionDraftItem,
} from "@/lib/ai/question-builder";

/**
 * ============================================================================
 * Batch 31A — Server-Only AI Provider Resolver, Encryption, SSRF Guard & Quota
 * ============================================================================
 *
 * NEVER import this module from client components.
 * - Platform API keys live ONLY in server env (`GEMINI_API_KEY`, `OPENROUTER_API_KEY`,
 *   `AI_CUSTOM_API_KEY`) and are NEVER returned to clients, logs, or error bodies.
 * - Madrasa own keys are AES-256-GCM encrypted (`v1:iv:tag:cipher`, step-up pattern)
 *   using `AI_SETTINGS_SECRET` (fallback `STEP_UP_SECRET`). If NEITHER env secret is
 *   configured, saving own keys is refused with a clear Bengali message (no weak default).
 * - Quota checks use DB-side aggregate RPC / `HEAD` count queries (zero row scans) and
 *   fail-soft when `ai_usage_log` is not yet migrated so AI remains operational.
 */

// =============================================================================
// 1. AES-256-GCM Encryption for Madrasa Own API Keys (Spec §3)
// =============================================================================

export const AI_ENCRYPTION_SECRET_MISSING_BN =
  "সার্ভারে এনক্রিপশন সিক্রেট (AI_SETTINGS_SECRET বা STEP_UP_SECRET) কনফিগার করা নেই; তাই নিজস্ব API কী নিরাপদে সংরক্ষণ করা যাচ্ছে না। অনুগ্রহ করে প্ল্যাটফর্ম অ্যাডমিনের সাথে যোগাযোগ করুন।";

function getAiEncryptionSecretRaw(
  env: Record<string, string | undefined> = process.env
): string | null {
  const primary = (env.AI_SETTINGS_SECRET || "").trim();
  if (primary) return primary;
  const fallback = (env.STEP_UP_SECRET || "").trim();
  if (fallback) return fallback;
  return null;
}

export function hasAiEncryptionSecret(
  env: Record<string, string | undefined> = process.env
): boolean {
  return Boolean(getAiEncryptionSecretRaw(env));
}

function deriveAes256Key(secret: string): Buffer {
  return crypto.createHash("sha256").update(`qawmierp-ai-key-v1:${secret}`, "utf8").digest();
}

/**
 * Encrypts a madrasa's AI API key with AES-256-GCM (`v1:<ivHex>:<tagHex>:<cipherHex>`),
 * reusing the exact format of `lib/step-up-auth.ts`. Refuses to encrypt if neither
 * `AI_SETTINGS_SECRET` nor `STEP_UP_SECRET` is configured.
 */
export function encryptMadrasaAiApiKey(
  plainKey: string,
  env: Record<string, string | undefined> = process.env
): string {
  const secret = getAiEncryptionSecretRaw(env);
  if (!secret) {
    throw new Error("AI_ENCRYPTION_SECRET_MISSING");
  }
  const clean = String(plainKey || "").trim();
  if (!clean) {
    throw new Error("AI_API_KEY_EMPTY");
  }
  const key = deriveAes256Key(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

/**
 * Decrypts a madrasa's AI API key encrypted via `encryptMadrasaAiApiKey`.
 * Never includes ciphertext or plaintext in error messages.
 */
export function decryptMadrasaAiApiKey(
  encryptedPayload: string,
  env: Record<string, string | undefined> = process.env
): string {
  const secret = getAiEncryptionSecretRaw(env);
  if (!secret) {
    throw new Error("AI_ENCRYPTION_SECRET_MISSING");
  }
  const parts = String(encryptedPayload || "").split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("INVALID_ENCRYPTED_AI_KEY_FORMAT");
  }
  const [, ivHex, tagHex, cipherHex] = parts;
  if (!/^[0-9a-f]{24}$/i.test(ivHex) || !/^[0-9a-f]{32}$/i.test(tagHex)) {
    throw new Error("INVALID_ENCRYPTED_AI_KEY_FORMAT");
  }
  const key = deriveAes256Key(secret);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(cipherHex, "hex")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

// =============================================================================
// 2. SSRF-Safe Fetch & Safe Provider Error Mapping (Spec §2 & §3)
// =============================================================================

export type DnsLookupFn = (
  hostname: string
) => Promise<Array<{ address: string; family?: number }>>;

const defaultDnsLookup: DnsLookupFn = async (hostname: string) => {
  const res = await dns.lookup(hostname, { all: true });
  return Array.isArray(res) ? res : [];
};

/**
 * Validates a Custom AI endpoint URL syntactically AND resolves its DNS records
 * to block DNS rebinding into loopback, private, link-local, or cloud metadata IPs.
 */
export async function assertSafeCustomAiUrl(
  rawUrl: string,
  deps?: { dnsLookupFn?: DnsLookupFn }
): Promise<{ ok: true; normalizedUrl: string; hostname: string } | { ok: false; error: string }> {
  const syntax = validateCustomAiBaseUrl(rawUrl);
  if (!syntax.valid) {
    return { ok: false, error: syntax.error };
  }

  // Literal public IPv4 already validated by validateCustomAiBaseUrl; resolve domain names via DNS
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(syntax.hostname)) {
    try {
      const lookup = deps?.dnsLookupFn || defaultDnsLookup;
      const records = await lookup(syntax.hostname);
      if (!records || records.length === 0) {
        return {
          ok: false,
          error: "Custom API ডোমেইনটির DNS ঠিকানা পাওয়া যায়নি।",
        };
      }
      for (const rec of records) {
        if (!rec?.address || isDisallowedIpAddress(rec.address)) {
          return {
            ok: false,
            error: "নিরাপত্তার কারণে প্রাইভেট বা লোকাল নেটওয়ার্কে নির্দেশিত ডোমেইন অনুমোদিত নয়।",
          };
        }
      }
    } catch {
      return {
        ok: false,
        error: "Custom API ডোমেইন যাচাই করা যায়নি। সঠিক পাবলিক HTTPS ঠিকানা দিন।",
      };
    }
  }

  return {
    ok: true,
    normalizedUrl: syntax.normalizedUrl,
    hostname: syntax.hostname,
  };
}

/**
 * Creates a fetch wrapper for custom OpenAI-compatible AI providers:
 * - Re-checks URL + DNS against SSRF before dispatch
 * - Sets `redirect: "manual"` and rejects 3xx redirects (Spec §2: no redirect follow)
 * - Enforces request timeout (default 60s)
 */
export function createSsrfSafeAiFetch(options?: {
  timeoutMs?: number;
  baseFetch?: typeof fetch;
  dnsLookupFn?: DnsLookupFn;
}): typeof fetch {
  const timeoutMs = options?.timeoutMs ?? AI_REQUEST_TIMEOUT_MS;
  const fetchImpl = options?.baseFetch || fetch;

  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const targetUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    const safe = await assertSafeCustomAiUrl(targetUrl, {
      dnsLookupFn: options?.dnsLookupFn,
    });
    if (!safe.ok) {
      throw new Error(`SSRF_BLOCKED:${safe.error}`);
    }

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const mergedSignal =
      init?.signal && typeof AbortSignal.any === "function"
        ? AbortSignal.any([init.signal, timeoutSignal])
        : init?.signal || timeoutSignal;

    const res = await fetchImpl(targetUrl, {
      ...init,
      redirect: "manual",
      signal: mergedSignal,
    });

    if (res.status >= 300 && res.status < 400) {
      throw new Error("SSRF_REDIRECT_BLOCKED");
    }

    return res;
  }) as typeof fetch;
}

/**
 * Maps upstream AI HTTP status codes or errors into safe Bengali user messages.
 * NEVER exposes raw `responseBody`, API keys, or custom endpoint URLs (Spec §3).
 */
export function formatSafeAiProviderErrorBn(
  statusOrErr: number | unknown,
  providerLabel?: string
): string {
  const label = providerLabel ? ` (${providerLabel})` : "";
  if (typeof statusOrErr === "number") {
    if (statusOrErr === 401 || statusOrErr === 403) {
      return `AI API কী অবৈধ বা অনুমোদিত নয়${label}। অনুগ্রহ করে সেটিংস যাচাই করুন।`;
    }
    if (statusOrErr === 404) {
      return `নির্বাচিত AI মডেল বা এন্ডপয়েন্ট পাওয়া যায়নি${label}। মডেলের নাম যাচাই করুন।`;
    }
    if (statusOrErr === 429) {
      return `AI সার্ভিসের অনুরোধ সীমা সাময়িকভাবে পূর্ণ হয়েছে${label}। একটু পর আবার চেষ্টা করুন।`;
    }
    if (statusOrErr >= 500) {
      return `AI সার্ভিস সাময়িকভাবে ব্যস্ত বা অনুপলব্ধ আছে${label}। কিছুক্ষণ পর আবার চেষ্টা করুন।`;
    }
    return `AI সার্ভিস থেকে উত্তর পাওয়া যায়নি${label} (HTTP ${statusOrErr})।`;
  }

  const errObj = statusOrErr as any;
  const msg = String(errObj?.message || "");
  if (msg.startsWith("SSRF_BLOCKED:")) {
    return msg.slice("SSRF_BLOCKED:".length);
  }
  if (msg === "SSRF_REDIRECT_BLOCKED") {
    return "নিরাপত্তার কারণে Custom AI সার্ভারে রিডাইরেক্ট অনুমোদিত নয়। সরাসরি চূড়ান্ত HTTPS এন্ডপয়েন্ট দিন।";
  }
  if (errObj?.name === "TimeoutError" || /timeout|aborted/i.test(msg)) {
    return `AI সার্ভিস থেকে সাড়া আসতে বেশি সময় লাগছে${label}। আবার চেষ্টা করুন।`;
  }
  const statusCode = Number(errObj?.statusCode || errObj?.status || 0);
  if (statusCode >= 400 && statusCode < 600) {
    return formatSafeAiProviderErrorBn(statusCode, providerLabel);
  }
  return `AI সার্ভিসের সাথে সংযোগ স্থাপন করা যায়নি${label}। কিছুক্ষণ পর আবার চেষ্টা করুন।`;
}

// =============================================================================
// 3. Platform AI Settings (`platform_settings`, Request-Cached, Fail-Soft)
// =============================================================================

const getRequestAiPlatformSettingsCache = cache(
  () => new Map<string, Promise<{ schemaReady: boolean; settings: AiPlatformSettings }>>()
);

export function invalidateAiPlatformSettingsCache(): void {
  try {
    getRequestAiPlatformSettingsCache().clear();
  } catch {
    // outside React request cache scope (e.g. unit test)
  }
}

async function loadAiPlatformSettingsUncached(
  dbClient?: any
): Promise<{ schemaReady: boolean; settings: AiPlatformSettings }> {
  try {
    const db = dbClient || (await createAdminClient());
    const { data, error } = await db
      .from("platform_settings")
      .select("key, value")
      .in("key", Object.values(AI_PLATFORM_SETTING_KEYS));

    if (error) {
      if (isSubscriptionSchemaMissingError(error) || isMissingTableError(error)) {
        return {
          schemaReady: false,
          settings: mergeAiPlatformSettings(DEFAULT_AI_PLATFORM_SETTINGS),
        };
      }
      console.warn("[ai-provider-server] loadAiPlatformSettings fail-soft:", error.message);
      return {
        schemaReady: true,
        settings: mergeAiPlatformSettings(DEFAULT_AI_PLATFORM_SETTINGS),
      };
    }

    return {
      schemaReady: true,
      settings: parseAiPlatformSettingsRows(Array.isArray(data) ? data : []),
    };
  } catch (err: any) {
    if (isSubscriptionSchemaMissingError(err) || isMissingTableError(err)) {
      return {
        schemaReady: false,
        settings: mergeAiPlatformSettings(DEFAULT_AI_PLATFORM_SETTINGS),
      };
    }
    console.warn("[ai-provider-server] loadAiPlatformSettings exception (fail-soft):", err?.message);
    return {
      schemaReady: false,
      settings: mergeAiPlatformSettings(DEFAULT_AI_PLATFORM_SETTINGS),
    };
  }
}

export async function getAiPlatformSettings(
  dbClient?: any
): Promise<{ schemaReady: boolean; settings: AiPlatformSettings }> {
  if (dbClient) {
    return loadAiPlatformSettingsUncached(dbClient);
  }
  const cacheMap = getRequestAiPlatformSettingsCache();
  const key = "global";
  let pending = cacheMap.get(key);
  if (!pending) {
    pending = loadAiPlatformSettingsUncached().catch(() => {
      cacheMap.delete(key);
      return {
        schemaReady: false,
        settings: mergeAiPlatformSettings(DEFAULT_AI_PLATFORM_SETTINGS),
      };
    });
    cacheMap.set(key, pending);
  }
  return pending;
}

/**
 * Returns ONLY boolean configured statuses + env var NAMES (never key values!).
 */
export function getAiProviderConfigStatus(
  env: Record<string, string | undefined> = process.env
): {
  providers: AiProviderConfigStatus[];
  encryptionSecretConfigured: boolean;
} {
  const providers: AiProviderConfigStatus[] = AI_PROVIDERS.map((provider) => {
    const meta = AI_PROVIDER_META[provider];
    let configured = false;
    let noteBn = "";
    if (provider === "gemini") {
      configured = Boolean((env.GEMINI_API_KEY || "").trim());
      noteBn = configured
        ? "GEMINI_API_KEY সার্ভারে সেট করা আছে।"
        : "GEMINI_API_KEY সেট করা নেই।";
    } else if (provider === "openrouter") {
      configured = Boolean((env.OPENROUTER_API_KEY || "").trim());
      noteBn = configured
        ? "OPENROUTER_API_KEY সার্ভারে সেট করা আছে।"
        : "OPENROUTER_API_KEY সেট করা নেই।";
    } else if (provider === "custom") {
      configured = Boolean((env.AI_CUSTOM_API_KEY || "").trim());
      noteBn = configured
        ? "AI_CUSTOM_API_KEY সার্ভারে সেট করা আছে।"
        : "AI_CUSTOM_API_KEY সেট করা নেই (কাস্টম প্ল্যাটফর্ম প্রোভাইডারের জন্য)।";
    }
    return {
      provider,
      configured,
      envVars: [...meta.envVars],
      noteBn,
    };
  });

  return {
    providers,
    encryptionSecretConfigured: hasAiEncryptionSecret(env),
  };
}

async function resolvePlatformAuditMadrasaId(
  db: any,
  actor: PlatformAdminActor,
  explicitMadrasaId?: string | null
): Promise<string> {
  if (explicitMadrasaId) return explicitMadrasaId;
  if (actor.madrasaId) return String(actor.madrasaId);
  try {
    const { data } = await db.from("madrasas").select("id").limit(1).maybeSingle();
    if (data?.id) return String(data.id);
  } catch {
    // non-fatal
  }
  return "";
}

export async function updateAiPlatformSettings(
  params: {
    actor: PlatformAdminActor;
    settings: Partial<AiPlatformSettings>;
  },
  deps?: {
    dbClient?: any;
    auditWriter?: (input: AuditEventInput) => Promise<unknown>;
    now?: Date;
  }
): Promise<{
  ok: boolean;
  settings?: AiPlatformSettings;
  error?: string;
  schemaMissing?: boolean;
}> {
  if (params.settings.defaultProvider !== undefined) {
    const strict = parseAiProviderKindStrict(params.settings.defaultProvider);
    if (!strict) {
      return { ok: false, error: "অবৈধ ডিফল্ট AI প্রোভাইডার নির্বাচন করা হয়েছে।" };
    }
  }

  const db = deps?.dbClient || (await createAdminClient());
  const nowIso = (deps?.now || new Date()).toISOString();

  const currentRes = await getAiPlatformSettings(db);
  if (!currentRes.schemaReady) {
    return {
      ok: false,
      schemaMissing: true,
      error:
        "platform_settings টেবিল এখনো তৈরি হয়নি — supabase_followup172_subscription_migration.sql রান করুন।",
    };
  }

  const merged = mergeAiPlatformSettings({
    ...currentRes.settings,
    ...params.settings,
  });

  if (merged.customBaseUrl) {
    const urlCheck = validateCustomAiBaseUrl(merged.customBaseUrl);
    if (!urlCheck.valid) {
      return { ok: false, error: urlCheck.error };
    }
    merged.customBaseUrl = urlCheck.normalizedUrl;
  }

  if (merged.defaultProvider === "custom") {
    if (!merged.customBaseUrl || !merged.customModel) {
      return {
        ok: false,
        error: "ডিফল্ট প্রোভাইডার Custom রাখতে চাইলে বৈধ HTTPS Base URL ও মডেলের নাম আবশ্যক।",
      };
    }
  }

  const rows = [
    { key: AI_PLATFORM_SETTING_KEYS.DEFAULT_PROVIDER, value: merged.defaultProvider },
    { key: AI_PLATFORM_SETTING_KEYS.GEMINI_MODEL, value: merged.geminiModel },
    { key: AI_PLATFORM_SETTING_KEYS.OPENROUTER_MODEL, value: merged.openrouterModel },
    { key: AI_PLATFORM_SETTING_KEYS.CUSTOM_NAME, value: merged.customName },
    { key: AI_PLATFORM_SETTING_KEYS.CUSTOM_BASE_URL, value: merged.customBaseUrl },
    { key: AI_PLATFORM_SETTING_KEYS.CUSTOM_MODEL, value: merged.customModel },
    { key: AI_PLATFORM_SETTING_KEYS.FALLBACK_ENABLED, value: merged.fallbackEnabled },
    { key: AI_PLATFORM_SETTING_KEYS.SHOW_PROVIDER_BADGE, value: merged.showProviderBadge },
    { key: AI_PLATFORM_SETTING_KEYS.QUOTA_MADRASA_DAILY, value: merged.quotaMadrasaDaily },
    { key: AI_PLATFORM_SETTING_KEYS.QUOTA_USER_DAILY, value: merged.quotaUserDaily },
    {
      key: AI_PLATFORM_SETTING_KEYS.QUOTA_BUILDER_MADRASA_DAILY,
      value: merged.quotaBuilderMadrasaDaily,
    },
    {
      key: AI_PLATFORM_SETTING_KEYS.QUOTA_OWN_KEY_USER_DAILY,
      value: merged.quotaOwnKeyUserDaily,
    },
  ].map((item) => ({
    ...item,
    updated_at: nowIso,
    updated_by: params.actor.userId,
  }));

  const { error } = await db
    .from("platform_settings")
    .upsert(rows, { onConflict: "key" });

  if (error) {
    return {
      ok: false,
      error: error.message || "প্ল্যাটফর্ম AI সেটিংস সংরক্ষণ করা যায়নি।",
    };
  }

  const auditMadrasaId = await resolvePlatformAuditMadrasaId(db, params.actor);
  const auditPayload: AuditEventInput = {
    madrasaId: auditMadrasaId || "platform",
    actorId: params.actor.userId,
    actorName: params.actor.fullName,
    actorEmail: params.actor.email,
    actorRole: "platform_admin",
    module: "platform",
    action: "PLATFORM_AI_SETTINGS_UPDATED",
    entityType: "platform_settings",
    entityId: "ai",
    entityLabel: "প্ল্যাটফর্ম AI সেটিংস",
    summary: `প্ল্যাটফর্ম AI সেটিংস হালনাগাদ (ডিফল্ট: ${AI_PROVIDER_META[merged.defaultProvider].shortLabel}, ফলব্যাক: ${merged.fallbackEnabled ? "চালু" : "বন্ধ"}, দৈনিক কোটা: মাদরাসা ${merged.quotaMadrasaDaily}/ইউজার ${merged.quotaUserDaily}/প্রশ্ন বিল্ডার ${merged.quotaBuilderMadrasaDaily})।`,
    oldValue: currentRes.settings,
    newValue: merged,
    severity: "WARNING",
  };

  try {
    if (deps?.auditWriter) {
      await deps.auditWriter(auditPayload);
    } else if (auditMadrasaId) {
      await logAuditEvent(auditPayload);
    }
  } catch (auditErr: any) {
    console.warn("[ai-provider-server] platform AI audit warning:", auditErr?.message);
  }

  invalidateAiPlatformSettingsCache();
  return { ok: true, settings: merged };
}

// =============================================================================
// 4. Madrasa AI Settings (Encrypted Own Keys + Per-Madrasa Quota Overrides)
// =============================================================================

function normalizeMadrasaAiRow(madrasaId: string, row: any): MadrasaAiSettingsInternal {
  const toNullableNonNegInt = (v: unknown): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
  };
  return {
    madrasaId,
    provider: normalizeMadrasaAiProviderChoice(row?.provider, "platform_default"),
    model: row?.model ? String(row.model).trim() : null,
    baseUrl: row?.base_url ? String(row.base_url).trim() : null,
    apiKeyEncrypted: row?.api_key_encrypted ? String(row.api_key_encrypted) : null,
    apiKeyLast4: row?.api_key_last4 ? String(row.api_key_last4).trim() : null,
    quotaMadrasaDailyOverride: toNullableNonNegInt(row?.quota_madrasa_daily_override),
    quotaUserDailyOverride: toNullableNonNegInt(row?.quota_user_daily_override),
    quotaBuilderDailyOverride: toNullableNonNegInt(row?.quota_builder_daily_override),
    updatedAt: row?.updated_at ? String(row.updated_at) : null,
  };
}

async function loadMadrasaAiSettingsInternal(
  madrasaId: string,
  dbClient?: any
): Promise<{ schemaReady: boolean; row: MadrasaAiSettingsInternal | null }> {
  if (!madrasaId) return { schemaReady: true, row: null };
  try {
    const db = dbClient || (await createAdminClient());
    const { data, error } = await db
      .from("madrasa_ai_settings")
      .select(
        "madrasa_id, provider, model, base_url, api_key_encrypted, api_key_last4, quota_madrasa_daily_override, quota_user_daily_override, quota_builder_daily_override, updated_at"
      )
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (error) {
      if (isMissingTableError(error) || isSubscriptionSchemaMissingError(error)) {
        return { schemaReady: false, row: null };
      }
      console.warn("[ai-provider-server] loadMadrasaAiSettings fail-soft:", error.message);
      return { schemaReady: true, row: null };
    }

    return {
      schemaReady: true,
      row: data ? normalizeMadrasaAiRow(madrasaId, data) : null,
    };
  } catch (err: any) {
    if (isMissingTableError(err) || isSubscriptionSchemaMissingError(err)) {
      return { schemaReady: false, row: null };
    }
    console.warn("[ai-provider-server] loadMadrasaAiSettings exception (fail-soft):", err?.message);
    return { schemaReady: false, row: null };
  }
}

/**
 * Returns strictly client-safe madrasa AI settings (NEVER returns encrypted/plaintext key).
 */
export async function getMadrasaAiSettingsPublic(
  madrasaId: string,
  dbClient?: any
): Promise<{ schemaReady: boolean; settings: MadrasaAiSettingsPublic }> {
  const { schemaReady, row } = await loadMadrasaAiSettingsInternal(madrasaId, dbClient);
  return {
    schemaReady,
    settings: toPublicMadrasaAiSettings(madrasaId, row),
  };
}

export async function saveMadrasaAiSettings(
  params: {
    madrasaId: string;
    actor: {
      userId: string;
      email?: string | null;
      fullName?: string | null;
      role?: string | null;
    };
    input: {
      provider: string;
      model?: string | null;
      baseUrl?: string | null;
      /** Provide non-empty string to set/replace own API key; omit/empty to keep existing key. */
      newApiKey?: string | null;
      /** Set true to remove the stored own API key. */
      removeApiKey?: boolean;
    };
  },
  deps?: {
    dbClient?: any;
    env?: Record<string, string | undefined>;
    auditWriter?: (input: AuditEventInput) => Promise<unknown>;
    now?: Date;
  }
): Promise<{
  ok: boolean;
  settings?: MadrasaAiSettingsPublic;
  error?: string;
  schemaMissing?: boolean;
}> {
  const provider = parseMadrasaAiProviderChoiceStrict(params.input?.provider);
  if (!provider) {
    return { ok: false, error: "অবৈধ AI প্রোভাইডার নির্বাচন করা হয়েছে।" };
  }

  const db = deps?.dbClient || (await createAdminClient());
  const env = deps?.env || process.env;
  const nowIso = (deps?.now || new Date()).toISOString();

  const existing = await loadMadrasaAiSettingsInternal(params.madrasaId, db);
  if (!existing.schemaReady) {
    return {
      ok: false,
      schemaMissing: true,
      error:
        "madrasa_ai_settings টেবিল এখনো তৈরি হয়নি — supabase_followup176_ai_settings_usage_migration.sql রান করুন।",
    };
  }

  const cleanModel = String(params.input.model || "").trim().slice(0, 120);
  let cleanBaseUrl = String(params.input.baseUrl || "").trim();

  if (provider === "custom") {
    const urlCheck = validateCustomAiBaseUrl(cleanBaseUrl);
    if (!urlCheck.valid) {
      return { ok: false, error: urlCheck.error };
    }
    cleanBaseUrl = urlCheck.normalizedUrl;
    if (!cleanModel) {
      return { ok: false, error: "Custom API-এর জন্য মডেলের নাম দেওয়া আবশ্যক।" };
    }
  } else {
    cleanBaseUrl = "";
  }

  const trimmedNewKey = String(params.input.newApiKey || "").trim();
  const removeKey = Boolean(params.input.removeApiKey);

  let nextEncrypted: string | null = existing.row?.apiKeyEncrypted ?? null;
  let nextLast4: string | null = existing.row?.apiKeyLast4 ?? null;
  let keyAction: "kept" | "updated" | "removed" = "kept";

  if (removeKey) {
    nextEncrypted = null;
    nextLast4 = null;
    keyAction = "removed";
  } else if (trimmedNewKey) {
    if (!hasAiEncryptionSecret(env)) {
      return { ok: false, error: AI_ENCRYPTION_SECRET_MISSING_BN };
    }
    if (trimmedNewKey.length < 8 || trimmedNewKey.length > 512) {
      return { ok: false, error: "API কী-এর দৈর্ঘ্য সঠিক নয় (কমপক্ষে ৮ অক্ষর হতে হবে)।" };
    }
    nextEncrypted = encryptMadrasaAiApiKey(trimmedNewKey, env);
    nextLast4 = extractApiKeyLast4(trimmedNewKey);
    keyAction = "updated";
  }

  if (provider !== "platform_default" && !nextEncrypted) {
    return {
      ok: false,
      error:
        "নিজস্ব প্রোভাইডার নির্বাচন করলে একটি বৈধ API কী দেওয়া আবশ্যক। প্ল্যাটফর্মের ডিফল্ট AI ব্যবহার করতে 'প্ল্যাটফর্ম ডিফল্ট' বাছাই করুন।",
    };
  }

  const payload = {
    madrasa_id: params.madrasaId,
    provider,
    model: provider === "platform_default" ? null : cleanModel || null,
    base_url: provider === "custom" ? cleanBaseUrl : null,
    api_key_encrypted: nextEncrypted,
    api_key_last4: nextLast4,
    quota_madrasa_daily_override: existing.row?.quotaMadrasaDailyOverride ?? null,
    quota_user_daily_override: existing.row?.quotaUserDailyOverride ?? null,
    quota_builder_daily_override: existing.row?.quotaBuilderDailyOverride ?? null,
    updated_by: params.actor.userId,
    updated_at: nowIso,
  };

  const { error } = await db
    .from("madrasa_ai_settings")
    .upsert(payload, { onConflict: "madrasa_id" });

  if (error) {
    return {
      ok: false,
      error: error.message || "মাদরাসার AI সেটিংস সংরক্ষণ করা যায়নি।",
    };
  }

  const nextPublic = toPublicMadrasaAiSettings(
    params.madrasaId,
    normalizeMadrasaAiRow(params.madrasaId, payload)
  );
  const oldPublic = toPublicMadrasaAiSettings(params.madrasaId, existing.row);

  // Audit event NEVER logs key values or encrypted ciphertext (Spec §3)
  const auditPayload: AuditEventInput = {
    madrasaId: params.madrasaId,
    actorId: params.actor.userId,
    actorName: params.actor.fullName || null,
    actorEmail: params.actor.email || null,
    actorRole: params.actor.role || "admin",
    module: "settings",
    action: "MADRASA_AI_SETTINGS_UPDATED",
    entityType: "madrasa_ai_settings",
    entityId: params.madrasaId,
    entityLabel: "মাদরাসা AI সেটিংস",
    summary: `মাদরাসার AI সেটিংস হালনাগাদ (প্রোভাইডার: ${provider}, কী অবস্থা: ${keyAction === "updated" ? "নতুন কী সেট" : keyAction === "removed" ? "কী মুছে ফেলা হয়েছে" : nextPublic.hasApiKey ? "আগের কী অপরিবর্তিত" : "কী নেই"})।`,
    oldValue: {
      provider: oldPublic.provider,
      model: oldPublic.model,
      baseUrl: oldPublic.baseUrl,
      hasApiKey: oldPublic.hasApiKey,
    },
    newValue: {
      provider: nextPublic.provider,
      model: nextPublic.model,
      baseUrl: nextPublic.baseUrl,
      hasApiKey: nextPublic.hasApiKey,
      keyAction,
    },
    severity: keyAction !== "kept" ? "WARNING" : "INFO",
  };

  try {
    if (deps?.auditWriter) {
      await deps.auditWriter(auditPayload);
    } else {
      await logAuditEvent(auditPayload);
    }
  } catch (auditErr: any) {
    console.warn("[ai-provider-server] madrasa AI audit warning:", auditErr?.message);
  }

  return { ok: true, settings: nextPublic };
}

/**
 * Platform-admin-only per-madrasa daily AI quota override updater (Spec §4).
 */
export async function updateMadrasaAiQuotaOverrides(
  params: {
    actor: PlatformAdminActor;
    madrasaId: string;
    overrides: {
      quotaMadrasaDailyOverride: number | null;
      quotaUserDailyOverride: number | null;
      quotaBuilderDailyOverride: number | null;
    };
  },
  deps?: {
    dbClient?: any;
    auditWriter?: (input: AuditEventInput) => Promise<unknown>;
    now?: Date;
  }
): Promise<{
  ok: boolean;
  settings?: MadrasaAiSettingsPublic;
  error?: string;
  schemaMissing?: boolean;
}> {
  if (!params.madrasaId) {
    return { ok: false, error: "মাদরাসা আইডি আবশ্যক।" };
  }

  const normalizeOverride = (raw: number | null | undefined): number | null | "INVALID" => {
    if (raw === null || raw === undefined) return null;
    if (!Number.isFinite(raw) || raw < 0 || raw > 100_000) return "INVALID";
    return Math.trunc(raw);
  };

  const mOver = normalizeOverride(params.overrides.quotaMadrasaDailyOverride);
  const uOver = normalizeOverride(params.overrides.quotaUserDailyOverride);
  const bOver = normalizeOverride(params.overrides.quotaBuilderDailyOverride);
  if (mOver === "INVALID" || uOver === "INVALID" || bOver === "INVALID") {
    return { ok: false, error: "কোটা ওভাররাইড মান ০ থেকে ১০০,০০০-এর মধ্যে পূর্ণসংখ্যা হতে হবে।" };
  }

  const db = deps?.dbClient || (await createAdminClient());
  const nowIso = (deps?.now || new Date()).toISOString();

  const existing = await loadMadrasaAiSettingsInternal(params.madrasaId, db);
  if (!existing.schemaReady) {
    return {
      ok: false,
      schemaMissing: true,
      error:
        "madrasa_ai_settings টেবিল এখনো তৈরি হয়নি — supabase_followup176_ai_settings_usage_migration.sql রান করুন।",
    };
  }

  const payload = {
    madrasa_id: params.madrasaId,
    provider: existing.row?.provider ?? "platform_default",
    model: existing.row?.model ?? null,
    base_url: existing.row?.baseUrl ?? null,
    api_key_encrypted: existing.row?.apiKeyEncrypted ?? null,
    api_key_last4: existing.row?.apiKeyLast4 ?? null,
    quota_madrasa_daily_override: mOver,
    quota_user_daily_override: uOver,
    quota_builder_daily_override: bOver,
    updated_by: params.actor.userId,
    updated_at: nowIso,
  };

  const { error } = await db
    .from("madrasa_ai_settings")
    .upsert(payload, { onConflict: "madrasa_id" });

  if (error) {
    return {
      ok: false,
      error: error.message || "মাদরাসার AI কোটা ওভাররাইড সংরক্ষণ করা যায়নি।",
    };
  }

  const nextPublic = toPublicMadrasaAiSettings(
    params.madrasaId,
    normalizeMadrasaAiRow(params.madrasaId, payload)
  );

  const auditPayload: AuditEventInput = {
    madrasaId: params.madrasaId,
    actorId: params.actor.userId,
    actorName: params.actor.fullName,
    actorEmail: params.actor.email,
    actorRole: "platform_admin",
    module: "platform",
    action: "PLATFORM_MADRASA_AI_QUOTA_UPDATED",
    entityType: "madrasa_ai_settings",
    entityId: params.madrasaId,
    entityLabel: "মাদরাসা AI কোটা ওভাররাইড",
    summary: `মাদরাসার দৈনিক AI কোটা ওভাররাইড হালনাগাদ (মাদরাসা: ${mOver ?? "ডিফল্ট"}, ইউজার: ${uOver ?? "ডিফল্ট"}, প্রশ্ন বিল্ডার: ${bOver ?? "ডিফল্ট"})।`,
    oldValue: {
      quotaMadrasaDailyOverride: existing.row?.quotaMadrasaDailyOverride ?? null,
      quotaUserDailyOverride: existing.row?.quotaUserDailyOverride ?? null,
      quotaBuilderDailyOverride: existing.row?.quotaBuilderDailyOverride ?? null,
    },
    newValue: {
      quotaMadrasaDailyOverride: mOver,
      quotaUserDailyOverride: uOver,
      quotaBuilderDailyOverride: bOver,
    },
    severity: "INFO",
  };

  try {
    if (deps?.auditWriter) {
      await deps.auditWriter(auditPayload);
    } else {
      await logAuditEvent(auditPayload);
    }
  } catch (auditErr: any) {
    console.warn("[ai-provider-server] quota override audit warning:", auditErr?.message);
  }

  return { ok: true, settings: nextPublic };
}

// =============================================================================
// 5. Effective Provider Resolver & Vercel AI SDK Model Factory (Zero New Deps)
// =============================================================================

export async function resolveEffectiveAiProvider(
  madrasaId: string,
  deps?: {
    dbClient?: any;
    env?: Record<string, string | undefined>;
  }
): Promise<
  ResolveAiPlanResult & {
    platformSettings: AiPlatformSettings;
    madrasaOverrides: {
      quotaMadrasaDailyOverride: number | null;
      quotaUserDailyOverride: number | null;
      quotaBuilderDailyOverride: number | null;
    };
  }
> {
  const env = deps?.env || process.env;
  const [platRes, madrasaRes] = await Promise.all([
    getAiPlatformSettings(deps?.dbClient),
    loadMadrasaAiSettingsInternal(madrasaId, deps?.dbClient),
  ]);

  let decryptedApiKey: string | null = null;
  if (
    madrasaRes.row &&
    madrasaRes.row.provider !== "platform_default" &&
    madrasaRes.row.apiKeyEncrypted
  ) {
    try {
      decryptedApiKey = decryptMadrasaAiApiKey(madrasaRes.row.apiKeyEncrypted, env);
    } catch {
      // Fail-soft: corrupted/unreadable own key falls back cleanly without leaking ciphertext
      console.warn("[ai-provider-server] Unable to decrypt madrasa own AI key (falling back).");
      decryptedApiKey = null;
    }
  }

  const plan = resolveAiProviderPlan({
    platformSettings: platRes.settings,
    madrasaSetting: madrasaRes.row
      ? {
          provider: madrasaRes.row.provider,
          model: madrasaRes.row.model,
          baseUrl: madrasaRes.row.baseUrl,
          decryptedApiKey,
        }
      : null,
    env,
  });

  return {
    ...plan,
    platformSettings: platRes.settings,
    madrasaOverrides: {
      quotaMadrasaDailyOverride: madrasaRes.row?.quotaMadrasaDailyOverride ?? null,
      quotaUserDailyOverride: madrasaRes.row?.quotaUserDailyOverride ?? null,
      quotaBuilderDailyOverride: madrasaRes.row?.quotaBuilderDailyOverride ?? null,
    },
  };
}

/**
 * Instantiates a Vercel AI SDK OpenAI-compatible chat model for ANY resolved provider
 * (`gemini`, `openrouter`, or `custom`) without adding any new SDK dependency (Spec §2).
 * Uses dynamic import so settings/admin pages never pull `@ai-sdk/openai` into their bundle.
 */
export async function createResolvedAiChatModel(
  endpoint: ResolvedAiEndpoint,
  options?: {
    timeoutMs?: number;
    baseFetch?: typeof fetch;
    dnsLookupFn?: DnsLookupFn;
    appUrl?: string;
  }
) {
  const { createOpenAI } = await import("@ai-sdk/openai");
  const headers: Record<string, string> = {};
  if (endpoint.provider === "openrouter") {
    headers["HTTP-Referer"] =
      options?.appUrl || process.env.NEXT_PUBLIC_APP_URL || "https://qawmierp.com";
    headers["X-Title"] = "QawmiERP AI Assistant";
  }

  const customFetch =
    endpoint.provider === "custom"
      ? createSsrfSafeAiFetch({
          timeoutMs: options?.timeoutMs ?? AI_REQUEST_TIMEOUT_MS,
          baseFetch: options?.baseFetch,
          dnsLookupFn: options?.dnsLookupFn,
        })
      : options?.baseFetch;

  const client = createOpenAI({
    baseURL: endpoint.baseUrl,
    apiKey: endpoint.apiKey,
    headers,
    ...(customFetch ? { fetch: customFetch } : {}),
  });

  return client.chat(endpoint.model);
}

// =============================================================================
// 6. Lightweight Connection Test (Not Counted Toward Quota — Spec §7)
// =============================================================================

export interface TestAiConnectionResult {
  ok: boolean;
  provider?: AiProviderKind;
  providerLabel?: string;
  model?: string;
  usesOwnKey?: boolean;
  latencyMs?: number;
  messageBn: string;
}

/**
 * Tests connectivity against the madrasa's saved (or preview) AI provider configuration
 * with a tiny completion request. Intentionally DOES NOT log to `ai_usage_log` (not
 * counted against daily quota, Spec §7) and NEVER leaks API keys or raw upstream bodies.
 */
export async function testMadrasaAiConnection(
  params: {
    madrasaId: string;
    preview?: {
      provider: MadrasaAiProviderChoice;
      model?: string | null;
      baseUrl?: string | null;
      newApiKey?: string | null;
      removeApiKey?: boolean;
    };
  },
  deps?: {
    dbClient?: any;
    env?: Record<string, string | undefined>;
    fetchFn?: typeof fetch;
    dnsLookupFn?: DnsLookupFn;
  }
): Promise<TestAiConnectionResult> {
  const env = deps?.env || process.env;
  const [platRes, madrasaRes] = await Promise.all([
    getAiPlatformSettings(deps?.dbClient),
    loadMadrasaAiSettingsInternal(params.madrasaId, deps?.dbClient),
  ]);

  let candidateProvider: MadrasaAiProviderChoice =
    madrasaRes.row?.provider ?? "platform_default";
  let candidateModel: string | null = madrasaRes.row?.model ?? null;
  let candidateBaseUrl: string | null = madrasaRes.row?.baseUrl ?? null;
  let candidateKey: string | null = null;

  if (params.preview) {
    candidateProvider = normalizeMadrasaAiProviderChoice(
      params.preview.provider,
      "platform_default"
    );
    candidateModel = String(params.preview.model || "").trim() || null;
    candidateBaseUrl = String(params.preview.baseUrl || "").trim() || null;

    if (params.preview.removeApiKey) {
      candidateKey = null;
    } else if (params.preview.newApiKey && params.preview.newApiKey.trim()) {
      candidateKey = params.preview.newApiKey.trim();
    } else if (madrasaRes.row?.apiKeyEncrypted) {
      try {
        candidateKey = decryptMadrasaAiApiKey(madrasaRes.row.apiKeyEncrypted, env);
      } catch {
        candidateKey = null;
      }
    }
  } else if (madrasaRes.row?.apiKeyEncrypted) {
    try {
      candidateKey = decryptMadrasaAiApiKey(madrasaRes.row.apiKeyEncrypted, env);
    } catch {
      candidateKey = null;
    }
  }

  // If admin explicitly selected custom in preview, validate URL/model strictly first
  if (candidateProvider === "custom") {
    const urlCheck = await assertSafeCustomAiUrl(candidateBaseUrl || "", {
      dnsLookupFn: deps?.dnsLookupFn,
    });
    if (!urlCheck.ok) {
      return { ok: false, messageBn: urlCheck.error };
    }
    if (!candidateModel) {
      return { ok: false, messageBn: "Custom API পরীক্ষার জন্য মডেলের নাম আবশ্যক।" };
    }
    if (!candidateKey) {
      return { ok: false, messageBn: "Custom API পরীক্ষার জন্য API কী দিন বা সংরক্ষণ করুন।" };
    }
  } else if (candidateProvider !== "platform_default" && !candidateKey) {
    return {
      ok: false,
      messageBn: "নিজস্ব প্রোভাইডার পরীক্ষার জন্য API কী দিন বা আগে সংরক্ষণ করুন।",
    };
  }

  const plan = resolveAiProviderPlan({
    platformSettings: platRes.settings,
    madrasaSetting:
      candidateProvider === "platform_default"
        ? null
        : {
            provider: candidateProvider,
            model: candidateModel,
            baseUrl: candidateBaseUrl,
            decryptedApiKey: candidateKey,
          },
    env,
  });

  if (!plan.ok) {
    return { ok: false, messageBn: plan.error };
  }

  const target = plan.primary;
  const endpointUrl = `${target.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const startedAt = Date.now();

  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${target.apiKey}`,
    };
    if (target.provider === "openrouter") {
      headers["HTTP-Referer"] = env.NEXT_PUBLIC_APP_URL || "https://qawmierp.com";
      headers["X-Title"] = "QawmiERP AI Connection Test";
    }

    const fetchImpl =
      target.provider === "custom"
        ? createSsrfSafeAiFetch({
            timeoutMs: AI_CONNECTION_TEST_TIMEOUT_MS,
            baseFetch: deps?.fetchFn,
            dnsLookupFn: deps?.dnsLookupFn,
          })
        : deps?.fetchFn || fetch;

    const res = await fetchImpl(endpointUrl, {
      method: "POST",
      headers,
      redirect: "manual",
      body: JSON.stringify({
        model: target.model,
        messages: [{ role: "user", content: "Reply with OK" }],
        max_tokens: 8,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(AI_CONNECTION_TEST_TIMEOUT_MS),
    });

    const latencyMs = Math.max(1, Date.now() - startedAt);
    if (!res.ok) {
      return {
        ok: false,
        provider: target.provider,
        providerLabel: target.providerLabel,
        model: target.model,
        usesOwnKey: target.usesOwnKey,
        latencyMs,
        messageBn: formatSafeAiProviderErrorBn(res.status, target.providerLabel),
      };
    }

    return {
      ok: true,
      provider: target.provider,
      providerLabel: target.providerLabel,
      model: target.model,
      usesOwnKey: target.usesOwnKey,
      latencyMs,
      messageBn: `সংযোগ সফল হয়েছে! প্রোভাইডার: ${target.providerLabel} · মডেল: ${target.model} (${latencyMs}ms)।`,
    };
  } catch (err: any) {
    return {
      ok: false,
      provider: target.provider,
      providerLabel: target.providerLabel,
      model: target.model,
      usesOwnKey: target.usesOwnKey,
      messageBn: formatSafeAiProviderErrorBn(err, target.providerLabel),
    };
  }
}

// =============================================================================
// 7. Quota Check, Metering & Usage Summary (`ai_usage_log`, Aggregate + Fail-Soft)
// =============================================================================

function isMissingRpcError(err: any): boolean {
  const code = String(err?.code || "").toUpperCase();
  const msg = String(err?.message || "").toLowerCase();
  return (
    code === "42883" ||
    code === "PGRST202" ||
    msg.includes("could not find the function") ||
    (msg.includes("function") && msg.includes("does not exist"))
  );
}

/**
 * Queries today's (Asia/Dhaka) usage counts strictly via DB-side aggregation:
 *   1. Preferred: `get_ai_daily_usage_counts` RPC (1 SQL aggregate query).
 *   2. Fallback (if RPC not migrated yet): DB-side `HEAD` count queries (`head: true`).
 *   3. Fail-soft: if `ai_usage_log` table does not exist yet or errors occur, returns
 *      `failSoft: true` with zero counts so AI continues uninterrupted (Spec §4).
 */
export async function fetchAiDailyUsageCounts(
  params: {
    madrasaId: string;
    userId?: string | null;
    now?: Date;
  },
  deps?: { dbClient?: any }
): Promise<{ counts: AiDailyUsageCounts; failSoft: boolean; schemaReady: boolean }> {
  const zeroCounts: AiDailyUsageCounts = {
    madrasaTotal: 0,
    madrasaBuilder: 0,
    userTotal: 0,
    userOwnKeyTotal: 0,
  };
  if (!params.madrasaId) {
    return { counts: zeroCounts, failSoft: false, schemaReady: true };
  }

  const { dayStartIso, dayEndIso } = getDhakaDayAndMonthBoundsUtc(params.now);

  try {
    const db = deps?.dbClient || (await createAdminClient());
    let shouldUseHeadCounts = typeof db?.rpc !== "function";

    if (typeof db?.rpc === "function") {
      const { data: rpcData, error: rpcError } = await db.rpc("get_ai_daily_usage_counts", {
        p_madrasa_id: params.madrasaId,
        p_user_id: params.userId || null,
        p_day_start: dayStartIso,
        p_day_end: dayEndIso,
      });

      if (!rpcError && rpcData && typeof rpcData === "object") {
        const obj = Array.isArray(rpcData) ? rpcData[0] : rpcData;
        return {
          counts: {
            madrasaTotal: Math.max(0, Number((obj as any)?.madrasa_total || 0)),
            madrasaBuilder: Math.max(0, Number((obj as any)?.madrasa_builder || 0)),
            userTotal: Math.max(0, Number((obj as any)?.user_total || 0)),
            userOwnKeyTotal: Math.max(0, Number((obj as any)?.user_own_key_total || 0)),
          },
          failSoft: false,
          schemaReady: true,
        };
      }

      if (rpcError && isMissingRpcError(rpcError)) {
        shouldUseHeadCounts = true;
      } else if (rpcError) {
        if (!isMissingTableError(rpcError)) {
          console.warn("[ai-provider-server] quota RPC failed (fail-soft):", rpcError.message);
        }
        return {
          counts: zeroCounts,
          failSoft: true,
          schemaReady: !isMissingTableError(rpcError),
        };
      }
    }

    if (shouldUseHeadCounts) {
      const baseCount = () =>
        db
          .from("ai_usage_log")
          .select("id", { count: "exact", head: true })
          .eq("madrasa_id", params.madrasaId)
          .gte("created_at", dayStartIso)
          .lte("created_at", dayEndIso);

      const queries: Array<Promise<{ count: number | null; error: any }>> = [
        baseCount().eq("uses_own_key", false),
        baseCount().eq("uses_own_key", false).eq("feature", "question_builder"),
        params.userId
          ? baseCount().eq("uses_own_key", false).eq("user_id", params.userId)
          : Promise.resolve({ count: 0, error: null }),
        params.userId
          ? baseCount().eq("uses_own_key", true).eq("user_id", params.userId)
          : Promise.resolve({ count: 0, error: null }),
      ];

      const [mTotal, mBuilder, uTotal, uOwn] = await Promise.all(queries);
      const firstErr = mTotal.error || mBuilder.error || uTotal.error || uOwn.error;
      if (firstErr) {
        if (!isMissingTableError(firstErr)) {
          console.warn(
            "[ai-provider-server] quota HEAD count failed (fail-soft):",
            firstErr.message
          );
        }
        return {
          counts: zeroCounts,
          failSoft: true,
          schemaReady: !isMissingTableError(firstErr),
        };
      }

      return {
        counts: {
          madrasaTotal: Math.max(0, Number(mTotal.count || 0)),
          madrasaBuilder: Math.max(0, Number(mBuilder.count || 0)),
          userTotal: Math.max(0, Number(uTotal.count || 0)),
          userOwnKeyTotal: Math.max(0, Number(uOwn.count || 0)),
        },
        failSoft: false,
        schemaReady: true,
      };
    }

    return { counts: zeroCounts, failSoft: true, schemaReady: true };
  } catch (err: any) {
    // INTENTIONAL FAIL-SOFT (Spec §4): if `ai_usage_log` is not migrated yet or
    // DB metering fails transiently, AI continues to work without blocking users.
    console.warn("[ai-provider-server] fetchAiDailyUsageCounts fail-soft:", err?.message);
    return {
      counts: zeroCounts,
      failSoft: true,
      schemaReady: !isMissingTableError(err),
    };
  }
}

export async function checkAiQuotaForRequest(
  params: {
    madrasaId: string;
    userId: string;
    feature: AiFeatureKind;
    usesOwnKey: boolean;
    platformSettings?: AiPlatformSettings;
    madrasaOverrides?: {
      quotaMadrasaDailyOverride?: number | null;
      quotaUserDailyOverride?: number | null;
      quotaBuilderDailyOverride?: number | null;
    } | null;
    now?: Date;
  },
  deps?: { dbClient?: any }
): Promise<AiQuotaDecision> {
  const platformSettings =
    params.platformSettings || (await getAiPlatformSettings(deps?.dbClient)).settings;

  let overrides = params.madrasaOverrides;
  if (overrides === undefined) {
    const mRes = await loadMadrasaAiSettingsInternal(params.madrasaId, deps?.dbClient);
    overrides = mRes.row
      ? {
          quotaMadrasaDailyOverride: mRes.row.quotaMadrasaDailyOverride,
          quotaUserDailyOverride: mRes.row.quotaUserDailyOverride,
          quotaBuilderDailyOverride: mRes.row.quotaBuilderDailyOverride,
        }
      : null;
  }

  const limits: AiEffectiveQuotaLimits = resolveEffectiveAiQuotaLimits(
    platformSettings,
    overrides
  );

  const { counts, failSoft } = await fetchAiDailyUsageCounts(
    {
      madrasaId: params.madrasaId,
      userId: params.userId,
      now: params.now,
    },
    deps
  );

  if (failSoft) {
    // INTENTIONAL FAIL-SOFT (Spec §4): missing `ai_usage_log` table never blocks AI.
    return {
      allowed: true,
      usesOwnKey: params.usesOwnKey,
      counts,
      limits,
      remainingMadrasa: params.usesOwnKey ? null : limits.madrasaDaily,
      remainingUser: params.usesOwnKey ? limits.ownKeyUserDaily : limits.userDaily,
      remainingBuilder: params.usesOwnKey ? null : limits.builderDaily,
      failSoft: true,
    };
  }

  return evaluateAiQuota({
    feature: params.feature,
    usesOwnKey: params.usesOwnKey,
    counts,
    limits,
  });
}

/**
 * Records a single AI request metering row into `ai_usage_log`.
 * Strictly stores metadata ONLY (NO prompt text, NO AI response text — Spec §4).
 * Fail-soft: never throws if table is not yet migrated.
 */
export async function recordAiUsage(
  entry: {
    madrasaId: string;
    userId?: string | null;
    feature: AiFeatureKind;
    provider: AiProviderKind;
    model: string;
    usesOwnKey: boolean;
    inputTokens?: number | null;
    outputTokens?: number | null;
    success: boolean;
    errorCode?: string | null;
  },
  deps?: { dbClient?: any }
): Promise<void> {
  if (!entry.madrasaId) return;
  try {
    const db = deps?.dbClient || (await createAdminClient());
    const toOptNonNegInt = (n: number | null | undefined): number | null => {
      if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return null;
      return Math.trunc(n);
    };

    const { error } = await db.from("ai_usage_log").insert({
      madrasa_id: entry.madrasaId,
      user_id: entry.userId || null,
      feature: entry.feature,
      provider: entry.provider,
      model: String(entry.model || "unknown").slice(0, 120),
      uses_own_key: Boolean(entry.usesOwnKey),
      input_tokens: toOptNonNegInt(entry.inputTokens),
      output_tokens: toOptNonNegInt(entry.outputTokens),
      success: Boolean(entry.success),
      error_code: entry.errorCode ? String(entry.errorCode).slice(0, 64) : null,
    });

    if (error && !isMissingTableError(error)) {
      console.warn("[ai-provider-server] ai_usage_log insert warning:", error.message);
    }
  } catch (err: any) {
    console.warn("[ai-provider-server] recordAiUsage exception (non-fatal):", err?.message);
  }
}

export async function getMadrasaAiTodayUsage(
  madrasaId: string,
  userId: string,
  deps?: { dbClient?: any; now?: Date }
): Promise<{
  dhakaDate: string;
  schemaReady: boolean;
  counts: AiDailyUsageCounts;
  limits: AiEffectiveQuotaLimits;
  usesOwnKey: boolean;
}> {
  const { dhakaDate } = getDhakaDayAndMonthBoundsUtc(deps?.now);
  const [platRes, madrasaRes, countsRes] = await Promise.all([
    getAiPlatformSettings(deps?.dbClient),
    loadMadrasaAiSettingsInternal(madrasaId, deps?.dbClient),
    fetchAiDailyUsageCounts({ madrasaId, userId, now: deps?.now }, deps),
  ]);

  const limits = resolveEffectiveAiQuotaLimits(
    platRes.settings,
    madrasaRes.row
      ? {
          quotaMadrasaDailyOverride: madrasaRes.row.quotaMadrasaDailyOverride,
          quotaUserDailyOverride: madrasaRes.row.quotaUserDailyOverride,
          quotaBuilderDailyOverride: madrasaRes.row.quotaBuilderDailyOverride,
        }
      : null
  );

  const usesOwnKey = Boolean(
    madrasaRes.row &&
      madrasaRes.row.provider !== "platform_default" &&
      madrasaRes.row.apiKeyEncrypted
  );

  return {
    dhakaDate,
    schemaReady: countsRes.schemaReady,
    counts: countsRes.counts,
    limits,
    usesOwnKey,
  };
}

/**
 * Loads Platform Panel AI usage summary (today & this month, provider breakdown,
 * top madrasas) via DB-side aggregate RPC `get_platform_ai_usage_summary`.
 * Fail-soft when `ai_usage_log` or RPC is not yet migrated.
 */
export async function getPlatformAiUsageSummary(
  deps?: { dbClient?: any; now?: Date }
): Promise<PlatformAiUsageSummary> {
  const { dhakaDate, dhakaMonth, dayStartIso, monthStartIso } =
    getDhakaDayAndMonthBoundsUtc(deps?.now);

  const emptySummary = (schemaReady: boolean): PlatformAiUsageSummary => ({
    schemaReady,
    dhakaDate,
    dhakaMonth,
    todayTotal: 0,
    monthTotal: 0,
    byProviderToday: { gemini: 0, openrouter: 0, custom: 0 },
    byProviderMonth: { gemini: 0, openrouter: 0, custom: 0 },
    byMadrasa: [],
  });

  try {
    const db = deps?.dbClient || (await createAdminClient());
    if (typeof db?.rpc === "function") {
      const { data, error } = await db.rpc("get_platform_ai_usage_summary", {
        p_day_start: dayStartIso,
        p_month_start: monthStartIso,
      });

      if (!error && data && typeof data === "object") {
        const obj = (Array.isArray(data) ? data[0] : data) as any;
        const parseProv = (src: any): Record<AiProviderKind, number> => ({
          gemini: Math.max(0, Number(src?.gemini || 0)),
          openrouter: Math.max(0, Number(src?.openrouter || 0)),
          custom: Math.max(0, Number(src?.custom || 0)),
        });

        const byMadrasa = Array.isArray(obj?.by_madrasa)
          ? obj.by_madrasa.map((r: any) => ({
              madrasaId: String(r?.madrasa_id || ""),
              madrasaName: String(r?.madrasa_name || "অজানা মাদরাসা"),
              todayCount: Math.max(0, Number(r?.today_count || 0)),
              monthCount: Math.max(0, Number(r?.month_count || 0)),
              ownKeyMonthCount: Math.max(0, Number(r?.own_key_month_count || 0)),
              platformKeyMonthCount: Math.max(0, Number(r?.platform_key_month_count || 0)),
            }))
          : [];

        return {
          schemaReady: true,
          dhakaDate,
          dhakaMonth,
          todayTotal: Math.max(0, Number(obj?.today_total || 0)),
          monthTotal: Math.max(0, Number(obj?.month_total || 0)),
          byProviderToday: parseProv(obj?.by_provider_today),
          byProviderMonth: parseProv(obj?.by_provider_month),
          byMadrasa,
        };
      }

      if (error && !isMissingRpcError(error) && !isMissingTableError(error)) {
        console.warn("[ai-provider-server] platform usage summary RPC warning:", error.message);
      }
      return emptySummary(false);
    }

    return emptySummary(false);
  } catch (err: any) {
    console.warn("[ai-provider-server] getPlatformAiUsageSummary fail-soft:", err?.message);
    return emptySummary(false);
  }
}

// =============================================================================
// 8. Chat Assistant Streaming Runner with Safe Errors, Fallback & Usage Log (31B)
// =============================================================================

/**
 * Extracts a short, non-sensitive error code for `ai_usage_log.error_code`.
 * NEVER returns raw response bodies, API keys, or custom URLs.
 */
export function extractSafeAiErrorCode(err: unknown): string {
  const errObj = err as any;
  const msg = String(errObj?.message || "");
  if (msg.startsWith("SSRF_BLOCKED:")) return "SSRF_BLOCKED";
  if (msg === "SSRF_REDIRECT_BLOCKED") return "SSRF_REDIRECT_BLOCKED";
  if (errObj?.name === "TimeoutError" || /timeout|aborted/i.test(msg)) {
    return "TIMEOUT";
  }
  const statusCode = Number(errObj?.statusCode || errObj?.status || 0);
  if (statusCode >= 400 && statusCode < 600) {
    return `HTTP_${Math.trunc(statusCode)}`;
  }
  return "PROVIDER_ERROR";
}

export interface AiAssistantStreamExecutionParams {
  plan: {
    primary: ResolvedAiEndpoint;
    fallback: ResolvedAiEndpoint | null;
    showProviderBadge: boolean;
  };
  madrasaId: string;
  userId: string;
  systemPrompt: string;
  modelMessages: any[];
  tools: Record<string, any>;
  maxSteps?: number;
}

export interface AiAssistantStreamDeps {
  dbClient?: any;
  createModel?: (endpoint: ResolvedAiEndpoint) => Promise<any>;
  recordUsage?: (entry: {
    madrasaId: string;
    userId?: string | null;
    feature: AiFeatureKind;
    provider: AiProviderKind;
    model: string;
    usesOwnKey: boolean;
    inputTokens?: number | null;
    outputTokens?: number | null;
    success: boolean;
    errorCode?: string | null;
  }) => Promise<void>;
  streamTextFn?: (options: any) => any;
  logger?: { warn?: (...args: any[]) => void; error?: (...args: any[]) => void };
}

/**
 * Streams a chat assistant reply using Batch 31A's resolved provider plan:
 * - Preserves `tools` and `stepCountIs(maxSteps)` (default 5).
 * - If primary fails BEFORE any response content is flushed AND it is a platform key
 *   with `plan.fallback` enabled, retries ONCE transparently on `plan.fallback`.
 * - Own madrasa API keys (`usesOwnKey: true`) NEVER fall back to platform keys (Spec §5).
 * - Maps all upstream/provider errors to safe Bengali (`formatSafeAiProviderErrorBn`)
 *   and NEVER exposes raw `responseBody`, API keys, or custom URLs.
 * - Logs exactly 1 metadata-only metering row to `ai_usage_log` (ZERO prompt/answer text).
 */
export async function createAiAssistantStreamResponse(
  params: AiAssistantStreamExecutionParams,
  deps?: AiAssistantStreamDeps
): Promise<Response> {
  const aiSdk = await import("ai");
  const streamTextFn = deps?.streamTextFn || aiSdk.streamText;
  const createModel =
    deps?.createModel || ((ep: ResolvedAiEndpoint) => createResolvedAiChatModel(ep));
  const recordUsage =
    deps?.recordUsage ||
    ((entry) => recordAiUsage(entry, { dbClient: deps?.dbClient }));
  const logger = deps?.logger || console;
  const maxSteps =
    typeof params.maxSteps === "number" && params.maxSteps >= 1
      ? Math.trunc(params.maxSteps)
      : 5;

  // Enforce Spec §5 invariant: madrasa's own API key NEVER falls back to platform key
  const attempts: ResolvedAiEndpoint[] = [params.plan.primary];
  if (!params.plan.primary.usesOwnKey && params.plan.fallback) {
    attempts.push(params.plan.fallback);
  }

  const stream = aiSdk.createUIMessageStream({
    execute: async ({ writer }) => {
      for (let idx = 0; idx < attempts.length; idx++) {
        const ep = attempts[idx];
        const hasNextFallback = idx < attempts.length - 1;
        const bufferedLeadingChunks: any[] = [];
        let flushed = false;
        let attemptFailed = false;
        let attemptError: unknown = null;
        const finishUsage: {
          inputTokens: number | null;
          outputTokens: number | null;
        } = { inputTokens: null, outputTokens: null };

        const flushBuffered = () => {
          if (flushed) return;
          flushed = true;
          for (const b of bufferedLeadingChunks) {
            writer.write(b);
          }
          bufferedLeadingChunks.length = 0;
        };

        try {
          const model = await createModel(ep);
          const result = streamTextFn({
            model,
            system: params.systemPrompt,
            messages: params.modelMessages,
            tools: params.tools,
            stopWhen: aiSdk.stepCountIs(maxSteps),
            onFinish: (ev: any) => {
              const u = ev?.totalUsage || ev?.usage;
              if (u && typeof u === "object") {
                finishUsage.inputTokens =
                  typeof u.inputTokens === "number" ? u.inputTokens : null;
                finishUsage.outputTokens =
                  typeof u.outputTokens === "number" ? u.outputTokens : null;
              }
            },
            onError: ({ error }: { error: unknown }) => {
              attemptFailed = true;
              attemptError = error;
            },
          });

          const uiStream = result.toUIMessageStream({
            onError: (err: unknown) => {
              attemptFailed = true;
              attemptError = err;
              return formatSafeAiProviderErrorBn(err, ep.providerLabel);
            },
          });

          for await (const chunk of uiStream) {
            if (chunk?.type === "error") {
              attemptFailed = true;
              const safeErrorCode = extractSafeAiErrorCode(attemptError);
              if (!flushed && hasNextFallback) {
                logger.warn?.(
                  `[ai-chat] primary provider ${ep.provider} failed (${safeErrorCode}); retrying fallback ${attempts[idx + 1].provider}`
                );
                break;
              }

              logger.error?.(
                `[ai-chat] provider ${ep.provider} stream failed (${safeErrorCode})`
              );
              flushBuffered();
              const safeMessage = formatSafeAiProviderErrorBn(
                attemptError ?? chunk.errorText,
                ep.providerLabel
              );
              writer.write({ type: "error", errorText: safeMessage } as any);
              await recordUsage({
                madrasaId: params.madrasaId,
                userId: params.userId,
                feature: "assistant",
                provider: ep.provider,
                model: ep.model,
                usesOwnKey: ep.usesOwnKey,
                inputTokens: null,
                outputTokens: null,
                success: false,
                errorCode: safeErrorCode,
              });
              return;
            }

            // Buffer leading start frames until first real content arrives so fallback is seamless
            if (
              !flushed &&
              (chunk?.type === "start" || chunk?.type === "start-step")
            ) {
              bufferedLeadingChunks.push(chunk);
              continue;
            }

            flushBuffered();
            writer.write(chunk);
          }

          if (!attemptFailed) {
            flushBuffered();
            await recordUsage({
              madrasaId: params.madrasaId,
              userId: params.userId,
              feature: "assistant",
              provider: ep.provider,
              model: ep.model,
              usesOwnKey: ep.usesOwnKey,
              inputTokens: finishUsage.inputTokens,
              outputTokens: finishUsage.outputTokens,
              success: true,
              errorCode: null,
            });
            return;
          }

          // Primary failed cleanly and hasNextFallback -> loop continues to fallback
          if (!hasNextFallback) {
            const safeErrorCode = extractSafeAiErrorCode(attemptError);
            await recordUsage({
              madrasaId: params.madrasaId,
              userId: params.userId,
              feature: "assistant",
              provider: ep.provider,
              model: ep.model,
              usesOwnKey: ep.usesOwnKey,
              inputTokens: null,
              outputTokens: null,
              success: false,
              errorCode: safeErrorCode,
            });
            return;
          }
        } catch (err) {
          const safeErrorCode = extractSafeAiErrorCode(err);
          if (!flushed && hasNextFallback) {
            logger.warn?.(
              `[ai-chat] primary provider ${ep.provider} threw (${safeErrorCode}); retrying fallback ${attempts[idx + 1].provider}`
            );
            continue;
          }

          logger.error?.(
            `[ai-chat] provider ${ep.provider} execution error (${safeErrorCode})`
          );
          flushBuffered();
          writer.write({
            type: "error",
            errorText: formatSafeAiProviderErrorBn(err, ep.providerLabel),
          } as any);
          await recordUsage({
            madrasaId: params.madrasaId,
            userId: params.userId,
            feature: "assistant",
            provider: ep.provider,
            model: ep.model,
            usesOwnKey: ep.usesOwnKey,
            inputTokens: null,
            outputTokens: null,
            success: false,
            errorCode: safeErrorCode,
          });
          return;
        }
      }
    },
    onError: (err: unknown) => {
      const safeErrorCode = extractSafeAiErrorCode(err);
      logger.error?.(`[ai-chat] outer UI stream error (${safeErrorCode})`);
      return formatSafeAiProviderErrorBn(err);
    },
  });

  const headers: Record<string, string> = {
    "Cache-Control": "no-store",
  };
  if (params.plan.showProviderBadge) {
    headers["X-AI-Provider"] = params.plan.primary.provider;
    headers["X-AI-Model"] = params.plan.primary.model;
  }

  return aiSdk.createUIMessageStreamResponse({
    stream,
    headers,
  });
}

// =============================================================================
// 9. AI Question Builder Draft Generator (Batch 31C, Spec §6 — Zero Auto-Save)
// =============================================================================

export interface GenerateAiQuestionDraftsParams {
  madrasaId: string;
  userId: string;
  className: string;
  subjectName: string;
  request: AiQuestionBuilderRequest;
}

export interface GenerateAiQuestionDraftsDeps {
  dbClient?: any;
  env?: Record<string, string | undefined>;
  now?: Date;
  createModel?: (endpoint: ResolvedAiEndpoint) => Promise<any>;
  generateTextFn?: (options: {
    model: any;
    system: string;
    prompt: string;
    temperature?: number;
  }) => Promise<{
    text: string;
    usage?: { inputTokens?: number | null; outputTokens?: number | null };
    totalUsage?: { inputTokens?: number | null; outputTokens?: number | null };
  }>;
  recordUsage?: (entry: {
    madrasaId: string;
    userId?: string | null;
    feature: AiFeatureKind;
    provider: AiProviderKind;
    model: string;
    usesOwnKey: boolean;
    inputTokens?: number | null;
    outputTokens?: number | null;
    success: boolean;
    errorCode?: string | null;
  }) => Promise<void>;
  logger?: { warn?: (...args: any[]) => void; error?: (...args: any[]) => void };
}

export type GenerateAiQuestionDraftsResult =
  | {
      ok: true;
      drafts: AiQuestionDraftItem[];
      provider: AiProviderKind;
      providerLabel: string;
      model: string;
      usesOwnKey: boolean;
      showProviderBadge: boolean;
      remainingBuilderQuota: number | null;
    }
  | {
      ok: false;
      code: string;
      error: string;
    };

/**
 * Generates strictly Zod-validated DRAFT exam questions using Batch 31A's provider
 * abstraction and `feature="question_builder"` quota metering.
 * - NEVER writes to `question_bank` or publishes anything (human-in-the-loop review required).
 * - Prompt contains ONLY academic subject/class/chapter context — ZERO student data.
 * - Own madrasa API key failures NEVER fall back to platform keys (Spec §5/§6).
 * - Logs metadata ONLY to `ai_usage_log` (NO prompt or generated question text).
 */
export async function generateAiQuestionDrafts(
  params: GenerateAiQuestionDraftsParams,
  deps?: GenerateAiQuestionDraftsDeps
): Promise<GenerateAiQuestionDraftsResult> {
  const parsedReq = aiQuestionBuilderRequestSchema.safeParse(params.request);
  if (!parsedReq.success) {
    const firstIssue = parsedReq.error.issues[0]?.message;
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      error: firstIssue || "প্রশ্ন তৈরির ইনপুট তথ্য সঠিক নয়।",
    };
  }
  const req = parsedReq.data;

  const plan = await resolveEffectiveAiProvider(params.madrasaId, {
    dbClient: deps?.dbClient,
    env: deps?.env,
  });
  if (!plan.ok) {
    return {
      ok: false,
      code: plan.code,
      error: plan.error,
    };
  }

  const quota = await checkAiQuotaForRequest(
    {
      madrasaId: params.madrasaId,
      userId: params.userId,
      feature: "question_builder",
      usesOwnKey: plan.primary.usesOwnKey,
      platformSettings: plan.platformSettings,
      madrasaOverrides: plan.madrasaOverrides,
      now: deps?.now,
    },
    { dbClient: deps?.dbClient }
  );

  if (!quota.allowed) {
    return {
      ok: false,
      code: quota.code || "AI_BUILDER_QUOTA_EXCEEDED",
      error:
        quota.error ||
        "আজকের জন্য AI প্রশ্ন বিল্ডার কোটা পূর্ণ হয়েছে। আগামীকাল চেষ্টা করুন অথবা নিজস্ব API কী যুক্ত করুন।",
    };
  }

  const defaultMarks =
    req.marksPerQuestion ?? AI_DEFAULT_MARKS_BY_TYPE[req.questionType];
  const { systemPrompt, userPrompt } = buildAiQuestionBuilderPrompts({
    className: params.className,
    subjectName: params.subjectName,
    chapterOrTopic: req.chapterOrTopic,
    questionType: req.questionType,
    count: req.count,
    difficulty: req.difficulty,
    language: req.language,
    defaultMarks,
  });

  const createModel =
    deps?.createModel ||
    ((ep: ResolvedAiEndpoint) => createResolvedAiChatModel(ep));
  const recordUsage =
    deps?.recordUsage ||
    ((entry) => recordAiUsage(entry, { dbClient: deps?.dbClient }));
  const logger = deps?.logger || console;

  const generateTextFn =
    deps?.generateTextFn ||
    (async (opts: {
      model: any;
      system: string;
      prompt: string;
      temperature?: number;
    }) => {
      const aiSdk = await import("ai");
      return aiSdk.generateText(opts);
    });

  // Enforce own-key isolation: madrasa's own API key NEVER falls back to platform key
  const attempts: ResolvedAiEndpoint[] = [plan.primary];
  if (!plan.primary.usesOwnKey && plan.fallback) {
    attempts.push(plan.fallback);
  }

  let lastFailure: {
    ep: ResolvedAiEndpoint;
    code: string;
    error: string;
    errorCodeForLog: string;
  } | null = null;

  for (let idx = 0; idx < attempts.length; idx++) {
    const ep = attempts[idx];
    const hasNextFallback = idx < attempts.length - 1;

    try {
      const model = await createModel(ep);
      const gen = await generateTextFn({
        model,
        system: systemPrompt,
        prompt: userPrompt,
        temperature: 0.4,
      });

      const validated = parseAndValidateAiQuestionDrafts(gen?.text || "", {
        questionType: req.questionType,
        count: req.count,
        difficulty: req.difficulty,
        language: req.language,
        chapterOrTopic: req.chapterOrTopic,
        defaultMarks,
      });

      if (validated.ok) {
        const usage = gen?.totalUsage || gen?.usage;
        await recordUsage({
          madrasaId: params.madrasaId,
          userId: params.userId,
          feature: "question_builder",
          provider: ep.provider,
          model: ep.model,
          usesOwnKey: ep.usesOwnKey,
          inputTokens:
            typeof usage?.inputTokens === "number" ? usage.inputTokens : null,
          outputTokens:
            typeof usage?.outputTokens === "number" ? usage.outputTokens : null,
          success: true,
          errorCode: null,
        });

        const nextRemainingBuilder =
          quota.remainingBuilder === null
            ? null
            : Math.max(0, quota.remainingBuilder - 1);

        return {
          ok: true,
          drafts: validated.drafts,
          provider: ep.provider,
          providerLabel: ep.providerLabel,
          model: ep.model,
          usesOwnKey: ep.usesOwnKey,
          showProviderBadge: plan.showProviderBadge,
          remainingBuilderQuota: nextRemainingBuilder,
        };
      }

      lastFailure = {
        ep,
        code: validated.code,
        error: validated.error,
        errorCodeForLog: "INVALID_AI_OUTPUT",
      };

      if (hasNextFallback) {
        logger.warn?.(
          `[ai-question-builder] primary provider ${ep.provider} returned invalid JSON schema; retrying fallback ${attempts[idx + 1].provider}`
        );
        continue;
      }
    } catch (err) {
      const safeCode = extractSafeAiErrorCode(err);
      lastFailure = {
        ep,
        code: safeCode,
        error: formatSafeAiProviderErrorBn(err, ep.providerLabel),
        errorCodeForLog: safeCode,
      };

      if (hasNextFallback) {
        logger.warn?.(
          `[ai-question-builder] primary provider ${ep.provider} failed (${safeCode}); retrying fallback ${attempts[idx + 1].provider}`
        );
        continue;
      }
      logger.error?.(
        `[ai-question-builder] provider ${ep.provider} failed (${safeCode})`
      );
    }
  }

  const finalFail = lastFailure || {
    ep: plan.primary,
    code: "PROVIDER_ERROR",
    error: "AI প্রশ্ন খসড়া তৈরি করতে সমস্যা হয়েছে। আবার চেষ্টা করুন।",
    errorCodeForLog: "PROVIDER_ERROR",
  };

  await recordUsage({
    madrasaId: params.madrasaId,
    userId: params.userId,
    feature: "question_builder",
    provider: finalFail.ep.provider,
    model: finalFail.ep.model,
    usesOwnKey: finalFail.ep.usesOwnKey,
    inputTokens: null,
    outputTokens: null,
    success: false,
    errorCode: finalFail.errorCodeForLog,
  });

  return {
    ok: false,
    code: finalFail.code,
    error: finalFail.error,
  };
}

export { normalizeAiProviderKind, AI_DEFAULT_ENDPOINTS, AI_DEFAULT_MODELS };


