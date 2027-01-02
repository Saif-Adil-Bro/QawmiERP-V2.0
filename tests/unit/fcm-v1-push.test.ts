import { generateKeyPairSync, createVerify } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  deletes: [] as Array<{ table: string; filters: Record<string, unknown> }>,
  tokenRows: [] as any[],
  userRows: [] as any[],
  dispatch: vi.fn(),
  settings: { enabledChannels: { push: true } } as any,
  fallbackTokens: [] as any[],
  savedFallback: [] as any[],
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: async () => ({
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const builder: any = {
        select: () => builder,
        delete: () => builder,
        eq: (col: string, val: unknown) => {
          filters[col] = val;
          return builder;
        },
        in: (col: string, val: unknown) => {
          filters[col] = val;
          if (table === "notification_device_tokens" && filters.madrasa_id) {
            m.deletes.push({ table, filters: { ...filters } });
          }
          return builder;
        },
        limit: async () => ({
          data:
            table === "notification_device_tokens"
              ? m.tokenRows
              : table === "users"
                ? m.userRows
                : [],
          error: null,
        }),
        then: (resolve: any) =>
          resolve({
            data: table === "users" ? m.userRows : [],
            error: null,
          }),
      };
      return builder;
    },
  }),
}));
vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: async () => ({
    found: m.fallbackTokens.length > 0,
    value: m.fallbackTokens,
    source: "fallback",
  }),
  saveStructuredMadrasaSetting: async (...args: any[]) => {
    m.savedFallback.push(args);
    return { ok: true, storage: "fallback" };
  },
}));
vi.mock("@/lib/madrasa-store", () => ({ mergeJsonStore: async () => true }));
vi.mock("@/lib/sms-gateway", () => ({ hasSmsReceipt: () => false }));
vi.mock("@/lib/notifications/telegram", () => ({
  isTelegramBotConfigured: () => false,
  resolveTelegramChatIds: async () => [],
  sendTelegramMessage: async () => ({ ok: false }),
}));
vi.mock("@/lib/notifications/orchestrator", () => ({
  dispatchNotification: m.dispatch,
}));
vi.mock("@/lib/notifications/settings", () => ({
  getMadrasaNotificationSettings: async () => ({
    settings: m.settings,
    found: true,
    source: "sql",
  }),
}));

import {
  buildFcmServiceAccountJwt,
  getFcmAccessToken,
  isFcmConfigured,
  parseFcmServiceAccount,
  resetFcmAccessTokenCache,
  sanitizeFcmData,
  verifyFcmOAuthAccess,
} from "@/lib/notifications/fcm";
import { sendPushNotification } from "@/lib/notifications/channels";
import {
  broadcastPushNotification,
  NOTICE_PUBLISHED_EVENT,
  RESULT_PUBLISHED_EVENT,
} from "@/lib/notifications/broadcast";
import {
  isPushUnsafeEvent,
  stripUnsafeChannelsForEvent,
} from "@/lib/notifications/policy";

const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const serviceAccountJson = JSON.stringify({
  type: "service_account",
  project_id: "qawmierp-test",
  client_email: "fcm@qawmierp-test.iam.gserviceaccount.com",
  private_key: privatePem,
});

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

beforeEach(() => {
  vi.resetAllMocks();
  m.deletes.length = 0;
  m.tokenRows = [];
  m.userRows = [];
  m.fallbackTokens = [];
  m.savedFallback = [];
  m.settings = { enabledChannels: { push: true } };
  m.dispatch.mockResolvedValue({ ok: true });
  delete process.env.FCM_SERVICE_ACCOUNT_JSON;
  delete process.env.FCM_PROJECT_ID;
  delete process.env.FCM_CLIENT_EMAIL;
  delete process.env.FCM_PRIVATE_KEY;
  resetFcmAccessTokenCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.FCM_SERVICE_ACCOUNT_JSON;
  resetFcmAccessTokenCache();
});

