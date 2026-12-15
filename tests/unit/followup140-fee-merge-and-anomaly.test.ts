import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FeePayment, FeeStructure, FeeType, StudentFee } from "@/lib/fee-management";

// ---------------------------------------------------------------------------
// In-memory stateful tenant store (simulates relational tables + metadata JSON)
// ---------------------------------------------------------------------------

interface TenantState {
  meta: Record<string, any>;
  student_fees: any[];
  fee_payments: any[];
  fee_payment_allocations: any[];
  fee_structures: any[];
  fee_structure_items: any[];
  fee_types: any[];
  fee_audit_logs: any[];
  fee_discount_waivers: any[];
  fees: any[];
  students: any[];
}

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";

const state = vi.hoisted(() => ({
  tenants: new Map<string, TenantState>(),
  activeTenant: "11111111-1111-4111-8111-111111111111",
  failNextEditBillsRpc: null as string | null,
  failNextCollectFeeRpc: null as string | null,
  rpcCalls: [] as Array<{ fn: string; args: any }>,
}));

function getTenant(id: string): TenantState {
  let t = state.tenants.get(id);
  if (!t) {
    t = {
      meta: {},
      student_fees: [],
      fee_payments: [],
      fee_payment_allocations: [],
      fee_structures: [],
      fee_structure_items: [],
      fee_types: [],
      fee_audit_logs: [],
      fee_discount_waivers: [],
      fees: [],
      students: [],
    };
    state.tenants.set(id, t);
  }
  return t;
}

function makeQueryBuilder(table: string) {
  const filters: Array<(row: any) => boolean> = [];
  let limitVal: number | null = null;
  let rangeStart = 0;
  let rangeEnd: number | null = null;
  let singleMode: "none" | "single" | "maybeSingle" = "none";

  const collectRows = (): any[] => {
    const all: any[] = [];
    for (const [madrasaId, t] of state.tenants.entries()) {
      const list = ((t as any)[table] || []) as any[];
      for (const row of list) {
        const enriched = { madrasa_id: madrasaId, ...row };
        if (table === "fee_structures") {
          enriched.fee_structure_items = t.fee_structure_items.filter(
            (i) => i.structure_id === row.id,
          );
        }
        if (table === "fee_payments") {
          enriched.fee_payment_allocations = t.fee_payment_allocations.filter(
            (a) => a.payment_id === row.id,
          );
        }
        all.push(enriched);
      }
    }
    let out = all.filter((r) => filters.every((fn) => fn(r)));
    if (rangeEnd !== null) {
      out = out.slice(rangeStart, rangeEnd + 1);
    } else if (limitVal !== null) {
      out = out.slice(0, limitVal);
    }
    return out;
  };

  const builder: any = {
    select() {
      return builder;
    },
    eq(col: string, val: any) {
      filters.push((r) => String(r?.[col] ?? "") === String(val ?? ""));
      return builder;
    },
    neq(col: string, val: any) {
      filters.push((r) => String(r?.[col] ?? "") !== String(val ?? ""));
      return builder;
    },
    in(col: string, vals: any[]) {
      const set = new Set((vals || []).map((v) => String(v)));
      filters.push((r) => set.has(String(r?.[col] ?? "")));
      return builder;
    },
    not() {
      return builder;
    },
    is() {
      return builder;
    },
    or() {
      return builder;
    },
    gte() {
      return builder;
    },
    lte() {
      return builder;
    },
    order() {
      return builder;
    },
    limit(n: number) {
      limitVal = n;
      return builder;
    },
    range(from: number, to: number) {
      rangeStart = from;
      rangeEnd = to;
      return builder;
    },
    single() {
      singleMode = "single";
      return builder;
    },
    maybeSingle() {
      singleMode = "maybeSingle";
      return builder;
    },
    update() {
      return builder;
    },
    insert(payload: any | any[]) {
      const rows = Array.isArray(payload) ? payload : [payload];
      const inserted: any[] = [];
      for (const raw of rows) {
        const tid = String(raw.madrasa_id || state.activeTenant);
        const t = getTenant(tid);
        const stamped = {
          ...raw,
          updated_at: raw.updated_at || "2026-12-15T10:00:00.000Z",
        };
        if (Array.isArray((t as any)[table])) {
          (t as any)[table].push(stamped);
        }
        inserted.push(stamped);
      }
      const insertChain: any = {
        select() {
          return Promise.resolve({ data: inserted, error: null });
        },
        then(resolve: any, reject: any) {
          return Promise.resolve({ data: inserted, error: null }).then(resolve, reject);
        },
      };
      return insertChain;
    },
    upsert(payload: any | any[]) {
      const rows = Array.isArray(payload) ? payload : [payload];
      for (const raw of rows) {
        const tid = String(raw.madrasa_id || state.activeTenant);
        const t = getTenant(tid);
        const list = (t as any)[table] as any[];
        if (!Array.isArray(list)) continue;
        const idx = list.findIndex((r) => r.id === raw.id);
        if (idx >= 0) list[idx] = { ...list[idx], ...raw };
        else list.push({ ...raw });
      }
      return Promise.resolve({ data: rows, error: null });
    },
    delete() {
      const delFilters: Array<(r: any) => boolean> = [];
      const delChain: any = {
        eq(col: string, val: any) {
          delFilters.push((r) => String(r?.[col] ?? "") === String(val ?? ""));
          return delChain;
        },
        in(col: string, vals: any[]) {
          const set = new Set((vals || []).map((v) => String(v)));
          delFilters.push((r) => set.has(String(r?.[col] ?? "")));
          return delChain;
        },
        then(resolve: any, reject: any) {
          for (const [madrasaId, t] of state.tenants.entries()) {
            const list = (t as any)[table];
            if (!Array.isArray(list)) continue;
            (t as any)[table] = list.filter(
              (r: any) => !delFilters.every((fn) => fn({ madrasa_id: madrasaId, ...r })),
            );
          }
          return Promise.resolve({ data: null, error: null }).then(resolve, reject);
        },
      };
      return delChain;
    },
    then(resolve: any, reject: any) {
      const data = collectRows();
      if (singleMode === "single") {
        return Promise.resolve(
          data[0]
            ? { data: data[0], error: null }
            : { data: null, error: { message: "Not found" } },
        ).then(resolve, reject);
      }
      if (singleMode === "maybeSingle") {
        return Promise.resolve({ data: data[0] ?? null, error: null }).then(
          resolve,
          reject,
        );
      }
      return Promise.resolve({ data, error: null }).then(resolve, reject);
    },
  };
  return builder;
}

