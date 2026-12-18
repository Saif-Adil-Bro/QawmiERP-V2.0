import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import path from "path";

const mocks = vi.hoisted(() => ({
  writeGuard: vi.fn(),
  requirePermission: vi.fn(),
  createAdminClient: vi.fn(),
  createClient: vi.fn(),
  getAuthUser: vi.fn(),
  getAuthMadrasaId: vi.fn(),
  logAuditEvent: vi.fn(),
  getStructuredMadrasaSetting: vi.fn(),
  saveStructuredMadrasaSetting: vi.fn(),
  getFeeMetadata: vi.fn(),
  invalidateFeeStoreCache: vi.fn(),
  fundCatalog: vi.fn(),
  postingFund: vi.fn(),
  changeVoucherStatus: vi.fn(),
  getMadrasaMetadata: vi.fn(),
  assertAccountingPeriodUnlocked: vi.fn(),
  treasuryAccess: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/action-authorization", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/action-authorization")>();
  return {
    ...actual,
    writeGuard: (...args: any[]) => mocks.writeGuard(...args),
  };
});

vi.mock("@/lib/permissions-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/permissions-server")>();
  return {
    ...actual,
    requirePermission: (...args: any[]) => mocks.requirePermission(...args),
  };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: (...args: any[]) => mocks.createAdminClient(...args),
}));

vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: (...args: any[]) => mocks.createAdminClient(...args),
  createClient: (...args: any[]) => mocks.createClient(...args),
  getAuthUser: (...args: any[]) => mocks.getAuthUser(...args),
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: (...args: any[]) => mocks.getAuthMadrasaId(...args),
}));

vi.mock("@/lib/audit-log", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit-log")>();
  return {
    ...actual,
    logAuditEvent: (...args: any[]) => mocks.logAuditEvent(...args),
  };
});

vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: (...args: any[]) => mocks.getStructuredMadrasaSetting(...args),
  saveStructuredMadrasaSetting: (...args: any[]) => mocks.saveStructuredMadrasaSetting(...args),
}));

vi.mock("@/lib/fee-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/fee-store")>();
  return {
    ...actual,
    getFeeMetadata: (...args: any[]) => mocks.getFeeMetadata(...args),
    invalidateFeeStoreCache: (...args: any[]) => mocks.invalidateFeeStoreCache(...args),
  };
});

vi.mock("@/lib/finance/funds", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/finance/funds")>();
  return {
    ...actual,
    fundCatalog: (...args: any[]) => mocks.fundCatalog(...args),
    postingFund: (...args: any[]) => mocks.postingFund(...args),
  };
});

vi.mock("@/lib/finance/voucher-status", () => ({
  changeVoucherStatus: (...args: any[]) => mocks.changeVoucherStatus(...args),
}));

vi.mock("@/lib/sessions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessions")>();
  return {
    ...actual,
    getMadrasaMetadata: (...args: any[]) => mocks.getMadrasaMetadata(...args),
  };
});

vi.mock("@/lib/lock-guards", () => ({
  assertAccountingPeriodUnlocked: (...args: any[]) =>
    mocks.assertAccountingPeriodUnlocked(...args),
}));

vi.mock("@/lib/finance/treasury-access", () => ({
  treasuryAccess: (...args: any[]) => mocks.treasuryAccess(...args),
}));

import {
  canManageFinance,
  canReadSchoolFinance,
  canRestoreVoidedFinance,
  financeDeniedRoles,
} from "@/lib/finance/access";
import { MODULE_POLICIES } from "@/lib/action-authorization";
import {
  isFeePaymentItemRestrictedFundBlocked,
  isRestrictedFeeTypeReclassifyBlocked,
  isRestrictedFund,
  isRestrictedFundDisallowedForFeeType,
} from "@/lib/fund-utils";
import {
  bumpExpenseVoucherNo,
  validateExpenseVoucherNo,
} from "@/lib/finance/voucher-numbers";
import { validateMobilePosting } from "@/lib/finance/mobile-posting";
import { validateFundChange } from "@/lib/finance/mobile-catalog";
import { feeReceiptWrite } from "@/lib/finance/mobile-fees";
import { collectSingleFee } from "@/lib/finance/fee-api";
import {
  computeTrialBalance,
  type GlAccount,
  type GlJournalLine,
} from "@/lib/finance/double-entry";
import {
  clearGlPendingSync,
  findUnreversedGlEntryId,
  getGlPendingSyncEntries,
  postGlForExpense,
  postJournalEntry,
  recordGlPendingSync,
  reverseGlForSource,
  reverseJournalEntry,
} from "@/lib/finance/double-entry-server";
import { getAnnualAuditStatement } from "@/app/actions/audit";
import {
  getNextExpenseVoucherNo,
  getUnifiedIncomeHistory,
} from "@/app/actions/accounting";
import { recordJournal } from "@/app/actions/treasury";

const TENANT_A = "madrasa-a";
const TENANT_B = "madrasa-b";

