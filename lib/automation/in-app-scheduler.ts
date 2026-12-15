import type { runMasterCronDispatch } from "@/lib/automation/master-dispatcher";
import {
  getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting,
} from "@/lib/structured-config";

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

export interface PersistedSchedulerHeartbeat {
  isActive?: boolean;
  startedAt?: string | null;
  tickCount?: number;
  lastTickAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastDispatchedCount: number;
  lastTriggerSource: "in-app" | "cron" | "manual" | null;
  updatedAt: string;
}

const HEARTBEAT_NAMESPACE = "automation";
const HEARTBEAT_KEY = "scheduler_heartbeat";
export const SCHEDULER_HEARTBEAT_THROTTLE_MS = 30 * 60 * 1000; // 30 minutes

const DEFAULT_INITIAL_DELAY_MS = 30_000;
const DEFAULT_POLL_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const MIN_POLL_INTERVAL_MS = 60_000;
const MAX_POLL_INTERVAL_MS = 60 * 60 * 1000;

interface SchedulerRuntimeState extends SchedulerHealthSnapshot {
  startupTimer: ReturnType<typeof setTimeout> | null;
  intervalTimer: ReturnType<typeof setInterval> | null;
}

interface TenantHeartbeatThrottleState {
  heartbeat: PersistedSchedulerHeartbeat;
  lastPersistedMs: number;
  lastPersistedHasError: boolean;
}

declare global {
  // eslint-disable-next-line no-var
  var __qawmiAutomationScheduler: SchedulerRuntimeState | undefined;
  // eslint-disable-next-line no-var
  var __qawmiHeartbeatThrottleCache: Map<string, TenantHeartbeatThrottleState> | undefined;
}

function getHeartbeatThrottleCache(): Map<string, TenantHeartbeatThrottleState> {
  if (!globalThis.__qawmiHeartbeatThrottleCache) {
    globalThis.__qawmiHeartbeatThrottleCache = new Map();
  }
  return globalThis.__qawmiHeartbeatThrottleCache;
}

export function resetSchedulerHeartbeatThrottleCache(): void {
  globalThis.__qawmiHeartbeatThrottleCache?.clear();
}

