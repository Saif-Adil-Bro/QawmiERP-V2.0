import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Push diagnostic endpoints:
 *   GET  /api/mobile/push-tokens       own token status
 *   POST /api/mobile/push-tokens/test  OAuth proof + test push to own tokens
 * Auth, FCM, and the DB are mocked; the route + diagnostics logic is real.
 */

const m = vi.hoisted(() => ({
  authOk: true,
  tokenRows: [] as any[],
  fallbackTokens: [] as any[],
  filters: [] as Array<Record<string, unknown>>,
  fcmConfigured: true,
  oauth: { configured: true, ok: true } as any,
  sendResults: [] as any[],
  sendCalls: [] as any[],
  deleted: [] as any[],
}));

vi.mock("@/lib/mobile-api", async () => {
  const { NextResponse } = await import("next/server");
  return {
    authenticateMobileRequest: async () => {
      if (!m.authOk) {
        return {
          ok: false,
          response: NextResponse.json(
            { success: false, data: null, message: "unauthorized", code: "UNAUTHORIZED" },
            { status: 401 },
          ),
        };
      }
      return {
        ok: true,
        ctx: { userId: "user-1", madrasaId: "madrasa-1" },
        adminClient: {
          from(table: string) {
            const filters: Record<string, unknown> = { table };
            const builder: any = {
              select: () => builder,
              eq: (col: string, val: unknown) => {
                filters[col] = val;
                return builder;
              },
              limit: async () => {
                m.filters.push({ ...filters });
                return { data: m.tokenRows, error: null };
              },
            };
            return builder;
          },
        },
      };
    },
    mobileSuccess: (data: unknown, message = "Success", _meta?: unknown, status = 200) =>
      NextResponse.json({ success: true, data, message }, { status }),
    mobileError: (message: string, status = 400, code = "BAD_REQUEST", details?: unknown) =>
      NextResponse.json(
        { success: false, data: null, message, code, ...(details !== undefined ? { details } : {}) },
        { status },
      ),
  };
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({}),
  createAdminClient: async () => ({}),
  getAuthUser: async () => null,
}));
vi.mock("@/lib/audit-log", () => ({ isMissingTableError: () => false }));
vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: async () => ({
    found: m.fallbackTokens.length > 0,
    value: m.fallbackTokens,
    source: "fallback",
  }),
  saveStructuredMadrasaSetting: async () => ({ ok: true, storage: "fallback" }),
}));
vi.mock("@/lib/notifications/fcm", () => ({
  isFcmConfigured: () => m.fcmConfigured,
  verifyFcmOAuthAccess: async () => m.oauth,
  sendFcmV1ToToken: async (input: any) => {
    m.sendCalls.push(input);
    return m.sendResults.shift() || { ok: true };
  },
}));
vi.mock("@/lib/notifications/channels", () => ({
  deleteInvalidDeviceTokens: async (...args: any[]) => {
    m.deleted.push(args);
  },
}));

import { GET } from "@/app/api/mobile/push-tokens/route";
import { POST } from "@/app/api/mobile/push-tokens/test/route";
import { resetPushTestRateLimit } from "@/lib/notifications/push-diagnostics";

function getReq() {
  return new NextRequest("http://localhost/api/mobile/push-tokens", { method: "GET" });
}
function postReq() {
  return new NextRequest("http://localhost/api/mobile/push-tokens/test", { method: "POST" });
}

beforeEach(() => {
  m.authOk = true;
  m.tokenRows = [];
  m.fallbackTokens = [];
  m.filters = [];
  m.fcmConfigured = true;
  m.oauth = { configured: true, ok: true };
  m.sendResults = [];
  m.sendCalls = [];
  m.deleted = [];
  resetPushTestRateLimit();
});

