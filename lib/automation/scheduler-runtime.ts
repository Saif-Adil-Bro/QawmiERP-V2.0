import crypto from "node:crypto";

export interface SchedulerHealthSnapshot {
  isActive: boolean;
  isTickRunning: boolean;
  startedAt: string | null;
  intervalMs: number;
  lastTickAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastDispatchedCount: number;
  lastTenantsChecked: number;
  tickCount: number;
  lastTriggerSource: "in-app" | "cron" | "manual" | null;
}

const DEFAULT_INITIAL_DELAY_MS = 30_000;
const DEFAULT_POLL_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const MIN_POLL_INTERVAL_MS = 60_000;
const MAX_POLL_INTERVAL_MS = 60 * 60 * 1000;

interface SchedulerRuntimeState extends SchedulerHealthSnapshot {
  startupTimer: ReturnType<typeof setTimeout> | null;
  intervalTimer: ReturnType<typeof setInterval> | null;
}

declare global {
  // eslint-disable-next-line no-var
  var __qawmiAutomationScheduler: SchedulerRuntimeState | undefined;
  // eslint-disable-next-line no-var
  var __qawmiInternalSchedulerToken: string | undefined;
}

function resolvePollIntervalMs(): number {
  const raw = Number(process.env.AUTOMATION_POLL_INTERVAL_MS || DEFAULT_POLL_INTERVAL_MS);
  if (!Number.isFinite(raw)) return DEFAULT_POLL_INTERVAL_MS;
  return Math.min(MAX_POLL_INTERVAL_MS, Math.max(MIN_POLL_INTERVAL_MS, Math.floor(raw)));
}

function getRuntimeState(): SchedulerRuntimeState {
  if (!globalThis.__qawmiAutomationScheduler) {
    globalThis.__qawmiAutomationScheduler = {
      isActive: false,
      isTickRunning: false,
      startedAt: null,
      intervalMs: resolvePollIntervalMs(),
      lastTickAt: null,
      lastSuccessAt: null,
      lastError: null,
      lastDispatchedCount: 0,
      lastTenantsChecked: 0,
      tickCount: 0,
      lastTriggerSource: null,
      startupTimer: null,
      intervalTimer: null,
    };
  }
  return globalThis.__qawmiAutomationScheduler;
}

export function getOrCreateInternalSchedulerToken(): string {
  if (!globalThis.__qawmiInternalSchedulerToken) {
    globalThis.__qawmiInternalSchedulerToken = crypto.randomBytes(32).toString("hex");
  }
  return globalThis.__qawmiInternalSchedulerToken;
}

