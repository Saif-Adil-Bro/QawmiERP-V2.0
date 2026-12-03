/**
 * Pure state machine for TopProgressBar (FOLLOWUP65).
 * Syncs bar completion to real route content (URL change + absence of
 * `[data-route-loading]` skeletons) instead of short fixed timers.
 */

export const TOP_PROGRESS_INITIAL_PCT = 30;
export const TOP_PROGRESS_CAP_PCT = 90;
export const TOP_PROGRESS_CREEP_INTERVAL_MS = 400;
export const TOP_PROGRESS_FAST_PAGE_SETTLE_MS = 400;
export const TOP_PROGRESS_SAFETY_TIMEOUT_MS = 60_000;
export const ROUTE_LOADING_SELECTOR = "[data-route-loading]";

/**
 * Asymptotically advances the bar width toward `capPct` (default 90%).
 * Increments shrink as the bar approaches the cap, and it NEVER exceeds `capPct`.
 */
export function computeNextCreepWidth(
  currentPct: number,
  capPct = TOP_PROGRESS_CAP_PCT
): number {
  const safeCap = Math.max(0, Math.min(99, capPct));
  const safeCurrent = Number.isFinite(currentPct) ? Math.max(0, currentPct) : 0;
  if (safeCurrent >= safeCap) return safeCap;

  const remaining = safeCap - safeCurrent;
  const step = Math.max(0.15, remaining * 0.08);
  const next = safeCurrent + step;
  return next >= safeCap ? safeCap : Math.round(next * 100) / 100;
}

export interface TopProgressFinishInput {
  active: boolean;
  urlChanged: boolean;
  skeletonPresent: boolean;
  sawSkeletonAfterUrlChange: boolean;
  elapsedSinceStartMs: number;
  elapsedSinceUrlChangeMs: number;
  manualFinish?: boolean;
  fastPageSettleMs?: number;
  safetyTimeoutMs?: number;
}

export type TopProgressFinishReason =
  | "none"
  | "content_ready"
  | "fast_page_settled"
  | "manual"
  | "safety_timeout";

export interface TopProgressFinishDecision {
  finish: boolean;
  reason: TopProgressFinishReason;
}

/**
 * Pure finish decision for TopProgressBar:
 * - Never finishes on a timer alone before `safetyTimeoutMs` (60s).
 * - Never finishes while a `[data-route-loading]` skeleton is present (even after URL change).
 * - Finishes immediately once URL changed AND a previously mounted skeleton unmounts (`content_ready`).
 * - Finishes after `fastPageSettleMs` (~400ms) when URL changed and no skeleton ever appeared (`fast_page_settled`).
 * - Finishes immediately on explicit `toploader:finish` (`manual`).
 * - Last-resort safety finish after 60s (`safety_timeout`).
 */
export function shouldFinishTopProgress(
  input: TopProgressFinishInput
): TopProgressFinishDecision {
  if (!input.active) {
    return { finish: false, reason: "none" };
  }

  if (input.manualFinish) {
    return { finish: true, reason: "manual" };
  }

  const safetyMs = input.safetyTimeoutMs ?? TOP_PROGRESS_SAFETY_TIMEOUT_MS;
  if (input.elapsedSinceStartMs >= safetyMs) {
    return { finish: true, reason: "safety_timeout" };
  }

  if (!input.urlChanged) {
    return { finish: false, reason: "none" };
  }

  if (input.skeletonPresent) {
    return { finish: false, reason: "none" };
  }

  if (input.sawSkeletonAfterUrlChange) {
    return { finish: true, reason: "content_ready" };
  }

  const fastSettleMs = input.fastPageSettleMs ?? TOP_PROGRESS_FAST_PAGE_SETTLE_MS;
  if (input.elapsedSinceUrlChangeMs >= fastSettleMs) {
    return { finish: true, reason: "fast_page_settled" };
  }

  return { finish: false, reason: "none" };
}
