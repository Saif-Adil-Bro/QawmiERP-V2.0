import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  appendVisitorWithRetention,
  computeGateSummary,
  filterVisitorEntries,
  markVisitorCheckedOut,
  VISITOR_RETENTION_LIMIT,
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
});