export function shouldPersistSchedulerHeartbeat(
  prev: { lastPersistedMs: number; lastPersistedHasError: boolean } | null,
  hasError: boolean,
  nowMs: number,
  throttleMs: number = SCHEDULER_HEARTBEAT_THROTTLE_MS,
): boolean {
  if (!prev || prev.lastPersistedMs <= 0) return true;
  if (prev.lastPersistedHasError !== hasError) return true;
  return nowMs - prev.lastPersistedMs >= throttleMs;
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

async function readDbSchedulerHeartbeat(madrasaId: string): Promise<PersistedSchedulerHeartbeat | null> {
  const res = await getStructuredMadrasaSetting<PersistedSchedulerHeartbeat>(
    madrasaId,
    HEARTBEAT_NAMESPACE,
    HEARTBEAT_KEY,
    true,
  );
  return res.value || null;
}

function parseHeartbeatTimestampMs(hb: PersistedSchedulerHeartbeat | null | undefined): number {
  if (!hb) return NaN;
  const iso = hb.lastTickAt || hb.updatedAt;
  return iso ? Date.parse(iso) : NaN;
}

export async function getPersistedSchedulerHeartbeat(madrasaId: string) {
  const cached = getHeartbeatThrottleCache().get(madrasaId)?.heartbeat || null;
  const dbValue = await readDbSchedulerHeartbeat(madrasaId);
  if (!cached) return dbValue;
  if (!dbValue) return cached;
  const cachedMs = parseHeartbeatTimestampMs(cached);
  const dbMs = parseHeartbeatTimestampMs(dbValue);
  if (Number.isFinite(cachedMs) && (!Number.isFinite(dbMs) || cachedMs >= dbMs)) {
    return cached;
  }
  return dbValue;
}

export async function recordDispatchHeartbeat(
  result: Awaited<ReturnType<typeof runMasterCronDispatch>>,
  source: "cron" | "in-app" | "manual",
) {
  const state = getRuntimeState();
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  state.lastTickAt = now;
  state.lastTriggerSource = source;
  state.tickCount++;
  state.lastDispatchedCount = result.totalExecuted;
  state.lastTenantsChecked = result.tenantsChecked;
  state.lastError = result.ok ? null : "এক বা একাধিক জব ব্যর্থ";
  // Runtime totals are process-local. Never publish another school's outcomes
  // (or its last successful run) in the tenant-facing operations page.
  const throttleCache = getHeartbeatThrottleCache();
  const errors: string[] = [];
  for (const { madrasaId, executed } of result.results) {
    try {
      const failures = executed.filter((r) => !r.ok);
      const hasError = failures.length > 0;

      let prevEntry = throttleCache.get(madrasaId) || null;
      let prevMeta: { lastPersistedMs: number; lastPersistedHasError: boolean } | null = prevEntry
        ? {
            lastPersistedMs: prevEntry.lastPersistedMs,
            lastPersistedHasError: prevEntry.lastPersistedHasError,
          }
        : null;
      let prevLastSuccessAt: string | null = prevEntry?.heartbeat.lastSuccessAt || null;

      if (!prevEntry) {
        const existing = await readDbSchedulerHeartbeat(madrasaId).catch(() => null);
        if (existing) {
          const parsedMs = parseHeartbeatTimestampMs(existing);
          prevMeta = Number.isFinite(parsedMs)
            ? {
                lastPersistedMs: parsedMs,
                lastPersistedHasError: Boolean(existing.lastError),
              }
            : null;
          prevLastSuccessAt = existing.lastSuccessAt || null;
        }
      }

      const heartbeat: PersistedSchedulerHeartbeat = {
        isActive: state.isActive,
        startedAt: state.startedAt,
        tickCount: state.tickCount,
        lastTickAt: now,
        lastTriggerSource: source,
        lastSuccessAt: hasError ? prevLastSuccessAt : now,
        lastError: hasError ? "ব্যর্থ: " + failures.map((r) => r.ruleKey).join(", ") : null,
        lastDispatchedCount: executed.length,
        updatedAt: now,
      };

      const shouldPersist = shouldPersistSchedulerHeartbeat(prevMeta, hasError, nowMs);
      if (shouldPersist) {
        const saved = await saveStructuredMadrasaSetting(
          madrasaId,
          HEARTBEAT_NAMESPACE,
          HEARTBEAT_KEY,
          heartbeat,
        );
        if (!saved.ok) {
          errors.push(madrasaId);
          continue;
        }
        throttleCache.set(madrasaId, {
          heartbeat,
          lastPersistedMs: nowMs,
          lastPersistedHasError: hasError,
        });
      } else {
        throttleCache.set(madrasaId, {
          heartbeat,
          lastPersistedMs: prevMeta!.lastPersistedMs,
          lastPersistedHasError: prevMeta!.lastPersistedHasError,
        });
      }
    } catch {
      errors.push(madrasaId);
    }
  }
  if (errors.length) {
    state.lastError = "শিডিউলার হার্টবিট সংরক্ষণ হয়নি।";
    throw Error(state.lastError);
  }
  if (result.ok) state.lastSuccessAt = now;
}

/**
 * Persists a failed scheduler tick into every tenant's `scheduler_heartbeat`
 * record so a failing loop surfaces `lastError` loudly on the automation page
 * and dashboard instead of dying silently in memory.
 */
export async function recordSchedulerTickFailure(
  errorMessage: string,
  source: "cron" | "in-app" | "manual",
): Promise<void> {
  const state = getRuntimeState();
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const cleanError = String(errorMessage || "শিডিউলার টিক ব্যর্থ").slice(0, 300);
  const throttleCache = getHeartbeatThrottleCache();

  try {
    const { createAdminClient } = await import("@/lib/supabase/admin");
    const admin = await createAdminClient();
    const { data: madrasas } = await admin.from("madrasas").select("id");
    for (const row of madrasas || []) {
      const madrasaId = String((row as any)?.id || "");
      if (!madrasaId) continue;
      try {
        const prevEntry = throttleCache.get(madrasaId) || null;
        let prevMeta: { lastPersistedMs: number; lastPersistedHasError: boolean } | null = prevEntry
          ? {
              lastPersistedMs: prevEntry.lastPersistedMs,
              lastPersistedHasError: prevEntry.lastPersistedHasError,
            }
          : null;
        let prevLastSuccessAt: string | null = prevEntry?.heartbeat.lastSuccessAt || null;

        if (!prevEntry) {
          const existing = await readDbSchedulerHeartbeat(madrasaId).catch(() => null);
          if (existing) {
            const parsedMs = parseHeartbeatTimestampMs(existing);
            prevMeta = Number.isFinite(parsedMs)
              ? {
                  lastPersistedMs: parsedMs,
                  lastPersistedHasError: Boolean(existing.lastError),
                }
              : null;
            prevLastSuccessAt = existing.lastSuccessAt || null;
          }
        }

        const heartbeat: PersistedSchedulerHeartbeat = {
          isActive: state.isActive,
          startedAt: state.startedAt,
          tickCount: state.tickCount,
          lastTickAt: now,
          lastSuccessAt: prevLastSuccessAt,
          lastError: cleanError,
          lastDispatchedCount: 0,
          lastTriggerSource: source,
          updatedAt: now,
        };

        if (shouldPersistSchedulerHeartbeat(prevMeta, true, nowMs)) {
          const saved = await saveStructuredMadrasaSetting(
            madrasaId,
            HEARTBEAT_NAMESPACE,
            HEARTBEAT_KEY,
            heartbeat,
          );
          if (saved.ok) {
            throttleCache.set(madrasaId, {
              heartbeat,
              lastPersistedMs: nowMs,
              lastPersistedHasError: true,
            });
          }
        } else {
          throttleCache.set(madrasaId, {
            heartbeat,
            lastPersistedMs: prevMeta!.lastPersistedMs,
            lastPersistedHasError: prevMeta!.lastPersistedHasError,
          });
        }
      } catch {
        // Best-effort per tenant
      }
    }
  } catch (err: any) {
    console.warn("[automation/in-app-scheduler] Could not persist failure heartbeat:", err?.message || err);
  }
}

export async function runInAppSchedulerTick(): Promise<{
  skippedOverlap?: boolean;
  ok: boolean;
  totalExecuted: number;
  tenantsChecked: number;
  error?: string;
}> {
  const state = getRuntimeState();
  if (state.isTickRunning) {
    return {
      skippedOverlap: true,
      ok: true,
      totalExecuted: 0,
      tenantsChecked: 0,
    };
  }

  state.isTickRunning = true;
  const startedIso = new Date().toISOString();
  state.lastTickAt = startedIso;
  state.lastTriggerSource = "in-app";

  try {
    const { runMasterCronDispatch } = await import(
      "@/lib/automation/master-dispatcher"
    );
    const result = await runMasterCronDispatch({ triggerSource: "cron" });
    await recordDispatchHeartbeat(result,"in-app");
    return {ok:result.ok,totalExecuted:result.totalExecuted,tenantsChecked:result.tenantsChecked,...(state.lastError?{error:state.lastError}:{})};
  } catch (err: any) {
    const message = String(err?.message || "অটোমেশন শিডিউলার চালানো যায়নি").slice(0, 300);
    state.lastError = message;
    state.tickCount += 1;
    console.warn("[automation/in-app-scheduler] Tick failed:", message);
    return {
      ok: false,
      totalExecuted: 0,
      tenantsChecked: 0,
      error: message,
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

  const intervalMs = resolvePollIntervalMs();
  state.intervalMs = intervalMs;
  state.isActive = true;
  state.startedAt = new Date().toISOString();

  const initialDelayMs = Math.max(
    1_000,
    Number(process.env.AUTOMATION_STARTUP_DELAY_MS || DEFAULT_INITIAL_DELAY_MS)
  );

  state.startupTimer = setTimeout(() => {
    void runInAppSchedulerTick();
  }, initialDelayMs);
  state.startupTimer.unref?.();

  state.intervalTimer = setInterval(() => {
    void runInAppSchedulerTick();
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
