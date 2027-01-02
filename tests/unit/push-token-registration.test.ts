import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * POST /api/mobile/push-tokens: a non-UUID studentId (human code such as
 * "AHM-480001" left in the app session) used to fail the whole upsert with
 * a 500, so the device never registered. Registration must succeed with
 * the student link dropped; a real student of the madrasa keeps the link.
 */

const m = vi.hoisted(() => ({
  upserts: [] as any[],
  studentRow: null as any,
}));

vi.mock("@/lib/mobile-api", async () => {
  const { NextResponse } = await import("next/server");
  return {
    authenticateMobileRequest: async () => ({
      ok: true,
      ctx: {
        userId: "11111111-1111-4111-8111-111111111111",
        madrasaId: "22222222-2222-4222-8222-222222222222",
      },
      adminClient: {
        from(table: string) {
          const builder: any = {
            select: () => builder,
            eq: () => builder,
            maybeSingle: async () =>
              table === "students"
                ? { data: m.studentRow, error: null }
                : { data: null, error: null },
            upsert: (record: any) => {
              m.upserts.push({ ...record });
              return {
                select: () => ({
                  maybeSingle: async () => ({
                    data: { id: "row-1", platform: record.platform },
                    error: null,
                  }),
                }),
              };
            },
          };
          return builder;
        },
      },
    }),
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
  getStructuredMadrasaSetting: async () => ({ value: [] }),
  saveStructuredMadrasaSetting: async () => ({ ok: true }),
}));
vi.mock("@/lib/notifications/fcm", () => ({ isFcmConfigured: () => true }));
vi.mock("@/lib/notifications/push-diagnostics", () => ({
  loadOwnActiveDeviceTokens: async () => [],
}));

import { POST } from "@/app/api/mobile/push-tokens/route";

function req(body: unknown) {
  return new NextRequest("http://localhost/api/mobile/push-tokens", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer test",
      "x-api-key": "test",
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  m.upserts = [];
  m.studentRow = null;
});

describe("push token registration student link", () => {
  it("registers without link when studentId is a human code", async () => {
    const res = await POST(req({ token: "tok-1", studentId: "AHM-480001" }));
    expect(res.status).toBe(200);
    expect(m.upserts).toHaveLength(1);
    expect(m.upserts[0].student_id).toBeNull();
  });

  it("registers without link when student is not in this madrasa", async () => {
    const res = await POST(
      req({ token: "tok-2", studentId: "33333333-3333-4333-8333-333333333333" }),
    );
    expect(res.status).toBe(200);
    expect(m.upserts[0].student_id).toBeNull();
  });

  it("keeps the link for a real student of the madrasa", async () => {
    m.studentRow = { id: "33333333-3333-4333-8333-333333333333" };
    const res = await POST(
      req({ token: "tok-3", studentId: "33333333-3333-4333-8333-333333333333" }),
    );
    expect(res.status).toBe(200);
    expect(m.upserts[0].student_id).toBe("33333333-3333-4333-8333-333333333333");
  });
});
