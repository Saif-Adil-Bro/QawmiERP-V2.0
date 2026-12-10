import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const TENANT_EMPTY = "33333333-3333-4333-8333-333333333333";

// In-memory multi-tenant state to simulate relational + metadata paths faithfully
const state = vi.hoisted(() => ({
  activeTenant: "11111111-1111-4111-8111-111111111111",
  unmigratedRpc: false,
  metadataByTenant: new Map<string, Record<string, any>>(),
  feeTypesTable: [] as Array<Record<string, any>>,
  studentFeesTable: [] as Array<Record<string, any>>,
  feeStructuresTable: [] as Array<Record<string, any>>,
  feePaymentsTable: [] as Array<Record<string, any>>,
  zakatFundsTable: [] as Array<Record<string, any>>,
  studentsTable: [] as Array<Record<string, any>>,
}));

const mocks = vi.hoisted(() => ({
  revalidatePath: vi.fn(),
  logAuditEvent: vi.fn(async () => ({ success: true })),
  requirePermission: vi.fn(async () => ({ allowed: true })),
  writeGuard: vi.fn(async () => ({
    allowed: true,
    userId: "user-1",
    madrasaId: state.activeTenant,
    roles: ["super_admin"],
    permissions: ["finance.manage", "fee.edit", "fee.create"],
  })),
  getAuthUser: vi.fn(async () => ({ id: "user-1", email: "admin@test.local" })),
  getAuthMadrasaId: vi.fn(async () => state.activeTenant),
  billingSession: vi.fn(async () => "session-2026"),
  invalidateMadrasaMetadataCache: vi.fn(),
}));

const SYSTEM_IDS = new Set([
  "ft_admission",
  "ft_monthly",
  "ft_exam",
  "ft_hostel",
  "ft_books",
  "ft_library",
  "ft_idcard",
  "ft_transport",
  "ft_uniform",
  "ft_certificate",
  "ft_other",
]);

const VIRTUAL_FUNDS_RPC = [
  { id: "fund-general", code: "GEN", category: "General", name: "সাধারণ ফান্ড (General Fund)", is_default: true, is_active: true },
  { id: "fund-lillah", code: "LIL", category: "Lillah", name: "লিল্লাহ বোর্ডিং ফান্ড (Lillah Fund)", is_default: true, is_active: true },
  { id: "fund-zakat", code: "ZKT", category: "Zakat", name: "যাকাত ফান্ড (Zakat Fund)", is_default: true, is_active: true },
  { id: "fund-fitra", code: "FTR", category: "Fitra", name: "ফিতরা ও সদকা ফান্ড (Fitra & Sadaqah)", is_default: true, is_active: true },
  { id: "fund-dev", code: "DEV", category: "Development", name: "মসজিদ ও উন্নয়ন ফান্ড (Development Fund)", is_default: true, is_active: true },
  { id: "fund-orphan", code: "ORP", category: "Education", name: "এতিম কল্যাণ ফান্ড (Orphan Welfare Fund)", is_default: true, is_active: true },
];

function getMeta(tenant: string): Record<string, any> {
  return JSON.parse(JSON.stringify(state.metadataByTenant.get(tenant) || {}));
}

function setMeta(tenant: string, next: Record<string, any>): boolean {
  state.metadataByTenant.set(tenant, JSON.parse(JSON.stringify(next)));
  return true;
}

function isLegacyTenant(meta: Record<string, any>): boolean {
  const raw = String(meta?.presets_state ?? "").trim().toLowerCase();
  return !raw || raw === "legacy";
}

function makeQuery(table: string) {
  const filters: Array<(row: any) => boolean> = [];
  let headCount = false;

  const getRows = () => {
    const src =
      table === "fee_types"
        ? state.feeTypesTable
        : table === "student_fees"
          ? state.studentFeesTable
          : table === "fee_structures"
            ? state.feeStructuresTable
            : table === "fee_payments"
              ? state.feePaymentsTable
              : table === "zakat_funds"
                ? state.zakatFundsTable
                : table === "students"
                  ? state.studentsTable
                  : [];
    return src.filter((r) => filters.every((fn) => fn(r)));
  };

  const chain: any = {
    select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
      if (opts?.head) headCount = true;
      return chain;
    },
    eq: (col: string, val: any) => {
      filters.push((r) => r[col] === val);
      return chain;
    },
    in: (col: string, vals: any[]) => {
      filters.push((r) => vals.includes(r[col]));
      return chain;
    },
    order: () => chain,
    limit: () => chain,
    range: () => chain,
    maybeSingle: async () => {
      const found = getRows()[0] ?? null;
      return { data: found, error: null };
    },
    single: async () => {
      const found = getRows()[0] ?? null;
      return found ? { data: found, error: null } : { data: null, error: { message: "Not found" } };
    },
    insert: async (payload: any) => {
      const rows = Array.isArray(payload) ? payload : [payload];
      if (table === "zakat_funds") {
        for (const r of rows) {
          state.zakatFundsTable.push({ ...r });
        }
      }
      return { data: rows, error: null };
    },
    upsert: async (payload: any) => {
      const rows = Array.isArray(payload) ? payload : [payload];
      if (table === "fee_types") {
        for (const r of rows) {
          const idx = state.feeTypesTable.findIndex((x) => x.id === r.id);
          if (idx >= 0) state.feeTypesTable[idx] = { ...state.feeTypesTable[idx], ...r };
          else state.feeTypesTable.push({ ...r });
        }
      }
      return { data: rows, error: null };
    },
    delete: () => {
      const delFilters: Array<(r: any) => boolean> = [];
      const delChain: any = {
        eq: (col: string, val: any) => {
          delFilters.push((r) => r[col] === val);
          return delChain;
        },
        then: (resolve: any) => {
          if (table === "fee_types") {
            state.feeTypesTable = state.feeTypesTable.filter(
              (r) => !delFilters.every((fn) => fn(r)),
            );
          }
          resolve({ data: null, error: null });
        },
      };
      return delChain;
    },
    then: (resolve: any) => {
      const matched = getRows();
      if (headCount) {
        resolve({ data: null, count: matched.length, error: null });
      } else {
        resolve({ data: matched, error: null });
      }
    },
  };
  return chain;
}

