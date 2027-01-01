import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  AI_DEFAULT_ENDPOINTS,
  DEFAULT_AI_PLATFORM_SETTINGS,
  evaluateAiQuota,
  getDhakaDayAndMonthBoundsUtc,
  parseAiPlatformSettingsRows,
  resolveAiProviderPlan,
  resolveEffectiveAiQuotaLimits,
  validateCustomAiBaseUrl,
} from "@/lib/ai/providers";
import {
  assertSafeCustomAiUrl,
  checkAiQuotaForRequest,
  createSsrfSafeAiFetch,
  decryptMadrasaAiApiKey,
  encryptMadrasaAiApiKey,
  formatSafeAiProviderErrorBn,
  getAiProviderConfigStatus,
  hasAiEncryptionSecret,
  recordAiUsage,
  saveMadrasaAiSettings,
  testMadrasaAiConnection,
  updateAiPlatformSettings,
} from "@/lib/ai/provider-server";
import { sanitizeBackupExportData } from "@/lib/backup-modules";

const REPO_ROOT = path.resolve(__dirname, "../..");

// ============================================================================
// 1. Provider Resolution Order (Spec §2)
// ============================================================================

describe("Batch 31A — AI Provider Resolution Order", () => {
  const fullEnv = {
    GEMINI_API_KEY: "AQ.gemini-platform-key-1234",
    OPENROUTER_API_KEY: "sk-or-platform-key-5678",
    AI_CUSTOM_API_KEY: "sk-custom-platform-9999",
  };

  it("prioritizes madrasa's own provider+key over platform default and never attaches platform fallback for own key", () => {
    const plan = resolveAiProviderPlan({
      platformSettings: { ...DEFAULT_AI_PLATFORM_SETTINGS, defaultProvider: "openrouter", fallbackEnabled: true },
      madrasaSetting: {
        provider: "gemini",
        model: "gemini-2.5-flash",
        decryptedApiKey: "AQ.madrasa-own-gemini-key",
      },
      env: fullEnv,
    });

    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.primary.source).toBe("madrasa");
      expect(plan.primary.provider).toBe("gemini");
      expect(plan.primary.baseUrl).toBe(AI_DEFAULT_ENDPOINTS.gemini);
      expect(plan.primary.apiKey).toBe("AQ.madrasa-own-gemini-key");
      expect(plan.primary.usesOwnKey).toBe(true);
      expect(plan.fallback).toBeNull(); // own key NEVER falls back to platform key
    }
  });

  it("uses platform default provider with optional fallback when madrasa uses platform_default", () => {
    const withFb = resolveAiProviderPlan({
      platformSettings: {
        ...DEFAULT_AI_PLATFORM_SETTINGS,
        defaultProvider: "gemini",
        geminiModel: "gemini-2.5-flash-lite",
        fallbackEnabled: true,
      },
      madrasaSetting: { provider: "platform_default" },
      env: fullEnv,
    });
    expect(withFb.ok).toBe(true);
    if (withFb.ok) {
      expect(withFb.primary.source).toBe("platform");
      expect(withFb.primary.provider).toBe("gemini");
      expect(withFb.primary.model).toBe("gemini-2.5-flash-lite");
      expect(withFb.primary.usesOwnKey).toBe(false);
      expect(withFb.fallback?.provider).toBe("openrouter");
    }

    const noFb = resolveAiProviderPlan({
      platformSettings: {
        ...DEFAULT_AI_PLATFORM_SETTINGS,
        defaultProvider: "openrouter",
        fallbackEnabled: false,
      },
      madrasaSetting: null,
      env: fullEnv,
    });
    expect(noFb.ok).toBe(true);
    if (noFb.ok) {
      expect(noFb.primary.provider).toBe("openrouter");
      expect(noFb.fallback).toBeNull();
    }
  });

  it("falls back to env (Gemini first, else OpenRouter) and fails soft with Bengali disabled message when nothing is configured", () => {
    // Platform default is custom (not configured), env has Gemini + OpenRouter -> Gemini first
    const envGemini = resolveAiProviderPlan({
      platformSettings: { ...DEFAULT_AI_PLATFORM_SETTINGS, defaultProvider: "custom" },
      madrasaSetting: null,
      env: { GEMINI_API_KEY: "AQ.gem", OPENROUTER_API_KEY: "sk-or-1" },
    });
    expect(envGemini.ok).toBe(true);
    if (envGemini.ok) {
      expect(envGemini.primary.source).toBe("env_fallback");
      expect(envGemini.primary.provider).toBe("gemini");
      expect(envGemini.fallback?.provider).toBe("openrouter");
    }

    // Only OpenRouter key in env -> OpenRouter
    const envOr = resolveAiProviderPlan({
      platformSettings: { ...DEFAULT_AI_PLATFORM_SETTINGS, defaultProvider: "gemini" },
      madrasaSetting: null,
      env: { OPENROUTER_API_KEY: "sk-or-only" },
    });
    expect(envOr.ok).toBe(true);
    if (envOr.ok) {
      expect(envOr.primary.source).toBe("env_fallback");
      expect(envOr.primary.provider).toBe("openrouter");
    }

    // Zero keys -> fail-soft AI disabled message (no throw)
    const none = resolveAiProviderPlan({
      platformSettings: DEFAULT_AI_PLATFORM_SETTINGS,
      madrasaSetting: null,
      env: {},
    });
    expect(none.ok).toBe(false);
    if (!none.ok) {
      expect(none.code).toBe("AI_NOT_CONFIGURED");
      expect(none.error).toContain("কনফিগার");
    }
  });
});

