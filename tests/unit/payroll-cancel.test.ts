import { describe, it, expect, vi, beforeEach } from "vitest";
import { GL_REF_KEYS } from "@/lib/finance/double-entry";
import {
  getGlTrialBalance,
  postGlForSalaryAccrual,
} from "@/lib/finance/double-entry-server";
import type { StaffSalaryPaymentRecord } from "@/lib/staff-management";

type FakeState = {
  madrasaId: string;
  meta: Record<string, any>;
  gl_accounts: Array<Record<string, any>>;
  gl_journal_entries: Array<Record<string, any>>;
  gl_journal_lines: Array<Record<string, any>>;
  simulateMissingGlTables?: boolean;
  simulatePreRound15Trigger?: boolean;
  audits: Array<Record<string, any>>;
  madrasaUpdates: number;
};

const stateHolder: { current: FakeState } = {
  current: {
    madrasaId: "m-test",
    meta: {},
    gl_accounts: [],
    gl_journal_entries: [],
    gl_journal_lines: [],
    audits: [],
    madrasaUpdates: 0,
  },
};

function createFakeAdminDb() {
  let seq = 1;

  function queryTable(table: string) {
    const filters: Array<(row: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;
    let pendingDelete = false;
    let limitCount: number | null = null;
    let orderCol: string | null = null;
    let orderAsc = true;

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      const st = stateHolder.current;

      if (table === "madrasas") {
        if (pendingUpdate) {
          if (st.simulatePreRound15Trigger) {
            return {
              data: null,
              error: {
                code: "P0001",
                message: "সংরক্ষিত পেরোল বদলানো যাবে না। খাতাটি মিলিয়ে দেখুন।",
              },
            };
          }
          if (typeof pendingUpdate.registration_no === "string") {
            st.meta = JSON.parse(pendingUpdate.registration_no);
            st.madrasaUpdates += 1;
          }
          return { data: { id: st.madrasaId }, error: null };
        }
        return { data: { id: st.madrasaId, registration_no: JSON.stringify(st.meta) }, error: null };
      }

      if (
        st.simulateMissingGlTables &&
        (table === "gl_accounts" || table === "gl_journal_entries" || table === "gl_journal_lines")
      ) {
        return {
          data: null,
          error: {
            code: "42P01",
            message: `relation "public.${table}" does not exist`,
          },
        };
      }

      const rows: Array<Record<string, any>> = (st as any)[table] || [];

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
        if (mode === "single" || mode === "maybeSingle") {
          return { data: inserted[0] ?? null, error: null };
        }
        return { data: inserted, error: null };
      }

      let matched = rows.filter((r) => filters.every((fn) => fn(r)));
      if (orderCol) {
        const col = orderCol;
        matched = [...matched].sort((a, b) => {
          const av = String(a[col] ?? "");
          const bv = String(b[col] ?? "");
          return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }

      if (pendingDelete) {
        for (let i = rows.length - 1; i >= 0; i--) {
          if (filters.every((fn) => fn(rows[i]))) {
            rows.splice(i, 1);
          }
        }
        return { data: matched, error: null };
      }

      const sliced = limitCount !== null ? matched.slice(0, limitCount) : matched;
      if (mode === "single" || mode === "maybeSingle") {
        return { data: sliced[0] ?? null, error: null };
      }
      return { data: sliced, error: null };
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
      delete: () => {
        pendingDelete = true;
        return builder;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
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
    rpc: vi.fn(async () => ({ data: null, error: null })),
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
  createClient: vi.fn(async () => ({})),
  createAdminClient: vi.fn(async () => fakeDb),
  getAuthUser: vi.fn(async () => ({ id: "admin-1", email: "muse@test.com" })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(async () => fakeDb),
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: vi.fn(async () => stateHolder.current.madrasaId),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async () => structuredClone(stateHolder.current.meta)),
  saveMadrasaMetadata: vi.fn(async () => true),
  invalidateMadrasaMetadataCache: vi.fn(),
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: vi.fn(async () => ({
    allowed: true,
    madrasaId: stateHolder.current.madrasaId,
    userId: "admin-1",
    actorEmail: "muse@test.com",
    actorName: "Director",
    roles: ["super_admin"],
    permissions: ["staff.salary.manage", "staff.salary.view", "staff.edit"],
    user: { id: "admin-1", email: "muse@test.com" },
    logAudit: vi.fn(),
  })),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async (evt: Record<string, any>) => {
    stateHolder.current.audits.push(evt);
  }),
}));

function makeRecord(overrides: Partial<StaffSalaryPaymentRecord>): StaffSalaryPaymentRecord {
  return {
    finance_drafted: true,
    id: "sal_stf1_2026_12",
    madrasa_id: "m-test",
    staff_id: "stf1",
    staff_name: "মামুন",
    staff_id_code: "STF-260001",
    designation: "মুহাদ্দিস",
    department: "কিতাব বিভাগ",
    month: "12",
    year: "2026",
    basic_salary: 35000,
    allowances: 0,
    deductions: 0,
    net_salary: 35000,
    status: "PENDING",
    created_at: "2026-12-02T00:00:00.000Z",
    ...overrides,
  };
}

describe("FOLLOWUP32 — Payroll draft cancel for PENDING salary records", () => {
  beforeEach(() => {
    fakeDb.rpc.mockClear();
    stateHolder.current = {
      madrasaId: "m-test",
      meta: {
        staff_members: [
          {
            id: "stf1",
            madrasa_id: "m-test",
            staff_id_code: "STF-260001",
            personal: { first_name: "মামুন", last_name: "" },
            employment: { status: "ACTIVE", designation: "মুহাদ্দিস", department_name: "কিতাব বিভাগ" },
            salary: { basic_salary: 35000, allowances: {}, deductions: {}, net_salary: 35000 },
          },
        ],
        staff_salary_records: [],
      },
      gl_accounts: [],
      gl_journal_entries: [],
      gl_journal_lines: [],
      audits: [],
      madrasaUpdates: 0,
    };
  });

  it("1. cancels 3 PENDING December 2026 drafts (৳82,000), excludes them from active totals, reverses each GL accrual ONCE, and writes PAYROLL_RECORD_CANCELLED audit logs", async () => {
    const records: StaffSalaryPaymentRecord[] = [
      makeRecord({ id: "sal_mamun_2026_12", staff_id: "mamun", staff_name: "মামুন", basic_salary: 35000, net_salary: 35000 }),
      makeRecord({ id: "sal_nurul_2026_12", staff_id: "nurul", staff_name: "নূরুল", basic_salary: 24000, net_salary: 24000 }),
      makeRecord({ id: "sal_mostafa_2026_12", staff_id: "mostafa", staff_name: "মোস্তফা", basic_salary: 23000, net_salary: 23000 }),
    ];
    stateHolder.current.meta.staff_salary_records = structuredClone(records);

    // Post the 3 initial salary accruals (Salary Payable Cr ৳82,000)
    for (const r of records) {
      const acc = await postGlForSalaryAccrual(
        {
          madrasaId: "m-test",
          date: "2026-12-02",
          payrollRecordId: r.id,
          staffName: r.staff_name,
          month: r.month,
          year: r.year,
          amount: r.net_salary,
          actorId: "admin-1",
        },
        fakeDb
      );
      expect(acc.ok).toBe(true);
    }

    let tb = await getGlTrialBalance("m-test", fakeDb);
    expect(tb.report.isBalanced).toBe(true);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.LIABILITY_SALARY_PAYABLE)
        ?.signedBalance
    ).toBe(82000);

    const { cancelPendingSalaryRecord } = await import("@/app/actions/staff");

    for (const r of records) {
      const res = await cancelPendingSalaryRecord({
        recordId: r.id,
        reason: "ভুল ড্রাফট বাতিল",
      });
      expect(res.success).toBe(true);
      expect(res.alreadyCancelled).toBe(false);
    }

    // All 3 records preserved with status CANCELLED (excluded from active pending/grand totals)
    const saved: StaffSalaryPaymentRecord[] = stateHolder.current.meta.staff_salary_records;
    expect(saved).toHaveLength(3);
    expect(saved.every((r) => r.status === "CANCELLED")).toBe(true);
    const activePendingTotal = saved
      .filter((r) => r.status === "PENDING")
      .reduce((s, r) => s + r.net_salary, 0);
    expect(activePendingTotal).toBe(0);

    // Exactly 3 accrual entries + 3 reversal entries; Salary Payable & Salary Expense back to 0
    expect(
      stateHolder.current.gl_journal_entries.filter((e) => e.source_type === "SALARY_ACCRUAL")
    ).toHaveLength(3);
    expect(
      stateHolder.current.gl_journal_entries.filter((e) => e.source_type === "REVERSAL")
    ).toHaveLength(3);

    tb = await getGlTrialBalance("m-test", fakeDb);
    expect(tb.report.isBalanced).toBe(true);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.LIABILITY_SALARY_PAYABLE)
        ?.signedBalance
    ).toBe(0);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.EXPENSE_SALARY)?.signedBalance
    ).toBe(0);

    // 3 PAYROLL_RECORD_CANCELLED audit entries naming actor, staff, month, amount
    expect(stateHolder.current.audits).toHaveLength(3);
    expect(stateHolder.current.audits[0]).toMatchObject({
      action: "PAYROLL_RECORD_CANCELLED",
      entityId: "sal_mamun_2026_12",
      actorEmail: "muse@test.com",
    });
    expect(String(stateHolder.current.audits[0].summary)).toContain("মামুন");
    expect(String(stateHolder.current.audits[0].summary)).toContain("35000");
  });

  it("2. cancelling an already-CANCELLED record is a clean idempotent no-op (no extra DB write or second GL reversal)", async () => {
    const rec = makeRecord({ status: "CANCELLED", cancelled_at: "2026-12-02T01:00:00.000Z" });
    stateHolder.current.meta.staff_salary_records = [rec];

    const { cancelPendingSalaryRecord } = await import("@/app/actions/staff");
    const res = await cancelPendingSalaryRecord({ recordId: rec.id });

    expect(res.success).toBe(true);
    expect(res.alreadyCancelled).toBe(true);
    expect(stateHolder.current.madrasaUpdates).toBe(0);
    expect(stateHolder.current.gl_journal_entries).toHaveLength(0);
    expect(stateHolder.current.audits).toHaveLength(0);
  });

  it("3. cancelling a PAID record is refused with a clear Bengali message and mutates nothing", async () => {
    const paidRec = makeRecord({
      status: "PAID",
      expense_id: "exp-paid-1",
      payment_date: "2026-12-02",
    });
    stateHolder.current.meta.staff_salary_records = [paidRec];

    const { cancelPendingSalaryRecord } = await import("@/app/actions/staff");
    const res = await cancelPendingSalaryRecord({ recordId: paidRec.id });

    expect(res.success).toBeUndefined();
    expect(res.error).toContain("পরিশোধিত বেতন রেকর্ড");
    expect(stateHolder.current.meta.staff_salary_records[0].status).toBe("PAID");
    expect(stateHolder.current.madrasaUpdates).toBe(0);
    expect(stateHolder.current.audits).toHaveLength(0);
  });

  it("4. cancelling a PENDING record when Round 14 GL tables are absent succeeds cleanly as a book-only operation", async () => {
    stateHolder.current.simulateMissingGlTables = true;
    const rec = makeRecord({ id: "sal_stf1_2026_12", status: "PENDING" });
    stateHolder.current.meta.staff_salary_records = [rec];

    const { cancelPendingSalaryRecord } = await import("@/app/actions/staff");
    const res = await cancelPendingSalaryRecord({ recordId: rec.id });

    expect(res.success).toBe(true);
    expect(stateHolder.current.meta.staff_salary_records[0].status).toBe("CANCELLED");
    expect(stateHolder.current.audits).toHaveLength(1);
    expect(stateHolder.current.audits[0].action).toBe("PAYROLL_RECORD_CANCELLED");
  });

  it("5. re-generating the same month after cancel skips CANCELLED records (pinned semantics: no duplicate record or GL accrual)", async () => {
    const cancelledRec = makeRecord({
      id: "sal_stf1_2026_12",
      staff_id: "stf1",
      month: "12",
      year: "2026",
      status: "CANCELLED",
    });
    stateHolder.current.meta.staff_salary_records = [cancelledRec];

    const { generateMonthlyPayroll } = await import("@/app/actions/staff");
    const genRes = await generateMonthlyPayroll("12", "2026");

    expect(genRes.success).toBe(true);
    expect(genRes.count).toBe(0);
    expect(fakeDb.rpc).not.toHaveBeenCalledWith("finance_draft_payroll", expect.anything());
    expect(stateHolder.current.gl_journal_entries).toHaveLength(0);
  });

  it("6. pre-Round-15 trigger refusal returns actionable migration message and does NOT reverse GL", async () => {
    stateHolder.current.simulatePreRound15Trigger = true;
    const rec = makeRecord({ id: "sal_stf1_2026_12", status: "PENDING" });
    stateHolder.current.meta.staff_salary_records = [rec];

    await postGlForSalaryAccrual(
      {
        madrasaId: "m-test",
        date: "2026-12-02",
        payrollRecordId: rec.id,
        staffName: rec.staff_name,
        month: rec.month,
        year: rec.year,
        amount: rec.net_salary,
        actorId: "admin-1",
      },
      fakeDb
    );

    const { cancelPendingSalaryRecord } = await import("@/app/actions/staff");
    const res = await cancelPendingSalaryRecord({ recordId: rec.id });

    expect(res.success).toBeUndefined();
    expect(res.error).toContain("supabase_round15_payroll_cancel_migration.sql");
    // GL accrual was NOT reversed because metadata save failed
    expect(
      stateHolder.current.gl_journal_entries.filter((e) => e.source_type === "REVERSAL")
    ).toHaveLength(0);
  });
});