const mockDb = {
  from: (table: string) => makeQuery(table),
  rpc: async (fn: string, params: Record<string, any>) => {
    if (fn === "finance_fund_catalog") {
      const tenant = params.p_tenant;
      const meta = getMeta(tenant);
      const owned = state.zakatFundsTable.filter((z) => z.madrasa_id === tenant);
      const custom = Array.isArray(meta.custom_funds) ? meta.custom_funds : [];
      const includeVirtual = state.unmigratedRpc || isLegacyTenant(meta);
      const map = new Map<string, any>();
      for (const f of [...owned, ...custom, ...(includeVirtual ? VIRTUAL_FUNDS_RPC : [])]) {
        if (!map.has(f.id)) map.set(f.id, f);
      }
      return { data: Array.from(map.values()), error: null };
    }

    if (fn === "finance_posting_fund") {
      const tenant = params.p_tenant;
      const id = params.p_id;
      const meta = getMeta(tenant);
      const owned = state.zakatFundsTable.filter((z) => z.madrasa_id === tenant && z.is_active !== false);
      const includeVirtual = state.unmigratedRpc || isLegacyTenant(meta);
      const pool = [...owned, ...(includeVirtual ? VIRTUAL_FUNDS_RPC : [])];
      const found = pool.find((f) => f.id === id && f.is_active !== false);
      if (!found) {
        if (!state.unmigratedRpc && String(meta.presets_state || "").toLowerCase() === "empty" && pool.length === 0) {
          return {
            data: null,
            error: { message: "কোনো সক্রিয় ফান্ড নেই। আগে প্রিসেট লোড করুন বা কাস্টম তৈরি করুন।" },
          };
        }
        return { data: null, error: { message: "সক্রিয় ফান্ডের সঠিক আইডি নির্বাচন করুন।" } };
      }
      return { data: found, error: null };
    }

    if (fn === "finance_fee_config") {
      const { p_tenant: tenant, p_key: key, p_changes: diff } = params;
      const meta = getMeta(tenant);
      const hasMetaFeeRows =
        (Array.isArray(meta.payments) && meta.payments.length > 0) ||
        (Array.isArray(meta.student_fees) && meta.student_fees.length > 0) ||
        (Array.isArray(meta.fee_structures) && meta.fee_structures.length > 0) ||
        (Array.isArray(meta.fee_types) && meta.fee_types.length > 0);
      const hasRel =
        state.studentFeesTable.some((r) => r.madrasa_id === tenant) ||
        state.feeStructuresTable.some((r) => r.madrasa_id === tenant) ||
        state.feePaymentsTable.some((r) => r.madrasa_id === tenant) ||
        (!hasMetaFeeRows && state.feeTypesTable.some((r) => r.madrasa_id === tenant));

      if (key === "fee_types") {
        if (!hasRel) {
          let list: any[] = Array.isArray(meta.fee_types) ? [...meta.fee_types] : [...(params.p_base || [])];
          for (const c of diff) {
            if (c.after === null) {
              list = list.filter((x) => x.id !== c.id);
            } else {
              const idx = list.findIndex((x) => x.id === c.id);
              if (idx >= 0) list[idx] = c.after;
              else list.push(c.after);
            }
          }
          setMeta(tenant, { ...meta, fee_types: list });
          return { data: null, error: null };
        }

        // Relational path
        for (const c of diff) {
          const rid = c.id;
          if (state.unmigratedRpc) {
            // Simulate un-migrated live finance_fee_config failing cross-tenant ON CONFLICT(id) WHERE madrasa_id = p_tenant
            const existing = state.feeTypesTable.find((ft) => ft.id === rid);
            if (c.after === null) {
              if (existing && existing.madrasa_id === tenant) {
                existing.is_active = false;
              }
            } else if (existing && existing.madrasa_id !== tenant) {
              return { data: null, error: { message: "অন্য প্রতিষ্ঠানের খাত। নতুন খাত তৈরি করুন।" } };
            } else if (existing) {
              Object.assign(existing, c.after, { madrasa_id: tenant });
            } else {
              state.feeTypesTable.push({ ...c.after, madrasa_id: tenant });
            }
          } else {
            // Migrated FOLLOWUP135 finance_fee_config
            if (SYSTEM_IDS.has(rid)) {
              if (c.after === null) {
                return {
                  data: null,
                  error: {
                    message:
                      "সিস্টেমের নির্ধারিত ফি খাত মুছে ফেলা যাবে না। প্রয়োজন না হলে এটি নিষ্ক্রিয় (is_active বন্ধ) করে রাখুন।",
                  },
                };
              }
              const overrides = { ...(meta.fee_type_overrides || {}) };
              overrides[rid] = {
                ...c.after,
                id: rid,
                madrasa_id: tenant,
                is_system: true,
                is_active: c.after.is_active !== false,
                updated_at: new Date().toISOString(),
              };
              setMeta(tenant, { ...meta, fee_type_overrides: overrides });
              if (!state.feeTypesTable.some((ft) => ft.id === rid)) {
                state.feeTypesTable.push({
                  ...c.after,
                  id: rid,
                  madrasa_id: tenant,
                  is_active: true,
                  is_system: true,
                });
              }
            } else if (c.after === null) {
              const hasRefs = state.studentFeesTable.some(
                (sf) => sf.madrasa_id === tenant && sf.fee_type_id === rid,
              );
              if (hasRefs) {
                return {
                  data: null,
                  error: {
                    message:
                      "এই ফি খাতে ইতিমধ্যে শিক্ষার্থীর বিল তৈরি করা আছে, তাই এটি মুছে ফেলা যাবে না। এর পরিবর্তে খাতটি নিষ্ক্রিয় (is_active বন্ধ) করে রাখুন।",
                  },
                };
              }
              state.feeTypesTable = state.feeTypesTable.filter(
                (ft) => !(ft.madrasa_id === tenant && ft.id === rid && !ft.is_system),
              );
            } else {
              const existing = state.feeTypesTable.find((ft) => ft.id === rid);
              if (existing && existing.madrasa_id !== tenant) {
                return { data: null, error: { message: "অন্য প্রতিষ্ঠানের খাত। নতুন খাত তৈরি করুন।" } };
              }
              if (existing) Object.assign(existing, c.after, { madrasa_id: tenant });
              else state.feeTypesTable.push({ ...c.after, madrasa_id: tenant });
            }
          }
        }
        return { data: null, error: null };
      }

      return { data: null, error: null };
    }

    return { data: null, error: null };
  },
};

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => mockDb,
  createAdminClient: async () => mockDb,
  getAuthUser: mocks.getAuthUser,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: async () => mockDb,
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async (tenant: string) => getMeta(tenant)),
  saveMadrasaMetadata: vi.fn(async (tenant: string, next: Record<string, any>) => setMeta(tenant, next)),
  invalidateMadrasaMetadataCache: mocks.invalidateMadrasaMetadataCache,
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: mocks.logAuditEvent,
  isMissingTableError: () => false,
}));

