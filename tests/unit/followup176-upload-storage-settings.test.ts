import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import {
  DEFAULT_UPLOAD_FALLBACK_ORDER,
  DEFAULT_UPLOAD_STORAGE_SETTINGS,
  KB,
  normalizeUploadFallbackOrder,
  parseUploadStorageSettingsRows,
  resolveUploadProviderChain,
  UPLOAD_STORAGE_SETTING_KEYS,
} from "@/lib/upload-limits";
import {
  checkMadrasaUploadQuota,
  checkUploadSubscriptionAccess,
  getUploadProviderConfigStatus,
  getUploadStoragePlatformSettings,
  handleServerImageUpload,
  resetUploadRateLimitForTests,
  updateUploadStoragePlatformSettings,
} from "@/lib/upload-server";
import {
  DEFAULT_SUBSCRIPTION_SETTINGS,
  formatPublicAdmissionClosedMessageBn,
  SUBSCRIPTION_BLOCKED_CODE,
  SUBSCRIPTION_READ_ONLY_CODE,
  SUBSCRIPTION_SUSPENDED_CODE,
  type MadrasaSubscriptionBundle,
} from "@/lib/subscription";

const REPO_ROOT = path.resolve(__dirname, "../..");

function makeBundle(
  access: "full" | "read_only" | "blocked",
  phase: MadrasaSubscriptionBundle["effective"]["phase"] = access === "full" ? "paid" : "expired"
): MadrasaSubscriptionBundle {
  return {
    schemaReady: true,
    subscription: null,
    plan: null,
    settings: { ...DEFAULT_SUBSCRIPTION_SETTINGS },
    effective: {
      status: phase === "suspended" ? "suspended" : access === "full" ? "paid" : "unpaid",
      phase,
      access,
      daysLeft: access === "full" ? 20 : 0,
      endsAt: null,
      graceEndsAt: null,
      studentLimit: null,
      allowedModules: null,
      expiryBehavior: access === "blocked" ? "blocked" : "read_only",
      enforcementBypassed: false,
      grandfathered: false,
      planId: null,
      planSlug: null,
      planNameBn: null,
      banner: null,
    },
  };
}

