import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

const TENANT = "11111111-1111-4111-8111-111111111111";
const fixture = (n: string) =>
  JSON.parse(fs.readFileSync(path.join(process.cwd(), "tests/fixtures/mobile-contract", n), "utf8"));

type Rows = Record<string, any[]>;
let tables: Rows;
let metaStore: Record<string, any>;
let who: { id: string; role: string; teacher_id?: string | null; perms?: string[] };
let writes: any[];

function makeDb() {
  return {
    from(name: string) {
      const filters: Array<(r: any) => boolean> = [];
      let op = "select";
      let payload: any;
      let one = false;
      const run = () => {
        tables[name] ??= [];
        if (op === "insert") {
          const list = (Array.isArray(payload) ? payload : [payload]).map((r, i) => ({
            id: `new-${tables[name].length + i}`,
            ...r,
          }));
          tables[name].push(...list);
          writes.push({ table: name, rows: list });
          return { data: one ? list[0] : list, error: null, count: list.length };
        }
        const data = tables[name].filter((r) => filters.every((f) => f(r)));
        return { data: one ? (data[0] ?? null) : data, error: null, count: data.length };
      };
      const chain: any = {
        select: () => chain,
        insert: (p: any) => ((op = "insert"), (payload = p), chain),
        eq: (k: string, v: any) => (filters.push((r) => String(r[k]) === String(v)), chain),
        neq: (k: string, v: any) => (filters.push((r) => String(r[k]) !== String(v)), chain),
        in: (k: string, v: any[]) => (filters.push((r) => v.map(String).includes(String(r[k]))), chain),
        or: () => chain,
        order: () => chain,
        range: () => chain,
        limit: () => chain,
        maybeSingle: () => ((one = true), Promise.resolve(run())),
        single: () => ((one = true), chain),
        then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
      };
      return chain;
    },
  };
}

vi.mock("@/lib/supabase/stateless", () => ({
  createStatelessSupabaseClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: who.id, email: `${who.id}@t.edu`, user_metadata: {} } }, error: null }) },
  }),
}));
vi.mock("@/lib/current-app-session", () => ({
  authUnavailable: () => false,
  SessionUnavailableError: class extends Error {},
  currentAppSession: async () => ({ user_id: who.id, madrasa_id: TENANT }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: async () => makeDb() }));
vi.mock("@/lib/permissions-server", () => ({
  assertActiveAccount: async () => ({
    allowed: true,
    context: {
      status: "ACTIVE",
      role: who.role,
      roles: [who.role],
      profile: { primaryRole: who.role, fullName: who.id },
      summary: { effectivePermissions: who.perms || [], deniedPermissions: [] },
    },
  }),
}));
vi.mock("@/lib/platform-admin-server", () => ({ checkMadrasaPlatformAccess: async () => ({ allowed: true }) }));
vi.mock("@/lib/madrasa-store", () => ({
  readJsonStore: async () => JSON.parse(JSON.stringify(metaStore)),
  writeJsonStore: async (_t: string, _k: string, v: any) => ((metaStore = JSON.parse(JSON.stringify(v))), true),
  mergeJsonStore: async () => true,
}));
vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: async () => JSON.parse(JSON.stringify(metaStore)),
  saveMadrasaMetadata: async (_t: string, v: any) => ((metaStore = JSON.parse(JSON.stringify(v))), true),
  patchMadrasaMetadata: async () => true,
}));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: async () => ({ success: true }) }));
vi.mock("@/lib/mobile-academic-guard", async (orig) => {
  const actual = await orig<typeof import("@/lib/mobile-academic-guard")>();
  return { ...actual, syncMobileKitabToSyllabus: async () => true };
});
vi.mock("@/lib/portal/snapshot", () => ({ portalSnapshot: async () => ({}) }));
vi.mock("@/lib/portal/identity", () => ({
  teacherScope: async () => ({ classes: who.id === "u-t3" ? [{ id: "c3" }] : [] }),
  hasRole: (i: any, roles: string[]) =>
    [i.userRow?.role, i.perms?.profile?.primaryRole, ...(i.perms?.roles || [])].some((r: string) =>
      roles.includes(String(r).toLowerCase())
    ),
}));
const staffScope = vi.fn();
const writeHifz = vi.fn();
vi.mock("@/lib/hifz/access", async (orig) => {
  const actual = await orig<typeof import("@/lib/hifz/access")>();
  return { ...actual, checkHifzRateLimit: () => ({ allowed: true }), staffScope: (...a: any[]) => staffScope(...a) };
});
vi.mock("@/lib/hifz/write", () => ({ writeHifz: (...a: any[]) => writeHifz(...a) }));