// ============================================================================
// 2. Custom Provider SSRF Prevention (Spec §2)
// ============================================================================

describe("Batch 31A — Custom AI Base URL SSRF guard & redirect blocking", () => {
  it("accepts clean public HTTPS endpoints and rejects HTTP, localhost, private/loopback/link-local IPs, IPv6, and encoded IPs", () => {
    const valid = validateCustomAiBaseUrl("https://api.groq.com/openai/v1/");
    expect(valid.valid).toBe(true);
    if (valid.valid) {
      expect(valid.normalizedUrl).toBe("https://api.groq.com/openai/v1");
    }

    const blockedUrls = [
      "http://api.groq.com/openai/v1", // non-https
      "file:///etc/passwd",
      "https://user:pass@api.groq.com/v1", // embedded credentials
      "https://localhost/v1",
      "https://sub.localhost:8080/v1",
      "https://ollama.local/v1",
      "https://metadata.google.internal/computeMetadata/v1",
      "https://host.docker.internal/v1",
      "https://intranet/v1", // single-label internal host
      "https://127.0.0.1/v1",
      "https://127.255.0.1/v1",
      "https://10.0.0.5/v1",
      "https://172.16.0.1/v1",
      "https://192.168.1.10/v1",
      "https://169.254.169.254/latest/meta-data", // cloud IMDS
      "https://100.64.0.1/v1", // CGNAT
      "https://0.0.0.0/v1",
      "https://[::1]/v1", // IPv6 loopback
      "https://[fc00::1]/v1", // IPv6 ULA
      "https://[fe80::1]/v1", // IPv6 link-local
      "https://2130706433/v1", // decimal IP for 127.0.0.1
      "https://0x7f000001/v1", // hex IP
      "https://0177.0.0.1/v1", // octal IP
    ];

    for (const u of blockedUrls) {
      const check = validateCustomAiBaseUrl(u);
      expect(check.valid, `Expected SSRF reject for ${u}`).toBe(false);
    }
  });

  it("blocks DNS rebinding to private/loopback IPs and refuses HTTP 3xx redirects", async () => {
    const dnsRebind = await assertSafeCustomAiUrl("https://evil.example.com/v1", {
      dnsLookupFn: async () => [{ address: "169.254.169.254", family: 4 }],
    });
    expect(dnsRebind.ok).toBe(false);

    const dnsOk = await assertSafeCustomAiUrl("https://api.example.com/v1", {
      dnsLookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    expect(dnsOk.ok).toBe(true);

    const redirectFetch = createSsrfSafeAiFetch({
      dnsLookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
      baseFetch: vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } })) as any,
    });
    await expect(redirectFetch("https://api.example.com/v1/chat/completions")).rejects.toThrow(
      "SSRF_REDIRECT_BLOCKED"
    );
  });
});

// ============================================================================
// 3. AES-256-GCM Encryption Round-Trip, Key Masking, Audit & Backup Hygiene
// ============================================================================