function createGlMockDb(options?: {
  entries?: Array<Record<string, any>>;
  lines?: Array<Record<string, any>>;
  accounts?: Array<Record<string, any>>;
  failLinesInsert?: boolean;
  failRollbackDelete?: boolean;
  failEntriesSelect?: { code: string; message: string };
  missingSchema?: boolean;
}) {
  let seq = 1;
  const state = {
    gl_accounts: options?.accounts ?? [
      {
        id: "acc-cash-gen",
        madrasa_id: TENANT_A,
        code: "1001",
        name_bn: "ক্যাশ — সাধারণ ফান্ড",
        name_en: "Cash — General",
        account_type: "asset",
        fund_id: "fund-general",
        ref_key: "cash:fund-general",
        is_system: true,
        is_active: true,
      },
      {
        id: "acc-exp-gen",
        madrasa_id: TENANT_A,
        code: "5005",
        name_bn: "সাধারণ পরিচালন ব্যয়",
        name_en: "General Operating Expense",
        account_type: "expense",
        fund_id: null,
        ref_key: "expense:head:general",
        is_system: true,
        is_active: true,
      },
      {
        id: "acc-ar",
        madrasa_id: TENANT_A,
        code: "1200",
        name_bn: "ছাত্র বকেয়া",
        name_en: "Fee Receivables",
        account_type: "asset",
        fund_id: null,
        ref_key: "ar:student_fees",
        is_system: true,
        is_active: true,
      },
    ],
    gl_journal_entries: options?.entries ?? [],
    gl_journal_lines: options?.lines ?? [],
  };

  function queryTable(table: keyof typeof state) {
    const filters: Array<(row: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingDelete = false;
    let limitN: number | null = null;

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      if (options?.missingSchema) {
        return {
          data: null,
          error: { code: "42P01", message: `relation "public.${table}" does not exist` },
        };
      }
      if (
        table === "gl_journal_entries" &&
        !pendingInsert &&
        !pendingDelete &&
        options?.failEntriesSelect
      ) {
        return { data: null, error: options.failEntriesSelect };
      }
      if (pendingInsert) {
        if (table === "gl_journal_lines" && options?.failLinesInsert) {
          return { data: null, error: { code: "23503", message: "simulated lines insert failure" } };
        }
        const items = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        const inserted = items.map((item) => {
          const row = {
            id: item.id || `${table}-${seq++}`,
            created_at: new Date(Date.now() + seq * 1000).toISOString(),
            ...item,
          };
          state[table].push(row);
          return row;
        });
        return {
          data: mode === "many" ? inserted : inserted[0] ?? null,
          error: null,
        };
      }
      if (pendingDelete) {
        if (table === "gl_journal_entries" && options?.failRollbackDelete) {
          return { data: null, error: { code: "57014", message: "rollback delete failed" } };
        }
        const removed: any[] = [];
        for (let i = state[table].length - 1; i >= 0; i--) {
          if (filters.every((fn) => fn(state[table][i]))) {
            removed.push(state[table][i]);
            state[table].splice(i, 1);
          }
        }
        return { data: removed, error: null };
      }
      let matched = state[table].filter((r) => filters.every((fn) => fn(r)));
      if (limitN !== null) matched = matched.slice(0, limitN);
      if (mode === "single" || mode === "maybeSingle") {
        return { data: matched[0] ?? null, error: null };
      }
      return { data: matched, error: null };
    };

    const builder: any = {
      select: () => builder,
      insert: (payload: any) => {
        pendingInsert = payload;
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
      order: () => builder,
      limit: (n: number) => {
        limitN = n;
        return builder;
      },
      single: () => run("single"),
      maybeSingle: () => run("maybeSingle"),
      then: (resolve: any, reject: any) => run("many").then(resolve, reject),
    };
    return builder;
  }

  return {
    state,
    from: (table: string) => {
      if (table in state) return queryTable(table as keyof typeof state);
      const empty: any = {
        select: () => empty,
        eq: () => empty,
        order: () => empty,
        limit: () => empty,
        maybeSingle: async () => ({ data: null, error: null }),
        single: async () => ({ data: null, error: null }),
        then: (resolve: any) => Promise.resolve({ data: [], error: null }).then(resolve),
      };
      return empty;
    },
  };
}

describe("FOLLOWUP152 — Finance Guards, Operation Permissions, Restricted Funds & GL Hardening", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.logAuditEvent.mockResolvedValue({ success: true });
    mocks.assertAccountingPeriodUnlocked.mockResolvedValue({ allowed: true });
    mocks.getStructuredMadrasaSetting.mockResolvedValue({ value: [] });
    mocks.saveStructuredMadrasaSetting.mockResolvedValue({ ok: true });
    mocks.getMadrasaMetadata.mockResolvedValue({});
  });

  // ==========================================================================
  // PART A — Unguarded reads closed + tenant match + bank account projection
  // ==========================================================================
  describe("A. Unguarded finance reads & bank account projection", () => {
    it("denies getAnnualAuditStatement when financeRead guard rejects (guardian/student/teacher)", async () => {
      mocks.getAuthUser.mockResolvedValue({ id: "u-guardian" });
      mocks.getAuthMadrasaId.mockResolvedValue(TENANT_A);
      mocks.writeGuard.mockResolvedValue({
        allowed: false,
        error: "হিসাব দেখার অনুমতি আপনার নেই।",
      });
      await expect(getAnnualAuditStatement("2026")).resolves.toBeNull();
      expect(mocks.writeGuard).toHaveBeenCalledWith("financeRead");
    });

    it("denies getAnnualAuditStatement on cross-tenant madrasaId mismatch", async () => {
      mocks.getAuthUser.mockResolvedValue({ id: "u-admin" });
      mocks.getAuthMadrasaId.mockResolvedValue(TENANT_B);
      mocks.writeGuard.mockResolvedValue({
        allowed: true,
        madrasaId: TENANT_A,
        roles: ["admin"],
        permissions: ["finance.view", "finance.manage"],
        deniedPermissions: [],
      });
      await expect(getAnnualAuditStatement("2026")).resolves.toBeNull();
    });

    it("denies getNextExpenseVoucherNo and getUnifiedIncomeHistory without financeRead", async () => {
      mocks.getAuthMadrasaId.mockResolvedValue(TENANT_A);
      mocks.writeGuard.mockResolvedValue({
        allowed: false,
        error: "হিসাব দেখার অনুমতি আপনার নেই।",
      });
      await expect(getNextExpenseVoucherNo("2026-04-01")).rejects.toThrow(
        "হিসাব দেখার অনুমতি নেই।"
      );
      await expect(getUnifiedIncomeHistory()).rejects.toThrow("হিসাব দেখার অনুমতি নেই।");
    });

    it("denies getUnifiedIncomeHistory on cross-tenant madrasaId mismatch", async () => {
      mocks.getAuthMadrasaId.mockResolvedValue(TENANT_B);
      mocks.writeGuard.mockResolvedValue({
        allowed: true,
        madrasaId: TENANT_A,
        roles: ["accountant"],
        permissions: ["finance.view"],
        deniedPermissions: [],
      });
      await expect(getUnifiedIncomeHistory()).rejects.toThrow("হিসাব দেখার অনুমতি নেই।");
    });
  });

  // ==========================================================================
  // PART B — Operation permission splits & explicit deny precedence
  // ==========================================================================
  describe("B. Operation permission splits, cross-module isolation & explicit deny", () => {
    it("explicit deniedPermissions defeats role fallback in canReadSchoolFinance, canManageFinance, and canRestoreVoidedFinance", () => {
      expect(canReadSchoolFinance(["admin"], ["finance.view"], ["finance.view", "fee.view"])).toBe(
        false
      );
      expect(canManageFinance(["admin"], ["finance.manage"], ["finance.manage"])).toBe(false);
      expect(canManageFinance(["accountant"], ["finance.edit", "finance.create"], [])).toBe(false);
      expect(canManageFinance(["muhtamim"], [], [])).toBe(true);

      // Accountant MUST NOT restore voided vouchers/receipts
      expect(
        canRestoreVoidedFinance(
          ["accountant"],
          ["finance.edit", "fee.edit", "finance.delete"],
          []
        )
      ).toBe(false);
      expect(canRestoreVoidedFinance(["admin"], ["finance.delete"], [])).toBe(true);
      expect(canRestoreVoidedFinance(["admin"], ["finance.delete"], ["finance.delete"])).toBe(
        false
      );
    });

    it("keeps financeCreate/financeEdit/financeDelete/financeManage/cashbookClose separate and removes cross-module fee.* from zakat/fundraising", () => {
      expect(MODULE_POLICIES.financeCreate.permissions).toContain("finance.create");
      expect(MODULE_POLICIES.financeCreate.permissions).not.toContain("fee.create");
      expect(MODULE_POLICIES.financeEdit.permissions).not.toContain("finance.create");
      expect(MODULE_POLICIES.financeDelete.permissions).toContain("finance.delete");
      expect(MODULE_POLICIES.financeDelete.permissions).not.toContain("finance.create");
      expect(MODULE_POLICIES.financeDelete.permissions).not.toContain("finance.edit");
      expect(MODULE_POLICIES.financeManage.permissions).toEqual(["finance.manage"]);
      expect(MODULE_POLICIES.cashbookClose.roles).not.toContain("accountant");
      expect(MODULE_POLICIES.zakat.permissions).not.toContain("fee.create");
      expect(MODULE_POLICIES.zakat.permissions).not.toContain("fee.edit");
      expect(MODULE_POLICIES.fundraising.permissions).not.toContain("fee.create");
      expect(MODULE_POLICIES.anomalyRead.denyRoles).toEqual(financeDeniedRoles);
      expect(MODULE_POLICIES.anomaly.denyRoles).toEqual(financeDeniedRoles);
    });

    it("wires mobile finance routes with split create/update/delete permissions and GET /api/anomalies with anomalyRead", () => {
      const expRoute = fs.readFileSync(
        path.join(process.cwd(), "app/api/mobile/expenses/route.ts"),
        "utf8"
      );
      const expIdRoute = fs.readFileSync(
        path.join(process.cwd(), "app/api/mobile/expenses/[id]/route.ts"),
        "utf8"
      );
      const fundsRoute = fs.readFileSync(
        path.join(process.cwd(), "app/api/mobile/funds/route.ts"),
        "utf8"
      );
      const anomaliesRoute = fs.readFileSync(
        path.join(process.cwd(), "app/api/anomalies/route.ts"),
        "utf8"
      );

      expect(expRoute).toContain('createPermissions: ["finance.create"]');
      expect(expRoute).not.toContain("fee.create");
      expect(expIdRoute).toContain('updatePermissions: ["finance.edit"]');
      expect(expIdRoute).toContain('deletePermissions: ["finance.delete"]');
      expect(fundsRoute).toContain('writeModule: "financeManage"');
      expect(fundsRoute).toContain('createPermissions: ["finance.manage"]');
      expect(anomaliesRoute).toContain('authorizeApi("anomalyRead")');
    });

    it("blocks accountant from restoring voided fee receipt via mobile feeReceiptWrite", async () => {
      const db = createGlMockDb();
      const res = await feeReceiptWrite({
        db: db as any,
        tenant: TENANT_A,
        actor: "acc-user",
        ctx: {
          userId: "acc-user",
          email: "acc@example.com",
          madrasaId: TENANT_A,
          role: "accountant",
          roles: ["accountant"],
          permissions: ["finance.edit", "fee.edit"],
          deniedPermissions: [],
          isPortalUser: false,
          user: {},
          userRow: {},
          permCtx: null,
        },
        id: "pay-1",
        operation: "update",
        payload: { status: "COMPLETED", reason: "Restore test" },
      });

      expect(res?.status).toBe(403);
      const body = await res?.json();
      expect(body.code).toBe("RESTORE_FORBIDDEN");
    });
  });

  // ==========================================================================
  // PART C — Restricted fund blocking at all layers
  // ==========================================================================
  describe("C. Restricted fund blocking across fee types, fines, advances & fund re-categorisation", () => {
    it("detects restricted funds in English and Bengali and blocks boarding/food/transport/fine/advance fees", () => {
      expect(isRestrictedFund({ id: "f1", name: "লিল্লাহ ফান্ড", code: "LILLAH", category: "Lillah" })).toBe(true);
      expect(isRestrictedFund({ id: "f2", name: "যাকাত ও ফিতরা তহবিল", code: "ZAKAT", category: "Zakat" })).toBe(true);
      expect(isRestrictedFund({ id: "f3", name: "সাধারণ ফান্ড", code: "GEN", category: "General" })).toBe(false);

      expect(isRestrictedFundDisallowedForFeeType({ code: "BOARDING", name: "বোর্ডিং ফি" })).toBe(true);
      expect(isRestrictedFundDisallowedForFeeType({ code: "TRANSPORT", name: "পরিবহন ফি" })).toBe(true);
      expect(isRestrictedFundDisallowedForFeeType({ code: "LATE_FEE", name: "বিলম্ব জরিমানা" })).toBe(true);
      expect(isRestrictedFundDisallowedForFeeType({ code: "ADVANCE", name: "অগ্রিম ফি" })).toBe(true);
      expect(isRestrictedFundDisallowedForFeeType({ code: "MONTHLY", name: "মাসিক বেতন" })).toBe(false);

      expect(
        isFeePaymentItemRestrictedFundBlocked(
          { fee_type_name: "জরিমানা" },
          { id: "fund-lillah", name: "লিল্লাহ ফান্ড", category: "Lillah" }
        )
      ).toBe(true);
      expect(
        isFeePaymentItemRestrictedFundBlocked(
          { isAdvance: true },
          { id: "fund-zakat", name: "যাকাত ফান্ড", category: "Zakat" }
        )
      ).toBe(true);
      expect(
        isFeePaymentItemRestrictedFundBlocked(
          { isFine: true },
          { id: "fund-lillah", name: "লিল্লাহ ফান্ড", category: "Lillah" }
        )
      ).toBe(true);
      expect(
        isFeePaymentItemRestrictedFundBlocked(
          { isFine: true },
          { id: "fund-general", name: "সাধারণ ফান্ড", category: "General" }
        )
      ).toBe(false);
    });

    it("blocks reclassifying a boarding/food/transport/fine/advance fee type into a generic unrestricted category", () => {
      expect(
        isRestrictedFeeTypeReclassifyBlocked(
          { code: "HOSTEL", name: "খোরাকি ফি", category: "BOARDING" },
          { code: "MISC", name: "অন্যান্য", category: "OTHER" }
        )
      ).toBe(true);
    });

    it("blocks changing fund category on mobile validateFundChange", async () => {
      mocks.fundCatalog.mockResolvedValue([
        { id: "fund-custom-1", name: "যাকাত বিশেষ", code: "ZKT2", category: "Zakat", is_default: false },
      ]);
      const res = await validateFundChange({
        db: {} as any,
        tenant: TENANT_A,
        actor: "admin-1",
        id: "fund-custom-1",
        operation: "update",
        payload: { category: "General", name: "সাধারণ বানানো" },
      });
      expect(res?.status).toBe(409);
      const body = await res?.json();
      expect(body.code).toBe("FUND_CATEGORY_IMMUTABLE");
    });
  });

  // ==========================================================================
  // PART D — Voucher serial validation & ignoring client receipt_no
  // ==========================================================================
  describe("D. Expense voucher serial format & mobile receipt_no server authority", () => {
    it("validates expense voucher format/series against expenseDate and bumps cleanly", () => {
      expect(validateExpenseVoucherNo("EXP-2604-0012", "2026-04-15")).toBe(true);
      expect(validateExpenseVoucherNo("EXP-2603-0012", "2026-04-15")).toBe(false);
      expect(validateExpenseVoucherNo("CUSTOM-999", "2026-04-15")).toBe(false);
      expect(bumpExpenseVoucherNo("EXP-2604-0012")).toBe("EXP-2604-0013");
    });

    it("ignores client-supplied receipt_no in collectSingleFee", async () => {
      const rpcSpy = vi.fn().mockImplementation((_fn: string, args: any) =>
        Promise.resolve({
          data: { id: args?.p?.id || "pay-new-1", receipt_no: "FEE-2026-0001", total_amount_received: 500 },
          error: null,
        })
      );
      const glDb = createGlMockDb();
      const fakeDb: any = {
        rpc: rpcSpy,
        from: (table: string) => {
          if (table === "students") {
            const chain: any = {
              select: () => chain,
              eq: () => chain,
              single: async () => ({
                data: { id: "stu-1", first_name: "আহমদ", last_name: "", roll_number: "1", class_name: "নাজেরা" },
                error: null,
              }),
              maybeSingle: async () => ({
                data: { id: "stu-1", first_name: "আহমদ", last_name: "", roll_number: "1", class_name: "নাজেরা" },
                error: null,
              }),
            };
            return chain;
          }
          return glDb.from(table);
        },
      };
      mocks.getFeeMetadata.mockResolvedValue({
        fee_types: [{ id: "ft-1", code: "MONTHLY", name: "মাসিক বেতন", fund_id: "fund-general" }],
        student_fees: [
          {
            id: "bill-1",
            student_id: "stu-1",
            fee_type_id: "ft-1",
            fee_type_name: "মাসিক বেতন",
            fund_id: "fund-general",
            due_amount: 500,
            status: "UNPAID",
          },
        ],
        payments: [],
      });
      mocks.postingFund.mockResolvedValue({
        id: "fund-general",
        name: "সাধারণ ফান্ড",
        category: "General",
      });
      mocks.fundCatalog.mockResolvedValue([
        { id: "fund-general", name: "সাধারণ ফান্ড", category: "General" },
      ]);

      await collectSingleFee(fakeDb, TENANT_A, "actor-1", {
        student_id: "stu-1",
        total_amount_received: 500,
        receipt_no: "SPOOFED-999999",
        payment_date: "2026-04-15",
      });

      expect(rpcSpy).toHaveBeenCalled();
      const rpcArgs = rpcSpy.mock.calls[0][1];
      expect(rpcArgs?.p?.receipt_no).toBeUndefined();
    });
  });

  // ==========================================================================
  // PART E — Mobile mass-assignment, line_items sum, salary guard & fund allowlist
  // ==========================================================================
  describe("E. Mobile expense PATCH allowlist, line_items validation, salary guard & fund allowlist", () => {
    it("rejects forbidden mass-assignment fields on mobile expense PATCH", async () => {
      const check = validateMobilePosting("expense");
      const forbiddenFields = [
        "description",
        "voucher_no",
        "created_at",
        "head_id",
        "student_id",
        "staff_id",
        "operator_id",
        "payroll_record_id",
        "status",
        "voided_at",
        "void_reason",
      ];

      for (const field of forbiddenFields) {
        const res = await check({
          db: {} as any,
          tenant: TENANT_A,
          actor: "actor-1",
          id: "exp-1",
          operation: "update",
          payload: { [field]: "tampered" },
        });
        expect(res?.status, `expected 400 for field ${field}`).toBe(400);
        const body = await res?.json();
        expect(body.code).toBe("INVALID_EXPENSE_PATCH");
      }
    });

    it("rejects mobile expense PATCH when line_items sum does not match amount", async () => {
      const check = validateMobilePosting("expense");
      const db: any = {
        from: () => ({
          select: () => ({
            eq: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: "exp-1",
                    madrasa_id: TENANT_A,
                    category: "Utilities",
                    amount: 1000,
                    fund_id: "fund-general",
                    status: "ACTIVE",
                  },
                  error: null,
                }),
              }),
            }),
          }),
        }),
      };

      const res = await check({
        db,
        tenant: TENANT_A,
        actor: "actor-1",
        id: "exp-1",
        operation: "update",
        payload: {
          amount: 1000,
          line_items: [{ label: "বিদ্যুৎ বিল", amount: 700 }],
        },
      });
      expect(res?.status).toBe(400);
      const body = await res?.json();
      expect(body.code).toBe("LINE_ITEMS_AMOUNT_MISMATCH");
    });

    it("blocks mobile salary voucher PATCH for users without salary write permission", async () => {
      const check = validateMobilePosting("expense");
      const db: any = {
        from: () => ({
          select: () => ({
            eq: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: "exp-sal-1",
                    madrasa_id: TENANT_A,
                    category: "Salary",
                    payroll_record_id: "pr-1",
                    amount: 12000,
                    fund_id: "fund-general",
                    status: "ACTIVE",
                  },
                  error: null,
                }),
              }),
            }),
          }),
        }),
      };

      const res = await check({
        db,
        tenant: TENANT_A,
        actor: "acc-1",
        ctx: {
          userId: "acc-1",
          email: "acc@example.com",
          madrasaId: TENANT_A,
          role: "accountant",
          roles: ["accountant"],
          permissions: ["finance.edit"],
          deniedPermissions: [],
          isPortalUser: false,
          user: {},
          userRow: {},
          permCtx: null,
        },
        id: "exp-sal-1",
        operation: "update",
        payload: { amount: 12500 },
      });
      expect(res?.status).toBe(403);
      const body = await res?.json();
      expect(body.code).toBe("SALARY_ACCESS_DENIED");
    });

    it("rejects protected fields (is_default, is_restricted, current_balance) and non-manage role in validateFundChange", async () => {
      const resDefault = await validateFundChange({
        db: {} as any,
        tenant: TENANT_A,
        actor: "admin-1",
        operation: "create",
        payload: { name: "Test", code: "TST", is_default: true },
      });
      expect(resDefault?.status).toBe(400);

      const resRestricted = await validateFundChange({
        db: {} as any,
        tenant: TENANT_A,
        actor: "admin-1",
        operation: "create",
        payload: { name: "Test", code: "TST", is_restricted: false },
      });
      expect(resRestricted?.status).toBe(400);

      const resNonManage = await validateFundChange({
        db: {} as any,
        tenant: TENANT_A,
        actor: "acc-1",
        ctx: {
          userId: "acc-1",
          email: "acc@example.com",
          madrasaId: TENANT_A,
          role: "accountant",
          roles: ["accountant"],
          permissions: ["finance.create", "finance.edit"],
          deniedPermissions: [],
          isPortalUser: false,
          user: {},
          userRow: {},
          permCtx: null,
        },
        operation: "create",
        payload: { name: "Test", code: "TST" },
      });
      expect(resNonManage?.status).toBe(403);
    });
  });

  // ==========================================================================
  // PART F — GL atomicity, reversal, fail-closed lookup, rollback check & pending-sync
  // ==========================================================================
  describe("F. GL reversal safety, full-set reversal, fail-closed lookup, rollback check & pending-sync", () => {
    it("blocks reversing a REVERSAL entry and reports divergenceWarning for linked operational source", async () => {
      const db = createGlMockDb({
        entries: [
          {
            id: "je-orig-1",
            madrasa_id: TENANT_A,
            entry_date: "2026-04-15",
            narration: "খরচ ভাউচার EXP-2604-0001",
            source_type: "EXPENSE",
            source_id: "exp-101",
            reversal_of: null,
          },
        ],
        lines: [
          { id: "l1", madrasa_id: TENANT_A, entry_id: "je-orig-1", account_id: "acc-exp-gen", debit: 500, credit: 0 },
          { id: "l2", madrasa_id: TENANT_A, entry_id: "je-orig-1", account_id: "acc-cash-gen", debit: 0, credit: 500 },
        ],
      });

      const firstRev = await reverseJournalEntry(
        { madrasaId: TENANT_A, originalEntryId: "je-orig-1", reason: "ভুল এন্ট্রি", actorId: "admin-1" },
        db
      );
      expect(firstRev.ok).toBe(true);
      expect(firstRev.entryId).toBeTruthy();
      expect(firstRev.linkedSource).toEqual({ sourceType: "EXPENSE", sourceId: "exp-101" });
      expect(firstRev.divergenceWarning).toContain("EXPENSE:exp-101");

      // Attempt to reverse the REVERSAL entry itself — MUST fail!
      const revOfRev = await reverseJournalEntry(
        { madrasaId: TENANT_A, originalEntryId: firstRev.entryId!, reason: "undo reversal", actorId: "admin-1" },
        db
      );
      expect(revOfRev.ok).toBe(false);
      expect(revOfRev.error).toContain("রিভার্সাল এন্ট্রি পুনরায় রিভার্স করা যাবে না");
    });

    it("reverseGlForSource reverses ALL unreversed entries for the same source (not just limit(1))", async () => {
      const db = createGlMockDb({
        entries: [
          {
            id: "je-dup-1",
            madrasa_id: TENANT_A,
            entry_date: "2026-04-15",
            narration: "Entry 1",
            source_type: "EXPENSE",
            source_id: "exp-dup",
            reversal_of: null,
          },
          {
            id: "je-dup-2",
            madrasa_id: TENANT_A,
            entry_date: "2026-04-15",
            narration: "Entry 2",
            source_type: "EXPENSE",
            source_id: "exp-dup",
            reversal_of: null,
          },
        ],
        lines: [
          { id: "l1", madrasa_id: TENANT_A, entry_id: "je-dup-1", account_id: "acc-exp-gen", debit: 300, credit: 0 },
          { id: "l2", madrasa_id: TENANT_A, entry_id: "je-dup-1", account_id: "acc-cash-gen", debit: 0, credit: 300 },
          { id: "l3", madrasa_id: TENANT_A, entry_id: "je-dup-2", account_id: "acc-exp-gen", debit: 300, credit: 0 },
          { id: "l4", madrasa_id: TENANT_A, entry_id: "je-dup-2", account_id: "acc-cash-gen", debit: 0, credit: 300 },
        ],
      });

      const res = await reverseGlForSource(
        { madrasaId: TENANT_A, sourceType: "EXPENSE", sourceId: "exp-dup", reason: "Void duplicate" },
        db
      );
      expect(res.ok).toBe(true);
      expect(res.reversedEntryIds?.length).toBe(2);
      const reversals = db.state.gl_journal_entries.filter((e) => e.source_type === "REVERSAL");
      expect(reversals.length).toBe(2);
    });

    it("findUnreversedGlEntryId fails closed on non-missing-schema DB errors and prevents double posting", async () => {
      const db = createGlMockDb({
        failEntriesSelect: { code: "08006", message: "connection timeout" },
      });

      await expect(
        findUnreversedGlEntryId(TENANT_A, "EXPENSE", "exp-99", db)
      ).rejects.toThrow("connection timeout");

      const postRes = await postGlForExpense(
        {
          madrasaId: TENANT_A,
          date: "2026-04-15",
          expenseId: "exp-99",
          category: "General",
          fundId: "fund-general",
          amount: 500,
        },
        db
      );
      expect(postRes.ok).toBe(false);
      expect(postRes.error).toContain("connection timeout");
      expect(db.state.gl_journal_entries.length).toBe(0);
    });

    it("postJournalEntry checks rollback delete error when lines insert fails and marks pendingSync", async () => {
      const db = createGlMockDb({
        failLinesInsert: true,
        failRollbackDelete: true,
      });

      const res = await postJournalEntry(
        {
          madrasaId: TENANT_A,
          entryDate: "2026-04-15",
          narration: "Test rollback failure",
          sourceType: "EXPENSE",
          sourceId: "exp-rb-1",
          lines: [
            { accountId: "acc-exp-gen", debit: 100, credit: 0 },
            { accountId: "acc-cash-gen", debit: 0, credit: 100 },
          ],
        },
        db
      );

      expect(res.ok).toBe(false);
      expect(res.pendingSync).toBe(true);
      expect(res.error).toContain("রোলব্যাকও ব্যর্থ হয়েছে");
      expect(mocks.saveStructuredMadrasaSetting).toHaveBeenCalled();
    });

    it("preserves skippedPreMigration contract while surfacing warning and pendingSync metadata", async () => {
      const db = createGlMockDb({ missingSchema: true });
      const res = await postJournalEntry(
        {
          madrasaId: TENANT_A,
          entryDate: "2026-04-15",
          narration: "Pre-migration test",
          sourceType: "EXPENSE",
          sourceId: "exp-pm-1",
          lines: [
            { accountId: "acc-exp-gen", debit: 100, credit: 0 },
            { accountId: "acc-cash-gen", debit: 0, credit: 100 },
          ],
        },
        db
      );
      expect(res.ok).toBe(true);
      expect(res.skippedPreMigration).toBe(true);
      expect(res.glSyncStatus).toBe("SKIPPED_PRE_MIGRATION");
      expect(res.pendingSync).toBe(true);
      expect(res.warning).toBeTruthy();
    });

    it("records, reads, and clears GL pending-sync markers cleanly", async () => {
      let stored: any[] = [];
      mocks.getStructuredMadrasaSetting.mockImplementation(async () => ({ value: stored }));
      mocks.saveStructuredMadrasaSetting.mockImplementation(async (_m, _ns, _k, val) => {
        stored = val;
        return { ok: true };
      });

      await recordGlPendingSync({
        madrasaId: TENANT_A,
        sourceType: "EXPENSE",
        sourceId: "exp-ps-1",
        operation: "POST",
        reason: "temporary timeout",
      });
      const list1 = await getGlPendingSyncEntries(TENANT_A);
      expect(list1).toHaveLength(1);
      expect(list1[0].attempts).toBe(1);

      await recordGlPendingSync({
        madrasaId: TENANT_A,
        sourceType: "EXPENSE",
        sourceId: "exp-ps-1",
        operation: "POST",
        reason: "retry timeout",
      });
      const list2 = await getGlPendingSyncEntries(TENANT_A);
      expect(list2[0].attempts).toBe(2);

      await clearGlPendingSync(TENANT_A, "EXPENSE", "exp-ps-1");
      const list3 = await getGlPendingSyncEntries(TENANT_A);
      expect(list3).toHaveLength(0);
    });

    it("posts GL when restoring a metadata-only fee receipt via feeReceiptWrite", async () => {
      const db = createGlMockDb();
      const dbWithRpc: any = {
        ...db,
        rpc: vi.fn().mockResolvedValue({ error: null }),
      };
      mocks.getFeeMetadata.mockResolvedValue({
        payments: [
          {
            id: "meta-pay-1",
            receipt_no: "FEE-META-01",
            student_name: "তারিক",
            payment_date: "2026-04-15",
            total_amount_received: 750,
            fund_id: "fund-general",
            fund_name: "সাধারণ ফান্ড",
            allocations: [{ fund_id: "fund-general", allocated_amount: 750 }],
          },
        ],
      });

      const res = await feeReceiptWrite({
        db: dbWithRpc,
        tenant: TENANT_A,
        actor: "admin-1",
        ctx: {
          userId: "admin-1",
          email: "admin@example.com",
          madrasaId: TENANT_A,
          role: "admin",
          roles: ["admin"],
          permissions: ["finance.delete", "finance.manage"],
          deniedPermissions: [],
          isPortalUser: false,
          user: {},
          userRow: {},
          permCtx: null,
        },
        id: "meta-pay-1",
        operation: "update",
        payload: { status: "COMPLETED", reason: "Restore verified receipt" },
      });

      expect(res?.status).toBe(200);
      expect(db.state.gl_journal_entries.length).toBe(1);
      expect(db.state.gl_journal_entries[0].source_type).toBe("FEE_PAYMENT");
      expect(db.state.gl_journal_entries[0].source_id).toBe("meta-pay-1");
    });
  });

  // ==========================================================================
  // PART G — Journal src/dst validation, Trial balance reconciliation & SQL check
  // ==========================================================================
  describe("G. Treasury journal src/dst validation, Trial Balance reconciliation & SQL migration", () => {
    it("rejects invalid src/dst combinations by kind in recordJournal", async () => {
      mocks.treasuryAccess.mockResolvedValue({
        db: {},
        tenant: TENANT_A,
        actor: "admin-1",
        gate: { allowed: true, logAudit: vi.fn().mockResolvedValue({ success: true }) },
      });

      const makeFd = (fields: Record<string, string>) => {
        const fd = new FormData();
        for (const [k, v] of Object.entries(fields)) fd.set(k, v);
        return fd;
      };

      const res1 = await recordJournal(
        { message: "" },
        makeFd({
          kind: "TRANSFER",
          date: "2026-04-15",
          amount: "100",
          src: "fund-general",
          dst: "fund-general",
          reason: "Same fund",
        })
      );
      expect(res1.ok).toBeFalsy();
      expect(res1.message).toContain("ট্রান্সফার");

      const res2 = await recordJournal(
        { message: "" },
        makeFd({
          kind: "OPENING",
          date: "2026-04-15",
          amount: "100",
          src: "fund-general",
          dst: "fund-lillah",
          reason: "Opening should not have src",
        })
      );
      expect(res2.ok).toBeFalsy();
      expect(res2.message).toContain("গন্তব্য");

      const res3 = await recordJournal(
        { message: "" },
        makeFd({
          kind: "ADJUST_OUT",
          date: "2026-04-15",
          amount: "100",
          src: "fund-general",
          dst: "fund-lillah",
          reason: "Adjust out should not have dst",
        })
      );
      expect(res3.ok).toBeFalsy();
      expect(res3.message).toContain("উৎস");
    });

    it("detects orphan lines and unbalanced journal entries in computeTrialBalance reconciliation", () => {
      const accounts: GlAccount[] = [
        {
          id: "a1",
          madrasa_id: TENANT_A,
          code: "1001",
          name_bn: "ক্যাশ",
          account_type: "asset",
          is_system: true,
          is_active: true,
        },
        {
          id: "a2",
          madrasa_id: TENANT_A,
          code: "4001",
          name_bn: "আয়",
          account_type: "income",
          is_system: true,
          is_active: true,
        },
      ];

      const goodLines: GlJournalLine[] = [
        { id: "l1", madrasa_id: TENANT_A, entry_id: "e1", account_id: "a1", debit: 500, credit: 0 },
        { id: "l2", madrasa_id: TENANT_A, entry_id: "e1", account_id: "a2", debit: 0, credit: 500 },
      ];
      const goodReport = computeTrialBalance(accounts, goodLines, [{ id: "e1" }]);
      expect(goodReport.isBalanced).toBe(true);
      expect(goodReport.reconciliation?.reconciled).toBe(true);
      expect(goodReport.reconciliation?.orphanLineCount).toBe(0);
      expect(goodReport.reconciliation?.unbalancedEntryIds).toEqual([]);

      const badLines: GlJournalLine[] = [
        ...goodLines,
        {
          id: "l3",
          madrasa_id: TENANT_A,
          entry_id: "e-missing",
          account_id: "a-missing",
          debit: 100,
          credit: 0,
        },
      ];
      const badReport = computeTrialBalance(accounts, badLines, [{ id: "e1" }]);
      expect(badReport.isBalanced).toBe(false);
      expect(badReport.reconciliation?.reconciled).toBe(false);
      expect(badReport.reconciliation?.orphanLineCount).toBe(1);
      expect(badReport.reconciliation?.orphanAccountLineCount).toBe(1);
      expect(badReport.reconciliation?.unbalancedEntryIds).toContain("e-missing");
    });

    it("includes additive, idempotent, fail-soft SQL migration supabase_followup152_finance_gl_hardening.sql", () => {
      const sqlPath = path.join(process.cwd(), "supabase_followup152_finance_gl_hardening.sql");
      expect(fs.existsSync(sqlPath)).toBe(true);
      const sql = fs.readFileSync(sqlPath, "utf8");
      expect(sql).toContain("ADD COLUMN IF NOT EXISTS idempotency_key");
      expect(sql).toContain("CREATE UNIQUE INDEX IF NOT EXISTS");
      expect(sql).toContain("NOTIFY pgrst, 'reload schema'");
      expect(sql.toUpperCase()).not.toContain("DROP TABLE");
      expect(sql.toUpperCase()).not.toContain("DROP COLUMN");
    });
  });
});