function makeBaseFakeDb(options?: {
  platformSettingRows?: Array<{ key: string; value: unknown }>;
  platformSettingsError?: { code: string; message: string } | null;
  quotaRpcBytes?: number;
  quotaRpcError?: { code: string; message: string } | null;
  quotaAggregateBytes?: number;
  supabaseUploadUrl?: string | null;
}) {
  const upserts: any[] = [];
  const selectCalls: Array<{ table: string; columns: string }> = [];
  const rpcCalls: Array<{ fn: string; args: any }> = [];

  const db = {
    upserts,
    selectCalls,
    rpcCalls,
    rpc: vi.fn(async (fn: string, args: any) => {
      rpcCalls.push({ fn, args });
      if (options?.quotaRpcError) {
        return { data: null, error: options.quotaRpcError };
      }
      return { data: options?.quotaRpcBytes ?? 0, error: null };
    }),
    from: (table: string) => {
      const b: any = {
        select: (columns: string) => {
          selectCalls.push({ table, columns });
          return b;
        },
        eq: () => b,
        in: () => b,
        upsert: (rows: any[]) => {
          upserts.push({ table, rows });
          return Promise.resolve({ error: null });
        },
        insert: () => Promise.resolve({ error: null }),
        then: (resolve: any) => {
          if (table === "platform_settings") {
            if (options?.platformSettingsError) {
              return Promise.resolve({
                data: null,
                error: options.platformSettingsError,
              }).then(resolve);
            }
            return Promise.resolve({
              data: options?.platformSettingRows ?? [],
              error: null,
            }).then(resolve);
          }
          if (table === "upload_usage") {
            return Promise.resolve({
              data: [{ total_bytes: options?.quotaAggregateBytes ?? 0 }],
              error: null,
            }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return b;
    },
    storage: {
      createBucket: vi.fn(async () => ({ error: null })),
      from: () => ({
        upload: vi.fn(async (p: string) =>
          options?.supabaseUploadUrl
            ? { data: { path: p }, error: null }
            : { data: null, error: { message: "supabase down" } }
        ),
        getPublicUrl: vi.fn(() => ({
          data: { publicUrl: options?.supabaseUploadUrl || "" },
        })),
      }),
    },
  };
  return db;
}

beforeEach(() => {
  resetUploadRateLimitForTests();
});

// ============================================================================
// 1. platform_settings Parsing, Defaults & Fail-Soft
// ============================================================================

describe("Batch 30B — platform_settings upload storage defaults & parsing", () => {
  it("defaults to r2 primary, fallback enabled, and iili/imgbb/catbox/supabase order when keys or table are missing", async () => {
    expect(parseUploadStorageSettingsRows([])).toEqual(DEFAULT_UPLOAD_STORAGE_SETTINGS);

    const parsedComma = parseUploadStorageSettingsRows([
      { key: UPLOAD_STORAGE_SETTING_KEYS.PROVIDER, value: "imgbb" },
      { key: UPLOAD_STORAGE_SETTING_KEYS.FALLBACK_ENABLED, value: "false" },
      { key: UPLOAD_STORAGE_SETTING_KEYS.FALLBACK_ORDER, value: "supabase, iili, imgbb, invalid" },
    ]);
    expect(parsedComma).toEqual({
      provider: "imgbb",
      fallbackEnabled: false,
      fallbackOrder: ["supabase", "iili", "imgbb"],
    });

    expect(normalizeUploadFallbackOrder("freeimage, imgbb, catbox, supabase")).toEqual([
      ...DEFAULT_UPLOAD_FALLBACK_ORDER,
    ]);

    // Chain resolution
    expect(resolveUploadProviderChain(DEFAULT_UPLOAD_STORAGE_SETTINGS)).toEqual([
      "r2",
      "iili",
      "imgbb",
      "catbox",
      "supabase",
    ]);
    expect(
      resolveUploadProviderChain({
        provider: "imgbb",
        fallbackEnabled: true,
        fallbackOrder: ["iili", "imgbb", "catbox", "supabase"],
      })
    ).toEqual(["imgbb", "iili", "catbox", "supabase"]);
    expect(
      resolveUploadProviderChain({
        provider: "r2",
        fallbackEnabled: false,
        fallbackOrder: ["iili", "imgbb", "catbox", "supabase"],
      })
    ).toEqual(["r2"]);

    // Missing platform_settings table -> fail-soft default, never throws
    const missingDb = makeBaseFakeDb({
      platformSettingsError: {
        code: "42P01",
        message: 'relation "public.platform_settings" does not exist',
      },
    });
    const res = await getUploadStoragePlatformSettings(missingDb);
    expect(res.schemaReady).toBe(false);
    expect(res.settings).toEqual(DEFAULT_UPLOAD_STORAGE_SETTINGS);
  });
});

// ============================================================================
// 2. Admin-Selected Provider Routing & Fallback On/Off Behavior
// ============================================================================

describe("Batch 30B — Admin storage provider selection & fallback enforcement", () => {
  const validPngPromise = sharp({
    create: { width: 320, height: 320, channels: 3, background: { r: 20, g: 100, b: 70 } },
  })
    .png()
    .toBuffer();

  const fullEnv = {
    R2_ACCOUNT_ID: "acc",
    R2_ACCESS_KEY_ID: "key",
    R2_SECRET_ACCESS_KEY: "sec",
    R2_BUCKET: "qawmierp-uploads",
    R2_PUBLIC_BASE_URL: "https://images.qawmierp.shop",
    FREEIMAGE_API_KEY: "iili-secret",
    IMGBB_API_KEY: "imgbb-secret",
  };

  it("uses admin-selected ImgBB first even when R2 is configured, and ignores client preferredProvider override", async () => {
    const validPng = await validPngPromise;
    const calledUrls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      calledUrls.push(String(url));
      if (String(url).includes("api.imgbb.com")) {
        return new Response(JSON.stringify({ data: { url: "https://i.ibb.co/admin-pick.webp" } }), {
          status: 200,
        });
      }
      return new Response(null, { status: 200 });
    });

    const db = makeBaseFakeDb({
      platformSettingRows: [
        { key: UPLOAD_STORAGE_SETTING_KEYS.PROVIDER, value: "imgbb" },
        { key: UPLOAD_STORAGE_SETTING_KEYS.FALLBACK_ENABLED, value: true },
        { key: UPLOAD_STORAGE_SETTING_KEYS.FALLBACK_ORDER, value: ["iili", "catbox", "supabase"] },
      ],
    });

    const res = await handleServerImageUpload(
      {
        rawBuffer: validPng,
        uploadType: "profile",
        madrasaId: "m-1",
        userId: "u-1",
        preferredProvider: "iili.io", // client override must be ignored
      },
      { dbClient: db, fetchFn: fetchMock as any, env: fullEnv }
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.provider).toBe("ImgBB");
      expect(res.url).toBe("https://i.ibb.co/admin-pick.webp");
    }
    expect(calledUrls).toHaveLength(1);
    expect(calledUrls[0]).toContain("api.imgbb.com");
  });

  it("uses admin-selected Supabase Storage first when configured by platform admin", async () => {
    const validPng = await validPngPromise;
    const fetchMock = vi.fn();
    const db = makeBaseFakeDb({
      platformSettingRows: [
        { key: UPLOAD_STORAGE_SETTING_KEYS.PROVIDER, value: "supabase" },
        { key: UPLOAD_STORAGE_SETTING_KEYS.FALLBACK_ENABLED, value: true },
      ],
      supabaseUploadUrl: "https://proj.supabase.co/storage/v1/object/public/assignments/m-1/test.webp",
    });

    const res = await handleServerImageUpload(
      {
        rawBuffer: validPng,
        uploadType: "general",
        madrasaId: "m-1",
        userId: "u-2",
      },
      { dbClient: db, fetchFn: fetchMock as any, env: fullEnv }
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.provider).toBe("supabase");
      expect(res.url).toContain("supabase.co");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns Bengali error without falling back when chosen provider is unconfigured and fallback is disabled", async () => {
    const validPng = await validPngPromise;
    const fetchMock = vi.fn();
    const db = makeBaseFakeDb({
      platformSettingRows: [
        { key: UPLOAD_STORAGE_SETTING_KEYS.PROVIDER, value: "r2" },
        { key: UPLOAD_STORAGE_SETTING_KEYS.FALLBACK_ENABLED, value: false },
      ],
    });

    const res = await handleServerImageUpload(
      {
        rawBuffer: validPng,
        uploadType: "profile",
        madrasaId: "m-2",
        userId: "u-3",
      },
      {
        dbClient: db,
        fetchFn: fetchMock as any,
        env: { FREEIMAGE_API_KEY: "iili-key", IMGBB_API_KEY: "imgbb-key" }, // R2 missing!
      }
    );

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(503);
      expect(res.code).toBe("UPLOAD_PROVIDER_NOT_CONFIGURED");
      expect(res.error).toContain("কনফিগার করা নেই");
      expect(res.error).toContain("ফলব্যাক বন্ধ");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns Bengali error without touching fallback when configured primary fails and fallback is disabled", async () => {
    const validPng = await validPngPromise;
    const calledUrls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      calledUrls.push(String(url));
      return new Response("R2 outage", { status: 500 });
    });
    const db = makeBaseFakeDb({
      platformSettingRows: [
        { key: UPLOAD_STORAGE_SETTING_KEYS.PROVIDER, value: "r2" },
        { key: UPLOAD_STORAGE_SETTING_KEYS.FALLBACK_ENABLED, value: false },
      ],
    });

    const res = await handleServerImageUpload(
      {
        rawBuffer: validPng,
        uploadType: "profile",
        madrasaId: "m-3",
        userId: "u-4",
      },
      { dbClient: db, fetchFn: fetchMock as any, env: fullEnv }
    );

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(503);
      expect(res.code).toBe("UPLOAD_PROVIDER_UNAVAILABLE");
      expect(res.error).toContain("ফলব্যাক বন্ধ");
    }
    // Only R2 was attempted; never fell through to iili/ImgBB/Catbox
    expect(calledUrls).toHaveLength(1);
    expect(calledUrls[0]).toContain("r2.cloudflarestorage.com");
  });
});