describe("Batch 31A — AES-256-GCM key encryption, secret hygiene & backup stripping", () => {
  it("encrypts/decrypts round-trip with AI_SETTINGS_SECRET and STEP_UP_SECRET fallback, rejects missing secret and tampering", () => {
    const plain = "AQ.test-secret-gemini-key-9876";
    const envPrimary = { AI_SETTINGS_SECRET: "strong-ai-secret-value-xyz" };

    expect(hasAiEncryptionSecret(envPrimary)).toBe(true);
    const enc1 = encryptMadrasaAiApiKey(plain, envPrimary);
    const enc2 = encryptMadrasaAiApiKey(plain, envPrimary);
    expect(enc1.startsWith("v1:")).toBe(true);
    expect(enc1.split(":")).toHaveLength(4);
    expect(enc1).not.toBe(enc2); // fresh random IV
    expect(enc1).not.toContain(plain);
    expect(decryptMadrasaAiApiKey(enc1, envPrimary)).toBe(plain);

    // Fallback to STEP_UP_SECRET
    const envFallback = { STEP_UP_SECRET: "step-up-fallback-secret-abc" };
    expect(hasAiEncryptionSecret(envFallback)).toBe(true);
    const encStepUp = encryptMadrasaAiApiKey(plain, envFallback);
    expect(decryptMadrasaAiApiKey(encStepUp, envFallback)).toBe(plain);

    // Wrong secret fails decryption
    expect(() => decryptMadrasaAiApiKey(enc1, { AI_SETTINGS_SECRET: "wrong-secret" })).toThrow();

    // Missing BOTH secrets -> refused (never weak hardcoded fallback!)
    expect(hasAiEncryptionSecret({})).toBe(false);
    expect(() => encryptMadrasaAiApiKey(plain, {})).toThrow("AI_ENCRYPTION_SECRET_MISSING");
  });

  it("saves madrasa own key encrypted, returns only masked last4, never logs key in audit, and strips AI keys in backup export", async () => {
    const secretKeyValue = "AQ.never-leak-this-key-4321";
    let storedRow: any = null;
    const auditEvents: any[] = [];

    const fakeDb = {
      from: (table: string) => {
        const b: any = {
          select: () => b,
          eq: () => b,
          maybeSingle: async () =>
            table === "madrasa_ai_settings" ? { data: storedRow, error: null } : { data: null, error: null },
          upsert: async (payload: any) => {
            if (table === "madrasa_ai_settings") storedRow = payload;
            return { error: null };
          },
        };
        return b;
      },
    };

    // Missing encryption secret -> save refused with Bengali message
    const refused = await saveMadrasaAiSettings(
      {
        madrasaId: "m-1",
        actor: { userId: "u-1", email: "admin@m.com", role: "admin" },
        input: { provider: "gemini", newApiKey: secretKeyValue },
      },
      { dbClient: fakeDb, env: {} }
    );
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain("AI_SETTINGS_SECRET");
    expect(storedRow).toBeNull();

    // Valid secret -> saves encrypted, returns only masked last4, audit has zero secret
    const env = { AI_SETTINGS_SECRET: "prod-encryption-secret" };
    const saved = await saveMadrasaAiSettings(
      {
        madrasaId: "m-1",
        actor: { userId: "u-1", email: "admin@m.com", role: "admin" },
        input: { provider: "gemini", model: "gemini-2.5-flash", newApiKey: secretKeyValue },
      },
      {
        dbClient: fakeDb,
        env,
        auditWriter: async (ev) => {
          auditEvents.push(ev);
        },
      }
    );

    expect(saved.ok).toBe(true);
    expect(saved.settings?.hasApiKey).toBe(true);
    expect(saved.settings?.maskedKey).toBe("••••4321");
    expect(JSON.stringify(saved)).not.toContain(secretKeyValue);
    expect(JSON.stringify(saved)).not.toContain("v1:");
    expect(storedRow.api_key_encrypted.startsWith("v1:")).toBe(true);
    expect(decryptMadrasaAiApiKey(storedRow.api_key_encrypted, env)).toBe(secretKeyValue);

    expect(auditEvents).toHaveLength(1);
    expect(auditEvents[0].action).toBe("MADRASA_AI_SETTINGS_UPDATED");
    expect(JSON.stringify(auditEvents[0])).not.toContain(secretKeyValue);
    expect(JSON.stringify(auditEvents[0])).not.toContain(storedRow.api_key_encrypted);

    // Provider configured status never exposes env keys
    const statusRes = getAiProviderConfigStatus({
      GEMINI_API_KEY: secretKeyValue,
      OPENROUTER_API_KEY: "",
      AI_SETTINGS_SECRET: "super-secret-enc",
    });
    expect(JSON.stringify(statusRes)).not.toContain(secretKeyValue);
    expect(JSON.stringify(statusRes)).not.toContain("super-secret-enc");
    expect(statusRes.providers.find((p) => p.provider === "gemini")?.configured).toBe(true);
    expect(statusRes.providers.find((p) => p.provider === "openrouter")?.configured).toBe(false);
    expect(statusRes.encryptionSecretConfigured).toBe(true);

    // Backup export strips madrasa_ai_settings and api_key_encrypted
    const sanitizedBackup = sanitizeBackupExportData({
      madrasa: { name: "Test" },
      madrasa_ai_settings: [storedRow],
      nested: { api_key_encrypted: storedRow.api_key_encrypted, safeField: "keep" },
    });
    expect(sanitizedBackup.madrasa_ai_settings).toBeUndefined();
    expect(sanitizedBackup.nested.api_key_encrypted).toBeUndefined();
    expect(sanitizedBackup.nested.safeField).toBe("keep");
  });
});

