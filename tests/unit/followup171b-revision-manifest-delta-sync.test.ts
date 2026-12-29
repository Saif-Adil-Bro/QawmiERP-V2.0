import "fake-indexeddb/auto";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

import { getOfflineDb } from "@/lib/offlineDb";
import {
  clearOfflineAuthSession,
  ownerKey,
  reconcileOfflineTenantSession,
  saveOfflineAuthSession,
} from "@/lib/offline-auth";
import {
  computeDeltaUpdatedSince,
  DELTA_OVERLAP_MS,
  DELTA_SYNC_PILOT_ENTITIES,
  pullEntityFromServer,
} from "@/lib/syncManager";
import {
  decodeDeltaCursor,
  encodeDeltaCursor,
} from "@/lib/mobile-api";

const networkState = vi.hoisted(() => ({ connected: true }));
vi.mock("@capacitor/network", () => ({
  Network: { getStatus: async () => networkState },
}));
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: vi.fn(async () => ({ value: null })),
    set: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
  },
}));

const ROOT = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let seq = 0;

function installBrowserEnv() {
  const store = new Map<string, string>();
  const sessionStore = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => store.set(k, String(v)),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    },
    sessionStorage: new Proxy(
      {},
      {
        ownKeys: () => Array.from(sessionStore.keys()),
        getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
        get: (_t, prop) => {
          if (prop === "removeItem") return (k: string) => sessionStore.delete(k);
          if (prop === "setItem") return (k: string, v: string) => sessionStore.set(k, v);
          if (prop === "getItem") return (k: string) => sessionStore.get(k) ?? null;
          return sessionStore.get(String(prop));
        },
      },
    ),
    location: { search: "" },
  });
  return store;
}

function loginAdmin(madrasaId: string, userId = "u-admin") {
  const session = {
    accessToken: `tok-${madrasaId}-${userId}`,
    role: "admin",
    roles: ["admin"],
    madrasaId,
    userId,
    redirectUrl: "/dashboard",
    savedAt: Date.now(),
  };
  window.localStorage.setItem("qawmi_offline_auth_session", JSON.stringify(session));
  return ownerKey(session);
}

