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
let structuredSettings: Map<string, any>;
let auditLogs: any[];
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

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: async (madrasaId: string, ns: string, key: string) => {
    const k = `${madrasaId}:${ns}:${key}`;
    if (!structuredSettings.has(k)) {
      return { found: false, value: null, source: "sql" as const };
    }
    return {
      found: true,
      value: JSON.parse(JSON.stringify(structuredSettings.get(k))),
      source: "sql" as const,
    };
  },
  saveStructuredMadrasaSetting: async (
    madrasaId: string,
    ns: string,
    key: string,
    value: any,
  ) => {
    structuredSettings.set(`${madrasaId}:${ns}:${key}`, JSON.parse(JSON.stringify(value)));
    return { ok: true, storage: "sql" as const };
  },
}));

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
  getMadrasaMetadata: async () => ({}),
  saveMadrasaMetadata: async () => true,
  patchMadrasaMetadata: async () => true,
}));

vi.mock("@/lib/madrasa-store", () => ({
  readJsonStore: async () => ({}),
  writeJsonStore: async () => true,
}));

vi.mock("@/lib/audit-log", () => ({
  isMissingTableError: () => false,
  logAuditEvent: async (entry: any) => {
    auditLogs.push(entry);
    return { success: true };
  },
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
  structuredSettings = new Map();
  auditLogs = [];
  tables = {
    users: [
      { id: "u-admin", madrasa_id: TENANT_A, role: "admin", full_name: "মুহতামিম সাহেব", phone: "01700000001", email: "admin@a.edu" },
      { id: "u-off", madrasa_id: TENANT_A, role: "office_staff", full_name: "অফিস স্টাফ", phone: "01700000002", email: "off@a.edu" },
      { id: "u-t1", madrasa_id: TENANT_A, role: "teacher", teacher_id: "t1", full_name: "উস্তাদ করিম", phone: "01700000011", email: "t1@secret.edu" },
      { id: "u-t2", madrasa_id: TENANT_A, role: "teacher", teacher_id: "t2", full_name: "উস্তাদ রহিম", phone: "01700000012", email: "t2@secret.edu" },
      { id: "u-g1", madrasa_id: TENANT_A, role: "guardian", student_id: "s1", full_name: "অভিভাবক এক", phone: "01700000021", email: "g1@a.edu" },
      { id: "u-b-admin", madrasa_id: TENANT_B, role: "admin", full_name: "অন্য অ্যাডমিন", phone: "01600000001", email: "admin@b.edu" },
      { id: "u-b-t1", madrasa_id: TENANT_B, role: "teacher", teacher_id: "tb1", full_name: "অন্য উস্তাদ", phone: "01600000002", email: "t1@b.edu" },
      { id: "u-b-g1", madrasa_id: TENANT_B, role: "guardian", student_id: "sb1", full_name: "অন্য অভিভাবক", phone: "01600000003", email: "g1@b.edu" },
    ],
    teachers: [
      { id: "t1", madrasa_id: TENANT_A, user_id: "u-t1", first_name: "উস্তাদ", last_name: "করিম" },
      { id: "t2", madrasa_id: TENANT_A, user_id: "u-t2", first_name: "উস্তাদ", last_name: "রহিম" },
      { id: "tb1", madrasa_id: TENANT_B, user_id: "u-b-t1", first_name: "অন্য", last_name: "উস্তাদ" },
    ],
    classes: [
      { id: "c1", madrasa_id: TENANT_A, name: "হিফজ বিভাগ", class_teacher_id: "t1" },
      { id: "c2", madrasa_id: TENANT_A, name: "কিতাব বিভাগ", class_teacher_id: "t2" },
      { id: "cb1", madrasa_id: TENANT_B, name: "অন্য জামাত", class_teacher_id: "tb1" },
    ],
    teacher_subjects: [],
    students: [
      { id: "s1", madrasa_id: TENANT_A, class_id: "c1", first_name: "আহমদ", last_name: "হোসাইন", roll_number: "1", classes: { id: "c1", name: "হিফজ বিভাগ" } },
      { id: "s2", madrasa_id: TENANT_A, class_id: "c2", first_name: "বকর", last_name: "আলী", roll_number: "2", classes: { id: "c2", name: "কিতাব বিভাগ" } },
      { id: "sb1", madrasa_id: TENANT_B, class_id: "cb1", first_name: "অন্য", last_name: "ছাত্র", roll_number: "9", classes: { id: "cb1", name: "অন্য জামাত" } },
    ],
    conversations: [],
    conversation_participants: [],
    messages: [],
  };
}

describe("FOLLOWUP169 — Messaging Admin Access Control & Per-Portal UI Customization", () => {
  beforeEach(() => {
    seed();
  });

  it("only admin tier can read/save messaging access control; teacher/guardian/office_staff/denied-admin get PERMISSION_DENIED", async () => {
    const actions = await import("@/app/actions/parent-communication");

    for (const nonAdmin of [
      { id: "u-t1", role: "teacher", classes: ["c1"] },
      { id: "u-g1", role: "guardian", linked: ["s1"] },
      { id: "u-off", role: "office_staff" },
      { id: "u-admin", role: "admin", denied: ["communication.manage"] },
    ]) {
      who = nonAdmin;
      const getRes = await actions.getMessagingAccessControlAction();
      expect(getRes.success).toBe(false);
      expect(getRes.code).toBe("PERMISSION_DENIED");

      const saveRes = await actions.saveMessagingAccessControlAction({
        allowGuardianToTeacher: false,
      });
      expect(saveRes.success).toBe(false);
      expect(saveRes.code).toBe("PERMISSION_DENIED");
    }

    who = { id: "u-admin", role: "admin" };
    const overview = await actions.getMessagingAccessControlAction();
    expect(overview.success).toBe(true);
    expect(overview.classes.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(overview.teachers.map((t) => t.user_id).sort()).toEqual(["u-t1", "u-t2"]);
    // Overview never leaks phone or email
    expect(JSON.stringify(overview.teachers)).not.toContain("@secret.edu");
    expect(JSON.stringify(overview.teachers)).not.toContain("01700000011");
  }, 15000);

  it("CUSTOM and BLOCKED teacher rules are enforced across picker, mobile route, conversation creation, and message send; cross-tenant class IDs are stripped", async () => {
    const actions = await import("@/app/actions/parent-communication");
    const mobileTeachersRoute = await import("@/app/api/mobile/conversations/teachers/route");

    // Admin sets: u-t1 -> BLOCKED, u-t2 -> CUSTOM ["c1", "cb1" (cross-tenant, must be stripped!)]
    who = { id: "u-admin", role: "admin" };
    const saved = await actions.saveMessagingAccessControlAction({
      allowGuardianToTeacher: true,
      allowGuardianToOffice: true,
      allowTeacherInitiate: true,
      teacherRules: {
        "u-t1": { mode: "BLOCKED", classIds: [] },
        "u-t2": { mode: "CUSTOM", classIds: ["c1", "cb1"] },
        "u-b-t1": { mode: "CUSTOM", classIds: ["c1"] }, // cross-tenant user -> stripped
      },
    });
    expect(saved.success).toBe(true);
    expect(saved.config?.teacherRules["u-t2"]?.classIds).toEqual(["c1"]);
    expect(saved.config?.teacherRules["u-b-t1"]).toBeUndefined();
    expect(auditLogs.some((a) => a.action === "MESSAGING_ACCESS_CONTROL_UPDATED")).toBe(true);

    // 1. Guardian of s1 (c1): u-t1 (BLOCKED) is hidden; u-t2 (CUSTOM c1) appears!
    who = { id: "u-g1", role: "guardian", linked: ["s1"] };
    const pickerWeb = await actions.listEligibleTeachersForStudentAction("s1");
    expect(pickerWeb.success).toBe(true);
    expect(pickerWeb.teachers.map((t) => t.user_id)).toEqual(["u-t2"]);

    const pickerMob = await mobileTeachersRoute.GET(
      makeReq("/api/mobile/conversations/teachers?student_id=s1"),
    );
    expect(pickerMob.status).toBe(200);
    expect((await pickerMob.json()).data.map((t: any) => t.user_id)).toEqual(["u-t2"]);

    // Guardian CANNOT create thread with BLOCKED u-t1 -> 400 VALIDATION_ERROR
    const blockedTarget = await actions.findOrCreateConversationAction({
      studentId: "s1",
      type: "GUARDIAN_TEACHER",
      teacherUserId: "u-t1",
    });
    expect(blockedTarget.success).toBe(false);
    expect(blockedTarget.code).toBe("VALIDATION_ERROR");

    // 2. u-t2 (CUSTOM ["c1"]) CAN now initiate thread for s1 (c1), but is DENIED for s2 (c2)!
    who = { id: "u-t2", role: "teacher", classes: ["c2"] };
    const t2OnS1 = await actions.findOrCreateConversationAction({
      studentId: "s1",
      type: "GUARDIAN_TEACHER",
    });
    expect(t2OnS1.success).toBe(true);

    const t2OnS2 = await actions.findOrCreateConversationAction({
      studentId: "s2",
      type: "GUARDIAN_TEACHER",
    });
    expect(t2OnS2.success).toBe(false);
    expect(t2OnS2.code).toBe("CLASS_SCOPE_DENIED");

    // 3. BLOCKED u-t1 is denied on creating thread or sending message
    who = { id: "u-t1", role: "teacher", classes: ["c1"] };
    const t1BlockedCreate = await actions.findOrCreateConversationAction({
      studentId: "s1",
      type: "GUARDIAN_TEACHER",
    });
    expect(t1BlockedCreate.success).toBe(false);
    expect(t1BlockedCreate.code).toBe("CLASS_SCOPE_DENIED");

    const t1BlockedSend = await actions.sendConversationMessageAction({
      conversationId: t2OnS1.conversation!.id,
      body: "টেস্ট",
    });
    expect(t1BlockedSend.success).toBe(false);
    expect(t1BlockedSend.code).toBe("PERMISSION_DENIED");
  });

  it("global policies (allowGuardianToTeacher / allowTeacherInitiate) are enforced and tenant-isolated", async () => {
    const actions = await import("@/app/actions/parent-communication");

    who = { id: "u-admin", role: "admin" };
    await actions.saveMessagingAccessControlAction({
      allowGuardianToTeacher: false,
      allowGuardianToOffice: true,
      allowTeacherInitiate: false,
      teacherRules: {},
    });

    // TENANT_A guardian cannot open teacher thread, picker is empty, but office thread still works
    who = { id: "u-g1", role: "guardian", linked: ["s1"] };
    const picker = await actions.listEligibleTeachersForStudentAction("s1");
    expect(picker.success).toBe(true);
    expect(picker.teachers).toEqual([]);

    const g2t = await actions.findOrCreateConversationAction({
      studentId: "s1",
      type: "GUARDIAN_TEACHER",
      teacherUserId: "u-t1",
    });
    expect(g2t.success).toBe(false);
    expect(g2t.code).toBe("FORBIDDEN");

    const g2o = await actions.findOrCreateConversationAction({
      studentId: "s1",
      type: "GUARDIAN_OFFICE",
    });
    expect(g2o.success).toBe(true);

    // TENANT_A teacher cannot initiate new thread when allowTeacherInitiate=false
    who = { id: "u-t1", role: "teacher", classes: ["c1"] };
    const tInit = await actions.findOrCreateConversationAction({
      studentId: "s1",
      type: "GUARDIAN_TEACHER",
    });
    expect(tInit.success).toBe(false);
    expect(tInit.code).toBe("FORBIDDEN");

    // TENANT_B guardian is completely unaffected by TENANT_A settings!
    who = { id: "u-b-g1", madrasaId: TENANT_B, role: "guardian", linked: ["sb1"] };
    const tenantBPicker = await actions.listEligibleTeachersForStudentAction("sb1");
    expect(tenantBPicker.success).toBe(true);
    expect(tenantBPicker.teachers.map((t) => t.user_id)).toEqual(["u-b-t1"]);
  });

  it("each user (guardian, teacher, admin) saves & loads isolated personal UI preferences with safe normalization", async () => {
    const actions = await import("@/app/actions/parent-communication");

    // Guardian saves indigo + lg + compact + privacy preview off
    who = { id: "u-g1", role: "guardian", linked: ["s1"] };
    const gSave = await actions.saveMyMessagingUiPrefsAction({
      accentTheme: "indigo",
      fontSize: "lg",
      density: "compact",
      bubbleStyle: "minimal",
      enterToSend: false,
      showPreview: false,
      showTimestamps: false,
      soundEnabled: true,
    });
    expect(gSave.success).toBe(true);
    expect(gSave.prefs).toEqual({
      accentTheme: "indigo",
      fontSize: "lg",
      density: "compact",
      bubbleStyle: "minimal",
      enterToSend: false,
      showPreview: false,
      showTimestamps: false,
      soundEnabled: true,
    });

    // Teacher still sees default emerald preferences (isolated per user!)
    who = { id: "u-t1", role: "teacher", classes: ["c1"] };
    const tLoad = await actions.getMyMessagingUiPrefsAction();
    expect(tLoad.success).toBe(true);
    expect(tLoad.prefs.accentTheme).toBe("emerald");
    expect(tLoad.prefs.fontSize).toBe("md");
    expect(tLoad.prefs.showPreview).toBe(true);

    // Invalid values normalize cleanly to defaults
    const badSave = await actions.saveMyMessagingUiPrefsAction({
      accentTheme: "neon-invalid" as any,
      fontSize: "huge" as any,
      density: "weird" as any,
      bubbleStyle: "square" as any,
    });
    expect(badSave.success).toBe(true);
    expect(badSave.prefs?.accentTheme).toBe("emerald");
    expect(badSave.prefs?.fontSize).toBe("md");
    expect(badSave.prefs?.density).toBe("comfortable");
    expect(badSave.prefs?.bubbleStyle).toBe("rounded");

    // Guardian's saved preferences remain intact
    who = { id: "u-g1", role: "guardian", linked: ["s1"] };
    const gLoad = await actions.getMyMessagingUiPrefsAction();
    expect(gLoad.success).toBe(true);
    expect(gLoad.prefs.accentTheme).toBe("indigo");
    expect(gLoad.prefs.fontSize).toBe("lg");
    expect(gLoad.prefs.showPreview).toBe(false);
  });
});