// ============================================================================
// 4. Daily Quota (Asia/Dhaka), Own-Key Bypass, Aggregate RPC & Connection Test
// ============================================================================

describe("Batch 31A — Quota evaluation, Asia/Dhaka reset, aggregate RPC & connection test", () => {
  it("computes Asia/Dhaka day boundaries accurately and enforces platform vs own-key quota rules", () => {
    // 2026-12-30 18:30 UTC == 2026-12-31 00:30 Asia/Dhaka!
    const bounds = getDhakaDayAndMonthBoundsUtc(new Date("2026-12-30T18:30:00.000Z"));
    expect(bounds.dhakaDate).toBe("2026-12-31");
    expect(bounds.dhakaMonth).toBe("2026-12");
    expect(bounds.dayStartIso).toBe("2026-12-30T18:00:00.000Z");

    const defaultLimits = resolveEffectiveAiQuotaLimits(DEFAULT_AI_PLATFORM_SETTINGS, null);
    expect(defaultLimits).toEqual({
      madrasaDaily: 100,
      userDaily: 30,
      builderDaily: 20,
      ownKeyUserDaily: 60,
    });

    // Madrasa overrides take precedence
    const overriddenLimits = resolveEffectiveAiQuotaLimits(DEFAULT_AI_PLATFORM_SETTINGS, {
      quotaMadrasaDailyOverride: 250,
      quotaUserDailyOverride: 50,
      quotaBuilderDailyOverride: 40,
    });
    expect(overriddenLimits.madrasaDaily).toBe(250);
    expect(overriddenLimits.userDaily).toBe(50);
    expect(overriddenLimits.builderDaily).toBe(40);

    // Platform key: user cap 30 blocks
    const userBlocked = evaluateAiQuota({
      feature: "assistant",
      usesOwnKey: false,
      counts: { madrasaTotal: 35, madrasaBuilder: 5, userTotal: 30, userOwnKeyTotal: 0 },
      limits: defaultLimits,
    });
    expect(userBlocked.allowed).toBe(false);
    expect(userBlocked.code).toBe("AI_USER_QUOTA_EXCEEDED");

    // Platform key: builder cap 20 blocks question_builder, but allows assistant
    const builderBlocked = evaluateAiQuota({
      feature: "question_builder",
      usesOwnKey: false,
      counts: { madrasaTotal: 25, madrasaBuilder: 20, userTotal: 5, userOwnKeyTotal: 0 },
      limits: defaultLimits,
    });
    expect(builderBlocked.allowed).toBe(false);
    expect(builderBlocked.code).toBe("AI_BUILDER_QUOTA_EXCEEDED");

    const assistantStillOk = evaluateAiQuota({
      feature: "assistant",
      usesOwnKey: false,
      counts: { madrasaTotal: 25, madrasaBuilder: 20, userTotal: 5, userOwnKeyTotal: 0 },
      limits: defaultLimits,
    });
    expect(assistantStillOk.allowed).toBe(true);

    // Own key: ignores madrasa 100/day & builder 20/day; enforces only ownKeyUserDaily 60/day
    const ownKeyAllowed = evaluateAiQuota({
      feature: "question_builder",
      usesOwnKey: true,
      counts: { madrasaTotal: 500, madrasaBuilder: 200, userTotal: 90, userOwnKeyTotal: 59 },
      limits: defaultLimits,
    });
    expect(ownKeyAllowed.allowed).toBe(true);
    expect(ownKeyAllowed.remainingMadrasa).toBeNull();
    expect(ownKeyAllowed.remainingUser).toBe(1);

    const ownKeyBlocked = evaluateAiQuota({
      feature: "assistant",
      usesOwnKey: true,
      counts: { madrasaTotal: 0, madrasaBuilder: 0, userTotal: 0, userOwnKeyTotal: 60 },
      limits: defaultLimits,
    });
    expect(ownKeyBlocked.allowed).toBe(false);
    expect(ownKeyBlocked.code).toBe("AI_OWN_KEY_RATE_LIMIT");
  });

  it("uses DB aggregate RPC for quota, fails soft if ai_usage_log is missing, never stores prompts in usage log, and excludes connection test from quota", async () => {
    const rpcCalls: any[] = [];
    const insertedLogs: any[] = [];

    const rpcDb = {
      rpc: vi.fn(async (fn: string, args: any) => {
        rpcCalls.push({ fn, args });
        return {
          data: {
            madrasa_total: 100,
            madrasa_builder: 10,
            user_total: 12,
            user_own_key_total: 0,
          },
          error: null,
        };
      }),
      from: (table: string) => {
        const b: any = {
          select: () => b,
          eq: () => b,
          in: () => b,
          maybeSingle: async () => ({ data: null, error: null }),
          insert: async (row: any) => {
            if (table === "ai_usage_log") insertedLogs.push(row);
            return { error: null };
          },
          then: (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve),
        };
        return b;
      },
    };

    const qRes = await checkAiQuotaForRequest(
      {
        madrasaId: "m-1",
        userId: "u-1",
        feature: "assistant",
        usesOwnKey: false,
        platformSettings: DEFAULT_AI_PLATFORM_SETTINGS,
        madrasaOverrides: null,
      },
      { dbClient: rpcDb }
    );
    expect(qRes.allowed).toBe(false);
    expect(qRes.code).toBe("AI_MADRASA_QUOTA_EXCEEDED");
    expect(rpcCalls[0]?.fn).toBe("get_ai_daily_usage_counts");

    // Missing table -> fail-soft allowed
    const missingDb = {
      rpc: vi.fn(async () => ({
        data: null,
        error: { code: "42P01", message: 'relation "public.ai_usage_log" does not exist' },
      })),
    };
    const fsRes = await checkAiQuotaForRequest(
      {
        madrasaId: "m-1",
        userId: "u-1",
        feature: "assistant",
        usesOwnKey: false,
        platformSettings: DEFAULT_AI_PLATFORM_SETTINGS,
        madrasaOverrides: null,
      },
      { dbClient: missingDb }
    );
    expect(fsRes.allowed).toBe(true);
    expect(fsRes.failSoft).toBe(true);

    // recordAiUsage inserts ONLY metadata (zero prompt/answer fields)
    await recordAiUsage(
      {
        madrasaId: "m-1",
        userId: "u-1",
        feature: "assistant",
        provider: "gemini",
        model: "gemini-2.5-flash",
        usesOwnKey: false,
        inputTokens: 120,
        outputTokens: 80,
        success: true,
      },
      { dbClient: rpcDb }
    );
    expect(insertedLogs).toHaveLength(1);
    expect(Object.keys(insertedLogs[0]).sort()).toEqual([
      "error_code",
      "feature",
      "input_tokens",
      "madrasa_id",
      "model",
      "output_tokens",
      "provider",
      "success",
      "user_id",
      "uses_own_key",
    ]);

    // Connection test does NOT insert into ai_usage_log and sanitizes errors
    const testFetch = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }), { status: 200 }));
    const connOk = await testMadrasaAiConnection(
      { madrasaId: "m-1" },
      { dbClient: rpcDb, env: { GEMINI_API_KEY: "AQ.secret-key" }, fetchFn: testFetch as any }
    );
    expect(connOk.ok).toBe(true);
    expect(connOk.provider).toBe("gemini");
    expect(insertedLogs).toHaveLength(1); // unchanged — test request not counted in quota!

    // Safe error never leaks secret/raw body
    const failFetch = vi.fn(async () => new Response("Invalid key AQ.secret-key at internal-host", { status: 401 }));
    const connFail = await testMadrasaAiConnection(
      { madrasaId: "m-1" },
      { dbClient: rpcDb, env: { GEMINI_API_KEY: "AQ.secret-key" }, fetchFn: failFetch as any }
    );
    expect(connFail.ok).toBe(false);
    expect(connFail.messageBn).not.toContain("AQ.secret-key");
    expect(connFail.messageBn).not.toContain("internal-host");
    expect(formatSafeAiProviderErrorBn(429, "Gemini")).toContain("সীমা");
  });
});

