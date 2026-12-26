import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";

type Who = {
  id: string;
  madrasaId?: string;
  role: string;
  roles?: string[];
  perms?: string[];
  denied?: string[];
  fullName?: string;
  linked?: string[];
  classes?: string[];
};

let tables: Record<string, any[]>;
let metaByTenant: Record<string, Record<string, any>>;
let who: Who;
let seq = 0;

function nextId(prefix: string) {
  seq += 1;
  return `${prefix}-${String(seq).padStart(4, "0")}`;
}

function makeDb() {
  return {
    from(name: string) {
      const filters: Array<(r: any) => boolean> = [];
      let one = false;
      let pendingInsert: any = null;
      let pendingUpdate: Record<string, any> | null = null;
      let limitCount: number | null = null;

      const exec = () => {
        tables[name] ??= [];

        if (pendingInsert !== null) {
          const rows = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
          const inserted: any[] = [];
          for (const raw of rows) {
            if (name === "conversations") {
              const dup = tables[name].find(
                (r) =>
                  String(r.madrasa_id) === String(raw.madrasa_id) &&
                  String(r.thread_key) === String(raw.thread_key),
              );
              if (dup) {
                return { data: null, error: { code: "23505", message: "duplicate key" } };
              }
            }
            const row = { id: raw.id || nextId(name.slice(0, 4)), ...raw };
            tables[name].push(row);
            inserted.push({ ...row });
          }
          return { data: one ? (inserted[0] ?? null) : inserted, error: null };
        }

        if (pendingUpdate !== null) {
          const matched: any[] = [];
          for (const r of tables[name]) {
            if (filters.every((f) => f(r))) {
              Object.assign(r, pendingUpdate);
              matched.push({ ...r });
            }
          }
          return { data: one ? (matched[0] ?? null) : matched, error: null };
        }

        let data = tables[name].filter((r) => filters.every((f) => f(r)));
        if (limitCount !== null) data = data.slice(0, limitCount);
        return { data: one ? (data[0] ?? null) : data, error: null };
      };

      const chain: any = {
        select: () => chain,
        insert: (val: any) => ((pendingInsert = val), chain),
        update: (val: Record<string, any>) => ((pendingUpdate = val), chain),
        eq: (k: string, v: any) => (filters.push((r) => String(r?.[k]) === String(v)), chain),
        neq: (k: string, v: any) => (filters.push((r) => String(r?.[k]) !== String(v)), chain),
        in: (k: string, v: any[]) => (
          filters.push((r) => v.map(String).includes(String(r?.[k]))),
          chain
        ),
        order: () => chain,
        range: () => chain,
        limit: (n: number) => ((limitCount = n), chain),
        maybeSingle: () => ((one = true), Promise.resolve(exec())),
        single: () => ((one = true), Promise.resolve(exec())),
        then: (res: any, rej: any) => Promise.resolve(exec()).then(res, rej),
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
  currentAppSession: async () => ({ user_id: who.id, madrasa_id: who.madrasaId || TENANT_A }),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: async () => makeDb() }));

vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: async () => makeDb(),
  createClient: async () => ({}),
  getAuthUser: async () => ({ id: who.id, email: `${who.id}@t.edu` }),
  getWebAppSession: async () => ({
    user: { id: who.id, email: `${who.id}@t.edu` },
    session: { user_id: who.id, madrasa_id: who.madrasaId || TENANT_A },
  }),
}));

vi.mock("@/lib/permissions-server", () => ({
  assertActiveAccount: async () => {
    const roles = who.roles || [who.role];
    return {
      allowed: true,
      context: {
        status: "ACTIVE",
        role: who.role,
        roles,
        profile: {
          primaryRole: who.role,
          fullName: who.fullName || who.id,
          linkedStudentIds: who.linked || [],
          assignedClassIds: who.classes || [],
        },
        summary: {
          status: "ACTIVE",
          primaryRole: who.role,
          roles,
          effectivePermissions: who.perms || [],
          deniedPermissions: who.denied || [],
        },
      },
    };
  },
  loadServerPermissions: async () => {
    const roles = who.roles || [who.role];
    return {
      status: "ACTIVE",
      role: who.role,
      roles,
      profile: {
        primaryRole: who.role,
        fullName: who.fullName || who.id,
        linkedStudentIds: who.linked || [],
        assignedClassIds: who.classes || [],
      },
      summary: {
        status: "ACTIVE",
        primaryRole: who.role,
        roles,
        effectivePermissions: who.perms || [],
        deniedPermissions: who.denied || [],
      },
    };
  },
}));

