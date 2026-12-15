import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const mocks = vi.hoisted(() => ({
  getStructuredMadrasaSetting: vi.fn(),
  saveStructuredMadrasaSetting: vi.fn(),
  createAdminClient: vi.fn(),
  logAuditEvent: vi.fn(),
}));

vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: mocks.getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting: mocks.saveStructuredMadrasaSetting,
  listStructuredStaffLeaves: vi.fn(async () => ({ leaves: [] })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));

vi.mock("@/lib/audit-log", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit-log")>();
  return {
    ...actual,
    logAuditEvent: mocks.logAuditEvent,
  };
});

import {
  SCHEDULER_HEARTBEAT_THROTTLE_MS,
  getPersistedSchedulerHeartbeat,
  recordDispatchHeartbeat,
  resetSchedulerHeartbeatThrottleCache,
  shouldPersistSchedulerHeartbeat,
} from "@/lib/automation/in-app-scheduler";
import {
  CRON_AUDIT_THROTTLE_MS,
  resetCronAuditThrottleCache,
  runTrackedCronJob,
  shouldWriteCronAuditLog,
} from "@/lib/automation/cron-auth";
import {
  AUTOMATION_RULE_DISPATCH_COLUMNS,
  executeAutomationJob,
  jobSucceeded,
  loadAllMadrasaRules,
} from "@/lib/automation/master-dispatcher";
import {
  NOTIFICATION_QUEUE_PROCESS_COLUMNS,
  hasPendingNotificationQueueItems,
} from "@/lib/notifications/orchestrator";
import {
  WEBHOOK_DELIVERY_RETRY_COLUMNS,
  WEBHOOK_ENDPOINT_COLUMNS,
  hasPendingWebhookDeliveries,
} from "@/lib/webhooks/dispatcher";
import {
  hasSupabaseSessionCookie,
  resolveMiddlewareAuthUser,
} from "@/lib/current-app-session";
import {
  computeAttendanceTruthFromCount,
  computeRosterAttendanceTruth,
} from "@/lib/attendance-truth";

