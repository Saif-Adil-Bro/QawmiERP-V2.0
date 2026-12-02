import { describe, it, expect, vi, beforeEach } from "vitest";
import { pickDefaultHifzClassId } from "@/lib/hifz-utils";
import { resolveLatestBackupSummary } from "@/lib/backup-modules";
import {
  BOARD_ALL_MARHALAS,
  filterBoardRegistrations,
  type BoardStudentRegistration,
} from "@/lib/board-exam";

// Shared fake DB state for Item 1 (sessions cache invalidation) & Item 4 (public website logo)
const dbState: {
  madrasaRow: Record<string, any> | null;
  storageFiles: Array<{ name: string }>;
} = {
  madrasaRow: null,
  storageFiles: [],
};

const fakeAdminClient = {
  from: (table: string) => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      single: async () => ({
        data: table === "madrasas" ? dbState.madrasaRow : null,
        error: null,
      }),
      maybeSingle: async () => ({
        data: table === "madrasas" ? dbState.madrasaRow : null,
        error: null,
      }),
    };
    return chain;
  },
  storage: {
    from: (_bucket: string) => ({
      list: async () => ({ data: dbState.storageFiles, error: null }),
      getPublicUrl: (path: string) => ({
        data: { publicUrl: `https://storage.example.test/logos/${path}` },
      }),
    }),
  },
};

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(async () => fakeAdminClient),
}));

vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: vi.fn(async () => null),
  saveStructuredMadrasaSetting: vi.fn(async () => true),
}));

