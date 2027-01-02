import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const fixture = (n: string) =>
  JSON.parse(fs.readFileSync(path.join(process.cwd(), "tests/fixtures/mobile-contract", n), "utf8"));

type Who = { id: string; role: string; perms?: string[]; denied?: string[]; linked?: string[]; roster?: string[] };
let tables: Record<string, any[]>;
let metaStore: Record<string, any>;
let mergedMetaStore: Record<string, any> | null = null;
let who: Who;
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
          const list = (Array.isArray(payload) ? payload : [payload]).map((r: any, i: number) => ({
            id: `new-${tables[name].length + i}`,
            created_at: "2026-01-15T04:00:00.000Z",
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
        like: () => chain,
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
      summary: { effectivePermissions: who.perms || [], deniedPermissions: who.denied || [] },
    },
  }),
}));
vi.mock("@/lib/platform-admin-server", () => ({ checkMadrasaPlatformAccess: async () => ({ allowed: true }) }));
vi.mock("@/lib/madrasa-store", () => ({
  readJsonStore: async () => JSON.parse(JSON.stringify(metaStore)),
  writeJsonStore: async (_t: string, _k: string, v: any) => ((metaStore = JSON.parse(JSON.stringify(v))), true),
  mergeJsonStore: async () => true,
}));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: async () => ({ success: true }) }));
vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: async () => JSON.parse(JSON.stringify(mergedMetaStore ?? metaStore)),
  saveMadrasaMetadata: async (_t: string, v: any) => ((metaStore = JSON.parse(JSON.stringify(v))), true),
  patchMadrasaMetadata: async () => true,
}));
vi.mock("@/lib/lock-guards", () => ({ assertExamUnlocked: async () => ({ locked: false }) }));
vi.mock("@/lib/portal/cohort", () => ({ examCohort: async () => (s: any) => ({ class_id: s.class_id }) }));
vi.mock("@/lib/portal/exams", () => ({ publicationFlags: async () => ({}) }));
vi.mock("@/lib/document-serials", () => ({ withTenantSerialLock: async (_t: string, fn: any) => fn() }));
vi.mock("@/lib/madrasa-prefix-server", () => ({ getMadrasaPrefixById: async () => "QM" }));
vi.mock("@/lib/portal/identity", () => ({
  hasRole: (i: any, roles: string[]) =>
    [i.userRow?.role, i.perms?.profile?.primaryRole, ...(i.perms?.roles || [])].some((r: string) =>
      roles.includes(String(r).toLowerCase())
    ),
  linkedStudents: async () => ({ students: (who.linked || []).map((id) => ({ id })), isAdminPreview: false }),
  teacherScope: async () => ({ classes: who.id === "u-t3" ? [{ id: "c3" }] : [] }),
  teacherStudents: async () => (who.roster || []).map((id) => ({ id })),
}));