const ROOT = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("Supabase egress & log reduction suite (Items 1-7)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSchedulerHeartbeatThrottleCache();
    resetCronAuditThrottleCache();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("Item 1: Scheduler heartbeat & CRON_EXECUTED audit throttle", () => {
    it("persists heartbeat at most once per 30 minutes per tenant, immediately on error-state transition, and keeps dashboard read live", async () => {
      vi.useFakeTimers();
      const t0 = Date.parse("2026-12-14T06:00:00.000Z");
      vi.setSystemTime(t0);

      let storedDbHeartbeat: any = null;
      mocks.getStructuredMadrasaSetting.mockImplementation(async () => ({
        value: storedDbHeartbeat,
      }));
      mocks.saveStructuredMadrasaSetting.mockImplementation(
        async (_m: string, _ns: string, _key: string, val: any) => {
          storedDbHeartbeat = val;
          return { ok: true };
        }
      );

      const mkResult = (ok: boolean) => ({
        ok,
        dispatchedAt: new Date().toISOString(),
        tenantsChecked: 1,
        totalExecuted: ok ? 0 : 1,
        results: [
          {
            madrasaId: "m-1",
            executed: ok ? [] : [{ ruleKey: "overdue_reminders", ok: false }],
            skippedCount: 8,
          },
        ],
      });

      // Tick 1 at T=0: first heartbeat -> MUST persist to DB
      await recordDispatchHeartbeat(mkResult(true), "in-app");
      expect(mocks.saveStructuredMadrasaSetting).toHaveBeenCalledTimes(1);

      // Tick 2 at T+5m (same success state): MUST skip DB write
      vi.setSystemTime(t0 + 5 * 60_000);
      await recordDispatchHeartbeat(mkResult(true), "in-app");
      expect(mocks.saveStructuredMadrasaSetting).toHaveBeenCalledTimes(1);

      // Dashboard heartbeat read still reflects live T+5m tick!
      const liveHb = await getPersistedSchedulerHeartbeat("m-1");
      expect(liveHb?.lastTickAt).toBe(new Date(t0 + 5 * 60_000).toISOString());
      expect(liveHb?.lastError).toBeNull();

      // Tick 3 at T+10m (transition success -> failure): MUST write IMMEDIATELY
      vi.setSystemTime(t0 + 10 * 60_000);
      await recordDispatchHeartbeat(mkResult(false), "in-app");
      expect(mocks.saveStructuredMadrasaSetting).toHaveBeenCalledTimes(2);
      expect(storedDbHeartbeat?.lastError).toContain("overdue_reminders");

      // Tick 4 at T+15m (still failing, unchanged error state): MUST throttle
      vi.setSystemTime(t0 + 15 * 60_000);
      await recordDispatchHeartbeat(mkResult(false), "in-app");
      expect(mocks.saveStructuredMadrasaSetting).toHaveBeenCalledTimes(2);

      // Tick 5 at T+20m (transition failure -> success): MUST write IMMEDIATELY
      vi.setSystemTime(t0 + 20 * 60_000);
      await recordDispatchHeartbeat(mkResult(true), "in-app");
      expect(mocks.saveStructuredMadrasaSetting).toHaveBeenCalledTimes(3);
      expect(storedDbHeartbeat?.lastError).toBeNull();

      // Tick 6 at T+50m (30 minutes after last write at T+20m): MUST persist again
      vi.setSystemTime(t0 + 20 * 60_000 + SCHEDULER_HEARTBEAT_THROTTLE_MS);
      await recordDispatchHeartbeat(mkResult(true), "in-app");
      expect(mocks.saveStructuredMadrasaSetting).toHaveBeenCalledTimes(4);

      expect(shouldPersistSchedulerHeartbeat({ lastPersistedMs: t0, lastPersistedHasError: false }, false, t0 + 29 * 60_000)).toBe(false);
      expect(shouldPersistSchedulerHeartbeat({ lastPersistedMs: t0, lastPersistedHasError: false }, true, t0 + 1_000)).toBe(true);
      expect(shouldPersistSchedulerHeartbeat({ lastPersistedMs: t0, lastPersistedHasError: false }, false, t0 + 30 * 60_000)).toBe(true);
    });

    it("skips CRON_EXECUTED audit log on no-op ticks and throttles repeated runs to 30m unless error state changes", async () => {
      const t0 = Date.parse("2026-12-14T06:00:00.000Z");

      // No-op tick (0 processed, 0 failed) -> skip audit log
      expect(
        shouldWriteCronAuditLog({
          madrasaId: "m-1",
          jobKey: "overdue_reminders",
          status: "SUCCESS",
          processedCount: 0,
          successCount: 0,
          failedCount: 0,
          nowMs: t0,
        })
      ).toBe(false);

      // Real work tick -> writes immediately
      expect(
        shouldWriteCronAuditLog({
          madrasaId: "m-1",
          jobKey: "overdue_reminders",
          status: "SUCCESS",
          processedCount: 5,
          successCount: 5,
          failedCount: 0,
          nowMs: t0 + 1_000,
        })
      ).toBe(true);

      // Another success tick 10 minutes later -> throttled
      expect(
        shouldWriteCronAuditLog({
          madrasaId: "m-1",
          jobKey: "overdue_reminders",
          status: "SUCCESS",
          processedCount: 3,
          successCount: 3,
          failedCount: 0,
          nowMs: t0 + 10 * 60_000,
        })
      ).toBe(false);

      // Transition success -> failure 12 minutes later -> writes immediately
      expect(
        shouldWriteCronAuditLog({
          madrasaId: "m-1",
          jobKey: "overdue_reminders",
          status: "FAILED",
          processedCount: 0,
          successCount: 0,
          failedCount: 1,
          nowMs: t0 + 12 * 60_000,
        })
      ).toBe(true);

      // Repeated failure 15 minutes later -> throttled
      expect(
        shouldWriteCronAuditLog({
          madrasaId: "m-1",
          jobKey: "overdue_reminders",
          status: "FAILED",
          processedCount: 0,
          successCount: 0,
          failedCount: 1,
          nowMs: t0 + 15 * 60_000,
        })
      ).toBe(false);

      // Recovery failure -> success (even with 0 processed) -> writes immediately
      expect(
        shouldWriteCronAuditLog({
          madrasaId: "m-1",
          jobKey: "overdue_reminders",
          status: "SUCCESS",
          processedCount: 0,
          successCount: 0,
          failedCount: 0,
          nowMs: t0 + 18 * 60_000,
        })
      ).toBe(true);

      // Next work tick after 30m -> writes again
      expect(
        shouldWriteCronAuditLog({
          madrasaId: "m-1",
          jobKey: "overdue_reminders",
          status: "SUCCESS",
          processedCount: 2,
          successCount: 2,
          failedCount: 0,
          nowMs: t0 + 18 * 60_000 + CRON_AUDIT_THROTTLE_MS,
        })
      ).toBe(true);

      // Verify runTrackedCronJob skips logAuditEvent on a no-op tick
      mocks.logAuditEvent.mockResolvedValue({ ok: true });
      mocks.createAdminClient.mockResolvedValue({
        from: () => ({
          upsert: () => ({
            select: () => ({
              maybeSingle: async () => ({ data: { id: "log-1" }, error: null }),
            }),
          }),
        }),
      });
      const res = await runTrackedCronJob("anomalies", "m-noop", "cron", async () => ({
        processedCount: 0,
        successCount: 0,
        failedCount: 0,
        summary: {},
      }));
      expect(res.ok).toBe(true);
      expect(mocks.logAuditEvent).not.toHaveBeenCalled();
    });
  });

  describe("Item 2: Batched loadAllMadrasaRules with explicit column projection", () => {
    it("loads rules for multiple tenants in a single query with explicit columns (not select('*'))", async () => {
      const queries: Array<{ table: string; columns: string; inIds?: string[] }> = [];
      mocks.createAdminClient.mockResolvedValue({
        from: (table: string) => ({
          select: (columns: string) => ({
            in: async (_col: string, ids: string[]) => {
              queries.push({ table, columns, inIds: ids });
              return {
                data: [
                  {
                    id: "r1",
                    madrasa_id: "m-a",
                    rule_key: "process_queues",
                    cron_expression: "*/15 * * * *",
                    is_enabled: false,
                    config: {},
                    last_run_at: null,
                    next_run_at: null,
                  },
                  {
                    id: "r2",
                    madrasa_id: "m-b",
                    rule_key: "overdue_reminders",
                    cron_expression: "0 11 * * *",
                    is_enabled: true,
                    config: {},
                    last_run_at: null,
                    next_run_at: null,
                  },
                ],
                error: null,
              };
            },
          }),
        }),
      });

      const map = await loadAllMadrasaRules(["m-a", "m-b", "m-c"]);
      expect(queries).toHaveLength(1);
      expect(queries[0].table).toBe("automation_rules");
      expect(queries[0].columns).toBe(AUTOMATION_RULE_DISPATCH_COLUMNS);
      expect(queries[0].columns).not.toContain("*");
      expect(queries[0].inIds).toEqual(["m-a", "m-b", "m-c"]);

      expect(map.get("m-a")?.rules.find((r) => r.rule_key === "process_queues")?.is_enabled).toBe(false);
      expect(map.get("m-b")?.rules.find((r) => r.rule_key === "overdue_reminders")?.cron_expression).toBe("0 11 * * *");
      expect(map.get("m-c")?.rules.length).toBeGreaterThan(0);
    });
  });

  describe("Item 3: process_queues limit(1) empty short-circuit & narrow queue columns", () => {
    it("short-circuits process_queues when both queues are empty without writing job_execution_logs or CRON_EXECUTED", async () => {
      const calls: Array<{ table: string; op: string; columns?: string; limit?: number }> = [];
      mocks.createAdminClient.mockResolvedValue({
        from: (table: string) => ({
          select: (columns: string) => {
            const chain: any = {
              in: () => chain,
              eq: () => chain,
              limit: (n: number) => {
                calls.push({ table, op: "select", columns, limit: n });
                return chain;
              },
              then: (resolve: any) => resolve({ data: [], error: null }),
            };
            return chain;
          },
          upsert: () => {
            calls.push({ table, op: "upsert" });
            return {
              select: () => ({
                maybeSingle: async () => ({ data: { id: "should-not-write" }, error: null }),
              }),
            };
          },
        }),
      });

      expect(await hasPendingNotificationQueueItems("m-1")).toBe(false);
      expect(await hasPendingWebhookDeliveries("m-1")).toBe(false);

      calls.length = 0;
      const outcome: any = await executeAutomationJob("process_queues", "m-1", "cron");
      expect(outcome.ok).toBe(true);
      expect(outcome.status).toBe("SUCCESS");
      expect(outcome.skippedEmpty).toBe(true);
      expect(jobSucceeded(outcome)).toBe(true);
      // Regular unlogged job must still be rejected by jobSucceeded
      expect(jobSucceeded({ ok: true, status: "SUCCESS" })).toBe(false);

      // Must only run limit(1) id checks — zero writes to job_execution_logs and zero audit logs!
      expect(calls.every((c) => c.op === "select" && c.columns === "id" && c.limit === 1)).toBe(true);
      expect(calls.some((c) => c.table === "job_execution_logs")).toBe(false);
      expect(mocks.logAuditEvent).not.toHaveBeenCalled();

      // Queue select projections must be explicit and exclude heavy columns
      expect(NOTIFICATION_QUEUE_PROCESS_COLUMNS).not.toContain("*");
      expect(NOTIFICATION_QUEUE_PROCESS_COLUMNS).not.toContain("provider_response");
      expect(WEBHOOK_DELIVERY_RETRY_COLUMNS).not.toContain("*");
      expect(WEBHOOK_DELIVERY_RETRY_COLUMNS).not.toContain("response_body");
      expect(WEBHOOK_ENDPOINT_COLUMNS).not.toContain("*");
    });
  });

  describe("Item 4: Notification bell 600s poll & lightweight closed-state unread count", () => {
    it("uses 600s poll interval and calls getUnreadNotificationCount while closed, full getGlobalNotifications when opened", () => {
      const bellSrc = readSrc("components/notifications/GlobalNotificationBell.tsx");
      const actionsSrc = readSrc("app/actions/notifications.ts");

      expect(bellSrc).toContain("NOTIFICATION_POLL_INTERVAL_MS = 600_000");
      expect(bellSrc).not.toContain("180000");
      expect(bellSrc).toContain("getUnreadNotificationCount");
      expect(bellSrc).toContain("loadUnreadCount(false)");
      expect(bellSrc).toContain("loadNotifications()");
      expect(actionsSrc).toContain("export async function getUnreadNotificationCount()");
    });
  });

  describe("Item 5: Middleware anonymous public cookie skip & getClaims()-first hard navigation", () => {
    it("detects Supabase session cookies accurately", () => {
      expect(hasSupabaseSessionCookie([])).toBe(false);
      expect(hasSupabaseSessionCookie([{ name: "qawmi_theme", value: "light" }])).toBe(false);
      expect(hasSupabaseSessionCookie([{ name: "sb-proj-auth-token", value: "" }])).toBe(false);
      expect(hasSupabaseSessionCookie([{ name: "sb-proj-auth-token", value: "jwt" }])).toBe(true);
      expect(hasSupabaseSessionCookie([{ name: "sb-proj-auth-token.0", value: "chunk" }])).toBe(true);
    });

    it("resolves user via getClaims() without calling getUser(), and falls back to getUser() on failure", async () => {
      const getUserOk = vi.fn(async () => ({ data: { user: { id: "u-server" } }, error: null }));
      const getClaimsOk = vi.fn(async () => ({
        data: { claims: { sub: "u-claims", email: "a@b.com", user_metadata: {} } },
        error: null,
      }));

      const fromClaims = await resolveMiddlewareAuthUser({
        getClaims: getClaimsOk,
        getUser: getUserOk,
      });
      expect(fromClaims?.id).toBe("u-claims");
      expect(getClaimsOk).toHaveBeenCalledTimes(1);
      expect(getUserOk).not.toHaveBeenCalled();

      // When getClaims fails with an error -> falls back to getUser()
      const getClaimsErr = vi.fn(async () => ({ data: null, error: new Error("expired") }));
      const fromFallbackErr = await resolveMiddlewareAuthUser({
        getClaims: getClaimsErr,
        getUser: getUserOk,
      });
      expect(fromFallbackErr?.id).toBe("u-server");
      expect(getUserOk).toHaveBeenCalledTimes(1);

      // When getClaims throws -> falls back to getUser()
      const getClaimsThrow = vi.fn(async () => {
        throw new Error("jwks unavailable");
      });
      const fromFallbackThrow = await resolveMiddlewareAuthUser({
        getClaims: getClaimsThrow,
        getUser: getUserOk,
      });
      expect(fromFallbackThrow?.id).toBe("u-server");
      expect(getUserOk).toHaveBeenCalledTimes(2);
    });

    it("wires anonymous public skip and unconditional getClaims-first helper in middleware.ts", () => {
      const mw = readSrc("middleware.ts");
      expect(mw).toContain("hasSupabaseSessionCookie(request.cookies.getAll())");
      expect(mw).toContain("skipAuthForAnonymousPublicRoute");
      expect(mw).toContain("resolveMiddlewareAuthUser(supabase.auth)");
      expect(mw).not.toContain("if (isSoftNavigation)");
    });
  });

  describe("Item 6: Public website (/s/[slug]/*) ISR revalidate = 120s", () => {
    const publicPages = [
      "app/s/[slug]/page.tsx",
      "app/s/[slug]/gallery/page.tsx",
      "app/s/[slug]/ifta/page.tsx",
      "app/s/[slug]/ifta/[questionId]/page.tsx",
      "app/s/[slug]/notice/[noticeId]/page.tsx",
      "app/s/[slug]/notices/page.tsx",
      "app/s/[slug]/p/[pageSlug]/page.tsx",
      "app/s/[slug]/results/page.tsx",
      "app/s/[slug]/students/page.tsx",
      "app/s/[slug]/teachers/page.tsx",
    ];

    it("enables revalidate = 120 on every /s/[slug]/* page while keeping dashboard/portals force-dynamic and preserving notFound()", () => {
      for (const rel of publicPages) {
        const src = readSrc(rel);
        expect(src, `${rel} must export revalidate = 120`).toContain("export const revalidate = 120;");
        expect(src, `${rel} must not export force-dynamic`).not.toContain('dynamic = "force-dynamic"');
        expect(src, `${rel} must preserve neutral 404 via notFound()`).toContain("notFound()");
      }

      expect(readSrc("app/dashboard/layout.tsx")).toContain('export const dynamic = "force-dynamic"');
      expect(readSrc("app/portal/layout.tsx")).toContain('export const dynamic = "force-dynamic"');
      expect(readSrc("app/teacher-portal/layout.tsx")).toContain('export const dynamic = "force-dynamic"');
    });
  });

  describe("Item 7: Dashboard home head count queries for students/teachers/classes", () => {
    it("computeAttendanceTruthFromCount matches computeRosterAttendanceTruth exactly", () => {
      const roster = [{ id: "s1" }, { id: "s2" }, { id: "s3" }, { id: "s4" }, { id: "s5" }];
      const records = [
        { student_id: "s1", status: "Present" },
        { student_id: "s2", status: "Absent" },
        { student_id: "s2", status: "Late" }, // latest wins
        { student_id: "s3", status: "Leave" },
        { student_id: "s4", status: "Absent" },
      ];

      const fromRoster = computeRosterAttendanceTruth(roster, records);
      const fromCount = computeAttendanceTruthFromCount(roster.length, records);

      expect(fromCount.totalStudents).toBe(fromRoster.totalStudents);
      expect(fromCount.presentCount).toBe(fromRoster.presentCount);
      expect(fromCount.absentCount).toBe(fromRoster.absentCount);
      expect(fromCount.lateCount).toBe(fromRoster.lateCount);
      expect(fromCount.leaveCount).toBe(fromRoster.leaveCount);
      expect(fromCount.unmarkedCount).toBe(fromRoster.unmarkedCount);
      expect(fromCount.markedCount).toBe(fromRoster.markedCount);
      expect(fromCount.presentPercentage).toBe(fromRoster.presentPercentage);
    });

    it("dashboard home uses { count: 'exact', head: true } for students, teachers, and classes", () => {
      const dashSrc = readSrc("app/dashboard/page.tsx");
      expect(dashSrc).toContain('select("id", { count: "exact", head: true })');
      expect(dashSrc).toContain('countTableForBranch("students"');
      expect(dashSrc).toContain('countTableForBranch("teachers"');
      expect(dashSrc).toContain('countTableForBranch("classes"');
      expect(dashSrc).not.toContain('from("students").select("id, branch_id")');
      expect(dashSrc).not.toContain('from("teachers").select("id, branch_id")');
      expect(dashSrc).not.toContain('from("classes").select("id, branch_id")');
    });
  });
});
