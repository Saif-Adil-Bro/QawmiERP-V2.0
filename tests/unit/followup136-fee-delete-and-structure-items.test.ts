import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const TENANT_NEW = "33333333-3333-4333-8333-333333333333";

const state = vi.hoisted(() => ({
  activeTenant: "11111111-1111-4111-8111-111111111111",
  preF136Rpc: false,
  metadataByTenant: new Map<string, Record<string, any>>(),
  feeTypesTable: [] as Array<Record<string, any>>,
  feeStructuresTable: [] as Array<Record<string, any>>,
  studentFeesTable: [] as Array<Record<string, any>>,
  feePaymentsTable: [] as Array<Record<string, any>>,
  zakatFundsTable: [] as Array<Record<string, any>>,
  studentsTable: [] as Array<Record<string, any>>,
}));

const mocks = vi.hoisted(() => ({
  revalidatePath: vi.fn(),
  logAuditEvent: vi.fn(async () => ({ success: true })),
  requirePermission: vi.fn(async () => ({ allowed: true })),
  getAuthUser: vi.fn(async () => ({ id: "admin-1", email: "admin@test.local" })),
  getAuthMadrasaId: vi.fn(async () => state.activeTenant),
  billingSession: vi.fn(async () => "sess-1447"),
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

function recomputeStructTotals(items: any[]) {
  let monthlyPaise = 0;
  let onetimePaise = 0;
  for (const it of items) {
    const p = Math.round(Number(it.amount || 0) * 100);
    if (it.frequency === "MONTHLY") monthlyPaise += p;
    else onetimePaise += p;
  }
  return { monthly: monthlyPaise / 100, onetime: onetimePaise / 100 };
}

function makeQuery(table: string) {
  const filters: Array<(row: any) => boolean> = [];
  let headCount = false;

  const getRows = () => {
    const src =
      table === "fee_types"
        ? state.feeTypesTable
        : table === "fee_structures"
          ? state.feeStructuresTable.map((s) => ({ ...s, fee_structure_items: s.items || [] }))
          : table === "student_fees"
            ? state.studentFeesTable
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
    maybeSingle: async () => ({ data: getRows()[0] ?? null, error: null }),
    single: async () => {
      const found = getRows()[0] ?? null;
      return found ? { data: found, error: null } : { data: null, error: { message: "Not found" } };
    },
    insert: async (payload: any) => {
      const rows = Array.isArray(payload) ? payload : [payload];
      if (table === "zakat_funds") {
        for (const r of rows) state.zakatFundsTable.push({ ...r });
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
    update: (patch: any) => {
      const uFilters: Array<(row: any) => boolean> = [];
      const uChain: any = {
        eq: (col: string, val: any) => {
          uFilters.push((r) => r[col] === val);
          return uChain;
        },
        then: (resolve: any) => {
          if (table === "fee_structures") {
            for (const s of state.feeStructuresTable) {
              if (uFilters.every((fn) => fn(s))) Object.assign(s, patch);
            }
          }
          resolve({ data: null, error: null });
        },
      };
      return uChain;
    },
    delete: () => {
      const dFilters: Array<(row: any) => boolean> = [];
      const dChain: any = {
        eq: (col: string, val: any) => {
          dFilters.push((r) => r[col] === val);
          return dChain;
        },
        in: (col: string, vals: any[]) => {
          dFilters.push((r) => vals.includes(r[col]));
          return dChain;
        },
        then: (resolve: any) => {
          if (table === "fee_types") {
            state.feeTypesTable = state.feeTypesTable.filter((r) => !dFilters.every((fn) => fn(r)));
          } else if (table === "fee_structures") {
            state.feeStructuresTable = state.feeStructuresTable.filter((r) => !dFilters.every((fn) => fn(r)));
          } else if (table === "fee_structure_items") {
            for (const s of state.feeStructuresTable) {
              s.items = (s.items || []).filter(
                (it: any) => !dFilters.every((fn) => fn({ ...it, structure_id: s.id })),
              );
            }
          }
          resolve({ data: null, error: null });
        },
      };
      return dChain;
    },
    then: (resolve: any) => {
      const matched = getRows();
      if (headCount) resolve({ data: null, count: matched.length, error: null });
      else resolve({ data: matched, error: null });
    },
  };
  return chain;
}

function cleanupRelationalStructures(tenant: string, deletedFeeTypeId: string) {
  const next: Array<Record<string, any>> = [];
  for (const s of state.feeStructuresTable) {
    if (s.madrasa_id !== tenant) {
      next.push(s);
      continue;
    }
    const remaining = (s.items || []).filter((it: any) => it.fee_type_id !== deletedFeeTypeId);
    if (remaining.length === 0) continue; // drop 0-item structure
    const totals = recomputeStructTotals(remaining);
    next.push({
      ...s,
      items: remaining,
      total_monthly_amount: totals.monthly,
      total_onetime_amount: totals.onetime,
    });
  }
  state.feeStructuresTable = next;
}

const mockDb = {
  from: (table: string) => makeQuery(table),
  rpc: async (fn: string, params: Record<string, any>) => {
    if (fn === "finance_fund_catalog") {
      const tenant = params.p_tenant;
      const meta = getMeta(tenant);
      const owned = state.zakatFundsTable.filter((z) => z.madrasa_id === tenant);
      const includeVirtual = isLegacyTenant(meta);
      const map = new Map<string, any>();
      for (const f of [...owned, ...(includeVirtual ? VIRTUAL_FUNDS_RPC : [])]) {
        if (!map.has(f.id)) map.set(f.id, f);
      }
      return { data: Array.from(map.values()), error: null };
    }

    if (fn === "finance_posting_fund") {
      const tenant = params.p_tenant;
      const id = params.p_id;
      const meta = getMeta(tenant);
      const owned = state.zakatFundsTable.filter((z) => z.madrasa_id === tenant && z.is_active !== false);
      const pool = [...owned, ...(isLegacyTenant(meta) ? VIRTUAL_FUNDS_RPC : [])];
      const found = pool.find((f) => f.id === id && f.is_active !== false);
      return found
        ? { data: found, error: null }
        : { data: null, error: { message: "সক্রিয় ফান্ডের সঠিক আইডি নির্বাচন করুন।" } };
    }

    if (fn === "finance_edit_bills") {
      const { p_tenant: tenant, p_changes: diff } = params;
      for (const c of diff) {
        if (c.after === null) {
          state.studentFeesTable = state.studentFeesTable.filter(
            (b) => !(b.madrasa_id === tenant && b.id === c.id),
          );
        } else {
          const idx = state.studentFeesTable.findIndex((b) => b.id === c.id);
          if (idx >= 0) state.studentFeesTable[idx] = c.after;
          else state.studentFeesTable.push(c.after);
        }
      }
      return { data: null, error: null };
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

      if (key === "fee_structures") {
        for (const c of diff) {
          if (c.after !== null) {
            const items = c.after.items || [];
            if (!Array.isArray(items) || items.length === 0) {
              return { data: null, error: { message: "ফি খাত ও কাঠামোর অঙ্ক যাচাই করুন।" } };
            }
            const totals = recomputeStructTotals(items);
            if (
              totals.monthly !== Number(c.after.total_monthly_amount) ||
              totals.onetime !== Number(c.after.total_onetime_amount)
            ) {
              return { data: null, error: { message: "ফি খাত ও কাঠামোর অঙ্ক যাচাই করুন।" } };
            }
          }
          if (hasRel) {
            if (c.after === null) {
              state.feeStructuresTable = state.feeStructuresTable.filter(
                (s) => !(s.madrasa_id === tenant && s.id === c.id),
              );
            } else {
              const idx = state.feeStructuresTable.findIndex((s) => s.id === c.id);
              if (idx >= 0) state.feeStructuresTable[idx] = { ...c.after, madrasa_id: tenant };
              else state.feeStructuresTable.push({ ...c.after, madrasa_id: tenant });
            }
          } else {
            let list: any[] = Array.isArray(meta.fee_structures) ? [...meta.fee_structures] : [];
            if (c.after === null) list = list.filter((s) => s.id !== c.id);
            else {
              const idx = list.findIndex((s) => s.id === c.id);
              if (idx >= 0) list[idx] = c.after;
              else list.push(c.after);
            }
            setMeta(tenant, { ...meta, fee_structures: list });
          }
        }
        return { data: null, error: null };
      }

      if (key === "fee_types") {
        let workingMeta = getMeta(tenant);
        for (const c of diff) {
          const rid = c.id;
          if (c.after === null) {
            if (state.preF136Rpc) {
              // Simulate F135 SQL blocking system templates & bill-referenced types
              if (SYSTEM_IDS.has(rid)) {
                return {
                  data: null,
                  error: {
                    message:
                      "সিস্টেমের নির্ধারিত ফি খাত মুছে ফেলা যাবে না। প্রয়োজন না হলে এটি নিষ্ক্রিয় (is_active বন্ধ) করে রাখুন।",
                  },
                };
              }
              const hasBills = state.studentFeesTable.some(
                (sf) => sf.madrasa_id === tenant && sf.fee_type_id === rid,
              );
              if (hasBills) {
                return {
                  data: null,
                  error: {
                    message:
                      "এই ফি খাতে ইতিমধ্যে শিক্ষার্থীর বিল তৈরি করা আছে, তাই এটি মুছে ফেলা যাবে না। এর পরিবর্তে খাতটি নিষ্ক্রিয় (is_active বন্ধ) করে রাখুন।",
                  },
                };
              }
              state.feeTypesTable = state.feeTypesTable.filter(
                (ft) => !(ft.madrasa_id === tenant && ft.id === rid),
              );
              continue;
            }

            // Migrated FOLLOWUP136 SQL behavior
            if (!hasRel) {
              const list = (Array.isArray(workingMeta.fee_types) ? workingMeta.fee_types : []).filter((x: any) => x.id !== rid);
              const overrides = { ...(workingMeta.fee_type_overrides || {}) };
              if (SYSTEM_IDS.has(rid)) {
                overrides[rid] = { id: rid, madrasa_id: tenant, is_system: true, is_active: false, is_deleted: true };
              }
              const structs = (Array.isArray(workingMeta.fee_structures) ? workingMeta.fee_structures : [])
                .map((s: any) => {
                  const rem = (s.items || []).filter((it: any) => it.fee_type_id !== rid);
                  if (rem.length === 0) return null;
                  const totals = recomputeStructTotals(rem);
                  return { ...s, items: rem, total_monthly_amount: totals.monthly, total_onetime_amount: totals.onetime };
                })
                .filter(Boolean);
              workingMeta = { ...workingMeta, fee_types: list, fee_type_overrides: overrides, fee_structures: structs };
              setMeta(tenant, workingMeta);
            } else if (SYSTEM_IDS.has(rid)) {
              const overrides = { ...(workingMeta.fee_type_overrides || {}) };
              overrides[rid] = { id: rid, madrasa_id: tenant, is_system: true, is_active: false, is_deleted: true };
              workingMeta = { ...workingMeta, fee_type_overrides: overrides };
              setMeta(tenant, workingMeta);
              cleanupRelationalStructures(tenant, rid);
            } else {
              const foreign = state.feeTypesTable.find((ft) => ft.id === rid && ft.madrasa_id !== tenant);
              if (foreign) {
                return { data: null, error: { message: "অন্য প্রতিষ্ঠানের খাত। নতুন খাত তৈরি করুন।" } };
              }
              cleanupRelationalStructures(tenant, rid);
              const hasBills = state.studentFeesTable.some(
                (sf) => sf.madrasa_id === tenant && sf.fee_type_id === rid,
              );
              if (hasBills) {
                const row = state.feeTypesTable.find((ft) => ft.madrasa_id === tenant && ft.id === rid);
                if (row) row.is_active = false;
                const overrides = { ...(workingMeta.fee_type_overrides || {}) };
                overrides[rid] = { id: rid, madrasa_id: tenant, is_system: false, is_active: false, is_deleted: true };
                workingMeta = { ...workingMeta, fee_type_overrides: overrides };
                setMeta(tenant, workingMeta);
              } else {
                state.feeTypesTable = state.feeTypesTable.filter(
                  (ft) => !(ft.madrasa_id === tenant && ft.id === rid && !ft.is_system),
                );
              }
            }
          } else {
            if (!hasRel) {
              const list = Array.isArray(workingMeta.fee_types) ? [...workingMeta.fee_types] : [];
              const idx = list.findIndex((x: any) => x.id === rid);
              if (idx >= 0) list[idx] = c.after;
              else list.push(c.after);
              workingMeta = { ...workingMeta, fee_types: list };
              setMeta(tenant, workingMeta);
            } else {
              const idx = state.feeTypesTable.findIndex((ft) => ft.id === rid);
              if (idx >= 0) state.feeTypesTable[idx] = { ...c.after, madrasa_id: tenant };
              else state.feeTypesTable.push({ ...c.after, madrasa_id: tenant });
            }
          }
        }
        return { data: null, error: null };
      }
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
  writeGuard: vi.fn(async () => ({ allowed: true, userId: "admin-1", madrasaId: state.activeTenant })),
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
    userId: "admin-1",
    tenant: state.activeTenant,
    userRow: { id: "admin-1", role: "super_admin" },
    perms: {
      profile: { primaryRole: "super_admin" },
      roles: ["super_admin"],
      summary: { effectivePermissions: ["finance.manage", "fee.edit", "fee.create"] },
    },
  })),
  hasRole: vi.fn(() => true),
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
  resolveHistoricalFeeTypeName,
  removeFeeTypeFromStructures,
  type FeeStructureItem,
} from "@/lib/fee-management";
import {
  EMPTY_STRUCTURE_ITEMS_ERROR_BN,
  computeFeeStructureTotals,
  removeStructureItem,
  getAddableFeeTypesForStructure,
  addFeeTypeToStructureItems,
  validateStructureItems,
} from "@/lib/fee-type-ui";
import { getFeeMetadata } from "@/lib/fee-store";
import { monthlyCharges } from "@/lib/finance/monthly-charges";
import {
  deleteFeeType,
  getFeeTypeDeleteImpact,
  loadFeeTypePresets,
  saveFeeType,
  saveFeeStructure,
  deleteFeeStructure,
  generateMonthlyFees,
} from "@/app/actions/fee-management";

function resetState() {
  state.activeTenant = TENANT_A;
  state.preF136Rpc = false;
  state.metadataByTenant.clear();
  state.feeTypesTable = [];
  state.feeStructuresTable = [];
  state.studentFeesTable = [];
  state.feePaymentsTable = [];
  state.zakatFundsTable = [];
  state.studentsTable = [];
}

describe("FOLLOWUP136 — Delete any fee type + structure delete + structure item removal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetState();
  });

  it("1. deletes a system template on a grandfathered relational tenant via per-tenant tombstone; other tenant unaffected & historical bill name still resolves", async () => {
    // Both TENANT_A and TENANT_B are grandfathered relational tenants with a shared ft_certificate row
    state.feeTypesTable.push({
      ...DEFAULT_FEE_TYPES.find((f) => f.id === "ft_certificate")!,
      madrasa_id: TENANT_A,
      is_system: true,
      is_active: true,
    });
    state.studentFeesTable.push(
      {
        id: "sf-a-cert",
        madrasa_id: TENANT_A,
        fee_type_id: "ft_certificate",
        fee_type_name: "সনদ ও প্রশংসাপত্র ফি",
        student_id: "st-a",
        payable_amount: 300,
        due_amount: 300,
      },
      {
        id: "sf-b-1",
        madrasa_id: TENANT_B,
        fee_type_id: "ft_monthly",
        fee_type_name: "মাসিক বেতন (Monthly Tuition)",
        student_id: "st-b",
        payable_amount: 1000,
        due_amount: 1000,
      },
    );

    state.activeTenant = TENANT_A;
    const res = await deleteFeeType("ft_certificate");
    expect(res.success).toBe(true);

    // Gone from Tenant A's active list
    const metaA = await getFeeMetadata(TENANT_A);
    expect((metaA.fee_types || []).some((f) => f.id === "ft_certificate")).toBe(false);

    // Still present for Tenant B
    const metaB = await getFeeMetadata(TENANT_B);
    expect((metaB.fee_types || []).some((f) => f.id === "ft_certificate")).toBe(true);

    // Historical bill name still resolves both from bill snapshot and static DEFAULT_FEE_TYPES fallback
    expect(resolveHistoricalFeeTypeName(metaA.fee_types, "ft_certificate", null)).toBe(
      "সনদ ও প্রশংসাপত্র ফি",
    );
    expect(state.studentFeesTable.find((b) => b.id === "sf-a-cert")?.fee_type_name).toBe(
      "সনদ ও প্রশংসাপত্র ফি",
    );
  });

  it("2. deploy-safe fail-soft deletes system & bill-referenced fee types even BEFORE supabase_followup136_migration.sql runs", async () => {
    state.preF136Rpc = true;
    state.feeStructuresTable.push({
      id: "struct-pre-1",
      madrasa_id: TENANT_A,
      session_id: "sess-1447",
      class_id: "cls-1",
      class_name: "শিশু শ্রেণি",
      student_category: "ALL",
      name: "শিশু শ্রেণি ফি",
      items: [
        { fee_type_id: "ft_monthly", fee_type_name: "মাসিক বেতন", frequency: "MONTHLY", amount: 1000 },
        { fee_type_id: "ft_hostel", fee_type_name: "বোর্ডিং ও খাবার ফি", frequency: "MONTHLY", amount: 2000 },
      ],
      total_monthly_amount: 3000,
      total_onetime_amount: 0,
    });
    state.studentFeesTable.push({
      id: "sf-pre-hostel",
      madrasa_id: TENANT_A,
      fee_type_id: "ft_hostel",
      fee_type_name: "বোর্ডিং ও খাবার ফি (Hostel/Food)",
      student_id: "st-a",
      payable_amount: 2000,
      due_amount: 2000,
    });

    state.activeTenant = TENANT_A;
    const res = await deleteFeeType("ft_hostel");
    expect(res.success).toBe(true);

    // Tombstoned for Tenant A, still visible for Tenant B
    expect((await getFeeMetadata(TENANT_A)).fee_types?.some((f) => f.id === "ft_hostel")).toBe(false);
    expect((await getFeeMetadata(TENANT_B)).fee_types?.some((f) => f.id === "ft_hostel")).toBe(true);

    // Pre-migration fail-soft also cleaned structure items and recomputed totals!
    const structAfter = (await getFeeMetadata(TENANT_A)).fee_structures?.find(
      (s) => s.id === "struct-pre-1",
    );
    expect(structAfter?.items.map((i) => i.fee_type_id)).toEqual(["ft_monthly"]);
    expect(structAfter?.total_monthly_amount).toBe(1000);
    // Past student bill untouched
    expect(state.studentFeesTable.find((b) => b.id === "sf-pre-hostel")?.payable_amount).toBe(2000);
  });

  it("3. deletes a bill- and structure-referenced fee type: reports impact counts, strips from structures with recomputed totals (and drops 0-item structures), leaves student bills unchanged", async () => {
    state.feeTypesTable.push({
      id: "ft_custom_lab",
      madrasa_id: TENANT_A,
      name: "কম্পিউটার ল্যাব ফি",
      code: "LAB",
      category: "ACADEMIC",
      frequency: "YEARLY",
      default_amount: 500,
      fund_id: "fund-general",
      fund_name: "সাধারণ ফান্ড (General Fund)",
      is_active: true,
      is_system: false,
    });
    state.feeStructuresTable.push(
      {
        id: "struct-mixed",
        madrasa_id: TENANT_A,
        session_id: "sess-1447",
        class_id: "cls-1",
        class_name: "হিফজ",
        student_category: "ALL",
        name: "হিফজ কাঠামো",
        items: [
          { fee_type_id: "ft_monthly", fee_type_name: "মাসিক বেতন", frequency: "MONTHLY", amount: 1200 },
          { fee_type_id: "ft_admission", fee_type_name: "ভর্তি ফি", frequency: "ONETIME", amount: 2000 },
          { fee_type_id: "ft_custom_lab", fee_type_name: "কম্পিউটার ল্যাব ফি", frequency: "YEARLY", amount: 500 },
        ],
        total_monthly_amount: 1200,
        total_onetime_amount: 2500,
      },
      {
        id: "struct-lab-only",
        madrasa_id: TENANT_A,
        session_id: "sess-1447",
        class_id: "cls-2",
        class_name: "ল্যাব কোর্স",
        student_category: "ALL",
        name: "শুধু ল্যাব কাঠামো",
        items: [
          { fee_type_id: "ft_custom_lab", fee_type_name: "কম্পিউটার ল্যাব ফি", frequency: "YEARLY", amount: 500 },
        ],
        total_monthly_amount: 0,
        total_onetime_amount: 500,
      },
    );
    state.studentFeesTable.push(
      {
        id: "sf-lab-1",
        madrasa_id: TENANT_A,
        fee_type_id: "ft_custom_lab",
        fee_type_name: "কম্পিউটার ল্যাব ফি",
        student_id: "st-1",
        payable_amount: 500,
        due_amount: 500,
      },
      {
        id: "sf-lab-2",
        madrasa_id: TENANT_A,
        fee_type_id: "ft_custom_lab",
        fee_type_name: "কম্পিউটার ল্যাব ফি",
        student_id: "st-2",
        payable_amount: 500,
        due_amount: 0,
      },
    );

    state.activeTenant = TENANT_A;

    // Step 1: Impact check before confirmation reports exact bill & structure counts
    const impact = await getFeeTypeDeleteImpact("ft_custom_lab");
    expect(impact.success).toBe(true);
    expect(impact.billCount).toBe(2);
    expect(impact.structureCount).toBe(2);
    expect(impact.structuresToDeleteCount).toBe(1);

    // Step 2: Confirm delete
    const delRes = await deleteFeeType("ft_custom_lab");
    expect(delRes.success).toBe(true);
    expect(delRes.preservedBillCount).toBe(2);
    expect(delRes.deletedStructureIds).toContain("struct-lab-only");

    // Step 3: Fee type gone from tenant list
    const afterMeta = await getFeeMetadata(TENANT_A);
    expect((afterMeta.fee_types || []).some((f) => f.id === "ft_custom_lab")).toBe(false);

    // Step 4: Structure with remaining items has ft_custom_lab removed & totals recomputed; 0-item structure deleted
    expect(afterMeta.fee_structures).toHaveLength(1);
    const updatedStruct = afterMeta.fee_structures![0];
    expect(updatedStruct.id).toBe("struct-mixed");
    expect(updatedStruct.items.map((i) => i.fee_type_id)).toEqual(["ft_monthly", "ft_admission"]);
    expect(updatedStruct.total_monthly_amount).toBe(1200);
    expect(updatedStruct.total_onetime_amount).toBe(2000);

    // Step 5: Student bills completely unchanged
    expect(state.studentFeesTable.filter((sf) => sf.fee_type_id === "ft_custom_lab")).toHaveLength(2);
    expect(state.studentFeesTable.find((sf) => sf.id === "sf-lab-1")?.fee_type_name).toBe(
      "কম্পিউটার ল্যাব ফি",
    );
  });

  it("4. preserves foreign-type isolation guard when attempting to delete another tenant's custom fee type", async () => {
    state.feeTypesTable.push({
      id: "ft_tenant_b_secret",
      madrasa_id: TENANT_B,
      name: "অন্য মাদরাসার খাত",
      code: "FOREIGN",
      category: "OTHER",
      frequency: "ONETIME",
      default_amount: 400,
      fund_id: "fund-general",
      fund_name: "সাধারণ ফান্ড (General Fund)",
      is_active: true,
      is_system: false,
    });

    state.activeTenant = TENANT_A;
    const res = await deleteFeeType("ft_tenant_b_secret");
    expect(res.success).toBeUndefined();
    expect(res.error).toContain("অন্য প্রতিষ্ঠানের খাত");
    // Tenant B's custom fee type stays untouched
    expect(state.feeTypesTable.some((f) => f.id === "ft_tenant_b_secret")).toBe(true);
  });

  it("5. deletes both a preset-loaded copy and a custom fee type cleanly (F135 behavior preserved)", async () => {
    setMeta(TENANT_NEW, { presets_state: "empty" });
    state.activeTenant = TENANT_NEW;

    const loaded = await loadFeeTypePresets();
    expect(loaded.success).toBe(true);
    expect(loaded.feeTypes).toHaveLength(11);

    const presetCopyId = loaded.feeTypes![0].id;
    const ownGeneral = loaded.generalFund!;
    const createdCustom = await saveFeeType({
      name: "কাস্টম খেলাধুলা ফি",
      code: "CUSTOM_SPORT",
      category: "OTHER",
      frequency: "YEARLY",
      default_amount: 250,
      fund_id: ownGeneral.id,
      fund_name: ownGeneral.name,
    });
    expect(createdCustom.success).toBe(true);

    const delPreset = await deleteFeeType(presetCopyId);
    expect(delPreset.success).toBe(true);

    const delCustom = await deleteFeeType(createdCustom.feeType!.id);
    expect(delCustom.success).toBe(true);

    const remaining = (await getFeeMetadata(TENANT_NEW)).fee_types || [];
    expect(remaining).toHaveLength(10);
    expect(remaining.some((f) => f.id === presetCopyId)).toBe(false);
    expect(remaining.some((f) => f.id === createdCustom.feeType!.id)).toBe(false);
  });

  it("6. creates subset structures (including MONTHLY+ADMISSION only, no-MONTHLY subset, and single-item) with exact totals, blocks empty list, and bills ONLY included types", async () => {
    state.activeTenant = TENANT_A;

    // (a) Empty item list blocked with exact Bengali message
    expect(validateStructureItems([])).toEqual({ ok: false, error: EMPTY_STRUCTURE_ITEMS_ERROR_BN });
    const emptySave = await saveFeeStructure({
      class_id: "cls-shishu",
      class_name: "শিশু শ্রেণি",
      name: "খালি কাঠামো",
      items: [],
    });
    expect(emptySave.error).toBe("অন্তত একটি ফি খাত রাখুন");

    // (b) Subset structure with ONLY MONTHLY + ADMISSION (no boarding/hostel!)
    const subsetItems: FeeStructureItem[] = [
      { fee_type_id: "ft_monthly", fee_type_name: "মাসিক বেতন (Monthly Tuition)", frequency: "MONTHLY", amount: 800 },
      { fee_type_id: "ft_admission", fee_type_name: "ভর্তি ফি (Admission Fee)", frequency: "ONETIME", amount: 1500 },
    ];
    const subsetRes = await saveFeeStructure({
      class_id: "cls-shishu",
      class_name: "শিশু শ্রেণি",
      student_category: "ALL",
      name: "শিশু শ্রেণি - অনাবাসিক কাঠামো",
      items: subsetItems,
    });
    expect(subsetRes.success).toBe(true);
    expect(subsetRes.structure?.total_monthly_amount).toBe(800);
    expect(subsetRes.structure?.total_onetime_amount).toBe(1500);

    // (c) Subset structure with NO MONTHLY item (only ONETIME + TERM)
    const nonMonthlyRes = await saveFeeStructure({
      class_id: "cls-exam-only",
      class_name: "অতিথি পরীক্ষার্থী",
      student_category: "ALL",
      name: "শুধু পরীক্ষা ও ভর্তি",
      items: [
        { fee_type_id: "ft_admission", fee_type_name: "ভর্তি ফি (Admission Fee)", frequency: "ONETIME", amount: 500 },
        { fee_type_id: "ft_exam", fee_type_name: "পরীক্ষার ফি (Exam Fee)", frequency: "TERM", amount: 300 },
      ],
    });
    expect(nonMonthlyRes.success).toBe(true);
    expect(nonMonthlyRes.structure?.total_monthly_amount).toBe(0);
    expect(nonMonthlyRes.structure?.total_onetime_amount).toBe(800);

    // (d) Single-item structure
    const singleRes = await saveFeeStructure({
      class_id: "cls-single",
      class_name: "মক্তব",
      student_category: "ALL",
      name: "শুধু মাসিক বেতন",
      items: [
        { fee_type_id: "ft_monthly", fee_type_name: "মাসিক বেতন (Monthly Tuition)", frequency: "MONTHLY", amount: 500 },
      ],
    });
    expect(singleRes.success).toBe(true);
    expect(singleRes.structure?.total_monthly_amount).toBe(500);
    expect(singleRes.structure?.total_onetime_amount).toBe(0);

    // (e) Bill generation from subset structure bills ONLY the included types (never ft_hostel / ft_transport!)
    const book = await getFeeMetadata(TENANT_A);
    const shishuStudent = {
      id: "st-shishu-1",
      madrasa_id: TENANT_A,
      first_name: "জাইদ",
      class_id: "cls-shishu",
      class_name: "শিশু শ্রেণি",
      status: "ACTIVE",
    };
    const charges = monthlyCharges(book, shishuStudent, {
      sessionId: "sess-1447",
      auto: true,
    });
    expect(charges.map((c) => c.ft.id)).toEqual(["ft_monthly"]);
    expect(charges[0].payable).toBe(800);

    // Non-monthly-only structure produces 0 monthly charges (never falls back to un-included tenant types)
    const examOnlyStudent = {
      id: "st-exam-1",
      madrasa_id: TENANT_A,
      first_name: "উমর",
      class_id: "cls-exam-only",
      class_name: "অতিথি পরীক্ষার্থী",
      status: "ACTIVE",
    };
    expect(
      monthlyCharges(book, examOnlyStudent, { sessionId: "sess-1447", auto: true }),
    ).toEqual([]);

    // End-to-end generateMonthlyFees for শিশু শ্রেণি generates ONLY ft_monthly (no ft_hostel)
    state.studentsTable.push(shishuStudent);
    const genRes = await generateMonthlyFees({
      sessionId: "sess-1447",
      billingPeriod: "জানুয়ারি 2026",
      classId: "cls-shishu",
    });
    expect(genRes.success).toBe(true);
    expect(genRes.generatedCount).toBe(1);
    const generatedForShishu = state.studentFeesTable.filter((sf) => sf.student_id === "st-shishu-1");
    expect(generatedForShishu.map((sf) => sf.fee_type_id)).toEqual(["ft_monthly"]);
    expect(generatedForShishu[0].payable_amount).toBe(800);
  });

  it("7. editor state remove-then-re-add tracks items, addable options, and totals accurately", () => {
    const activeTypes = DEFAULT_FEE_TYPES.slice(0, 4); // admission (2000 ONETIME), monthly (1000 MONTHLY), exam (300 TERM), hostel (2000 MONTHLY)
    let items: FeeStructureItem[] = activeTypes.map((ft) => ({
      fee_type_id: ft.id,
      fee_type_name: ft.name,
      amount: ft.default_amount,
      frequency: ft.frequency,
    }));

    expect(computeFeeStructureTotals(items)).toEqual({ monthlyTotal: 3000, onetimeTotal: 2300 });
    expect(getAddableFeeTypesForStructure(activeTypes, items)).toEqual([]);

    // Remove hostel (BOARDING) & exam (TERM)
    items = removeStructureItem(items, "ft_hostel");
    items = removeStructureItem(items, "ft_exam");
    expect(items.map((i) => i.fee_type_id)).toEqual(["ft_admission", "ft_monthly"]);
    expect(computeFeeStructureTotals(items)).toEqual({ monthlyTotal: 1000, onetimeTotal: 2000 });

    // Removed types appear in "খাত যোগ করুন" list
    const addable = getAddableFeeTypesForStructure(activeTypes, items);
    expect(addable.map((ft) => ft.id)).toEqual(["ft_exam", "ft_hostel"]);

    // Re-add exam back -> totals update immediately
    const examType = addable.find((ft) => ft.id === "ft_exam")!;
    items = addFeeTypeToStructureItems(items, examType);
    expect(items.map((i) => i.fee_type_id)).toEqual(["ft_admission", "ft_monthly", "ft_exam"]);
    expect(computeFeeStructureTotals(items)).toEqual({ monthlyTotal: 1000, onetimeTotal: 2300 });

    // Re-adding an already present item is a no-op (no duplicates)
    items = addFeeTypeToStructureItems(items, examType);
    expect(items).toHaveLength(3);
  });

  it("8. deleting a fee structure removes the structure while keeping generated student bills untouched and requiring Step-Up", async () => {
    state.activeTenant = TENANT_A;
    state.feeStructuresTable.push({
      id: "struct-del-1",
      madrasa_id: TENANT_A,
      session_id: "sess-1447",
      class_id: "cls-1",
      class_name: "নূরানী",
      student_category: "ALL",
      name: "নূরানী ফি কাঠামো",
      items: [
        { fee_type_id: "ft_monthly", fee_type_name: "মাসিক বেতন", frequency: "MONTHLY", amount: 700 },
      ],
      total_monthly_amount: 700,
      total_onetime_amount: 0,
    });
    state.studentFeesTable.push({
      id: "sf-keep-1",
      madrasa_id: TENANT_A,
      fee_type_id: "ft_monthly",
      fee_type_name: "মাসিক বেতন",
      student_id: "st-1",
      payable_amount: 700,
      due_amount: 700,
    });

    const delRes = await deleteFeeStructure("struct-del-1");
    expect(delRes.success).toBe(true);

    // Step-Up permission check stayed intact
    expect(mocks.requirePermission).toHaveBeenCalledWith(
      expect.objectContaining({
        requireStepUp: true,
        actionScope: "fee_structure.delete",
      }),
    );

    // Structure is gone, generated student bill remains completely untouched
    expect((await getFeeMetadata(TENANT_A)).fee_structures || []).toHaveLength(0);
    expect(state.studentFeesTable.find((b) => b.id === "sf-keep-1")).toMatchObject({
      id: "sf-keep-1",
      payable_amount: 700,
      due_amount: 700,
    });
  });

  it("9. wires UI controls (no native confirm for structure/fee-type delete, labelled buttons, item remove/add) and ships supabase_followup136_migration.sql", () => {
    const structureSrc = fs.readFileSync(
      path.join(process.cwd(), "app/dashboard/accounting/structure/StructureClient.tsx"),
      "utf8",
    );
    const generateSrc = fs.readFileSync(
      path.join(process.cwd(), "app/dashboard/accounting/generate/GenerateClient.tsx"),
      "utf8",
    );

    // Part A1/A3 UI: delete button on all fee types + impact counts in in-page dialog
    expect(structureSrc).not.toContain("{!isSystem &&");
    expect(structureSrc).toContain("getFeeTypeDeleteImpact");
    expect(structureSrc).toContain('data-testid="delete-fee-type-impact-box"');
    expect(structureSrc).toContain("পুরোনো খাতের নামই ছাপা থাকবে");
    expect(generateSrc).not.toContain("!isSystemFeeType(ft)");
    expect(generateSrc).toContain('data-testid="generate-delete-fee-type-modal"');

    // Part B1/B2 UI: clearly labelled structure delete button + in-page modal, zero native confirm()
    expect(structureSrc).not.toContain("confirm(");
    expect(structureSrc).toContain('data-testid={`delete-fee-structure-btn-${struct.id}`}');
    expect(structureSrc).toContain('data-testid="delete-fee-structure-modal"');
    expect(structureSrc).toContain("কোনো বিল বা রসিদ মুছে যাবে না");

    // Part C1/C2/C3/C4 UI: remove item, add item, live totals, empty error, generate preview
    expect(structureSrc).toContain("remove-structure-item-");
    expect(structureSrc).toContain("খাত যোগ করুন");
    expect(structureSrc).toContain('data-testid="structure-modal-totals"');
    expect(structureSrc).toContain("EMPTY_STRUCTURE_ITEMS_ERROR_BN");
    expect(generateSrc).toContain('data-testid="generate-active-structure-preview"');

    // Pure removeFeeTypeFromStructures helper verification
    const helperRes = removeFeeTypeFromStructures(
      [
        {
          id: "s1",
          madrasa_id: TENANT_A,
          session_id: "sess-1447",
          class_id: "c1",
          class_name: "ক",
          student_category: "ALL",
          name: "স১",
          items: [
            { fee_type_id: "a", fee_type_name: "A", frequency: "MONTHLY", amount: 500 },
            { fee_type_id: "b", fee_type_name: "B", frequency: "TERM", amount: 250 },
          ],
          total_monthly_amount: 500,
          total_onetime_amount: 250,
          created_at: "",
          updated_at: "",
        },
        {
          id: "s2",
          madrasa_id: TENANT_A,
          session_id: "sess-1447",
          class_id: "c2",
          class_name: "খ",
          student_category: "ALL",
          name: "স২",
          items: [{ fee_type_id: "b", fee_type_name: "B", frequency: "TERM", amount: 250 }],
          total_monthly_amount: 0,
          total_onetime_amount: 250,
          created_at: "",
          updated_at: "",
        },
      ],
      "b",
    );
    expect(helperRes.deletedStructureIds).toEqual(["s2"]);
    expect(helperRes.nextStructures).toHaveLength(1);
    expect(helperRes.nextStructures[0].total_monthly_amount).toBe(500);
    expect(helperRes.nextStructures[0].total_onetime_amount).toBe(0);

    // SQL migration checks
    const sqlPath = path.join(process.cwd(), "supabase_followup136_migration.sql");
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("'is_deleted',true");
    expect(sql).toContain("DELETE FROM public.fee_structure_items fsi");
    expect(sql).toContain("DELETE FROM public.fee_structures fs");
    expect(sql).toContain("অন্য প্রতিষ্ঠানের খাত। নতুন খাত তৈরি করুন।");
    expect(sql).toContain("FILTER(WHERE i->>'frequency'<>'MONTHLY')");
    expect(sql).toContain("n->>'category'='BOARDING' AND public.finance_is_restricted(fund)");
  });
});
