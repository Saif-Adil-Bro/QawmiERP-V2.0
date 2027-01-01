import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import {
  canApproveZakatOrFundraising,
  canManageZakatOrFundraising,
  canReadZakatOrFundraising,
  financeActionErrorStatus,
  fundraisingApprovePermissions,
  fundraisingDeletePermissions,
  fundraisingManagePermissions,
  zakatDeletePermissions,
  zakatManagePermissions,
} from "@/lib/finance/access";
import { DEFAULT_ONLINE_DONATION_SETTINGS } from "@/lib/fundraising-types";
import { computeSponsorshipFinancials } from "@/lib/sponsorships";
import { validateMobileDonorWrite } from "@/lib/finance/mobile-donors";

const MADRASA_A = "11111111-1111-4111-8111-111111111111";
const MADRASA_B = "22222222-2222-4222-8222-222222222222";
const USER_ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DONOR_1 = "33333333-3333-4333-8333-333333333333";
const SP_1 = "44444444-4444-4444-8444-444444444444";

const mockState = {
  guardMode: "admin" as "admin" | "guardian" | "student" | "teacher" | "create_only" | "edit_only",
  authUser: { id: USER_ADMIN, email: "admin@test.com" } as any,
  authMadrasaId: MADRASA_A as string | null,
  defaultMadrasaId: MADRASA_A as string | null,
  clientIp: "198.51.100.10",
  metadataByTenant: {} as Record<string, any>,
  donations: [] as any[],
  donors: [] as any[],
  sponsorships: [] as any[],
  zakatFunds: [] as any[],
  rpcReceiveCalls: 0,
  glFailNext: false,
  glPostCalls: 0,
  glPendingSyncCalls: [] as any[],
  glClearSyncCalls: [] as any[],
  auditEvents: [] as any[],
  smsCalls: [] as any[],
  lastWriteGuardModules: [] as string[],
};

function makeFakeDb() {
  let seq = 1;
  const DEFAULT_FUND_MAP: Record<string, any> = {
    "fund-general": {
      id: "fund-general",
      code: "GEN",
      category: "General",
      name: "সাধারণ ফান্ড (General Fund)",
      is_active: true,
    },
    "fund-lillah": {
      id: "fund-lillah",
      code: "LIL",
      category: "Lillah",
      name: "লিল্লাহ বোর্ডিং ফান্ড (Lillah Fund)",
      is_active: true,
    },
    "fund-zakat": {
      id: "fund-zakat",
      code: "ZKT",
      category: "Zakat",
      name: "যাকাত ফান্ড (Zakat Fund)",
      is_active: true,
    },
    "fund-fitra": {
      id: "fund-fitra",
      code: "FTR",
      category: "Fitra",
      name: "ফিতরা ও সদকা ফান্ড (Fitra & Sadaqah)",
      is_active: true,
    },
  };
  return {
    rpc: vi.fn(async (fnName: string, args: any) => {
      if (fnName === "finance_posting_fund") {
        const f = DEFAULT_FUND_MAP[String(args?.p_id || "")];
        if (!f) return { data: null, error: { message: "সক্রিয় ফান্ডের সঠিক আইডি নির্বাচন করুন।" } };
        return { data: f, error: null };
      }
      if (fnName === "finance_receive_donation") {
        mockState.rpcReceiveCalls += 1;
        const r = args?.p_receipt || {};
        const inserted = {
          id: `99999999-9999-4999-8999-${String(seq++).padStart(12, "0")}`,
          madrasa_id: args.t,
          donor_id: r.donor_id || null,
          amount: Number(r.amount),
          fund_id: r.fund_id,
          fund_name: r.fund_name,
          donation_type: r.donation_type || r.fund_name,
          donation_date: r.donation_date,
          receipt_no: r.receipt_no,
          notes: r.notes || "",
          status: "COMPLETED",
        };
        mockState.donations.push(inserted);
        return { data: { receipt: inserted, donor: null }, error: null };
      }
      if (fnName === "finance_replace_sources") {
        const tenant = args.p_tenant;
        const after = args.p_after || {};
        mockState.metadataByTenant[tenant] = {
          ...(mockState.metadataByTenant[tenant] || {}),
          ...after,
        };
        return { data: null, error: null };
      }
      return { data: null, error: null };
    }),
    from: (table: string) => {
      const filters: Array<(row: any) => boolean> = [];
      let pendingUpdate: any = null;
      const getRows = (): any[] => {
        if (table === "donations") return mockState.donations;
        if (table === "donors") return mockState.donors;
        if (table === "sponsorships") return mockState.sponsorships;
        if (table === "zakat_funds") return mockState.zakatFunds;
        return [];
      };
      const exec = async (mode: "many" | "single" | "maybeSingle") => {
        const rows = getRows().filter((r) => filters.every((f) => f(r)));
        if (pendingUpdate) {
          for (const row of rows) Object.assign(row, pendingUpdate);
        }
        if (mode === "single" || mode === "maybeSingle") {
          return { data: rows[0] ?? null, error: null };
        }
        return { data: rows, error: null };
      };
      const builder: any = {
        select: () => builder,
        update: (val: any) => {
          pendingUpdate = val;
          return builder;
        },
        delete: () => builder,
        eq: (col: string, val: any) => {
          filters.push((r) => r[col] === val);
          return builder;
        },
        neq: (col: string, val: any) => {
          filters.push((r) => r[col] !== val);
          return builder;
        },
        ilike: (col: string, pattern: string) => {
          const needle = String(pattern).replace(/^%|%$/g, "").toLowerCase();
          filters.push((r) => String(r[col] || "").toLowerCase().includes(needle));
          return builder;
        },
        not: (col: string, op: string, val: any) => {
          if (op === "is" && val === null) {
            filters.push((r) => r[col] !== null && r[col] !== undefined);
          }
          return builder;
        },
        gt: (col: string, val: any) => {
          filters.push((r) => String(r[col] ?? "") > String(val ?? ""));
          return builder;
        },
        gte: () => builder,
        lte: () => builder,
        order: () => builder,
        range: () => builder,
        limit: () => builder,
        single: () => exec("single"),
        maybeSingle: () => exec("maybeSingle"),
        then: (resolve: any, reject: any) => exec("many").then(resolve, reject),
      };
      return builder;
    },
  };
}

