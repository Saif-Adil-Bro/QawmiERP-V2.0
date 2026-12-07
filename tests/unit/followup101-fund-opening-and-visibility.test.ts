import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const mocks = vi.hoisted(() => ({
  writeGuard: vi.fn(async () => ({
    allowed: true,
    userId: "actor-1",
    madrasaId: "tenant-1",
    roles: ["super_admin"],
    permissions: ["finance.manage"],
  })),
  getAuthUser: vi.fn(async () => ({ id: "actor-1", email: "admin@m.test" })),
  getAuthMadrasaId: vi.fn(async () => "tenant-1"),
  revalidatePath: vi.fn(),
  logAuditEvent: vi.fn(async () => ({ success: true, storage: "sql" as const })),
  rpc: vi.fn(),
  insert: vi.fn(),
  selectFunds: vi.fn(),
  getMadrasaMetadata: vi.fn(async () => ({})),
  treasuryAccess: vi.fn(),
  postGlForJournalOpening: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: mocks.writeGuard,
  canReadSchoolFinance: vi.fn(() => true),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: mocks.logAuditEvent,
  isMissingTableError: () => false,
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: mocks.getAuthMadrasaId,
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: mocks.getMadrasaMetadata,
  saveMadrasaMetadata: vi.fn(async () => true),
}));

vi.mock("@/lib/finance/treasury-access", () => ({
  treasuryAccess: mocks.treasuryAccess,
}));

vi.mock("@/lib/finance/double-entry-server", () => ({
  postGlForJournalOpening: mocks.postGlForJournalOpening,
}));

const mockDb = {
  rpc: mocks.rpc,
  from: (table: string) => {
    if (table === "zakat_funds") {
      return {
        insert: mocks.insert,
        select: () => ({
          eq: mocks.selectFunds,
        }),
      };
    }
    return {
      select: () => ({ eq: async () => ({ data: [], error: null }) }),
    };
  },
};

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => mockDb,
  createAdminClient: async () => mockDb,
  getAuthUser: mocks.getAuthUser,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: async () => mockDb,
}));

import { createFund } from "@/app/actions/zakat";
import { addFundOpeningBalance } from "@/app/actions/treasury";
import {
  DUPLICATE_FUND_CODE_ERROR_BN,
  fundCatalog,
  normalizeLegacyCustomFunds,
} from "@/lib/finance/funds";
import {
  formatOpeningBalanceMemo,
  postFundOpeningJournal,
} from "@/lib/finance/treasury-opening";
import { journalLegs } from "@/lib/finance/journal";