vi.mock("@/lib/platform-admin-server", () => ({
  checkMadrasaPlatformAccess: async () => ({ allowed: true }),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: async (madrasaId: string) =>
    JSON.parse(JSON.stringify(metaByTenant[madrasaId] || {})),
  saveMadrasaMetadata: async () => true,
  patchMadrasaMetadata: async () => true,
}));

vi.mock("@/lib/madrasa-store", () => ({
  readJsonStore: async (madrasaId: string) =>
    JSON.parse(JSON.stringify(metaByTenant[madrasaId] || {})),
  writeJsonStore: async () => true,
}));

vi.mock("@/lib/audit-log", () => ({
  isMissingTableError: () => false,
  logAuditEvent: async () => ({ success: true }),
}));

vi.mock("@/lib/notifications/orchestrator", () => ({
  dispatchNotification: async () => ({ ok: true, status: "SENT", attemptedChannels: [], renderedBody: "" }),
}));

vi.mock("@/lib/portal/identity", () => ({
  hasRole: (i: any, roles: string[]) =>
    [i.userRow?.role, i.perms?.profile?.primaryRole, ...(i.perms?.roles || [])].some((r: string) =>
      roles.includes(String(r).toLowerCase()),
    ),
  webIdentity: async () => {
    const tenant = who.madrasaId || TENANT_A;
    const db = makeDb();
    const userRow = (tables.users || []).find((u) => u.id === who.id && u.madrasa_id === tenant);
    if (!userRow) return null;
    const roles = who.roles || [who.role];
    return {
      db,
      tenant,
      user: { id: who.id, email: `${who.id}@t.edu` },
      userRow,
      perms: {
        status: "ACTIVE",
        role: who.role,
        roles,
        profile: {
          primaryRole: who.role,
          fullName: who.fullName || userRow.full_name || who.id,
          linkedStudentIds: who.linked || [],
          assignedClassIds: who.classes || [],
        },
        summary: {
          status: "ACTIVE",
          primaryRole: who.role,
          roles,
          effectivePermissions: who.perms || [],
          deniedPermissions: who.denied || [],
        },
      },
    };
  },
  linkedStudents: async () => ({
    students: (who.linked || []).map((id) => ({ id })),
    child: who.linked?.[0] ? { id: who.linked[0] } : null,
    isAdminPreview: false,
  }),
  teacherScope: async () => ({
    classes: (who.classes || []).map((id) => ({ id })),
  }),
}));