function seed() {
  tables = {
    users: [
      { id: "u-t1", madrasa_id: TENANT, role: "teacher", teacher_id: "t1", full_name: "উস্তাদ এক" },
      { id: "u-t2", madrasa_id: TENANT, role: "teacher", teacher_id: "t2", full_name: "উস্তাদ দুই" },
      { id: "u-g1", madrasa_id: TENANT, role: "guardian", full_name: "অভিভাবক" },
      { id: "u-t3", madrasa_id: TENANT, role: "teacher", teacher_id: "t3", full_name: "ইন-চার্জ উস্তাদ" },
      { id: "u-a1", madrasa_id: TENANT, role: "admin", full_name: "অ্যাডমিন" },
    ],
    teachers: [
      { id: "t1", madrasa_id: TENANT, user_id: "u-t1", email: "u-t1@t.edu" },
      { id: "t2", madrasa_id: TENANT, user_id: "u-t2", email: "u-t2@t.edu" },
      { id: "t3", madrasa_id: TENANT, user_id: "u-t3", email: "u-t3@t.edu" },
    ],
    classes: [
      { id: "c1", madrasa_id: TENANT, class_teacher_id: "t1" },
      { id: "c2", madrasa_id: TENANT, class_teacher_id: "t2" },
      { id: "c3", madrasa_id: TENANT, in_charge_teacher_id: "t3" },
    ],
    teacher_subjects: [],
    students: [
      { id: "s1", madrasa_id: TENANT, class_id: "c1" },
      { id: "s2", madrasa_id: TENANT, class_id: "c2" },
      { id: "s3", madrasa_id: TENANT, class_id: "c3" },
    ],
    kitab_logs: [],
  };
  metaStore = {
    staff_members: [{ id: "staff-1", auth_user_id: "u-t1", personal: { full_name_bn: "উস্তাদ এক" } }],
    leave_applications: [
      { id: "lv-1", madrasa_id: TENANT, applicant_user_id: "u-t1", applicant_id: "staff-1", from_date: "2026-03-01", to_date: "2026-03-02", status: "PENDING", reason: "own-one" },
      { id: "lv-2", madrasa_id: TENANT, applicant_user_id: "u-t2", applicant_id: "t2", from_date: "2026-03-01", to_date: "2026-03-02", status: "APPROVED", reason: "other-private" },
    ],
    system_notifications: [],
    notification_read_ids: {},
  };
  writes = [];
}