function makeMockDb() {
  return {
    from: (table: string) => makeQueryBuilder(table),
    rpc: async (fn: string, args: any) => {
      state.rpcCalls.push({ fn, args });
      const tenantId = String(args?.p_tenant || args?.t || state.activeTenant);
      const t = getTenant(tenantId);

      if (fn === "finance_edit_bills") {
        if (state.failNextEditBillsRpc) {
          const msg = state.failNextEditBillsRpc;
          state.failNextEditBillsRpc = null;
          return { data: null, error: { message: msg } };
        }
        const isRelational =
          t.student_fees.length > 0 ||
          t.fee_payments.length > 0 ||
          t.fee_structures.length > 0;
        for (const c of args.p_changes || []) {
          if (isRelational) {
            const idx = t.student_fees.findIndex((sf) => sf.id === c.id);
            const actual = idx >= 0 ? t.student_fees[idx] : null;
            // Mirrors SQL guard: relational mode requires existing row to be in public.student_fees with matching updated_at
            if ((actual === null) !== (c.before === null)) {
              return { data: null, error: { message: "বিল বদলেছে। রিফ্রেশ করুন।" } };
            }
            if (actual && actual.updated_at !== c.before.updated_at) {
              return { data: null, error: { message: "বিল বদলেছে। রিফ্রেশ করুন।" } };
            }
            if (c.after === null) {
              t.student_fees.splice(idx, 1);
            } else if (idx >= 0) {
              t.student_fees[idx] = {
                ...c.after,
                updated_at: "2026-12-15T12:00:00.000Z",
              };
            } else {
              t.student_fees.push({
                ...c.after,
                updated_at: "2026-12-15T12:00:00.000Z",
              });
            }
          }
        }
        return { data: null, error: null };
      }

      if (fn === "finance_collect_fee") {
        if (state.failNextCollectFeeRpc) {
          const msg = state.failNextCollectFeeRpc;
          state.failNextCollectFeeRpc = null;
          return { data: null, error: { message: msg } };
        }
        const p = args.p;
        const isRelational =
          t.student_fees.length > 0 ||
          t.fee_payments.length > 0 ||
          t.fee_structures.length > 0;
        if (!isRelational) {
          return { data: null, error: { message: "Expected relational test fixture" } };
        }
        for (const a of p.allocations || []) {
          if (!a.student_fee_id) continue;
          const idx = t.student_fees.findIndex(
            (sf) => sf.id === a.student_fee_id && sf.student_id === p.student_id,
          );
          // Mirrors SQL `SELECT ... INTO STRICT bill FROM public.student_fees`
          if (idx < 0) {
            return {
              data: null,
              error: { code: "P0002", message: "query returned no rows" },
            };
          }
          const bill = t.student_fees[idx];
          const exp = args.p_expected?.[bill.id];
          if (
            !exp ||
            Number(bill.due_amount) !== Number(exp.due_amount) ||
            Number(bill.paid_amount) !== Number(exp.paid_amount)
          ) {
            return { data: null, error: { message: "বিলের অঙ্ক বদলেছে। রিফ্রেশ করুন।" } };
          }
          const cash = Number(a.allocated_amount || 0);
          const disc = Number(a.discount_applied || 0);
          const paid = Number(bill.paid_amount || 0) + cash;
          const discount = Number(bill.discount_amount || 0) + disc;
          const payable = Number(bill.base_amount || 0) + Number(bill.fine_amount || 0) - discount;
          const due = payable - paid;
          t.student_fees[idx] = {
            ...bill,
            paid_amount: paid,
            discount_amount: discount,
            payable_amount: payable,
            due_amount: due,
            status: due === 0 ? "PAID" : "PARTIAL",
            updated_at: "2026-12-15T12:30:00.000Z",
          };
        }
        const receiptNo = `MR-2026-${String(t.fee_payments.length + 101).padStart(5, "0")}`;
        const savedPayment = {
          ...p,
          receipt_no: receiptNo,
          status: "COMPLETED",
          db_fee_id: `legacy-${p.id}`,
        };
        t.fee_payments.push(savedPayment);
        for (const a of p.allocations || []) {
          t.fee_payment_allocations.push({ ...a, payment_id: p.id });
        }
        return { data: savedPayment, error: null };
      }

      if (fn === "finance_fee_config") {
        if (args.p_key === "fee_structures") {
          for (const c of args.p_changes || []) {
            const idx = t.fee_structures.findIndex((fs) => fs.id === c.id);
            const actual = idx >= 0 ? t.fee_structures[idx] : null;
            if ((actual === null) !== (c.before === null)) {
              return { data: null, error: { message: "ফি কাঠামো বদলেছে।" } };
            }
            if (actual && actual.updated_at !== c.before.updated_at) {
              return { data: null, error: { message: "ফি কাঠামো বদলেছে।" } };
            }
            if (c.after === null) {
              t.fee_structures.splice(idx, 1);
              t.fee_structure_items = t.fee_structure_items.filter(
                (i) => i.structure_id !== c.id,
              );
            } else {
              const { items, ...header } = c.after;
              const updatedHeader = {
                ...header,
                updated_at: "2026-12-15T13:00:00.000Z",
              };
              if (idx >= 0) t.fee_structures[idx] = updatedHeader;
              else t.fee_structures.push(updatedHeader);
              t.fee_structure_items = t.fee_structure_items.filter(
                (i) => i.structure_id !== c.id,
              );
              for (const item of items || []) {
                t.fee_structure_items.push({ ...item, structure_id: c.id });
              }
            }
          }
        }
        return { data: null, error: null };
      }

      return { data: null, error: null };
    },
  };
}

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(async () => makeMockDb()),
}));

vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: vi.fn(async () => makeMockDb()),
  createClient: vi.fn(async () => makeMockDb()),
  getAuthUser: vi.fn(async () => ({
    id: "user-admin-1",
    email: "admin@test.edu",
    user_metadata: { full_name: "মুহতামিম", role: "admin" },
  })),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async (madrasaId: string) => {
    const t = getTenant(madrasaId);
    return JSON.parse(JSON.stringify(t.meta));
  }),
  saveMadrasaMetadata: vi.fn(async (madrasaId: string, nextMeta: any) => {
    const t = getTenant(madrasaId);
    // Simulate finance_guard_source_revision trigger: reject direct mutation of protected arrays
    const protectedKeys = ["student_fees", "payments", "fee_structures", "fee_types"];
    for (const k of protectedKeys) {
      if (JSON.stringify(t.meta[k]) !== JSON.stringify(nextMeta[k])) {
        throw new Error("Protected financial book cannot be overwritten directly");
      }
    }
    t.meta = JSON.parse(JSON.stringify(nextMeta));
    return true;
  }),
  invalidateMadrasaMetadataCache: vi.fn(),
}));

vi.mock("@/lib/madrasa-store", () => ({
  getRequestJsonStoreRevision: vi.fn(() => 1),
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: vi.fn(async () => state.activeTenant),
}));

vi.mock("@/lib/portal/identity", () => ({
  webIdentity: vi.fn(async () => ({
    tenant: state.activeTenant,
    userRow: { id: "user-admin-1", role: "admin" },
    perms: {
      profile: { primaryRole: "admin" },
      roles: ["admin"],
      summary: { effectivePermissions: ["finance.view", "fee.view"] },
    },
  })),
  hasRole: vi.fn(() => true),
  linkedStudents: vi.fn(async () => []),
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: vi.fn(async () => ({ allowed: true })),
  canReadSchoolFinance: vi.fn(() => true),
}));

vi.mock("@/lib/permissions-server", () => ({
  requirePermission: vi.fn(async () => ({
    allowed: true,
    context: { role: "admin", profile: { fullName: "মুহতামিম" } },
  })),
}));

vi.mock("@/lib/lock-guards", () => ({
  assertAccountingPeriodUnlocked: vi.fn(async () => ({ locked: false })),
}));

vi.mock("@/lib/approval-workflow", () => ({
  submitWorkflowHookApproval: vi.fn(async () => ({ matched: false })),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async () => undefined),
  isMissingTableError: vi.fn(() => false),
}));

vi.mock("@/lib/finance/double-entry-server", () => ({
  postGlForFeePayment: vi.fn(async () => ({ ok: true })),
  reverseGlForSource: vi.fn(async () => ({ ok: true })),
  postGlForFeeCharges: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: vi.fn(async () => null),
  saveStructuredMadrasaSetting: vi.fn(async () => true),
}));

vi.mock("@/lib/finance/read-books", () => ({
  readBooks: vi.fn(async () => ({
    funds: [],
    journals: [],
    donations: [],
    expenses: [],
    bazar: [],
    meta: {},
    bills: [],
    feeTypes: [],
    payments: [],
  })),
}));