describe("FOLLOWUP101 Part A — Fund Opening Balance", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getMadrasaMetadata.mockResolvedValue({});
    mocks.insert.mockResolvedValue({ error: null });
    mocks.rpc.mockImplementation(async (fn: string, params: any) => {
      if (fn === "finance_fund_catalog") {
        return {
          data: [
            { id: "fund-general", name: "সাধারণ ফান্ড", code: "GEN", is_default: true, is_active: true },
          ],
          error: null,
        };
      }
      if (fn === "treasury_post_journal") {
        return { data: params.k || "jv-uuid-1", error: null };
      }
      return { data: null, error: null };
    });
    mocks.treasuryAccess.mockResolvedValue({
      db: mockDb,
      tenant: "tenant-1",
      actor: "actor-1",
      gate: { allowed: true },
    });
    mocks.postGlForJournalOpening.mockResolvedValue({ ok: true, entryId: "gl-1" });
  });

  it("posts OPENING journal + GL with memo containing 'প্রারম্ভিক স্থিতি' when createFund has opening_balance > 0", async () => {
    const fd = new FormData();
    fd.set("name", "ভবন নির্মাণ ফান্ড");
    fd.set("code", "BLD");
    fd.set("category", "Development");
    fd.set("opening_balance", "50000");
    fd.set("opening_date", "2026-12-01");

    const res = await createFund(fd);

    expect(res.success).toBe(true);
    expect(res.fund?.code).toBe("BLD");
    expect(res.openingBalancePosted).toBe(true);
    expect(res.warning).toBeUndefined();
    expect(res.message).toContain("প্রারম্ভিক স্থিতি");

    const journalCall = mocks.rpc.mock.calls.find(([fn]) => fn === "treasury_post_journal");
    expect(journalCall).toBeDefined();
    const journalArgs = journalCall![1];
    expect(journalArgs.t).toBe("tenant-1");
    expect(journalArgs.a).toBe("actor-1");
    expect(journalArgs.kind_).toBe("OPENING");
    expect(journalArgs.src).toBeNull();
    expect(journalArgs.dst).toBe(res.fund?.id);
    expect(journalArgs.n).toBe(50000);
    expect(journalArgs.d).toBe("2026-12-01");
    expect(journalArgs.memo).toContain("প্রারম্ভিক স্থিতি");

    expect(mocks.postGlForJournalOpening).toHaveBeenCalledTimes(1);
    expect(mocks.postGlForJournalOpening).toHaveBeenCalledWith(
      expect.objectContaining({
        madrasaId: "tenant-1",
        fundId: res.fund?.id,
        amount: 50000,
        date: "2026-12-01",
      }),
      mockDb,
    );
  });

  it("makes zero OPENING posting calls when opening_balance is empty or 0", async () => {
    for (const val of ["", "0", "0.00"]) {
      vi.clearAllMocks();
      mocks.insert.mockResolvedValue({ error: null });
      mocks.rpc.mockResolvedValue({
        data: [{ id: "fund-general", name: "সাধারণ ফান্ড", code: "GEN", is_default: true, is_active: true }],
        error: null,
      });

      const fd = new FormData();
      fd.set("name", "কুতুবখানা ফান্ড");
      fd.set("code", "LIB");
      if (val !== "") fd.set("opening_balance", val);

      const res = await createFund(fd);
      expect(res.success).toBe(true);
      expect(res.openingBalancePosted).toBe(false);
      expect(res.warning).toBeUndefined();
      expect(mocks.treasuryAccess).not.toHaveBeenCalled();
      expect(mocks.rpc.mock.calls.some(([fn]) => fn === "treasury_post_journal")).toBe(false);
      expect(mocks.postGlForJournalOpening).not.toHaveBeenCalled();
    }
  });

  it("preserves the created fund and returns a clear Bengali warning when opening posting fails", async () => {
    mocks.rpc.mockImplementation(async (fn: string) => {
      if (fn === "finance_fund_catalog") {
        return { data: [], error: null };
      }
      if (fn === "treasury_post_journal") {
        return { data: null, error: { message: "হিসাবের দিনটি বন্ধ আছে" } };
      }
      return { data: null, error: null };
    });

    const fd = new FormData();
    fd.set("name", "মসজিদ উন্নয়ন ফান্ড");
    fd.set("code", "MSJ");
    fd.set("opening_balance", "12500");
    fd.set("opening_date", "2026-12-01");

    const res = await createFund(fd);

    expect(res.success).toBe(true);
    expect(res.fund?.name).toBe("মসজিদ উন্নয়ন ফান্ড");
    expect(res.openingBalancePosted).toBe(false);
    expect(res.warning).toBeTruthy();
    expect(res.warning).toContain("তৈরি হয়েছে");
    expect(res.warning).toContain("প্রারম্ভিক স্থিতি পোস্ট করা যায়নি");
    expect(res.warning).toContain("হিসাবের দিনটি বন্ধ আছে");
  });

  it("addFundOpeningBalance posts via the shared OPENING path gated by treasuryAccess('manage')", async () => {
    const res = await addFundOpeningBalance({
      fundId: "fund-custom-1",
      fundName: "ভবন ফান্ড",
      amount: "25000.50",
      effectiveDate: "2026-12-01",
      reason: "পূর্ববর্তী বছরের জের",
    });

    expect(mocks.treasuryAccess).toHaveBeenCalledWith("manage");
    expect(res.ok).toBe(true);
    expect(res.voucherKey).toBeTruthy();
    expect(res.message).toContain("প্রারম্ভিক স্থিতি");

    const journalCall = mocks.rpc.mock.calls.find(([fn]) => fn === "treasury_post_journal");
    expect(journalCall?.[1]).toMatchObject({
      t: "tenant-1",
      a: "actor-1",
      kind_: "OPENING",
      src: null,
      dst: "fund-custom-1",
      n: 25000.5,
      d: "2026-12-01",
    });
    expect(journalCall?.[1]?.memo).toContain("প্রারম্ভিক স্থিতি");
    expect(journalCall?.[1]?.memo).toContain("পূর্ববর্তী বছরের জের");
  });

  it("postFundOpeningJournal rejects future dates and formats OPENING legs for ledger totals", async () => {
    const futureRes = await postFundOpeningJournal(
      {
        tenant: "tenant-1",
        actor: "actor-1",
        fundId: "fund-1",
        amount: 1000,
        effectiveDate: "2099-01-01",
        memo: formatOpeningBalanceMemo("টেস্ট ফান্ড"),
      },
      { db: mockDb, postGl: mocks.postGlForJournalOpening },
    );
    expect(futureRes.ok).toBe(false);

    // Ledger consistency with FOLLOWUP98: OPENING maps to JOURNAL_IN with positive delta and category 'প্রারম্ভিক স্থিতি'
    const legs = journalLegs(
      [
        {
          id: "j-open-1",
          posting_date: "2026-12-01",
          kind: "OPENING",
          from_fund: null,
          to_fund: "fund-bld",
          amount: 50000,
          reason: "প্রারম্ভিক স্থিতি (ভবন ফান্ড)",
        },
      ],
      [{ id: "fund-bld", name: "ভবন ফান্ড", code: "BLD", category: "Development" } as any],
    );
    expect(legs).toHaveLength(1);
    expect(legs[0]).toMatchObject({
      fund_id: "fund-bld",
      type: "JOURNAL_IN",
      delta: 50000,
      category: "প্রারম্ভিক স্থিতি",
      journal_kind: "OPENING",
    });
  });
});