const H = { "x-api-key": "k", authorization: "Bearer tok", "content-type": "application/json" };
const req = (url: string, method = "GET", body?: unknown, headers: Record<string, string> = H) =>
  new NextRequest(`http://localhost${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("MOBILE_API_KEY", "k");
  seed();
  staffScope.mockReset();
  writeHifz.mockReset();
  who = { id: "u-t1", role: "teacher", perms: ["leave.create", "kitab.create", "kitab.view", "hifz.create", "hifz.view"] };
});
afterEach(() => vi.unstubAllEnvs());

describe("FOLLOWUP160 A — teacher own-only leaves", () => {
  const leaves = () => import("@/app/api/mobile/portal/teacher/leaves/route");

  it("GET returns only the caller's rows (two applicants)", async () => {
    const res = await (await leaves()).GET(req("/api/mobile/portal/teacher/leaves"));
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.map((r: any) => r.id)).toEqual(["lv-1"]);
    who = { ...who, id: "u-t2", role: "teacher" };
    const res2 = await (await leaves()).GET(req("/api/mobile/portal/teacher/leaves"));
    expect((await res2.json()).data.map((r: any) => r.id)).toEqual(["lv-2"]);
  });

  it("POST creates for self only; cannot create for another applicant", async () => {
    const mod = await leaves();
    const other = await mod.POST(
      req("/api/mobile/portal/teacher/leaves", "POST", { applicant_id: "t2", from_date: "2026-05-01", to_date: "2026-05-02" })
    );
    expect(other.status).toBe(403);
    const ok = await mod.POST(
      req("/api/mobile/portal/teacher/leaves", "POST", { from_date: "2026-05-01", to_date: "2026-05-02", reason: "x" })
    );
    expect(ok.status).toBe(201);
    const row = (await ok.json()).data;
    expect(row.applicant_user_id).toBe("u-t1");
    expect(row.status).toBe("PENDING");
  });

  it("accepts start_date/end_date aliases", async () => {
    const res = await (await leaves()).POST(
      req("/api/mobile/portal/teacher/leaves", "POST", { start_date: "2026-06-01", end_date: "2026-06-03" })
    );
    expect(res.status).toBe(201);
    const row = (await res.json()).data;
    expect(row.from_date).toBe("2026-06-01");
    expect(row.to_date).toBe("2026-06-03");
  });

  it("overlap returns 409", async () => {
    const res = await (await leaves()).POST(
      req("/api/mobile/portal/teacher/leaves", "POST", { from_date: "2026-03-02", to_date: "2026-03-04" })
    );
    expect(res.status).toBe(409);
  });

  it("client-sent status is forbidden (403)", async () => {
    const res = await (await leaves()).POST(
      req("/api/mobile/portal/teacher/leaves", "POST", { from_date: "2026-07-01", to_date: "2026-07-02", status: "APPROVED" })
    );
    expect(res.status).toBe(403);
  });

  it("guardian is rejected on GET and POST; unauthenticated is 401", async () => {
    who = { id: "u-g1", role: "guardian" };
    const mod = await leaves();
    expect((await mod.GET(req("/api/mobile/portal/teacher/leaves"))).status).toBe(403);
    expect(
      (await mod.POST(req("/api/mobile/portal/teacher/leaves", "POST", { from_date: "2026-07-01", to_date: "2026-07-02" }))).status
    ).toBe(403);
    expect(metaStore.leave_applications).toHaveLength(2);
    expect((await mod.GET(req("/api/mobile/portal/teacher/leaves", "GET", undefined, {}))).status).toBe(401);
  });

  it("leave row fixture keys match the created row", async () => {
    const res = await (await leaves()).POST(
      req("/api/mobile/portal/teacher/leaves", "POST", { from_date: "2026-06-01", to_date: "2026-06-02", reason: "r" })
    );
    const row = (await res.json()).data;
    const fx = fixture("leave-row.json");
    for (const k of Object.keys(fx)) expect(Object.keys(row), k).toContain(k);
  });

  it("generic admin leaves route accepts the start/end alias pair", async () => {
    who = { id: "u-a1", role: "admin", perms: ["leave.create", "staff.leave"] };
    const { POST } = await import("@/app/api/mobile/leaves/route");
    const res = await POST(req("/api/mobile/leaves", "POST", { start_date: "2026-08-01", end_date: "2026-08-02" }));
    expect(res.status).toBe(201);
    const missing = await POST(req("/api/mobile/leaves", "POST", { start_date: "2026-08-01" }));
    expect(missing.status).toBe(400);
  });

  it("generic leaves route stays portal-closed for teachers", async () => {
    const { GET } = await import("@/app/api/mobile/leaves/route");
    expect((await GET(req("/api/mobile/leaves"))).status).toBe(403);
  });
});

describe("FOLLOWUP160 B — portal-filtered notifications", () => {
  const mk = (over: any) => ({
    id: "n", category: "NOTICE", title: "t", description: "d", timestamp: "2026-01-15T04:00:00.000Z",
    severity: "INFO", senderName: "admin@secret.edu", metadata: { recipient_user_id: "x" }, ...over,
  });
  beforeEach(() => {
    metaStore.system_notifications = [
      mk({ id: "n-notice", metadata: undefined }),
      mk({ id: "n-pay", category: "PAYMENT" }),
      mk({ id: "n-inv", category: "INVENTORY" }),
      mk({ id: "n-ew", category: "SYSTEM", metadata: { event: "early_warning" } }),
      mk({ id: "n-other", category: "NOTICE", recipient_user_id: "someone-else" }),
      mk({ id: "n-mine", category: "ANNOUNCEMENT", recipient_user_id: "u-g1", metadata: { recipient_user_id: "u-g1", secret: 1 } }),
    ];
    who = { id: "u-g1", role: "guardian" };
  });

  it("guardian sees only allowlisted, own-visible items with metadata/recipient stripped", async () => {
    const { GET } = await import("@/app/api/mobile/notifications/route");
    const res = await GET(req("/api/mobile/notifications"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.map((n: any) => n.id).sort()).toEqual(["n-mine", "n-notice"]);
    const text = JSON.stringify(body);
    for (const leak of ["PAYMENT", "INVENTORY", "metadata", "recipient", "senderName", "secret.edu", "early_warning"])
      expect(text).not.toContain(leak);
    expect(body.meta.unread_count).toBe(2);
    expect(body.meta.total).toBe(2);
    const fx = fixture("notification-filtered.json");
    const item = body.data.find((n: any) => n.id === "n-notice");
    for (const k of Object.keys(item)) expect(Object.keys(fx), k).toContain(k);
  });

  it("unread_count matches filtered list after marking one read", async () => {
    const mod = await import("@/app/api/mobile/notifications/route");
    expect((await mod.PATCH(req("/api/mobile/notifications", "PATCH", { notification_id: "n-notice" }))).status).toBe(200);
    const body = await (await mod.GET(req("/api/mobile/notifications"))).json();
    expect(body.meta.unread_count).toBe(1);
  });

  it("mark_all marks only visible ids; invisible id PATCH is 404", async () => {
    const mod = await import("@/app/api/mobile/notifications/route");
    expect((await mod.PATCH(req("/api/mobile/notifications", "PATCH", { mark_all: true }))).status).toBe(200);
    expect(metaStore.notification_read_ids["u-g1"].sort()).toEqual(["n-mine", "n-notice"]);
    const bad = await mod.PATCH(req("/api/mobile/notifications", "PATCH", { notification_id: "n-pay" }));
    expect(bad.status).toBe(404);
    expect(metaStore.notification_read_ids["u-g1"]).not.toContain("n-pay");
  });

  it("admin still sees every notification unchanged", async () => {
    who = { id: "u-a1", role: "admin", perms: [] };
    const { GET } = await import("@/app/api/mobile/notifications/route");
    const body = await (await GET(req("/api/mobile/notifications"))).json();
    expect(body.data).toHaveLength(6);
    expect(body.data.find((n: any) => n.id === "n-pay").metadata).toBeDefined();
  });
});

describe("FOLLOWUP160 C — app-version", () => {
  it("returns pinned contract with only x-api-key (no bearer)", async () => {
    const { GET } = await import("@/app/api/mobile/app-version/route");
    const res = await GET(req("/api/mobile/app-version", "GET", undefined, { "x-api-key": "k" }));
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data).toEqual(fixture("app-version.json"));
    expect(data.update_url).toBeNull();
    const { MOBILE_APP_VERSION_INFO } = await import("@/lib/mobile-app-version");
    expect(data).toEqual({ ...MOBILE_APP_VERSION_INFO });
  });

  it("wrong or missing key is 401 in mobile error shape", async () => {
    const { GET } = await import("@/app/api/mobile/app-version/route");
    const res = await GET(req("/api/mobile/app-version", "GET", undefined, { "x-api-key": "bad" }));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body).toMatchObject({ success: false, data: null, code: "INVALID_API_KEY" });
    expect((await GET(req("/api/mobile/app-version", "GET", undefined, {}))).status).toBe(401);
  });
});

describe("FOLLOWUP160 D — kitab teacher scope + hifz POST contract", () => {
  const kitab = () => import("@/app/api/mobile/kitab/route");
  beforeEach(() => {
    tables.kitab_logs = [
      { id: "k1", madrasa_id: TENANT, student_id: "s1", log_date: "2026-01-10", kitab_name: "A" },
      { id: "k2", madrasa_id: TENANT, student_id: "s2", log_date: "2026-01-10", kitab_name: "B" },
    ];
  });

  it("teacher GET lists only own classes' students", async () => {
    const res = await (await kitab()).GET(req("/api/mobile/kitab"));
    expect(res.status).toBe(200);
    expect((await res.json()).data.map((r: any) => r.id)).toEqual(["k1"]);
  });

  it("teacher POST for own roster succeeds; `date` alias stored as log_date", async () => {
    const res = await (await kitab()).POST(
      req("/api/mobile/kitab", "POST", { student_id: "s1", kitab_name: "নাহু", date: "2026-01-12" })
    );
    
    expect(res.status).toBe(201);
    const inserted = writes.find((w) => w.table === "kitab_logs").rows[0];
    expect(inserted.log_date).toBe("2026-01-12");
    expect("date" in inserted).toBe(false);
  });

  it("teacher POST for out-of-scope student is 403 and writes nothing", async () => {
    const res = await (await kitab()).POST(
      req("/api/mobile/kitab", "POST", { student_id: "s2", kitab_name: "নাহু", log_date: "2026-01-12" })
    );
    expect(res.status).toBe(403);
    expect(writes.filter((w) => w.table === "kitab_logs")).toHaveLength(0);
  });

  it("guardian is blocked on GET and POST", async () => {
    who = { id: "u-g1", role: "guardian" };
    const mod = await kitab();
    expect((await mod.GET(req("/api/mobile/kitab"))).status).toBe(403);
    expect(
      (await mod.POST(req("/api/mobile/kitab", "POST", { student_id: "s1", kitab_name: "x", log_date: "2026-01-12" }))).status
    ).toBe(403);
    expect(writes).toHaveLength(0);
  });

  it("portal teacher hifz POST contract is pinned", async () => {
    const fx = fixture("hifz-portal-teacher-post.json");
    const { POST } = await import("@/app/api/mobile/portal/teacher/route");
    staffScope.mockResolvedValue({ roster: [{ id: "s1" }] });
    writeHifz.mockResolvedValue({ saved: true });
    const ok = await POST(req("/api/mobile/portal/teacher", "POST", { ...fx.request }));
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(Object.keys(body)).toEqual(expect.arrayContaining(fx.response_envelope_keys));
    expect(body.message).toBe(fx.message);
    expect(staffScope.mock.calls[0][1]).toBe("class-demo-1");
    expect(staffScope.mock.calls[0][3]).toBe("write");

    expect((await POST(req("/api/mobile/portal/teacher", "POST", {}))).status).toBe(fx.errors.missing_class);
    staffScope.mockResolvedValue({ roster: [] });
    expect((await POST(req("/api/mobile/portal/teacher", "POST", { ...fx.request }))).status).toBe(fx.errors.empty_roster);
    who = { id: "u-g1", role: "guardian", perms: ["hifz.create"] };
    expect((await POST(req("/api/mobile/portal/teacher", "POST", { ...fx.request }))).status).toBe(fx.errors.not_teacher);
  });
});

describe("FOLLOWUP161 — kitab scope recognizes in-charge classes", () => {
  const kitab = () => import("@/app/api/mobile/kitab/route");
  const post = (student_id: string) =>
    kitab().then((m) =>
      m.POST(req("/api/mobile/kitab", "POST", { student_id, kitab_name: "নাহু", date: "2026-01-12" }))
    );
  beforeEach(() => {
    who = { id: "u-t3", role: "teacher", perms: ["kitab.create", "kitab.view"] };
  });

  it("in-charge teacher can POST kitab for own in-charge class student", async () => {
    const res = await post("s3");
    expect(res.status).toBe(201);
    expect(writes.find((w) => w.table === "kitab_logs").rows[0]).toMatchObject({ student_id: "s3", log_date: "2026-01-12" });
  });

  it("in-charge teacher GET lists in-charge students only", async () => {
    tables.kitab_logs = [
      { id: "k1", madrasa_id: TENANT, student_id: "s1", log_date: "2026-01-10", kitab_name: "A" },
      { id: "k3", madrasa_id: TENANT, student_id: "s3", log_date: "2026-01-10", kitab_name: "C" },
    ];
    const res = await (await kitab()).GET(req("/api/mobile/kitab"));
    expect((await res.json()).data.map((r: any) => r.id)).toEqual(["k3"]);
  });

  it("out-of-scope student is still 403 for the in-charge teacher", async () => {
    expect((await post("s1")).status).toBe(403);
    expect((await post("s2")).status).toBe(403);
    expect(writes.filter((w) => w.table === "kitab_logs")).toHaveLength(0);
  });

  it("guardian stays blocked", async () => {
    who = { id: "u-g1", role: "guardian" };
    expect((await post("s3")).status).toBe(403);
  });

  it("class-teacher path still passes", async () => {
    who = { id: "u-t1", role: "teacher", perms: ["kitab.create", "kitab.view"] };
    expect((await post("s1")).status).toBe(201);
    expect((await post("s3")).status).toBe(403);
  });
});