vi.mock("@/lib/permissions-server", () => ({
  requirePermission: mocks.requirePermission,
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: mocks.writeGuard,
  canReadSchoolFinance: () => true,
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: mocks.getAuthMadrasaId,
}));

vi.mock("@/lib/finance/billing-session", () => ({
  billingSession: mocks.billingSession,
}));

vi.mock("@/lib/portal/identity", () => ({
  webIdentity: vi.fn(async () => ({
    userId: "user-1",
    tenant: state.activeTenant,
    userRow: { id: "user-1", role: "super_admin" },
    perms: {
      profile: { primaryRole: "super_admin" },
      roles: ["super_admin"],
      summary: { effectivePermissions: ["finance.manage", "fee.edit", "fee.create"] },
    },
  })),
  hasRole: vi.fn((identity: any, roles: string[]) =>
    (identity?.perms?.roles || []).some((r: string) => roles.includes(r)),
  ),
  linkedStudents: vi.fn(async () => []),
}));

vi.mock("@/lib/finance/double-entry-server", () => ({
  postGlForFeeCharges: vi.fn(async () => ({ ok: true })),
  postGlForFeePayment: vi.fn(async () => ({ ok: true })),
  postGlForDonation: vi.fn(async () => ({ ok: true })),
  postGlForExpense: vi.fn(async () => ({ ok: true })),
  postGlForJournalOpening: vi.fn(async () => ({ ok: true })),
}));

import {
  DEFAULT_FEE_TYPES,
  isSystemFeeType,
  mergeFeeTypesWithOverrides,
  buildMaterializedFeeTypePresets,
  evaluateDeleteFeeTypeGuard,
} from "@/lib/fee-management";
import {
  DEFAULT_FUNDS,
  PRESET_EMPTY_ERROR_BN,
  SYSTEM_DEFAULT_FUND_IDS,
  resolveTenantPresetsState,
  usesVirtualDefaults,
  isVirtualDefaultFund,
  resolveHistoricalFundLabel,
} from "@/lib/fund-utils";
import {
  BOARDING_RESTRICTED_FUND_NOTE_BN,
  getSelectableFundsForFeeCategory,
} from "@/lib/fee-type-ui";
import { getFeeMetadata, saveFeeMetadata } from "@/lib/fee-store";
import { fundCatalog, postingFund, ensureTenantFundPresets } from "@/lib/finance/funds";
import { monthlyCharges } from "@/lib/finance/monthly-charges";
import {
  saveFeeType,
  deleteFeeType,
  loadFeeTypePresets,
  generateMonthlyFees,
} from "@/app/actions/fee-management";
import { loadFundPresets } from "@/app/actions/zakat";
import { deriveSetupProgress, EMPTY_SETUP_SIGNALS } from "@/lib/setup-guide";