const fakeDb = makeFakeDb();

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({
    get: (name: string) => (name.toLowerCase() === "x-forwarded-for" ? mockState.clientIp : null),
  })),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => fakeDb),
  createAdminClient: vi.fn(async () => fakeDb),
  getAuthUser: vi.fn(async () => mockState.authUser),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(async () => fakeDb),
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: vi.fn(async () => mockState.authMadrasaId),
}));

vi.mock("@/lib/madrasa-default", () => ({
  getDefaultMadrasaId: vi.fn(async () => mockState.defaultMadrasaId),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async (tenant: string) => mockState.metadataByTenant[tenant] || {}),
  saveMadrasaMetadata: vi.fn(async (tenant: string, patch: any) => {
    mockState.metadataByTenant[tenant] = {
      ...(mockState.metadataByTenant[tenant] || {}),
      ...patch,
    };
    return { success: true };
  }),
  hydrateStudentWithMetadata: vi.fn((s: any) => s),
}));

vi.mock("@/lib/getMadrasaInfo", () => ({
  getMadrasaInfo: vi.fn(async () => ({ name: "টেস্ট মাদরাসা", address: "ঢাকা", phone: "01700000000" })),
  toPublicMadrasaInfo: vi.fn((i: any) => i),
}));

vi.mock("@/lib/data-access-guards", () => ({
  getCurrentUserMaskingContext: vi.fn(async () => ({ allowUnmasked: true })),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async (evt: any) => {
    mockState.auditEvents.push(evt);
    return { success: true };
  }),
}));

vi.mock("@/lib/sms", () => ({
  sendSMS: vi.fn(async (phone: string, msg: string) => {
    mockState.smsCalls.push({ phone, msg });
    return { success: true };
  }),
}));

vi.mock("@/lib/finance/double-entry-server", () => ({
  postGlForDonation: vi.fn(async () => {
    mockState.glPostCalls += 1;
    if (mockState.glFailNext) {
      return { ok: false, error: "GL_DB_TIMEOUT" };
    }
    return { ok: true, entryId: "gl-entry-1" };
  }),
  recordGlPendingSync: vi.fn(async (params: any) => {
    mockState.glPendingSyncCalls.push(params);
    return { recorded: true };
  }),
  clearGlPendingSync: vi.fn(async (madrasaId: string, sourceType: string, sourceId: string) => {
    mockState.glClearSyncCalls.push({ madrasaId, sourceType, sourceId });
    return { cleared: true };
  }),
}));