// ============================================================================
// 3. Configured Status Inspector (Zero Secrets) & Admin Update Audit Log
// ============================================================================

describe("Batch 30B — Provider configured status (no secrets) & platform settings audit log", () => {
  it("reports boolean configured status only and NEVER leaks env key values", () => {
    const secretVal = "SUPER_SECRET_TOKEN_987654321";
    const statuses = getUploadProviderConfigStatus({
      R2_ACCOUNT_ID: "acc",
      R2_ACCESS_KEY_ID: secretVal,
      R2_SECRET_ACCESS_KEY: secretVal,
      R2_BUCKET: "bucket",
      R2_PUBLIC_BASE_URL: "https://images.qawmierp.shop",
      IMGBB_API_KEY: secretVal,
      FREEIMAGE_API_KEY: "",
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: secretVal,
    });

    const byKey = Object.fromEntries(statuses.map((s) => [s.provider, s]));
    expect(byKey.r2.configured).toBe(true);
    expect(byKey.iili.configured).toBe(false);
    expect(byKey.imgbb.configured).toBe(true);
    expect(byKey.catbox.configured).toBe(true);
    expect(byKey.supabase.configured).toBe(true);

    expect(JSON.stringify(statuses)).not.toContain(secretVal);
  });

  it("persists platform_settings keys and writes a platform audit log on update", async () => {
    const db = makeBaseFakeDb({ platformSettingRows: [] });
    const auditEvents: any[] = [];

    const res = await updateUploadStoragePlatformSettings(
      {
        actor: {
          userId: "plat-admin-1",
          email: "director@qawmierp.shop",
          fullName: "Platform Director",
          madrasaId: null,
        },
        settings: {
          provider: "imgbb",
          fallbackEnabled: false,
          fallbackOrder: ["r2", "iili", "supabase"],
        },
      },
      {
        dbClient: db,
        auditWriter: async (ev) => {
          auditEvents.push(ev);
        },
        now: new Date("2026-12-31T02:00:00.000Z"),
      }
    );

    expect(res.ok).toBe(true);
    expect(res.settings).toEqual({
      provider: "imgbb",
      fallbackEnabled: false,
      fallbackOrder: ["r2", "iili", "supabase"],
    });

    expect(db.upserts).toHaveLength(1);
    expect(db.upserts[0].table).toBe("platform_settings");
    expect(db.upserts[0].rows.map((r: any) => r.key)).toEqual([
      UPLOAD_STORAGE_SETTING_KEYS.PROVIDER,
      UPLOAD_STORAGE_SETTING_KEYS.FALLBACK_ENABLED,
      UPLOAD_STORAGE_SETTING_KEYS.FALLBACK_ORDER,
    ]);

    expect(auditEvents).toHaveLength(1);
    expect(auditEvents[0].module).toBe("platform");
    expect(auditEvents[0].action).toBe("PLATFORM_UPLOAD_STORAGE_SETTINGS_UPDATED");
    expect(auditEvents[0].actorId).toBe("plat-admin-1");
    expect(auditEvents[0].oldValue).toEqual(DEFAULT_UPLOAD_STORAGE_SETTINGS);
    expect(auditEvents[0].newValue).toEqual(res.settings);

    // Invalid provider rejected cleanly
    const bad = await updateUploadStoragePlatformSettings(
      {
        actor: {
          userId: "plat-admin-1",
          email: "director@qawmierp.shop",
          fullName: "Platform Director",
          madrasaId: null,
        },
        settings: { provider: "unknown-host", fallbackEnabled: true, fallbackOrder: ["iili"] },
      },
      { dbClient: db }
    );
    expect(bad.ok).toBe(false);
  });
});

