import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockCreateAdminClient,
  mockCreateClient,
  mockGetAuthUser,
  requestCacheScope,
} = vi.hoisted(() => ({
  mockCreateAdminClient: vi.fn(),
  mockCreateClient: vi.fn(),
  mockGetAuthUser: vi.fn(),
  requestCacheScope: {
    store: new Map<Function, Map<string, any>>(),
  },
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    cache: <T extends (...args: any[]) => any>(fn: T): T => {
      return ((...args: any[]) => {
        let fnMap = requestCacheScope.store.get(fn);
        if (!fnMap) {
          fnMap = new Map<string, any>();
          requestCacheScope.store.set(fn, fnMap);
        }
        const key = JSON.stringify(args);
        if (fnMap.has(key)) return fnMap.get(key);
        const val = fn(...args);
        fnMap.set(key, val);
        return val;
      }) as T;
    },
  };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mockCreateAdminClient,
}));

vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: mockCreateAdminClient,
  createClient: mockCreateClient,
  getAuthUser: mockGetAuthUser,
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: async () => "tenant-a",
}));

vi.mock("@/lib/permissions-server", () => ({
  requirePermission: async () => ({
    allowed: true,
    context: { role: "accountant", profile: { fullName: "হিসাবরক্ষক" } },
  }),
}));

vi.mock("@/lib/lock-guards", () => ({
  assertAccountingPeriodUnlocked: async () => ({ locked: false }),
}));

vi.mock("@/lib/approval-workflow", () => ({
  submitWorkflowHookApproval: async () => ({ matched: false }),
}));

vi.mock("@/lib/audit-log", () => ({
  isMissingTableError: (err: any) =>
    ["42P01", "PGRST205"].includes(String(err?.code || "")),
  logAuditEvent: async () => ({ success: true, storage: "sql" }),
}));

vi.mock("@/lib/finance/double-entry-server", () => ({
  postGlForFeePayment: async () => ({ ok: true, entryId: "gl-f142-1" }),
}));

vi.mock("@/lib/webhooks/dispatcher", () => ({
  dispatchWebhookEvent: async () => {},
}));

vi.mock("next/cache", () => ({
  revalidatePath: () => {},
}));

vi.mock("next/server", () => ({
  after: (fn: any) => {
    void fn();
  },
}));

const PROTECTED_FINANCE_KEYS = new Set([
  "accounting_periods",
  "payments",
  "student_fees",
  "fee_types",
  "fee_structures",
  "discounts",
  "mahfils",
  "custom_funds",
  "life_member_donors",
  "donor_subscription_payments",
  "donation_box_logs",
  "donation_boxes",
  "qurbani_leather_records",
  "leather_batches",
  "online_donations",
]);

interface MockRow {
  id: string;
  metadata: Record<string, any>;
  registration_no: string | null;
  security_metadata: Record<string, any>;
  meta_revision: number;
  security_revision: number;
  finance_source_revision: number;
}

