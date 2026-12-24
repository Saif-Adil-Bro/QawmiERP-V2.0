import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { toDhakaDateString } from "@/lib/date-utils";
import {
  GATE_PASS_CHECKOUT_MAX_FAILED_ATTEMPTS,
  resetGatePassCheckoutRateLimitStore,
} from "@/lib/child-safety-utils";

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const fixture = (name: string) =>
  JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "tests/fixtures/mobile-contract", name), "utf8"),
  );

type Who = {
  id: string;
  role: string;
  roles?: string[];
  perms?: string[];
  denied?: string[];
  fullName?: string;
};

let tables: Record<string, any[]>;
let metaByTenant: Record<string, Record<string, any>>;
let who: Who;
let auditLogs: Array<Record<string, any>>;
let notifications: Array<{ event: string; payload: any }>;
let validStepUpTokens: Map<string, { userId: string; madrasaId: string; actionScope: string }>;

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
        in: (k: string, v: any[]) => (
          filters.push((r) => v.map(String).includes(String(r[k]))),
          chain
        ),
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
  logAuditEvent: async (entry: Record<string, any>) => {
    auditLogs.push(entry);
    return { success: true };
  },
}));
vi.mock("@/lib/notifications/orchestrator", () => ({
  dispatchNotification: async (event: string, payload: any) => {
    notifications.push({ event, payload });
    return { ok: true };
  },
}));
vi.mock("@/lib/step-up-auth", () => ({
  STEP_UP_HEADER_NAME: "x-step-up-token",
  verifyStepUpToken: async (params: {
    token: string | null | undefined;
    userId: string;
    madrasaId: string;
    actionScope?: string;
  }) => {
    if (!params.token) return { valid: false, reason: "missing" };
    const entry = validStepUpTokens.get(params.token);
    if (
      !entry ||
      entry.userId !== params.userId ||
      entry.madrasaId !== params.madrasaId ||
      (params.actionScope && entry.actionScope !== params.actionScope)
    ) {
      return { valid: false, reason: "mismatch" };
    }
    return { valid: true };
  },
}));
vi.mock("@/lib/portal/identity", () => ({
  hasRole: (i: any, roles: string[]) =>
    [i.userRow?.role, i.perms?.profile?.primaryRole, ...(i.perms?.roles || [])].some((r: string) =>
      roles.includes(String(r).toLowerCase()),
    ),
  teacherScope: async () => ({
    classes: who.id === "u-t3" ? [{ id: "c3" }] : who.id === "u-t1" ? [{ id: "c1" }] : [],
  }),
}));