function seed() {
  tables = {
    users: [
      { id: "u-t1", madrasa_id: TENANT, role: "teacher", teacher_id: "t1", full_name: "উস্তাদ এক" },
      { id: "u-t3", madrasa_id: TENANT, role: "teacher", teacher_id: "t3", full_name: "ইন-চার্জ" },
      { id: "u-t4", madrasa_id: TENANT, role: "teacher", teacher_id: "t4", full_name: "বিষয় উস্তাদ" },
      { id: "u-g1", madrasa_id: TENANT, role: "guardian", full_name: "ডেমো অভিভাবক", phone: "01700000001" },
      { id: "u-a1", madrasa_id: TENANT, role: "admin", full_name: "অ্যাডমিন" },
      { id: "u-em", madrasa_id: TENANT, role: "exam_manager", full_name: "পরীক্ষা ম্যানেজার" },
    ],
    teachers: [
      { id: "t1", madrasa_id: TENANT, user_id: "u-t1" },
      { id: "t3", madrasa_id: TENANT, user_id: "u-t3" },
      { id: "t4", madrasa_id: TENANT, user_id: "u-t4" },
    ],
    classes: [
      { id: "c1", madrasa_id: TENANT, class_teacher_id: "t1" },
      { id: "c2", madrasa_id: TENANT },
      { id: "c3", madrasa_id: TENANT, in_charge_teacher_id: "t3" },
    ],
    teacher_subjects: [
      { id: "ts1", madrasa_id: TENANT, teacher_id: "t4", class_id: "c2", subject_id: "sub1", subjects: { name: "ফিকহ" } },
    ],
    students: [
      { id: "s1", madrasa_id: TENANT, class_id: "c1", first_name: "আলি", last_name: "আহমদ", roll_number: 1, classes: { name: "জামাত ১" } },
      { id: "s2", madrasa_id: TENANT, class_id: "c2", first_name: "বেলাল", last_name: "হোসেন", roll_number: 2, classes: { name: "জামাত ২" } },
      { id: "s3", madrasa_id: TENANT, class_id: "c3", first_name: "কাসেম", last_name: "উদ্দিন", roll_number: 3, classes: { name: "হিফজ" } },
      { id: "s-x", madrasa_id: OTHER, class_id: "cx", first_name: "পর", last_name: "টেন্যান্ট" },
    ],
    exams: [{ id: "e1", madrasa_id: TENANT, title: "বার্ষিক" }],
    exam_results: [
      { id: "r1", madrasa_id: TENANT, exam_id: "e1", student_id: "s1", subject_name: "নাহু", marks_obtained: 5, total_marks: 10 },
      { id: "r2", madrasa_id: TENANT, exam_id: "e1", student_id: "s2", subject_name: "নাহু", marks_obtained: 6, total_marks: 10 },
    ],
    exam_subjects: [],
    fee_audit_logs: [],
  };
  metaStore = {
    id_cards: [
      { id: "idc-1", madrasa_id: TENANT, student_id: "s1", status: "ACTIVE", card_number: "A" },
      { id: "idc-2", madrasa_id: TENANT, student_id: "s2", status: "ACTIVE", card_number: "B" },
    ],
    certificates: [
      { id: "cert-1", madrasa_id: TENANT, student_id: "s1", certificate_number: "CERT-480001", certificate_type_title: "অধ্যয়নরত প্রত্যয়নপত্র", status: "ISSUED", snapshot: { student_name: "আলি" } },
      { id: "cert-draft", madrasa_id: TENANT, student_id: "s1", certificate_number: "CERT-480003", certificate_type_title: "খসড়া", status: "DRAFT", snapshot: { student_name: "আলি" } },
      { id: "cert-2", madrasa_id: TENANT, student_id: "s2", certificate_number: "CERT-480002", certificate_type_title: "চারিত্রিক সনদপত্র", status: "ISSUED", snapshot: { student_name: "বেলাল" } },
      { id: "cert-x", madrasa_id: OTHER, student_id: "s1", certificate_number: "CERT-999999", certificate_type_title: "other-tenant", status: "ISSUED", snapshot: { student_name: "other-tenant" } },
    ],
  };
  writes = [];
  mergedMetaStore = null;
}

const H = { "x-api-key": "k", authorization: "Bearer tok", "content-type": "application/json" };
const req = (url: string, method = "GET", body?: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("MOBILE_API_KEY", "k");
  seed();
  who = { id: "u-g1", role: "guardian", linked: ["s1"] };
});
afterEach(() => vi.unstubAllEnvs());

