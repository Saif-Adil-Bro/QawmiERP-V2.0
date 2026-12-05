import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockCreateAdminClient, requestCacheScope } = vi.hoisted(() => ({
  mockCreateAdminClient: vi.fn(),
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
        if (fnMap.has(key)) {
          return fnMap.get(key);
        }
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
}));

interface MockTenantRow {
  id: string;
  metadata: Record<string, any> | null;
  registration_no: string | null;
  security_metadata: Record<string, any> | null;
  meta_revision: number;
  security_revision: number;
}

function createRevisionMockDb(
  rows: Map<string, MockTenantRow>,
  opts?: {
    missingRevisionColumns?: boolean;
    delayMs?: number;
  }
) {
  const counters = {
    probeQueries: 0,
    metaBlobQueries: 0,
    securityBlobQueries: 0,
    totalSelects: 0,
    updates: 0,
  };

  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const adminDb = {
    from: vi.fn((table: string) => {
      if (table !== "madrasas") {
        throw new Error(`Unexpected table in test mock: ${table}`);
      }
      return {
        select: (cols: string) => ({
          eq: (_col: string, id: string) => {
            const exec = async () => {
              if (opts?.delayMs) await delay(opts.delayMs);
              counters.totalSelects++;
              const selectsRevision =
                cols.includes("meta_revision") || cols.includes("security_revision");
              const isProbeOnly =
                cols.includes("meta_revision") &&
                cols.includes("security_revision") &&
                !cols.includes("metadata") &&
                !cols.includes("security_metadata") &&
                !cols.includes("registration_no");

              if (isProbeOnly) {
                counters.probeQueries++;
              } else if (cols.includes("security_metadata")) {
                counters.securityBlobQueries++;
              } else {
                counters.metaBlobQueries++;
              }

              if (opts?.missingRevisionColumns && selectsRevision) {
                return {
                  data: null,
                  error: {
                    code: "42703",
                    message: "column madrasas.meta_revision does not exist",
                  },
                };
              }

              const row = rows.get(id);
              if (!row) return { data: null, error: null };

              if (isProbeOnly) {
                return {
                  data: {
                    id: row.id,
                    meta_revision: row.meta_revision,
                    security_revision: row.security_revision,
                  },
                  error: null,
                };
              }

              return {
                data: {
                  id: row.id,
                  metadata: row.metadata ? structuredClone(row.metadata) : null,
                  registration_no: row.registration_no,
                  security_metadata: row.security_metadata
                    ? structuredClone(row.security_metadata)
                    : null,
                  ...(opts?.missingRevisionColumns
                    ? {}
                    : {
                        meta_revision: row.meta_revision,
                        security_revision: row.security_revision,
                      }),
                },
                error: null,
              };
            };
            return {
              maybeSingle: exec,
              single: exec,
            };
          },
        }),
        update: (payload: Record<string, any>) => ({
          eq: (_col: string, id: string) => {
            const applyUpdate = () => {
              counters.updates++;
              const row = rows.get(id);
              if (row) {
                if ("metadata" in payload) {
                  row.metadata = structuredClone(payload.metadata);
                  row.meta_revision += 1;
                }
                if ("registration_no" in payload) {
                  row.registration_no = payload.registration_no;
                  row.meta_revision += 1;
                }
                if ("security_metadata" in payload) {
                  row.security_metadata = structuredClone(payload.security_metadata);
                  row.security_revision += 1;
                }
              }
            };
            return {
              select: () => ({
                maybeSingle: async () => {
                  applyUpdate();
                  return { data: { id }, error: null };
                },
              }),
              then: (resolveFn: any, rejectFn?: any) => {
                applyUpdate();
                return Promise.resolve({ error: null }).then(resolveFn, rejectFn);
              },
            };
          },
        }),
      };
    }),
  };

  return { adminDb, counters };
}

function nextRequest(): void {
  requestCacheScope.store.clear();
}

