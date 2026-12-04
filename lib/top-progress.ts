/**
 * Pure state machine & navigation helpers for TopProgressBar (FOLLOWUP65 + FOLLOWUP68).
 * - Syncs bar completion to real route content (URL change + absence of
 *   `[data-route-loading]` skeletons) instead of short fixed timers.
 * - Uses one canonical route definition (pathname + search, hash stripped) for
 *   starting on link clicks & popstate so hash-only/no-op steps never stick.
 * - Provides continuous smooth ease-out glide toward the 80% cap while loading.
 */

export const TOP_PROGRESS_INITIAL_PCT = 30;
export const TOP_PROGRESS_CAP_PCT = 80;
export const TOP_PROGRESS_GLIDE_START_PCT = 5;
export const TOP_PROGRESS_GLIDE_TAU_MS = 1_800;
export const TOP_PROGRESS_CREEP_INTERVAL_MS = 400;
export const TOP_PROGRESS_FAST_PAGE_SETTLE_MS = 400;
export const TOP_PROGRESS_NOOP_SETTLE_MS = 1_500;
export const TOP_PROGRESS_SAFETY_TIMEOUT_MS = 60_000;
export const ROUTE_LOADING_SELECTOR = "[data-route-loading]";

/**
 * Normalizes a route's pathname + search (hash stripped) into a canonical key.
 * Both `usePathname()/useSearchParams()` and `window.location` / `<a href>`
 * produce identical keys for the same logical route.
 */
export function getRouteKey(pathname: string, search = ""): string {
  const cleanPath = pathname || "/";
  const rawSearch = search.startsWith("?") ? search.slice(1) : search;
  if (!rawSearch) return cleanPath;
  const normalizedSearch = new URLSearchParams(rawSearch).toString();
  return normalizedSearch ? `${cleanPath}?${normalizedSearch}` : cleanPath;
}

/**
 * Classifies an internal `<a href>` against the current location by pathname +
 * search ONLY (hash stripped). Returns `true` only when pathname or search
 * actually differs — hash-only links and same-URL links never start the bar.
 */
export function shouldStartTopProgressForHref(
  href: string | null | undefined,
  currentPathname: string,
  currentSearch = ""
): boolean {
  if (!href) return false;
  const trimmed = href.trim();
  // Only internal root-relative paths ("/..."); reject external, hash-only "#...", and protocol-relative "//..."
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return false;
  }

  try {
    const parsed = new URL(trimmed, "http://localhost");
    const targetKey = getRouteKey(parsed.pathname, parsed.search);
    const currentKey = getRouteKey(currentPathname, currentSearch);
    return targetKey !== currentKey;
  } catch {
    return false;
  }
}

/**
 * Guards `popstate` events so the bar starts only when pathname or search
 * actually changed compared to the previously tracked route.
 */
export function shouldStartTopProgressForPopState(
  nextPathname: string,
  nextSearch: string,
  prevPathname: string,
  prevSearch: string
): boolean {
  return getRouteKey(nextPathname, nextSearch) !== getRouteKey(prevPathname, prevSearch);
}

/**
 * Continuous exponential ease-out glide from `startPct` toward `capPct` (~80%).
 * Sampled on every `requestAnimationFrame` tick so the bar glides smoothly
 * without stop-start steps, reserving the remaining ~20% for real load completion.
 */
export function computeSmoothGlideWidth(
  elapsedMs: number,
  capPct = TOP_PROGRESS_CAP_PCT,
  startPct = TOP_PROGRESS_GLIDE_START_PCT,
  tauMs = TOP_PROGRESS_GLIDE_TAU_MS
): number {
  const safeCap = Math.max(0, Math.min(99, capPct));
  const safeStart = Math.max(0, Math.min(safeCap, startPct));
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) {
    return safeStart;
  }
  const safeTau =
    Number.isFinite(tauMs) && tauMs > 0 ? tauMs : TOP_PROGRESS_GLIDE_TAU_MS;
  const eased = 1 - Math.exp(-elapsedMs / safeTau);
  const raw = safeStart + (safeCap - safeStart) * eased;
  const clamped = Math.min(safeCap, Math.max(safeStart, raw));
  return Math.round(clamped * 100) / 100;
}

/**
 * Asymptotically advances the bar width toward `capPct` (default 80%).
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
  noopSettleMs?: number;
  safetyTimeoutMs?: number;
}

export type TopProgressFinishReason =
  | "none"
  | "content_ready"
  | "fast_page_settled"
  | "noop_settled"
  | "manual"
  | "safety_timeout";

export interface TopProgressFinishDecision {
  finish: boolean;
  reason: TopProgressFinishReason;
}

/**
 * Pure finish decision for TopProgressBar:
 * - Never finishes while a `[data-route-loading]` skeleton is present (except manual / 60s safety).
 * - Finishes immediately once URL changed AND a previously mounted skeleton unmounts (`content_ready`).
 * - Finishes after `fastPageSettleMs` (~400ms) when URL changed and no skeleton ever appeared (`fast_page_settled`).
 * - When `noopSettleMs` (1500ms) is configured and NO URL change and NO skeleton appeared, finishes as `noop_settled`.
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

  if (input.skeletonPresent) {
    return { finish: false, reason: "none" };
  }

  if (!input.urlChanged) {
    if (
      typeof input.noopSettleMs === "number" &&
      input.noopSettleMs > 0 &&
      input.elapsedSinceStartMs >= input.noopSettleMs
    ) {
      return { finish: true, reason: "noop_settled" };
    }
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
