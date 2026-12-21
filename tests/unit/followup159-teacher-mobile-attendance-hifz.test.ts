import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { toDhakaDateString } from "@/lib/date-utils";

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT = "22222222-2222-4222-8222-222222222222";
const IN_SCOPE = "stu-in-scope";
const OUT_SCOPE = "stu-out-of-scope";
const CROSS = "stu-other-tenant";

let authResult: any;
let teacherRosterIds: string[];
const staffScope = vi.fn();

// tenant-aware student table
const STUDENTS = [
  { id: IN_SCOPE, class_id: "c1", madrasa_id: TENANT },
  { id: OUT_SCOPE, class_id: "c2", madrasa_id: TENANT },
  { id: CROSS, class_id: "c9", madrasa_id: OTHER_TENANT },
];

function makeAdmin() {
  const inserted: any[] = [];
  return {
    inserted,
    from(table: string) {
      const f: Record<string, any> = {};
      let mode = "select";
      const chain: any = {
        select: () => chain,
        delete: () => ((mode = "delete"), chain),
        insert: (rows: any[]) => ((mode = "insert"), inserted.push(...rows), (f.rows = rows), chain),
        eq: (k: string, v: any) => ((f[k] = v), chain),
        in: (k: string, v: any[]) => ((f[`in_${k}`] = v), chain),
        then: (res: any, rej: any) => {
          let out: any = { data: [], error: null };
          if (table === "students" && mode === "select")
            out = {
              data: STUDENTS.filter(
                (s) => s.madrasa_id === f.madrasa_id && (f.in_id as string[]).includes(s.id)
              ),
              error: null,
            };
          if (table === "attendance" && mode === "insert")
            out = { data: f.rows.map((r: any, i: number) => ({ id: `att-${i}`, ...r })), error: null };
          return Promise.resolve(out).then(res, rej);
        },
      };
      return chain;
    },
  };
}

function makeAuth(role: string, portal: boolean) {
  return {
    ok: true,
    adminClient: makeAdmin(),
    ctx: {
      userId: "u1",
      email: "t@test.edu",
      madrasaId: TENANT,
      role,
      roles: [role],
      permissions: ["attendance.create"],
      isPortalUser: portal,
      user: { id: "u1" },
      userRow: { role, madrasa_id: TENANT },
      permCtx: { status: "ACTIVE", role, roles: [role], profile: { primaryRole: role }, summary: {} },
    },
  };
}

vi.mock("@/lib/mobile-api", async (orig) => {
  const actual = await orig<typeof import("@/lib/mobile-api")>();
  return { ...actual, authenticateMobileRequest: vi.fn(async () => authResult) };
});
vi.mock("@/lib/portal/identity", () => ({
  hasRole: (i: any, roles: string[]) =>
    [i.userRow.role, i.perms.profile.primaryRole, ...i.perms.roles].some((r: string) =>
      roles.includes(String(r).toLowerCase())
    ),
  teacherScope: vi.fn(async () => ({})),
  teacherStudents: vi.fn(async () => teacherRosterIds.map((id) => ({ id }))),
}));
vi.mock("@/lib/hifz/access", async (orig) => {
  const actual = await orig<typeof import("@/lib/hifz/access")>();
  return {
    ...actual,
    checkHifzRateLimit: () => ({ allowed: true }),
    staffScope: (...a: any[]) => staffScope(...a),
  };
});

function bulk(records: any[], date = toDhakaDateString()) {
  return import("@/app/api/mobile/attendance/bulk/route").then((m) =>
    m.POST(
      new NextRequest("http://localhost/api/mobile/attendance/bulk", {
        method: "POST",
        body: JSON.stringify({ date, records }),
        headers: { "content-type": "application/json" },
      })
    )
  );
}

