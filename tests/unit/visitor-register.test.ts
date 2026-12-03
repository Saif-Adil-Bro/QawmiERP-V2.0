import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  appendVisitorWithRetention,
  computeGateSummary,
  filterVisitorEntries,
  findActiveGatePass,
  markVisitorCheckedOut,
  normalizeGatePassCodeInput,
  VISITOR_RETENTION_LIMIT,
  type StudentGatePassRecord,
  type VisitorEntry,
} from "@/lib/child-safety-utils";

const MADRASA_A = "11111111-1111-4111-8111-111111111111";
const MADRASA_B = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";

const holder: {
  madrasaId: string;
  metaByMadrasa: Record<string, Record<string, any>>;
  audits: Array<Record<string, any>>;
} = {
  madrasaId: MADRASA_A,
  metaByMadrasa: {},
  audits: [],
};

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({})),
  getAuthUser: vi.fn(async () => ({ id: USER_ID, email: "gatekeeper@test.com" })),
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: vi.fn(async () => holder.madrasaId),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async (madrasaId: string) =>
    structuredClone(holder.metaByMadrasa[madrasaId] || {}),
  ),
  saveMadrasaMetadata: vi.fn(async (madrasaId: string, meta: Record<string, any>) => {
    holder.metaByMadrasa[madrasaId] = structuredClone(meta);
    return true;
  }),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async (evt: Record<string, any>) => {
    holder.audits.push(evt);
    return { success: true };
  }),
}));

