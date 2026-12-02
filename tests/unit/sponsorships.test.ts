import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  buildDonorStatements,
  computeSponsorshipFinancials,
  countStartedMonthlyPeriods,
  isOrphanStudent,
  ROUND18_MIGRATION_FILENAME,
  suggestDefaultSponsorshipFund,
} from "@/lib/sponsorships";

const MADRASA_A = "11111111-1111-4111-8111-111111111111";
const MADRASA_B = "22222222-2222-4222-8222-222222222222";
const DONOR_1 = "33333333-3333-4333-8333-333333333333";
const DONOR_OTHER_TENANT = "44444444-4444-4444-8444-444444444444";
const STUDENT_1 = "55555555-5555-4555-8555-555555555555";
const STUDENT_2 = "66666666-6666-4666-8666-666666666666";
const STUDENT_OTHER_TENANT = "77777777-7777-4777-8777-777777777777";
const USER_ID = "88888888-8888-4888-8888-888888888888";

type FakeState = {
  madrasaId: string;
  missingSponsorshipTable: boolean;
  studentsError?: { code?: string; message: string } | null;
  lastStudentsSelect?: string;
  donors: Array<Record<string, any>>;
  students: Array<Record<string, any>>;
  classes: Array<Record<string, any>>;
  sponsorships: Array<Record<string, any>>;
  donations: Array<Record<string, any>>;
  audits: Array<Record<string, any>>;
  addDonationCalls: FormData[];
};

const stateHolder: { current: FakeState } = {
  current: {
    madrasaId: MADRASA_A,
    missingSponsorshipTable: false,
    studentsError: null,
    lastStudentsSelect: "",
    donors: [],
    students: [],
    classes: [],
    sponsorships: [],
    donations: [],
    audits: [],
    addDonationCalls: [],
  },
};

function createFakeAdminDb() {
  let seq = 1;

  function queryTable(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      const st = stateHolder.current;

      if (st.studentsError && table === "students") {
        return {
          data: null,
          error: st.studentsError,
        };
      }

      if (st.missingSponsorshipTable && (table === "sponsorships" || table === "donations")) {
        return {
          data: null,
          error: {
            code: "42P01",
            message: 'relation "public.sponsorships" does not exist',
          },
        };
      }

      const rows: Array<Record<string, any>> = (st as any)[table] || [];

      if (pendingInsert) {
        const id = `99999999-9999-4999-8999-${String(seq++).padStart(12, "0")}`;
        const row = { id, created_at: new Date().toISOString(), ...pendingInsert };
        rows.push(row);
        return { data: mode === "many" ? [row] : row, error: null };
      }

      if (pendingUpdate) {
        const matched = rows.filter((r) => filters.every((fn) => fn(r)));
        for (const m of matched) {
          Object.assign(m, pendingUpdate);
        }
        return mode === "single" || mode === "maybeSingle"
          ? { data: matched[0] ?? null, error: null }
          : { data: matched, error: null };
      }

      const matched = rows.filter((r) => filters.every((fn) => fn(r)));
      return mode === "single" || mode === "maybeSingle"
        ? { data: matched[0] ?? null, error: null }
        : { data: matched, error: null };
    };

    const builder: any = {
      select: (cols?: string) => {
        if (table === "students" && cols) {
          stateHolder.current.lastStudentsSelect = cols;
        }
        return builder;
      },
      insert: (payload: any) => {
        pendingInsert = payload;
        return builder;
      },
      update: (payload: any) => {
        pendingUpdate = payload;
        return builder;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      neq: (col: string, val: any) => {
        filters.push((r) => r[col] !== val);
        return builder;
      },
      not: (col: string, op: string, val: any) => {
        if (op === "is" && val === null) {
          filters.push((r) => r[col] !== null && r[col] !== undefined);
        }
        return builder;
      },
      order: () => builder,
      single: () => run("single"),
      maybeSingle: () => run("maybeSingle"),
      then: (resolve: any, reject: any) => run("many").then(resolve, reject),
    };
    return builder;
  }

  return {
    from(table: string) {
      return queryTable(table);
    },
  };
}