// ============================================================================
// 4. Subscription Read-Only / Blocked Guard on Uploads (Fail-Open + Bypass)
// ============================================================================

describe("Batch 30B — Upload subscription read-only / blocked enforcement", () => {
  it("blocks read_only and blocked madrasas, allows platform admin bypass, blocks closed public admission, and fails open on errors", async () => {
    // 1. read_only -> staff denied with 403 SUBSCRIPTION_READ_ONLY
    const roStaff = await checkUploadSubscriptionAccess(
      { madrasaId: "m-1", userRole: "admin" },
      { subscriptionBundleLoader: async () => makeBundle("read_only", "expired") }
    );
    expect(roStaff.allowed).toBe(false);
    if (!roStaff.allowed) {
      expect(roStaff.status).toBe(403);
      expect(roStaff.code).toBe(SUBSCRIPTION_READ_ONLY_CODE);
      expect(roStaff.error).toContain("01600989555");
    }

    // 2. read_only -> portal role gets soft non-billing message
    const roPortal = await checkUploadSubscriptionAccess(
      { madrasaId: "m-1", userRole: "guardian" },
      { subscriptionBundleLoader: async () => makeBundle("read_only", "expired") }
    );
    expect(roPortal.allowed).toBe(false);
    if (!roPortal.allowed) {
      expect(roPortal.status).toBe(403);
      expect(roPortal.code).toBe(SUBSCRIPTION_READ_ONLY_CODE);
      expect(roPortal.error).not.toContain("01600989555");
    }

    // 3. blocked / suspended -> 403
    const blocked = await checkUploadSubscriptionAccess(
      { madrasaId: "m-1", userRole: "admin" },
      { subscriptionBundleLoader: async () => makeBundle("blocked", "expired") }
    );
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) expect(blocked.code).toBe(SUBSCRIPTION_BLOCKED_CODE);

    const suspended = await checkUploadSubscriptionAccess(
      { madrasaId: "m-1", userRole: "admin" },
      { subscriptionBundleLoader: async () => makeBundle("blocked", "suspended") }
    );
    expect(suspended.allowed).toBe(false);
    if (!suspended.allowed) expect(suspended.code).toBe(SUBSCRIPTION_SUSPENDED_CODE);

    // 4. Platform admin ALWAYS bypasses even on blocked madrasa
    const platBypass = await checkUploadSubscriptionAccess(
      { madrasaId: "m-1", isPlatformAdmin: true },
      { subscriptionBundleLoader: async () => makeBundle("blocked", "suspended") }
    );
    expect(platBypass.allowed).toBe(true);

    // 5. Public admission photo blocked when read_only or blocked, allowed when full
    const pubRo = await checkUploadSubscriptionAccess(
      { madrasaId: "m-1", isPublicAdmission: true },
      { subscriptionBundleLoader: async () => makeBundle("read_only", "expired") }
    );
    expect(pubRo.allowed).toBe(false);
    if (!pubRo.allowed) {
      expect(pubRo.status).toBe(403);
      expect(pubRo.error).toBe(formatPublicAdmissionClosedMessageBn());
    }

    const pubFull = await checkUploadSubscriptionAccess(
      { madrasaId: "m-1", isPublicAdmission: true },
      { subscriptionBundleLoader: async () => makeBundle("full", "paid") }
    );
    expect(pubFull.allowed).toBe(true);

    // 6. Fail-open when subscription loader throws
    const failOpen = await checkUploadSubscriptionAccess(
      { madrasaId: "m-1", userRole: "admin" },
      {
        subscriptionBundleLoader: async () => {
          throw new Error("Transient DB error");
        },
      }
    );
    expect(failOpen.allowed).toBe(true);
    if (failOpen.allowed) expect(failOpen.failSoft).toBe(true);
  });
});

