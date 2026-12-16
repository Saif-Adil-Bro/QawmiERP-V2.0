import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  GATE_PASS_RETENTION_DAYS,
  pruneExpiredGatePasses,
  resolveGatePassForCheckout,
  type StudentGatePassRecord,
} from "@/lib/child-safety-utils";
import { toDhakaDateString } from "@/lib/date-utils";

const MADRASA_ID = "madrasa-f127";

const holder: {
  meta: Record<string, any>;
  saveCount: number;
  dispatchedNotifications: Array<{ event: string; payload: any }>;
} = {
  meta: {},
  saveCount: 0,
  dispatchedNotifications: [],
};

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({})),
  getAuthUser: vi.fn(async () => ({ id: "user-admin-1", email: "admin@test.local" })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(async () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { parent_phone: "01711000000" }, error: null }),
          }),
        }),
      }),
    }),
  })),
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: vi.fn(async () => MADRASA_ID),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async () => holder.meta),
  saveMadrasaMetadata: vi.fn(async (_madrasaId: string, nextMeta: Record<string, any>) => {
    holder.saveCount += 1;
    holder.meta = nextMeta;
    return true;
  }),
}));

vi.mock("@/lib/notifications/orchestrator", () => ({
  dispatchNotification: vi.fn(async (event: string, payload: any) => {
    holder.dispatchedNotifications.push({ event, payload });
  }),
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: vi.fn(async () => ({
    allowed: true,
    userId: "user-admin-1",
    actorEmail: "admin@test.local",
    madrasaId: MADRASA_ID,
  })),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async () => {}),
}));

vi.mock("@/lib/portal/identity", () => ({
  webTeacher: vi.fn(async () => ({
    i: {
      tenant: MADRASA_ID,
      user: { id: "teacher-user-1" },
      userRow: { full_name: "উস্তাদ করিম" },
      perms: { profile: { fullName: "উস্তাদ করিম" } },
    },
    scope: {
      teacher: { first_name: "উস্তাদ", last_name: "করিম" },
    },
  })),
}));