describe("FOLLOWUP101 Part B — Custom Fund Visibility & Duplicate Code Hardening", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.insert.mockResolvedValue({ error: null });
  });

  it("rescues meta.custom_funds entries with madrasa_id: '' or missing while excluding foreign tenants", async () => {
    const normalized = normalizeLegacyCustomFunds(
      [
        { id: "f-empty", name: "খালি আইডি ফান্ড", code: "EMP", madrasa_id: "" },
        { id: "f-space", name: "স্পেস ফান্ড", code: "SPC", madrasa_id: "   " },
        { id: "f-missing", name: "মিসিং আইডি ফান্ড", code: "MIS" },
        { id: "f-same", name: "নিজস্ব ফান্ড", code: "OWN", madrasa_id: "tenant-1" },
        { id: "f-foreign", name: "অন্য মাদ্রাসার ফান্ড", code: "FOR", madrasa_id: "tenant-2" },
      ],
      "tenant-1",
    );

    expect(normalized.map((f) => f.id)).toEqual(["f-empty", "f-space", "f-missing", "f-same"]);
    expect(normalized.every((f) => f.madrasa_id === "tenant-1")).toBe(true);

    // Even when an un-patched live RPC omits `madrasa_id: ""` custom_funds, fundCatalog(tenant, true) rescues it
    // while keeping archived physical SQL rows untouched.
    mocks.rpc.mockResolvedValue({
      data: [
        { id: "fund-general", name: "সাধারণ ফান্ড", code: "GEN", is_default: true, is_active: true },
        { id: "f-archived", name: "আর্কাইভ ফান্ড", code: "ARC", is_active: false },
      ],
      error: null,
    });
    mocks.getMadrasaMetadata.mockResolvedValue({
      custom_funds: [
        { id: "f-empty", name: "খালি আইডি ফান্ড", code: "EMP", madrasa_id: "", is_active: true },
        { id: "f-missing", name: "মিসিং আইডি ফান্ড", code: "MIS", is_active: true },
        { id: "f-archived", name: "আর্কাইভ ফান্ড", code: "ARC", madrasa_id: "", is_active: true },
        { id: "f-foreign", name: "অন্য টেন্যান্ট", code: "FOR", madrasa_id: "tenant-other", is_active: true },
      ],
    });

    const catalog = await fundCatalog("tenant-1", true);
    const byId = new Map(catalog.map((f) => [f.id, f]));
    expect(byId.has("f-empty")).toBe(true);
    expect(byId.get("f-empty")?.madrasa_id).toBe("tenant-1");
    expect(byId.has("f-missing")).toBe(true);
    expect(byId.has("f-foreign")).toBe(false);
    // Physical archived row from RPC wins over legacy metadata
    expect(byId.get("f-archived")?.is_active).toBe(false);
  });

  it("updates finance_fund_catalog SQL migration to treat empty-string madrasa_id via nullif", () => {
    const sqlPath = path.resolve(process.cwd(), "supabase_finance_integrity_migration.sql");
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("coalesce(nullif(btrim(f->>'madrasa_id'),''),p_tenant::text)=p_tenant::text");
  });

  it("returns clear Bengali duplicate-code error on both catalog pre-check and Postgres 23505 violation", async () => {
    // 1. Pre-check catches case-insensitive duplicate code
    mocks.rpc.mockResolvedValue({
      data: [
        { id: "fund-general", name: "সাধারণ ফান্ড", code: "GEN", is_default: true, is_active: true },
        { id: "fund-bld", name: "ভবন ফান্ড", code: "BLD", is_active: true },
      ],
      error: null,
    });
    mocks.getMadrasaMetadata.mockResolvedValue({});

    const fd1 = new FormData();
    fd1.set("name", "নতুন ভবন ফান্ড");
    fd1.set("code", "bld");

    const res1 = await createFund(fd1);
    expect(res1.error).toBe(DUPLICATE_FUND_CODE_ERROR_BN);
    expect(mocks.insert).not.toHaveBeenCalled();

    // 2. DB-level unique violation (23505) translates to Bengali error (never raw English DB error)
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    mocks.insert.mockResolvedValue({
      error: {
        code: "23505",
        message: 'duplicate key value violates unique constraint "zakat_funds_madrasa_code_key"',
      },
    });

    const fd2 = new FormData();
    fd2.set("name", "দ্বিতীয় ফান্ড");
    fd2.set("code", "RACE");

    const res2 = await createFund(fd2);
    expect(res2.error).toBe(DUPLICATE_FUND_CODE_ERROR_BN);
  });
});
