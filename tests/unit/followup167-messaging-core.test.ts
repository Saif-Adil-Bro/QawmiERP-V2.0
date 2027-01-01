import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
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
let notifications: Array<{ event: string; payload: any }>;
let simulateMissingMessagingTables = false;
let autoSeq = 0;

function nextId(prefix: string) {
  autoSeq += 1;
  return `${prefix}-${String(autoSeq).padStart(4, "0")}`;
}

const MESSAGING_TABLES = new Set([
  "conversations",
  "conversation_participants",
  "messages",
]);

function makeDb() {
  return {
    from(name: string) {
      const filters: Array<(r: any) => boolean> = [];
      let one = false;
      let pendingInsert: any = null;
      let pendingUpdate: Record<string, any> | null = null;
      let limitCount: number | null = null;

      const exec = () => {
        if (simulateMissingMessagingTables && MESSAGING_TABLES.has(name)) {
          return {
            data: null,
            error: {
              code: "42P01",
              message: `relation "public.${name}" does not exist`,
            },
          };
        }
        tables[name] ??= [];

        if (pendingInsert !== null) {
          const rowsToInsert = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
          const inserted: any[] = [];
          for (const raw of rowsToInsert) {
            // Enforce SQL unique constraints in-memory
            if (name === "conversations") {
              const dup = tables[name].find(
                (r) =>
                  String(r.madrasa_id) === String(raw.madrasa_id) &&
                  String(r.thread_key) === String(raw.thread_key),
              );
              if (dup) {
                return {
                  data: null,
                  error: { code: "23505", message: "duplicate key value violates unique constraint conversations_madrasa_id_thread_key_key" },
                };
              }
            }
            if (name === "conversation_participants") {
              const dup = tables[name].find(
                (r) =>
                  String(r.conversation_id) === String(raw.conversation_id) &&
                  String(r.user_id) === String(raw.user_id),
              );
              if (dup) {
                return {
                  data: null,
                  error: { code: "23505", message: "duplicate key value violates unique constraint conversation_participants_conversation_id_user_id_key" },
                };
              }
            }
            if (name === "messages" && raw.client_message_id != null) {
              const dup = tables[name].find(
                (r) =>
                  String(r.sender_id) === String(raw.sender_id) &&
                  r.client_message_id != null &&
                  String(r.client_message_id) === String(raw.client_message_id),
              );
              if (dup) {
                return {
                  data: null,
                  error: { code: "23505", message: "duplicate key value violates unique constraint messages_sender_client_message_unique" },
                };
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
        is: (k: string, v: any) => (
          filters.push((r) => (v === null ? r?.[k] == null : r?.[k] === v)),
          chain
        ),
        order: () => chain,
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
  saveMadrasaMetadata: async (madrasaId: string, nextMeta: Record<string, any>) => {
    metaByTenant[madrasaId] = JSON.parse(JSON.stringify(nextMeta));
    return true;
  },
  patchMadrasaMetadata: async () => true,
}));

vi.mock("@/lib/madrasa-store", () => ({
  readJsonStore: async (madrasaId: string) =>
    JSON.parse(JSON.stringify(metaByTenant[madrasaId] || {})),
  writeJsonStore: async (madrasaId: string, _k: string, nextMeta: Record<string, any>) => {
    metaByTenant[madrasaId] = JSON.parse(JSON.stringify(nextMeta));
    return true;
  },
}));

vi.mock("@/lib/audit-log", () => ({
  isMissingTableError: (err: any) => {
    const code = String(err?.code || "");
    const msg = String(err?.message || "").toLowerCase();
    return code === "42P01" || code === "PGRST205" || msg.includes("does not exist");
  },
  logAuditEvent: async () => ({ success: true }),
}));

vi.mock("@/lib/notifications/orchestrator", () => ({
  dispatchNotification: async (event: string, payload: any) => {
    notifications.push({ event, payload });
    return { ok: true, status: "SENT", attemptedChannels: [], renderedBody: payload.body || "" };
  },
}));

vi.mock("@/lib/step-up-auth", () => ({
  STEP_UP_HEADER_NAME: "x-step-up-token",
  verifyStepUpToken: async () => ({ valid: false, reason: "missing" }),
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
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return new NextRequest(`http://localhost:3000${urlPath}`, init);
}

function seed() {
  autoSeq = 0;
  simulateMissingMessagingTables = false;
  notifications = [];
  tables = {
    users: [
      { id: "u-g1", madrasa_id: TENANT_A, role: "guardian", student_id: "s1", full_name: "অভিভাবক এক", phone: "01711111111", email: "g1@a.edu" },
      { id: "u-g2", madrasa_id: TENANT_A, role: "guardian", student_id: "s2", full_name: "অভিভাবক দুই", phone: "01722222222", email: "g2@a.edu" },
      { id: "u-t1", madrasa_id: TENANT_A, role: "teacher", teacher_id: "t1", full_name: "উস্তাদ করিম", phone: "01733333333", email: "t1@a.edu" },
      { id: "u-t2", madrasa_id: TENANT_A, role: "teacher", teacher_id: "t2", full_name: "উস্তাদ রহিম", phone: "01744444444", email: "t2@a.edu" },
      { id: "u-t3", madrasa_id: TENANT_A, role: "teacher", teacher_id: "t3", full_name: "উস্তাদ ইন-চার্জ", phone: "01755555555", email: "t3@a.edu" },
      { id: "u-a1", madrasa_id: TENANT_A, role: "admin", full_name: "মুহতামিম সাহেব", phone: "01766666666", email: "admin@a.edu" },
      { id: "u-off", madrasa_id: TENANT_A, role: "office_staff", full_name: "অফিস স্টাফ", phone: "01777777777", email: "office@a.edu" },
      { id: "u-acc", madrasa_id: TENANT_A, role: "accountant", full_name: "হিসাবরক্ষক", phone: "01788888888", email: "acc@a.edu" },
      { id: "u-b-admin", madrasa_id: TENANT_B, role: "admin", full_name: "অন্য মাদরাসা অ্যাডমিন", phone: "01600000001", email: "admin@b.edu" },
      { id: "u-b-t1", madrasa_id: TENANT_B, role: "teacher", teacher_id: "tb1", full_name: "অন্য মাদরাসা শিক্ষক", phone: "01600000002", email: "t1@b.edu" },
      { id: "u-b-g1", madrasa_id: TENANT_B, role: "guardian", student_id: "sb1", full_name: "অন্য মাদরাসা অভিভাবক", phone: "01600000003", email: "g1@b.edu" },
    ],
    teachers: [
      { id: "t1", madrasa_id: TENANT_A, user_id: "u-t1", first_name: "উস্তাদ", last_name: "করিম" },
      { id: "t2", madrasa_id: TENANT_A, user_id: "u-t2", first_name: "উস্তাদ", last_name: "রহিম" },
      { id: "t3", madrasa_id: TENANT_A, user_id: "u-t3", first_name: "উস্তাদ", last_name: "ইন-চার্জ" },
      { id: "tb1", madrasa_id: TENANT_B, user_id: "u-b-t1", first_name: "অন্য", last_name: "শিক্ষক" },
    ],
    classes: [
      { id: "c1", madrasa_id: TENANT_A, name: "হিফজ বিভাগ", class_teacher_id: "t1" },
      { id: "c2", madrasa_id: TENANT_A, name: "কিতাব বিভাগ", class_teacher_id: "t2" },
      { id: "c3", madrasa_id: TENANT_A, name: "নূরানী বিভাগ", in_charge_teacher_id: "t3" },
      { id: "cb1", madrasa_id: TENANT_B, name: "অন্য জামাত", class_teacher_id: "tb1" },
    ],
    teacher_subjects: [],
    students: [
      { id: "s1", madrasa_id: TENANT_A, class_id: "c1", first_name: "আহমদ", last_name: "হোসাইন", roll_number: "1", parent_phone: "01711111111", classes: { id: "c1", name: "হিফজ বিভাগ" } },
      { id: "s2", madrasa_id: TENANT_A, class_id: "c2", first_name: "বকর", last_name: "আলী", roll_number: "2", parent_phone: "01722222222", classes: { id: "c2", name: "কিতাব বিভাগ" } },
      { id: "s3", madrasa_id: TENANT_A, class_id: "c3", first_name: "কাসেম", last_name: "উদ্দিন", roll_number: "3", parent_phone: "01733333333", classes: { id: "c3", name: "নূরানী বিভাগ" } },
      { id: "sb1", madrasa_id: TENANT_B, class_id: "cb1", first_name: "অন্য", last_name: "ছাত্র", roll_number: "9", parent_phone: "01600000003", classes: { id: "cb1", name: "অন্য জামাত" } },
    ],
    conversations: [],
    conversation_participants: [],
    messages: [],
  };

  metaByTenant = {
    [TENANT_A]: {
      authorized_pickups: {
        s1: [
          {
            id: "ap-1",
            name: "আব্দুর রহমান",
            relation: "পিতা",
            phone: "01711223344",
            isPrimaryEmergency: true,
          },
        ],
      },
      gate_passes: [],
    },
    [TENANT_B]: { authorized_pickups: {}, gate_passes: [] },
  };
}

describe("FOLLOWUP167 — Messaging Core (Batch 25A) & Gate-Pass pickup_person 4xx", () => {
  beforeEach(() => {
    seed();
  });

  it("SQL migration defines all 3 tables, idempotency unique key, tenant+participant RLS, and server-only writes", () => {
    const sqlPath = path.join(process.cwd(), "supabase_followup167_messaging_core_migration.sql");
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.conversations");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.conversation_participants");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.messages");
    expect(sql).toContain("UNIQUE (sender_id, client_message_id)");
    expect(sql).toContain("UNIQUE (madrasa_id, thread_key)");
    expect(sql).toContain("ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("ALTER TABLE public.conversation_participants ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("REVOKE ALL ON TABLE public.messages FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("GRANT SELECT ON TABLE public.messages TO authenticated");
    expect(sql).toContain("GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.messages TO service_role");
    expect(sql).toContain("is_conversation_participant");
    expect(sql).not.toMatch(/GRANT.*(INSERT|UPDATE|DELETE).*TO authenticated/i);
  });

  it("find-or-create prevents duplicates, server-derives identity, and enforces guardian/teacher/admin/cross-tenant/explicit-denial guards", async () => {
    const convRoute = await import("@/app/api/mobile/conversations/route");
    const msgRoute = await import("@/app/api/mobile/conversations/[id]/messages/route");
    const readRoute = await import("@/app/api/mobile/conversations/[id]/read/route");

    // 1. Guardian creates GUARDIAN_TEACHER thread for linked child s1 -> 201
    who = { id: "u-g1", role: "guardian", linked: ["s1"], fullName: "অভিভাবক এক" };
    const createdRes = await convRoute.POST(
      makeReq("/api/mobile/conversations", "POST", {
        student_id: "s1",
        type: "GUARDIAN_TEACHER",
        teacher_user_id: "u-t1",
        subject: "হিফজ অগ্রগতি",
        sender_id: "SPOOFED",
        madrasa_id: TENANT_B,
      }),
    );
    expect(createdRes.status).toBe(201);
    const createdBody = await createdRes.json();
    expect(createdBody.meta.created).toBe(true);
    const convId = createdBody.data.id;
    expect(createdBody.data.madrasa_id).toBe(TENANT_A);
    expect(createdBody.data.student_id).toBe("s1");
    expect(createdBody.data.teacher_user_id).toBe("u-t1");

    // Calling find-or-create again returns existing thread (200, no duplicate)
    const dupRes = await convRoute.POST(
      makeReq("/api/mobile/conversations", "POST", {
        student_id: "s1",
        type: "GUARDIAN_TEACHER",
        teacher_user_id: "u-t1",
      }),
    );
    expect(dupRes.status).toBe(200);
    const dupBody = await dupRes.json();
    expect(dupBody.meta.created).toBe(false);
    expect(dupBody.data.id).toBe(convId);
    expect(tables.conversations.filter((c) => c.student_id === "s1").length).toBe(1);

    // 2. Unlinked guardian (u-g2 linked only to s2) CANNOT create, list-filter, read, send, or mark-read s1's thread
    who = { id: "u-g2", role: "guardian", linked: ["s2"], fullName: "অভিভাবক দুই" };
    expect(
      (
        await convRoute.POST(
          makeReq("/api/mobile/conversations", "POST", {
            student_id: "s1",
            type: "GUARDIAN_OFFICE",
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (await convRoute.GET(makeReq("/api/mobile/conversations?student_id=s1"))).status,
    ).toBe(403);
    expect(
      (await msgRoute.GET(makeReq(`/api/mobile/conversations/${convId}/messages`), { params: Promise.resolve({ id: convId }) })).status,
    ).toBe(403);
    expect(
      (
        await msgRoute.POST(
          makeReq(`/api/mobile/conversations/${convId}/messages`, "POST", { body: "হ্যালো" }),
          { params: Promise.resolve({ id: convId }) },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await readRoute.POST(
          makeReq(`/api/mobile/conversations/${convId}/read`, "POST", {}),
          { params: Promise.resolve({ id: convId }) },
        )
      ).status,
    ).toBe(403);

    // 3. Other-class teacher (u-t2 assigned only to c2) DENIED for s1 (in c1)
    who = { id: "u-t2", role: "teacher", classes: ["c2"], fullName: "উস্তাদ রহিম" };
    expect(
      (
        await convRoute.POST(
          makeReq("/api/mobile/conversations", "POST", {
            student_id: "s1",
            type: "GUARDIAN_TEACHER",
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (await msgRoute.GET(makeReq(`/api/mobile/conversations/${convId}/messages`), { params: Promise.resolve({ id: convId }) })).status,
    ).toBe(403);
    expect(
      (
        await msgRoute.POST(
          makeReq(`/api/mobile/conversations/${convId}/messages`, "POST", { body: "অন্য জামাত" }),
          { params: Promise.resolve({ id: convId }) },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await readRoute.POST(
          makeReq(`/api/mobile/conversations/${convId}/read`, "POST", {}),
          { params: Promise.resolve({ id: convId }) },
        )
      ).status,
    ).toBe(403);

    // In-charge teacher (u-t3, in-charge of c3) CAN create GUARDIAN_TEACHER for s3, and teacher_user_id is server-derived!
    who = { id: "u-t3", role: "teacher", classes: ["c3"], fullName: "উস্তাদ ইন-চার্জ" };
    const inChargeRes = await convRoute.POST(
      makeReq("/api/mobile/conversations", "POST", {
        student_id: "s3",
        type: "GUARDIAN_TEACHER",
        teacher_user_id: "u-t1", // spoofed — must be ignored and set to u-t3
      }),
    );
    expect(inChargeRes.status).toBe(201);
    expect((await inChargeRes.json()).data.teacher_user_id).toBe("u-t3");

    // Teacher CANNOT open GUARDIAN_OFFICE thread
    expect(
      (
        await convRoute.POST(
          makeReq("/api/mobile/conversations", "POST", {
            student_id: "s3",
            type: "GUARDIAN_OFFICE",
          }),
        )
      ).status,
    ).toBe(403);

    // 4. Cross-tenant admin (TENANT_B) CANNOT access TENANT_A student or conversation
    who = { id: "u-b-admin", madrasaId: TENANT_B, role: "admin", fullName: "অন্য অ্যাডমিন" };
    expect(
      (
        await convRoute.POST(
          makeReq("/api/mobile/conversations", "POST", {
            student_id: "s1",
            type: "GUARDIAN_OFFICE",
          }),
        )
      ).status,
    ).toBe(404);
    expect(
      (await msgRoute.GET(makeReq(`/api/mobile/conversations/${convId}/messages`), { params: Promise.resolve({ id: convId }) })).status,
    ).toBe(404);
    expect(
      (
        await msgRoute.POST(
          makeReq(`/api/mobile/conversations/${convId}/messages`, "POST", { body: "ক্রস-টেন্যান্ট" }),
          { params: Promise.resolve({ id: convId }) },
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await readRoute.POST(
          makeReq(`/api/mobile/conversations/${convId}/read`, "POST", {}),
          { params: Promise.resolve({ id: convId }) },
        )
      ).status,
    ).toBe(404);
    // Cross-tenant teacher target when guardian in TENANT_A tries to open thread with TENANT_B teacher -> 404
    who = { id: "u-g1", role: "guardian", linked: ["s1"] };
    expect(
      (
        await convRoute.POST(
          makeReq("/api/mobile/conversations", "POST", {
            student_id: "s1",
            type: "GUARDIAN_TEACHER",
            teacher_user_id: "u-b-t1",
          }),
        )
      ).status,
    ).toBe(404);

    // 5. Unrelated staff role (accountant) denied; explicit denial wins even for admin!
    who = { id: "u-acc", role: "accountant" };
    expect((await convRoute.GET(makeReq("/api/mobile/conversations"))).status).toBe(403);

    who = { id: "u-a1", role: "admin", denied: ["communication.send"] };
    expect(
      (
        await msgRoute.POST(
          makeReq(`/api/mobile/conversations/${convId}/messages`, "POST", { body: "ব্লকড" }),
          { params: Promise.resolve({ id: convId }) },
        )
      ).status,
    ).toBe(403);
    who = { id: "u-a1", role: "admin", denied: ["messaging.access"] };
    expect((await convRoute.GET(makeReq("/api/mobile/conversations"))).status).toBe(403);
  });

  it("duplicate client_message_id is idempotent, dispatches notification once without notifying sender or leaking OTP", async () => {
    const convRoute = await import("@/app/api/mobile/conversations/route");
    const msgRoute = await import("@/app/api/mobile/conversations/[id]/messages/route");

    who = { id: "u-g1", role: "guardian", linked: ["s1"], fullName: "অভিভাবক এক" };
    const cRes = await convRoute.POST(
      makeReq("/api/mobile/conversations", "POST", {
        student_id: "s1",
        type: "GUARDIAN_TEACHER",
        teacher_user_id: "u-t1",
      }),
    );
    const convId = (await cRes.json()).data.id;

    // First send -> 201
    const first = await msgRoute.POST(
      makeReq(`/api/mobile/conversations/${convId}/messages`, "POST", {
        body: "আসসালামু আলাইকুম উস্তাদ, আহমদের সবক কেমন চলছে?",
        client_message_id: "client-uuid-001",
        sender_id: "SPOOFED_USER",
      }),
      { params: Promise.resolve({ id: convId }) },
    );
    expect(first.status).toBe(201);
    const firstBody = await first.json();
    expect(firstBody.meta.idempotent).toBe(false);
    expect(firstBody.data.sender_id).toBe("u-g1");
    expect(notifications.length).toBe(1);
    expect(notifications[0].event).toBe("messaging.new_message");
    expect(notifications[0].payload.recipientUserId).toBe("u-t1"); // NOT sender u-g1
    expect(notifications[0].payload.channels).toBeUndefined(); // respects per-madrasa channel settings
    expect(notifications[0].payload.confidential).toBe(false);

    // Retry with same client_message_id -> 200 idempotent, NO duplicate DB row, NO duplicate notification
    const retry = await msgRoute.POST(
      makeReq(`/api/mobile/conversations/${convId}/messages`, "POST", {
        body: "আসসালামু আলাইকুম উস্তাদ, আহমদের সবক কেমন চলছে?",
        client_message_id: "client-uuid-001",
      }),
      { params: Promise.resolve({ id: convId }) },
    );
    expect(retry.status).toBe(200);
    const retryBody = await retry.json();
    expect(retryBody.meta.idempotent).toBe(true);
    expect(retryBody.data.id).toBe(firstBody.data.id);
    expect(tables.messages.length).toBe(1);
    expect(notifications.length).toBe(1);

    // Reusing same client_message_id on a DIFFERENT conversation -> 409 CONFLICT
    const officeConvRes = await convRoute.POST(
      makeReq("/api/mobile/conversations", "POST", {
        student_id: "s1",
        type: "GUARDIAN_OFFICE",
      }),
    );
    const officeConvId = (await officeConvRes.json()).data.id;
    const conflict = await msgRoute.POST(
      makeReq(`/api/mobile/conversations/${officeConvId}/messages`, "POST", {
        body: "ভিন্ন থ্রেড",
        client_message_id: "client-uuid-001",
      }),
      { params: Promise.resolve({ id: officeConvId }) },
    );
    expect(conflict.status).toBe(409);

    // Sensitive/OTP-like text must NEVER leak raw code into notification body
    notifications = [];
    const otpMsg = await msgRoute.POST(
      makeReq(`/api/mobile/conversations/${convId}/messages`, "POST", {
        body: "আমার OTP 482910 দয়া করে যাচাই করুন",
        client_message_id: "client-uuid-002",
      }),
      { params: Promise.resolve({ id: convId }) },
    );
    expect(otpMsg.status).toBe(201);
    expect(notifications.length).toBe(1);
    expect(notifications[0].payload.body).not.toContain("482910");
    expect(notifications[0].payload.body).not.toContain("OTP");

    // Unsafe attachment_url rejected with 400
    const badAttach = await msgRoute.POST(
      makeReq(`/api/mobile/conversations/${convId}/messages`, "POST", {
        body: "ফাইল",
        attachment_url: "javascript:alert(1)",
      }),
      { params: Promise.resolve({ id: convId }) },
    );
    expect(badAttach.status).toBe(400);
  });

  it("unread pointer + mark-read (partial, full, monotonic) + cursor pagination work cleanly", async () => {
    const convRoute = await import("@/app/api/mobile/conversations/route");
    const msgRoute = await import("@/app/api/mobile/conversations/[id]/messages/route");
    const readRoute = await import("@/app/api/mobile/conversations/[id]/read/route");

    who = { id: "u-g1", role: "guardian", linked: ["s1"], fullName: "অভিভাবক এক" };
    const cRes = await convRoute.POST(
      makeReq("/api/mobile/conversations", "POST", {
        student_id: "s1",
        type: "GUARDIAN_TEACHER",
        teacher_user_id: "u-t1",
      }),
    );
    const convId = (await cRes.json()).data.id;

    // Guardian sends 3 messages with distinct timestamps
    const m1 = (
      await (
        await msgRoute.POST(
          makeReq(`/api/mobile/conversations/${convId}/messages`, "POST", {
            body: "প্রথম বার্তা",
            client_message_id: "m-1",
          }),
          { params: Promise.resolve({ id: convId }) },
        )
      ).json()
    ).data;
    tables.messages[0].created_at = "2026-12-25T10:00:01.000Z";

    const m2 = (
      await (
        await msgRoute.POST(
          makeReq(`/api/mobile/conversations/${convId}/messages`, "POST", {
            body: "দ্বিতীয় বার্তা",
            client_message_id: "m-2",
          }),
          { params: Promise.resolve({ id: convId }) },
        )
      ).json()
    ).data;
    tables.messages[1].created_at = "2026-12-25T10:00:02.000Z";

    const m3 = (
      await (
        await msgRoute.POST(
          makeReq(`/api/mobile/conversations/${convId}/messages`, "POST", {
            body: "তৃতীয় বার্তা",
            client_message_id: "m-3",
          }),
          { params: Promise.resolve({ id: convId }) },
        )
      ).json()
    ).data;
    tables.messages[2].created_at = "2026-12-25T10:00:03.000Z";

    // Guardian sees 0 unread (own messages never count as unread)
    const gList = await (await convRoute.GET(makeReq("/api/mobile/conversations"))).json();
    expect(gList.meta.totalUnread).toBe(0);
    expect(gList.data[0].unread_count).toBe(0);

    // Teacher sees 3 unread
    who = { id: "u-t1", role: "teacher", classes: ["c1"], fullName: "উস্তাদ করিম" };
    const tList1 = await (await convRoute.GET(makeReq("/api/mobile/conversations"))).json();
    expect(tList1.meta.totalUnread).toBe(3);
    expect(tList1.data[0].unread_count).toBe(3);

    // Partial mark-read up to m1 -> 2 unread left
    const readPartial = await readRoute.POST(
      makeReq(`/api/mobile/conversations/${convId}/read`, "POST", {
        last_read_message_id: m1.id,
      }),
      { params: Promise.resolve({ id: convId }) },
    );
    expect(readPartial.status).toBe(200);
    const partialBody = await readPartial.json();
    expect(partialBody.data.last_read_message_id).toBe(m1.id);
    expect(partialBody.data.unread_count).toBe(2);

    // Full mark-read (omitting message id defaults to latest m3) -> 0 unread
    const readAll = await readRoute.POST(
      makeReq(`/api/mobile/conversations/${convId}/read`, "POST", {}),
      { params: Promise.resolve({ id: convId }) },
    );
    expect(readAll.status).toBe(200);
    const allBody = await readAll.json();
    expect(allBody.data.last_read_message_id).toBe(m3.id);
    expect(allBody.data.unread_count).toBe(0);

    // Monotonicity: trying to move pointer backwards to m1 keeps m3 & unread 0
    const readBackward = await readRoute.POST(
      makeReq(`/api/mobile/conversations/${convId}/read`, "POST", {
        last_read_message_id: m1.id,
      }),
      { params: Promise.resolve({ id: convId }) },
    );
    const backwardBody = await readBackward.json();
    expect(backwardBody.data.last_read_message_id).toBe(m3.id);
    expect(backwardBody.data.unread_count).toBe(0);

    // Cursor pagination on messages (limit=2 -> [m3, m2], then nextCursor -> [m1])
    const page1 = await (
      await msgRoute.GET(
        makeReq(`/api/mobile/conversations/${convId}/messages?limit=2`),
        { params: Promise.resolve({ id: convId }) },
      )
    ).json();
    expect(page1.data.map((m: any) => m.id)).toEqual([m3.id, m2.id]);
    expect(page1.meta.hasMore).toBe(true);
    expect(typeof page1.meta.nextCursor).toBe("string");

    const page2 = await (
      await msgRoute.GET(
        makeReq(`/api/mobile/conversations/${convId}/messages?limit=2&cursor=${encodeURIComponent(page1.meta.nextCursor)}`),
        { params: Promise.resolve({ id: convId }) },
      )
    ).json();
    expect(page2.data.map((m: any) => m.id)).toEqual([m1.id]);
    expect(page2.meta.hasMore).toBe(false);
    expect(page2.meta.nextCursor).toBeNull();

    // Invalid cursor -> 400 INVALID_CURSOR
    const badCursor = await msgRoute.GET(
      makeReq(`/api/mobile/conversations/${convId}/messages?cursor=not-valid-base64`),
      { params: Promise.resolve({ id: convId }) },
    );
    expect(badCursor.status).toBe(400);
    expect((await badCursor.json()).code).toBe("INVALID_CURSOR");
  });

  it("web server actions in parent-communication enforce identical scope and fail soft before SQL migration", async () => {
    const actions = await import("@/app/actions/parent-communication");

    // 1. Fail-soft when tables are not yet migrated
    simulateMissingMessagingTables = true;
    who = { id: "u-g1", role: "guardian", linked: ["s1"], fullName: "অভিভাবক এক" };
    const preMigList = await actions.listMessagingConversationsAction();
    expect(preMigList.success).toBe(true);
    expect(preMigList.items).toEqual([]);
    expect(preMigList.migrationPending).toBe(true);

    const preMigUnread = await actions.getMessagingUnreadSummaryAction();
    expect(preMigUnread.success).toBe(true);
    expect(preMigUnread.totalUnread).toBe(0);
    expect(preMigUnread.migrationPending).toBe(true);

    const preMigCreate = await actions.findOrCreateConversationAction({
      studentId: "s1",
      type: "GUARDIAN_OFFICE",
    });
    expect(preMigCreate.success).toBe(false);
    expect(preMigCreate.code).toBe("MIGRATION_PENDING");

    // 2. Normal flow after migration
    simulateMissingMessagingTables = false;
    const opened = await actions.findOrCreateConversationAction({
      studentId: "s1",
      type: "GUARDIAN_OFFICE",
      subject: "ফি সংক্রান্ত",
    });
    expect(opened.success).toBe(true);
    expect(opened.created).toBe(true);
    const cid = opened.conversation!.id;

    const sent = await actions.sendConversationMessageAction({
      conversationId: cid,
      body: "আগামীকাল অফিসে আসবো ইনশাআল্লাহ",
      clientMessageId: "web-msg-1",
    });
    expect(sent.success).toBe(true);

    // Dashboard admin sees unread = 1, replies, and marks read
    who = { id: "u-a1", role: "admin", fullName: "মুহতামিম সাহেব" };
    const summary = await actions.getMessagingUnreadSummaryAction();
    expect(summary.success).toBe(true);
    expect(summary.totalUnread).toBe(1);
    expect(summary.byConversation[cid]).toBe(1);

    const marked = await actions.markConversationReadAction(cid);
    expect(marked.success).toBe(true);
    expect(marked.unread_count).toBe(0);

    // Unlinked guardian denied on web action too
    who = { id: "u-g2", role: "guardian", linked: ["s2"] };
    const denied = await actions.listConversationMessagesAction(cid);
    expect(denied.success).toBe(false);
    expect(denied.code).toBe("FORBIDDEN");
  });

  it("gate-pass generate with raw or malformed pickup_person object returns 4xx (never 500)", async () => {
    const gateRoute = await import("@/app/api/mobile/gate-passes/route");
    who = { id: "u-a1", role: "admin", fullName: "অ্যাডমিন সাহেব" };

    // 1. Raw unauthorized pickup_person object without override -> 403 (4xx)
    const rawUnauth = await gateRoute.POST(
      makeReq("/api/mobile/gate-passes", "POST", {
        student_id: "s1",
        pickup_person: { name: "অজানা ব্যক্তি", relation: "প্রতিবেশী", phone: "01699887766" },
      }),
    );
    expect(rawUnauth.status).toBe(403);
    expect((await rawUnauth.json()).code).toBe("UNAUTHORIZED_PICKUP");

    // 2. Raw pickup_person object with nested object / broken toString -> 400 (previously threw TypeError 500!)
    const nestedObj = await gateRoute.POST(
      makeReq("/api/mobile/gate-passes", "POST", {
        student_id: "s1",
        pickup_person: {
          name: { toString: "not-a-function" },
          relation: "পিতা",
          phone: "01711223344",
        },
      }),
    );
    expect(nestedObj.status).toBe(400);
    expect((await nestedObj.json()).code).toBe("VALIDATION_ERROR");

    // 3. Raw pickup_person with non-string primitive / array fields -> 400
    const nonStringFields = await gateRoute.POST(
      makeReq("/api/mobile/gate-passes", "POST", {
        student_id: "s1",
        pickup_person: { name: 12345, relation: ["পিতা"], phone: true },
      }),
    );
    expect(nonStringFields.status).toBe(400);
    expect((await nonStringFields.json()).code).toBe("VALIDATION_ERROR");

    // 4. Raw pickup_person as non-object (string / array) -> 400
    const nonObjectPickup = await gateRoute.POST(
      makeReq("/api/mobile/gate-passes", "POST", {
        student_id: "s1",
        pickup_person: "আব্দুর রহমান",
      }),
    );
    expect(nonObjectPickup.status).toBe(400);
    expect((await nonObjectPickup.json()).code).toBe("VALIDATION_ERROR");

    // 5. Raw pickup_person missing required fields -> 400
    const partialPickup = await gateRoute.POST(
      makeReq("/api/mobile/gate-passes", "POST", {
        student_id: "s1",
        pickup_person: { name: "শুধু নাম" },
      }),
    );
    expect(partialPickup.status).toBe(400);
    expect((await partialPickup.json()).code).toBe("VALIDATION_ERROR");

    // 6. Malformed student_id / override objects -> 400 (never 500)
    const badStudentId = await gateRoute.POST(
      makeReq("/api/mobile/gate-passes", "POST", {
        student_id: { toString: "broken" },
        pickup_person: { name: "আব্দুর রহমান", relation: "পিতা", phone: "01711223344" },
      }),
    );
    expect(badStudentId.status).toBe(400);

    const badOverride = await gateRoute.POST(
      makeReq("/api/mobile/gate-passes", "POST", {
        student_id: "s1",
        pickup_person: { name: "অজানা ব্যক্তি", relation: "প্রতিবেশী", phone: "01699887766" },
        override: true,
      }),
    );
    expect(badOverride.status).toBe(400);
  });

  it("conversation type contract: exact/alias/case accepted, missing type inferred, invalid type rejected, guards unchanged", async () => {
    const convRoute = await import("@/app/api/mobile/conversations/route");
    who = { id: "u-g1", role: "guardian", linked: ["s1"], fullName: "অভিভাবক এক" };

    // Missing type + chosen teacher -> GUARDIAN_TEACHER (the APK bug:
    // no type was sent and guardian messaging was rejected outright)
    const inferredTeacher = await convRoute.POST(
      makeReq("/api/mobile/conversations", "POST", {
        student_id: "s1",
        teacher_user_id: "u-t1",
      }),
    );
    expect(inferredTeacher.status).toBe(201);
    expect((await inferredTeacher.json()).data.type).toBe("GUARDIAN_TEACHER");

    // Missing type + no teacher -> GUARDIAN_OFFICE
    const inferredOffice = await convRoute.POST(
      makeReq("/api/mobile/conversations", "POST", { student_id: "s1" }),
    );
    expect(inferredOffice.status).toBe(201);
    expect((await inferredOffice.json()).data.type).toBe("GUARDIAN_OFFICE");

    // Case/separator/alias variants resolve to the same threads (200)
    for (const type of ["guardian_teacher", "Guardian-Teacher", "TEACHER"]) {
      const res = await convRoute.POST(
        makeReq("/api/mobile/conversations", "POST", {
          student_id: "s1",
          type,
          teacher_user_id: "u-t1",
        }),
      );
      expect(res.status).toBe(200);
    }
    const aliasKey = await convRoute.POST(
      makeReq("/api/mobile/conversations", "POST", {
        student_id: "s1",
        conversation_type: "office",
      }),
    );
    expect(aliasKey.status).toBe(200);
    expect(tables.conversations.filter((c) => c.student_id === "s1").length).toBe(2);

    // Explicit invalid type is still rejected
    const invalid = await convRoute.POST(
      makeReq("/api/mobile/conversations", "POST", {
        student_id: "s1",
        type: "GUARDIAN_ADMIN",
        teacher_user_id: "u-t1",
      }),
    );
    expect(invalid.status).toBe(400);

    // Inference does not widen access: unlinked child still forbidden,
    // ineligible teacher (u-t2 teaches c2, child is in c1) still rejected
    const unlinked = await convRoute.POST(
      makeReq("/api/mobile/conversations", "POST", { student_id: "s2" }),
    );
    expect(unlinked.status).toBe(403);
    const ineligible = await convRoute.POST(
      makeReq("/api/mobile/conversations", "POST", {
        student_id: "s1",
        teacher_user_id: "u-t2",
      }),
    );
    expect(ineligible.status).toBe(400);

    // Thread list GET works unfiltered and with alias type filters
    const listAll = await convRoute.GET(makeReq("/api/mobile/conversations"));
    expect(listAll.status).toBe(200);
    expect((await listAll.json()).data.length).toBe(2);
    const listTeacher = await convRoute.GET(
      makeReq("/api/mobile/conversations?type=teacher"),
    );
    expect(listTeacher.status).toBe(200);
    const listTeacherBody = await listTeacher.json();
    expect(listTeacherBody.data.length).toBe(1);
    expect(listTeacherBody.data[0].type).toBe("GUARDIAN_TEACHER");
    const listBad = await convRoute.GET(
      makeReq("/api/mobile/conversations?type=GUARDIAN_ADMIN"),
    );
    expect(listBad.status).toBe(400);
  });
});
