import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * /api/mobile/portal/teacher/face-embeddings (FOLLOWUP177): numeric face
 * vectors sync across teachers' phones. Portal teachers are own-class
 * scoped, vectors are strictly validated, delta sync returns soft-delete
 * tombstones, and a missing table (migration not applied yet) fails soft.
 */

const OWN = "33333333-3333-4333-8333-333333333333";
const OUTSIDER = "44444444-4444-4444-8444-444444444444";

const m = vi.hoisted(() => ({
  isPortalUser: true,
  scopeIds: null as Set<string> | null,
  rows: [] as any[],
  queryError: null as any,
  studentRow: null as any,
  upserts: [] as any[],
  updates: [] as any[],
  calls: [] as any[],
}));

vi.mock("@/lib/mobile-api", async () => {
  const { NextResponse } = await import("next/server");
  return {
    authenticateMobileRequest: async () => ({
      ok: true,
      ctx: {
        userId: "11111111-1111-4111-8111-111111111111",
        madrasaId: "22222222-2222-4222-8222-222222222222",
        isPortalUser: m.isPortalUser,
      },
      adminClient: {
        from(table: string) {
          const builder: any = {
            select: (cols: string) => {
              m.calls.push({ table, op: "select", cols });
              return builder;
            },
            eq: (col: string, val: unknown) => {
              m.calls.push({ table, op: "eq", col, val });
              return builder;
            },
            in: (col: string, val: unknown) => {
              m.calls.push({ table, op: "in", col, val });
              return builder;
            },
            gt: (col: string, val: unknown) => {
              m.calls.push({ table, op: "gt", col, val });
              return builder;
            },
            is: (col: string, val: unknown) => {
              m.calls.push({ table, op: "is", col, val });
              return builder;
            },
            maybeSingle: async () =>
              table === "students"
                ? { data: m.studentRow, error: null }
                : { data: null, error: null },
            upsert: async (record: any, options: any) => {
              m.upserts.push({ record, options });
              return { error: m.queryError };
            },
            update: (record: any) => {
              m.updates.push({ table, record });
              return builder;
            },
            then: (resolve: any) =>
              resolve(
                table === "student_face_embeddings"
                  ? { data: m.rows, error: m.queryError }
                  : { data: null, error: null },
              ),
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
vi.mock("@/lib/mobile-hr-guard", () => ({
  resolvePortalTeacherStudentIds: async () => m.scopeIds,
}));

import { DELETE, GET, POST } from "@/app/api/mobile/portal/teacher/face-embeddings/route";

const VECTOR = Array.from({ length: 192 }, () => "0.01").join(",");

function req(method: string, query = "", body?: unknown) {
  return new NextRequest(
    `http://localhost/api/mobile/portal/teacher/face-embeddings${query}`,
    {
      method,
      headers: {
        "content-type": "application/json",
        authorization: "Bearer test",
        "x-api-key": "test",
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    },
  );
}

function postBody(overrides: Record<string, unknown> = {}) {
  return {
    student_id: OWN,
    engine_version: "v2_mobilefacenet",
    source: "camera",
    sample_index: 1,
    vector_json: VECTOR,
    ...overrides,
  };
}

beforeEach(() => {
  m.isPortalUser = true;
  m.scopeIds = new Set([OWN]);
  m.rows = [];
  m.queryError = null;
  m.studentRow = { id: OWN };
  m.upserts = [];
  m.updates = [];
  m.calls = [];
});

describe("face embeddings own-class isolation", () => {
  it("POST rejects a student outside the teacher's classes", async () => {
    const res = await POST(req("POST", "", postBody({ student_id: OUTSIDER })));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("CLASS_SCOPE_FORBIDDEN");
    expect(m.upserts).toHaveLength(0);
  });

  it("DELETE rejects a student outside the teacher's classes", async () => {
    const res = await DELETE(req("DELETE", `?student_id=${OUTSIDER}`));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("CLASS_SCOPE_FORBIDDEN");
    expect(m.updates).toHaveLength(0);
  });

  it("GET scopes the query to own-class student ids", async () => {
    const res = await GET(req("GET", "?engine_version=v2_mobilefacenet"));
    expect(res.status).toBe(200);
    const inCall = m.calls.find((c) => c.op === "in");
    expect(inCall).toMatchObject({ col: "student_id", val: [OWN] });
    const selectCall = m.calls.find((c) => c.op === "select");
    expect(selectCall.cols).not.toContain("*");
  });

  it("GET with an empty roster returns empty without querying", async () => {
    m.scopeIds = new Set();
    const res = await GET(req("GET", "?engine_version=v2_mobilefacenet"));
    expect(res.status).toBe(200);
    expect((await res.json()).data.items).toEqual([]);
    expect(m.calls).toHaveLength(0);
  });
});

describe("face embeddings vector validation", () => {
  it.each([
    ["empty", ""],
    ["too short", Array.from({ length: 10 }, () => "0.01").join(",")],
    ["NaN", [...Array.from({ length: 191 }, () => "0.01"), "NaN"].join(",")],
    ["Infinity", [...Array.from({ length: 191 }, () => "0.01"), "Infinity"].join(",")],
    ["non-string", 42],
  ])("POST rejects %s vector_json with 400", async (_label, vector_json) => {
    const res = await POST(req("POST", "", postBody({ vector_json })));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_VECTOR");
    expect(m.upserts).toHaveLength(0);
  });

  it("POST upserts a valid vector for an own-class student", async () => {
    const res = await POST(req("POST", "", postBody()));
    expect(res.status).toBe(200);
    expect(m.upserts).toHaveLength(1);
    expect(m.upserts[0].record).toMatchObject({
      student_id: OWN,
      engine_version: "v2_mobilefacenet",
      source: "camera",
      sample_index: 1,
      vector_json: VECTOR,
      deleted_at: null,
    });
    expect(m.upserts[0].options.onConflict).toBe(
      "madrasa_id,student_id,engine_version,source,sample_index",
    );
  });

  it("POST returns 404 when the student is not in this madrasa", async () => {
    m.studentRow = null;
    const res = await POST(req("POST", "", postBody()));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("STUDENT_NOT_FOUND");
    expect(m.upserts).toHaveLength(0);
  });
});

describe("face embeddings delta sync", () => {
  it("updated_since filters by updated_at and returns tombstones", async () => {
    m.rows = [
      {
        student_id: OWN,
        engine_version: "v2_mobilefacenet",
        source: "camera",
        sample_index: 1,
        vector_json: VECTOR,
        updated_at: "2027-01-02T10:00:00.000Z",
        deleted_at: "2027-01-02T10:00:00.000Z",
      },
    ];
    const res = await GET(
      req(
        "GET",
        "?engine_version=v2_mobilefacenet&updated_since=2027-01-01T00:00:00.000Z",
      ),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.items).toHaveLength(1);
    expect(body.data.items[0].deleted_at).toBeTruthy();
    expect(body.data.server_time).toBeTruthy();
    expect(m.calls.find((c) => c.op === "gt")).toMatchObject({
      col: "updated_at",
      val: "2027-01-01T00:00:00.000Z",
    });
    expect(m.calls.find((c) => c.op === "is")).toBeUndefined();
  });

  it("full sync only returns live rows", async () => {
    const res = await GET(req("GET", "?engine_version=v2_mobilefacenet"));
    expect(res.status).toBe(200);
    expect(m.calls.find((c) => c.op === "is")).toMatchObject({
      col: "deleted_at",
      val: null,
    });
    expect(m.calls.find((c) => c.op === "gt")).toBeUndefined();
  });

  it("GET fails soft with empty items before the migration is applied", async () => {
    m.queryError = { code: "42P01", message: "relation does not exist" };
    const res = await GET(req("GET", "?engine_version=v2_mobilefacenet"));
    expect(res.status).toBe(200);
    expect((await res.json()).data.items).toEqual([]);
  });

  it("DELETE soft-deletes so other phones receive the tombstone", async () => {
    const res = await DELETE(
      req("DELETE", `?student_id=${OWN}&engine_version=v2_mobilefacenet`),
    );
    expect(res.status).toBe(200);
    expect(m.updates).toHaveLength(1);
    expect(m.updates[0].record.deleted_at).toBeTruthy();
    expect(m.updates[0].record.updated_at).toBe(m.updates[0].record.deleted_at);
  });
});