function makeReq(urlPath: string, method = "GET", body?: unknown) {
  const init: any = {
    method,
    headers: {
      Authorization: "Bearer tok",
      "Content-Type": "application/json",
    },
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  return new NextRequest(`http://localhost:3000${urlPath}`, init);
}

function seed() {
  seq = 0;
  tables = {
    users: [
      { id: "u-g1", madrasa_id: TENANT_A, role: "guardian", student_id: "s1", full_name: "অভিভাবক এক", phone: "01710000001", email: "g1@a.edu" },
      { id: "u-g2", madrasa_id: TENANT_A, role: "guardian", student_id: "s2", full_name: "অভিভাবক দুই", phone: "01710000002", email: "g2@a.edu" },
      // Class c1 teachers WITH user accounts:
      // t-ct (class teacher), t-ic (in-charge), t-sub (subject teacher)
      { id: "u-ct", madrasa_id: TENANT_A, role: "teacher", teacher_id: "t-ct", full_name: "মাওলানা করিম", phone: "01799000001", email: "karim@secret.edu" },
      { id: "u-ic", madrasa_id: TENANT_A, role: "teacher", teacher_id: "t-ic", full_name: "হাফেজ সালমান", phone: "01799000002", email: "salman@secret.edu" },
      { id: "u-sub", madrasa_id: TENANT_A, role: "teacher", teacher_id: "t-sub", full_name: "", phone: "01799000003", email: "sub@secret.edu" },
      // Class c2 teacher (NOT assigned to c1)
      { id: "u-other-cls", madrasa_id: TENANT_A, role: "teacher", teacher_id: "t-other-cls", full_name: "অন্য জামাতের উস্তাদ", phone: "01799000004", email: "other@secret.edu" },
      // Admin
      { id: "u-admin", madrasa_id: TENANT_A, role: "admin", full_name: "মুহতামিম সাহেব", phone: "01799000005", email: "admin@a.edu" },
      // Cross-tenant admin
      { id: "u-b-admin", madrasa_id: TENANT_B, role: "admin", full_name: "অন্য অ্যাডমিন", phone: "01600000001", email: "admin@b.edu" },
    ],
    teachers: [
      { id: "t-ct", madrasa_id: TENANT_A, user_id: "u-ct", first_name: "মাওলানা", last_name: "করিম" },
      { id: "t-ic", madrasa_id: TENANT_A, user_id: "u-ic", first_name: "হাফেজ", last_name: "সালমান" },
      { id: "t-sub", madrasa_id: TENANT_A, user_id: "u-sub", first_name: "মুফতি", last_name: "তারেক" },
      // Teacher assigned to c1 subject but WITHOUT any user account -> must be excluded
      { id: "t-no-user", madrasa_id: TENANT_A, user_id: null, first_name: "অ্যাকাউন্টহীন", last_name: "শিক্ষক" },
      // Teacher in c2 only
      { id: "t-other-cls", madrasa_id: TENANT_A, user_id: "u-other-cls", first_name: "অন্য", last_name: "উস্তাদ" },
    ],
    classes: [
      { id: "c1", madrasa_id: TENANT_A, name: "হিফজ বিভাগ", class_teacher_id: "t-ct", in_charge_teacher_id: "t-ic" },
      { id: "c2", madrasa_id: TENANT_A, name: "কিতাব বিভাগ", class_teacher_id: "t-other-cls" },
      { id: "cb1", madrasa_id: TENANT_B, name: "অন্য মাদরাসার জামাত" },
    ],
    teacher_subjects: [
      { id: "ts-1", madrasa_id: TENANT_A, class_id: "c1", teacher_id: "t-sub" },
      { id: "ts-2", madrasa_id: TENANT_A, class_id: "c1", teacher_id: "t-no-user" },
      { id: "ts-3", madrasa_id: TENANT_A, class_id: "c2", teacher_id: "t-other-cls" },
    ],
    students: [
      { id: "s1", madrasa_id: TENANT_A, class_id: "c1", first_name: "আহমদ", last_name: "হোসাইন", roll_number: "1", classes: { id: "c1", name: "হিফজ বিভাগ" } },
      { id: "s2", madrasa_id: TENANT_A, class_id: "c2", first_name: "বকর", last_name: "আলী", roll_number: "2", classes: { id: "c2", name: "কিতাব বিভাগ" } },
      { id: "sb1", madrasa_id: TENANT_B, class_id: "cb1", first_name: "অন্য", last_name: "ছাত্র", roll_number: "9", classes: { id: "cb1", name: "অন্য মাদরাসার জামাত" } },
    ],
    conversations: [],
    conversation_participants: [],
    messages: [],
  };
  metaByTenant = { [TENANT_A]: {}, [TENANT_B]: {} };
}

describe("FOLLOWUP168 — Class-Scoped Teacher Picker, Eligibility Validation & Nav Parity", () => {
  beforeEach(() => {
    seed();
  });

  it("picker returns ONLY class teacher, in-charge, and subject teachers of the student's class with user accounts — NEVER other-class teachers and NEVER phone/email", async () => {
    const actions = await import("@/app/actions/parent-communication");
    const mobileTeachersRoute = await import("@/app/api/mobile/conversations/teachers/route");

    // Guardian linked to s1 (class c1)
    who = { id: "u-g1", role: "guardian", linked: ["s1"], fullName: "অভিভাবক এক" };
    const webRes = await actions.listEligibleTeachersForStudentAction("s1");
    expect(webRes.success).toBe(true);
    expect(webRes.teachers.map((t) => t.user_id)).toEqual(["u-ct", "u-ic", "u-sub"]);
    expect(webRes.teachers.map((t) => t.role)).toEqual([
      "class_teacher",
      "in_charge",
      "subject_teacher",
    ]);
    // Other-class teacher (u-other-cls) and no-user teacher (t-no-user) MUST NOT appear
    expect(webRes.teachers.some((t) => t.user_id === "u-other-cls")).toBe(false);
    expect(webRes.teachers.length).toBe(3);

    // Strictly NO phone or email anywhere in payload (including when full_name is empty on u-sub!)
    const serializedWeb = JSON.stringify(webRes.teachers);
    expect(serializedWeb).not.toContain("01799000001");
    expect(serializedWeb).not.toContain("01799000002");
    expect(serializedWeb).not.toContain("01799000003");
    expect(serializedWeb).not.toContain("@secret.edu");
    for (const t of webRes.teachers) {
      expect(Object.keys(t).sort()).toEqual(["name", "role", "role_label", "user_id"]);
      expect((t as any).phone).toBeUndefined();
      expect((t as any).email).toBeUndefined();
    }
    expect(webRes.teachers[2].name).toBe("মুফতি তারেক");

    // Mobile GET /api/mobile/conversations/teachers?student_id=s1 matches identically
    const mobRes = await mobileTeachersRoute.GET(
      makeReq("/api/mobile/conversations/teachers?student_id=s1"),
    );
    expect(mobRes.status).toBe(200);
    const mobBody = await mobRes.json();
    expect(mobBody.data).toEqual(webRes.teachers);
  }, 15000);

  it("picker enforces scope: unlinked guardian 403, other-class teacher 403, cross-tenant 404", async () => {
    const actions = await import("@/app/actions/parent-communication");
    const mobileTeachersRoute = await import("@/app/api/mobile/conversations/teachers/route");

    // Unlinked guardian (u-g2 linked only to s2) asking for s1 -> 403
    who = { id: "u-g2", role: "guardian", linked: ["s2"] };
    const unlinkedWeb = await actions.listEligibleTeachersForStudentAction("s1");
    expect(unlinkedWeb.success).toBe(false);
    expect(unlinkedWeb.code).toBe("FORBIDDEN");

    const unlinkedMob = await mobileTeachersRoute.GET(
      makeReq("/api/mobile/conversations/teachers?student_id=s1"),
    );
    expect(unlinkedMob.status).toBe(403);

    // Teacher of c2 asking for s1 (in c1) -> 403 CLASS_SCOPE_DENIED
    who = { id: "u-other-cls", role: "teacher", classes: ["c2"] };
    const otherClsWeb = await actions.listEligibleTeachersForStudentAction("s1");
    expect(otherClsWeb.success).toBe(false);
    expect(otherClsWeb.code).toBe("CLASS_SCOPE_DENIED");

    const otherClsMob = await mobileTeachersRoute.GET(
      makeReq("/api/mobile/conversations/teachers?student_id=s1"),
    );
    expect(otherClsMob.status).toBe(403);

    // Cross-tenant admin asking for s1 -> 404
    who = { id: "u-b-admin", madrasaId: TENANT_B, role: "admin" };
    const crossMob = await mobileTeachersRoute.GET(
      makeReq("/api/mobile/conversations/teachers?student_id=s1"),
    );
    expect(crossMob.status).toBe(404);

    // Missing student_id -> 400
    who = { id: "u-admin", role: "admin" };
    const missingMob = await mobileTeachersRoute.GET(
      makeReq("/api/mobile/conversations/teachers"),
    );
    expect(missingMob.status).toBe(400);
  });

  it("findOrCreateConversation rejects ineligible teacher with 400 VALIDATION_ERROR while preserving existing threads", async () => {
    const convRoute = await import("@/app/api/mobile/conversations/route");
    const actions = await import("@/app/actions/parent-communication");

    // 1. Guardian of s1 (c1) tries to start thread with c2 teacher (u-other-cls) -> 400 VALIDATION_ERROR
    who = { id: "u-g1", role: "guardian", linked: ["s1"] };
    const badMob = await convRoute.POST(
      makeReq("/api/mobile/conversations", "POST", {
        student_id: "s1",
        type: "GUARDIAN_TEACHER",
        teacher_user_id: "u-other-cls",
      }),
    );
    expect(badMob.status).toBe(400);
    expect((await badMob.json()).code).toBe("VALIDATION_ERROR");
    expect(tables.conversations.length).toBe(0);

    // Admin trying to start thread for s1 with c2 teacher -> also 400 VALIDATION_ERROR
    who = { id: "u-admin", role: "admin" };
    const badWeb = await actions.findOrCreateConversationAction({
      studentId: "s1",
      type: "GUARDIAN_TEACHER",
      teacherUserId: "u-other-cls",
    });
    expect(badWeb.success).toBe(false);
    expect(badWeb.code).toBe("VALIDATION_ERROR");

    // 2. Eligible subject teacher (u-sub) for s1 succeeds (201)
    who = { id: "u-g1", role: "guardian", linked: ["s1"] };
    const okMob = await convRoute.POST(
      makeReq("/api/mobile/conversations", "POST", {
        student_id: "s1",
        type: "GUARDIAN_TEACHER",
        teacher_user_id: "u-sub",
      }),
    );
    expect(okMob.status).toBe(201);
    const createdConv = (await okMob.json()).data;

    // 3. Even if u-sub is later unassigned from c1, existing thread stays intact (returns 200 existing)!
    tables.teacher_subjects = tables.teacher_subjects.filter((r) => r.teacher_id !== "t-sub");
    const existingMob = await convRoute.POST(
      makeReq("/api/mobile/conversations", "POST", {
        student_id: "s1",
        type: "GUARDIAN_TEACHER",
        teacher_user_id: "u-sub",
      }),
    );
    expect(existingMob.status).toBe(200);
    const existingBody = await existingMob.json();
    expect(existingBody.meta.created).toBe(false);
    expect(existingBody.data.id).toBe(createdConv.id);
  });

  it("sidebar communication group, menuCatalog, and PAGE_HELP_MAP include অভিভাবক বার্তা (/dashboard/communication/messages)", async () => {
    const { INITIAL_NAV_BLOCKS } = await import("@/components/mode/defaultNavData");
    const { ALL_BASIC_TILES } = await import("@/components/mode/menuCatalog");
    const { PAGE_HELP_MAP } = await import("@/lib/ai/page-help");

    const commGroup = INITIAL_NAV_BLOCKS.find(
      (b) => b.kind === "group" && b.id === "communication",
    );
    expect(commGroup).toBeDefined();
    if (commGroup && commGroup.kind === "group") {
      const msgItem = commGroup.items.find(
        (i) => i.href === "/dashboard/communication/messages",
      );
      expect(msgItem).toBeDefined();
      expect(msgItem?.name).toBe("অভিভাবক বার্তা");
      expect(msgItem?.iconName).toBe("MessageSquare");
      expect(msgItem?.permission).toBe("notification.view");
      expect(msgItem?.roles).toEqual([
        "super_admin",
        "muhtamim",
        "naib_muhtamim",
        "admin",
        "office_staff",
        "teacher",
      ]);
    }

    const catalogItem = ALL_BASIC_TILES.find(
      (m) => m.href === "/dashboard/communication/messages",
    );
    expect(catalogItem).toBeDefined();
    expect(catalogItem?.title).toBe("অভিভাবক বার্তা");

    expect(PAGE_HELP_MAP["/dashboard/communication/messages"]).toBeDefined();
  }, 15000);
});