describe("FOLLOWUP171B — Revision Manifest + Delta Sync Pilot", () => {
  beforeEach(() => {
    seq += 1;
    networkState.connected = true;
    installBrowserEnv();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. SQL Migration Contract (no deleted_at, statement-level triggers, RLS)
  // =========================================================================
  describe("1. SQL migration contract (supabase_followup171b_revision_manifest_migration.sql)", () => {
    it("creates service_role-only table_sync_revisions, updated_at + indexes on all 13 core tables, statement-level triggers, and madrasas_meta without deleted_at", () => {
      const sql = readSrc("supabase_followup171b_revision_manifest_migration.sql");

      expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.table_sync_revisions");
      expect(sql).toContain("PRIMARY KEY (madrasa_id, table_name)");
      expect(sql).toContain("ALTER TABLE public.table_sync_revisions ENABLE ROW LEVEL SECURITY");
      expect(sql).toContain(
        "REVOKE ALL ON TABLE public.table_sync_revisions FROM PUBLIC, anon, authenticated",
      );
      expect(sql).toContain("GRANT ALL ON TABLE public.table_sync_revisions TO service_role");

      // Soft delete is explicitly NOT part of 171B (reserved for 171C)
      expect(sql).not.toMatch(/ADD COLUMN[^;]*deleted_at/i);

      // All 13 core tables listed in spec
      for (const tbl of [
        "students",
        "teachers",
        "classes",
        "subjects",
        "attendance",
        "student_fees",
        "expenses",
        "hifz_logs",
        "kitab_logs",
        "notices",
        "exams",
        "exam_results",
        "routines",
      ]) {
        expect(sql, `Missing core table ${tbl}`).toContain(`'${tbl}'`);
      }

      // updated_at + (madrasa_id, updated_at DESC) index + BEFORE trigger alphabetically after finance_guard_posting
      expect(sql).toContain("ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL");
      expect(sql).toContain("(madrasa_id, updated_at DESC)");
      expect(sql).toContain("zz_sync_set_updated_at");

      // Statement-level transition-table triggers for INSERT, UPDATE, and DELETE
      expect(sql).toContain("REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT");
      expect(sql).toContain(
        "REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT",
      );
      expect(sql).toContain("REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT");

      // FOLLOWUP84 madrasas.meta_revision integrated into manifest as madrasas_meta
      expect(sql).toContain("'madrasas_meta'");
      expect(sql).toContain("meta_revision");
      expect(sql).toContain("SET search_path = ''");
    });
  });

  // =========================================================================
  // 2. GET /api/mobile/sync-manifest — Auth & Tenant Scope + Fail-Soft
  // =========================================================================
  describe("2. GET /api/mobile/sync-manifest auth scope & fail-soft", () => {
    it("enforces auth/portal denial and returns tenant-scoped revisions including FOLLOWUP84 madrasas_meta", async () => {
      vi.resetModules();

      const authMock = vi.fn();
      vi.doMock("@/lib/mobile-api", async (orig) => ({
        ...(await orig<typeof import("@/lib/mobile-api")>()),
        authenticateMobileRequest: authMock,
      }));

      const { GET } = await import("@/app/api/mobile/sync-manifest/route");
      const { mobileError } = await import("@/lib/mobile-api");

      // Case 1: Unauthenticated -> 401
      authMock.mockResolvedValueOnce({
        ok: false,
        response: mobileError("Unauthorized", 401, "INVALID_TOKEN"),
      });
      const r401 = await GET(new NextRequest("https://stage.test/api/mobile/sync-manifest"));
      expect(r401.status).toBe(401);

      // Case 2: Portal role denied -> 403 (authenticateMobileRequest invoked with requireWrite: false, allowPortalRoles NOT true)
      authMock.mockResolvedValueOnce({
        ok: false,
        response: mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED"),
      });
      const r403 = await GET(new NextRequest("https://stage.test/api/mobile/sync-manifest"));
      expect(r403.status).toBe(403);
      expect(authMock).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ requireWrite: false }),
      );
      expect(authMock.mock.calls[1][1]?.allowPortalRoles).toBeUndefined();

      // Case 3: Authenticated admin -> strictly scoped to auth.ctx.madrasaId (ignores query madrasa_id)
      const eqCalls: Array<{ table: string; col: string; val: string }> = [];
      const mockAdminClient = {
        from: vi.fn((table: string) => ({
          select: vi.fn(() => ({
            eq: vi.fn((col: string, val: string) => {
              eqCalls.push({ table, col, val });
              if (table === "table_sync_revisions") {
                return Promise.resolve({
                  data: [
                    {
                      table_name: "students",
                      revision: 7,
                      last_changed_at: "2026-12-29T10:00:00.000Z",
                    },
                    {
                      table_name: "classes",
                      revision: 3,
                      last_changed_at: "2026-12-29T09:00:00.000Z",
                    },
                  ],
                  error: null,
                });
              }
              return {
                maybeSingle: vi.fn(async () => ({
                  data: {
                    id: "tenant-A",
                    meta_revision: 19,
                    created_at: "2026-01-01T00:00:00.000Z",
                  },
                  error: null,
                })),
              };
            }),
          })),
        })),
      };

      authMock.mockResolvedValueOnce({
        ok: true,
        adminClient: mockAdminClient,
        ctx: { madrasaId: "tenant-A", userId: "u-a", role: "admin", roles: ["admin"] },
      });

      const okRes = await GET(
        new NextRequest("https://stage.test/api/mobile/sync-manifest?madrasa_id=tenant-B"),
      );
      const okJson = await okRes.json();

      expect(okRes.status).toBe(200);
      expect(okRes.headers.get("cache-control")).toBe("private, no-store");
      expect(okRes.headers.get("x-server-time")).toBeTruthy();
      expect(okJson.success).toBe(true);
      expect(okJson.data.students).toEqual({
        revision: 7,
        last_changed_at: "2026-12-29T10:00:00.000Z",
      });
      expect(okJson.data.classes).toEqual({
        revision: 3,
        last_changed_at: "2026-12-29T09:00:00.000Z",
      });
      // FOLLOWUP84 meta_revision included as madrasas_meta
      expect(okJson.data.madrasas_meta.revision).toBe(19);
      // Cross-tenant query param was completely ignored
      expect(eqCalls).toEqual([
        { table: "table_sync_revisions", col: "madrasa_id", val: "tenant-A" },
        { table: "madrasas", col: "id", val: "tenant-A" },
      ]);

      // Case 4: Pre-migration fail-soft (42P01 table missing) -> 200 with migration_pending: true
      authMock.mockResolvedValueOnce({
        ok: true,
        adminClient: {
          from: vi.fn((table: string) => ({
            select: vi.fn(() => ({
              eq: vi.fn(() => {
                if (table === "table_sync_revisions") {
                  return Promise.resolve({
                    data: null,
                    error: { code: "42P01", message: 'relation "public.table_sync_revisions" does not exist' },
                  });
                }
                return {
                  maybeSingle: vi.fn(async () => ({
                    data: { id: "tenant-A", meta_revision: 5, created_at: "2026-01-01T00:00:00.000Z" },
                    error: null,
                  })),
                };
              }),
            })),
          })),
        },
        ctx: { madrasaId: "tenant-A", userId: "u-a", role: "admin", roles: ["admin"] },
      });

      const preMigRes = await GET(new NextRequest("https://stage.test/api/mobile/sync-manifest"));
      const preMigJson = await preMigRes.json();
      expect(preMigRes.status).toBe(200);
      expect(preMigJson.meta.migration_pending).toBe(true);
      expect(preMigJson.data.students).toBeUndefined();
      expect(preMigJson.data.madrasas_meta.revision).toBe(5);
    });
  });

  // =========================================================================
  // 3. createMobileTableHandlers: ?updated_since + delta cursor pagination
  // =========================================================================
  describe("3. createMobileTableHandlers ?updated_since + keyset cursor pagination", () => {
    it("encodes/decodes opaque delta cursors safely and rejects injection payloads", () => {
      const encoded = encodeDeltaCursor("2026-12-29T10:15:30.000Z", "stu-123");
      expect(encoded).toBeTruthy();
      expect(decodeDeltaCursor(encoded!)).toEqual({
        ts: "2026-12-29T10:15:30.000Z",
        id: "stu-123",
      });
      // Reject comma/parens/invalid dates
      expect(encodeDeltaCursor("not-a-date", "stu-1")).toBeNull();
      expect(encodeDeltaCursor("2026-12-29T10:00:00.000Z", "stu,id.eq.1)")).toBeNull();
      expect(decodeDeltaCursor("bad-base64-cursor")).toBeNull();
    });

    it("filters by updated_since, paginates cleanly with has_more + next_cursor without losing rows, and fails soft pre-migration", async () => {
      vi.resetModules();
      vi.doUnmock("@/lib/mobile-api");

      const allRows = [
        { id: "s-1", madrasa_id: "m-1", first_name: "Old", updated_at: "2026-12-28T08:00:00.000Z" },
        { id: "s-2", madrasa_id: "m-1", first_name: "Delta1", updated_at: "2026-12-29T10:00:00.000Z" },
        { id: "s-3", madrasa_id: "m-1", first_name: "Delta2", updated_at: "2026-12-29T10:00:00.000Z" }, // same ts tie-break by id
        { id: "s-4", madrasa_id: "m-1", first_name: "Delta3", updated_at: "2026-12-29T10:05:00.000Z" },
        { id: "s-5", madrasa_id: "m-1", first_name: "Delta4", updated_at: "2026-12-29T10:10:00.000Z" },
      ];

      let simulateMissingUpdatedAt = false;
      const executedSelects: string[] = [];

      const makeTableQuery = (table: string) => {
        const filters: Array<(r: any) => boolean> = [];
        let rangeStart = 0;
        let rangeEnd = 999;
        let orderCols: Array<{ col: string; asc: boolean }> = [];
        let selectedCols = "";

        const q: any = {
          select: vi.fn((cols: string) => {
            selectedCols = cols;
            if (table === "students") executedSelects.push(cols);
            return q;
          }),
          eq: vi.fn((col: string, val: any) => {
            filters.push((r) => r[col] === val);
            return q;
          }),
          gte: vi.fn((col: string, val: string) => {
            filters.push((r) => String(r[col] || "") >= val);
            return q;
          }),
          or: vi.fn((expr: string) => {
            const m = expr.match(
              /^updated_at\.gt\.([^,]+),and\(updated_at\.eq\.([^,]+),id\.gt\.([^)]+)\)$/,
            );
            if (m) {
              const [, ts, , id] = m;
              filters.push((r) => r.updated_at > ts || (r.updated_at === ts && r.id > id));
            }
            return q;
          }),
          order: vi.fn((col: string, opts?: { ascending?: boolean }) => {
            orderCols.push({ col, asc: opts?.ascending !== false });
            return q;
          }),
          maybeSingle: vi.fn(async () => ({
            data:
              table === "users"
                ? { id: "u-admin", madrasa_id: "m-1", role: "admin", is_platform_admin: false }
                : null,
            error: null,
          })),
          range: vi.fn(async (from: number, to: number) => {
            rangeStart = from;
            rangeEnd = to;
            if (table === "students" && simulateMissingUpdatedAt && selectedCols.includes("updated_at")) {
              return {
                data: null,
                count: null,
                error: { code: "42703", message: 'column students.updated_at does not exist' },
              };
            }
            let out = allRows.filter((r) => filters.every((fn) => fn(r)));
            if (orderCols.length > 0) {
              out = [...out].sort((a: any, b: any) => {
                for (const { col, asc } of orderCols) {
                  const cmp = String(a[col] || "").localeCompare(String(b[col] || ""));
                  if (cmp !== 0) return asc ? cmp : -cmp;
                }
                return 0;
              });
            }
            return { data: out.slice(rangeStart, rangeEnd + 1), count: out.length, error: null };
          }),
        };
        return q;
      };

      vi.doMock("@supabase/supabase-js", () => ({
        createClient: vi.fn(() => ({
          auth: {
            getUser: vi.fn(async () => ({
              data: { user: { id: "u-admin", email: "admin@test.edu" } },
              error: null,
            })),
          },
        })),
      }));
      vi.doMock("@/lib/current-app-session", () => ({
        SessionUnavailableError: class SessionUnavailableError extends Error {},
        authUnavailable: () => false,
        currentAppSession: vi.fn(async () => ({ user_id: "u-admin", madrasa_id: "m-1" })),
      }));
      vi.doMock("@/lib/supabase/admin", () => ({
        createAdminClient: vi.fn(async () => ({
          from: vi.fn((table: string) => makeTableQuery(table)),
        })),
      }));
      vi.doMock("@/lib/permissions-server", () => ({
        assertActiveAccount: vi.fn(async () => ({
          allowed: true,
          context: {
            status: "ACTIVE",
            role: "admin",
            roles: ["admin"],
            summary: { effectivePermissions: ["student.view"], deniedPermissions: [] },
          },
        })),
      }));
      vi.doMock("@/lib/platform-admin-server", () => ({
        checkMadrasaPlatformAccess: vi.fn(async () => ({ allowed: true })),
      }));

      const prevKey = process.env.MOBILE_API_KEY;
      const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const prevAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      process.env.MOBILE_API_KEY = "k171b";
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";

      try {
        const { createMobileTableHandlers: buildHandlers } = await import("@/lib/mobile-api");
        const { GET } = buildHandlers({
          table: "students",
          module: "studentsRead",
          select: "id, madrasa_id, first_name",
        });

        const authHeaders = {
          "x-api-key": "k171b",
          authorization: "Bearer tok",
        };

        // Invalid updated_since -> 400
        const badDateRes = await GET(
          new NextRequest("https://stage.test/api/mobile/students?updated_since=garbage", {
            headers: authHeaders,
          }),
        );
        expect(badDateRes.status).toBe(400);

        // Invalid cursor -> 400
        const badCursorRes = await GET(
          new NextRequest(
            "https://stage.test/api/mobile/students?updated_since=2026-12-29T09:59:00.000Z&cursor=invalid",
            { headers: authHeaders },
          ),
        );
        expect(badCursorRes.status).toBe(400);

        // Multi-page delta loop with limit=2 across 4 changed rows (including same-timestamp tie-break!)
        const fetchedIds: string[] = [];
        let cursor: string | null = null;
        let pages = 0;
        let firstServerTime = "";
        for (;;) {
          const qs = new URLSearchParams({
            limit: "2",
            updated_since: "2026-12-29T09:59:00.000Z",
          });
          if (cursor) qs.set("cursor", cursor);
          const res = await GET(
            new NextRequest(`https://stage.test/api/mobile/students?${qs.toString()}`, {
              headers: authHeaders,
            }),
          );
          const json = await res.json();
          expect(res.status).toBe(200);
          expect(json.meta.server_time).toMatch(/^\d{4}-\d{2}-\d{2}T/);
          if (pages === 0) firstServerTime = json.meta.server_time;
          pages += 1;
          for (const r of json.data) fetchedIds.push(r.id);
          if (!json.meta.has_more) {
            expect(json.meta.next_cursor).toBeNull();
            break;
          }
          expect(json.meta.next_cursor).toBeTruthy();
          cursor = json.meta.next_cursor;
          if (pages > 10) throw new Error("Infinite delta pagination loop");
        }

        // Exact 4 delta rows fetched across 2 pages; old row s-1 excluded; zero rows lost!
        expect(pages).toBe(2);
        expect(fetchedIds).toEqual(["s-2", "s-3", "s-4", "s-5"]);
        expect(firstServerTime).toBeTruthy();
        expect(executedSelects[0]).toContain("updated_at");

        // Fail-soft pre-migration when updated_at column does not exist (42703)
        simulateMissingUpdatedAt = true;
        const fallbackRes = await GET(
          new NextRequest(
            "https://stage.test/api/mobile/students?limit=20&updated_since=2026-12-29T09:59:00.000Z",
            { headers: authHeaders },
          ),
        );
        const fallbackJson = await fallbackRes.json();
        expect(fallbackRes.status).toBe(200);
        expect(fallbackJson.meta.delta_fallback).toBe(true);
        expect(fallbackJson.data.length).toBe(allRows.length);
      } finally {
        if (prevKey === undefined) delete process.env.MOBILE_API_KEY;
        else process.env.MOBILE_API_KEY = prevKey;
        if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
        else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
        if (prevAnon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
        else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevAnon;
      }
    });
  });

  // =========================================================================
  // 4. Web Pilot (students + classes): 0 data req on same rev, 2-min overlap
  // =========================================================================
  describe("4. Web pilot (students + classes) manifest check, delta cursor/overlap & mount guard", () => {
    it("computes updated_since with exact 2-minute overlap from server cursor (never client clock)", () => {
      const serverCursor = "2026-12-29T12:10:00.000Z";
      expect(DELTA_OVERLAP_MS).toBe(120_000);
      expect(computeDeltaUpdatedSince(serverCursor)).toBe("2026-12-29T12:08:00.000Z");
      expect(computeDeltaUpdatedSince(null)).toBe("1970-01-01T00:00:00.000Z");
      expect(DELTA_SYNC_PILOT_ENTITIES.has("students")).toBe(true);
      expect(DELTA_SYNC_PILOT_ENTITIES.has("classes")).toBe(true);
      expect(DELTA_SYNC_PILOT_ENTITIES.has("teachers")).toBe(false);
    });

    it("makes 0 data requests when manifest revision is unchanged; pulls paginated delta with 2-min overlap and bulkPut when revision increments", async () => {
      const owner = loginAdmin(`m-pilot-${seq}`);
      const db = getOfflineDb(owner);

      const serverTime1 = "2026-12-29T12:00:00.000Z";
      const serverTime2 = "2026-12-29T12:15:00.000Z";
      let manifestRev = 5;
      const requestedUrls: string[] = [];

      const fetchSpy = vi.fn(async (urlInput: RequestInfo | URL) => {
        const urlStr = String(urlInput);
        requestedUrls.push(urlStr);

        if (urlStr.includes("/api/mobile/sync-manifest")) {
          return Response.json({
            success: true,
            data: {
              students: { revision: manifestRev, last_changed_at: serverTime1 },
              classes: { revision: 2, last_changed_at: serverTime1 },
            },
            meta: { server_time: manifestRev === 5 ? serverTime1 : serverTime2 },
          });
        }

        if (urlStr.includes("/api/mobile/students")) {
          const parsedUrl = new URL(urlStr, "https://stage.test");
          const updatedSince = parsedUrl.searchParams.get("updated_since");
          const cursor = parsedUrl.searchParams.get("cursor");

          if (manifestRev === 5) {
            // Initial pull (no prior cursor)
            expect(updatedSince).toBe("1970-01-01T00:00:00.000Z");
            return Response.json({
              success: true,
              data: [
                { id: "stu-1", first_name: "আব্দুল্লাহ", updated_at: "2026-12-29T11:50:00.000Z" },
                { id: "stu-2", first_name: "উমর", updated_at: "2026-12-29T11:55:00.000Z" },
              ],
              meta: {
                page: 1,
                limit: 100,
                total: 2,
                totalPages: 1,
                server_time: serverTime1,
                has_more: false,
                next_cursor: null,
              },
            });
          }

          // Delta pull after revision bumped to 6 -> MUST use serverTime1 - 2 min!
          expect(updatedSince).toBe("2026-12-29T11:58:00.000Z");
          if (!cursor) {
            return Response.json({
              success: true,
              data: [
                { id: "stu-2", first_name: "উমর (আপডেট)", updated_at: "2026-12-29T12:10:00.000Z" },
              ],
              meta: {
                page: 1,
                limit: 100,
                total: 2,
                totalPages: 1,
                server_time: serverTime2,
                has_more: true,
                next_cursor: "cursor-page-2",
              },
            });
          }
          expect(cursor).toBe("cursor-page-2");
          return Response.json({
            success: true,
            data: [
              { id: "stu-3", first_name: "উসমান", updated_at: "2026-12-29T12:12:00.000Z" },
            ],
            meta: {
              page: 1,
              limit: 100,
              total: 2,
              totalPages: 1,
              server_time: serverTime2,
              has_more: false,
              next_cursor: null,
            },
          });
        }

        throw new Error(`Unexpected URL: ${urlStr}`);
      });

      vi.stubGlobal("fetch", fetchSpy);

      // 1) Initial sync (rev 5): calls manifest + students once
      const initialRows = await pullEntityFromServer("students", "limit=100");
      expect(initialRows.map((r) => r.id).sort()).toEqual(["stu-1", "stu-2"]);
      expect(await db.syncMeta.get("students")).toMatchObject({
        entity: "students",
        revision: 5,
        serverCursor: serverTime1,
      });
      expect(requestedUrls.filter((u) => u.includes("/api/mobile/students"))).toHaveLength(1);

      // 2) Second pull with SAME revision (5): calls manifest ONLY -> ZERO /api/mobile/students requests!
      requestedUrls.length = 0;
      const unchangedRows = await pullEntityFromServer("students", "limit=100");
      expect(unchangedRows.map((r) => r.id).sort()).toEqual(["stu-1", "stu-2"]);
      expect(requestedUrls.filter((u) => u.includes("/api/mobile/sync-manifest"))).toHaveLength(1);
      expect(requestedUrls.filter((u) => u.includes("/api/mobile/students"))).toHaveLength(0);

      // Add a local pending edit that must NOT be clobbered by delta bulkPut
      await db.students.put({
        id: "stu-1",
        first_name: "স্থানীয় পেন্ডিং",
        _offlinePending: true,
      });

      // 3) Revision bumps to 6 -> calls manifest + 2 delta pages with 2-min overlap cursor
      requestedUrls.length = 0;
      manifestRev = 6;
      const deltaRows = await pullEntityFromServer("students", "limit=100");
      expect(requestedUrls.filter((u) => u.includes("/api/mobile/students"))).toHaveLength(2);
      expect(deltaRows.map((r) => r.id).sort()).toEqual(["stu-1", "stu-2", "stu-3"]);
      expect(deltaRows.find((r) => r.id === "stu-1")?.first_name).toBe("স্থানীয় পেন্ডিং");
      expect(deltaRows.find((r) => r.id === "stu-2")?.first_name).toBe("উমর (আপডেট)");
      expect(deltaRows.find((r) => r.id === "stu-3")?.first_name).toBe("উসমান");
      expect(await db.syncMeta.get("students")).toMatchObject({
        entity: "students",
        revision: 6,
        serverCursor: serverTime2,
      });
    });

    it("keeps non-pilot entities (e.g. teachers) on the existing pull path without manifest gating", async () => {
      loginAdmin(`m-nonpilot-${seq}`);
      const urls: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (urlInput: RequestInfo | URL) => {
          urls.push(String(urlInput));
          return Response.json({
            success: true,
            data: [{ id: "t-1", first_name: "উস্তাদ" }],
          });
        }),
      );

      const rows = await pullEntityFromServer("teachers", "limit=50");
      expect(rows).toHaveLength(1);
      expect(urls.some((u) => u.includes("/api/mobile/sync-manifest"))).toBe(false);
      expect(urls[0]).toContain("/api/mobile/teachers?limit=50");
    });

    it("stops unconditional mount pull in lib/useOfflineData.ts for pilot entities while supporting manual refresh", () => {
      const src = readSrc("lib/useOfflineData.ts");
      expect(src).toContain("DELTA_SYNC_PILOT_ENTITIES");
      expect(src).toContain("fetchSyncManifest");
      expect(src).toContain("localMeta.revision === Number(remoteEntry.revision)");
      expect(src).toContain("loadEntity(false)");
      expect(src).toContain("loadEntity(true)");
    });
  });

  // =========================================================================
  // 5. Logout & Tenant Change Clear Local Dexie Data
  // =========================================================================
  describe("5. Logout & tenant change clear local Dexie cached data", () => {
    it("clears cached entity tables, syncMeta, and private portal data on logout (clearOfflineAuthSession)", async () => {
      const madrasaA = `madrasa-logout-${seq}`;
      const ownerA = loginAdmin(madrasaA, "u-1");
      const dbA = getOfflineDb(ownerA);

      await dbA.students.put({ id: "stu-1", first_name: "আব্দুল্লাহ" });
      await dbA.classes.put({ id: "cls-1", name: "হিফজ" });
      await dbA.syncMeta.put({
        entity: "students",
        lastSyncedAt: Date.now(),
        revision: 4,
        serverCursor: "2026-12-29T10:00:00.000Z",
      });
      await dbA.portalSnapshots.put({
        id: "student:",
        owner: ownerA,
        studentId: "stu-1",
        syncedAt: Date.now(),
        data: {} as any,
      });

      expect(await dbA.students.count()).toBe(1);
      expect(await dbA.classes.count()).toBe(1);
      expect(await dbA.syncMeta.count()).toBe(1);

      await clearOfflineAuthSession();

      expect(await dbA.students.count()).toBe(0);
      expect(await dbA.classes.count()).toBe(0);
      expect(await dbA.syncMeta.count()).toBe(0);
      expect(await dbA.portalSnapshots.count()).toBe(0);
    });

    it("wipes previous tenant Dexie data (including queues) when switching tenants via saveOfflineAuthSession or reconcileOfflineTenantSession", async () => {
      const tenantA = `tenant-A-${seq}`;
      const tenantB = `tenant-B-${seq}`;
      const ownerA = loginAdmin(tenantA, "u-a");
      const dbA = getOfflineDb(ownerA);

      await dbA.students.put({ id: "stu-a", first_name: "Tenant A Student" });
      await dbA.classes.put({ id: "cls-a", name: "Tenant A Class" });
      await dbA.syncMeta.put({ entity: "students", lastSyncedAt: Date.now(), revision: 9 });
      await dbA.syncQueue.put({
        id: "q-a",
        entity: "students",
        action: "UPDATE",
        payload: { id: "stu-a" },
        recordId: "stu-a",
        timestamp: Date.now(),
        status: "pending",
        retryCount: 0,
      });

      // Switch to Tenant B via saveOfflineAuthSession
      await saveOfflineAuthSession({
        accessToken: "tok-b",
        role: "admin",
        roles: ["admin"],
        madrasaId: tenantB,
        userId: "u-b",
        redirectUrl: "/dashboard",
        savedAt: Date.now(),
      });

      expect(await dbA.students.count()).toBe(0);
      expect(await dbA.classes.count()).toBe(0);
      expect(await dbA.syncMeta.count()).toBe(0);
      expect(await dbA.syncQueue.count()).toBe(0);

      // Now seed Tenant B cache and trigger server-driven tenant mismatch via reconcileOfflineTenantSession
      const ownerB = `${tenantB}:u-b:admin`;
      const dbB = getOfflineDb(ownerB);
      await dbB.students.put({ id: "stu-b", first_name: "Tenant B Student" });
      await dbB.syncMeta.put({ entity: "students", lastSyncedAt: Date.now(), revision: 2 });

      const cleared = await reconcileOfflineTenantSession({
        madrasaId: `tenant-C-${seq}`,
        userId: "u-c",
      });
      expect(cleared).toBe(true);
      expect(await dbB.students.count()).toBe(0);
      expect(await dbB.syncMeta.count()).toBe(0);
    });
  });
});