function createMetadataStoreMockDb(
  rows: Map<string, MockRow>,
  opts?: {
    rpcAvailable?: boolean;
    rpcDelayMs?: number;
    updateDelayMs?: number;
    enforceFinanceGuard?: boolean;
  },
) {
  const rpcCalls: Array<{ fn: string; args: Record<string, any> }> = [];
  const updateCalls: Array<{
    id: string;
    payload: Record<string, any>;
    expectedMetaRev?: number;
    matched: boolean;
  }> = [];
  const fullBlobSelects: string[] = [];

  // Per-tenant FIFO queue simulating Postgres `SELECT ... FOR UPDATE` row locking
  const rowLocks = new Map<string, Promise<void>>();
  const withRowLock = async <T,>(tenantId: string, fn: () => Promise<T>): Promise<T> => {
    const prev = rowLocks.get(tenantId) || Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((r) => {
      release = r;
    });
    const chained = prev.then(() => next);
    rowLocks.set(tenantId, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  };

  const effectiveMeta = (row: MockRow): Record<string, any> => {
    const base = { ...(row.metadata || {}) };
    if (row.registration_no && row.registration_no.trimStart().startsWith("{")) {
      return { ...base, ...JSON.parse(row.registration_no) };
    }
    if (row.registration_no) {
      return { ...base, reg_no: row.registration_no };
    }
    return base;
  };

  const checkFinanceGuard = (oldMeta: Record<string, any>, newMeta: Record<string, any>) => {
    if (!opts?.enforceFinanceGuard) return null;
    for (const key of PROTECTED_FINANCE_KEYS) {
      if (JSON.stringify(oldMeta[key] ?? null) !== JSON.stringify(newMeta[key] ?? null)) {
        return {
          code: "P0001",
          message: "সংগ্রহ খাতা বদলেছে। মূল হিসাব থেকে পরিবর্তন করুন।",
        };
      }
    }
    return null;
  };

  const db = {
    from: vi.fn((table: string) => {
      if (table !== "madrasas") {
        throw new Error(`Unexpected table: ${table}`);
      }
      return {
        select: (cols: string) => ({
          eq: (_col: string, id: string) => {
            const exec = async () => {
              const row = rows.get(id);
              if (!row) return { data: null, error: null };
              const isProbe =
                cols.includes("meta_revision") &&
                !cols.includes("registration_no") &&
                !cols.includes("metadata");
              if (isProbe) {
                return {
                  data: {
                    id: row.id,
                    meta_revision: row.meta_revision,
                    security_revision: row.security_revision,
                  },
                  error: null,
                };
              }
              if (cols.includes("registration_no")) {
                fullBlobSelects.push(id);
              }
              return {
                data: {
                  id: row.id,
                  metadata: structuredClone(row.metadata),
                  registration_no: row.registration_no,
                  security_metadata: structuredClone(row.security_metadata),
                  meta_revision: row.meta_revision,
                  security_revision: row.security_revision,
                },
                error: null,
              };
            };
            return { maybeSingle: exec, single: exec };
          },
        }),
        update: (payload: Record<string, any>) => {
          const filters: Record<string, any> = {};
          const uBuilder: any = {
            eq: (col: string, val: any) => {
              filters[col] = val;
              return uBuilder;
            },
            select: () => uBuilder,
            maybeSingle: async () => runUpdate(true),
            then: (res: any, rej: any) => runUpdate(false).then(res, rej),
          };
          const runUpdate = async (wantRow: boolean) => {
            if (opts?.updateDelayMs) {
              await new Promise((r) => setTimeout(r, opts.updateDelayMs));
            }
            const id = filters.id;
            const row = rows.get(id);
            if (!row) {
              updateCalls.push({ id, payload, expectedMetaRev: filters.meta_revision, matched: false });
              return { data: null, error: null };
            }
            if (
              "meta_revision" in filters &&
              filters.meta_revision !== row.meta_revision
            ) {
              updateCalls.push({
                id,
                payload,
                expectedMetaRev: filters.meta_revision,
                matched: false,
              });
              return { data: null, error: null };
            }
            const prevMeta = effectiveMeta(row);
            const nextRow: MockRow = {
              ...row,
              metadata: "metadata" in payload ? structuredClone(payload.metadata) : row.metadata,
              registration_no:
                "registration_no" in payload ? payload.registration_no : row.registration_no,
            };
            const guardErr = checkFinanceGuard(prevMeta, effectiveMeta(nextRow));
            if (guardErr) {
              return { data: null, error: guardErr };
            }
            if ("metadata" in payload) {
              row.metadata = nextRow.metadata;
            }
            if ("registration_no" in payload) {
              row.registration_no = nextRow.registration_no;
            }
            row.meta_revision += 1;
            updateCalls.push({
              id,
              payload,
              expectedMetaRev: filters.meta_revision,
              matched: true,
            });
            return { data: wantRow ? { id } : null, error: null };
          };
          return uBuilder;
        },
      };
    }),
    rpc: vi.fn(async (fn: string, args: Record<string, any>) => {
      rpcCalls.push({ fn, args: structuredClone(args) });
      if (fn !== "patch_madrasa_metadata") {
        return { data: null, error: { code: "PGRST202", message: `Unknown RPC ${fn}` } };
      }
      if (opts?.rpcAvailable === false) {
        return {
          data: null,
          error: {
            code: "PGRST202",
            message: "Could not find the function public.patch_madrasa_metadata",
          },
        };
      }
      const tenantId = String(args.p_tenant);
      return withRowLock(tenantId, async () => {
        if (opts?.rpcDelayMs) {
          await new Promise((r) => setTimeout(r, opts.rpcDelayMs));
        }
        const row = rows.get(tenantId);
        if (!row) {
          return { data: null, error: { code: "P0002", message: "No row found" } };
        }
        const prevRev = row.meta_revision;
        const oldMeta = effectiveMeta(row);
        const nextMeta: Record<string, any> = {
          ...oldMeta,
          ...(args.p_patch || {}),
        };
        const deleteKeys: string[] = Array.isArray(args.p_delete_keys)
          ? args.p_delete_keys
          : [];
        for (const k of deleteKeys) {
          delete nextMeta[k];
        }
        const guardErr = checkFinanceGuard(oldMeta, nextMeta);
        if (guardErr) {
          return { data: null, error: guardErr };
        }
        row.registration_no = JSON.stringify(nextMeta);
        for (const k of deleteKeys) {
          delete row.metadata[k];
        }
        row.meta_revision += 1;
        return {
          data: {
            ok: true,
            noop: false,
            prev_revision: prevRev,
            next_revision: row.meta_revision,
          },
          error: null,
        };
      });
    }),
  };

  return { db, rpcCalls, updateCalls, fullBlobSelects, effectiveMeta };
}

function nextRequest() {
  requestCacheScope.store.clear();
}

describe("FOLLOWUP142 — Partial/merge metadata write & targeted fee collection", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    requestCacheScope.store.clear();
    const { resetJsonStoreServerCacheForTests } = await import("@/lib/madrasa-store");
    resetJsonStoreServerCacheForTests();
    mockGetAuthUser.mockResolvedValue({
      id: "user-acc-1",
      email: "acc@madrasa.test",
      user_metadata: { role: "accountant" },
    });
  });

  it("1. Partial save sends ONLY changed keys via patch_madrasa_metadata, preserves untouched keys, and removes only explicit deleteKeys", async () => {
    const rows = new Map<string, MockRow>([
      [
        "tenant-a",
        {
          id: "tenant-a",
          metadata: { legacy_key: "to-delete", dedicated_keep: "survives" },
          registration_no: JSON.stringify({
            id_prefix: "MUSE",
            sessions: [{ id: "s1", name: "১৪৪৭" }],
            payments: [{ id: "p1", total_amount_received: 5000 }],
            student_profiles: { stu1: { first_name: "আহমদ" } },
            dashboard_widgets: [{ id: "w1", visible: true }],
            legacy_key: "to-delete",
          }),
          security_metadata: {},
          meta_revision: 5,
          security_revision: 1,
          finance_source_revision: 3,
        },
      ],
    ]);

    const mock = createMetadataStoreMockDb(rows, {
      rpcAvailable: true,
      enforceFinanceGuard: true,
    });
    mockCreateAdminClient.mockResolvedValue(mock.db);

    const {
      getMadrasaMetadata,
      saveMadrasaMetadata,
      patchMadrasaMetadata,
    } = await import("@/lib/sessions");

    // (a) Direct partial save without prior read: sends ONLY `sms_gateway`, 0 full-blob UPDATEs!
    const okDirect = await patchMadrasaMetadata("tenant-a", {
      sms_gateway: { provider: "custom", senderId: "MUSE" },
    });
    expect(okDirect).toBe(true);
    expect(mock.updateCalls).toHaveLength(0);
    expect(mock.rpcCalls).toHaveLength(1);
    expect(mock.rpcCalls[0].args).toEqual({
      p_tenant: "tenant-a",
      p_patch: { sms_gateway: { provider: "custom", senderId: "MUSE" } },
      p_delete_keys: [],
    });

    // (b) Standard caller read-mutate-save: only the mutated key is sent, NOT payments/sessions/student_profiles!
    nextRequest();
    const meta = await getMadrasaMetadata("tenant-a");
    expect(meta.sms_gateway.senderId).toBe("MUSE");
    expect(meta.payments).toHaveLength(1);
    expect(meta.dedicated_keep).toBe("survives");

    meta.dashboard_widgets = [{ id: "w1", visible: false }];
    const okMutate = await saveMadrasaMetadata("tenant-a", meta, {
      deleteKeys: ["legacy_key"],
    });
    expect(okMutate).toBe(true);
    expect(mock.updateCalls).toHaveLength(0);
    expect(mock.rpcCalls).toHaveLength(2);
    expect(mock.rpcCalls[1].args).toEqual({
      p_tenant: "tenant-a",
      p_patch: { dashboard_widgets: [{ id: "w1", visible: false }] },
      p_delete_keys: ["legacy_key"],
    });

    // (c) Verify final persisted state: untouched keys survived, deleted key pruned from BOTH columns
    nextRequest();
    const finalMeta = await getMadrasaMetadata("tenant-a");
    expect(finalMeta.id_prefix).toBe("MUSE");
    expect(finalMeta.sessions).toEqual([{ id: "s1", name: "১৪৪৭" }]);
    expect(finalMeta.payments).toEqual([{ id: "p1", total_amount_received: 5000 }]);
    expect(finalMeta.student_profiles).toEqual({ stu1: { first_name: "আহমদ" } });
    expect(finalMeta.dedicated_keep).toBe("survives");
    expect(finalMeta.sms_gateway).toEqual({ provider: "custom", senderId: "MUSE" });
    expect(finalMeta.dashboard_widgets).toEqual([{ id: "w1", visible: false }]);
    expect("legacy_key" in finalMeta).toBe(false);
    expect("legacy_key" in rows.get("tenant-a")!.metadata).toBe(false);
    expect(rows.get("tenant-a")!.meta_revision).toBe(7);

    // (d) No-op save (nothing changed, no deleteKeys) skips DB write completely
    const callsBeforeNoop = mock.rpcCalls.length;
    const okNoop = await saveMadrasaMetadata("tenant-a", finalMeta);
    expect(okNoop).toBe(true);
    expect(mock.rpcCalls.length).toBe(callsBeforeNoop);
  });

  it("2. Concurrent small saves (via RPC AND via CAS fallback) never lose each other's keys", async () => {
    // --- Subtest A: RPC path (two concurrent callers reading same snapshot & mutating different keys) ---
    const rowsRpc = new Map<string, MockRow>([
      [
        "tenant-c1",
        {
          id: "tenant-c1",
          metadata: {},
          registration_no: JSON.stringify({
            sessions: [{ id: "s1" }],
            dashboard_widgets: [{ id: "w1", visible: true }],
            read_notification_ids: ["n1"],
          }),
          security_metadata: {},
          meta_revision: 10,
          security_revision: 1,
          finance_source_revision: 1,
        },
      ],
    ]);
    const mockRpc = createMetadataStoreMockDb(rowsRpc, {
      rpcAvailable: true,
      rpcDelayMs: 15,
    });
    mockCreateAdminClient.mockResolvedValue(mockRpc.db);

    const { getMadrasaMetadata, saveMadrasaMetadata } = await import("@/lib/sessions");

    // Both concurrent callers start from revision 10
    const [metaA, metaB] = await Promise.all([
      getMadrasaMetadata("tenant-c1"),
      getMadrasaMetadata("tenant-c1"),
    ]);
    metaA.dashboard_widgets = [{ id: "w1", visible: false }];
    metaB.read_notification_ids = ["n1", "n2"];

    // Fire both full-object saves concurrently (one mutated in place, one spread copy!)
    const [resA, resB] = await Promise.all([
      saveMadrasaMetadata("tenant-c1", metaA),
      saveMadrasaMetadata("tenant-c1", { ...metaB }),
    ]);
    expect(resA).toBe(true);
    expect(resB).toBe(true);

    // Both keys MUST survive in DB and on the very next read!
    nextRequest();
    const afterRpc = await getMadrasaMetadata("tenant-c1");
    expect(afterRpc.sessions).toEqual([{ id: "s1" }]);
    expect(afterRpc.dashboard_widgets).toEqual([{ id: "w1", visible: false }]);
    expect(afterRpc.read_notification_ids).toEqual(["n1", "n2"]);
    expect(rowsRpc.get("tenant-c1")!.meta_revision).toBe(12);

    // --- Subtest B: Fail-soft CAS fallback (SQL migration NOT applied yet -> PGRST202) ---
    const { resetJsonStoreServerCacheForTests } = await import("@/lib/madrasa-store");
    resetJsonStoreServerCacheForTests();
    nextRequest();

    const rowsCas = new Map<string, MockRow>([
      [
        "tenant-c2",
        {
          id: "tenant-c2",
          metadata: {},
          registration_no: JSON.stringify({
            sessions: [{ id: "s1" }],
            dashboard_widgets: [{ id: "w1", visible: true }],
            read_notification_ids: ["n1"],
          }),
          security_metadata: {},
          meta_revision: 20,
          security_revision: 1,
          finance_source_revision: 1,
        },
      ],
    ]);
    const mockCas = createMetadataStoreMockDb(rowsCas, {
      rpcAvailable: false,
      updateDelayMs: 15,
    });
    mockCreateAdminClient.mockResolvedValue(mockCas.db);

    const [casA, casB] = await Promise.all([
      getMadrasaMetadata("tenant-c2"),
      getMadrasaMetadata("tenant-c2"),
    ]);
    casA.dashboard_widgets = [{ id: "w1", visible: false }];
    casB.read_notification_ids = ["n1", "n99"];

    const [okCasA, okCasB] = await Promise.all([
      saveMadrasaMetadata("tenant-c2", casA),
      saveMadrasaMetadata("tenant-c2", casB),
    ]);
    expect(okCasA).toBe(true);
    expect(okCasB).toBe(true);

    // At least one update must have encountered a CAS mismatch and retried cleanly
    expect(mockCas.updateCalls.some((u) => u.matched === false)).toBe(true);

    nextRequest();
    const afterCas = await getMadrasaMetadata("tenant-c2");
    expect(afterCas.sessions).toEqual([{ id: "s1" }]);
    expect(afterCas.dashboard_widgets).toEqual([{ id: "w1", visible: false }]);
    expect(afterCas.read_notification_ids).toEqual(["n1", "n99"]);
    expect(rowsCas.get("tenant-c2")!.meta_revision).toBe(22);
  });

  it("3. Enforces tenant isolation, FOLLOWUP84 freshness under external concurrent writes, and finance_source_revision fail-closed guards", async () => {
    const rows = new Map<string, MockRow>([
      [
        "tenant-a",
        {
          id: "tenant-a",
          metadata: {},
          registration_no: JSON.stringify({
            id_prefix: "TEN-A",
            payments: [{ id: "p-orig", total_amount_received: 1000 }],
            sms_gateway: { senderId: "OLD-A" },
          }),
          security_metadata: {},
          meta_revision: 1,
          security_revision: 1,
          finance_source_revision: 4,
        },
      ],
      [
        "tenant-b",
        {
          id: "tenant-b",
          metadata: {},
          registration_no: JSON.stringify({
            id_prefix: "TEN-B",
            sms_gateway: { senderId: "ONLY-B" },
          }),
          security_metadata: {},
          meta_revision: 1,
          security_revision: 1,
          finance_source_revision: 1,
        },
      ],
    ]);

    const mock = createMetadataStoreMockDb(rows, {
      rpcAvailable: true,
      enforceFinanceGuard: true,
    });
    mockCreateAdminClient.mockResolvedValue(mock.db);

    const {
      getMadrasaMetadata,
      saveMadrasaMetadata,
      patchMadrasaMetadata,
    } = await import("@/lib/sessions");

    // Warm Tenant A cache at meta_revision = 1
    const metaA = await getMadrasaMetadata("tenant-a");
    expect(metaA.sms_gateway.senderId).toBe("OLD-A");

    // Simulate an external concurrent writer (e.g. finance RPC on another instance) bumping meta_revision 1 -> 2
    const rowA = rows.get("tenant-a")!;
    const ext = mock.effectiveMeta(rowA);
    ext.payments = [...ext.payments, { id: "p-concurrent", total_amount_received: 2000 }];
    rowA.registration_no = JSON.stringify(ext);
    rowA.meta_revision = 2;

    // Now this instance saves ONLY `sms_gateway` using its older `metaA`:
    // Because delta extraction omits untouched `payments`, finance_guard_source_revision PASSES!
    metaA.sms_gateway = { senderId: "NEW-A" };
    const saved = await saveMadrasaMetadata("tenant-a", metaA);
    expect(saved).toBe(true);

    // Because rpc prev_revision (2) !== cachedRevBefore (1), same-request cache MUST NOT serve stale payments!
    const freshSameReq = await getMadrasaMetadata("tenant-a");
    expect(freshSameReq.sms_gateway.senderId).toBe("NEW-A");
    expect(freshSameReq.payments).toHaveLength(2);

    // Tenant B is completely isolated and untouched
    nextRequest();
    const metaB = await getMadrasaMetadata("tenant-b");
    expect(metaB.id_prefix).toBe("TEN-B");
    expect(metaB.sms_gateway.senderId).toBe("ONLY-B");

    // Attempting to mutate protected finance key `payments` via patchMadrasaMetadata MUST fail closed
    // and NEVER fall back to a whole-blob UPDATE!
    const updatesBefore = mock.updateCalls.length;
    const blocked = await patchMadrasaMetadata("tenant-a", {
      payments: [{ id: "tampered", total_amount_received: 999999 }],
    });
    expect(blocked).toBe(false);
    expect(mock.updateCalls.length).toBe(updatesBefore);
    expect(mock.effectiveMeta(rows.get("tenant-a")!).payments).toHaveLength(2);
  });

  it("4. Fee collection save uses targeted single-student context while preserving exact receipt, ledger, and due results", async () => {
    const tenantId = "tenant-a";
    const relState = {
      fee_types: [
        {
          id: "ft_monthly",
          madrasa_id: tenantId,
          name: "মাসিক বেতন",
          code: "MON",
          category: "ACADEMIC",
          frequency: "MONTHLY",
          default_amount: 1000,
          is_active: true,
          is_system: true,
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড (General Fund)",
        },
      ],
      student_fees: [
        {
          id: "sf-target-1",
          madrasa_id: tenantId,
          session_id: "sess-1",
          student_id: "stu-target",
          student_name: "আব্দুল্লাহ",
          student_roll: "1",
          class_id: "cls-1",
          class_name: "হিফজ",
          fee_type_id: "ft_monthly",
          fee_type_name: "মাসিক বেতন",
          billing_period: "2026-12",
          due_date: "2026-12-10",
          base_amount: 1000,
          discount_amount: 0,
          fine_amount: 0,
          payable_amount: 1000,
          paid_amount: 0,
          due_amount: 1000,
          status: "UNPAID",
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড (General Fund)",
          created_at: "2026-12-01T00:00:00Z",
        },
        {
          id: "sf-other-student",
          madrasa_id: tenantId,
          session_id: "sess-1",
          student_id: "stu-other",
          student_name: "ওমর",
          student_roll: "2",
          class_id: "cls-1",
          class_name: "হিফজ",
          fee_type_id: "ft_monthly",
          fee_type_name: "মাসিক বেতন",
          billing_period: "2026-12",
          due_date: "2026-12-10",
          base_amount: 1000,
          discount_amount: 0,
          fine_amount: 0,
          payable_amount: 1000,
          paid_amount: 0,
          due_amount: 1000,
          status: "UNPAID",
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড (General Fund)",
          created_at: "2026-12-01T00:00:00Z",
        },
      ],
      fee_payments: [] as any[],
      fee_structures: [] as any[],
      fee_audit_logs: [] as any[],
      fee_discount_waivers: [] as any[],
      madrasa: {
        id: tenantId,
        metadata: {},
        registration_no: JSON.stringify({
          id_prefix: "MUSE",
          receipt_counter: 10,
          student_fees: [],
          payments: [],
        }),
        security_metadata: {},
        meta_revision: 3,
        security_revision: 1,
      },
    };

    const touchedTablesDuringCollect: string[] = [];
    let recordingCollect = false;

    const makeTable = (table: string) => {
      if (recordingCollect) touchedTablesDuringCollect.push(table);
      const filters: Record<string, any> = {};
      let rangeFrom: number | null = null;
      let rangeTo: number | null = null;
      const b: any = {
        select: () => b,
        eq: (c: string, v: any) => {
          filters[c] = v;
          return b;
        },
        in: (c: string, vs: any[]) => {
          filters[`in:${c}`] = new Set(vs);
          return b;
        },
        order: () => b,
        limit: (n: number) => {
          rangeFrom = 0;
          rangeTo = n - 1;
          return b;
        },
        range: (f: number, t: number) => {
          rangeFrom = f;
          rangeTo = t;
          return b;
        },
        maybeSingle: async () => {
          const r = await exec();
          return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: null };
        },
        single: async () => {
          const r = await exec();
          return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: null };
        },
        then: (res: any, rej: any) => exec().then(res, rej),
      };
      const exec = async () => {
        if (table === "madrasas") return { data: { ...relState.madrasa }, error: null };
        if (table === "students") {
          return {
            data: {
              id: "stu-target",
              first_name: "আব্দুল্লাহ",
              last_name: "",
              roll_number: "1",
              class_name: "হিফজ",
              classes: { id: "cls-1", name: "হিফজ" },
            },
            error: null,
          };
        }
        let rows: any[] = (relState as any)[table] || [];
        if (filters.student_id) rows = rows.filter((r) => r.student_id === filters.student_id);
        if (filters["in:id"]) rows = rows.filter((r) => filters["in:id"].has(r.id));
        if (rangeFrom !== null && rangeTo !== null) rows = rows.slice(rangeFrom, rangeTo + 1);
        return { data: rows, error: null };
      };
      return b;
    };

    const feeDb = {
      from: makeTable,
      rpc: vi.fn(async (fn: string, args: any) => {
        if (fn === "finance_collect_fee") {
          const receiptNo = "MR-2026-00011";
          const posted = {
            ...args.p,
            receipt_no: receiptNo,
            status: "COMPLETED",
            db_fee_id: "legacy-fee-11",
          };
          relState.fee_payments.push({
            ...posted,
            fee_payment_allocations: (args.p.allocations || []).map((a: any, idx: number) => ({
              id: `fpa-${idx + 1}`,
              payment_id: posted.id,
              ...a,
            })),
          });
          for (const a of args.p.allocations || []) {
            const bill = relState.student_fees.find((sf) => sf.id === a.student_fee_id);
            if (bill) {
              bill.paid_amount += Number(a.allocated_amount || 0);
              bill.due_amount = Math.max(0, bill.payable_amount - bill.paid_amount);
              bill.status = bill.due_amount === 0 ? "PAID" : "PARTIAL";
            }
          }
          return { data: posted, error: null };
        }
        return { data: null, error: null };
      }),
    };

    mockCreateAdminClient.mockResolvedValue(feeDb);
    mockCreateClient.mockResolvedValue(feeDb);

    const { cashierPayment } = await import("@/lib/finance/cashier");
    const { getFeeMetadata, getFeePaymentsForLedger } = await import("@/lib/fee-store");

    recordingCollect = true;
    const res: any = await cashierPayment({
      student_id: "stu-target",
      payment_date: "2026-12-16",
      payment_method: "Cash",
      total_amount: 1000,
      fee_allocations: [
        {
          student_fee_id: "sf-target-1",
          fee_type_id: "ft_monthly",
          fee_type_name: "মাসিক বেতন",
          billing_period: "2026-12",
          allocated_amount: 1000,
          discount_applied: 0,
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড (General Fund)",
        },
      ],
    });
    recordingCollect = false;

    // 1. Receipt is unchanged
    expect(res.error).toBeUndefined();
    expect(res.success).toBe(true);
    expect(res.receipt_no).toBe("MR-2026-00011");
    expect(res.payment.total_amount_received).toBe(1000);
    expect(res.payment.status).toBe("COMPLETED");

    // 2. Targeted collection did NOT scan unrelated full-tenant tables!
    expect(touchedTablesDuringCollect).not.toContain("fee_structures");
    expect(touchedTablesDuringCollect).not.toContain("fee_payments");
    expect(touchedTablesDuringCollect).not.toContain("fee_audit_logs");
    expect(touchedTablesDuringCollect).not.toContain("fee_discount_waivers");

    // 3. Ledger & due reflect exact updated state
    nextRequest();
    const ledger = await getFeePaymentsForLedger(tenantId);
    expect(ledger.payments).toHaveLength(1);
    expect(ledger.payments[0].receipt_no).toBe("MR-2026-00011");
    expect(ledger.payments[0].total_amount_received).toBe(1000);

    const fullAfter = await getFeeMetadata(tenantId);
    const paidBill = (fullAfter.student_fees || []).find((b) => b.id === "sf-target-1");
    const otherBill = (fullAfter.student_fees || []).find((b) => b.id === "sf-other-student");
    expect(paidBill?.status).toBe("PAID");
    expect(paidBill?.paid_amount).toBe(1000);
    expect(paidBill?.due_amount).toBe(0);
    expect(otherBill?.status).toBe("UNPAID");
    expect(otherBill?.due_amount).toBe(1000);
  });

  it("5. SQL migration supabase_followup142_metadata_patch_migration.sql is standalone, additive, 42501-safe, and leaves all existing DB functions untouched", () => {
    const sql = readFileSync(
      resolve(process.cwd(), "supabase_followup142_metadata_patch_migration.sql"),
      "utf8",
    );
    expect(sql).toMatch(/^--[\s\S]*?\nBEGIN;/);
    expect(sql.trimEnd()).toMatch(/COMMIT;$/);
    expect(sql).not.toMatch(/\b(DROP\s+TABLE|DROP\s+FUNCTION|TRUNCATE|DELETE\s+FROM)\b/i);
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.patch_madrasa_metadata(");
    expect(sql).toMatch(/SET search_path\s*=\s*''/);
    expect(sql).toContain("FOR UPDATE;");
    expect(sql).toContain("WHERE m.id = p_tenant");
    expect(sql).toContain(
      "REVOKE ALL ON FUNCTION public.patch_madrasa_metadata(uuid, jsonb, text[]) FROM PUBLIC, anon, authenticated;",
    );
    expect(sql).toContain(
      "GRANT EXECUTE ON FUNCTION public.patch_madrasa_metadata(uuid, jsonb, text[]) TO service_role;",
    );

    // Must NOT touch finance_source_revision or bypass round7_guard_registry
    const sqlNoComments = sql.replace(/--.*$/gm, "");
    expect(sqlNoComments).not.toContain("finance_source_revision");
    expect(sqlNoComments).not.toContain("qawmi.registry_write");

    // Must NOT redefine or patch any existing DB function
    const fnDefs = Array.from(
      sqlNoComments.matchAll(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+([a-zA-Z0-9_.]+)/gi),
    ).map((m) => m[1].toLowerCase());
    expect(fnDefs).toEqual(["public.patch_madrasa_metadata"]);
  });
});
