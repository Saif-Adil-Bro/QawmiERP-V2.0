import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getGlTrialBalance } from "@/lib/finance/double-entry-server";

type FakeState = {
  madrasaId: string;
  userId: string;
  metadata: Record<string, any>;
  gl_accounts: Array<Record<string, any>>;
  gl_journal_entries: Array<Record<string, any>>;
  gl_journal_lines: Array<Record<string, any>>;
  treasury_epochs: Array<Record<string, any>>;
  treasury_journals: Array<Record<string, any>>;
  treasuryJournalRpcs: Array<Record<string, any>>;
  failGlInsertOnce: boolean;
  failGlReversalQueryOnce: boolean;
  failNextMetadataSaveOnce: boolean;
  spendableBalance: number;
};

const stHolder: { current: FakeState } = {
  current: {
    madrasaId: "m-f121b",
    userId: "user-acc-121b",
    metadata: {},
    gl_accounts: [],
    gl_journal_entries: [],
    gl_journal_lines: [],
    treasury_epochs: [{ madrasa_id: "m-f121b", revision: 1 }],
    treasury_journals: [],
    treasuryJournalRpcs: [],
    failGlInsertOnce: false,
    failGlReversalQueryOnce: false,
    failNextMetadataSaveOnce: false,
    spendableBalance: 50000,
  },
};

function createFakeDb() {
  let seq = 1;

  function queryTable(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;
    let limitCount: number | null = null;
    let orderCol: string | null = null;
    let orderAsc = true;
    let isReversalLookup = false;

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      const st = stHolder.current;
      const rows: Array<Record<string, any>> = (st as any)[table] || [];

      if (table === "gl_journal_entries" && pendingInsert && st.failGlInsertOnce) {
        st.failGlInsertOnce = false;
        return { data: null, error: { message: "simulated GL insert failure", code: "50000" } };
      }

      if (table === "gl_journal_entries" && isReversalLookup && st.failGlReversalQueryOnce) {
        st.failGlReversalQueryOnce = false;
        return { data: null, error: { message: "simulated GL reversal failure", code: "50000" } };
      }

      if (pendingInsert) {
        const items = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        const inserted: Array<Record<string, any>> = [];
        for (const item of items) {
          const row = {
            id: item.id || `${table}-${seq++}`,
            created_at: new Date(Date.now() + seq).toISOString(),
            ...item,
          };
          rows.push(row);
          inserted.push(row);
        }
        return mode === "single" || mode === "maybeSingle"
          ? { data: inserted[0] ?? null, error: null }
          : { data: inserted, error: null };
      }

      let matched = rows.filter((r) => filters.every((fn) => fn(r)));

      if (pendingUpdate) {
        for (const row of matched) {
          Object.assign(row, pendingUpdate);
        }
        return mode === "single" || mode === "maybeSingle"
          ? { data: matched[0] ?? null, error: null }
          : { data: matched, error: null };
      }

      if (orderCol) {
        const col = orderCol;
        matched = [...matched].sort((a, b) => {
          const av = String(a[col] ?? "");
          const bv = String(b[col] ?? "");
          return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }

      const sliced = limitCount !== null ? matched.slice(0, limitCount) : matched;
      return mode === "single" || mode === "maybeSingle"
        ? { data: sliced[0] ?? null, error: null }
        : { data: sliced, error: null };
    };

    const builder: any = {
      select: () => builder,
      insert: (payload: any) => {
        pendingInsert = payload;
        return builder;
      },
      update: (payload: any) => {
        pendingUpdate = payload;
        return builder;
      },
      eq: (col: string, val: any) => {
        if (col === "reversal_of") isReversalLookup = true;
        filters.push((r) => r[col] === val);
        return builder;
      },
      is: (col: string, val: any) => {
        filters.push((r) => (val === null ? r[col] == null : r[col] === val));
        return builder;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      limit: (n: number) => {
        limitCount = n;
        return builder;
      },
      single: () => run("single"),
      maybeSingle: () => run("maybeSingle"),
      then: (resolve: any, reject: any) => run("many").then(resolve, reject),
    };
    return builder;
  }

  return {
    rpc: vi.fn(async (name: string, args: any) => {
      if (name === "treasury_post_journal") {
        const st = stHolder.current;
        st.treasuryJournalRpcs.push(args);
        const existing = st.treasury_journals.find((j) => j.id === args.k);
        if (existing) {
          return { data: existing.id, error: null };
        }
        st.treasury_journals.push({
          id: args.k,
          madrasa_id: args.t,
          actor_id: args.a,
          posting_date: args.d,
          kind: args.kind_,
          from_fund: args.src,
          to_fund: args.dst,
          amount: args.n,
          reason: args.memo,
        });
        if (args.kind_ === "ADJUST_IN") {
          st.spendableBalance += Number(args.n || 0);
        } else if (args.kind_ === "ADJUST_OUT") {
          st.spendableBalance -= Number(args.n || 0);
        }
        return { data: args.k, error: null };
      }
      return { data: null, error: null };
    }),
    from(table: string) {
      return queryTable(table);
    },
  };
}

const fakeDb = createFakeDb();

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => fakeDb),
  createAdminClient: vi.fn(async () => fakeDb),
  getAuthUser: vi.fn(async () => ({
    id: stHolder.current.userId,
    email: "accountant@test.com",
  })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(async () => fakeDb),
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: vi.fn(async () => ({
    allowed: true,
    madrasaId: stHolder.current.madrasaId,
    userId: stHolder.current.userId,
    actorEmail: "accountant@test.com",
    actorName: "Accountant",
  })),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async () => structuredClone(stHolder.current.metadata)),
  saveMadrasaMetadata: vi.fn(async (_madrasaId: string, meta: Record<string, any>) => {
    if (stHolder.current.failNextMetadataSaveOnce) {
      stHolder.current.failNextMetadataSaveOnce = false;
      throw new Error("simulated metadata save failure");
    }
    stHolder.current.metadata = structuredClone(meta);
    return true;
  }),
}));