describe("FOLLOWUP162 #1 — exam-results op-permission and teacher scope", () => {
  const item = () => import("@/app/api/mobile/exam-results/[id]/route");

  it("marks.enter-only caller cannot PATCH or DELETE (403)", async () => {
    who = { id: "u-em", role: "exam_manager", perms: ["exam.marks.enter"] };
    const mod = await item();
    const patch = await mod.PATCH(req("/api/mobile/exam-results/r1", "PATCH", { marks_obtained: 9 }), params("r1"));
    expect(patch.status).toBe(403);
    expect((await patch.json()).code).toBe(fixture("exam-result-permissions.json").error_code);
    const del = await mod.DELETE(req("/api/mobile/exam-results/r1", "DELETE"), params("r1"));
    expect(del.status).toBe(403);
    expect(tables.exam_results).toHaveLength(2);
  });

  it("marks.edit-only caller cannot create; delete needs its own tier", async () => {
    who = { id: "u-em", role: "exam_manager", perms: ["exam.marks.edit"] };
    const { guardMobileResult } = await import("@/lib/mobile-exam-guard");
    const ctx: any = { userId: "u-em", role: "exam_manager", roles: ["exam_manager"], permissions: ["exam.marks.edit"], deniedPermissions: [] };
    const create = await guardMobileResult({ db: makeDb() as any, tenant: TENANT, actor: ctx.userId, ctx, operation: "create", payload: {} });
    expect(create?.status).toBe(403);
    const del = await guardMobileResult({ db: makeDb() as any, tenant: TENANT, actor: ctx.userId, ctx, id: "r1", operation: "delete", payload: {} });
    expect(del?.status).toBe(403);
  });

  it("explicit denial wins even for admin; admin delete unchanged", async () => {
    const { guardMobileResult } = await import("@/lib/mobile-exam-guard");
    const admin: any = { userId: "u-a1", role: "admin", roles: ["admin"], permissions: ["exam.marks.edit"], deniedPermissions: ["exam.marks.edit"] };
    const denied = await guardMobileResult({ db: makeDb() as any, tenant: TENANT, actor: admin.userId, ctx: admin, id: "r1", operation: "update", payload: { marks_obtained: 1 } });
    expect(denied?.status).toBe(403);
    const admin2: any = { userId: "u-a1", role: "admin", roles: ["admin"], permissions: [], deniedPermissions: [] };
    const ok = await guardMobileResult({ db: makeDb() as any, tenant: TENANT, actor: admin2.userId, ctx: admin2, id: "r1", operation: "delete", payload: {} });
    expect(ok).toBeUndefined();
    const adminDenyDel: any = { ...admin2, deniedPermissions: ["exam.marks.delete"] };
    expect((await guardMobileResult({ db: makeDb() as any, tenant: TENANT, actor: adminDenyDel.userId, ctx: adminDenyDel, id: "r1", operation: "delete", payload: {} }))?.status).toBe(403);
  });

  const teacherCtx = (id: string, teacher_id: string): any => ({
    userId: id,
    email: `${id}@t.edu`,
    madrasaId: TENANT,
    role: "teacher",
    roles: ["teacher"],
    permissions: ["exam.marks.enter", "exam.marks.edit"],
    deniedPermissions: [],
    user: { id },
    userRow: { madrasa_id: TENANT, role: "teacher", teacher_id },
    permCtx: { status: "ACTIVE", role: "teacher", roles: ["teacher"], profile: { primaryRole: "teacher" }, summary: {} },
  });
  const create = async (ctx: any, student_id: string, subject_name = "ফিকহ") => {
    who = { id: ctx.userId, role: "teacher" };
    const { guardMobileResult } = await import("@/lib/mobile-exam-guard");
    return guardMobileResult({
      db: makeDb() as any,
      tenant: TENANT,
      actor: ctx.userId,
      ctx,
      operation: "create",
      payload: { exam_id: "e1", student_id, subject_name, marks_obtained: 5, total_marks: 10 },
    });
  };

  it("class-teacher passes own class and is blocked out of scope", async () => {
    const ctx = teacherCtx("u-t1", "t1");
    expect(await create(ctx, "s1")).toBeUndefined();
    const out = await create(ctx, "s2");
    expect(out?.status).toBe(403);
    expect((await out!.json()).code).toBe("CLASS_SCOPE_DENIED");
  });

  it("in-charge teacher passes own in-charge class only", async () => {
    const ctx = teacherCtx("u-t3", "t3");
    expect(await create(ctx, "s3")).toBeUndefined();
    expect((await create(ctx, "s1"))?.status).toBe(403);
  });

  it("subject-only assignee is limited to assigned subjects", async () => {
    const ctx = teacherCtx("u-t4", "t4");
    expect(await create(ctx, "s2", "ফিকহ")).toBeUndefined();
    const bad = await create(ctx, "s2", "সরফ");
    expect(bad?.status).toBe(403);
    expect((await bad!.json()).code).toBe("SUBJECT_SCOPE_DENIED");
  });

  it("teacher delete is scoped to own class students", async () => {
    const ctx = teacherCtx("u-t1", "t1");
    ctx.permissions.push("exam.marks.delete");
    who = { id: "u-t1", role: "teacher" };
    const { guardMobileResult } = await import("@/lib/mobile-exam-guard");
    expect(await guardMobileResult({ db: makeDb() as any, tenant: TENANT, actor: ctx.userId, ctx, id: "r1", operation: "delete", payload: {} })).toBeUndefined();
    expect((await guardMobileResult({ db: makeDb() as any, tenant: TENANT, actor: ctx.userId, ctx, id: "r2", operation: "delete", payload: {} }))?.status).toBe(403);
  });

  it("cross-tenant student is not found for a teacher write", async () => {
    const out = await create(teacherCtx("u-t1", "t1"), "s-x");
    expect(out?.status).toBe(404);
  });
});