vi.mock("@/lib/action-authorization", async () => {
  const actual = await vi.importActual<typeof import("@/lib/action-authorization")>(
    "@/lib/action-authorization",
  );
  return {
    ...actual,
    writeGuard: vi.fn(async (moduleKey: string) => {
      mockState.lastWriteGuardModules.push(moduleKey);
      const mode = mockState.guardMode;
      if (mode === "guardian" || mode === "student" || mode === "teacher") {
        const error = "এই মডিউলে প্রবেশের অনুমতি আপনার নেই।";
        return { allowed: false, error, fallback: { error } };
      }
      if (mode === "create_only") {
        const blockedForCreateOnly = new Set([
          "zakatEdit",
          "zakatDelete",
          "zakatApprove",
          "zakatManage",
          "fundraisingEdit",
          "fundraisingDelete",
          "fundraisingApprove",
          "fundraisingManage",
          "financeDelete",
          "financeManage",
        ]);
        if (blockedForCreateOnly.has(moduleKey)) {
          const error = "এই কাজের অনুমতি আপনার নেই।";
          return { allowed: false, error, fallback: { error } };
        }
        return {
          allowed: true,
          userId: USER_ADMIN,
          madrasaId: MADRASA_A,
          actorRole: "staff",
          roles: ["staff"],
          permissions: ["finance.create", "zakat.create", "fundraising.create"],
          deniedPermissions: [],
          logAudit: vi.fn(async () => ({ success: true, storage: "sql" as const })),
        };
      }
      if (mode === "edit_only") {
        const blockedForEditOnly = new Set([
          "zakatDelete",
          "zakatApprove",
          "zakatManage",
          "fundraisingDelete",
          "fundraisingApprove",
          "fundraisingManage",
        ]);
        if (blockedForEditOnly.has(moduleKey)) {
          const error = "এই কাজের অনুমতি আপনার নেই।";
          return { allowed: false, error, fallback: { error } };
        }
      }
      return {
        allowed: true,
        userId: USER_ADMIN,
        madrasaId: MADRASA_A,
        actorRole: "admin",
        roles: ["admin"],
        permissions: [
          "zakat.view",
          "zakat.create",
          "zakat.edit",
          "zakat.delete",
          "zakat.approve",
          "zakat.manage",
          "fundraising.view",
          "fundraising.create",
          "fundraising.edit",
          "fundraising.delete",
          "fundraising.approve",
          "fundraising.manage",
          "finance.view",
          "finance.manage",
        ],
        deniedPermissions: [],
        logAudit: vi.fn(async () => ({ success: true, storage: "sql" as const })),
      };
    }),
  };
});