vi.mock("@/lib/finance/funds", () => ({
  postingFund: vi.fn(async (_t: string, id: string) => ({
    id: id || "fund-general",
    name: id === "fund-general" ? "সাধারণ ফান্ড" : id,
  })),
  fundCatalog: vi.fn(async () => [{ id: "fund-general", name: "সাধারণ ফান্ড" }]),
  postingError: (e: { message: string }) => e.message,
}));

vi.mock("@/lib/finance/read-books", () => ({
  readBooks: vi.fn(async () => ({
    funds: [{ id: "fund-general", name: "সাধারণ ফান্ড" }],
    donations: [],
    expenses: [],
    bazar: [],
    meta: {},
    payments: [],
    journals: stHolder.current.treasury_journals,
  })),
}));

vi.mock("@/lib/finance/daybook", () => ({
  spendable: vi.fn(() => stHolder.current.spendableBalance),
}));

vi.mock("@/lib/fee-store", () => ({
  getFeeMetadata: vi.fn(async () => ({})),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async () => {}),
}));

describe("FOLLOWUP121-B — Loans C1 (void idempotency + concurrency + GL failure rollback), C2 (payment date guard), L1 (Bangla currency + toast)", () => {
  beforeEach(() => {
    fakeDb.rpc.mockClear();
    stHolder.current = {
      madrasaId: "m-f121b",
      userId: "user-acc-121b",
      metadata: {},
      gl_accounts: [],
      gl_journal_entries: [],
      gl_journal_lines: [],
      treasury_epochs: [{ madrasa_id: "m-f121b", revision: 1 }],
      treasury_journals: [],
      treasuryJournalRpcs: [],
      failGlInsertOnce: false,
      failGlReversalQueryOnce: false,
      failNextMetadataSaveOnce: false,
      spendableBalance: 0,
    };
  });

  it("C1.1: voidLoan retry after mid-flight GL failure posts fund reversal strictly ONCE (even when taken-loan spendable drops to 0)", async () => {
    const { createLoan, voidLoan } = await import("@/app/actions/loans");

    // Start with 0 balance, take a 5000 loan -> spendable becomes 5000
    const created = await createLoan({
      id: "loan-void-retry-1",
      direction: "taken",
      party_type: "other",
      party_name: "হাজী করিম",
      purpose: "ভবন নির্মাণ",
      principal: 5000,
      disbursed_date: "2026-03-01",
    });
    expect(created.success).toBe(true);
    expect(stHolder.current.spendableBalance).toBe(5000);
    expect(stHolder.current.treasury_journals).toHaveLength(1);

    // Attempt 1: fund reversal posts ADJUST_OUT (spendable drops 5000 -> 0), then GL reversal fails
    stHolder.current.failGlReversalQueryOnce = true;
    const firstAttempt = await voidLoan("loan-void-retry-1", "ভুল এন্ট্রি");
    expect(firstAttempt.error).toBeDefined();
    expect(stHolder.current.spendableBalance).toBe(0);
    expect(stHolder.current.treasury_journals).toHaveLength(2);
    const rpcsAfterAttempt1 = stHolder.current.treasuryJournalRpcs.length;

    // Attempt 2 (retry): must NOT post a second fund reversal, must NOT falsely fail spendable check, and must complete GL reversal + void marker
    const retryAttempt = await voidLoan("loan-void-retry-1", "ভুল এন্ট্রি");
    expect(retryAttempt.success).toBe(true);
    expect(retryAttempt.loan?.voided?.reason).toBe("ভুল এন্ট্রি");
    expect(retryAttempt.loan?.void_reversal_ref).toBeTruthy();

    // Strictly ONE reversal treasury journal RPC (no second call on retry!)
    expect(stHolder.current.treasuryJournalRpcs.length).toBe(rpcsAfterAttempt1);
    expect(stHolder.current.treasury_journals).toHaveLength(2);
    expect(stHolder.current.spendableBalance).toBe(0);

    // GL has original LOAN_TAKEN + exactly 1 REVERSAL -> balanced net 0
    const glRevs = stHolder.current.gl_journal_entries.filter((e) => e.source_type === "REVERSAL");
    expect(glRevs).toHaveLength(1);
    const tb = await getGlTrialBalance("m-f121b", fakeDb);
    expect(tb.report.isBalanced).toBe(true);
    expect(tb.report.rows.every((r) => r.signedBalance === 0)).toBe(true);
  });

  it("C1.2: voidLoan retry still avoids double fund reversal via deterministic UUID DB lookup even if metadata checkpoint save failed", async () => {
    const { createLoan, voidLoan } = await import("@/app/actions/loans");
    stHolder.current.spendableBalance = 20000;

    const created = await createLoan({
      id: "loan-void-no-ckpt",
      direction: "given",
      party_type: "staff",
      party_name: "মাওলানা জাবের",
      purpose: "চিকিৎসা",
      principal: 4000,
      disbursed_date: "2026-03-01",
    });
    expect(created.success).toBe(true);

    // Both checkpoint metadata save AND GL reversal fail on attempt 1
    stHolder.current.failNextMetadataSaveOnce = true;
    stHolder.current.failGlReversalQueryOnce = true;
    const first = await voidLoan("loan-void-no-ckpt", "ভুল এন্ট্রি");
    expect(first.error).toBeDefined();
    expect(stHolder.current.treasury_journals).toHaveLength(2);
    expect(stHolder.current.metadata.loans.loans[0].void_reversal_ref).toBeUndefined();

    // Retry finds deterministic UUID in treasury_journals and skips second reversal
    const retry = await voidLoan("loan-void-no-ckpt", "ভুল এন্ট্রি");
    expect(retry.success).toBe(true);
    expect(stHolder.current.treasury_journals).toHaveLength(2);
    expect(stHolder.current.spendableBalance).toBe(20000);
  });

  it("C1.3: concurrent voidLoan calls are serialized — only one succeeds and reversal posts strictly once", async () => {
    const { createLoan, voidLoan } = await import("@/app/actions/loans");
    stHolder.current.spendableBalance = 15000;

    await createLoan({
      id: "loan-concurrent-void",
      direction: "given",
      party_type: "staff",
      party_name: "উস্তাদ তারেক",
      purpose: "প্রয়োজন",
      principal: 3000,
      disbursed_date: "2026-03-01",
    });

    const [r1, r2] = await Promise.all([
      voidLoan("loan-concurrent-void", "প্রথম অনুরোধ"),
      voidLoan("loan-concurrent-void", "দ্বিতীয় অনুরোধ"),
    ]);

    const successes = [r1, r2].filter((r) => r.success);
    const errors = [r1, r2].filter((r) => r.error);
    expect(successes).toHaveLength(1);
    expect(errors).toHaveLength(1);
    expect(errors[0].error).toContain("ইতিমধ্যেই বাতিল");
    // 1 disbursement + 1 reversal = 2 treasury journals total
    expect(stHolder.current.treasury_journals).toHaveLength(2);
    expect(stHolder.current.spendableBalance).toBe(15000);
  });

  it("C1.4: createLoan and recordLoanPayment compensate fund journal on GL failure so zero orphan cash movement remains", async () => {
    const { createLoan, recordLoanPayment } = await import("@/app/actions/loans");
    stHolder.current.spendableBalance = 10000;

    // 1. createLoan GL failure -> compensating ADJUST_IN restores 10000 balance, no loan persisted
    stHolder.current.failGlInsertOnce = true;
    const failedCreate = await createLoan({
      id: "loan-gl-fail",
      direction: "given",
      party_type: "staff",
      party_name: "উস্তাদ রফিক",
      purpose: "অগ্রিম",
      principal: 3000,
      disbursed_date: "2026-03-02",
    });
    expect(failedCreate.error).toBeDefined();
    expect(stHolder.current.spendableBalance).toBe(10000);
    expect(stHolder.current.metadata.loans?.loans || []).toHaveLength(0);

    // 2. Successful createLoan followed by recordLoanPayment GL failure -> compensating ADJUST_OUT leaves balance clean
    const okCreate = await createLoan({
      id: "loan-pay-gl-fail",
      direction: "given",
      party_type: "staff",
      party_name: "উস্তাদ রফিক",
      purpose: "অগ্রিম",
      principal: 3000,
      disbursed_date: "2026-03-02",
    });
    expect(okCreate.success).toBe(true);
    expect(stHolder.current.spendableBalance).toBe(7000);

    stHolder.current.failGlInsertOnce = true;
    const failedPay = await recordLoanPayment({
      id: "pay-gl-fail",
      loan_id: "loan-pay-gl-fail",
      amount: 1000,
      date: "2026-03-05",
    });
    expect(failedPay.error).toBeDefined();
    expect(stHolder.current.spendableBalance).toBe(7000);
    expect(stHolder.current.metadata.loans.payments).toHaveLength(0);
  });

  it("C2: recordLoanPayment rejects payment dates earlier than loan.disbursed_date and accepts same-day payments", async () => {
    const { createLoan, recordLoanPayment } = await import("@/app/actions/loans");
    stHolder.current.spendableBalance = 20000;

    const created = await createLoan({
      id: "loan-date-guard",
      direction: "given",
      party_type: "staff",
      party_name: "হাফেজ নুরুল",
      purpose: "প্রয়োজন",
      principal: 5000,
      disbursed_date: "2026-03-10",
    });
    expect(created.success).toBe(true);
    const journalsBefore = stHolder.current.treasury_journals.length;
    const glBefore = stHolder.current.gl_journal_entries.length;

    const earlyPay = await recordLoanPayment({
      loan_id: "loan-date-guard",
      amount: 1000,
      date: "2026-03-09",
    });
    expect(earlyPay.error).toBeDefined();
    expect(earlyPay.error).toContain("আগে হতে পারবে না");
    expect(earlyPay.error).toContain("২০২৬-০৩-০৯");
    expect(earlyPay.error).toContain("২০২৬-০৩-১০");
    expect(stHolder.current.treasury_journals.length).toBe(journalsBefore);
    expect(stHolder.current.gl_journal_entries.length).toBe(glBefore);

    const sameDayPay = await recordLoanPayment({
      loan_id: "loan-date-guard",
      amount: 1000,
      date: "2026-03-10",
    });
    expect(sameDayPay.success).toBe(true);
  });

  it("L1: server loan errors format currency in Bengali digits and LoansClient auto-dismisses floating error toasts", async () => {
    const { createLoan, recordLoanPayment } = await import("@/app/actions/loans");
    stHolder.current.spendableBalance = 1000;

    // Insufficient balance error uses Bengali digits
    const lowBal = await createLoan({
      direction: "given",
      party_type: "staff",
      party_name: "উস্তাদ ১",
      purpose: "প্রয়োজন",
      principal: 5000,
      disbursed_date: "2026-03-01",
    });
    expect(lowBal.error).toContain("৳১,০০০");
    expect(lowBal.error).toContain("৳৫,০০০");
    expect(lowBal.error).not.toMatch(/৳[0-9]/);

    // Overpayment error uses Bengali digits
    stHolder.current.spendableBalance = 20000;
    await createLoan({
      id: "loan-bn-fmt",
      direction: "given",
      party_type: "staff",
      party_name: "উস্তাদ ২",
      purpose: "প্রয়োজন",
      principal: 5000,
      disbursed_date: "2026-03-01",
    });
    const overPay = await recordLoanPayment({
      loan_id: "loan-bn-fmt",
      amount: 5500,
      date: "2026-03-05",
    });
    expect(overPay.error).toContain("৳৫,৫০০");
    expect(overPay.error).toContain("৳৫,০০০");
    expect(overPay.error).not.toMatch(/৳[0-9]/);

    // LoansClient auto-dismiss timer, z-[60] floating toast above modals, min disbursed_date, and ৳ formatting
    const clientSrc = readFileSync(
      resolve(process.cwd(), "app/dashboard/accounting/loans/LoansClient.tsx"),
      "utf8"
    );
    expect(clientSrc).toContain("LOAN_TOAST_AUTO_DISMISS_MS");
    expect(clientSrc).toContain("clearTimeout(timer)");
    expect(clientSrc).toContain("z-[60]");
    expect(clientSrc).toContain("min={payTarget.disbursed_date || undefined}");
    expect(clientSrc).toContain("৳{formatCurrencyBangla(kpis.receivable)}");
    expect(clientSrc).toContain("৳{formatCurrencyBangla(kpis.payable)}");
  });
});