const fakeDb = createFakeAdminDb();

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => fakeDb),
  createAdminClient: vi.fn(async () => fakeDb),
  getAuthUser: vi.fn(async () => ({ id: USER_ID, email: "admin@test.com" })),
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: vi.fn(async () => stateHolder.current.madrasaId),
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: vi.fn(async () => ({
    allowed: true,
    madrasaId: stateHolder.current.madrasaId,
    userId: USER_ID,
    actorEmail: "admin@test.com",
    actorName: "Muhtamim",
  })),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async () => ({
    student_profiles: {
      [STUDENT_1]: { is_orphan: true, student_category: "ORPHAN" },
      [STUDENT_2]: { is_orphan: true, student_category: "ORPHAN" },
    },
  })),
  hydrateStudentWithMetadata: vi.fn((s: any, meta: any) => ({
    ...s,
    ...(meta?.student_profiles?.[s.id] || {}),
  })),
}));

vi.mock("@/lib/getMadrasaInfo", () => ({
  getMadrasaInfo: vi.fn(async () => ({ name: "জামিয়া টেস্ট", address: "ঢাকা", phone: "01700000000" })),
  toPublicMadrasaInfo: vi.fn((info: any) => info),
}));

vi.mock("@/app/actions/fundraising", () => ({
  saveLifeMemberDonor: vi.fn(async () => ({ success: true, id: DONOR_1 })),
}));

vi.mock("@/app/actions/zakat", () => ({
  getFunds: vi.fn(async () => [
    { id: "fund-general", name: "সাধারণ ফান্ড", is_active: true, allow_deposit: true },
    { id: "fund-lillah", name: "লিল্লাহ ফান্ড", is_active: true, allow_deposit: true },
  ]),
  addDonation: vi.fn(async (_prev: any, formData: FormData) => {
    stateHolder.current.addDonationCalls.push(formData);
    return {
      success: true,
      donation: {
        id: "don-1",
        receipt_no: "ZR-0001",
        amount: Number(formData.get("amount")),
        sponsorship_id: formData.get("sponsorship_id"),
      },
    };
  }),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async (evt: Record<string, any>) => {
    stateHolder.current.audits.push(evt);
    return { success: true };
  }),
}));

