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
  });
});