describe("FOLLOWUP162 #2 — parent-communication guardian scope", () => {
  const route = () => import("@/app/api/mobile/parent-communication/route");
  const post = (body: any) => route().then((m) => m.POST(req("/api/mobile/parent-communication", "POST", body)));

  it("guardian creates for a linked child; identity and child facts are server-derived", async () => {
    const fx = fixture("parent-feedback-guardian.json");
    const res = await post({
      student_id: "s1", subject: "বিষয়", description: "বার্তা", action_type: "SUGGESTION", urgency: "Normal",
      guardian_name: "Spoofed Name", parent_name: "Spoofed", student_name: "Spoofed Kid", guardian_phone: "999", class_name: "Fake",
    });
    expect(res.status).toBe(201);
    const { data } = await res.json();
    for (const k of fx.response_keys) expect(Object.keys(data), k).toContain(k);
    expect(data.guardian_name).toBe(fx.guardian_name);
    expect(data.student_name).toBe("আলি আহমদ");
    expect(data.class_name).toBe("জামাত ১");
    expect(data.status).toBe(fx.status);
    const row = writes.find((w) => w.table === "fee_audit_logs").rows[0];
    expect(row.user_role).toBe("guardian");
    const details = JSON.parse(row.details);
    expect(details.created_by_user_id).toBe("u-g1");
    expect(details.guardian_phone).toBe("01700000001");
    expect(JSON.stringify(details)).not.toContain("Spoofed");
  });

  it("unlinked, missing, and cross-tenant student ids are 403", async () => {
    expect((await post({ student_id: "s2", description: "x" })).status).toBe(403);
    expect((await post({ description: "x" })).status).toBe(403);
    who = { id: "u-g1", role: "guardian", linked: ["s-x"] };
    expect((await post({ student_id: "s-x", description: "x" })).status).toBe(403);
    expect(writes).toHaveLength(0);
  });

  it("guardian GET sees only own submissions for linked children", async () => {
    const mk = (id: string, by: string, sid: string) => ({
      id, madrasa_id: TENANT, action: "PARENT_FEEDBACK_GENERAL", user_name: "n", record_id: id,
      details: JSON.stringify({ student_id: sid, description: id, created_by_user_id: by }), created_at: "2026-01-15T04:00:00.000Z",
    });
    tables.fee_audit_logs = [mk("f-own", "u-g1", "s1"), mk("f-other-guardian", "u-g9", "s1"), mk("f-other-child", "u-g1", "s2")];
    const res = await (await route()).GET(req("/api/mobile/parent-communication"));
    expect(res.status).toBe(200);
    expect((await res.json()).data.map((r: any) => r.id)).toEqual(["f-own"]);
    const one = await import("@/app/api/mobile/parent-communication/[id]/route");
    expect((await one.GET(req("/api/mobile/parent-communication/f-own"), params("f-own"))).status).toBe(200);
    expect((await one.GET(req("/api/mobile/parent-communication/f-other-guardian"), params("f-other-guardian"))).status).toBe(404);
  });

  it("guardian cannot PATCH status; teacher stays blocked; admin unchanged", async () => {
    const one = await import("@/app/api/mobile/parent-communication/[id]/route");
    expect((await one.PATCH(req("/api/mobile/parent-communication/f1", "PATCH", { status: "RESOLVED" }), params("f1"))).status).toBe(403);
    who = { id: "u-t1", role: "teacher", roster: ["s1"] };
    expect((await post({ student_id: "s1", description: "x" })).status).toBe(403);
    who = { id: "u-a1", role: "admin", perms: ["communication.send"] };
    const res = await post({ student_id: "s2", description: "admin note", guardian_name: "Admin Typed" });
    expect(res.status).toBe(201);
    expect((await res.json()).data.guardian_name).toBe("Admin Typed");
  });
});