function seed() {
  const today = toDhakaDateString();
  tables = {
    users: [
      { id: "u-t1", madrasa_id: TENANT, role: "teacher", teacher_id: "t1", full_name: "উস্তাদ করিম" },
      { id: "u-t3", madrasa_id: TENANT, role: "teacher", teacher_id: "t3", full_name: "উস্তাদ ইন-চার্জ" },
      { id: "u-g1", madrasa_id: TENANT, role: "guardian", full_name: "অভিভাবক এক" },
      { id: "u-s1", madrasa_id: TENANT, role: "student", full_name: "শিক্ষার্থী এক" },
      { id: "u-off", madrasa_id: TENANT, role: "office_staff", full_name: "অফিস স্টাফ" },
      { id: "u-am", madrasa_id: TENANT, role: "attendance_manager", full_name: "হাজিরা ম্যানেজার" },
      { id: "u-a1", madrasa_id: TENANT, role: "admin", full_name: "অ্যাডমিন সাহেব" },
      { id: "u-sa", madrasa_id: TENANT, role: "super_admin", full_name: "মুহতামিম সাহেব" },
    ],
    teachers: [
      { id: "t1", madrasa_id: TENANT, user_id: "u-t1", first_name: "উস্তাদ", last_name: "করিম" },
      { id: "t3", madrasa_id: TENANT, user_id: "u-t3", first_name: "উস্তাদ", last_name: "ইন-চার্জ" },
    ],
    classes: [
      { id: "c1", madrasa_id: TENANT, name: "হিফজ বিভাগ", class_teacher_id: "t1" },
      { id: "c2", madrasa_id: TENANT, name: "কিতাব বিভাগ" },
      { id: "c3", madrasa_id: TENANT, name: "নূরানী বিভাগ", in_charge_teacher_id: "t3" },
    ],
    teacher_subjects: [],
    students: [
      {
        id: "s1",
        madrasa_id: TENANT,
        class_id: "c1",
        first_name: "আহমদ",
        last_name: "হোসাইন",
        roll_number: "1",
        parent_phone: "01711223344",
        classes: { name: "হিফজ বিভাগ" },
      },
      {
        id: "s2",
        madrasa_id: TENANT,
        class_id: "c2",
        first_name: "বকর",
        last_name: "আলী",
        roll_number: "2",
        parent_phone: "01899887766",
        classes: { name: "কিতাব বিভাগ" },
      },
      {
        id: "s3",
        madrasa_id: TENANT,
        class_id: "c3",
        first_name: "কাসেম",
        last_name: "উদ্দিন",
        roll_number: "3",
        parent_phone: "01911223355",
        classes: { name: "নূরানী বিভাগ" },
      },
      {
        id: "s-other",
        madrasa_id: OTHER,
        class_id: "cx",
        first_name: "অন্য",
        last_name: "মাদ্রাসা",
        roll_number: "9",
        parent_phone: "01600000099",
        classes: { name: "অন্য জামাত" },
      },
    ],
  };

  metaByTenant = {
    [TENANT]: {
      authorized_pickups: {
        s1: [
          {
            id: "ap-1",
            name: "আব্দুর রহমান",
            relation: "পিতা",
            phone: "01711223344",
            nidOrId: "1995123456789",
            isPrimaryEmergency: true,
          },
        ],
        s2: [
          {
            id: "ap-2",
            name: "করিম উদ্দিন",
            relation: "পিতা",
            phone: "01899887766",
            isPrimaryEmergency: true,
          },
        ],
        s3: [
          {
            id: "ap-3",
            name: "মামা জামাল",
            relation: "মামা",
            phone: "01911223355",
            isPrimaryEmergency: false,
          },
        ],
      },
      gate_passes: [
        {
          id: "gp-1",
          studentId: "s1",
          studentName: "আহমদ হোসাইন",
          studentRoll: "1",
          className: "হিফজ বিভাগ",
          date: today,
          passCode: "GP-1234",
          pickupPersonName: "আব্দুর রহমান",
          pickupPersonRelation: "পিতা",
          pickupPersonPhone: "01711223344",
          status: "WAITING",
        },
        {
          id: "gp-2",
          studentId: "s2",
          studentName: "বকর আলী",
          studentRoll: "2",
          className: "কিতাব বিভাগ",
          date: today,
          passCode: "GP-9876",
          pickupPersonName: "করিম উদ্দিন",
          pickupPersonRelation: "পিতা",
          pickupPersonPhone: "01899887766",
          status: "WAITING",
        },
        {
          id: "gp-3",
          studentId: "s3",
          studentName: "কাসেম উদ্দিন",
          studentRoll: "3",
          className: "নূরানী বিভাগ",
          date: today,
          passCode: "GP-5555",
          pickupPersonName: "মামা জামাল",
          pickupPersonRelation: "মামা",
          pickupPersonPhone: "01911223355",
          status: "WAITING",
        },
      ],
    },
    [OTHER]: {
      authorized_pickups: {
        "s-other": [
          { id: "ap-other", name: "অন্য পিতা", relation: "পিতা", phone: "01600000099" },
        ],
      },
      gate_passes: [
        {
          id: "gp-other",
          studentId: "s-other",
          studentName: "অন্য মাদ্রাসা",
          className: "অন্য জামাত",
          date: today,
          passCode: "GP-7777",
          pickupPersonName: "অন্য পিতা",
          pickupPersonRelation: "পিতা",
          pickupPersonPhone: "01600000099",
          status: "WAITING",
        },
      ],
    },
  };

  auditLogs = [];
  notifications = [];
  validStepUpTokens = new Map();
}