function makePass(overrides: Partial<StudentGatePassRecord>): StudentGatePassRecord {
  return {
    id: overrides.id ?? `pass-${Math.random().toString(36).slice(2, 8)}`,
    studentId: overrides.studentId ?? "stu-1",
    studentName: overrides.studentName ?? "আবদুল্লাহ",
    className: overrides.className ?? "নূরানী ১ম",
    date: overrides.date ?? "2026-12-08",
    passCode: overrides.passCode ?? "GP-4242",
    pickupPersonName: overrides.pickupPersonName ?? "মোঃ রফিক",
    pickupPersonRelation: overrides.pickupPersonRelation ?? "পিতা",
    pickupPersonPhone: overrides.pickupPersonPhone ?? "01711111111",
    status: overrides.status ?? "WAITING",
    pickedUpAt: overrides.pickedUpAt,
    verifiedByTeacher: overrides.verifiedByTeacher,
  };
}

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d) + deltaDays * 86_400_000);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(
    dt.getUTCDate(),
  ).padStart(2, "0")}`;
}

describe("FOLLOWUP127: Gate pass checkout safety & 30-day pruning", () => {
  beforeEach(() => {
    holder.meta = { gate_passes: [] };
    holder.saveCount = 0;
    holder.dispatchedNotifications = [];
  });

  it("1. pure resolver matches today's single WAITING pass even when an older pass shares the same code", () => {
    const today = "2026-12-08";
    const yesterday = "2026-12-07";
    const passes: StudentGatePassRecord[] = [
      makePass({ id: "old-pass", studentId: "stu-wrong", date: yesterday, passCode: "GP-5555", status: "WAITING" }),
      makePass({ id: "today-pass", studentId: "stu-right", date: today, passCode: "GP-5555", status: "WAITING" }),
    ];

    const res = resolveGatePassForCheckout(passes, "gp-5555", today);
    expect(res.status).toBe("matched");
    if (res.status === "matched") {
      expect(res.index).toBe(1);
      expect(res.pass.id).toBe("today-pass");
      expect(res.pass.studentId).toBe("stu-right");
    }
  });

  it("2. same-day code collision refuses checkout, mutates nobody, and sends no notification", async () => {
    const today = toDhakaDateString();
    const passA = makePass({ id: "pass-a", studentId: "stu-a", studentName: "ছাত্র ক", date: today, passCode: "GP-7777", status: "WAITING" });
    const passB = makePass({ id: "pass-b", studentId: "stu-b", studentName: "ছাত্র খ", date: today, passCode: "GP-7777", status: "WAITING" });
    holder.meta = { gate_passes: [passA, passB] };

    const { verifyAndCheckoutGatePass, verifyAndCheckoutGatePassAsTeacher } = await import(
      "@/app/actions/child-safety"
    );

    const resDashboard = await verifyAndCheckoutGatePass("GP-7777");
    expect(resDashboard.success).toBe(false);
    expect(resDashboard.error).toContain("একাধিক");
    expect(resDashboard.error).toContain("তালিকা");

    const resTeacher = await verifyAndCheckoutGatePassAsTeacher("GP-7777");
    expect(resTeacher.success).toBe(false);
    expect(resTeacher.error).toContain("একাধিক");

    // Neither student checked out, nothing saved, no notifications dispatched
    expect(holder.saveCount).toBe(0);
    expect(holder.dispatchedNotifications).toHaveLength(0);
    expect(holder.meta.gate_passes.every((p: StudentGatePassRecord) => p.status === "WAITING")).toBe(
      true,
    );
  });

  it("3. yesterday's WAITING pass refuses as expired / not for today and checks out nobody", async () => {
    const today = toDhakaDateString();
    const yesterday = shiftIsoDate(today, -1);
    const oldWaiting = makePass({
      id: "pass-yesterday",
      studentId: "stu-old",
      date: yesterday,
      passCode: "GP-3333",
      status: "WAITING",
    });
    holder.meta = { gate_passes: [oldWaiting] };

    const { verifyAndCheckoutGatePass } = await import("@/app/actions/child-safety");
    const res = await verifyAndCheckoutGatePass("GP-3333");

    expect(res.success).toBe(false);
    expect(res.error).toContain("আজকের নয়");
    expect(res.error).toContain("মেয়াদ");
    expect(holder.saveCount).toBe(0);
    expect(holder.dispatchedNotifications).toHaveLength(0);
    expect(holder.meta.gate_passes[0].status).toBe("WAITING");
  });

  it("4. already-PICKED_UP pass refuses with existing already-used error and unknown code returns not-found", async () => {
    const today = toDhakaDateString();
    const usedPass = makePass({
      id: "pass-used",
      date: today,
      passCode: "GP-8888",
      status: "PICKED_UP",
      pickedUpAt: "০১:৩০ PM",
    });
    holder.meta = { gate_passes: [usedPass] };

    const { verifyAndCheckoutGatePass } = await import("@/app/actions/child-safety");

    const usedRes = await verifyAndCheckoutGatePass("GP-8888");
    expect(usedRes.success).toBe(false);
    expect(usedRes.error).toContain("ইতোমধ্যে ব্যবহার করা");
    expect(usedRes.error).toContain("০১:৩০ PM");

    const missingRes = await verifyAndCheckoutGatePass("GP-9999");
    expect(missingRes.success).toBe(false);
    expect(missingRes.error).toContain("কোনো বৈধ গেট পাস পাওয়া যায়নি");
  });

  it("5. pruning drops >30-day records and keeps <=30-day records (both pure helper and on save)", async () => {
    expect(GATE_PASS_RETENTION_DAYS).toBe(30);
    const today = toDhakaDateString();
    const day30 = shiftIsoDate(today, -30);
    const day31 = shiftIsoDate(today, -31);
    const day60 = shiftIsoDate(today, -60);
    const yesterday = shiftIsoDate(today, -1);

    const sample: StudentGatePassRecord[] = [
      makePass({ id: "p-today", date: today, passCode: "GP-1111" }),
      makePass({ id: "p-yesterday", date: yesterday, passCode: "GP-1112" }),
      makePass({ id: "p-30d", date: day30, passCode: "GP-1113" }),
      makePass({ id: "p-31d", date: day31, passCode: "GP-1114" }),
      makePass({ id: "p-60d", date: day60, passCode: "GP-1115" }),
    ];

    const pruned = pruneExpiredGatePasses(sample, today);
    expect(pruned.map((p) => p.id)).toEqual(["p-today", "p-yesterday", "p-30d"]);

    // End-to-end: checkout prunes >30-day passes when saving back
    holder.meta = { gate_passes: [...sample] };
    const { verifyAndCheckoutGatePass, generateDailyGatePass } = await import(
      "@/app/actions/child-safety"
    );

    const checkoutRes = await verifyAndCheckoutGatePass("GP-1111");
    expect(checkoutRes.success).toBe(true);
    expect(checkoutRes.pass?.id).toBe("p-today");
    expect(checkoutRes.pass?.status).toBe("PICKED_UP");
    expect(holder.meta.gate_passes.map((p: StudentGatePassRecord) => p.id)).toEqual([
      "p-today",
      "p-yesterday",
      "p-30d",
    ]);

    // End-to-end: generateDailyGatePass also prunes >30-day passes when saving back
    holder.meta = {
      authorized_pickups: {
        "stu-new": [
          { id: "ap-new", name: "পিতা", relation: "পিতা", phone: "01722222222", isPrimary: true },
        ],
      },
      gate_passes: [
        makePass({ id: "p-old-60d", date: day60, passCode: "GP-2222" }),
        makePass({ id: "p-recent-5d", date: shiftIsoDate(today, -5), passCode: "GP-2223" }),
      ],
    };
    const genRes = await generateDailyGatePass({
      studentId: "stu-new",
      studentName: "নতুন ছাত্র",
      className: "নূরানী ১ম",
      pickupPerson: { name: "পিতা", relation: "পিতা", phone: "01722222222" },
    });
    expect(genRes.success).toBe(true);
    const savedIds = holder.meta.gate_passes.map((p: StudentGatePassRecord) => p.id);
    expect(savedIds).toContain(genRes.data!.id);
    expect(savedIds).toContain("p-recent-5d");
    expect(savedIds).not.toContain("p-old-60d");
  });
});