describe("FOLLOWUP39 — Orphan Sponsorship (এতিম স্পনসর / কাফিল)", () => {
  beforeEach(() => {
    stateHolder.current = {
      madrasaId: MADRASA_A,
      missingSponsorshipTable: false,
      donors: [
        { id: DONOR_1, madrasa_id: MADRASA_A, name: "আলহাজ্ব করিম", phone: "01711111111", address: "ঢাকা", donor_type: "Monthly" },
        { id: DONOR_OTHER_TENANT, madrasa_id: MADRASA_B, name: "অন্য মাদরাসার দাতা", phone: "01800000000", address: "", donor_type: "Monthly" },
      ],
      students: [
        { id: STUDENT_1, madrasa_id: MADRASA_A, first_name: "আব্দুল্লাহ", last_name: "আলম", roll_number: "1", class_id: "cls-1", status: "ACTIVE" },
        { id: STUDENT_2, madrasa_id: MADRASA_A, first_name: "যায়িদ", last_name: "হাসান", roll_number: "2", class_id: "cls-1", status: "ACTIVE" },
        { id: STUDENT_OTHER_TENANT, madrasa_id: MADRASA_B, first_name: "অন্য", last_name: "ছাত্র", roll_number: "1", class_id: "cls-2", status: "ACTIVE" },
      ],
      classes: [{ id: "cls-1", madrasa_id: MADRASA_A, name: "হিফজ বিভাগ" }],
      sponsorships: [],
      donations: [],
      audits: [],
      addDonationCalls: [],
    };
  });

  it("1. computes due accurately across mid-month start, ended sponsorship, future start, VOID exclusion, and overpayment clamping to 0", () => {
    // Mid-month start: Oct 15 -> Dec 02 = 3 started months (Oct, Nov, Dec)
    expect(countStartedMonthlyPeriods("2026-10-15", "2026-12-02")).toBe(3);

    // Future start: Dec 15 vs Dec 02 = 0 started months
    expect(countStartedMonthlyPeriods("2026-12-15", "2026-12-02")).toBe(0);

    // Ended sponsorship stops accruing after end_date (Jan 10 -> Mar 05 = 3 months even in Dec)
    expect(countStartedMonthlyPeriods("2026-01-10", "2026-12-02", "2026-03-05")).toBe(3);

    // Partial payment + VOID donation excluded
    const fin1 = computeSponsorshipFinancials(
      { id: "sp-1", monthly_amount: 2000, start_date: "2026-10-15", end_date: null, status: "active" },
      [
        { id: "d1", sponsorship_id: "sp-1", amount: 2500, donation_date: "2026-11-05", status: "COMPLETED" },
        { id: "d2", sponsorship_id: "sp-1", amount: 1000, donation_date: "2026-12-01", status: "VOID" },
      ],
      "2026-12-02",
    );
    expect(fin1).toMatchObject({
      monthsStarted: 3,
      expected: 6000,
      paid: 2500,
      due: 3500,
      thisMonthExpected: 2000,
      thisMonthPaid: 0,
      thisMonthDue: 2000,
    });

    // Overpayment clamps due to 0 (never negative)
    const finOverpaid = computeSponsorshipFinancials(
      { id: "sp-2", monthly_amount: 2000, start_date: "2026-10-15", end_date: null, status: "active" },
      [{ id: "d3", sponsorship_id: "sp-2", amount: 9000, donation_date: "2026-12-01", status: "COMPLETED" }],
      "2026-12-02",
    );
    expect(finOverpaid.expected).toBe(6000);
    expect(finOverpaid.paid).toBe(9000);
    expect(finOverpaid.due).toBe(0);
    expect(finOverpaid.thisMonthDue).toBe(0);

    // Lillah fund is suggested by default; orphan marker supports both is_orphan and ORPHAN category
    expect(
      suggestDefaultSponsorshipFund([
        { id: "fund-general", name: "সাধারণ ফান্ড" },
        { id: "fund-lillah", name: "লিল্লাহ ফান্ড" },
      ])?.id,
    ).toBe("fund-lillah");
    expect(isOrphanStudent({ is_orphan: true })).toBe(true);
    expect(isOrphanStudent({ student_category: "ORPHAN" })).toBe(true);
    expect(isOrphanStudent({ is_orphan: false, student_category: "RESIDENTIAL" })).toBe(false);
  });

  it("2. enforces one-active-per-student guard, allows donor to sponsor multiple students, moves NO money on lifecycle changes, and writes audit logs", async () => {
    const { createSponsorship, updateSponsorshipStatus } = await import("@/app/actions/sponsorships");

    // Create active sponsorship for STUDENT_1
    const c1 = await createSponsorship({
      donorId: DONOR_1,
      studentId: STUDENT_1,
      monthlyAmount: 2000,
      startDate: "2026-10-15",
    });
    expect(c1.success).toBe(true);
    expect(stateHolder.current.addDonationCalls).toHaveLength(0);
    expect(stateHolder.current.audits[0]?.action).toBe("SPONSORSHIP_CREATED");

    // Second active sponsorship for SAME student is refused
    const cDup = await createSponsorship({
      donorId: DONOR_1,
      studentId: STUDENT_1,
      monthlyAmount: 2500,
      startDate: "2026-12-01",
    });
    expect(cDup.error).toContain("ইতিমধ্যেই একজন সক্রিয় কাফিল");

    // Same donor CAN sponsor a SECOND student (STUDENT_2)
    const c2 = await createSponsorship({
      donorId: DONOR_1,
      studentId: STUDENT_2,
      monthlyAmount: 1500,
      startDate: "2026-11-01",
    });
    expect(c2.success).toBe(true);

    // Pause -> Resume -> End lifecycle writes exact audit actions and moves NO money
    const sp1Id = c1.sponsorship!.id;
    const pRes = await updateSponsorshipStatus({ sponsorshipId: sp1Id, status: "paused" });
    expect(pRes.success).toBe(true);
    expect(stateHolder.current.audits.map((a) => a.action)).toContain("SPONSORSHIP_PAUSED");

    const rRes = await updateSponsorshipStatus({ sponsorshipId: sp1Id, status: "active" });
    expect(rRes.success).toBe(true);
    expect(stateHolder.current.audits.map((a) => a.action)).toContain("SPONSORSHIP_RESUMED");

    const eRes = await updateSponsorshipStatus({
      sponsorshipId: sp1Id,
      status: "ended",
      endDate: "2026-12-02",
    });
    expect(eRes.success).toBe(true);
    expect(eRes.sponsorship?.end_date).toBe("2026-12-02");
    expect(stateHolder.current.audits.map((a) => a.action)).toContain("SPONSORSHIP_ENDED");
    expect(stateHolder.current.addDonationCalls).toHaveLength(0);

    // After ending sp1, STUDENT_1 can receive a new active sponsorship
    const cAfterEnd = await createSponsorship({
      donorId: DONOR_1,
      studentId: STUDENT_1,
      monthlyAmount: 2200,
      startDate: "2026-12-02",
    });
    expect(cAfterEnd.success).toBe(true);
  });

  it("3. recordSponsorshipPayment delegates to existing addDonation seam EXACTLY ONCE with sponsorship_id and donor_id", async () => {
    const { createSponsorship, recordSponsorshipPayment } = await import("@/app/actions/sponsorships");

    const created = await createSponsorship({
      donorId: DONOR_1,
      studentId: STUDENT_1,
      monthlyAmount: 2000,
      startDate: "2026-11-01",
    });
    expect(created.success).toBe(true);
    const spId = created.sponsorship!.id;
    const auditCountBeforePay = stateHolder.current.audits.length;

    const payRes = await recordSponsorshipPayment({
      sponsorshipId: spId,
      amount: 2000,
      fundId: "fund-lillah",
      fundName: "লিল্লাহ ফান্ড",
      donationDate: "2026-12-02",
      paymentMethod: "Cash",
    });

    expect(payRes.success).toBe(true);
    expect(stateHolder.current.addDonationCalls).toHaveLength(1);
    const sentForm = stateHolder.current.addDonationCalls[0];
    expect(sentForm.get("sponsorship_id")).toBe(spId);
    expect(sentForm.get("donor_id")).toBe(DONOR_1);
    expect(sentForm.get("fund_id")).toBe("fund-lillah");
    expect(sentForm.get("amount")).toBe("2000");
    // No duplicate audit written by recordSponsorshipPayment (addDonation writes DONATION_RECEIPT_CREATED once)
    expect(stateHolder.current.audits.length).toBe(auditCountBeforePay);
  });

  it("4. enforces strict tenant scoping on donor, student, status updates, and payments", async () => {
    const { createSponsorship, updateSponsorshipStatus, recordSponsorshipPayment } = await import(
      "@/app/actions/sponsorships"
    );

    // Donor from another madrasa rejected
    const badDonor = await createSponsorship({
      donorId: DONOR_OTHER_TENANT,
      studentId: STUDENT_1,
      monthlyAmount: 2000,
      startDate: "2026-12-01",
    });
    expect(badDonor.error).toContain("এই প্রতিষ্ঠানের নয়");

    // Student from another madrasa rejected
    const badStudent = await createSponsorship({
      donorId: DONOR_1,
      studentId: STUDENT_OTHER_TENANT,
      monthlyAmount: 2000,
      startDate: "2026-12-01",
    });
    expect(badStudent.error).toContain("এই প্রতিষ্ঠানের নয়");

    // Seed a sponsorship belonging to MADRASA_B
    const foreignSpId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    stateHolder.current.sponsorships.push({
      id: foreignSpId,
      madrasa_id: MADRASA_B,
      donor_id: DONOR_OTHER_TENANT,
      student_id: STUDENT_OTHER_TENANT,
      monthly_amount: 3000,
      start_date: "2026-11-01",
      end_date: null,
      status: "active",
    });

    // Caller in MADRASA_A cannot update or pay MADRASA_B's sponsorship
    const updForeign = await updateSponsorshipStatus({
      sponsorshipId: foreignSpId,
      status: "ended",
    });
    expect(updForeign.error).toContain("পাওয়া যায়নি");

    const payForeign = await recordSponsorshipPayment({
      sponsorshipId: foreignSpId,
      amount: 3000,
      fundId: "fund-lillah",
    });
    expect(payForeign.error).toContain("পাওয়া যায়নি");
    expect(stateHolder.current.addDonationCalls).toHaveLength(0);
  });

  it("5. handles pre-migration state cleanly without crashing when Round 18 table is absent", async () => {
    stateHolder.current.missingSponsorshipTable = true;
    const {
      getSponsorshipWorkspaceData,
      createSponsorship,
      updateSponsorshipStatus,
      recordSponsorshipPayment,
    } = await import("@/app/actions/sponsorships");

    const ws = await getSponsorshipWorkspaceData("2026-12-02");
    expect(ws.migrationMissing).toBe(true);
    expect(ws.sponsorships).toEqual([]);
    expect(ws.orphanStudents).toHaveLength(2);
    expect(buildDonorStatements(ws.sponsorships)).toEqual([]);

    const cRes = await createSponsorship({
      donorId: DONOR_1,
      studentId: STUDENT_1,
      monthlyAmount: 2000,
      startDate: "2026-12-01",
    });
    expect(cRes.error).toContain(ROUND18_MIGRATION_FILENAME);

    const uRes = await updateSponsorshipStatus({
      sponsorshipId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      status: "paused",
    });
    expect(uRes.error).toContain(ROUND18_MIGRATION_FILENAME);

    const pRes = await recordSponsorshipPayment({
      sponsorshipId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      amount: 2000,
      fundId: "fund-lillah",
    });
    expect(pRes.error).toContain(ROUND18_MIGRATION_FILENAME);
  });

  it("6. surfaces students query error visibly (instead of silent empty list) and selects only valid students columns", async () => {
    const { getSponsorshipWorkspaceData } = await import("@/app/actions/sponsorships");

    // Normal empty students list -> no error
    stateHolder.current.students = [];
    stateHolder.current.studentsError = null;
    const emptyOk = await getSponsorshipWorkspaceData("2026-12-02");
    expect(emptyOk.error).toBeNull();
    expect(emptyOk.allStudents).toEqual([]);
    // Verify students select does NOT request non-existent `status` column
    const selectedCols = String(stateHolder.current.lastStudentsSelect || "")
      .split(",")
      .map((c) => c.trim());
    expect(selectedCols).not.toContain("status");

    // Simulated PostgREST error on students query -> surfaced as Bengali error & logged
    stateHolder.current.studentsError = {
      code: "42703",
      message: 'column students.status does not exist',
    };
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const errRes = await getSponsorshipWorkspaceData("2026-12-02");
      expect(errRes.error).toBe("শিক্ষার্থীদের তালিকা লোড করা যায়নি।");
      expect(errSpy).toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });
});