describe("FOLLOWUP37 — UX fix pack (5 regressions)", () => {
  beforeEach(() => {
    dbState.madrasaRow = null;
    dbState.storageFiles = [];
  });

  it("1. invalidateMadrasaMetadataCache clears per-request cache so post-cancel payroll reads fresh status", async () => {
    const { getMadrasaMetadata, invalidateMadrasaMetadataCache } = await import(
      "@/lib/sessions"
    );

    dbState.madrasaRow = {
      id: "m-payroll",
      registration_no: JSON.stringify({
        staff_salary_records: [{ id: "sal-1", status: "PENDING", net_salary: 15000 }],
      }),
    };

    const before = await getMadrasaMetadata("m-payroll", true);
    expect(before.staff_salary_records?.[0]?.status).toBe("PENDING");

    // Simulate direct DB update (as performed by cancelPendingSalaryRecord / finance_pay_salary RPC)
    dbState.madrasaRow = {
      id: "m-payroll",
      registration_no: JSON.stringify({
        staff_salary_records: [{ id: "sal-1", status: "CANCELLED", net_salary: 15000 }],
      }),
    };

    // Without invalidation, per-request cache would still serve PENDING; after invalidation it reads CANCELLED.
    invalidateMadrasaMetadataCache("m-payroll");

    const after = await getMadrasaMetadata("m-payroll", true);
    expect(after.staff_salary_records?.[0]?.status).toBe("CANCELLED");
  });

  it("2. pickDefaultHifzClassId selects হিফজ/Hifz when no explicit class is given, but respects explicit teacher class", () => {
    const classes = [
      { id: "cls-kafiya", name: "জামাত কাফিয়া" },
      { id: "cls-hifz", name: "হিফজ বিভাগ" },
      { id: "cls-nazera", name: "নাজেরা" },
    ];

    // Admin context (no explicit classId) -> defaults to Hifz class, NOT first class alphabetically
    expect(pickDefaultHifzClassId(classes, "")).toBe("cls-hifz");
    expect(pickDefaultHifzClassId(classes, undefined)).toBe("cls-hifz");

    // Teacher context with explicit currentClassId -> keeps precedence
    expect(pickDefaultHifzClassId(classes, "cls-kafiya")).toBe("cls-kafiya");

    // Fallback when no Hifz class exists -> first class in list
    expect(
      pickDefaultHifzClassId(
        [
          { id: "cls-1", name: "জামাত কাফিয়া" },
          { id: "cls-2", name: "মিশকাত" },
        ],
        ""
      )
    ).toBe("cls-1");
  });

  it("3. resolveLatestBackupSummary reflects newer scheduled Google Drive backup instead of 'not taken yet'", () => {
    // No local backup, successful scheduled Drive backup -> shows scheduled Drive backup
    const fromScheduledOnly = resolveLatestBackupSummary(null, {
      lastRunAt: "2026-12-02T03:00:00.000Z",
      lastSuccessAt: "2026-12-02T03:00:00.000Z",
      lastStatus: "SUCCESS",
    });
    expect(fromScheduledOnly).toEqual({
      timestamp: "2026-12-02T03:00:00.000Z",
      status: "SUCCESS",
      source: "scheduled",
    });

    // Scheduled Drive backup newer than local backup -> scheduled wins
    const scheduledNewer = resolveLatestBackupSummary(
      { timestamp: "2026-11-20T10:00:00.000Z", status: "SUCCESS" },
      {
        lastRunAt: "2026-12-02T03:00:00.000Z",
        lastSuccessAt: "2026-12-02T03:00:00.000Z",
        lastStatus: "SUCCESS",
      }
    );
    expect(scheduledNewer?.source).toBe("scheduled");
    expect(scheduledNewer?.timestamp).toBe("2026-12-02T03:00:00.000Z");

    // Local backup newer than scheduled Drive backup -> local wins
    const localNewer = resolveLatestBackupSummary(
      { timestamp: "2026-12-02T08:00:00.000Z", status: "SUCCESS" },
      {
        lastRunAt: "2026-12-02T03:00:00.000Z",
        lastSuccessAt: "2026-12-02T03:00:00.000Z",
        lastStatus: "SUCCESS",
      }
    );
    expect(localNewer?.source).toBe("local");
    expect(localNewer?.timestamp).toBe("2026-12-02T08:00:00.000Z");

    // Neither present -> null
    expect(resolveLatestBackupSummary(null, null)).toBeNull();
  });

  it("4. getMadrasaWebsiteConfig never fabricates a dead storage logo URL when no logo was uploaded", async () => {
    const { getMadrasaWebsiteConfig } = await import("@/lib/public-website-server");

    // Case A: No logo_url in column, no logo_url in metadata, no object in storage -> empty string
    dbState.madrasaRow = {
      id: "m-nologo",
      name: "টেস্ট মাদরাসা",
      address: "ঢাকা",
      phone: "01700000000",
      email: "info@test.com",
      logo_url: null,
      registration_no: JSON.stringify({ slogan: "ইলম" }),
    };
    dbState.storageFiles = [];

    const noLogoRes = await getMadrasaWebsiteConfig("m-nologo", fakeAdminClient);
    expect(noLogoRes.config.logo_url).toBe("");

    // Case B: Logo uploaded via updateMadrasaSettings (stored in registration_no JSON metadata)
    dbState.madrasaRow = {
      id: "m-metalogo",
      name: "টেস্ট মাদরাসা",
      logo_url: null,
      registration_no: JSON.stringify({ logo_url: "https://cdn.example.test/logo.png" }),
    };
    const metaLogoRes = await getMadrasaWebsiteConfig("m-metalogo", fakeAdminClient);
    expect(metaLogoRes.config.logo_url).toBe("https://cdn.example.test/logo.png");

    // Case C: Storage object actually exists in logos bucket -> publicUrl is emitted
    dbState.madrasaRow = {
      id: "m-storagelogo",
      name: "টেস্ট মাদরাসা",
      logo_url: null,
      registration_no: null,
    };
    dbState.storageFiles = [{ name: "madrasa_logo_m-storagelogo.png" }];
    const storageLogoRes = await getMadrasaWebsiteConfig("m-storagelogo", fakeAdminClient);
    expect(storageLogoRes.config.logo_url).toBe(
      "https://storage.example.test/logos/madrasa_logo_m-storagelogo.png"
    );
  });

  it("5. filterBoardRegistrations returns every marhala when BOARD_ALL_MARHALAS is selected and narrows when a specific marhala is chosen", () => {
    const mkReg = (
      id: string,
      exam_id: string,
      marhala_id: string,
      serial_no: number
    ): BoardStudentRegistration =>
      ({
        id,
        exam_id,
        marhala_id,
        student_id: `stu-${id}`,
        serial_no,
        status: "draft",
        examinee_type: "REGULAR",
      }) as BoardStudentRegistration;

    const regs = [
      mkReg("r1", "exam-1", "takmil", 1),
      mkReg("r2", "exam-1", "fazilat", 1),
      mkReg("r3", "exam-1", "tahfizul_quran", 1),
      mkReg("r4", "exam-2", "takmil", 1),
    ];

    // Default "সব মারহালা" (ALL) shows all 3 registrations for exam-1 across every marhala
    const allForExam1 = filterBoardRegistrations(regs, "exam-1", BOARD_ALL_MARHALAS);
    expect(allForExam1.map((r) => r.id).sort()).toEqual(["r1", "r2", "r3"]);

    // Selecting a specific marhala filters to only that marhala
    const onlyFazilat = filterBoardRegistrations(regs, "exam-1", "fazilat");
    expect(onlyFazilat.map((r) => r.id)).toEqual(["r2"]);
  });
});