const makeReq = (
  url: string,
  method = "GET",
  body?: unknown,
  extraHeaders: Record<string, string> = {},
) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: {
      "x-api-key": "k",
      authorization: "Bearer tok",
      "content-type": "application/json",
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("MOBILE_API_KEY", "k");
  resetGatePassCheckoutRateLimitStore();
  seed();
  who = { id: "u-t1", role: "teacher", fullName: "উস্তাদ করিম" };
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("FOLLOWUP165 — Dedicated gate-pass mobile routes & invariants", () => {
  it("structural: gate-pass routes never use generic createMobileMetadataHandlers", () => {
    for (const rel of [
      "app/api/mobile/gate-passes/route.ts",
      "app/api/mobile/gate-passes/checkout/route.ts",
      "app/api/mobile/gate-passes/authorized-pickups/route.ts",
    ]) {
      const src = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
      expect(src).not.toContain("createMobileMetadataHandlers");
      expect(src).not.toContain("createMobileMetadataItemHandlers");
    }
  });

  it("guardian and student tokens are 403 on ALL gate-pass and authorized-pickup routes", async () => {
    const gateMod = await import("@/app/api/mobile/gate-passes/route");
    const checkoutMod = await import("@/app/api/mobile/gate-passes/checkout/route");
    const pickupsMod = await import("@/app/api/mobile/gate-passes/authorized-pickups/route");

    for (const caller of [
      { id: "u-g1", role: "guardian", fullName: "অভিভাবক এক" },
      { id: "u-s1", role: "student", fullName: "শিক্ষার্থী এক" },
    ]) {
      who = caller;
      expect((await gateMod.GET(makeReq("/api/mobile/gate-passes"))).status).toBe(403);
      expect(
        (
          await gateMod.POST(
            makeReq("/api/mobile/gate-passes", "POST", {
              student_id: "s1",
              pickup_person: { name: "আব্দুর রহমান", relation: "পিতা", phone: "01711223344" },
            }),
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await checkoutMod.POST(
            makeReq("/api/mobile/gate-passes/checkout", "POST", { pass_code: "GP-1234" }),
          )
        ).status,
      ).toBe(403);
      expect(
        (await pickupsMod.GET(makeReq("/api/mobile/gate-passes/authorized-pickups?student_id=s1"))).status,
      ).toBe(403);
      expect(
        (
          await pickupsMod.PUT(
            makeReq("/api/mobile/gate-passes/authorized-pickups", "PUT", {
              student_id: "s1",
              pickups: [{ name: "মামা", relation: "মামা", phone: "01711223344" }],
            }),
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await pickupsMod.POST(
            makeReq("/api/mobile/gate-passes/authorized-pickups", "POST", {
              student_id: "s1",
              pickups: [{ name: "মামা", relation: "মামা", phone: "01711223344" }],
            }),
          )
        ).status,
      ).toBe(403);
    }
  });

  it("restricted teacher (class-teacher & in-charge): out-of-class list/generate/checkout/pickups are 403; own-class list masks phones", async () => {
    const gateMod = await import("@/app/api/mobile/gate-passes/route");
    const checkoutMod = await import("@/app/api/mobile/gate-passes/checkout/route");
    const pickupsMod = await import("@/app/api/mobile/gate-passes/authorized-pickups/route");
    const recordFixture = fixture("gate-pass-record.json");
    const pickupFixture = fixture("gate-pass-authorized-pickups.json");

    // Class-teacher (c1 -> s1)
    who = { id: "u-t1", role: "teacher", fullName: "উস্তাদ করিম" };
    const listRes = await gateMod.GET(makeReq("/api/mobile/gate-passes"));
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.data.map((p: any) => p.id)).toEqual(["gp-1"]);
    expect(JSON.stringify(listJson)).not.toContain("GP-9876");
    expect(JSON.stringify(listJson)).not.toContain("01711223344");
    expect(listJson.data[0].pickupPersonPhone).toBe("017****344");
    for (const k of Object.keys(recordFixture.record)) {
      expect(listJson.data[0]).toHaveProperty(k);
    }

    // Filtered list for out-of-class student or class -> 403
    const outListStu = await gateMod.GET(makeReq("/api/mobile/gate-passes?student_id=s2"));
    expect(outListStu.status).toBe(403);
    expect((await outListStu.json()).code).toBe("CLASS_SCOPE_DENIED");

    const outListCls = await gateMod.GET(makeReq("/api/mobile/gate-passes?class_id=c2"));
    expect(outListCls.status).toBe(403);
    expect((await outListCls.json()).code).toBe("CLASS_SCOPE_DENIED");

    // Out-of-class generate -> 403
    const outGen = await gateMod.POST(
      makeReq("/api/mobile/gate-passes", "POST", {
        student_id: "s2",
        pickup_person: { name: "করিম উদ্দিন", relation: "পিতা", phone: "01899887766" },
      }),
    );
    expect(outGen.status).toBe(403);
    expect((await outGen.json()).code).toBe("CLASS_SCOPE_DENIED");

    // Out-of-class checkout -> 403 and pass stays WAITING
    const outCheckout = await checkoutMod.POST(
      makeReq("/api/mobile/gate-passes/checkout", "POST", { pass_code: "GP-9876" }),
    );
    expect(outCheckout.status).toBe(403);
    expect((await outCheckout.json()).code).toBe("CLASS_SCOPE_DENIED");
    expect(metaByTenant[TENANT].gate_passes.find((p: any) => p.id === "gp-2").status).toBe("WAITING");

    // Authorized pickups GET: own class passes with masked phone & NID, out-of-class 403
    const ownPickupsRes = await pickupsMod.GET(
      makeReq("/api/mobile/gate-passes/authorized-pickups?student_id=s1"),
    );
    expect(ownPickupsRes.status).toBe(200);
    const ownPickupsJson = await ownPickupsRes.json();
    for (const k of Object.keys(pickupFixture.read_response)) {
      expect(ownPickupsJson.data).toHaveProperty(k);
    }
    expect(ownPickupsJson.data.authorized_pickups[0].phone).toBe("017****344");
    expect(JSON.stringify(ownPickupsJson)).not.toContain("01711223344");
    expect(JSON.stringify(ownPickupsJson)).not.toContain("1995123456789");

    const outPickupsRes = await pickupsMod.GET(
      makeReq("/api/mobile/gate-passes/authorized-pickups?student_id=s2"),
    );
    expect(outPickupsRes.status).toBe(403);

    // Restricted teacher write authorized pickups -> 403 (read-only)
    const teacherWritePickups = await pickupsMod.PUT(
      makeReq("/api/mobile/gate-passes/authorized-pickups", "PUT", {
        student_id: "s1",
        pickups: [{ name: "হ্যাকার", relation: "অন্যান্য", phone: "01711223344" }],
      }),
    );
    expect(teacherWritePickups.status).toBe(403);

    // In-charge teacher (c3 -> s3) sees own in-charge class only & blocked from c1
    who = { id: "u-t3", role: "teacher", fullName: "উস্তাদ ইন-চার্জ" };
    const icList = await gateMod.GET(makeReq("/api/mobile/gate-passes"));
    expect(icList.status).toBe(200);
    expect((await icList.json()).data.map((p: any) => p.id)).toEqual(["gp-3"]);
    expect((await gateMod.GET(makeReq("/api/mobile/gate-passes?student_id=s1"))).status).toBe(403);
    expect(
      (
        await checkoutMod.POST(
          makeReq("/api/mobile/gate-passes/checkout", "POST", { pass_code: "GP-5555" }),
        )
      ).status,
    ).toBe(200);
  });

  it("generate: unauthorized pickup without override rejected; override requires admin role + reason + CRITICAL step-up (gate_pass.override)", async () => {
    const gateMod = await import("@/app/api/mobile/gate-passes/route");
    const unauthorizedPickup = { name: "অজানা ব্যক্তি", relation: "প্রতিবেশী", phone: "01611112222" };

    // 1. Unauthorized pickup without override -> 403 UNAUTHORIZED_PICKUP
    who = { id: "u-a1", role: "admin", fullName: "অ্যাডমিন সাহেব" };
    const noOverride = await gateMod.POST(
      makeReq("/api/mobile/gate-passes", "POST", {
        student_id: "s1",
        pickup_person: unauthorizedPickup,
      }),
    );
    expect(noOverride.status).toBe(403);
    expect((await noOverride.json()).code).toBe("UNAUTHORIZED_PICKUP");

    // 2. Override with blank reason -> 403 UNAUTHORIZED_PICKUP
    const blankReason = await gateMod.POST(
      makeReq("/api/mobile/gate-passes", "POST", {
        student_id: "s1",
        pickup_person: unauthorizedPickup,
        override: { allowUnauthorized: true, reason: "   " },
      }),
    );
    expect(blankReason.status).toBe(403);
    expect((await blankReason.json()).code).toBe("UNAUTHORIZED_PICKUP");

    // 3. Override by admin WITHOUT step-up -> 403 STEP_UP_REQUIRED
    const noStepUp = await gateMod.POST(
      makeReq("/api/mobile/gate-passes", "POST", {
        student_id: "s1",
        pickup_person: unauthorizedPickup,
        override: { allowUnauthorized: true, reason: "পিতা ফোনে সম্মতি দিয়েছেন" },
      }),
    );
    expect(noStepUp.status).toBe(403);
    const noStepUpBody = await noStepUp.json();
    expect(noStepUpBody.code).toBe("STEP_UP_REQUIRED");
    expect(noStepUpBody.details?.stepUpRequired).toBe(true);
    expect(noStepUpBody.details?.actionScope).toBe("gate_pass.override");

    // 4. Override by non-admin (teacher, office_staff, attendance_manager) -> 403 PERMISSION_DENIED even with step-up token
    for (const nonAdmin of [
      { id: "u-t1", role: "teacher", fullName: "উস্তাদ করিম" },
      { id: "u-off", role: "office_staff", fullName: "অফিস স্টাফ" },
      { id: "u-am", role: "attendance_manager", fullName: "হাজিরা ম্যানেজার" },
    ]) {
      who = nonAdmin;
      validStepUpTokens.set(`tok-${nonAdmin.id}`, {
        userId: nonAdmin.id,
        madrasaId: TENANT,
        actionScope: "gate_pass.override",
      });
      const res = await gateMod.POST(
        makeReq("/api/mobile/gate-passes", "POST", {
          student_id: "s1",
          pickup_person: unauthorizedPickup,
          override: { allowUnauthorized: true, reason: "জরুরি" },
          stepUpToken: `tok-${nonAdmin.id}`,
        }),
      );
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe("PERMISSION_DENIED");
    }

    // 5. Admin with valid CRITICAL step-up token (via x-step-up-token header) succeeds, server-derives student, audits with masked phone
    who = { id: "u-a1", role: "admin", perms: ["data.unmask"], fullName: "অ্যাডমিন সাহেব" };
    validStepUpTokens.set("tok-admin-ok", {
      userId: "u-a1",
      madrasaId: TENANT,
      actionScope: "gate_pass.override",
    });
    const okOverride = await gateMod.POST(
      makeReq(
        "/api/mobile/gate-passes",
        "POST",
        {
          student_id: "s1",
          studentName: "SPOOFED STUDENT",
          studentRoll: "999",
          className: "SPOOFED CLASS",
          pickup_person: unauthorizedPickup,
          override: { allowUnauthorized: true, reason: "পিতা ফোনে সম্মতি দিয়েছেন" },
        },
        { "x-step-up-token": "tok-admin-ok" },
      ),
    );
    expect(okOverride.status).toBe(201);
    const okBody = await okOverride.json();
    expect(okBody.data.studentName).toBe("আহমদ হোসাইন");
    expect(okBody.data.studentRoll).toBe("1");
    expect(okBody.data.className).toBe("হিফজ বিভাগ");
    expect(okBody.data.passCode).toMatch(/^GP-\d{4}$/);
    expect(okBody.data.notes).toContain("[ওভাররাইড: পিতা ফোনে সম্মতি দিয়েছেন]");
    const overrideAudit = auditLogs.find((a) => a.action === "GATE_PASS_PICKUP_OVERRIDE");
    expect(overrideAudit).toBeTruthy();
    expect(JSON.stringify(overrideAudit)).not.toContain("01611112222");
    expect(overrideAudit?.newValue?.pickupPersonPhone).toBe("016****222");
  });

  it("duplicate generate for same student+pickup phone today is idempotent; creates new pass after PICKED_UP", async () => {
    const gateMod = await import("@/app/api/mobile/gate-passes/route");
    const checkoutMod = await import("@/app/api/mobile/gate-passes/checkout/route");
    const checkoutFixture = fixture("gate-pass-checkout.json");

    // Clear initial waiting passes so we test fresh generation + idempotency
    metaByTenant[TENANT].gate_passes = [];
    who = { id: "u-t1", role: "teacher", fullName: "উস্তাদ করিম" };

    // Teacher generates using authorized_pickup_id (without needing unmasked phone)
    const first = await gateMod.POST(
      makeReq("/api/mobile/gate-passes", "POST", {
        student_id: "s1",
        authorized_pickup_id: "ap-1",
        studentName: "SPOOFED",
      }),
    );
    expect(first.status).toBe(201);
    const firstJson = await first.json();
    expect(firstJson.meta?.idempotent).toBe(false);
    expect(firstJson.data.studentName).toBe("আহমদ হোসাইন");
    expect(firstJson.data.pickupPersonPhone).toBe("017****344"); // masked for teacher

    // Second call with same student + pickup phone (even masked!) returns existing waiting pass
    const second = await gateMod.POST(
      makeReq("/api/mobile/gate-passes", "POST", {
        student_id: "s1",
        pickup_person: { name: "আব্দুর রহমান", relation: "পিতা", phone: "017****344" },
      }),
    );
    expect(second.status).toBe(200);
    const secondJson = await second.json();
    expect(secondJson.meta?.idempotent).toBe(true);
    expect(secondJson.data.id).toBe(firstJson.data.id);
    expect(secondJson.data.passCode).toBe(firstJson.data.passCode);
    expect(metaByTenant[TENANT].gate_passes).toHaveLength(1);

    // Checkout pass: server-derives verifiedByTeacher (ignores spoofed), dispatches guardian notification, masks phone in audit & response
    const checkout = await checkoutMod.POST(
      makeReq("/api/mobile/gate-passes/checkout", "POST", {
        pass_code: firstJson.data.passCode,
        teacherName: "SPOOFED MUHTAMIM",
        verifiedByTeacher: "SPOOFED MUHTAMIM",
      }),
    );
    expect(checkout.status).toBe(200);
    const checkoutJson = await checkout.json();
    for (const k of Object.keys(checkoutFixture.response_record)) {
      expect(checkoutJson.data).toHaveProperty(k);
    }
    expect(checkoutJson.data.status).toBe("PICKED_UP");
    expect(checkoutJson.data.verifiedByTeacher).toBe("উস্তাদ করিম");
    expect(checkoutJson.data.pickupPersonPhone).toBe("017****344");

    const checkoutAudit = auditLogs.find((a) => a.action === "GATE_PASS_CHECKED_OUT");
    expect(checkoutAudit).toBeTruthy();
    expect(JSON.stringify(checkoutAudit)).not.toContain("01711223344");
    expect(notifications.some((n) => n.event === "gatepass.picked_up")).toBe(true);
    expect(notifications[0].payload.recipientPhone).toBe("01711223344");

    // Generate again after PICKED_UP -> fresh pass with distinct daily code
    const third = await gateMod.POST(
      makeReq("/api/mobile/gate-passes", "POST", {
        student_id: "s1",
        authorized_pickup_id: "ap-1",
      }),
    );
    expect(third.status).toBe(201);
    const thirdJson = await third.json();
    expect(thirdJson.data.id).not.toBe(firstJson.data.id);
    expect(thirdJson.data.passCode).not.toBe(firstJson.data.passCode);
  });

  it("wrong-code and restricted out-of-class checkout attempts trigger brute-force lockout (429) & audit", async () => {
    const checkoutMod = await import("@/app/api/mobile/gate-passes/checkout/route");
    who = { id: "u-t1", role: "teacher", fullName: "উস্তাদ করিম" };

    // 3 invalid codes + 2 out-of-class attempts = 5 failures -> locks account
    for (let i = 1; i <= 3; i++) {
      const r = await checkoutMod.POST(
        makeReq("/api/mobile/gate-passes/checkout", "POST", { pass_code: `GP-000${i}` }),
      );
      expect(r.status).toBe(404);
    }
    for (let i = 4; i <= GATE_PASS_CHECKOUT_MAX_FAILED_ATTEMPTS; i++) {
      const r = await checkoutMod.POST(
        makeReq("/api/mobile/gate-passes/checkout", "POST", { pass_code: "GP-9876" }),
      );
      expect(r.status).toBe(403);
    }

    expect(auditLogs.some((a) => a.action === "GATE_PASS_CHECKOUT_LOCKED")).toBe(true);

    // Subsequent attempt even with a VALID own-class code is rejected 429 CHECKOUT_LOCKED
    const locked = await checkoutMod.POST(
      makeReq("/api/mobile/gate-passes/checkout", "POST", { pass_code: "GP-1234" }),
    );
    expect(locked.status).toBe(429);
    expect((await locked.json()).code).toBe("CHECKOUT_LOCKED");
    expect(metaByTenant[TENANT].gate_passes.find((p: any) => p.id === "gp-1").status).toBe("WAITING");
  });

  it("cross-tenant student and pass code are rejected with generic 404 (no enumeration)", async () => {
    const gateMod = await import("@/app/api/mobile/gate-passes/route");
    const checkoutMod = await import("@/app/api/mobile/gate-passes/checkout/route");
    const pickupsMod = await import("@/app/api/mobile/gate-passes/authorized-pickups/route");

    who = { id: "u-a1", role: "admin", fullName: "অ্যাডমিন সাহেব" };

    expect((await gateMod.GET(makeReq("/api/mobile/gate-passes?student_id=s-other"))).status).toBe(404);
    expect(
      (
        await gateMod.POST(
          makeReq("/api/mobile/gate-passes", "POST", {
            student_id: "s-other",
            pickup_person: { name: "অন্য পিতা", relation: "পিতা", phone: "01600000099" },
          }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await checkoutMod.POST(
          makeReq("/api/mobile/gate-passes/checkout", "POST", { pass_code: "GP-7777" }),
        )
      ).status,
    ).toBe(404);
    expect(
      (await pickupsMod.GET(makeReq("/api/mobile/gate-passes/authorized-pickups?student_id=s-other"))).status,
    ).toBe(404);
    expect(
      (
        await pickupsMod.PUT(
          makeReq("/api/mobile/gate-passes/authorized-pickups", "PUT", {
            student_id: "s-other",
            pickups: [{ name: "পিতা", relation: "পিতা", phone: "01600000099" }],
          }),
        )
      ).status,
    ).toBe(404);
    expect(metaByTenant[OTHER].gate_passes[0].status).toBe("WAITING");
  });

  it("authorized-pickups write enforces attendanceApprove tier, sanitizes payload, masks audit phones; explicit denial wins", async () => {
    const gateMod = await import("@/app/api/mobile/gate-passes/route");
    const pickupsMod = await import("@/app/api/mobile/gate-passes/authorized-pickups/route");

    // office_staff without attendance.approve -> 403 on write, 200 on read across all classes
    who = { id: "u-off", role: "office_staff", fullName: "অফিস স্টাফ" };
    expect(
      (await pickupsMod.GET(makeReq("/api/mobile/gate-passes/authorized-pickups?student_id=s2"))).status,
    ).toBe(200);
    expect(
      (
        await pickupsMod.PUT(
          makeReq("/api/mobile/gate-passes/authorized-pickups", "PUT", {
            student_id: "s1",
            pickups: [{ name: "মামা", relation: "মামা", phone: "01755667788" }],
          }),
        )
      ).status,
    ).toBe(403);

    // attendance_manager -> allowed to write; unsafe URL rejected; extra keys stripped; audit masks phone
    who = { id: "u-am", role: "attendance_manager", fullName: "হাজিরা ম্যানেজার" };
    const badUrl = await pickupsMod.PUT(
      makeReq("/api/mobile/gate-passes/authorized-pickups", "PUT", {
        student_id: "s1",
        pickups: [{ name: "মামা", relation: "মামা", phone: "01755667788", photoUrl: "javascript:alert(1)" }],
      }),
    );
    expect(badUrl.status).toBe(400);

    const okWrite = await pickupsMod.PUT(
      makeReq("/api/mobile/gate-passes/authorized-pickups", "PUT", {
        student_id: "s1",
        pickups: [
          {
            id: "ap-new",
            name: "মামা করিম",
            relation: "মামা",
            phone: "01755667788",
            photoUrl: "https://cdn.example/mama.jpg",
            injectedField: "drop-me",
          },
        ],
      }),
    );
    expect(okWrite.status).toBe(200);
    expect((metaByTenant[TENANT].authorized_pickups.s1[0] as any).injectedField).toBeUndefined();
    const audit = auditLogs.find((a) => a.action === "AUTHORIZED_PICKUPS_UPDATED");
    expect(audit).toBeTruthy();
    expect(JSON.stringify(audit)).not.toContain("01755667788");

    // super_admin sees unmasked phone; explicit denial of data.unmask masks even for super_admin
    who = { id: "u-sa", role: "super_admin", fullName: "মুহতামিম সাহেব" };
    const unmaskedRes = await pickupsMod.GET(
      makeReq("/api/mobile/gate-passes/authorized-pickups?student_id=s1"),
    );
    expect((await unmaskedRes.json()).data.authorized_pickups[0].phone).toBe("01755667788");

    who = { id: "u-sa", role: "super_admin", denied: ["data.unmask"], fullName: "মুহতামিম সাহেব" };
    const deniedUnmaskRes = await pickupsMod.GET(
      makeReq("/api/mobile/gate-passes/authorized-pickups?student_id=s1"),
    );
    expect((await deniedUnmaskRes.json()).data.authorized_pickups[0].phone).toBe("017****788");

    // Explicit denial wins on attendance.approve (blocks admin override & pickup write) and attendance.view (blocks teacher GET)
    who = { id: "u-a1", role: "admin", denied: ["attendance.approve"], fullName: "অ্যাডমিন সাহেব" };
    validStepUpTokens.set("tok-denied-admin", {
      userId: "u-a1",
      madrasaId: TENANT,
      actionScope: "gate_pass.override",
    });
    expect(
      (
        await pickupsMod.PUT(
          makeReq("/api/mobile/gate-passes/authorized-pickups", "PUT", {
            student_id: "s1",
            pickups: [{ name: "চাচা", relation: "চাচা", phone: "01755667799" }],
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await gateMod.POST(
          makeReq("/api/mobile/gate-passes", "POST", {
            student_id: "s1",
            pickup_person: { name: "অন্য", relation: "অন্য", phone: "01699887766" },
            override: { allowUnauthorized: true, reason: "জরুরি" },
            stepUpToken: "tok-denied-admin",
          }),
        )
      ).status,
    ).toBe(403);

    who = { id: "u-t1", role: "teacher", denied: ["attendance.view"], fullName: "উস্তাদ করিম" };
    expect((await gateMod.GET(makeReq("/api/mobile/gate-passes"))).status).toBe(403);
    expect(
      (await pickupsMod.GET(makeReq("/api/mobile/gate-passes/authorized-pickups?student_id=s1"))).status,
    ).toBe(403);
  });

  it("gate-duty permission grants school-wide list/checkout unless explicitly denied; Bangla-digit code normalized", async () => {
    const gateMod = await import("@/app/api/mobile/gate-passes/route");
    const checkoutMod = await import("@/app/api/mobile/gate-passes/checkout/route");

    // Teacher granted gate.duty sees all classes and can checkout using Bangla digits
    who = { id: "u-t1", role: "teacher", perms: ["gate.duty"], fullName: "উস্তাদ করিম" };
    const allRes = await gateMod.GET(makeReq("/api/mobile/gate-passes"));
    expect(allRes.status).toBe(200);
    expect((await allRes.json()).data).toHaveLength(3);

    const bnCheckout = await checkoutMod.POST(
      makeReq("/api/mobile/gate-passes/checkout", "POST", { pass_code: "৯৮৭৬" }),
    );
    expect(bnCheckout.status).toBe(200);
    expect((await bnCheckout.json()).data.id).toBe("gp-2");

    // Explicit denial of gate.duty keeps teacher class-scoped (cannot see c3)
    who = {
      id: "u-t1",
      role: "teacher",
      perms: ["gate.duty"],
      denied: ["gate.duty"],
      fullName: "উস্তাদ করিম",
    };
    const scopedRes = await gateMod.GET(makeReq("/api/mobile/gate-passes"));
    expect(scopedRes.status).toBe(200);
    expect((await scopedRes.json()).data.map((p: any) => p.id)).toEqual(["gp-1"]);
  });
});