// ============================================================================
// 5. Platform Settings Validation, Client/Server Boundary & Migration Hygiene
// ============================================================================

describe("Batch 31A — Platform settings SSRF check, boundaries & migration hygiene", () => {
  it("validates custom URL in updateAiPlatformSettings and writes platform audit log", async () => {
    const upserts: any[] = [];
    const audits: any[] = [];
    const fakeDb = {
      from: (table: string) => {
        const b: any = {
          select: () => b,
          in: () => b,
          limit: () => b,
          maybeSingle: async () => ({ data: { id: "m-1" }, error: null }),
          upsert: async (rows: any) => {
            upserts.push({ table, rows });
            return { error: null };
          },
          then: (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve),
        };
        return b;
      },
    };

    const actor = {
      userId: "plat-1",
      email: "director@qawmierp.shop",
      fullName: "Platform Admin",
      madrasaId: null,
    };

    // Reject SSRF custom URL
    const bad = await updateAiPlatformSettings(
      {
        actor,
        settings: {
          defaultProvider: "custom",
          customBaseUrl: "http://127.0.0.1:11434/v1",
          customModel: "llama3",
        },
      },
      { dbClient: fakeDb }
    );
    expect(bad.ok).toBe(false);
    expect(upserts).toHaveLength(0);

    // Valid settings persist + audit
    const ok = await updateAiPlatformSettings(
      {
        actor,
        settings: {
          defaultProvider: "gemini",
          geminiModel: "gemini-2.5-flash",
          quotaMadrasaDaily: 120,
        },
      },
      {
        dbClient: fakeDb,
        auditWriter: async (ev) => {
          audits.push(ev);
        },
      }
    );
    expect(ok.ok).toBe(true);
    expect(ok.settings?.quotaMadrasaDaily).toBe(120);
    expect(audits).toHaveLength(1);
    expect(audits[0].action).toBe("PLATFORM_AI_SETTINGS_UPDATED");
    expect(parseAiPlatformSettingsRows(upserts[0].rows).quotaMadrasaDaily).toBe(120);
  });

  it("enforces client/server boundaries, role guards, and service_role RLS in SQL migration", () => {
    const clientFiles = [
      "app/dashboard/settings/ai/AiSettingsClient.tsx",
      "app/platform/subscriptions/PlatformAiSettingsPanel.tsx",
      "app/platform/madrasas/[id]/PlatformMadrasaAiQuotaPanel.tsx",
    ];
    for (const rel of clientFiles) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      expect(src, `${rel} must not import provider-server`).not.toContain("provider-server");
    }

    const actionsSrc = fs.readFileSync(path.join(REPO_ROOT, "app/actions/ai-settings.ts"), "utf8");
    expect(actionsSrc).toContain('writeGuard("settings")');
    expect(actionsSrc).toContain("MADRASA_AI_ADMIN_ROLES");

    const sql = fs.readFileSync(
      path.join(REPO_ROOT, "supabase_followup176_ai_settings_usage_migration.sql"),
      "utf8"
    );
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.madrasa_ai_settings");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.ai_usage_log");
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("TO service_role");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.get_ai_daily_usage_counts");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.get_platform_ai_usage_summary");
    const sqlNoComments = sql.replace(/--.*$/gm, "");
    expect(sqlNoComments).not.toMatch(/\bprompt\s+text\b/i);
    expect(sqlNoComments).not.toMatch(/\bresponse\s+text\b/i);
  });
});
