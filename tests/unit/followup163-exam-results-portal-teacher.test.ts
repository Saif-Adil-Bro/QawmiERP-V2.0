import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

type Who = { id: string; role: string; perms?: string[]; denied?: string[] };
let tables: Record<string, any[]>;
let who: Who;

function makeDb() {
  return {
    from(name: string) {
      const filters: Array<(r: any) => boolean> = [];
      let op: "select" | "insert" | "update" | "delete" = "select";
      let payload: any;
      let one = false;
      const run = () => {
        tables[name] ??= [];
        if (op === "insert") {
          const list = (Array.isArray(payload) ? payload : [payload]).map((r: any, i: number) => ({
            id: `new-${tables[name].length + i + 1}`,
            created_at: "2026-01-15T04:00:00.000Z",
            ...r,
          }));
          tables[name].push(...list);
          return { data: one ? list[0] : list, error: null, count: list.length };
        }
        if (op === "update") {
          const matched: any[] = [];
          for (const row of tables[name]) {
            if (filters.every((f) => f(row))) {
              Object.assign(row, payload);
              matched.push(row);
            }
          }
          return { data: one ? (matched[0] ?? null) : matched, error: null, count: matched.length };
        }
        if (op === "delete") {
          const kept: any[] = [];
          const removed: any[] = [];
          for (const row of tables[name]) {
            if (filters.every((f) => f(row))) removed.push(row);
            else kept.push(row);
          }
          tables[name] = kept;
          return { data: one ? (removed[0] ?? null) : removed, error: null, count: removed.length };
        }
        const data = tables[name].filter((r) => filters.every((f) => f(r)));
        return { data: one ? (data[0] ?? null) : data, error: null, count: data.length };
      };
      const chain: any = {
        select: () => chain,
        insert: (p: any) => ((op = "insert"), (payload = p), chain),
        update: (p: any) => ((op = "update"), (payload = p), chain),
        delete: () => ((op = "delete"), chain),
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
    auth: {
      getUser: async () => ({
        data: { user: { id: who.id, email: `${who.id}@t.edu`, user_metadata: {} } },
        error: null,
      }),
    },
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
  readJsonStore: async () => ({}),
  writeJsonStore: async () => true,
  mergeJsonStore: async () => true,
}));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: async () => ({ success: true }) }));
vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: async () => ({}),
  saveMadrasaMetadata: async () => true,
  patchMadrasaMetadata: async () => true,
}));
vi.mock("@/lib/lock-guards", () => ({ assertExamUnlocked: async () => ({ locked: false }) }));
vi.mock("@/lib/portal/cohort", () => ({ examCohort: async () => (s: any) => ({ class_id: s.class_id }) }));
vi.mock("@/lib/portal/exams", () => ({ publicationFlags: async () => ({}) }));
vi.mock("@/lib/portal/identity", () => ({
  hasRole: (i: any, roles: string[]) =>
    [i.userRow?.role, i.perms?.profile?.primaryRole, ...(i.perms?.roles || [])].some((r: string) =>
      roles.includes(String(r).toLowerCase())
    ),
  teacherScope: async () => ({ classes: who.id === "u-t3" ? [{ id: "c3" }] : [] }),
}));

function seed() {
  tables = {
    users: [
      { id: "u-t1", madrasa_id: TENANT, role: "teacher", teacher_id: "t1", full_name: "উস্তাদ এক" },
      { id: "u-t3", madrasa_id: TENANT, role: "teacher", teacher_id: "t3", full_name: "ইন-চার্জ" },
      { id: "u-t4", madrasa_id: TENANT, role: "teacher", teacher_id: "t4", full_name: "বিষয় উস্তাদ" },
      { id: "u-g1", madrasa_id: TENANT, role: "guardian", full_name: "অভিভাবক" },
      { id: "u-s1", madrasa_id: TENANT, role: "student", full_name: "শিক্ষার্থী" },
      { id: "u-a1", madrasa_id: TENANT, role: "admin", full_name: "অ্যাডমিন" },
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
      { id: "s1", madrasa_id: TENANT, class_id: "c1", first_name: "আলি", last_name: "আহমদ", roll_number: 1 },
      { id: "s2", madrasa_id: TENANT, class_id: "c2", first_name: "বেলাল", last_name: "হোসেন", roll_number: 2 },
      { id: "s3", madrasa_id: TENANT, class_id: "c3", first_name: "কাসেম", last_name: "উদ্দিন", roll_number: 3 },
      { id: "s-x", madrasa_id: OTHER, class_id: "cx", first_name: "পর", last_name: "টেন্যান্ট" },
    ],
    exams: [{ id: "e1", madrasa_id: TENANT, title: "বার্ষিক" }],
    exam_results: [
      { id: "r1", madrasa_id: TENANT, exam_id: "e1", student_id: "s1", subject_name: "নাহু", marks_obtained: 5, total_marks: 10 },
      { id: "r2", madrasa_id: TENANT, exam_id: "e1", student_id: "s2", subject_name: "নাহু", marks_obtained: 6, total_marks: 10 },
      { id: "r3", madrasa_id: TENANT, exam_id: "e1", student_id: "s3", subject_name: "নাহু", marks_obtained: 7, total_marks: 10 },
    ],
    exam_subjects: [],
  };
}