// ============================================================================
// 5. Quota DB Aggregate RPC + PostgREST Aggregate Fallback (No JS Row Sum)
// ============================================================================

describe("Batch 30B — Quota DB aggregate RPC & PostgREST sum fallback", () => {
  it("uses get_madrasa_upload_usage_bytes RPC directly without scanning upload_usage rows", async () => {
    const db = makeBaseFakeDb({ quotaRpcBytes: 900 * KB });
    const okRes = await checkMadrasaUploadQuota("m-rpc", 50 * KB, {
      dbClient: db,
      env: { UPLOAD_QUOTA_BYTES_PER_MADRASA: String(1000 * KB) },
    });
    expect(okRes.allowed).toBe(true);
    expect(okRes.usedBytes).toBe(900 * KB);
    expect(db.rpcCalls).toEqual([
      { fn: "get_madrasa_upload_usage_bytes", args: { p_madrasa_id: "m-rpc" } },
    ]);
    expect(db.selectCalls).toHaveLength(0);

    const overRes = await checkMadrasaUploadQuota("m-rpc", 150 * KB, {
      dbClient: db,
      env: { UPLOAD_QUOTA_BYTES_PER_MADRASA: String(1000 * KB) },
    });
    expect(overRes.allowed).toBe(false);
    expect(overRes.usedBytes).toBe(900 * KB);
  });

  it("falls back to PostgREST DB-side bytes.sum() aggregate when RPC is missing, and fails soft when table is missing", async () => {
    const dbFallback = makeBaseFakeDb({
      quotaRpcError: { code: "42883", message: "function public.get_madrasa_upload_usage_bytes(uuid) does not exist" },
      quotaAggregateBytes: 850 * KB,
    });

    const over = await checkMadrasaUploadQuota("m-agg", 200 * KB, {
      dbClient: dbFallback,
      env: { UPLOAD_QUOTA_BYTES_PER_MADRASA: String(1000 * KB) },
    });
    expect(over.allowed).toBe(false);
    expect(over.usedBytes).toBe(850 * KB);
    expect(dbFallback.selectCalls).toEqual([
      { table: "upload_usage", columns: "total_bytes:bytes.sum()" },
    ]);

    // Missing table -> fail-soft allowed
    const missingTableDb = {
      rpc: vi.fn(async () => ({
        data: null,
        error: { code: "PGRST202", message: "Could not find the function" },
      })),
      from: () => {
        const b: any = {
          select: () => b,
          eq: () => b,
          in: () => b,
          then: (resolve: any) =>
            Promise.resolve({
              data: null,
              error: { code: "42P01", message: 'relation "public.upload_usage" does not exist' },
            }).then(resolve),
        };
        return b;
      },
    };
    const fsRes = await checkMadrasaUploadQuota("m-missing", 500 * KB, {
      dbClient: missingTableDb,
      env: { UPLOAD_QUOTA_BYTES_PER_MADRASA: String(1000 * KB) },
    });
    expect(fsRes.allowed).toBe(true);
    expect(fsRes.failSoft).toBe(true);
  });
});

