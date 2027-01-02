import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

type Who = { id: string; role: string; perms?: string[]; denied?: string[] };
let tables: Record<string, any[]>;
let metaStore: Record<string, any>;
let who: Who;

function makeDb() {
  return {
    from(name: string) {
      const filters: Array<(r: any) => boolean> = [];
      let one = false;
      const run = () => {
        tables[name] ??= [];
        const data = tables[name].filter((r) => filters.every((f) => f(r)));
        return { data: one ? (data[0] ?? null) : data, error: null, count: data.length };
      };
      const chain: any = {
        select: () => chain,
        eq: (k: string, v: any) => (filters.push((r) => String(r[k]) === String(v)), chain),
        neq: (k: string, v: any) => (filters.push((r) => String(r[k]) !== String(v)), chain),
        in: (k: string, v: any[]) => (filters.push((r) => v.map(String).includes(String(r[k]))), chain),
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
vi.mock("@/lib/module-scope", () => ({
  getModuleClassScope: async () => null,
  isClassInModuleScope: () => true,
  NOORANI_OUT_OF_SCOPE_ERROR_BN: "out of scope",
}));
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
      { id: "c1", madrasa_id: TENANT, name: "জামাত ১", class_teacher_id: "t1" },
      { id: "c2", madrasa_id: TENANT, name: "জামাত ২" },
      { id: "c3", madrasa_id: TENANT, name: "হিফজ", in_charge_teacher_id: "t3" },
    ],
    subjects: [
      { id: "sub1", madrasa_id: TENANT, name: "ফিকহ" },
      { id: "sub2", madrasa_id: TENANT, name: "সরফ" },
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
  };
  metaStore = {
    assignments: [
      { id: "asg-1", madrasa_id: TENANT, title: "বাড়ির কাজ ১", class_id: "c1", subject_id: "sub1", subject_name: "ফিকহ" },
      { id: "asg-2", madrasa_id: TENANT, title: "বাড়ির কাজ ২", class_id: "c2", subject_id: "sub1", subject_name: "ফিকহ" },
      { id: "asg-3", madrasa_id: TENANT, title: "বাড়ির কাজ ৩", class_id: "c3" },
    ],
    syllabuses: [
      { id: "syl-1", madrasa_id: TENANT, title: "সিলেবাস ১", class_id: "c1", subject_id: "sub1", status: "ACTIVE" },
      { id: "syl-2", madrasa_id: TENANT, title: "সিলেবাস ২", class_id: "c2", subject_id: "sub1", status: "ACTIVE" },
      { id: "syl-3", madrasa_id: TENANT, title: "সিলেবাস ৩", class_id: "c3", status: "ACTIVE" },
    ],
    noorani_progress: {
      s1: { student_id: "s1", currentTakhtiId: 2, evaluationStatus: "IN_PROGRESS" },
      s2: { student_id: "s2", currentTakhtiId: 3, evaluationStatus: "IN_PROGRESS" },
      s3: { student_id: "s3", currentTakhtiId: 4, evaluationStatus: "IN_PROGRESS" },
    },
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
  who = { id: "u-t1", role: "teacher", perms: ["academic.create", "academic.edit"] };
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("FOLLOWUP164 — assignments portal-teacher wiring", () => {
  it("class-teacher and in-charge teacher can read/create/edit own class only; out-of-scope is 403", async () => {
    const listMod = await import("@/app/api/mobile/assignments/route");
    const itemMod = await import("@/app/api/mobile/assignments/[id]/route");

    // Class-teacher (c1)
    who = { id: "u-t1", role: "teacher", perms: ["academic.create", "academic.edit"] };
    const listRes = await listMod.GET(req("/api/mobile/assignments"));
    expect(listRes.status).toBe(200);
    expect((await listRes.json()).data.map((r: any) => r.id)).toEqual(["asg-1"]);

    expect((await itemMod.GET(req("/api/mobile/assignments/asg-1"), params("asg-1"))).status).toBe(200);
    expect((await itemMod.GET(req("/api/mobile/assignments/asg-2"), params("asg-2"))).status).toBe(404);

    expect(
      (await listMod.POST(req("/api/mobile/assignments", "POST", { title: "নতুন কাজ", class_id: "c1" }))).status
    ).toBe(201);
    const outPost = await listMod.POST(req("/api/mobile/assignments", "POST", { title: "অন্য জামাত", class_id: "c2" }));
    expect(outPost.status).toBe(403);
    expect((await outPost.json()).code).toBe("CLASS_SCOPE_DENIED");

    expect(
      (await itemMod.PATCH(req("/api/mobile/assignments/asg-1", "PATCH", { title: "আপডেট" }), params("asg-1"))).status
    ).toBe(200);
    const outPatch = await itemMod.PATCH(
      req("/api/mobile/assignments/asg-2", "PATCH", { title: "অন্য জামাত" }),
      params("asg-2")
    );
    expect(outPatch.status).toBe(403);

    // In-charge teacher (c3)
    who = { id: "u-t3", role: "teacher", perms: ["academic.create", "academic.edit"] };
    expect(
      (await listMod.POST(req("/api/mobile/assignments", "POST", { title: "হিফজ কাজ", class_id: "c3" }))).status
    ).toBe(201);
    expect(
      (await itemMod.PATCH(req("/api/mobile/assignments/asg-3", "PATCH", { title: "হিফজ আপডেট" }), params("asg-3")))
        .status
    ).toBe(200);
    expect(
      (await listMod.POST(req("/api/mobile/assignments", "POST", { title: "অন্য", class_id: "c1" }))).status
    ).toBe(403);
  });

  it("subject-only teacher is limited to assigned subjects on assignments", async () => {
    who = { id: "u-t4", role: "teacher", perms: ["academic.create", "academic.edit"] };
    const listMod = await import("@/app/api/mobile/assignments/route");

    expect(
      (
        await listMod.POST(
          req("/api/mobile/assignments", "POST", { title: "ফিকহ কাজ", class_id: "c2", subject_id: "sub1" })
        )
      ).status
    ).toBe(201);

    const wrongSub = await listMod.POST(
      req("/api/mobile/assignments", "POST", { title: "সরফ কাজ", class_id: "c2", subject_id: "sub2" })
    );
    expect(wrongSub.status).toBe(403);
    expect((await wrongSub.json()).code).toBe("SUBJECT_SCOPE_DENIED");
  });

  it("guardian and student are 403 on assignments; admin passes across all classes", async () => {
    const listMod = await import("@/app/api/mobile/assignments/route");
    const itemMod = await import("@/app/api/mobile/assignments/[id]/route");

    for (const caller of [
      { id: "u-g1", role: "guardian" },
      { id: "u-s1", role: "student" },
    ]) {
      who = caller;
      expect((await listMod.GET(req("/api/mobile/assignments"))).status).toBe(403);
      expect(
        (await listMod.POST(req("/api/mobile/assignments", "POST", { title: "X", class_id: "c1" }))).status
      ).toBe(403);
      expect((await itemMod.GET(req("/api/mobile/assignments/asg-1"), params("asg-1"))).status).toBe(403);
      expect(
        (await itemMod.PATCH(req("/api/mobile/assignments/asg-1", "PATCH", { title: "Y" }), params("asg-1"))).status
      ).toBe(403);
      expect((await itemMod.DELETE(req("/api/mobile/assignments/asg-1", "DELETE"), params("asg-1"))).status).toBe(403);
    }

    who = { id: "u-a1", role: "admin" };
    const adminList = await listMod.GET(req("/api/mobile/assignments"));
    expect(adminList.status).toBe(200);
    expect((await adminList.json()).data).toHaveLength(3);
    expect(
      (await listMod.POST(req("/api/mobile/assignments", "POST", { title: "অ্যাডমিন কাজ", class_id: "c2" }))).status
    ).toBe(201);
  });
});

describe("FOLLOWUP164 — syllabus portal-teacher wiring", () => {
  it("class-teacher and in-charge teacher can read/create/edit own class only; missing/other class and DELETE are 403", async () => {
    const listMod = await import("@/app/api/mobile/syllabus/route");
    const itemMod = await import("@/app/api/mobile/syllabus/[id]/route");

    // Class-teacher (c1)
    who = { id: "u-t1", role: "teacher", perms: ["academic.create", "academic.edit"] };
    const listRes = await listMod.GET(req("/api/mobile/syllabus"));
    expect(listRes.status).toBe(200);
    expect((await listRes.json()).data.map((r: any) => r.id)).toEqual(["syl-1"]);

    expect((await itemMod.GET(req("/api/mobile/syllabus/syl-1"), params("syl-1"))).status).toBe(200);
    expect((await itemMod.GET(req("/api/mobile/syllabus/syl-2"), params("syl-2"))).status).toBe(404);

    expect(
      (await listMod.POST(req("/api/mobile/syllabus", "POST", { title: "নতুন সিলেবাস", class_id: "c1" }))).status
    ).toBe(201);
    expect(
      (await listMod.POST(req("/api/mobile/syllabus", "POST", { title: "জামাত ছাড়া" }))).status
    ).toBe(403);
    expect(
      (await listMod.POST(req("/api/mobile/syllabus", "POST", { title: "অন্য জামাত", class_id: "c2" }))).status
    ).toBe(403);

    expect(
      (await itemMod.PATCH(req("/api/mobile/syllabus/syl-1", "PATCH", { title: "আপডেট" }), params("syl-1"))).status
    ).toBe(200);
    expect(
      (await itemMod.PATCH(req("/api/mobile/syllabus/syl-2", "PATCH", { title: "অন্য" }), params("syl-2"))).status
    ).toBe(403);
    // Syllabus delete stays admin-only (syllabusAdmin)
    expect((await itemMod.DELETE(req("/api/mobile/syllabus/syl-1", "DELETE"), params("syl-1"))).status).toBe(403);

    // In-charge teacher (c3)
    who = { id: "u-t3", role: "teacher", perms: ["academic.create", "academic.edit"] };
    expect(
      (await listMod.POST(req("/api/mobile/syllabus", "POST", { title: "হিফজ সিলেবাস", class_id: "c3" }))).status
    ).toBe(201);
    expect(
      (await itemMod.PATCH(req("/api/mobile/syllabus/syl-3", "PATCH", { title: "হিফজ আপডেট" }), params("syl-3"))).status
    ).toBe(200);
    expect(
      (await listMod.POST(req("/api/mobile/syllabus", "POST", { title: "অন্য", class_id: "c1" }))).status
    ).toBe(403);
  });

  it("subject-only teacher is limited to assigned subjects on syllabus", async () => {
    who = { id: "u-t4", role: "teacher", perms: ["academic.create", "academic.edit"] };
    const listMod = await import("@/app/api/mobile/syllabus/route");

    expect(
      (
        await listMod.POST(
          req("/api/mobile/syllabus", "POST", {
            title: "ফিকহ সিলেবাস",
            class_id: "c2",
            subject_id: "sub1",
            status: "DRAFT",
          })
        )
      ).status
    ).toBe(201);

    const wrongSub = await listMod.POST(
      req("/api/mobile/syllabus", "POST", {
        title: "সরফ সিলেবাস",
        class_id: "c2",
        subject_id: "sub2",
        status: "DRAFT",
      })
    );
    expect(wrongSub.status).toBe(403);
    expect((await wrongSub.json()).code).toBe("SUBJECT_SCOPE_DENIED");
  });

  it("guardian and student are 403 on syllabus; admin passes across all classes", async () => {
    const listMod = await import("@/app/api/mobile/syllabus/route");
    const itemMod = await import("@/app/api/mobile/syllabus/[id]/route");

    for (const caller of [
      { id: "u-g1", role: "guardian" },
      { id: "u-s1", role: "student" },
    ]) {
      who = caller;
      expect((await listMod.GET(req("/api/mobile/syllabus"))).status).toBe(403);
      expect(
        (await listMod.POST(req("/api/mobile/syllabus", "POST", { title: "X", class_id: "c1" }))).status
      ).toBe(403);
      expect((await itemMod.GET(req("/api/mobile/syllabus/syl-1"), params("syl-1"))).status).toBe(403);
      expect(
        (await itemMod.PATCH(req("/api/mobile/syllabus/syl-1", "PATCH", { title: "Y" }), params("syl-1"))).status
      ).toBe(403);
      expect((await itemMod.DELETE(req("/api/mobile/syllabus/syl-1", "DELETE"), params("syl-1"))).status).toBe(403);
    }

    who = { id: "u-a1", role: "admin" };
    const adminList = await listMod.GET(req("/api/mobile/syllabus"));
    expect(adminList.status).toBe(200);
    expect((await adminList.json()).data).toHaveLength(3);
    expect(
      (await listMod.POST(req("/api/mobile/syllabus", "POST", { title: "অ্যাডমিন সিলেবাস", class_id: "c2" }))).status
    ).toBe(201);
    expect((await itemMod.DELETE(req("/api/mobile/syllabus/syl-2", "DELETE"), params("syl-2"))).status).toBe(200);
  });
});

describe("FOLLOWUP164 — noorani portal-teacher wiring", () => {
  it("class-teacher and in-charge teacher can read/save own students only; out-of-scope is 403", async () => {
    const mod = await import("@/app/api/mobile/noorani/route");

    // Class-teacher (c1 -> s1)
    who = { id: "u-t1", role: "teacher", perms: ["hifz.view", "hifz.create"] };
    const listRes = await mod.GET(req("/api/mobile/noorani"));
    expect(listRes.status).toBe(200);
    expect(Object.keys((await listRes.json()).data.progress_map)).toEqual(["s1"]);

    expect((await mod.GET(req("/api/mobile/noorani?student_id=s1"))).status).toBe(200);
    expect((await mod.GET(req("/api/mobile/noorani?student_id=s2"))).status).toBe(403);

    expect(
      (await mod.POST(req("/api/mobile/noorani", "POST", { student_id: "s1", currentTakhtiId: 5 }))).status
    ).toBe(200);
    const outPost = await mod.POST(req("/api/mobile/noorani", "POST", { student_id: "s2", currentTakhtiId: 5 }));
    expect(outPost.status).toBe(403);
    expect((await outPost.json()).code).toBe("CLASS_SCOPE_DENIED");

    // In-charge teacher (c3 -> s3)
    who = { id: "u-t3", role: "teacher", perms: ["hifz.view", "hifz.create"] };
    expect(
      (await mod.POST(req("/api/mobile/noorani", "POST", { student_id: "s3", currentTakhtiId: 6 }))).status
    ).toBe(200);
    expect(
      (await mod.POST(req("/api/mobile/noorani", "POST", { student_id: "s1", currentTakhtiId: 6 }))).status
    ).toBe(403);
  });

  it("guardian and student are 403 on noorani; admin passes across all students", async () => {
    const mod = await import("@/app/api/mobile/noorani/route");

    for (const caller of [
      { id: "u-g1", role: "guardian" },
      { id: "u-s1", role: "student" },
    ]) {
      who = caller;
      expect((await mod.GET(req("/api/mobile/noorani"))).status).toBe(403);
      expect(
        (await mod.POST(req("/api/mobile/noorani", "POST", { student_id: "s1", currentTakhtiId: 2 }))).status
      ).toBe(403);
    }

    who = { id: "u-a1", role: "admin" };
    const adminList = await mod.GET(req("/api/mobile/noorani"));
    expect(adminList.status).toBe(200);
    expect(Object.keys((await adminList.json()).data.progress_map).sort()).toEqual(["s1", "s2", "s3"]);
    expect(
      (await mod.POST(req("/api/mobile/noorani", "POST", { student_id: "s2", currentTakhtiId: 7 }))).status
    ).toBe(200);
  });
});