function resetState() {
  state.activeTenant = TENANT_A;
  state.unmigratedRpc = false;
  state.metadataByTenant.clear();
  state.feeTypesTable = [];
  state.studentFeesTable = [];
  state.feeStructuresTable = [];
  state.feePaymentsTable = [];
  state.zakatFundsTable = [];
  state.studentsTable = [];
}

describe("FOLLOWUP135 — Fee Types & Funds cross-tenant fix + preset system", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetState();
  });

  describe("Part A1 — Cross-tenant system template edit on relational path", () => {
    it("allows two relational-path tenants to edit/deactivate/reactivate the same system template independently (post-migration)", async () => {
      // Seed Tenant A as owner of ft_hostel in public.fee_types, and BOTH A & B as relational-path grandfathered tenants
      state.feeTypesTable.push({
        ...DEFAULT_FEE_TYPES.find((f) => f.id === "ft_hostel")!,
        madrasa_id: TENANT_A,
        is_system: true,
        is_active: true,
      });
      state.studentFeesTable.push(
        { id: "sf-a-1", madrasa_id: TENANT_A, fee_type_id: "ft_monthly", student_id: "st-a", payable_amount: 1000, due_amount: 1000 },
        { id: "sf-b-1", madrasa_id: TENANT_B, fee_type_id: "ft_monthly", student_id: "st-b", payable_amount: 1000, due_amount: 1000 },
      );

      // Tenant B (does NOT own ft_hostel row in public.fee_types) edits ft_hostel amount & name & deactivates it
      state.activeTenant = TENANT_B;
      const editResB = await saveFeeType({
        id: "ft_hostel",
        name: "খোরাকি ফি (বি)",
        code: "HOSTEL",
        category: "BOARDING",
        frequency: "MONTHLY",
        default_amount: 2750,
        fund_id: "fund-general",
        fund_name: "সাধারণ ফান্ড (General Fund)",
        is_active: false,
      });
      expect(editResB.success).toBe(true);

      // Tenant B reads back its own customized + deactivated ft_hostel
      const metaB = await getFeeMetadata(TENANT_B);
      const hostelB = metaB.fee_types?.find((f) => f.id === "ft_hostel");
      expect(hostelB?.name).toBe("খোরাকি ফি (বি)");
      expect(hostelB?.default_amount).toBe(2750);
      expect(hostelB?.is_active).toBe(false);

      // Tenant A's ft_hostel is completely untouched (still original name, amount 2000, active)
      const metaA = await getFeeMetadata(TENANT_A);
      const hostelA = metaA.fee_types?.find((f) => f.id === "ft_hostel");
      expect(hostelA?.name).toBe("বোর্ডিং ও খাবার ফি (Hostel/Food)");
      expect(hostelA?.default_amount).toBe(2000);
      expect(hostelA?.is_active).toBe(true);

      // Tenant A now edits & deactivates ft_hostel independently; Tenant B reactivates its own
      state.activeTenant = TENANT_A;
      const editResA = await saveFeeType({
        id: "ft_hostel",
        name: "আবাসিক বোর্ডিং (এ)",
        code: "HOSTEL",
        category: "BOARDING",
        frequency: "MONTHLY",
        default_amount: 3200,
        fund_id: "fund-general",
        fund_name: "সাধারণ ফান্ড (General Fund)",
        is_active: false,
      });
      expect(editResA.success).toBe(true);

      state.activeTenant = TENANT_B;
      const reactivateResB = await saveFeeType({
        id: "ft_hostel",
        name: "খোরাকি ফি (বি)",
        code: "HOSTEL",
        category: "BOARDING",
        frequency: "MONTHLY",
        default_amount: 2750,
        fund_id: "fund-general",
        fund_name: "সাধারণ ফান্ড (General Fund)",
        is_active: true,
      });
      expect(reactivateResB.success).toBe(true);

      const finalA = (await getFeeMetadata(TENANT_A)).fee_types?.find((f) => f.id === "ft_hostel");
      const finalB = (await getFeeMetadata(TENANT_B)).fee_types?.find((f) => f.id === "ft_hostel");
      expect(finalA).toMatchObject({ name: "আবাসিক বোর্ডিং (এ)", default_amount: 3200, is_active: false });
      expect(finalB).toMatchObject({ name: "খোরাকি ফি (বি)", default_amount: 2750, is_active: true });
    });

    it("is deploy-safe (fail-soft) even BEFORE the FOLLOWUP135 SQL migration is run on live DB", async () => {
      state.unmigratedRpc = true;
      state.feeTypesTable.push({
        ...DEFAULT_FEE_TYPES.find((f) => f.id === "ft_hostel")!,
        madrasa_id: TENANT_A,
        is_system: true,
        is_active: true,
      });
      state.studentFeesTable.push(
        { id: "sf-a-1", madrasa_id: TENANT_A, fee_type_id: "ft_monthly", student_id: "st-a", payable_amount: 1000, due_amount: 1000 },
        { id: "sf-b-1", madrasa_id: TENANT_B, fee_type_id: "ft_monthly", student_id: "st-b", payable_amount: 1000, due_amount: 1000 },
      );

      // Tenant B triggers un-migrated RPC's "অন্য প্রতিষ্ঠানের খাত" error, which fail-soft handles via meta.fee_type_overrides
      state.activeTenant = TENANT_B;
      const resB = await saveFeeType({
        id: "ft_hostel",
        name: "বোর্ডিং বি (প্রি-মাইগ্রেশন)",
        code: "HOSTEL",
        category: "BOARDING",
        frequency: "MONTHLY",
        default_amount: 2600,
        fund_id: "fund-general",
        fund_name: "সাধারণ ফান্ড (General Fund)",
        is_active: false,
      });
      expect(resB.success).toBe(true);

      const hostelB = (await getFeeMetadata(TENANT_B)).fee_types?.find((f) => f.id === "ft_hostel");
      const hostelA = (await getFeeMetadata(TENANT_A)).fee_types?.find((f) => f.id === "ft_hostel");
      expect(hostelB).toMatchObject({ name: "বোর্ডিং বি (প্রি-মাইগ্রেশন)", default_amount: 2600, is_active: false });
      expect(hostelA).toMatchObject({ default_amount: 2000, is_active: true });

      // Tenant A (owner of SQL row) deactivating pre-migration ALSO preserves Tenant A's deactivation without deactivating Tenant B
      state.activeTenant = TENANT_A;
      const resA = await saveFeeType({
        id: "ft_hostel",
        name: "বোর্ডিং এ (নিষ্ক্রিয়)",
        code: "HOSTEL",
        category: "BOARDING",
        frequency: "MONTHLY",
        default_amount: 2000,
        fund_id: "fund-general",
        fund_name: "সাধারণ ফান্ড (General Fund)",
        is_active: false,
      });
      expect(resA.success).toBe(true);
      const afterA = (await getFeeMetadata(TENANT_A)).fee_types?.find((f) => f.id === "ft_hostel");
      expect(afterA?.is_active).toBe(false);
      // Shared SQL FK parent row remains active so other tenants can still reference it
      const sqlRow = state.feeTypesTable.find((r) => r.id === "ft_hostel");
      expect(sqlRow?.is_active).toBe(true);
    });
  });

  describe("Part A2, A3, A4, A5 — Delete matrix, UI rules & BOARDING restricted-fund guard", () => {
    it("enforces one unified delete rule: unreferenced custom deleted, referenced custom blocked, virtual system blocked", async () => {
      state.activeTenant = TENANT_A;
      state.feeTypesTable.push(
        {
          id: "ft_custom_free",
          madrasa_id: TENANT_A,
          name: "ক্রীড়া ফি",
          code: "SPORTS",
          category: "OTHER",
          frequency: "ONETIME",
          default_amount: 150,
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড (General Fund)",
          is_active: true,
          is_system: false,
        },
        {
          id: "ft_custom_used",
          madrasa_id: TENANT_A,
          name: "পরিবহন কাস্টম",
          code: "BUS_C",
          category: "OTHER",
          frequency: "MONTHLY",
          default_amount: 600,
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড (General Fund)",
          is_active: true,
          is_system: false,
        },
      );
      state.studentFeesTable.push({
        id: "sf-ref-1",
        madrasa_id: TENANT_A,
        fee_type_id: "ft_custom_used",
        student_id: "st-1",
        payable_amount: 600,
        due_amount: 600,
      });

      // 1. Virtual system template → tombstoned per tenant (FOLLOWUP136 A2; supersedes F135 A2 block)
      const delSystem = await deleteFeeType("ft_admission");
      expect(delSystem.success).toBe(true);
      expect((await getFeeMetadata(TENANT_A)).fee_types?.some((f) => f.id === "ft_admission")).toBe(false);
      // Other tenant still has ft_admission intact
      expect((await getFeeMetadata(TENANT_B)).fee_types?.some((f) => f.id === "ft_admission")).toBe(true);

      // 2. Referenced tenant-owned type → tombstoned for tenant while student bill stays untouched (FOLLOWUP136 A3)
      const delReferenced = await deleteFeeType("ft_custom_used");
      expect(delReferenced.success).toBe(true);
      expect((await getFeeMetadata(TENANT_A)).fee_types?.some((f) => f.id === "ft_custom_used")).toBe(false);
      expect(state.studentFeesTable.some((sf) => sf.id === "sf-ref-1")).toBe(true);

      // 3. Unreferenced tenant-owned type → physically removed from tenant's list (not silently archived)
      const delFree = await deleteFeeType("ft_custom_free");
      expect(delFree.success).toBe(true);
      expect(state.feeTypesTable.some((f) => f.id === "ft_custom_free")).toBe(false);
      const afterMeta = await getFeeMetadata(TENANT_A);
      expect((afterMeta.fee_types || []).some((f) => f.id === "ft_custom_free")).toBe(false);
    });

    it("excludes restricted Zakat/Goraba funds for BOARDING fee types in picker helper and server action (A5)", async () => {
      const fundsWithGoraba = [
        ...DEFAULT_FUNDS,
        {
          id: "fund-goraba-custom",
          name: "গোরাবা ফান্ড",
          code: "GRB",
          category: "Zakat" as const,
          is_active: true,
          is_default: false,
        },
      ];
      const selectableBoarding = getSelectableFundsForFeeCategory(fundsWithGoraba, "BOARDING");
      expect(selectableBoarding.map((f) => f.id)).not.toContain("fund-zakat");
      expect(selectableBoarding.map((f) => f.id)).not.toContain("fund-goraba-custom");
      expect(selectableBoarding.map((f) => f.id)).toContain("fund-general");
      expect(selectableBoarding.map((f) => f.id)).toContain("fund-dev");

      // Other categories stay unchanged
      const selectableAcademic = getSelectableFundsForFeeCategory(fundsWithGoraba, "ACADEMIC");
      expect(selectableAcademic.length).toBe(fundsWithGoraba.length);

      // Server action saveFeeType rejects BOARDING + restricted fund with clear Bengali note
      state.activeTenant = TENANT_A;
      const rejected = await saveFeeType({
        name: "বোর্ডিং খাবার ফি",
        code: "BOARD_TEST",
        category: "BOARDING",
        frequency: "MONTHLY",
        default_amount: 2000,
        fund_id: "fund-zakat",
        fund_name: "যাকাত ফান্ড (Zakat Fund)",
      });
      expect(rejected.error).toBe(BOARDING_RESTRICTED_FUND_NOTE_BN);
    });

    it("distinguishes virtual default funds from materialized copies and wires A3/A4 UI guards", () => {
      for (const vf of DEFAULT_FUNDS) {
        expect(isVirtualDefaultFund(vf)).toBe(true);
      }
      expect(
        isVirtualDefaultFund({
          id: "00000000-0000-4000-8000-000000000001",
          is_default: false,
        }),
      ).toBe(false);

      const structureSrc = fs.readFileSync(
        path.join(process.cwd(), "app/dashboard/accounting/structure/StructureClient.tsx"),
        "utf8",
      );
      const generateSrc = fs.readFileSync(
        path.join(process.cwd(), "app/dashboard/accounting/generate/GenerateClient.tsx"),
        "utf8",
      );
      const fundsSrc = fs.readFileSync(
        path.join(process.cwd(), "app/dashboard/zakat/funds/FundsClient.tsx"),
        "utf8",
      );

      // FOLLOWUP136 A1 (supersedes F135 A3): delete button rendered on EVERY fee-type row (no !isSystem gate)
      expect(structureSrc).toContain("isSystemFeeType(ft)");
      expect(structureSrc).toContain("handleRequestDeleteType(ft)");
      expect(structureSrc).not.toContain("{!isSystem &&");
      expect(generateSrc).toContain("handleRequestDeleteFeeType(ft, e)");
      expect(generateSrc).not.toContain("!isSystemFeeType(ft)");
      // A4: virtual default funds get system default badge and no archive/edit action
      expect(fundsSrc).toContain("isVirtualDefaultFund(fund)");
      expect(fundsSrc).toContain("সিস্টেম ডিফল্ট");
      // A5: BOARDING restricted-fund note rendered in both fee-type dialogs
      expect(structureSrc).toContain("BOARDING_RESTRICTED_FUND_NOTE_BN");
      expect(generateSrc).toContain("BOARDING_RESTRICTED_FUND_NOTE_BN");
      // B1: Preset load buttons on empty state
      expect(structureSrc).toContain("প্রিসেট ফি খাত লোড করুন");
      expect(fundsSrc).toContain("প্রিসেট ফান্ড লোড করুন");
    });
  });

  describe("Part B — Preset system, load-order safety, empty-tenant errors & grandfather default", () => {
    it("starts new empty-preset tenants with zero funds and zero fee types, with clear Bengali errors on posting (B1, B4, B6, B7)", async () => {
      setMeta(TENANT_EMPTY, { presets_state: "empty" });
      state.activeTenant = TENANT_EMPTY;

      // Even if un-migrated RPC returns virtual funds, deploy-safe fundCatalog strips them for empty tenants
      state.unmigratedRpc = true;
      expect(await fundCatalog(TENANT_EMPTY, true)).toEqual([]);

      // Historical fund labels still resolve cleanly (B4)
      expect(resolveHistoricalFundLabel([], "fund-general")).toBe("সাধারণ ফান্ড (General Fund)");
      expect(resolveHistoricalFundLabel([], "fund-zakat")).toBe("যাকাত ফান্ড (Zakat Fund)");

      // Fee metadata returns zero fee types (no DEFAULT_FEE_TYPES injected)
      const feeMeta = await getFeeMetadata(TENANT_EMPTY);
      expect(feeMeta.fee_types).toEqual([]);

      // postingFund refuses virtual defaults with clear Bengali preset-empty message
      await expect(postingFund(TENANT_EMPTY, "fund-general", "deposit")).rejects.toThrow(
        PRESET_EMPTY_ERROR_BN,
      );

      // monthlyCharges does not fall back to DEFAULT_FEE_TYPES for empty-preset tenants
      expect(
        monthlyCharges(
          { presets_state: "empty" } as any,
          { id: "st-1", class_id: "cls-1", status: "ACTIVE" },
          { sessionId: "session-2026" },
        ),
      ).toEqual([]);

      // generateMonthlyFees returns clear Bengali message without crashing when tenant has no fee types (B6)
      state.studentsTable.push({
        id: "st-empty-1",
        madrasa_id: TENANT_EMPTY,
        first_name: "আব্দুল্লাহ",
        status: "ACTIVE",
        class_id: "cls-1",
      });
      const genRes = await generateMonthlyFees({
        sessionId: "session-2026",
        billingPeriod: "জানুয়ারি 2026",
      });
      expect(genRes.error).toContain(PRESET_EMPTY_ERROR_BN);
    });

    it("materialises fund presets first when loading fee presets on an empty tenant, maps to own General UUID, and is idempotent (B2)", async () => {
      setMeta(TENANT_EMPTY, { presets_state: "empty" });
      state.activeTenant = TENANT_EMPTY;

      // Load FEE presets BEFORE fund presets — must auto-create the 6 funds first!
      const res = await loadFeeTypePresets();
      expect(res.success).toBe(true);
      expect(res.fundsCreatedCount).toBe(6);
      expect(res.createdCount).toBe(11);
      expect(res.feeTypes).toHaveLength(11);

      // Verify funds in public.zakat_funds: 6 tenant-owned copies with unique UUIDs, is_default=false
      const tenantFunds = await fundCatalog(TENANT_EMPTY, true);
      expect(tenantFunds).toHaveLength(6);
      expect(new Set(tenantFunds.map((f) => f.id)).size).toBe(6);
      for (const f of tenantFunds) {
        expect(f.is_default).toBe(false);
        expect(SYSTEM_DEFAULT_FUND_IDS.has(f.id)).toBe(false);
        expect(f.id).toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
        expect(isVirtualDefaultFund(f)).toBe(false);
      }

      const ownGeneral = tenantFunds.find((f) => String(f.code).toUpperCase() === "GEN");
      expect(ownGeneral).toBeDefined();

      // Verify 11 fee types: unique UUIDs, is_system=false, mapped to tenant's OWN General fund copy (no dangling fund_id)
      const fundIds = new Set(tenantFunds.map((f) => f.id));
      for (const ft of res.feeTypes!) {
        expect(ft.is_system).toBe(false);
        expect(isSystemFeeType(ft)).toBe(false);
        expect(ft.id).not.toMatch(/^ft_/);
        expect(ft.fund_id).toBe(ownGeneral!.id);
        expect(ft.fund_name).toBe(ownGeneral!.name);
        expect(fundIds.has(ft.fund_id!)).toBe(true);
        // Materialized fee types are deletable per A2 when unreferenced
        expect(
          evaluateDeleteFeeTypeGuard({ feeTypeId: ft.id, feeType: ft, referencedBillCount: 0 }),
        ).toEqual({ allowed: true });
      }

      // presets_state flipped to "loaded", and usesVirtualDefaults remains false (so no duplicate 6 virtual funds!)
      const savedMeta = getMeta(TENANT_EMPTY);
      expect(savedMeta.presets_state).toBe("loaded");
      expect(resolveTenantPresetsState(savedMeta)).toBe("loaded");
      expect(usesVirtualDefaults(savedMeta)).toBe(false);

      // Re-running loadFeeTypePresets is idempotent — no duplicates created
      const res2 = await loadFeeTypePresets();
      expect(res2.success).toBe(true);
      expect(res2.createdCount).toBe(0);
      expect(res2.feeTypes).toHaveLength(11);
      expect(await fundCatalog(TENANT_EMPTY, true)).toHaveLength(6);
    });

    it("loads fund presets cleanly via loadFundPresets and allows deleting a materialized fee type", async () => {
      setMeta(TENANT_EMPTY, { presets_state: "empty" });
      state.activeTenant = TENANT_EMPTY;

      const fundRes = await loadFundPresets();
      expect(fundRes.success).toBe(true);
      expect(fundRes.createdCount).toBe(6);
      expect(fundRes.funds).toHaveLength(6);

      // Now load fee presets — reuses existing 6 funds without duplicating them
      const feeRes = await loadFeeTypePresets();
      expect(feeRes.success).toBe(true);
      expect(feeRes.fundsCreatedCount).toBe(0);
      expect(feeRes.createdCount).toBe(11);

      // Delete one unreferenced materialized fee type — succeeds per A2
      const targetId = feeRes.feeTypes![0].id;
      const delRes = await deleteFeeType(targetId);
      expect(delRes.success).toBe(true);
      const after = await getFeeMetadata(TENANT_EMPTY);
      expect(after.fee_types || []).toHaveLength(10);
      expect((after.fee_types || []).some((f) => f.id === targetId)).toBe(false);
    });

    it("grandfathers existing tenants (absent presets_state) with zero behavioral change (B3)", async () => {
      // Existing tenant has NO presets_state key in metadata
      setMeta(TENANT_A, { madrasa_name: "পুরোনো মাদরাসা" });

      expect(resolveTenantPresetsState(getMeta(TENANT_A))).toBe("loaded");
      expect(usesVirtualDefaults(getMeta(TENANT_A))).toBe(true);

      const funds = await fundCatalog(TENANT_A, true);
      expect(funds.map((f) => f.id)).toContain("fund-general");
      expect(funds).toHaveLength(6);

      const feeMeta = await getFeeMetadata(TENANT_A);
      expect(feeMeta.fee_types || []).toHaveLength(11);
      expect((feeMeta.fee_types || []).map((f) => f.id)).toContain("ft_monthly");
    });

    it("handles tenant with custom non-MONTHLY fee type cleanly on generateMonthlyFees (B6)", async () => {
      setMeta(TENANT_EMPTY, { presets_state: "loaded" });
      state.activeTenant = TENANT_EMPTY;
      await ensureTenantFundPresets(TENANT_EMPTY);
      const ownGen = (await fundCatalog(TENANT_EMPTY, true)).find((f) => f.code === "GEN")!;

      const saveRes = await saveFeeType({
        name: "শুধু ভর্তি ফি",
        code: "ADM_ONLY",
        category: "ACADEMIC",
        frequency: "ONETIME",
        default_amount: 1500,
        fund_id: ownGen.id,
        fund_name: ownGen.name,
      });
      expect(saveRes.success).toBe(true);

      state.studentsTable.push({
        id: "st-empty-2",
        madrasa_id: TENANT_EMPTY,
        first_name: "আব্দুর রহমান",
        status: "ACTIVE",
        class_id: "cls-1",
      });

      // No MONTHLY fee type exists -> clear Bengali message, no crash
      const genRes = await generateMonthlyFees({
        sessionId: "session-2026",
        billingPeriod: "ফেব্রুয়ারি 2026",
      });
      expect(genRes.error).toContain("মাসিক ফি খাত");
    });
  });

  describe("Part B5 — Setup guide derivation for empty vs grandfathered tenants", () => {
    it("marks fees step NOT started (feeSoft=false) for new empty-preset tenants, done once presets/custom added", () => {
      // New empty tenant: zero fee types -> NOT done, and feeSoft MUST be false (no "এখন ডিফল্ট ফি চলছে")
      const emptyProgress = deriveSetupProgress({
        ...EMPTY_SETUP_SIGNALS,
        presetsEmpty: true,
      });
      const emptyFees = emptyProgress.steps.find((s) => s.def.id === "fees")!;
      expect(emptyFees.done).toBe(false);
      expect(emptyFees.feeSoft).toBe(false);

      // Once presets loaded or any custom fee type created -> done=true, feeSoft=false
      const loadedProgress = deriveSetupProgress({
        ...EMPTY_SETUP_SIGNALS,
        presetsEmpty: false,
        feeCustomized: true,
      });
      const loadedFees = loadedProgress.steps.find((s) => s.def.id === "fees")!;
      expect(loadedFees.done).toBe(true);
      expect(loadedFees.feeSoft).toBe(false);

      // Grandfathered existing tenant (presetsEmpty=false, no customization yet) -> unchanged feeSoft=true
      const legacyProgress = deriveSetupProgress({
        ...EMPTY_SETUP_SIGNALS,
        presetsEmpty: false,
      });
      const legacyFees = legacyProgress.steps.find((s) => s.def.id === "fees")!;
      expect(legacyFees.done).toBe(false);
      expect(legacyFees.feeSoft).toBe(true);
    });
  });

  describe("Provisioning & SQL migration integrity checks", () => {
    it("stamps presets_state='empty' on newly provisioned tenants and ships FOLLOWUP135 SQL migration", () => {
      const provSrc = fs.readFileSync(
        path.join(process.cwd(), "lib/madrasa-provisioning.ts"),
        "utf8",
      );
      expect(provSrc).toContain('presets_state: "empty"');

      const sqlPath = path.join(
        process.cwd(),
        "supabase_followup135_fee_presets_and_overrides_migration.sql",
      );
      expect(fs.existsSync(sqlPath)).toBe(true);
      const sql = fs.readFileSync(sqlPath, "utf8");
      // Conditional 6-fund UNION in finance_fund_catalog
      expect(sql).toContain("finance_fund_catalog");
      expect(sql).toContain("presets_state");
      // Per-tenant overrides in finance_fee_config & finance_active_fee_type
      expect(sql).toContain("fee_type_overrides");
      expect(sql).toContain("ON CONFLICT(id) DO NOTHING");
      // Unified delete rule (no silent delete-to-archive conversion)
      expect(sql).toContain("DELETE FROM public.fee_types WHERE madrasa_id=p_tenant AND id=rid AND is_system=false");
      // A5 BOARDING restricted-fund guard
      expect(sql).toContain("n->>'category'='BOARDING' AND public.finance_is_restricted(fund)");
      // FOLLOWUP133 structure totals preserved intact
      expect(sql).toContain("FILTER(WHERE i->>'frequency'<>'MONTHLY')");
    });

    it("mergeFeeTypesWithOverrides applies per-tenant overrides cleanly without leaking across tenants", () => {
      const mergedA = mergeFeeTypesWithOverrides({
        baseFeeTypes: [],
        overrides: {
          ft_hostel: {
            ...DEFAULT_FEE_TYPES.find((f) => f.id === "ft_hostel")!,
            default_amount: 3100,
            is_active: false,
          },
        },
        includeVirtualDefaults: true,
      });
      const mergedB = mergeFeeTypesWithOverrides({
        baseFeeTypes: [],
        overrides: null,
        includeVirtualDefaults: true,
      });
      expect(mergedA.find((f) => f.id === "ft_hostel")?.default_amount).toBe(3100);
      expect(mergedA.find((f) => f.id === "ft_hostel")?.is_active).toBe(false);
      expect(mergedB.find((f) => f.id === "ft_hostel")?.default_amount).toBe(2000);
      expect(mergedB.find((f) => f.id === "ft_hostel")?.is_active).toBe(true);

      // Empty post-F135 tenant gets empty list
      expect(
        mergeFeeTypesWithOverrides({
          baseFeeTypes: [],
          overrides: null,
          includeVirtualDefaults: false,
        }),
      ).toEqual([]);

      // Materialized fee presets build 11 unique UUID entries referencing own general fund
      const built = buildMaterializedFeeTypePresets({
        madrasaId: TENANT_EMPTY,
        generalFund: { id: "gen-uuid-1", name: "সাধারণ ফান্ড (General Fund)" },
        existingFeeTypes: [],
      });
      expect(built).toHaveLength(11);
      expect(new Set(built.map((b) => b.id)).size).toBe(11);
      expect(built.every((b) => b.fund_id === "gen-uuid-1" && b.is_system === false)).toBe(true);
    });
  });
});