describe("FOLLOWUP84 — Revision-checked cross-request server cache for tenant JSON stores", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.useRealTimers();
    requestCacheScope.store.clear();
    const { resetJsonStoreServerCacheForTests } = await import("@/lib/madrasa-store");
    resetJsonStoreServerCacheForTests();
  });

  it("1. Cache hit across sequential requests with unchanged revision fetches the blob ONCE and shares one probe for meta + security", async () => {
    const rows = new Map<string, MockTenantRow>([
      [
        "t-hit-1",
        {
          id: "t-hit-1",
          metadata: { id_prefix: "MUSE", sessions: [{ id: "s-1", name: "১৪৪৮ হিজরি" }] },
          registration_no: JSON.stringify({ receipt_counter: 42 }),
          security_metadata: {
            custom_roles: [{ id: "r-1", name: "হিসাবরক্ষক" }],
            step_up_policy: { requireForCriticalActions: true },
          },
          meta_revision: 5,
          security_revision: 2,
        },
      ],
    ]);

    const { adminDb, counters } = createRevisionMockDb(rows);
    mockCreateAdminClient.mockResolvedValue(adminDb);

    const { readJsonStore } = await import("@/lib/madrasa-store");
    const { getMadrasaMetadata } = await import("@/lib/sessions");

    // Request 1 (cold): fetches meta blob once and security blob once
    const meta1 = await getMadrasaMetadata("t-hit-1");
    const storeMeta1 = await readJsonStore("t-hit-1", "meta");
    const sec1 = await readJsonStore("t-hit-1", "security", true);

    expect(meta1.id_prefix).toBe("MUSE");
    expect(meta1.receipt_counter).toBe(42);
    expect(storeMeta1.id_prefix).toBe("MUSE");
    expect(sec1.step_up_policy.requireForCriticalActions).toBe(true);
    expect(counters.metaBlobQueries).toBe(1);
    expect(counters.securityBlobQueries).toBe(1);

    // Request 2 (warm, same revisions): runs ONE tiny probe for both meta + security, 0 blob queries!
    nextRequest();
    const sec2 = await readJsonStore("t-hit-1", "security", true);
    const meta2 = await getMadrasaMetadata("t-hit-1");
    const storeMeta2 = await readJsonStore("t-hit-1", "meta");

    expect(sec2.step_up_policy.requireForCriticalActions).toBe(true);
    expect(meta2.receipt_counter).toBe(42);
    expect(storeMeta2.id_prefix).toBe("MUSE");
    expect(counters.probeQueries).toBe(1);
    expect(counters.metaBlobQueries).toBe(1);
    expect(counters.securityBlobQueries).toBe(1);
  });

  it("2. Revision bump (e.g. external SQL/RPC write) causes the very next request to refetch and serve the new blob", async () => {
    const rows = new Map<string, MockTenantRow>([
      [
        "t-bump-1",
        {
          id: "t-bump-1",
          metadata: { id_prefix: "AHM" },
          registration_no: JSON.stringify({ receipt_counter: 10 }),
          security_metadata: { step_up_policy: { requireForCriticalActions: true } },
          meta_revision: 1,
          security_revision: 1,
        },
      ],
    ]);

    const { adminDb, counters } = createRevisionMockDb(rows);
    mockCreateAdminClient.mockResolvedValue(adminDb);

    const { readJsonStore } = await import("@/lib/madrasa-store");
    const { getMadrasaMetadata } = await import("@/lib/sessions");

    // Request 1: warm the server cache
    expect((await getMadrasaMetadata("t-bump-1")).receipt_counter).toBe(10);
    expect((await readJsonStore("t-bump-1", "security", true)).step_up_policy.requireForCriticalActions).toBe(true);
    expect(counters.metaBlobQueries).toBe(1);
    expect(counters.securityBlobQueries).toBe(1);

    // Simulate direct manual SQL update in Supabase SQL Editor (trigger bumps meta_revision only)
    const row = rows.get("t-bump-1")!;
    row.registration_no = JSON.stringify({ receipt_counter: 11 });
    row.meta_revision = 2;

    // Request 2: probe sees meta_revision=2 !== 1 (refetches meta), security_revision=1 === 1 (cache hit!)
    nextRequest();
    const metaAfter = await getMadrasaMetadata("t-bump-1");
    const secAfter = await readJsonStore("t-bump-1", "security", true);

    expect(metaAfter.receipt_counter).toBe(11);
    expect(secAfter.step_up_policy.requireForCriticalActions).toBe(true);
    expect(counters.probeQueries).toBe(1);
    expect(counters.metaBlobQueries).toBe(2);
    expect(counters.securityBlobQueries).toBe(1);
  });

  it("3. Own writes (writeJsonStore / saveMadrasaMetadata) invalidate server cache so the very next request honours the write immediately (Step-Up toggle parity)", async () => {
    const rows = new Map<string, MockTenantRow>([
      [
        "t-write-1",
        {
          id: "t-write-1",
          metadata: { id_prefix: "MUSE" },
          registration_no: JSON.stringify({ sessions: ["s-1"] }),
          security_metadata: { step_up_policy: { requireForCriticalActions: true } },
          meta_revision: 3,
          security_revision: 7,
        },
      ],
    ]);

    const { adminDb, counters } = createRevisionMockDb(rows);
    mockCreateAdminClient.mockResolvedValue(adminDb);

    const { readJsonStore, writeJsonStore, mergeJsonStore } = await import("@/lib/madrasa-store");
    const { getMadrasaMetadata, saveMadrasaMetadata } = await import("@/lib/sessions");

    // Warm both stores
    expect((await readJsonStore("t-write-1", "security", true)).step_up_policy.requireForCriticalActions).toBe(true);
    expect((await getMadrasaMetadata("t-write-1")).sessions).toEqual(["s-1"]);

    // Request 2: turn Step-Up OFF via mergeJsonStore (which reads UNCACHED then writes)
    nextRequest();
    const merged = await mergeJsonStore("t-write-1", "security", (cur) => ({
      ...cur,
      step_up_policy: { requireForCriticalActions: false },
    }));
    expect(merged?.step_up_policy.requireForCriticalActions).toBe(false);
    // mergeJsonStore MUST have read uncached from DB (not cache hit)
    expect(counters.securityBlobQueries).toBe(2);

    // Request 3: very next guarded action immediately sees OFF
    nextRequest();
    const secNext = await readJsonStore("t-write-1", "security", true);
    expect(secNext.step_up_policy.requireForCriticalActions).toBe(false);
    expect(counters.securityBlobQueries).toBe(3);

    // Save meta via saveMadrasaMetadata -> invalidates server cache for meta
    nextRequest();
    await saveMadrasaMetadata("t-write-1", { sessions: ["s-1", "s-2"] as any });
    // Within same request, write-through request cache returns updated value immediately
    expect((await getMadrasaMetadata("t-write-1")).sessions).toEqual(["s-1", "s-2"]);

    // Next request refetches fresh meta from DB
    nextRequest();
    expect((await getMadrasaMetadata("t-write-1")).sessions).toEqual(["s-1", "s-2"]);
    expect(counters.metaBlobQueries).toBe(2);

    // Direct writeJsonStore("meta") also invalidates
    nextRequest();
    await writeJsonStore("t-write-1", "meta", { id_prefix: "MUSE2" });
    nextRequest();
    expect((await readJsonStore("t-write-1", "meta")).id_prefix).toBe("MUSE2");
  });

  it("4. Probe failure (missing revision columns — migration not applied yet) disables the server cache cleanly and falls through to DB every time with identical results", async () => {
    const rows = new Map<string, MockTenantRow>([
      [
        "t-nomig-1",
        {
          id: "t-nomig-1",
          metadata: { id_prefix: "LEGACY" },
          registration_no: JSON.stringify({ receipt_counter: 99 }),
          security_metadata: { custom_roles: [{ id: "r-legacy" }] },
          meta_revision: 0,
          security_revision: 0,
        },
      ],
    ]);

    const { adminDb, counters } = createRevisionMockDb(rows, {
      missingRevisionColumns: true,
    });
    mockCreateAdminClient.mockResolvedValue(adminDb);

    const { readJsonStore } = await import("@/lib/madrasa-store");
    const { getMadrasaMetadata } = await import("@/lib/sessions");

    // Request 1: detects missing columns on first query, disables cache, falls back seamlessly
    const meta1 = await getMadrasaMetadata("t-nomig-1");
    const sec1 = await readJsonStore("t-nomig-1", "security", true);
    expect(meta1.id_prefix).toBe("LEGACY");
    expect(meta1.receipt_counter).toBe(99);
    expect(sec1.custom_roles).toEqual([{ id: "r-legacy" }]);

    // Request 2 & Request 3: cache stays disabled — every new request reads directly from DB, 0 probe queries!
    const beforeReq2Meta = counters.metaBlobQueries;
    const beforeReq2Sec = counters.securityBlobQueries;

    nextRequest();
    const meta2 = await getMadrasaMetadata("t-nomig-1");
    const sec2 = await readJsonStore("t-nomig-1", "security", true);
    expect(meta2.receipt_counter).toBe(99);
    expect(sec2.custom_roles).toEqual([{ id: "r-legacy" }]);
    expect(counters.metaBlobQueries).toBe(beforeReq2Meta + 1);
    expect(counters.securityBlobQueries).toBe(beforeReq2Sec + 1);
    expect(counters.probeQueries).toBe(0);
  });

  it("5. Clone isolation, tenant isolation, 120s freshness backstop, >4MB size cap, 100-tenant LRU eviction, and in-flight burst deduplication", async () => {
    const rows = new Map<string, MockTenantRow>([
      [
        "tenant-A",
        {
          id: "tenant-A",
          metadata: { nested: { secret: "A-only" } },
          registration_no: null,
          security_metadata: { policy: "A-policy" },
          meta_revision: 1,
          security_revision: 1,
        },
      ],
      [
        "tenant-B",
        {
          id: "tenant-B",
          metadata: { nested: { secret: "B-only" } },
          registration_no: null,
          security_metadata: { policy: "B-policy" },
          meta_revision: 1,
          security_revision: 1,
        },
      ],
      [
        "tenant-huge",
        {
          id: "tenant-huge",
          metadata: { padding: "x".repeat(4_500_000) },
          registration_no: null,
          security_metadata: {},
          meta_revision: 1,
          security_revision: 1,
        },
      ],
    ]);

    const { adminDb, counters } = createRevisionMockDb(rows, { delayMs: 15 });
    mockCreateAdminClient.mockResolvedValue(adminDb);

    const { readJsonStore, SERVER_STORE_CACHE_MAX_AGE_MS } = await import("@/lib/madrasa-store");
    const { getMadrasaMetadata } = await import("@/lib/sessions");

    // In-flight burst deduplication: 5 simultaneous cold requests across separate request scopes -> 1 DB blob fetch
    const burst = await Promise.all(
      Array.from({ length: 5 }, () => {
        nextRequest();
        return readJsonStore("tenant-A", "meta");
      })
    );
    expect(counters.metaBlobQueries).toBe(1);
    expect(burst.every((b) => b.nested.secret === "A-only")).toBe(true);

    // Clone isolation: mutating a served object does NOT poison the cached blob
    burst[0].nested.secret = "MUTATED_BY_CALLER";
    nextRequest();
    const freshA = await getMadrasaMetadata("tenant-A");
    expect(freshA.nested.secret).toBe("A-only");

    // Tenant isolation: tenant-B never sees tenant-A's cached blob
    nextRequest();
    const freshB = await readJsonStore("tenant-B", "meta");
    expect(freshB.nested.secret).toBe("B-only");

    // >4MB blob is NOT cached — second request fetches again from DB
    const hugeBefore = counters.metaBlobQueries;
    nextRequest();
    const huge1 = await readJsonStore("tenant-huge", "meta");
    expect(huge1.padding.length).toBe(4_500_000);
    nextRequest();
    const huge2 = await readJsonStore("tenant-huge", "meta");
    expect(huge2.padding.length).toBe(4_500_000);
    expect(counters.metaBlobQueries).toBe(hugeBefore + 2);

    // 120s freshness backstop: even with identical revision, an entry older than 120s is refetched
    const nowSpy = vi.spyOn(Date, "now");
    const baseNow = Date.now();
    nowSpy.mockReturnValue(baseNow + SERVER_STORE_CACHE_MAX_AGE_MS + 1000);
    const metaBeforeExpire = counters.metaBlobQueries;
    nextRequest();
    const afterBackstop = await readJsonStore("tenant-A", "meta");
    expect(afterBackstop.nested.secret).toBe("A-only");
    expect(counters.metaBlobQueries).toBe(metaBeforeExpire + 1);
    nowSpy.mockRestore();
  });

  it("6. LRU cap evicts the least-recently-used tenant once more than 100 tenants are cached", async () => {
    const rows = new Map<string, MockTenantRow>();
    for (let i = 0; i < 102; i++) {
      rows.set(`lru-${i}`, {
        id: `lru-${i}`,
        metadata: { idx: i },
        registration_no: null,
        security_metadata: {},
        meta_revision: 1,
        security_revision: 1,
      });
    }

    const { adminDb, counters } = createRevisionMockDb(rows);
    mockCreateAdminClient.mockResolvedValue(adminDb);

    const { readJsonStore } = await import("@/lib/madrasa-store");

    // Populate 101 tenants (lru-0..lru-100) -> lru-0 is evicted by LRU cap (100)
    for (let i = 0; i <= 100; i++) {
      nextRequest();
      const res = await readJsonStore(`lru-${i}`, "meta");
      expect(res.idx).toBe(i);
    }
    expect(counters.metaBlobQueries).toBe(101);

    // lru-100 is still cached -> 0 new blob fetches
    nextRequest();
    await readJsonStore("lru-100", "meta");
    expect(counters.metaBlobQueries).toBe(101);

    // lru-0 was evicted -> refetches from DB (+1 blob fetch)
    nextRequest();
    const reRead0 = await readJsonStore("lru-0", "meta");
    expect(reRead0.idx).toBe(0);
    expect(counters.metaBlobQueries).toBe(102);
  });

  it("7. SQL migration is idempotent, 42501-safe, non-destructive, covers all writers, and matches supabase_fix_account_model_migration.sql", () => {
    const root = process.cwd();
    const standaloneSql = readFileSync(
      resolve(root, "supabase_store_revision_cache_migration.sql"),
      "utf8"
    );
    const foldedSql = readFileSync(
      resolve(root, "supabase_fix_account_model_migration.sql"),
      "utf8"
    );

    // Transaction wrapper & no destructive DDL/DML
    expect(standaloneSql).toMatch(/^--[\s\S]*?\nBEGIN;/);
    expect(standaloneSql.trimEnd()).toMatch(/COMMIT;$/);
    expect(standaloneSql).not.toMatch(/\b(DROP\s+TABLE|DROP\s+FUNCTION|TRUNCATE|DELETE\s+FROM)\b/i);

    // Additive revision columns
    expect(standaloneSql).toContain("ADD COLUMN IF NOT EXISTS meta_revision bigint NOT NULL DEFAULT 0");
    expect(standaloneSql).toContain("ADD COLUMN IF NOT EXISTS security_revision bigint NOT NULL DEFAULT 0");

    // Trigger function uses SET search_path = '' ONLY (42501 safe) and revokes public/anon/authenticated
    expect(standaloneSql).toContain("CREATE OR REPLACE FUNCTION public.madrasas_bump_store_revision()");
    expect(standaloneSql).toMatch(/SET search_path\s*=\s*''/);
    expect(standaloneSql).not.toContain("qawmi.registry_write");
    expect(standaloneSql).toContain(
      "REVOKE ALL ON FUNCTION public.madrasas_bump_store_revision() FROM PUBLIC, anon, authenticated;"
    );

    // Both BEFORE UPDATE triggers fire for ANY writer (metadata, registration_no, security_metadata)
    expect(standaloneSql).toContain("BEFORE UPDATE OF metadata, registration_no ON public.madrasas");
    expect(standaloneSql).toContain("BEFORE UPDATE OF security_metadata ON public.madrasas");
    expect(standaloneSql).toContain("EXECUTE FUNCTION public.madrasas_bump_store_revision('meta');");
    expect(standaloneSql).toContain("EXECUTE FUNCTION public.madrasas_bump_store_revision('security');");

    // Folded block in supabase_fix_account_model_migration.sql is byte-for-byte identical
    const coreDdlMatch = standaloneSql.match(
      /ALTER TABLE public\.madrasas[\s\S]*?EXECUTE FUNCTION public\.madrasas_bump_store_revision\('security'\);/
    );
    expect(coreDdlMatch).not.toBeNull();
    expect(foldedSql).toContain(coreDdlMatch![0]);
  });
});