// ============================================================================
// 6. Static UI, Route Wiring & Migration Hygiene
// ============================================================================

describe("Batch 30B — UI cleanup, route wiring & migration hygiene", () => {
  it("removes user iili.io/ImgBB selector from ImageUploader, enforces platform admin on storage settings, wires subscription checks on both routes, and includes service_role RPC migration", () => {
    const uploaderSrc = fs.readFileSync(path.join(REPO_ROOT, "components/ImageUploader.tsx"), "utf8");
    expect(uploaderSrc).not.toContain("preferredProvider");
    expect(uploaderSrc).not.toContain("iili.io / ImgBB");
    expect(uploaderSrc).not.toContain("iili.io শুধুমাত্র");
    expect(uploaderSrc).not.toContain("সার্ভার:");

    const panelSrc = fs.readFileSync(
      path.join(REPO_ROOT, "app/platform/subscriptions/PlatformUploadStoragePanel.tsx"),
      "utf8"
    );
    expect(panelSrc).not.toContain("upload-server");
    expect(panelSrc).toContain("updateUploadStoragePlatformSettingsAction");

    const actionsSrc = fs.readFileSync(
      path.join(REPO_ROOT, "app/actions/platform-subscriptions.ts"),
      "utf8"
    );
    expect(actionsSrc).toContain("export async function updateUploadStoragePlatformSettingsAction");
    expect(actionsSrc).toContain("requirePlatformAdmin()");

    const webRouteSrc = fs.readFileSync(
      path.join(REPO_ROOT, "app/api/upload-image/route.ts"),
      "utf8"
    );
    expect(webRouteSrc).toContain("checkUploadSubscriptionAccess");

    const mobileRouteSrc = fs.readFileSync(
      path.join(REPO_ROOT, "app/api/mobile/upload/route.ts"),
      "utf8"
    );
    expect(mobileRouteSrc).toContain("requireWrite: true");

    const sql = fs.readFileSync(
      path.join(REPO_ROOT, "supabase_followup175_upload_storage_migration.sql"),
      "utf8"
    );
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.get_madrasa_upload_usage_bytes");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.get_madrasa_upload_usage_bytes");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.get_madrasa_upload_usage_bytes");
    expect(sql).toContain("TO service_role");
    expect(sql).toContain("upload_storage_provider");
    expect(sql).toContain("upload_fallback_enabled");
    expect(sql).toContain("upload_fallback_order");
  });
});
