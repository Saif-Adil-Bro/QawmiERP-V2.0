/**
 * Pure animation & formatting helpers for the public madrasa website (/s/[slug])
 * — FOLLOWUP64. Kept framework-free so they are directly unit-testable.
 */

const BANGLA_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];

/**
 * Cubic ease-out curve: fast initial progress, smooth deceleration into final value.
 */
export function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
  return 1 - Math.pow(1 - clamped, 3);
}

/**
 * Converts a non-negative integer count-up step into Bengali numerals
 * (e.g. 0 -> "০", 12 -> "১২", 2010 -> "২০১০").
 */
export function formatBanglaCountStep(value: number): string {
  const safe = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  return String(safe).replace(/[0-9]/g, (d) => BANGLA_DIGITS[Number(d)]);
}

/**
 * Parses a numeric stat value from ASCII or Bengali digits (e.g. "২০১০" -> 2010).
 * Returns `null` if the string contains non-digit characters (e.g. "১৯৯৫ ইং").
 */
export function parseNumericStatValue(
  raw: string | number | null | undefined
): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : null;
  }
  const str = String(raw || "").trim();
  if (!str) return null;
  const ascii = str.replace(/[০-৯]/g, (d) =>
    String("০১২৩৪৫৬৭৮৯".indexOf(d))
  );
  if (!/^\d+$/.test(ascii)) return null;
  const parsed = Number.parseInt(ascii, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * Computes the integer value at normalised progress `p` in [0, 1] for a count-up
 * from 0 to `target` using an ease-out curve. Guarantees exact `0` at start and
 * exact `target` at completion.
 */
export function computeCountUpValue(target: number, progress: number): number {
  const safeTarget = Number.isFinite(target) && target > 0 ? Math.floor(target) : 0;
  if (progress <= 0) return 0;
  if (progress >= 1) return safeTarget;
  return Math.round(safeTarget * easeOutCubic(progress));
}

/**
 * Computes a gentle, capped stagger delay (ms) for card grid items.
 */
export function computeStaggerDelayMs(
  index: number,
  stepMs = 70,
  maxMs = 420
): number {
  if (!Number.isFinite(index) || index <= 0) return 0;
  return Math.min(Math.floor(index) * stepMs, maxMs);
}

/**
 * Pure once-only reveal controller: ensures an IntersectionObserver callback
 * triggers reveal at most once and never re-hides on subsequent scroll events.
 */
export function createOnceRevealController(onReveal: () => void): {
  trigger: (isIntersecting: boolean) => boolean;
  isRevealed: () => boolean;
} {
  let revealed = false;
  return {
    trigger(isIntersecting: boolean) {
      if (revealed || !isIntersecting) return false;
      revealed = true;
      onReveal();
      return true;
    },
    isRevealed() {
      return revealed;
    },
  };
}