describe("FCM service account env parsing", () => {
  it("accepts raw JSON, base64 JSON and split env vars; missing/garbage is null", () => {
    expect(parseFcmServiceAccount({ FCM_SERVICE_ACCOUNT_JSON: serviceAccountJson })?.projectId).toBe("qawmierp-test");
    const b64 = Buffer.from(serviceAccountJson).toString("base64");
    expect(parseFcmServiceAccount({ FCM_SERVICE_ACCOUNT_JSON: b64 })?.clientEmail).toContain("fcm@");
    const split = parseFcmServiceAccount({
      FCM_PROJECT_ID: "qawmierp-test",
      FCM_CLIENT_EMAIL: "fcm@qawmierp-test.iam.gserviceaccount.com",
      FCM_PRIVATE_KEY: privatePem.replace(/\n/g, "\\n"),
    });
    expect(split?.privateKey).toContain("BEGIN PRIVATE KEY");
    expect(split?.privateKey).toContain("\n");
    expect(parseFcmServiceAccount({})).toBeNull();
    expect(parseFcmServiceAccount({ FCM_SERVICE_ACCOUNT_JSON: "not-json!!" })).toBeNull();
    expect(isFcmConfigured({})).toBe(false);
  });
});

describe("FCM OAuth2 JWT + access token cache", () => {
  it("signs a verifiable RS256 JWT with firebase.messaging scope", () => {
    const sa = parseFcmServiceAccount({ FCM_SERVICE_ACCOUNT_JSON: serviceAccountJson })!;
    const jwt = buildFcmServiceAccountJwt(sa, 1_700_000_000);
    const [header, claims, signature] = jwt.split(".");
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({
      alg: "RS256",
      typ: "JWT",
    });
    const payload = JSON.parse(Buffer.from(claims, "base64url").toString());
    expect(payload.iss).toBe(sa.clientEmail);
    expect(payload.aud).toBe("https://oauth2.googleapis.com/token");
    expect(payload.scope).toBe("https://www.googleapis.com/auth/firebase.messaging");
    expect(payload.exp - payload.iat).toBe(3600);
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${header}.${claims}`);
    verifier.end();
    expect(verifier.verify(publicKey, Buffer.from(signature, "base64url"))).toBe(true);
  });

  it("caches the access token until near expiry, then refreshes", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse(200, { access_token: "tok-1", expires_in: 3600 }),
    );
    const env = { FCM_SERVICE_ACCOUNT_JSON: serviceAccountJson };
    const t0 = 1_700_000_000_000;
    expect(await getFcmAccessToken({ env, fetchFn: fetchFn as any, nowMs: t0 })).toBe("tok-1");
    expect(await getFcmAccessToken({ env, fetchFn: fetchFn as any, nowMs: t0 + 60_000 })).toBe("tok-1");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    // Inside the 60s refresh margin -> new token request.
    await getFcmAccessToken({ env, fetchFn: fetchFn as any, nowMs: t0 + 3600_000 - 30_000 });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const [, init] = fetchFn.mock.calls[0] as any[];
    expect(String(init.body)).toContain("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer");
  });

  it("verifyFcmOAuthAccess proves a fresh exchange and never leaks the token", async () => {
    const env = { FCM_SERVICE_ACCOUNT_JSON: serviceAccountJson };
    const okFetch = vi.fn(async () =>
      jsonResponse(200, { access_token: "secret-access-token", expires_in: 3600 }),
    );
    const ok = await verifyFcmOAuthAccess({ env, fetchFn: okFetch as any });
    expect(ok).toEqual({ configured: true, ok: true });
    expect(JSON.stringify(ok)).not.toContain("secret-access-token");
    // Fresh exchange every time: the cached token is not trusted as proof.
    await verifyFcmOAuthAccess({ env, fetchFn: okFetch as any });
    expect(okFetch).toHaveBeenCalledTimes(2);

    const badFetch = vi.fn(async () =>
      jsonResponse(400, { error: "invalid_grant", error_description: "secret detail" }),
    );
    const bad = await verifyFcmOAuthAccess({ env, fetchFn: badFetch as any });
    expect(bad).toEqual({ configured: true, ok: false, errorCode: "invalid_grant" });
    expect(JSON.stringify(bad)).not.toContain("secret detail");

    expect(await verifyFcmOAuthAccess({ env: {} })).toEqual({
      configured: false,
      ok: false,
      errorCode: "FCM_NOT_CONFIGURED",
    });

    const brokenKeyEnv = {
      FCM_SERVICE_ACCOUNT_JSON: JSON.stringify({
        project_id: "qawmierp-test",
        client_email: "fcm@qawmierp-test.iam.gserviceaccount.com",
        private_key: "-----BEGIN PRIVATE KEY-----\nnot-a-real-key\n-----END PRIVATE KEY-----\n",
      }),
    };
    const neverFetch = vi.fn();
    expect(
      await verifyFcmOAuthAccess({ env: brokenKeyEnv, fetchFn: neverFetch as any }),
    ).toEqual({ configured: true, ok: false, errorCode: "JWT_SIGNING_FAILED" });
    expect(neverFetch).not.toHaveBeenCalled();
  });

  it("fails soft (null, no throw) without env or on token endpoint error", async () => {
    expect(await getFcmAccessToken({ env: {} })).toBeNull();
    const fetchFn = vi.fn(async () => jsonResponse(400, { error: "invalid_grant" }));
    expect(
      await getFcmAccessToken({
        env: { FCM_SERVICE_ACCOUNT_JSON: serviceAccountJson },
        fetchFn: fetchFn as any,
      }),
    ).toBeNull();
  });
});

describe("sendPushNotification (HTTP v1)", () => {
  it("skips push fail-soft when no service account is configured", async () => {
    const fetchFn = vi.fn();
    vi.stubGlobal("fetch", fetchFn);
    const res = await sendPushNotification({
      madrasaId: "m1",
      channel: "push",
      recipientTokens: ["device-1"],
      subject: "নোটিশ",
      body: "hello",
      event: NOTICE_PUBLISHED_EVENT,
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("not configured");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("sends via v1 messages:send, stringifies data and drops sensitive keys", async () => {
    process.env.FCM_SERVICE_ACCOUNT_JSON = serviceAccountJson;
    const calls: Array<{ url: string; init: any }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: any) => {
        calls.push({ url, init });
        if (url.includes("oauth2.googleapis.com")) {
          return jsonResponse(200, { access_token: "access-1", expires_in: 3600 });
        }
        return jsonResponse(200, { name: "projects/qawmierp-test/messages/123" });
      }),
    );
    const res = await sendPushNotification({
      madrasaId: "m1",
      channel: "push",
      recipientTokens: ["device-1"],
      subject: "ফি বকেয়া",
      body: "বকেয়া রয়েছে",
      event: "fee.overdue",
      metadata: { studentId: "s1", totalDue: 1500, otp: "123456", password: "x" },
    });
    expect(res.ok).toBe(true);
    const send = calls.find((c) => c.url.includes("messages:send"))!;
    expect(send.url).toBe(
      "https://fcm.googleapis.com/v1/projects/qawmierp-test/messages:send",
    );
    expect(send.init.headers.Authorization).toBe("Bearer access-1");
    const payload = JSON.parse(send.init.body);
    expect(payload.message.token).toBe("device-1");
    expect(payload.message.data).toEqual({
      event: "fee.overdue",
      studentId: "s1",
      totalDue: "1500",
    });
    expect(JSON.stringify(payload)).not.toContain("123456");
  });

  it("deletes UNREGISTERED tokens from DB and still succeeds via a live token", async () => {
    process.env.FCM_SERVICE_ACCOUNT_JSON = serviceAccountJson;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: any) => {
        if (url.includes("oauth2.googleapis.com")) {
          return jsonResponse(200, { access_token: "access-1", expires_in: 3600 });
        }
        const token = JSON.parse(init.body).message.token;
        if (token === "dead-token") {
          return jsonResponse(404, {
            error: {
              status: "NOT_FOUND",
              message: "Requested entity was not found.",
              details: [
                {
                  "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
                  errorCode: "UNREGISTERED",
                },
              ],
            },
          });
        }
        return jsonResponse(200, { name: "projects/qawmierp-test/messages/9" });
      }),
    );
    const res = await sendPushNotification({
      madrasaId: "m1",
      channel: "push",
      recipientTokens: ["dead-token", "live-token"],
      body: "hello",
      event: NOTICE_PUBLISHED_EVENT,
    });
    expect(res.ok).toBe(true);
    expect(m.deletes).toEqual([
      {
        table: "notification_device_tokens",
        filters: { madrasa_id: "m1", token: ["dead-token"] },
      },
    ]);
  });

  it("never sends OTP/confidential events to push; health alert exception preserved", async () => {
    process.env.FCM_SERVICE_ACCOUNT_JSON = serviceAccountJson;
    const fetchFn = vi.fn(async (url: string) =>
      url.includes("oauth2")
        ? jsonResponse(200, { access_token: "a", expires_in: 3600 })
        : jsonResponse(200, { name: "projects/x/messages/1" }),
    );
    vi.stubGlobal("fetch", fetchFn);
    const otp = await sendPushNotification({
      madrasaId: "m1",
      channel: "push",
      recipientTokens: ["device-1"],
      body: "Your OTP is 123456",
      event: "auth.otp",
    });
    expect(otp.ok).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(isPushUnsafeEvent("auth.otp")).toBe(true);
    expect(isPushUnsafeEvent("STUDENT_HEALTH_ALERT", { confidential: true })).toBe(false);
    expect(
      stripUnsafeChannelsForEvent(["push", "telegram", "sms"], "auth.otp"),
    ).toEqual(["sms"]);
    expect(
      stripUnsafeChannelsForEvent(["push", "telegram", "sms"], "STUDENT_HEALTH_ALERT", {
        confidential: true,
      }),
    ).toEqual(["push", "sms"]);
  });
});

describe("notice/result broadcast", () => {
  it("skips entirely (no dispatch, no queue spam) when FCM is not configured", async () => {
    const summary = await broadcastPushNotification({
      madrasaId: "m1",
      event: NOTICE_PUBLISHED_EVENT,
      subject: "নতুন নোটিশ",
      body: "ছুটির নোটিশ",
      audience: "guardians",
      metadata: { noticeId: "n1", link: "/portal/notices" },
    });
    expect(summary).toEqual({ attempted: 0, delivered: 0, skipped: "fcm-not-configured" });
    expect(m.dispatch).not.toHaveBeenCalled();
  });

  it("dispatches push-only to guardians (not teachers) with a non-sensitive payload", async () => {
    process.env.FCM_SERVICE_ACCOUNT_JSON = serviceAccountJson;
    m.tokenRows = [
      { user_id: "guardian-1", student_id: "s1" },
      { user_id: "teacher-1", student_id: null },
      { user_id: "guardian-1", student_id: "s1" },
    ];
    m.userRows = [
      { id: "guardian-1", role: "guardian", student_id: "s1" },
      { id: "teacher-1", role: "teacher", student_id: null },
    ];
    const summary = await broadcastPushNotification({
      madrasaId: "m1",
      event: RESULT_PUBLISHED_EVENT,
      subject: "পরীক্ষার ফলাফল প্রকাশিত হয়েছে",
      body: "ফলাফল প্রকাশিত হয়েছে। পোর্টালে লগইন করে দেখুন।",
      audience: "guardians",
      metadata: { examId: "e1", link: "/portal/exams" },
    });
    expect(summary).toEqual({ attempted: 1, delivered: 1 });
    expect(m.dispatch).toHaveBeenCalledTimes(1);
    const [event, payload] = m.dispatch.mock.calls[0];
    expect(event).toBe("exam.result_published");
    expect(payload.channels).toEqual(["push"]);
    expect(payload.recipientUserId).toBe("guardian-1");
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toMatch(/otp|password|marks|totalDue|amount/i);
  });

  it("publish actions wire the events without sensitive metadata", () => {
    const root = process.cwd();
    const communication = fs.readFileSync(
      path.join(root, "app/actions/communication.ts"),
      "utf8",
    );
    const publish = fs.readFileSync(path.join(root, "lib/portal/publish.ts"), "utf8");
    expect(communication).toContain("NOTICE_PUBLISHED_EVENT");
    expect(publish).toContain("RESULT_PUBLISHED_EVENT");
    expect(sanitizeFcmData("notice.published", { noticeId: "n1", otp: "1" })).toEqual({
      event: "notice.published",
      noticeId: "n1",
    });
  });
});