describe("FOLLOWUP159 — teacher attendance bulk", () => {
  beforeEach(() => {
    vi.resetModules();
    teacherRosterIds = [IN_SCOPE];
  });

  it("allows portal teacher for in-scope students; response shape pinned", async () => {
    authResult = makeAuth("teacher", true);
    const res = await bulk([{ student_id: IN_SCOPE, status: "Present" }]);
    expect(res.status).toBe(201);
    const { data } = await res.json();
    expect(Object.keys(data).sort()).toEqual(["date", "records", "savedCount"]);
    expect(data.savedCount).toBe(1);
    expect(data.records[0]).toMatchObject({ student_id: IN_SCOPE, madrasa_id: TENANT, status: "Present" });
  });

  it("rejects out-of-scope student for teacher and writes nothing", async () => {
    authResult = makeAuth("teacher", true);
    const res = await bulk([
      { student_id: IN_SCOPE, status: "Present" },
      { student_id: OUT_SCOPE, status: "Absent" },
    ]);
    expect(res.status).toBe(403);
    expect(authResult.adminClient.inserted).toHaveLength(0);
  });

  it("rejects cross-tenant student ids for teacher", async () => {
    authResult = makeAuth("teacher", true);
    teacherRosterIds = [IN_SCOPE, CROSS];
    const res = await bulk([{ student_id: CROSS, status: "Present" }]);
    expect(res.status).toBe(403);
    expect(authResult.adminClient.inserted).toHaveLength(0);
  });

  it.each(["guardian", "student", "parent"])("rejects %s portal token", async (role) => {
    authResult = makeAuth(role, true);
    teacherRosterIds = [IN_SCOPE];
    const res = await bulk([{ student_id: IN_SCOPE, status: "Present" }]);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("PORTAL_SCOPE_REQUIRED");
    expect(authResult.adminClient.inserted).toHaveLength(0);
  });

  it("still validates status and date for teachers", async () => {
    authResult = makeAuth("teacher", true);
    expect((await bulk([{ student_id: IN_SCOPE, status: "Bogus" }])).status).toBe(400);
    expect((await bulk([{ student_id: IN_SCOPE, status: "Present" }], "2999-01-01")).status).toBe(400);
  });

  it("admin (non-portal) behaviour unchanged: no roster scoping", async () => {
    authResult = makeAuth("admin", false);
    teacherRosterIds = [];
    const res = await bulk([
      { student_id: IN_SCOPE, status: "Present" },
      { student_id: OUT_SCOPE, status: "Late" },
    ]);
    expect(res.status).toBe(201);
    expect((await res.json()).data.savedCount).toBe(2);
  });
});

describe("FOLLOWUP159 — teacher hifz GET", () => {
  beforeEach(() => {
    vi.resetModules();
    staffScope.mockReset().mockResolvedValue({ roster: [], db: null, tenant: TENANT, legacy: {} });
  });

  function hifzGet() {
    return import("@/app/api/mobile/hifz/route").then((m) =>
      m.GET(new NextRequest("http://localhost/api/mobile/hifz"))
    );
  }

  it("teacher GET reaches the roster-scoped staffScope (read mode)", async () => {
    authResult = makeAuth("teacher", true);
    const res = await hifzGet();
    expect(res.status).toBe(200);
    expect(staffScope).toHaveBeenCalledTimes(1);
    expect(staffScope.mock.calls[0][3]).toBe("read");
  });

  it.each(["guardian", "student"])("%s GET rejected before any scope read", async (role) => {
    authResult = makeAuth(role, true);
    const res = await hifzGet();
    expect(res.status).toBe(403);
    expect(staffScope).not.toHaveBeenCalled();
  });

  it("teacher POST on generic hifz stays blocked (portal API only)", async () => {
    authResult = makeAuth("teacher", true);
    const m = await import("@/app/api/mobile/hifz/route");
    const res = await m.POST(new NextRequest("http://localhost/api/mobile/hifz", { method: "POST", body: "{}" }));
    expect(res.status).toBe(403);
    expect(staffScope).not.toHaveBeenCalled();
  });
});