describe("FOLLOWUP153 — Zakat, Donors, Sponsors, Mahfil, Qurbani & Online Donation Security", () => {
  beforeEach(() => {
    mockState.guardMode = "admin";
    mockState.authUser = { id: USER_ADMIN, email: "admin@test.com" };
    mockState.authMadrasaId = MADRASA_A;
    mockState.defaultMadrasaId = MADRASA_A;
    mockState.clientIp = "198.51.100.10";
    mockState.metadataByTenant = {
      [MADRASA_A]: {
        mahfils: [],
        online_donations: [],
        online_donation_settings: {
          bkash_number: "01711111111",
          bkash_type: "Personal",
          is_online_enabled: true,
        },
        payment_gateway_config: {
          is_enabled: true,
          active_provider: "SSLCOMMERZ",
          sandbox_mode: true,
          store_id: "test_store",
          store_password: "test_password",
          enabled_methods: {
            bkash: true,
            nagad: false,
            rocket: true,
            islami_bank: true,
            cards: true,
          },
        },
      },
      [MADRASA_B]: {
        online_donation_settings: {
          bkash_number: "01899999999",
          bkash_type: "Merchant",
          is_online_enabled: true,
        },
      },
    };
    mockState.donations = [
      {
        id: "don-existing-1",
        madrasa_id: MADRASA_A,
        donor_id: DONOR_1,
        amount: 500,
        fund_id: "fund-general",
        fund_name: "সাধারণ ফান্ড (General Fund)",
        donation_date: "2026-04-01",
        receipt_no: `ZR-${new Date().getFullYear()}-0001`,
        notes: "",
        status: "COMPLETED",
      },
    ];
    mockState.donors = [
      { id: DONOR_1, madrasa_id: MADRASA_A, name: "আলহাজ্ব করিম", phone: "01711223344" },
    ];
    mockState.sponsorships = [
      {
        id: SP_1,
        madrasa_id: MADRASA_A,
        donor_id: DONOR_1,
        student_id: "55555555-5555-4555-8555-555555555555",
        monthly_amount: 2000,
        start_date: "2026-01-10",
        end_date: null,
        status: "paused",
        updated_at: "2026-02-15T10:00:00.000Z",
      },
    ];
    mockState.zakatFunds = [];
    mockState.rpcReceiveCalls = 0;
    mockState.glFailNext = false;
    mockState.glPostCalls = 0;
    mockState.glPendingSyncCalls = [];
    mockState.glClearSyncCalls = [];
    mockState.auditEvents = [];
    mockState.smsCalls = [];
    mockState.lastWriteGuardModules = [];
  });

  it("1. denies guardian/student/teacher on getDonations, getFunds, getSponsorshipWorkspaceData and canReadZakatOrFundraising", async () => {
    for (const deniedRole of ["guardian", "parent", "student", "teacher"] as const) {
      expect(canReadZakatOrFundraising([deniedRole], ["zakat.view", "fundraising.view", "finance.view"])).toBe(false);
      expect(canApproveZakatOrFundraising([deniedRole], ["zakat.approve", "fundraising.approve"])).toBe(false);
      expect(canManageZakatOrFundraising([deniedRole], ["zakat.manage", "fundraising.manage"])).toBe(false);
    }

    mockState.guardMode = "guardian";
    const { getDonations, getFunds } = await import("@/app/actions/zakat");
    const { getSponsorshipWorkspaceData } = await import("@/app/actions/sponsorships");

    await expect(getFunds(MADRASA_A)).rejects.toThrow(/অনুমতি/);
    await expect(getDonations()).rejects.toThrow(/অনুমতি/);
    await expect(getSponsorshipWorkspaceData()).rejects.toThrow(/অনুমতি/);

    mockState.guardMode = "teacher";
    await expect(getSponsorshipWorkspaceData()).rejects.toThrow(/অনুমতি/);
  });

  it("2. blocks finance.create-only from delete/approve/manage operations, isolates fee.view, and lets explicit deny override role", async () => {
    // fee.view alone MUST NOT grant zakat/fundraising read access
    expect(canReadZakatOrFundraising(["staff"], ["fee.view"])).toBe(false);
    expect(canReadZakatOrFundraising(["staff"], ["zakat.view"])).toBe(true);

    // Explicit deny beats role fallback
    expect(canReadZakatOrFundraising(["accountant"], ["zakat.view"], ["zakat.view"])).toBe(false);
    expect(canApproveZakatOrFundraising(["admin"], [], ["fundraising.approve"])).toBe(false);
    expect(canManageZakatOrFundraising(["admin"], [], ["fundraising.manage"])).toBe(false);

    // Create permissions are absent from delete/approve/manage tiers
    for (const tier of [
      zakatDeletePermissions,
      zakatManagePermissions,
      fundraisingDeletePermissions,
      fundraisingApprovePermissions,
      fundraisingManagePermissions,
    ]) {
      expect(tier).not.toContain("finance.create");
      expect(tier).not.toContain("zakat.create");
      expect(tier).not.toContain("fundraising.create");
      expect(tier).not.toContain("fee.create");
    }

    mockState.guardMode = "create_only";
    const { deleteDonor } = await import("@/app/actions/zakat");
    const {
      deleteMahfilSettlement,
      updateOnlineDonationStatus,
      saveOnlineDonationSettings,
    } = await import("@/app/actions/fundraising");
    const { updateSponsorshipStatus } = await import("@/app/actions/sponsorships");

    expect((await deleteDonor(DONOR_1)).error).toBeTruthy();
    expect((await deleteMahfilSettlement("m1", "s1")).error).toBeTruthy();
    expect((await updateOnlineDonationStatus("od1", "VERIFIED")).error).toBeTruthy();
    expect((await saveOnlineDonationSettings({ bkash_number: "01700000000" })).error).toBeTruthy();
    expect((await updateSponsorshipStatus({ sponsorshipId: SP_1, status: "ended" })).error).toBeTruthy();

    // Mobile donor hard-delete blocked with 409 DONOR_HAS_RECEIPTS when donor has donations
    const delCheck = await validateMobileDonorWrite({
      db: fakeDb as any,
      tenant: MADRASA_A,
      actor: USER_ADMIN,
      ctx: { madrasaId: MADRASA_A } as any,
      id: DONOR_1,
      operation: "delete",
      payload: {},
    });
    expect(delCheck?.status).toBe(409);
  });

  it("3. exposes NO fake bKash/Nagad/bank numbers or hardcoded madrasa title in public donate defaults", () => {
    expect(DEFAULT_ONLINE_DONATION_SETTINGS.bkash_number).toBe("");
    expect(DEFAULT_ONLINE_DONATION_SETTINGS.nagad_number).toBe("");
    expect(DEFAULT_ONLINE_DONATION_SETTINGS.rocket_number).toBe("");
    expect(DEFAULT_ONLINE_DONATION_SETTINGS.bank_account_no).toBe("");
    expect(DEFAULT_ONLINE_DONATION_SETTINGS.bank_account_name).toBe("");
    expect(DEFAULT_ONLINE_DONATION_SETTINGS.bank_name).toBe("");

    const clientSrc = fs.readFileSync(
      path.join(process.cwd(), "app/portal/donate/PublicDonateClient.tsx"),
      "utf8",
    );
    expect(clientSrc).toContain("এখনো সেট করা হয়নি");
    expect(clientSrc).not.toContain("01711-000000");
  });

  it("4. blocks cross-tenant getOnlineDonationSettings enumeration and returns null from getSafeMadrasaId when unauthenticated", async () => {
    const { getSafeMadrasaId, getOnlineDonationSettings } = await import("@/app/actions/fundraising");

    // Unauthenticated caller must NEVER receive a tenant UUID
    mockState.authUser = null;
    mockState.authMadrasaId = null;
    expect(await getSafeMadrasaId()).toBeNull();

    // Unauthenticated cross-tenant enumeration returns defaults (not MADRASA_B's private bKash)
    const unauthEnum = await getOnlineDonationSettings(MADRASA_B);
    expect(unauthEnum.bkash_number).not.toBe("01899999999");

    // Authenticated user in MADRASA_A cannot enumerate MADRASA_B settings
    mockState.authUser = { id: USER_ADMIN, email: "admin@test.com" };
    mockState.authMadrasaId = MADRASA_A;
    const crossEnum = await getOnlineDonationSettings(MADRASA_B);
    expect(crossEnum.bkash_number).toBe("");
  });

  it("5. blocks fitra and lillah funds for general expenses, bazar, and mahfil_deficit in TS and SQL migration", async () => {
    const { postingFund } = await import("@/lib/finance/funds");

    for (const restrictedId of ["fund-fitra", "fund-lillah", "fund-zakat"]) {
      await expect(postingFund(MADRASA_A, restrictedId, "mahfil_deficit")).rejects.toThrow();
      await expect(postingFund(MADRASA_A, restrictedId, "bazar")).rejects.toThrow();
      await expect(postingFund(MADRASA_A, restrictedId, "expense", "Utilities", "Student A")).rejects.toThrow();
      await expect(postingFund(MADRASA_A, restrictedId, "expense", "Food", "")).rejects.toThrow();
      // Allowed: deposit and Food expense with beneficiary
      const dep = await postingFund(MADRASA_A, restrictedId, "deposit");
      expect(dep.id).toBe(restrictedId);
      const food = await postingFund(MADRASA_A, restrictedId, "expense", "Food", "এতিম ছাত্র");
      expect(food.id).toBe(restrictedId);
    }

    const migrationSql = fs.readFileSync(
      path.join(process.cwd(), "supabase_followup153_zakat_fundraising_hardening.sql"),
      "utf8",
    );
    expect(migrationSql).toContain("CREATE OR REPLACE FUNCTION public.finance_is_restricted");
    expect(migrationSql).toContain("fitra");
    expect(migrationSql).toContain("lillah");
    expect(migrationSql).toContain("kaffara");
    expect(migrationSql).toContain("ফিতরা");
    expect(migrationSql).toContain("লিল্লাহ");
    expect(migrationSql).toContain("CREATE OR REPLACE FUNCTION public.finance_receive_donation");
    expect(migrationSql).toContain("REVOKE ALL ON FUNCTION public.finance_is_restricted");
  });

  it("6. blocks settling a Zakat coupon book Mahfil surplus into General fund", async () => {
    mockState.metadataByTenant[MADRASA_A].mahfils = [
      {
        id: "mhf-zakat-1",
        title: "বার্ষিক মাহফিল",
        year: "2026",
        status: "COMPLETED",
        receipt_books: [
          {
            id: "bk-1",
            book_no: "Z-01",
            category: "যাকাত",
            total_collected: 15000,
            is_deposited: true,
          },
        ],
        transactions: [],
        settlements: [],
      },
    ];

    const { settleMahfilFund } = await import("@/app/actions/fundraising");
    const res = await settleMahfilFund("mhf-zakat-1", {
      settlement_type: "SURPLUS_DEPOSIT",
      amount: 15000,
      fund_id: "fund-general",
      fund_name: "সাধারণ ফান্ড (General Fund)",
      settlement_date: "2026-04-02",
      payment_method: "Cash",
    } as any);

    expect(res.error).toBeTruthy();
    expect(res.error).toContain("যাকাত");
  });

  it("7. ignores client-supplied receipt_no in web addDonation and mobile deposit so series cannot be poisoned", async () => {
    const year = new Date().getFullYear();
    const { addDonation } = await import("@/app/actions/zakat");
    const fd = new FormData();
    fd.set("donor_id", DONOR_1);
    fd.set("amount", "1200");
    fd.set("fund_id", "fund-general");
    fd.set("donation_date", `${year}-01-01`);
    fd.set("receipt_no", `ZR-${year}-999999`);

    const webRes: any = await addDonation(null, fd);
    expect(webRes.success).toBe(true);
    expect(webRes.donation?.receipt_no).toBe(`ZR-${year}-0002`);
    expect(webRes.donation?.receipt_no).not.toBe(`ZR-${year}-999999`);

    const { validateMobilePosting } = await import("@/lib/finance/mobile-posting");
    const check = validateMobilePosting("deposit");
    const mobilePayload: Record<string, any> = {
      madrasa_id: MADRASA_A,
      donor_id: DONOR_1,
      amount: 800,
      fund_id: "fund-general",
      donation_date: `${year}-01-01`,
      receipt_no: `ZR-${year}-888888`,
    };
    const mobileRes = await check({
      db: fakeDb as any,
      tenant: MADRASA_A,
      actor: USER_ADMIN,
      ctx: { madrasaId: MADRASA_A, role: "admin", roles: ["admin"], permissions: ["zakat.create"] } as any,
      operation: "create",
      payload: mobilePayload,
    });
    expect(mobileRes).toBeUndefined();
    expect(mobilePayload.receipt_no).toBe(`ZR-${year}-0003`);
  });

  it("8. rejects mobile donation notes containing [VOID: and blocks fund_id change without approve tier (403)", async () => {
    const { validateMobilePosting } = await import("@/lib/finance/mobile-posting");
    const check = validateMobilePosting("deposit");

    const voidNoteRes = await check({
      db: fakeDb as any,
      tenant: MADRASA_A,
      actor: USER_ADMIN,
      ctx: { madrasaId: MADRASA_A, role: "admin", roles: ["admin"], permissions: ["zakat.create"] } as any,
      operation: "create",
      payload: {
        madrasa_id: MADRASA_A,
        amount: 500,
        fund_id: "fund-general",
        donation_date: "2026-04-02",
        notes: "[VOID:fake-bypass] manual note",
      },
    });
    expect(voidNoteRes?.status).toBe(400);

    const fundChangeRes = await check({
      db: fakeDb as any,
      tenant: MADRASA_A,
      actor: USER_ADMIN,
      ctx: {
        madrasaId: MADRASA_A,
        role: "staff",
        roles: ["staff"],
        permissions: ["zakat.edit"],
        deniedPermissions: [],
      } as any,
      id: "don-existing-1",
      operation: "update",
      payload: {
        fund_id: "fund-zakat",
      },
    });
    expect(fundChangeRes?.status).toBe(403);
  });

  it("9. enforces public online donation amount bounds and per-IP rate limiting", async () => {
    const { submitOnlineDonation } = await import("@/app/actions/fundraising");
    mockState.clientIp = "203.0.113.77";

    const tooSmall = await submitOnlineDonation({
      donor_name: "দাতা",
      donor_phone: "01712345678",
      amount: 5,
      fund_category: "সাধারণ ফান্ড",
      payment_method: "bKash",
      trx_id: "TRX-SMALL-1",
    });
    expect(tooSmall.error).toBeTruthy();

    const tooBig = await submitOnlineDonation({
      donor_name: "দাতা",
      donor_phone: "01712345678",
      amount: 50_000_000,
      fund_category: "সাধারণ ফান্ড",
      payment_method: "bKash",
      trx_id: "TRX-BIG-1",
    });
    expect(tooBig.error).toBeTruthy();

    // Exhaust 10-per-window bucket from a fresh IP
    mockState.clientIp = "203.0.113.88";
    let rateLimitedError: string | undefined;
    for (let i = 1; i <= 12; i++) {
      const r = await submitOnlineDonation({
        donor_name: `দাতা ${i}`,
        donor_phone: "01712345678",
        amount: 100,
        fund_category: "সাধারণ ফান্ড",
        payment_method: "bKash",
        trx_id: `TRX-RL-${i}`,
      });
      if (r.error && /অতিরিক্ত|অপেক্ষা/.test(r.error)) {
        rateLimitedError = r.error;
        break;
      }
    }
    expect(rateLimitedError).toBeTruthy();
  });

  it("10. explicitly blocks non-SSLCommerz provider and disabled payment channels in initiateOnlineDonationGateway", async () => {
    const { initiateOnlineDonationGateway } = await import("@/app/actions/fundraising");
    mockState.clientIp = "203.0.113.99";

    // Disabled channel (nagad: false in payment_gateway_config)
    const disabledChannelRes = await initiateOnlineDonationGateway({
      donor_name: "অনলাইন দাতা",
      phone: "01712345678",
      amount: 500,
      fund_id: "fund-general",
      payment_channel: "Nagad",
    });
    expect(disabledChannelRes.error).toBeTruthy();
    expect(disabledChannelRes.error).toContain("নিষ্ক্রিয় রয়েছে");

    // Non-SSLCommerz active provider must be explicitly rejected (no silent fallback)
    mockState.metadataByTenant[MADRASA_A].payment_gateway_config.active_provider = "BKASH_PGW";
    const nonSslRes = await initiateOnlineDonationGateway({
      donor_name: "অনলাইন দাতা",
      phone: "01712345678",
      amount: 500,
      fund_id: "fund-general",
      payment_channel: "bKash",
    });
    expect(nonSslRes.error).toBeTruthy();
    expect(nonSslRes.error).toContain("SSLCommerz");
  });

  it("11. refuses deleting a distributed or collected mahfil receipt book", async () => {
    mockState.metadataByTenant[MADRASA_A].mahfils = [
      {
        id: "mhf-book-1",
        title: "বার্ষিক মাহফিল",
        receipt_books: [
          {
            id: "book-collected",
            book_no: "B-101",
            is_deposited: true,
            total_collected: 5000,
            used_pages: 10,
          },
          {
            id: "book-issued",
            book_no: "B-102",
            is_distributed: true,
            total_collected: 0,
            used_pages: 0,
          },
        ],
        transactions: [],
        settlements: [],
      },
    ];

    const { deleteMahfilReceiptBook } = await import("@/app/actions/fundraising");
    const res1 = await deleteMahfilReceiptBook("mhf-book-1", "book-collected");
    expect(res1.error).toBeTruthy();
    const res2 = await deleteMahfilReceiptBook("mhf-book-1", "book-issued");
    expect(res2.error).toBeTruthy();
    expect(mockState.metadataByTenant[MADRASA_A].mahfils[0].receipt_books).toHaveLength(2);
  });

  it("12. heals GL on retry with same idempotency_key without creating a duplicate donation receipt", async () => {
    const { addDonation } = await import("@/app/actions/zakat");
    mockState.glFailNext = true;

    const makeForm = () => {
      const fd = new FormData();
      fd.set("donor_id", DONOR_1);
      fd.set("amount", "2500");
      fd.set("fund_id", "fund-general");
      fd.set("donation_date", "2026-04-02");
      fd.set("idempotency_key", "idem-retry-153");
      return fd;
    };

    const firstRes: any = await addDonation(null, makeForm());
    expect(firstRes.error).toBeTruthy();
    expect(firstRes.pendingSync).toBe(true);
    expect(mockState.rpcReceiveCalls).toBe(1);
    expect(mockState.glPendingSyncCalls).toHaveLength(1);

    // Retry with the same idempotency key after GL recovers
    mockState.glFailNext = false;
    const retryRes: any = await addDonation(null, makeForm());
    expect(retryRes.success).toBe(true);
    // Must NOT call finance_receive_donation again (zero duplicate receipts)
    expect(mockState.rpcReceiveCalls).toBe(1);
    expect(mockState.glClearSyncCalls).toHaveLength(1);
  });

  it("13. rejects payment on a paused sponsorship and freezes paused accrual in computeSponsorshipFinancials", async () => {
    const { recordSponsorshipPayment } = await import("@/app/actions/sponsorships");
    const payRes = await recordSponsorshipPayment({
      sponsorshipId: SP_1,
      amount: 2000,
      fundId: "fund-lillah",
      donationDate: "2026-04-02",
    });
    expect(payRes.error).toContain("বিরতিতে থাকা বা সমাপ্ত");
    expect(mockState.rpcReceiveCalls).toBe(0);

    // Paused in Feb -> by Dec only Jan & Feb accrue (2 months), PENDING & pre-start donations excluded
    const fin = computeSponsorshipFinancials(
      {
        id: SP_1,
        monthly_amount: 2000,
        start_date: "2026-01-10",
        end_date: null,
        status: "paused",
        updated_at: "2026-02-15T10:00:00.000Z",
      },
      [
        { id: "d-pre", sponsorship_id: SP_1, amount: 2000, donation_date: "2025-12-20", status: "COMPLETED" },
        { id: "d-pend", sponsorship_id: SP_1, amount: 2000, donation_date: "2026-02-01", status: "PENDING" },
        { id: "d-ok", sponsorship_id: SP_1, amount: 2000, donation_date: "2026-01-20", status: "COMPLETED" },
      ],
      "2026-12-02",
    );
    expect(fin.monthsStarted).toBe(2);
    expect(fin.expected).toBe(4000);
    expect(fin.paid).toBe(2000);
    expect(fin.due).toBe(2000);
    expect(fin.thisMonthExpected).toBe(0);
  });

  it("14. rejects sendDonationNotificationSMS when no real server donation record exists", async () => {
    const { sendDonationNotificationSMS } = await import("@/app/actions/fundraising");
    const res = await sendDonationNotificationSMS({
      donation_id: "non-existent-id",
      phone: "01799999999",
      donor_name: "Arbitrary Victim",
      amount: 100,
      receipt_no: "FAKE-1",
    } as any);

    expect(res.error).toBeTruthy();
    expect(mockState.smsCalls).toHaveLength(0);
  });

  it("15. maps permission errors to 403 and invalid JSON to 400 in fundraising API routes", async () => {
    expect(financeActionErrorStatus("এই কাজের অনুমতি আপনার নেই।")).toBe(403);
    expect(financeActionErrorStatus("মাহফিল আইডি আবশ্যক")).toBe(400);

    const { POST } = await import("@/app/api/fundraising/mahfil/settlement/route");
    const badJsonReq = new NextRequest("http://localhost:3000/api/fundraising/mahfil/settlement", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad-json",
    });
    const badJsonRes = await POST(badJsonReq);
    expect(badJsonRes.status).toBe(400);

    mockState.guardMode = "create_only";
    const forbiddenReq = new NextRequest("http://localhost:3000/api/fundraising/mahfil/settlement", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mahfil_id: "mhf-1",
        type: "SURPLUS_TRANSFER",
        amount: 1000,
        target_fund_id: "fund-general",
      }),
    });
    const forbiddenRes = await POST(forbiddenReq);
    expect(forbiddenRes.status).toBe(403);
  });
});