describe("FOLLOWUP42 — Visitor Register (ভিজিটর রেজিস্টার)", () => {
  beforeEach(() => {
    holder.madrasaId = MADRASA_A;
    holder.metaByMadrasa = {
      [MADRASA_A]: {},
      [MADRASA_B]: {},
    };
    holder.audits = [];
  });

  it("1. check-in records IN with entryTime, string recordedBy, and VISITOR_CHECKED_IN audit; checkout sets OUT idempotently with VISITOR_CHECKED_OUT audit", async () => {
    const { registerVisitorCheckIn, checkoutVisitor } = await import(
      "@/app/actions/child-safety"
    );

    // Validation requires name and purpose
    const bad = await registerVisitorCheckIn({ name: "", purpose: "সাক্ষাৎ" });
    expect(bad.success).toBe(false);

    const checkIn = await registerVisitorCheckIn({
      name: "মাওলানা ইব্রাহিম",
      phone: "01712345678",
      purpose: "অভিভাবক সাক্ষাৎ",
      meetWith: "মুহতামিম সাহেব",
    });

    expect(checkIn.success).toBe(true);
    expect(checkIn.data).toBeDefined();
    expect(checkIn.data!.status).toBe("IN");
    expect(checkIn.data!.entryTime).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(checkIn.data!.exitTime).toBeNull();
    expect(typeof checkIn.data!.recordedBy).toBe("string");
    expect(checkIn.data!.recordedBy).toBe(USER_ID);

    expect(holder.audits).toHaveLength(1);
    expect(holder.audits[0]).toMatchObject({
      action: "VISITOR_CHECKED_IN",
      actorId: USER_ID,
    });
    expect(holder.audits[0].summary).toContain("মাওলানা ইব্রাহিম");

    // Checkout -> OUT + exitTime + audit
    const out1 = await checkoutVisitor({ entryId: checkIn.data!.id });
    expect(out1.success).toBe(true);
    expect(out1.alreadyOut).toBe(false);
    expect(out1.data!.status).toBe("OUT");
    expect(out1.data!.exitTime).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(holder.audits).toHaveLength(2);
    expect(holder.audits[1].action).toBe("VISITOR_CHECKED_OUT");
    expect(holder.audits[1].summary).toContain("মাওলানা ইব্রাহিম");

    // Second checkout is idempotent: preserves original exitTime, writes no duplicate audit
    const firstExitTime = out1.data!.exitTime;
    const out2 = await checkoutVisitor({ entryId: checkIn.data!.id });
    expect(out2.success).toBe(true);
    expect(out2.alreadyOut).toBe(true);
    expect(out2.data!.exitTime).toBe(firstExitTime);
    expect(holder.audits).toHaveLength(2);
  });

  it("2. filters by Dhaka date and searches across name, phone, purpose, and meetWith (newest first)", () => {
    const entries: VisitorEntry[] = [
      {
        id: "v-old",
        date: "2026-12-01",
        name: "আগের দিনের অতিথি",
        phone: "01700000001",
        purpose: "ভর্তি সংক্রান্ত",
        meetWith: "অফিস",
        entryTime: "2026-12-01T04:00:00.000Z",
        exitTime: "2026-12-01T05:00:00.000Z",
        status: "OUT",
        recordedBy: USER_ID,
      },
      {
        id: "v-1",
        date: "2026-12-02",
        name: "আলহাজ্ব করিম",
        phone: "01811223344",
        purpose: "দাতা / কাফিল",
        meetWith: "মুহতামিম",
        entryTime: "2026-12-02T03:00:00.000Z",
        exitTime: null,
        status: "IN",
        recordedBy: USER_ID,
      },
      {
        id: "v-2",
        date: "2026-12-02",
        name: "মুহাম্মদ সাঈদ",
        phone: "01999887766",
        purpose: "অভিভাবক সাক্ষাৎ",
        meetWith: "ছাত্র আব্দুল্লাহ",
        entryTime: "2026-12-02T05:00:00.000Z",
        exitTime: null,
        status: "IN",
        recordedBy: USER_ID,
      },
    ];

    // Date filter returns newest first
    const dec2 = filterVisitorEntries(entries, { date: "2026-12-02" });
    expect(dec2.map((v) => v.id)).toEqual(["v-2", "v-1"]);

    // Search by phone
    expect(
      filterVisitorEntries(entries, { date: "2026-12-02", query: "0181122" }).map((v) => v.id),
    ).toEqual(["v-1"]);

    // Search by name
    expect(
      filterVisitorEntries(entries, { date: "2026-12-02", query: "সাঈদ" }).map((v) => v.id),
    ).toEqual(["v-2"]);

    // Summary counts
    expect(computeGateSummary(dec2, [])).toEqual({
      totalVisitorsToday: 2,
      currentlyInside: 2,
      todayGatePasses: 0,
    });
  });

  it("3. retention cap trims visitor_entries to at most 1000 (keeping the newest 1000)", () => {
    const existing: VisitorEntry[] = Array.from({ length: VISITOR_RETENTION_LIMIT }, (_, idx) => ({
      id: `v-${idx}`,
      date: "2026-12-01",
      name: `Visitor ${idx}`,
      phone: "",
      purpose: "সাক্ষাৎ",
      meetWith: "",
      entryTime: `2026-12-01T00:00:00.000Z`,
      exitTime: null,
      status: "OUT",
      recordedBy: USER_ID,
    }));

    const newest: VisitorEntry = {
      id: "v-newest",
      date: "2026-12-02",
      name: "Newest Visitor",
      phone: "01711111111",
      purpose: "ভর্তি",
      meetWith: "অফিস",
      entryTime: "2026-12-02T06:00:00.000Z",
      exitTime: null,
      status: "IN",
      recordedBy: USER_ID,
    };

    const trimmed = appendVisitorWithRetention(existing, newest);
    expect(trimmed).toHaveLength(1000);
    expect(trimmed[0].id).toBe("v-newest");
    // Oldest entry (index 999) was dropped
    expect(trimmed.some((e) => e.id === "v-999")).toBe(false);

    // Pure markVisitorCheckedOut helper idempotency check
    const once = markVisitorCheckedOut(trimmed, "v-newest", "2026-12-02T07:00:00.000Z");
    expect(once.found).toBe(true);
    expect(once.alreadyOut).toBe(false);
    const twice = markVisitorCheckedOut(once.updatedEntries, "v-newest", "2026-12-02T08:00:00.000Z");
    expect(twice.alreadyOut).toBe(true);
    expect(twice.entry?.exitTime).toBe("2026-12-02T07:00:00.000Z");
  });

  it("4. isolates visitor entries per madrasa metadata (Madrasa A's visitors never appear in Madrasa B)", async () => {
    const { registerVisitorCheckIn, getVisitors } = await import("@/app/actions/child-safety");

    holder.madrasaId = MADRASA_A;
    const recA = await registerVisitorCheckIn({
      name: "মাদরাসা-এ এর ভিজিটর",
      phone: "01755555555",
      purpose: "অভিভাবক সাক্ষাৎ",
    });
    expect(recA.success).toBe(true);

    const listA = await getVisitors({ date: recA.data!.date });
    expect(listA).toHaveLength(1);
    expect(listA[0].name).toBe("মাদরাসা-এ এর ভিজিটর");

    // Switch tenant to MADRASA_B -> sees zero visitors from MADRASA_A
    holder.madrasaId = MADRASA_B;
    const listB = await getVisitors({ date: recA.data!.date });
    expect(listB).toEqual([]);
  });

  it("5. FOLLOWUP55 findActiveGatePass: returns WAITING match and ignores other student, date, phone, or PICKED_UP/CANCELLED passes", () => {
    const passes: StudentGatePassRecord[] = [
      {
        id: "p-picked",
        studentId: "stu-1",
        studentName: "আবদুল্লাহ",
        className: "হিফজ",
        date: "2026-12-03",
        passCode: "GP-1111",
        pickupPersonName: "পিতা",
        pickupPersonRelation: "পিতা",
        pickupPersonPhone: "01711111111",
        status: "PICKED_UP",
        pickedUpAt: "০৮:৩০ AM",
      },
      {
        id: "p-other-date",
        studentId: "stu-1",
        studentName: "আবদুল্লাহ",
        className: "হিফজ",
        date: "2026-12-02",
        passCode: "GP-2222",
        pickupPersonName: "পিতা",
        pickupPersonRelation: "পিতা",
        pickupPersonPhone: "01711111111",
        status: "WAITING",
      },
      {
        id: "p-other-student",
        studentId: "stu-2",
        studentName: "ওমর",
        className: "হিফজ",
        date: "2026-12-03",
        passCode: "GP-3333",
        pickupPersonName: "পিতা",
        pickupPersonRelation: "পিতা",
        pickupPersonPhone: "01711111111",
        status: "WAITING",
      },
      {
        id: "p-other-phone",
        studentId: "stu-1",
        studentName: "আবদুল্লাহ",
        className: "হিফজ",
        date: "2026-12-03",
        passCode: "GP-4444",
        pickupPersonName: "মামা",
        pickupPersonRelation: "মামা",
        pickupPersonPhone: "01822222222",
        status: "WAITING",
      },
      {
        id: "p-match",
        studentId: "stu-1",
        studentName: "আবদুল্লাহ",
        className: "হিফজ",
        date: "2026-12-03",
        passCode: "GP-9288",
        pickupPersonName: "পিতা",
        pickupPersonRelation: "পিতা",
        pickupPersonPhone: "01711111111",
        status: "WAITING",
      },
    ];

    const match = findActiveGatePass(passes, {
      studentId: "stu-1",
      date: "2026-12-03",
      pickupPhone: "01711111111",
    });
    expect(match?.id).toBe("p-match");
    expect(match?.passCode).toBe("GP-9288");

    // No match when phone differs and no WAITING pass for that phone
    expect(
      findActiveGatePass(passes, {
        studentId: "stu-1",
        date: "2026-12-03",
        pickupPhone: "01999999999",
      }),
    ).toBeUndefined();

    // Only PICKED_UP pass present -> returns undefined
    expect(
      findActiveGatePass([passes[0]], {
        studentId: "stu-1",
        date: "2026-12-03",
        pickupPhone: "01711111111",
      }),
    ).toBeUndefined();

    // Code-entry normalizer handles full code, lowercase, digits-only, and Bangla digits
    expect(normalizeGatePassCodeInput("GP-9288")).toBe("GP-9288");
    expect(normalizeGatePassCodeInput(" gp-9288 ")).toBe("GP-9288");
    expect(normalizeGatePassCodeInput("9288")).toBe("GP-9288");
    expect(normalizeGatePassCodeInput("৯২৮৮")).toBe("GP-9288");
    expect(normalizeGatePassCodeInput("GP9288")).toBe("GP-9288");
    expect(normalizeGatePassCodeInput("   ")).toBe("");
  });

  it("6. FOLLOWUP55 generateDailyGatePass is idempotent for WAITING passes and creates a new pass after PICKED_UP", async () => {
    const {
      generateDailyGatePass,
      verifyAndCheckoutGatePass,
      getTodayGatePasses,
    } = await import("@/app/actions/child-safety");

    const req = {
      studentId: "stu-abdullah",
      studentName: "আবদুল্লাহ আল আমিন",
      studentRoll: "1",
      className: "নূরানী ১ম",
      pickupPerson: {
        name: "মোঃ করিম",
        relation: "পিতা",
        phone: "01711223344",
      },
    };

    const first = await generateDailyGatePass(req);
    const second = await generateDailyGatePass(req);
    expect(first.success && second.success).toBe(true);
    expect(second.data?.id).toBe(first.data?.id);
    expect(second.data?.passCode).toBe(first.data?.passCode);

    const todayList = await getTodayGatePasses();
    expect(todayList).toHaveLength(1);

    // Verify unknown code -> error
    const missing = await verifyAndCheckoutGatePass("GP-0000");
    expect(missing.success).toBe(false);
    expect(missing.error).toContain("পাওয়া যায়নি");

    // Verify valid code -> PICKED_UP
    const checkedOut = await verifyAndCheckoutGatePass(first.data!.passCode);
    expect(checkedOut.success).toBe(true);
    expect(checkedOut.pass?.status).toBe("PICKED_UP");
    expect(checkedOut.pass?.pickedUpAt).toBeTruthy();

    // Verify same code again -> already-used error
    const reused = await verifyAndCheckoutGatePass(first.data!.passCode);
    expect(reused.success).toBe(false);
    expect(reused.error).toContain("ইতোমধ্যে ব্যবহার করা");

    // Generating again AFTER pickup creates a fresh WAITING pass
    const afterPickup = await generateDailyGatePass(req);
    expect(afterPickup.success).toBe(true);
    expect(afterPickup.data?.id).not.toBe(first.data?.id);
    expect(afterPickup.data?.status).toBe("WAITING");
  });
});