export function verifyInternalSchedulerToken(candidate: string | null | undefined): boolean {
  const expected = globalThis.__qawmiInternalSchedulerToken;
  if (!expected || !candidate) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(candidate, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function getInAppSchedulerStatus(): SchedulerHealthSnapshot {
  const state = getRuntimeState();
  return {
    isActive: state.isActive,
    isTickRunning: state.isTickRunning,
    startedAt: state.startedAt,
    intervalMs: state.intervalMs,
    lastTickAt: state.lastTickAt,
    lastSuccessAt: state.lastSuccessAt,
    lastError: state.lastError,
    lastDispatchedCount: state.lastDispatchedCount,
    lastTenantsChecked: state.lastTenantsChecked,
    tickCount: state.tickCount,
    lastTriggerSource: state.lastTriggerSource,
  };
}

export function updateInAppSchedulerRuntime(patch: {
  lastTickAt?: string | null;
  lastSuccessAt?: string | null;
  lastError?: string | null;
  lastDispatchedCount?: number;
  lastTenantsChecked?: number;
  lastTriggerSource?: "in-app" | "cron" | "manual" | null;
  incrementTick?: boolean;
}) {
  const state = getRuntimeState();
  if (patch.lastTickAt !== undefined) state.lastTickAt = patch.lastTickAt;
  if (patch.lastSuccessAt !== undefined) state.lastSuccessAt = patch.lastSuccessAt;
  if (patch.lastError !== undefined) state.lastError = patch.lastError;
  if (patch.lastDispatchedCount !== undefined) state.lastDispatchedCount = patch.lastDispatchedCount;
  if (patch.lastTenantsChecked !== undefined) state.lastTenantsChecked = patch.lastTenantsChecked;
  if (patch.lastTriggerSource !== undefined) state.lastTriggerSource = patch.lastTriggerSource;
  if (patch.incrementTick) state.tickCount += 1;
}

const DEFAULT_TICK_TIMEOUT_MS = 120_000; // 2 minutes
const MAX_TICK_LOCK_MS = 180_000; // 3 minutes stale-lock safety valve

export interface InAppTickDeps {
  fetchFn?: typeof fetch;
  runInProcessDispatch?: () => Promise<{
    ok: boolean;
    totalExecuted: number;
    tenantsChecked: number;
    results: Array<{ madrasaId: string; executed: Array<{ ruleKey: string; ok: boolean }>; skippedCount: number }>;
  }>;
  recordHeartbeat?: (result: any, source: "cron" | "in-app" | "manual") => Promise<void>;
  recordFailure?: (errorMessage: string, source: "cron" | "in-app" | "manual") => Promise<void>;
}

export async function triggerInAppLoopbackTick(deps?: InAppTickDeps): Promise<{
  skippedOverlap?: boolean;
  usedInProcessFallback?: boolean;
  ok: boolean;
  totalExecuted: number;
  tenantsChecked: number;
  error?: string;
}> {
  const state = getRuntimeState();
  if (state.isTickRunning) {
    const startedMs = state.lastTickAt ? Date.parse(state.lastTickAt) : NaN;
    const lockAgeMs = Number.isNaN(startedMs) ? 0 : Date.now() - startedMs;
    if (lockAgeMs < MAX_TICK_LOCK_MS) {
      return {
        skippedOverlap: true,
        ok: true,
        totalExecuted: 0,
        tenantsChecked: 0,
      };
    }
    console.warn(
      `[automation/scheduler-runtime] Clearing stale tick lock after ${Math.round(lockAgeMs / 1000)}s`
    );
    state.isTickRunning = false;
  }

  state.isTickRunning = true;
  const startedIso = new Date().toISOString();
  state.lastTickAt = startedIso;
  state.lastTriggerSource = "in-app";

  const persistFailure = async (msg: string) => {
    try {
      if (deps?.recordFailure) {
        await deps.recordFailure(msg, "in-app");
      } else {
        const { recordSchedulerTickFailure } = await import(
          "@/lib/automation/in-app-scheduler"
        );
        await recordSchedulerTickFailure(msg, "in-app");
      }
    } catch {
      // Never throw from failure telemetry
    }
  };

  let loopbackFailureReason: string | null = null;

  try {
    const port = process.env.PORT || "3000";
    const token = getOrCreateInternalSchedulerToken();
    const timeoutMs = Math.max(
      10_000,
      Number(process.env.AUTOMATION_TICK_TIMEOUT_MS || DEFAULT_TICK_TIMEOUT_MS)
    );
    const fetchImpl = deps?.fetchFn || fetch;
    const res = await fetchImpl(`http://127.0.0.1:${port}/api/cron/dispatch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-internal-scheduler-token": token,
        "x-scheduler-source": "in-app",
      },
      body: JSON.stringify({}),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });

    const data: any = await res.json().catch(() => ({}));
    if (res.ok && data?.ok !== false) {
      state.lastSuccessAt = new Date().toISOString();
      state.lastError = null;
      state.lastDispatchedCount = Number(data?.totalExecuted || 0);
      state.lastTenantsChecked = Number(data?.tenantsChecked || 0);
      return {
        ok: true,
        totalExecuted: state.lastDispatchedCount,
        tenantsChecked: state.lastTenantsChecked,
      };
    }

    loopbackFailureReason = String(data?.error || `HTTP ${res.status}`).slice(0, 200);
    console.warn(
      "[automation/scheduler-runtime] Loopback dispatch failed, falling back to in-process dispatch:",
      loopbackFailureReason
    );
  } catch (err: any) {
    loopbackFailureReason = String(err?.message || "Loopback fetch failed").slice(0, 200);
    console.warn(
      "[automation/scheduler-runtime] Loopback fetch threw, falling back to in-process dispatch:",
      loopbackFailureReason
    );
  }

  // Direct in-process fallback: same Node.js process, no HTTP loopback dependency
  try {
    const result = deps?.runInProcessDispatch
      ? await deps.runInProcessDispatch()
      : await (
          await import("@/lib/automation/master-dispatcher")
        ).runMasterCronDispatch({ triggerSource: "cron" });

    if (deps?.recordHeartbeat) {
      await deps.recordHeartbeat(result, "in-app");
    } else {
      const { recordDispatchHeartbeat } = await import(
        "@/lib/automation/in-app-scheduler"
      );
      await recordDispatchHeartbeat(result as any, "in-app");
    }

    state.lastDispatchedCount = Number(result.totalExecuted || 0);
    state.lastTenantsChecked = Number(result.tenantsChecked || 0);
    if (result.ok) {
      state.lastSuccessAt = new Date().toISOString();
      state.lastError = null;
    }

    return {
      usedInProcessFallback: true,
      ok: Boolean(result.ok),
      totalExecuted: state.lastDispatchedCount,
      tenantsChecked: state.lastTenantsChecked,
      ...(result.ok ? {} : { error: state.lastError || "এক বা একাধিক জব ব্যর্থ" }),
    };
  } catch (fallbackErr: any) {
    const fbMsg = String(fallbackErr?.message || "ইন-প্রসেস শিডিউলার ব্যর্থ").slice(0, 200);
    const combinedError = loopbackFailureReason
      ? `লুপব্যাক (${loopbackFailureReason}) ও ইন-প্রসেস ফলব্যাক ব্যর্থ: ${fbMsg}`.slice(0, 300)
      : fbMsg;
    state.lastError = combinedError;
    state.tickCount += 1;
    console.warn("[automation/scheduler-runtime] In-process fallback failed:", combinedError);
    await persistFailure(combinedError);
    return {
      usedInProcessFallback: true,
      ok: false,
      totalExecuted: 0,
      tenantsChecked: 0,
      error: combinedError,
    };
  } finally {
    state.isTickRunning = false;
  }
}

export function startInAppAutomationScheduler(): SchedulerHealthSnapshot {
  const state = getRuntimeState();
  if (state.isActive) {
    return getInAppSchedulerStatus();
  }

  getOrCreateInternalSchedulerToken();

  const intervalMs = resolvePollIntervalMs();
  state.intervalMs = intervalMs;
  state.isActive = true;
  state.startedAt = new Date().toISOString();

  const initialDelayMs = Math.max(
    1_000,
    Number(process.env.AUTOMATION_STARTUP_DELAY_MS || DEFAULT_INITIAL_DELAY_MS)
  );

  state.startupTimer = setTimeout(() => {
    void triggerInAppLoopbackTick();
  }, initialDelayMs);
  state.startupTimer.unref?.();

  state.intervalTimer = setInterval(() => {
    void triggerInAppLoopbackTick();
  }, intervalMs);
  state.intervalTimer.unref?.();

  return getInAppSchedulerStatus();
}

export function stopInAppAutomationScheduler(): void {
  const state = getRuntimeState();
  if (state.startupTimer) {
    clearTimeout(state.startupTimer);
    state.startupTimer = null;
  }
  if (state.intervalTimer) {
    clearInterval(state.intervalTimer);
    state.intervalTimer = null;
  }
  state.isActive = false;
}
