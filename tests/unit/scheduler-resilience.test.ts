import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  SCHEDULER_STALE_THRESHOLD_MS,
  evaluateSchedulerHeartbeatHealth,
} from "@/lib/automation/scheduler-health";

const ROOT = process.cwd();

describe("Scheduler resilience, external backstop contract & dead-man alert", () => {
  describe("Dead-man heartbeat evaluator (> 30 min stale threshold)", () => {
    const baseNow = Date.parse("2026-12-01T02:00:00.000Z");

    it("returns ok (no alert) when persisted heartbeat is fresh (<= 30 minutes)", () => {
      const fresh = evaluateSchedulerHeartbeatHealth(
        {
          lastTickAt: new Date(baseNow - 15 * 60_000).toISOString(),
          lastSuccessAt: new Date(baseNow - 15 * 60_000).toISOString(),
          lastError: null,
          lastDispatchedCount: 1,
          lastTriggerSource: "in-app",
          updatedAt: new Date(baseNow - 15 * 60_000).toISOString(),
        },
        baseNow
      );
      expect(fresh.isAlert).toBe(false);
      expect(fresh.severity).toBe("ok");
      expect(fresh.staleMinutes).toBe(15);
    });

    it("triggers a loud stale alert when persisted heartbeat exceeds 30 minutes (e.g. 03:25 -> 07:37 stop)", () => {
      const stale = evaluateSchedulerHeartbeatHealth(
        {
          lastTickAt: "2026-11-30T21:25:38.000Z",
          lastSuccessAt: "2026-11-30T21:25:38.000Z",
          lastError: null,
          lastDispatchedCount: 1,
          lastTriggerSource: "cron",
          updatedAt: "2026-11-30T21:25:38.000Z",
        },
        Date.parse("2026-12-01T01:37:00.000Z")
      );
      expect(SCHEDULER_STALE_THRESHOLD_MS).toBe(30 * 60 * 1000);
      expect(stale.isAlert).toBe(true);
      expect(stale.isStale).toBe(true);
      expect(stale.severity).toBe("stale");
      expect(stale.staleMinutes).toBeGreaterThan(240);
    });

    it("triggers a missing alert when no persisted heartbeat exists", () => {
      const missing = evaluateSchedulerHeartbeatHealth(null, baseNow);
      expect(missing.isAlert).toBe(true);
      expect(missing.isMissing).toBe(true);
      expect(missing.severity).toBe("missing");
    });

    it("triggers an error alert when latest tick is fresh but recorded an error", () => {
      const errored = evaluateSchedulerHeartbeatHealth(
        {
          lastTickAt: new Date(baseNow - 5 * 60_000).toISOString(),
          lastSuccessAt: new Date(baseNow - 20 * 60_000).toISOString(),
          lastError: "ব্যর্থ: monthly_fees",
          lastDispatchedCount: 1,
          lastTriggerSource: "cron",
          updatedAt: new Date(baseNow - 5 * 60_000).toISOString(),
        },
        baseNow
      );
      expect(errored.isAlert).toBe(true);
      expect(errored.severity).toBe("error");
      expect(errored.hasError).toBe(true);
    });
  });

  describe("External trigger & in-app timeout hardening", () => {
    it("maintains an external out-of-process cron trigger targeting /api/cron/dispatch with Bearer auth", () => {
      const workflowPath = path.join(ROOT, ".github/workflows/cron-jobs.yml");
      expect(fs.existsSync(workflowPath)).toBe(true);
      const yml = fs.readFileSync(workflowPath, "utf8");
      expect(yml).toContain('cron: "*/15 * * * *"');
      expect(yml).toContain("/api/cron/dispatch");
      expect(yml).toContain("Authorization: Bearer $CRON_SECRET");
    });

    it("enforces AbortSignal.timeout and stale-lock recovery in in-app scheduler loopback fetch", () => {
      const runtime = fs.readFileSync(
        path.join(ROOT, "lib/automation/scheduler-runtime.ts"),
        "utf8"
      );
      expect(runtime).toContain("AbortSignal.timeout(");
      expect(runtime).toContain("MAX_TICK_LOCK_MS");
    });

    it("renders SchedulerDeadManAlert on BOTH director dashboard and automation settings page", () => {
      const dashboardPage = fs.readFileSync(path.join(ROOT, "app/dashboard/page.tsx"), "utf8");
      const automationClient = fs.readFileSync(
        path.join(ROOT, "app/dashboard/settings/automation/AutomationSettingsClient.tsx"),
        "utf8"
      );
      expect(dashboardPage).toContain("SchedulerDeadManAlert");
      expect(dashboardPage).toContain("getPersistedSchedulerHeartbeat");
      expect(automationClient).toContain("SchedulerDeadManAlert");
    });

    it("verifies x-internal-scheduler-token in authorizeSuperAdminOrCron and emits boot log in instrumentation.ts", () => {
      const apiAuth = fs.readFileSync(path.join(ROOT, "lib/api-auth.ts"), "utf8");
      const instr = fs.readFileSync(path.join(ROOT, "instrumentation.ts"), "utf8");
      expect(apiAuth).toContain("x-internal-scheduler-token");
      expect(apiAuth).toContain("verifyInternalSchedulerToken");
      expect(instr).toContain("[automation/boot] In-app scheduler STARTED");
      expect(instr).toContain("[automation/boot] In-app scheduler NOT started");
    });
  });

  describe("In-process fallback & heartbeat-on-failure (FOLLOWUP19)", () => {
    it("falls back to direct in-process dispatch when loopback HTTP fetch fails (ECONNREFUSED or 401)", async () => {
      const {
        triggerInAppLoopbackTick,
        getOrCreateInternalSchedulerToken,
        verifyInternalSchedulerToken,
      } = await import("@/lib/automation/scheduler-runtime");

      const tok = getOrCreateInternalSchedulerToken();
      expect(verifyInternalSchedulerToken(tok)).toBe(true);
      expect(verifyInternalSchedulerToken("wrong-token")).toBe(false);

      let recordedSource: string | null = null;
      const res = await triggerInAppLoopbackTick({
        fetchFn: (async () => {
          throw new Error("connect ECONNREFUSED 127.0.0.1:3000");
        }) as unknown as typeof fetch,
        runInProcessDispatch: async () => ({
          ok: true,
          totalExecuted: 2,
          tenantsChecked: 1,
          results: [
            {
              madrasaId: "tenant-1",
              executed: [{ ruleKey: "process_queues", ok: true }],
              skippedCount: 0,
            },
          ],
        }),
        recordHeartbeat: async (_result, source) => {
          recordedSource = source;
        },
      });

      expect(res.ok).toBe(true);
      expect(res.usedInProcessFallback).toBe(true);
      expect(res.totalExecuted).toBe(2);
      expect(res.tenantsChecked).toBe(1);
      expect(recordedSource).toBe("in-app");
    });

    it("falls back to in-process dispatch on HTTP 401 Unauthorized from loopback", async () => {
      const { triggerInAppLoopbackTick } = await import("@/lib/automation/scheduler-runtime");

      let fallbackRan = false;
      const res = await triggerInAppLoopbackTick({
        fetchFn: (async () =>
          new Response(JSON.stringify({ error: "Unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          })) as unknown as typeof fetch,
        runInProcessDispatch: async () => {
          fallbackRan = true;
          return {
            ok: true,
            totalExecuted: 1,
            tenantsChecked: 1,
            results: [{ madrasaId: "tenant-1", executed: [], skippedCount: 1 }],
          };
        },
        recordHeartbeat: async () => {},
      });

      expect(fallbackRan).toBe(true);
      expect(res.ok).toBe(true);
      expect(res.usedInProcessFallback).toBe(true);
    });

    it("persists lastError via heartbeat-on-failure when both loopback and in-process dispatch fail", async () => {
      const { triggerInAppLoopbackTick, getInAppSchedulerStatus } = await import(
        "@/lib/automation/scheduler-runtime"
      );

      let persistedError: string | null = null;
      let persistedSource: string | null = null;

      const res = await triggerInAppLoopbackTick({
        fetchFn: (async () => {
          throw new Error("socket hang up");
        }) as unknown as typeof fetch,
        runInProcessDispatch: async () => {
          throw new Error("DB connection refused");
        },
        recordFailure: async (errMsg, source) => {
          persistedError = errMsg;
          persistedSource = source;
        },
      });

      expect(res.ok).toBe(false);
      expect(res.usedInProcessFallback).toBe(true);
      expect(persistedSource).toBe("in-app");
      expect(persistedError).toContain("socket hang up");
      expect(persistedError).toContain("DB connection refused");
      // Lock must be released so next interval tick is not skipped
      expect(getInAppSchedulerStatus().isTickRunning).toBe(false);
    });
  });
});