vi.mock("@/lib/date-utils", () => ({
  toDhakaDateString: vi.fn(() => "2026-12-15"),
  toDhakaDateStringFrom: vi.fn((v: string) => String(v || "").slice(0, 10)),
  toDhakaMonthString: vi.fn(() => "2026-12"),
  getDhakaYear: vi.fn(() => 2026),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("next/server", () => ({
  after: vi.fn(),
}));

import {
  getFeeMetadata,
  getFeePaymentsForLedger,
  mergeFeeRecordsById,
  readStudentFeeCollectionContext,
  saveBillChanges,
  saveFeeMetadata,
} from "@/lib/fee-store";
import { cashierPayment } from "@/lib/finance/cashier";
import {
  getDueManagementData,
  getFeeDashboardOverview,
} from "@/app/actions/fee-management";
import {
  isStudentExemptFromMonthlyInvoice,
  resolveLatestEligibleBillingPeriod,
} from "@/lib/anomaly-detection";
import { runFinancialAnomalyScan } from "@/lib/anomaly-detection-service";

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

function makeBill(overrides: Partial<StudentFee> & { id: string; student_id: string }): StudentFee {
  const base = overrides.base_amount ?? 350;
  const discount = overrides.discount_amount ?? 0;
  const fine = overrides.fine_amount ?? 0;
  const payable = overrides.payable_amount ?? base + fine - discount;
  const paid = overrides.paid_amount ?? 0;
  const due = overrides.due_amount ?? payable - paid;
  return {
    id: overrides.id,
    madrasa_id: overrides.madrasa_id ?? TENANT_A,
    session_id: overrides.session_id ?? "sess-2026",
    student_id: overrides.student_id,
    student_name: overrides.student_name ?? "শিক্ষার্থী",
    student_roll: overrides.student_roll ?? "1",
    class_id: overrides.class_id ?? "cls-1",
    class_name: overrides.class_name ?? "হিফজ",
    fee_type_id: overrides.fee_type_id ?? "ft_monthly",
    fee_type_name: overrides.fee_type_name ?? "মাসিক বেতন",
    billing_period: overrides.billing_period ?? "2026-12",
    due_date: overrides.due_date ?? "2026-12-10",
    base_amount: base,
    discount_amount: discount,
    fine_amount: fine,
    payable_amount: payable,
    paid_amount: paid,
    due_amount: due,
    status: overrides.status ?? (due === 0 ? "PAID" : paid > 0 ? "PARTIAL" : "UNPAID"),
    fund_id: overrides.fund_id ?? "fund-general",
    fund_name: overrides.fund_name ?? "সাধারণ ফান্ড",
    created_at: overrides.created_at ?? "2026-12-01T00:00:00.000Z",
    updated_at: overrides.updated_at ?? "2026-12-01T00:00:00.000Z",
  };
}

function makePayment(overrides: Partial<FeePayment> & { id: string; receipt_no: string }): FeePayment {
  return {
    id: overrides.id,
    receipt_no: overrides.receipt_no,
    madrasa_id: overrides.madrasa_id ?? TENANT_A,
    session_id: overrides.session_id ?? "sess-2026",
    student_id: overrides.student_id ?? "stu-1",
    student_name: overrides.student_name ?? "শিক্ষার্থী ১",
    class_name: overrides.class_name ?? "হিফজ",
    fund_id: overrides.fund_id ?? "fund-general",
    fund_name: overrides.fund_name ?? "সাধারণ ফান্ড",
    total_amount_received: overrides.total_amount_received ?? 500,
    payment_date: overrides.payment_date ?? "2026-12-12",
    payment_method: overrides.payment_method ?? "Cash",
    allocations: overrides.allocations ?? [],
    discount_total: 0,
    fine_total: 0,
    advance_amount: 0,
    collector_name: "admin@test.edu",
    status: overrides.status ?? "COMPLETED",
    created_at: overrides.created_at ?? "2026-12-12T00:00:00.000Z",
  };
}

function makeStructure(overrides: Partial<FeeStructure> & { id: string; name: string }): FeeStructure {
  return {
    id: overrides.id,
    madrasa_id: overrides.madrasa_id ?? TENANT_A,
    session_id: overrides.session_id ?? "sess-2026",
    class_id: overrides.class_id ?? "cls-1",
    class_name: overrides.class_name ?? "হিফজ",
    student_category: overrides.student_category ?? "ALL",
    name: overrides.name,
    items: overrides.items ?? [
      {
        fee_type_id: "ft_monthly",
        fee_type_name: "মাসিক বেতন",
        amount: 500,
        frequency: "MONTHLY",
      },
    ],
    total_monthly_amount: overrides.total_monthly_amount ?? 500,
    total_onetime_amount: overrides.total_onetime_amount ?? 0,
    created_at: overrides.created_at ?? "2026-12-01T00:00:00.000Z",
    updated_at: overrides.updated_at ?? "2026-12-01T00:00:00.000Z",
  };
}

beforeEach(() => {
  state.tenants.clear();
  state.activeTenant = TENANT_A;
  state.failNextEditBillsRpc = null;
  state.failNextCollectFeeRpc = null;
  state.rpcCalls = [];
});

// ---------------------------------------------------------------------------
// 1 & 3. Split-brain merge, deduplication, due overview & due list parity
// ---------------------------------------------------------------------------

describe("FOLLOWUP140 — Split-brain metadata + relational fee merge", () => {
  it("merges relational and metadata records by id with relational precedence and tombstone exclusion", () => {
    const merged = mergeFeeRecordsById(
      [
        { id: "b1", due_amount: 0, src: "rel" },
        { id: "b2", due_amount: 200, src: "rel" },
      ],
      [
        { id: "b1", due_amount: 500, src: "meta-stale" },
        { id: "b3", due_amount: 300, src: "meta-only" },
        { id: "b4", due_amount: 400, src: "meta-deleted" },
      ],
      new Set(["b4"]),
    );

    expect(merged.map((r) => r.id)).toEqual(["b1", "b2", "b3"]);
    expect(merged.find((r) => r.id === "b1")).toEqual({
      id: "b1",
      due_amount: 0,
      src: "rel",
    });
  });

  it("reports combined due, payable, and <100% collection rate on BOTH due overview and due list (51 metadata bills + 3 relational paid bills, overlapping id counted once)", async () => {
    const t = getTenant(TENANT_A);

    // 50 metadata-only unpaid bills summing to exactly ৳17,400 due
    // (49 × ৳350 = ৳17,150 + 1 × ৳250 = ৳17,400)
    const metaBills: StudentFee[] = [];
    for (let i = 1; i <= 49; i++) {
      metaBills.push(
        makeBill({
          id: `sf-meta-${i}`,
          student_id: `stu-${i}`,
          student_name: `শিক্ষার্থী ${i}`,
          base_amount: 350,
          payable_amount: 350,
          paid_amount: 0,
          due_amount: 350,
          status: "UNPAID",
        }),
      );
    }
    metaBills.push(
      makeBill({
        id: "sf-meta-50",
        student_id: "stu-50",
        student_name: "শিক্ষার্থী ৫০",
        base_amount: 250,
        payable_amount: 250,
        paid_amount: 0,
        due_amount: 250,
        status: "UNPAID",
      }),
    );
    // 51st metadata bill overlaps by ID with a relational PAID bill (must NOT be double-counted; relational wins!)
    metaBills.push(
      makeBill({
        id: "sf-overlap",
        student_id: "stu-rel-1",
        student_name: "শিক্ষার্থী ওভারল্যাপ",
        base_amount: 500,
        payable_amount: 500,
        paid_amount: 0,
        due_amount: 500,
        status: "UNPAID",
      }),
    );

    // 3 relational PAID bills totaling ৳1,000 payable, ৳1,000 paid, ৳0 due
    const relBills: StudentFee[] = [
      makeBill({
        id: "sf-overlap",
        student_id: "stu-rel-1",
        student_name: "শিক্ষার্থী ওভারল্যাপ",
        base_amount: 500,
        payable_amount: 500,
        paid_amount: 500,
        due_amount: 0,
        status: "PAID",
      }),
      makeBill({
        id: "sf-rel-2",
        student_id: "stu-rel-2",
        student_name: "শিক্ষার্থী আর২",
        base_amount: 250,
        payable_amount: 250,
        paid_amount: 250,
        due_amount: 0,
        status: "PAID",
      }),
      makeBill({
        id: "sf-rel-3",
        student_id: "stu-rel-3",
        student_name: "শিক্ষার্থী আর৩",
        base_amount: 250,
        payable_amount: 250,
        paid_amount: 250,
        due_amount: 0,
        status: "PAID",
      }),
    ];

    t.meta = {
      student_fees: metaBills,
      payments: [
        makePayment({ id: "pay-overlap", receipt_no: "MR-2026-00001", total_amount_received: 999 }),
        makePayment({ id: "pay-meta-only", receipt_no: "MR-2026-00002", total_amount_received: 400 }),
      ],
      fee_structures: [
        makeStructure({ id: "fs-overlap", name: "পুরনো কাঠামো", total_monthly_amount: 300 }),
        makeStructure({ id: "fs-meta-only", name: "মেটা কাঠামো", total_monthly_amount: 600 }),
      ],
    };
    t.student_fees = relBills;
    t.fee_payments = [
      makePayment({ id: "pay-overlap", receipt_no: "MR-2026-00001", total_amount_received: 500 }),
      makePayment({ id: "pay-rel-only", receipt_no: "MR-2026-00003", total_amount_received: 500 }),
    ];
    t.fee_structures = [
      makeStructure({ id: "fs-overlap", name: "নতুন রিলেশনাল কাঠামো", total_monthly_amount: 500 }),
    ];
    t.students = [
      ...Array.from({ length: 50 }, (_, idx) => ({
        id: `stu-${idx + 1}`,
        first_name: `শিক্ষার্থী`,
        last_name: `${idx + 1}`,
        roll_number: String(idx + 1),
        class_id: "cls-1",
        class_name: "হিফজ",
      })),
      { id: "stu-rel-1", first_name: "ওভারল্যাপ", last_name: "১", roll_number: "51", class_name: "হিফজ" },
    ];

    // 1) Direct merged store read
    const feeData = await getFeeMetadata(TENANT_A);
    const mergedBills = feeData.student_fees || [];
    const mergedPayments = feeData.payments || [];
    const mergedStructures = feeData.fee_structures || [];
    expect(mergedBills).toHaveLength(53); // 50 metadata-only + 3 relational (sf-overlap deduped)
    const overlapBill = mergedBills.find((b) => b.id === "sf-overlap");
    expect(overlapBill?.status).toBe("PAID");
    expect(overlapBill?.due_amount).toBe(0);

    // Payments & structures also merge without dropping metadata rows; relational wins on same id
    expect(mergedPayments.map((p) => p.id).sort()).toEqual([
      "pay-meta-only",
      "pay-overlap",
      "pay-rel-only",
    ]);
    expect(mergedPayments.find((p) => p.id === "pay-overlap")?.total_amount_received).toBe(500);

    expect(mergedStructures.map((s) => s.id).sort()).toEqual([
      "fs-meta-only",
      "fs-overlap",
    ]);
    expect(mergedStructures.find((s) => s.id === "fs-overlap")?.name).toBe(
      "নতুন রিলেশনাল কাঠামো",
    );

    // 2) Fee dashboard overview (KPIs)
    const overview: any = await getFeeDashboardOverview();
    expect(overview).not.toBeNull();
    expect(overview.totalDue).toBe(17400);
    expect(overview.sessionDue).toBe(17400);
    expect(overview.sessionPayable).toBe(18400); // 17,400 + 1,000
    expect(overview.sessionCollected).toBe(1000);
    const collectionRate = (overview.sessionCollected / overview.sessionPayable) * 100;
    expect(collectionRate).toBeLessThan(100);
    expect(collectionRate).toBeCloseTo((1000 / 18400) * 100, 4);

    // 3) Due management list
    const dueData = await getDueManagementData();
    expect(dueData).not.toBeNull();
    expect(dueData!.totalDue).toBe(17400);
    expect(dueData!.totalStudentsWithDue).toBe(50);
    expect(dueData!.studentDueList.some((s) => s.student.id === "stu-rel-1")).toBe(false);

    // 4) Targeted student context & ledger payment reader also merge cleanly
    t.meta.student_fees.push(
      makeBill({
        id: "sf-rel1-meta-extra",
        student_id: "stu-rel-1",
        billing_period: "2026-11",
        base_amount: 300,
        payable_amount: 300,
        due_amount: 300,
        status: "UNPAID",
      }),
    );
    const ctx = await readStudentFeeCollectionContext(TENANT_A, "stu-rel-1");
    expect(ctx.student_fees.map((b) => b.id).sort()).toEqual([
      "sf-overlap",
      "sf-rel1-meta-extra",
    ]);
    expect(ctx.student_fees.find((b) => b.id === "sf-overlap")?.due_amount).toBe(0);

    const ledgerPayments = await getFeePaymentsForLedger(TENANT_A);
    expect(ledgerPayments.payments.map((p) => p.id).sort()).toEqual([
      "pay-meta-only",
      "pay-overlap",
      "pay-rel-only",
    ]);
  });
});

// ---------------------------------------------------------------------------
// 2. Write path safety on mixed tenants (collect / edit / delete + rollback)
// ---------------------------------------------------------------------------

describe("FOLLOWUP140 — Mixed-tenant write paths & zero stale resurrection", () => {
  it("collects a metadata-sourced bill via cashierPayment on a mixed tenant without stale resurrection", async () => {
    const t = getTenant(TENANT_A);
    const relPaidBill = makeBill({
      id: "sf-rel-paid",
      student_id: "stu-1",
      billing_period: "2026-11",
      base_amount: 500,
      payable_amount: 500,
      paid_amount: 500,
      due_amount: 0,
      status: "PAID",
    });
    const metaUnpaidBill = makeBill({
      id: "sf-meta-unpaid",
      student_id: "stu-1",
      billing_period: "2026-12",
      base_amount: 600,
      payable_amount: 600,
      paid_amount: 0,
      due_amount: 600,
      status: "UNPAID",
    });
    t.student_fees = [relPaidBill];
    t.meta = { student_fees: [metaUnpaidBill] };
    t.students = [
      { id: "stu-1", first_name: "আহমদ", last_name: "আলী", roll_number: "1", class_name: "হিফজ" },
    ];

    const res: any = await cashierPayment({
      student_id: "stu-1",
      total_amount: 600,
      payment_method: "Cash",
      payment_date: "2026-12-15",
      allocations: [
        {
          student_fee_id: "sf-meta-unpaid",
          fee_type_id: "ft_monthly",
          fee_type_name: "মাসিক বেতন",
          billing_period: "2026-12",
          allocated_amount: 600,
          discount_applied: 0,
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড",
        },
      ],
    } as any);

    expect(res.error).toBeUndefined();
    expect(res.success).toBe(true);

    // Subsequent read must show the bill as PAID (due = 0), NOT resurrected as UNPAID ৳600!
    const afterBills = (await getFeeMetadata(TENANT_A)).student_fees || [];
    const updated = afterBills.find((b) => b.id === "sf-meta-unpaid");
    expect(updated?.status).toBe("PAID");
    expect(updated?.paid_amount).toBe(600);
    expect(updated?.due_amount).toBe(0);
    expect(afterBills.filter((b) => b.id === "sf-meta-unpaid")).toHaveLength(1);
    // Original metadata array was NOT directly mutated (finance_guard_source_revision intact)
    expect(t.meta.student_fees[0].status).toBe("UNPAID");
  });

  it("edits and then deletes a metadata-sourced bill via saveBillChanges with zero stale resurrection and tenant isolation", async () => {
    const tA = getTenant(TENANT_A);
    const tB = getTenant(TENANT_B);

    const relBill = makeBill({
      id: "sf-rel-1",
      student_id: "stu-1",
      billing_period: "2026-11",
      base_amount: 400,
      payable_amount: 400,
      paid_amount: 400,
      due_amount: 0,
      status: "PAID",
    });
    const metaBill1 = makeBill({
      id: "sf-meta-edit-then-del",
      student_id: "stu-1",
      billing_period: "2026-12",
      base_amount: 500,
      payable_amount: 500,
      due_amount: 500,
      status: "UNPAID",
    });
    const metaBill2 = makeBill({
      id: "sf-meta-direct-del",
      student_id: "stu-2",
      billing_period: "2026-12",
      base_amount: 350,
      payable_amount: 350,
      due_amount: 350,
      status: "UNPAID",
    });

    tA.student_fees = [relBill];
    tA.meta = { student_fees: [metaBill1, metaBill2] };

    // Tenant B holds a bill with the same id to verify strict tenant isolation
    tB.meta = {
      student_fees: [
        makeBill({
          id: "sf-meta-direct-del",
          madrasa_id: TENANT_B,
          student_id: "stu-b1",
          base_amount: 900,
          payable_amount: 900,
          due_amount: 900,
        }),
      ],
    };

    // Step 1: Edit metaBill1 (500 -> 750)
    const beforeEdit = (await getFeeMetadata(TENANT_A)).student_fees || [];
    const afterEdit = beforeEdit.map((b) =>
      b.id === "sf-meta-edit-then-del"
        ? { ...b, base_amount: 750, payable_amount: 750, due_amount: 750 }
        : b,
    );
    await saveBillChanges(TENANT_A, beforeEdit, afterEdit);

    const readAfterEditBills = (await getFeeMetadata(TENANT_A)).student_fees || [];
    expect(readAfterEditBills.find((b) => b.id === "sf-meta-edit-then-del")?.due_amount).toBe(750);
    expect(readAfterEditBills.filter((b) => b.id === "sf-meta-edit-then-del")).toHaveLength(1);

    // Step 2: Direct delete of metadata-only bill (metaBill2)
    await saveBillChanges(
      TENANT_A,
      readAfterEditBills,
      readAfterEditBills.filter((b) => b.id !== "sf-meta-direct-del"),
    );

    const readAfterDirectDelBills = (await getFeeMetadata(TENANT_A)).student_fees || [];
    expect(readAfterDirectDelBills.find((b) => b.id === "sf-meta-direct-del")).toBeUndefined();

    // Step 3: Delete previously promoted & edited bill (metaBill1) — must NOT resurrect stale ৳500 metadata copy!
    await saveBillChanges(
      TENANT_A,
      readAfterDirectDelBills,
      readAfterDirectDelBills.filter((b) => b.id !== "sf-meta-edit-then-del"),
    );

    const readAfterSecondDelBills = (await getFeeMetadata(TENANT_A)).student_fees || [];
    expect(readAfterSecondDelBills.find((b) => b.id === "sf-meta-edit-then-del")).toBeUndefined();
    expect(readAfterSecondDelBills.map((b) => b.id)).toEqual(["sf-rel-1"]);

    // Tenant B is completely unaffected!
    const tenantBBills = (await getFeeMetadata(TENANT_B)).student_fees || [];
    expect(tenantBBills).toHaveLength(1);
    expect(tenantBBills[0].id).toBe("sf-meta-direct-del");
    expect(tenantBBills[0].due_amount).toBe(900);
    expect(tB.meta.deleted_meta_student_fee_ids).toBeUndefined();
  });

  it("rolls back freshly promoted rows when finance_edit_bills or finance_collect_fee fails", async () => {
    const t = getTenant(TENANT_A);
    t.student_fees = [
      makeBill({ id: "sf-rel-1", student_id: "stu-1", paid_amount: 300, payable_amount: 300, due_amount: 0, status: "PAID" }),
    ];
    t.meta = {
      student_fees: [
        makeBill({ id: "sf-meta-fail", student_id: "stu-1", billing_period: "2026-12", base_amount: 500, payable_amount: 500, due_amount: 500, status: "UNPAID" }),
      ],
    };
    t.students = [
      { id: "stu-1", first_name: "আহমদ", last_name: "আলী", roll_number: "1", class_name: "হিফজ" },
    ];

    state.failNextEditBillsRpc = "হিসাবকাল লক করা আছে।";
    const before = (await getFeeMetadata(TENANT_A)).student_fees || [];
    await expect(
      saveBillChanges(
        TENANT_A,
        before,
        before.filter((b) => b.id !== "sf-meta-fail"),
      ),
    ).rejects.toThrow("হিসাবকাল লক করা আছে।");

    // Promoted row was rolled back from SQL and NO tombstone was persisted
    expect(t.student_fees.some((b) => b.id === "sf-meta-fail")).toBe(false);
    expect(t.meta.deleted_meta_student_fee_ids).toBeUndefined();
    const afterRollbackBills = (await getFeeMetadata(TENANT_A)).student_fees || [];
    expect(afterRollbackBills.find((b) => b.id === "sf-meta-fail")?.due_amount).toBe(500);

    // Same rollback guarantee on cashierPayment / finance_collect_fee failure
    state.failNextCollectFeeRpc = "হিসাবকাল লক করা আছে।";
    const payRes: any = await cashierPayment({
      student_id: "stu-1",
      total_amount: 500,
      payment_method: "Cash",
      payment_date: "2026-12-15",
      allocations: [
        {
          student_fee_id: "sf-meta-fail",
          fee_type_id: "ft_monthly",
          fee_type_name: "মাসিক বেতন",
          billing_period: "2026-12",
          allocated_amount: 500,
          discount_applied: 0,
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড",
        },
      ],
    } as any);
    expect(payRes.error).toBeTruthy();
    expect(t.student_fees.some((b) => b.id === "sf-meta-fail")).toBe(false);
    const afterPayFailBills = (await getFeeMetadata(TENANT_A)).student_fees || [];
    expect(afterPayFailBills.find((b) => b.id === "sf-meta-fail")?.due_amount).toBe(500);
  });

  it("edits and deletes a metadata-sourced fee_structure on a mixed tenant without stale resurrection", async () => {
    const t = getTenant(TENANT_A);
    t.fee_structures = [makeStructure({ id: "fs-rel-1", name: "রিলেশনাল কাঠামো" })];
    t.meta = {
      fee_structures: [makeStructure({ id: "fs-meta-1", name: "মেটা কাঠামো" })],
    };

    const before = (await getFeeMetadata(TENANT_A)).fee_structures || [];
    expect(before.map((s) => s.id).sort()).toEqual(["fs-meta-1", "fs-rel-1"]);

    // Edit metadata structure
    const edited = before.map((s) =>
      s.id === "fs-meta-1" ? { ...s, name: "হালনাগাদ কাঠামো" } : s,
    );
    await saveFeeMetadata(TENANT_A, "fee_structures", before, edited);
    const afterEdit = (await getFeeMetadata(TENANT_A)).fee_structures || [];
    expect(afterEdit.find((s) => s.id === "fs-meta-1")?.name).toBe("হালনাগাদ কাঠামো");

    // Delete that structure — must not resurrect from metadata
    await saveFeeMetadata(
      TENANT_A,
      "fee_structures",
      afterEdit,
      afterEdit.filter((s) => s.id !== "fs-meta-1"),
    );
    const afterDel = (await getFeeMetadata(TENANT_A)).fee_structures || [];
    expect(afterDel.map((s) => s.id)).toEqual(["fs-rel-1"]);
  });
});

// ---------------------------------------------------------------------------
// 4. Anomaly check MISSING_STUDENT_INVOICE (merged list, no future period, Lillah/Free excluded)
// ---------------------------------------------------------------------------

describe("FOLLOWUP140 — MISSING_STUDENT_INVOICE period & Lillah/Free filtering", () => {
  it("picks current or latest past billing period and ignores future periods like 2027-02", () => {
    expect(
      resolveLatestEligibleBillingPeriod(["2027-02", "2026-12", "2026-11"], "2026-12-15"),
    ).toBe("2026-12");

    expect(
      resolveLatestEligibleBillingPeriod(
        ["2027-02", "নভেম্বর (November) 2026", "2026-10"],
        "2026-12-15",
      ),
    ).toBe("2026-11");

    // If ONLY future periods exist, return empty string so no false missing-invoice alert fires
    expect(
      resolveLatestEligibleBillingPeriod(["2027-02", "ফেব্রুয়ারি ২০২৭", "2027-01"], "2026-12-15"),
    ).toBe("");
  });

  it("exempts Lillah, Free, Scholarship, and approved 100%-waived students while keeping regular paying students", () => {
    expect(isStudentExemptFromMonthlyInvoice({}, { boarding_type: "লিল্লাহ" })).toBe(true);
    expect(isStudentExemptFromMonthlyInvoice({}, { boarding_type: "Lillah Boarding" })).toBe(true);
    expect(isStudentExemptFromMonthlyInvoice({}, { is_free: true })).toBe(true);
    expect(isStudentExemptFromMonthlyInvoice({}, { free_student: true })).toBe(true);
    expect(isStudentExemptFromMonthlyInvoice({}, { student_status: "SCHOLARSHIP" })).toBe(true);
    expect(isStudentExemptFromMonthlyInvoice({}, { fee_category: "FREE" })).toBe(true);
    expect(
      isStudentExemptFromMonthlyInvoice({}, { boarding_type: "পেইং" }, [
        { status: "APPROVED", fee_type_id: null, discount_type: "FULL_WAIVER", value: 100 },
      ]),
    ).toBe(true);
    expect(
      isStudentExemptFromMonthlyInvoice({}, { boarding_type: "পেইং" }, [
        { status: "APPROVED", fee_type_id: null, discount_type: "PERCENTAGE", value: 100 },
      ]),
    ).toBe(true);

    // Regular paying students or partial/pending discounts are NOT exempt
    expect(isStudentExemptFromMonthlyInvoice({}, { boarding_type: "পেইং" })).toBe(false);
    expect(
      isStudentExemptFromMonthlyInvoice({}, { boarding_type: "হাফ পেইং" }, [
        { status: "APPROVED", fee_type_id: null, discount_type: "PERCENTAGE", value: 50 },
      ]),
    ).toBe(false);
    expect(
      isStudentExemptFromMonthlyInvoice({}, { boarding_type: "পেইং" }, [
        { status: "PENDING", fee_type_id: null, discount_type: "FULL_WAIVER", value: 100 },
      ]),
    ).toBe(false);
  });

  it("runFinancialAnomalyScan reads merged bills, ignores future 2027-02 period, and excludes Lillah/Free/Waived students", async () => {
    const t = getTenant(TENANT_A);

    t.students = [
      { id: "stu-rel", first_name: "রিলেশনাল", last_name: "ছাত্র", class_name: "হিফজ" },
      { id: "stu-meta", first_name: "মেটা", last_name: "ছাত্র", class_name: "হিফজ" },
      { id: "stu-lillah", first_name: "লিল্লাহ", last_name: "ছাত্র", class_name: "হিফজ" },
      { id: "stu-free", first_name: "ফ্রি", last_name: "ছাত্র", class_name: "হিফজ" },
      { id: "stu-waived", first_name: "মওকুফ", last_name: "ছাত্র", class_name: "হিফজ" },
      { id: "stu-unbilled", first_name: "বাকি", last_name: "ছাত্র", class_name: "হিফজ" },
    ];

    // Relational has a FUTURE 2027-02 bill (first!) + current 2026-12 bill for stu-rel
    t.student_fees = [
      makeBill({ id: "sf-future", student_id: "stu-rel", billing_period: "2027-02", paid_amount: 500, payable_amount: 500, due_amount: 0, status: "PAID" }),
      makeBill({ id: "sf-rel-dec", student_id: "stu-rel", billing_period: "2026-12", paid_amount: 500, payable_amount: 500, due_amount: 0, status: "PAID" }),
    ];

    // Metadata has 2026-12 bill for stu-meta (in Bengali-English label format!) + profiles + waiver
    t.meta = {
      student_fees: [
        makeBill({
          id: "sf-meta-dec",
          student_id: "stu-meta",
          billing_period: "ডিসেম্বর (December) 2026",
          base_amount: 500,
          payable_amount: 500,
          due_amount: 500,
          status: "UNPAID",
        }),
      ],
      student_profiles: {
        "stu-rel": { boarding_type: "পেইং", monthly_fee: 500 },
        "stu-meta": { boarding_type: "পেইং", monthly_fee: 500 },
        "stu-lillah": { boarding_type: "লিল্লাহ" },
        "stu-free": { is_free: true },
        "stu-waived": { boarding_type: "পেইং", monthly_fee: 500 },
        "stu-unbilled": { boarding_type: "পেইং", monthly_fee: 500 },
      },
      discounts: [
        {
          id: "disc-1",
          student_id: "stu-waived",
          status: "APPROVED",
          fee_type_id: null,
          discount_type: "FULL_WAIVER",
          value: 100,
        },
      ],
    };

    const scan = await runFinancialAnomalyScan(TENANT_A);
    const missingAnoms = scan.anomalies.filter(
      (a) => a.anomaly_type === "MISSING_STUDENT_INVOICE",
    );

    expect(missingAnoms).toHaveLength(1);
    const anom = missingAnoms[0];
    // Period MUST be current 2026-12, NOT future 2027-02!
    expect(anom.entity_id).toBe("2026-12");
    expect((anom.metadata as any)?.billingPeriod).toBe("2026-12");
    // Only stu-unbilled is flagged; stu-meta (from metadata), stu-lillah, stu-free, stu-waived are NOT flagged
    expect((anom.metadata as any)?.missingCount).toBe(1);
    expect((anom.metadata as any)?.totalActiveStudents).toBe(3); // stu-rel, stu-meta, stu-unbilled
    expect(((anom.metadata as any)?.missingStudents || []).map((s: any) => s.id)).toEqual([
      "stu-unbilled",
    ]);
  });
});