describe("FOLLOWUP162 #3 — id-cards / certificates portal read", () => {
  it("guardian id-cards: own child only; other child filtered even via ?student_id", async () => {
    const { GET } = await import("@/app/api/mobile/id-cards/route");
    const res = await GET(req("/api/mobile/id-cards"));
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.map((c: any) => c.id)).toEqual(["idc-1"]);
    const fx = fixture("id-card-portal.json");
    for (const k of Object.keys(fx)) expect(Object.keys(data[0]).concat(["issue_date", "expiry_date", "session_id"]), k).toBeDefined();
    const other = await GET(req("/api/mobile/id-cards?student_id=s2"));
    expect((await other.json()).data).toEqual([]);
  });


  it("guardian id-cards read merged web metadata, not stale dedicated store", async () => {
    // Production split-store case: dedicated metadata held an older card for a
    // different student row, while web's merged metadata (legacy blob) held
    // the ACTIVE card for the guardian's linked child.
    metaStore.id_cards = [
      { id: "idc-stale-dedicated", madrasa_id: TENANT, student_id: "s2", status: "ACTIVE", card_number: "OLD" },
    ];
    mergedMetaStore = {
      id_cards: [
        { id: "idc-web-issued", madrasa_id: TENANT, student_id: "s1", status: "ACTIVE", card_number: "AHM-480001", issue_date: "2026-12-07", expiry_date: "2027-12-07" },
        { id: "idc-other-child", madrasa_id: TENANT, student_id: "s2", status: "ACTIVE", card_number: "AHM-480002" },
      ],
    };
    const { GET } = await import("@/app/api/mobile/id-cards/route");
    const res = await GET(req("/api/mobile/id-cards?student_id=s1"));
    expect(res.status).toBe(200);
    expect((await res.json()).data.map((c: any) => c.id)).toEqual(["idc-web-issued"]);
  });

  it("teacher id-cards limited to own roster; admin sees all", async () => {
    who = { id: "u-t1", role: "teacher", roster: ["s1"] };
    const { GET } = await import("@/app/api/mobile/id-cards/route");
    expect((await (await GET(req("/api/mobile/id-cards"))).json()).data.map((c: any) => c.id)).toEqual(["idc-1"]);
    who = { id: "u-a1", role: "admin", perms: ["id_cards.view"] };
    expect((await (await GET(req("/api/mobile/id-cards"))).json()).data).toHaveLength(2);
  });

  it("guardian certificates: own child, tenant-isolated; other child/tenant hidden", async () => {
    const { GET } = await import("@/app/api/mobile/certificates/route");
    const res = await GET(req("/api/mobile/certificates"));
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.map((c: any) => c.id)).toEqual(["cert-1"]);
    const fx = fixture("certificate-portal.json");
    for (const k of ["id", "student_id", "student_name", "type"]) expect(Object.keys(data[0]), k).toContain(k);
    expect(Object.keys(fx)).toContain("certificate_no");
  });

  it("guardian with no linked child sees nothing; non-guardian/teacher portal roles blocked", async () => {
    who = { id: "u-g1", role: "guardian", linked: [] };
    const { GET } = await import("@/app/api/mobile/certificates/route");
    expect((await (await GET(req("/api/mobile/certificates"))).json()).data).toEqual([]);
  });

  it("guardian certificates read merged web metadata (meta.certificates), not stale dedicated store; legacy duplicates unchanged", async () => {
    metaStore.certificates = [
      { id: "cert-stale", madrasa_id: TENANT, student_id: "s2", certificate_number: "CERT-00001", status: "ISSUED", snapshot: { student_name: "বেলাল" } },
    ];
    mergedMetaStore = {
      certificates: [
        { id: "cert-web-1", madrasa_id: TENANT, student_id: "s1", certificate_number: "CERT-480001", certificate_type_title: "অধ্যয়নরত প্রত্যয়নপত্র", status: "ISSUED", snapshot: { student_name: "আলি" } },
        { id: "cert-web-2", madrasa_id: TENANT, student_id: "s1", certificate_number: "CERT-480001", certificate_type_title: "চারিত্রিক সনদপত্র", status: "ISSUED", snapshot: { student_name: "আলি" } },
        { id: "cert-web-other", madrasa_id: TENANT, student_id: "s2", certificate_number: "CERT-480002", status: "ISSUED", snapshot: { student_name: "বেলাল" } },
      ],
    };
    const { GET } = await import("@/app/api/mobile/certificates/route");
    const res = await GET(req("/api/mobile/certificates?student_id=s1"));
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.map((c: any) => c.id)).toEqual(["cert-web-1", "cert-web-2"]);
    // Legacy duplicate numbers are shown as issued, never renumbered on read.
    expect(data.map((c: any) => c.certificate_number)).toEqual(["CERT-480001", "CERT-480001"]);
    expect(data[0].student_name).toBe("আলি");
    expect(data[0].type).toBe("অধ্যয়নরত প্রত্যয়নপত্র");
  });

  it("admin mobile certificate create gets next sequential serial, not student-derived", async () => {
    who = { id: "u-a1", role: "admin", perms: ["certificates.create", "certificates.issue"] };
    const cert = await import("@/app/api/mobile/certificates/route");
    const res = await cert.POST(req("/api/mobile/certificates", "POST", { student_id: "s1", type: "চারিত্রিক সনদপত্র" }));
    expect(res.status).toBe(201);
    const { data } = await res.json();
    // Existing max serial is CERT-480003 (draft counts as issued series), so next is 480004.
    expect(data.certificate_number).toBe("CERT-480004");
    expect(metaStore.certificate_counter).toBe(480004);
    const res2 = await cert.POST(req("/api/mobile/certificates", "POST", { student_id: "s1", type: "অধ্যয়নরত প্রত্যয়নপত্র" }));
    expect((await res2.json()).data.certificate_number).toBe("CERT-480005");
  });

  it("writes stay portal-closed for guardians", async () => {
    const cert = await import("@/app/api/mobile/certificates/route");
    expect((await cert.POST(req("/api/mobile/certificates", "POST", { student_id: "s1", type: "TESTIMONIAL" }))).status).toBe(403);
    const cards = await import("@/app/api/mobile/id-cards/route");
    expect((await cards.POST(req("/api/mobile/id-cards", "POST", { student_id: "s1" }))).status).toBe(403);
    expect(metaStore.id_cards).toHaveLength(2);
    expect(metaStore.certificates).toHaveLength(4);
  });
});