const H = { "x-api-key": "k", authorization: "Bearer tok", "content-type": "application/json" };
const req = (url: string, method = "GET", body?: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: H,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("MOBILE_API_KEY", "k");
  seed();
  who = { id: "u-t1", role: "teacher", perms: ["exam.marks.enter"] };
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("FOLLOWUP163 — portal teacher wiring on /api/mobile/exam-results", () => {
  it("portal teacher GET list and [id] are scoped to own class students", async () => {
    who = { id: "u-t1", role: "teacher", perms: ["exam.marks.enter"] };
    const listMod = await import("@/app/api/mobile/exam-results/route");
    const itemMod = await import("@/app/api/mobile/exam-results/[id]/route");

    const listRes = await listMod.GET(req("/api/mobile/exam-results"));
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.data.map((r: any) => r.id)).toEqual(["r1"]);

    const ownItem = await itemMod.GET(req("/api/mobile/exam-results/r1"), params("r1"));
    expect(ownItem.status).toBe(200);

    const otherItem = await itemMod.GET(req("/api/mobile/exam-results/r2"), params("r2"));
    expect(otherItem.status).toBe(404);
  });

  it("portal teacher (class-teacher and in-charge) in-scope POST passes; out-of-scope returns 403", async () => {
    const listMod = await import("@/app/api/mobile/exam-results/route");

    // Class-teacher creates for own class (c1 -> s1)
    who = { id: "u-t1", role: "teacher", perms: ["exam.marks.enter"] };
    const ok1 = await listMod.POST(
      req("/api/mobile/exam-results", "POST", {
        exam_id: "e1",
        student_id: "s1",
        subject_name: "ফিকহ",
        marks_obtained: 8,
        total_marks: 10,
      })
    );
    expect(ok1.status).toBe(201);

    // Class-teacher out-of-scope (c2 -> s2) blocked at guard with 403
    const bad1 = await listMod.POST(
      req("/api/mobile/exam-results", "POST", {
        exam_id: "e1",
        student_id: "s2",
        subject_name: "ফিকহ",
        marks_obtained: 8,
        total_marks: 10,
      })
    );
    expect(bad1.status).toBe(403);
    expect((await bad1.json()).code).toBe("CLASS_SCOPE_DENIED");

    // In-charge teacher creates for own in-charge class (c3 -> s3)
    who = { id: "u-t3", role: "teacher", perms: ["exam.marks.enter"] };
    const ok3 = await listMod.POST(
      req("/api/mobile/exam-results", "POST", {
        exam_id: "e1",
        student_id: "s3",
        subject_name: "হিফজ",
        marks_obtained: 9,
        total_marks: 10,
      })
    );
    expect(ok3.status).toBe(201);

    // In-charge teacher out-of-scope (c1 -> s1) blocked with 403
    const bad3 = await listMod.POST(
      req("/api/mobile/exam-results", "POST", {
        exam_id: "e1",
        student_id: "s1",
        subject_name: "হিফজ",
        marks_obtained: 9,
        total_marks: 10,
      })
    );
    expect(bad3.status).toBe(403);
    expect((await bad3.json()).code).toBe("CLASS_SCOPE_DENIED");
  });

  it("subject-only portal teacher is restricted to assigned subject", async () => {
    who = { id: "u-t4", role: "teacher", perms: ["exam.marks.enter"] };
    const listMod = await import("@/app/api/mobile/exam-results/route");

    const ok = await listMod.POST(
      req("/api/mobile/exam-results", "POST", {
        exam_id: "e1",
        student_id: "s2",
        subject_name: "ফিকহ",
        marks_obtained: 7,
        total_marks: 10,
      })
    );
    expect(ok.status).toBe(201);

    const bad = await listMod.POST(
      req("/api/mobile/exam-results", "POST", {
        exam_id: "e1",
        student_id: "s2",
        subject_name: "সরফ",
        marks_obtained: 7,
        total_marks: 10,
      })
    );
    expect(bad.status).toBe(403);
    expect((await bad.json()).code).toBe("SUBJECT_SCOPE_DENIED");
  });

  it("marks.enter-only portal teacher cannot PATCH or DELETE (403); marks.edit can PATCH own class only", async () => {
    const itemMod = await import("@/app/api/mobile/exam-results/[id]/route");

    who = { id: "u-t1", role: "teacher", perms: ["exam.marks.enter"] };
    const patchDenied = await itemMod.PATCH(
      req("/api/mobile/exam-results/r1", "PATCH", { marks_obtained: 9 }),
      params("r1")
    );
    expect(patchDenied.status).toBe(403);
    expect((await patchDenied.json()).code).toBe("PERMISSION_DENIED");

    const delDenied = await itemMod.DELETE(req("/api/mobile/exam-results/r1", "DELETE"), params("r1"));
    expect(delDenied.status).toBe(403);
    expect((await delDenied.json()).code).toBe("PERMISSION_DENIED");

    // With marks.edit: own class PATCH passes, out-of-scope PATCH 403, DELETE still 403
    who = { id: "u-t1", role: "teacher", perms: ["exam.marks.enter", "exam.marks.edit"] };
    const patchOk = await itemMod.PATCH(
      req("/api/mobile/exam-results/r1", "PATCH", { marks_obtained: 9 }),
      params("r1")
    );
    expect(patchOk.status).toBe(200);

    const patchOut = await itemMod.PATCH(
      req("/api/mobile/exam-results/r2", "PATCH", { marks_obtained: 9 }),
      params("r2")
    );
    expect(patchOut.status).toBe(403);
    expect((await patchOut.json()).code).toBe("CLASS_SCOPE_DENIED");

    const delStillDenied = await itemMod.DELETE(req("/api/mobile/exam-results/r1", "DELETE"), params("r1"));
    expect(delStillDenied.status).toBe(403);
    expect((await delStillDenied.json()).code).toBe("PERMISSION_DENIED");
  });

  it("guardian and student tokens stay blocked (403) on all exam-results routes", async () => {
    const listMod = await import("@/app/api/mobile/exam-results/route");
    const itemMod = await import("@/app/api/mobile/exam-results/[id]/route");

    for (const caller of [
      { id: "u-g1", role: "guardian" },
      { id: "u-s1", role: "student" },
    ]) {
      who = caller;
      expect((await listMod.GET(req("/api/mobile/exam-results"))).status).toBe(403);
      expect(
        (
          await listMod.POST(
            req("/api/mobile/exam-results", "POST", {
              exam_id: "e1",
              student_id: "s1",
              subject_name: "ফিকহ",
              marks_obtained: 5,
              total_marks: 10,
            })
          )
        ).status
      ).toBe(403);
      expect((await itemMod.GET(req("/api/mobile/exam-results/r1"), params("r1"))).status).toBe(403);
      expect(
        (await itemMod.PATCH(req("/api/mobile/exam-results/r1", "PATCH", { marks_obtained: 8 }), params("r1"))).status
      ).toBe(403);
      expect((await itemMod.DELETE(req("/api/mobile/exam-results/r1", "DELETE"), params("r1"))).status).toBe(403);
    }
  });

  it("admin GET/POST/PATCH/DELETE remain unchanged across all classes", async () => {
    who = { id: "u-a1", role: "admin" };
    const listMod = await import("@/app/api/mobile/exam-results/route");
    const itemMod = await import("@/app/api/mobile/exam-results/[id]/route");

    const listRes = await listMod.GET(req("/api/mobile/exam-results"));
    expect(listRes.status).toBe(200);
    expect((await listRes.json()).data).toHaveLength(3);

    const postRes = await listMod.POST(
      req("/api/mobile/exam-results", "POST", {
        exam_id: "e1",
        student_id: "s2",
        subject_name: "ফিকহ",
        marks_obtained: 8,
        total_marks: 10,
      })
    );
    expect(postRes.status).toBe(201);

    const patchRes = await itemMod.PATCH(
      req("/api/mobile/exam-results/r2", "PATCH", { marks_obtained: 10 }),
      params("r2")
    );
    expect(patchRes.status).toBe(200);

    const delRes = await itemMod.DELETE(req("/api/mobile/exam-results/r2", "DELETE"), params("r2"));
    expect(delRes.status).toBe(200);
  });
});