describe("push diagnostic endpoints", () => {
  it("returns 401 without auth on both endpoints", async () => {
    m.authOk = false;
    expect((await GET(getReq())).status).toBe(401);
    expect((await POST(postReq())).status).toBe(401);
    expect(m.sendCalls).toHaveLength(0);
  });

  it("reports tokenCount 0 explicitly when no token is registered", async () => {
    const getRes = await GET(getReq());
    expect(getRes.status).toBe(200);
    expect((await getRes.json()).data).toEqual({
      tokenCount: 0,
      withStudent: 0,
      fcmConfigured: true,
    });

    const postRes = await POST(postReq());
    const body = await postRes.json();
    expect(body.data).toEqual({
      fcmConfigured: true,
      oauthOk: true,
      tokenCount: 0,
      sent: 0,
      failed: 0,
      errors: [],
    });
    expect(m.sendCalls).toHaveLength(0);
  });

  it("reports fcmConfigured false and the OAuth error code when FCM is not configured", async () => {
    m.fcmConfigured = false;
    m.oauth = { configured: false, ok: false, errorCode: "FCM_NOT_CONFIGURED" };

    expect((await (await GET(getReq())).json()).data.fcmConfigured).toBe(false);

    const body = await (await POST(postReq())).json();
    expect(body.data).toEqual({
      fcmConfigured: false,
      oauthOk: false,
      oauthErrorCode: "FCM_NOT_CONFIGURED",
      tokenCount: 0,
      sent: 0,
      failed: 0,
      errors: ["FCM_NOT_CONFIGURED"],
    });
  });

  it("sends only to own tokens, counts student links, and never returns token values", async () => {
    m.tokenRows = [
      { token: "own-token-a", student_id: "student-1" },
      { token: "own-token-b", student_id: null },
    ];
    m.sendResults = [
      { ok: true },
      { ok: false, invalidToken: true, errorCode: "UNREGISTERED" },
    ];

    const getBody = await (await GET(getReq())).json();
    expect(getBody.data).toEqual({ tokenCount: 2, withStudent: 1, fcmConfigured: true });

    const postRes = await POST(postReq());
    const text = await postRes.text();
    expect(text).not.toContain("own-token-a");
    expect(text).not.toContain("own-token-b");
    expect(JSON.parse(text).data).toEqual({
      fcmConfigured: true,
      oauthOk: true,
      tokenCount: 2,
      sent: 1,
      failed: 1,
      errors: ["UNREGISTERED"],
    });

    // Scoped to the caller: madrasa + own user_id + active only.
    expect(m.filters.length).toBeGreaterThan(0);
    for (const f of m.filters) {
      expect(f.madrasa_id).toBe("madrasa-1");
      expect(f.user_id).toBe("user-1");
      expect(f.is_active).toBe(true);
    }
    expect(m.sendCalls.map((c) => c.token).sort()).toEqual(["own-token-a", "own-token-b"]);
    expect(m.sendCalls[0].title).toBe("পরীক্ষামূলক নোটিফিকেশন");
    expect(m.sendCalls[0].body).toBe("Push notification কাজ করছে");
    // Dead token cleaned up through the shared path.
    expect(m.deleted).toEqual([["madrasa-1", ["own-token-b"]]]);
  });

  it("does not attempt sends when OAuth fails, but reports the code", async () => {
    m.tokenRows = [{ token: "own-token-a", student_id: "student-1" }];
    m.oauth = { configured: true, ok: false, errorCode: "invalid_grant" };

    const body = await (await POST(postReq())).json();
    expect(body.data).toEqual({
      fcmConfigured: true,
      oauthOk: false,
      oauthErrorCode: "invalid_grant",
      tokenCount: 1,
      sent: 0,
      failed: 1,
      errors: ["invalid_grant"],
    });
    expect(m.sendCalls).toHaveLength(0);
  });

  it("rate limits repeated test pushes per user", async () => {
    for (let i = 0; i < 3; i++) {
      expect((await POST(postReq())).status).toBe(200);
    }
    const limited = await POST(postReq());
    expect(limited.status).toBe(429);
    const body = await limited.json();
    expect(body.code).toBe("PUSH_TEST_RATE_LIMITED");
    expect(body.details.retryAfterSec).toBeGreaterThan(0);
  });
});
