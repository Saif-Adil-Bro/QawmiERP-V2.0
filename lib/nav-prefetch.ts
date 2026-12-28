/**
 * Navigation prefetch policy for instant route switching without prefetch congestion.
 *
 * Strategy:
 * - Primary high-frequency routes use Next.js default partial prefetch (`prefetch={undefined}`),
 *   which warms only the route segment's `loading.tsx` boundary in Router Cache without running
 *   heavy dynamic page queries.
 * - Secondary routes use `prefetch={false}` to prevent 70+ sidebar links from firing a prefetch
 *   storm on initial mount, and warm on hover/focus intent via `router.prefetch(href)`.
 */

export const PRIMARY_PREFETCH_ROUTES: ReadonlySet<string> = new Set([
  // Dashboard primary routes
  "/dashboard",
  "/dashboard/students",
  "/dashboard/attendance",
  "/dashboard/accounting",
  "/dashboard/exams",
  "/dashboard/hifz",
  "/dashboard/library",
  "/dashboard/settings",
  "/dashboard/communication/messages",
  // Guardian/Student portal primary routes
  "/portal",
  "/portal/attendance",
  "/portal/fees",
  "/portal/exams",
  "/portal/messages",
  // Teacher portal primary routes
  "/teacher-portal",
  "/teacher-portal/attendance",
  "/teacher-portal/hifz",
  "/teacher-portal/exams",
  "/teacher-portal/messages",
]);

/**
 * Strips query string, hash fragment, and trailing slash to match canonical route paths.
 */
export function normalizeNavPrefetchHref(href: string | null | undefined): string {
  if (!href) return "";
  const trimmed = href.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return "";
  const clean = trimmed.split("#")[0].split("?")[0];
  if (clean.length > 1 && clean.endsWith("/")) {
    return clean.slice(0, -1);
  }
  return clean;
}

/**
 * Returns `true` when the link should use Next.js automatic viewport partial prefetch.
 * Returns `false` when the link should defer prefetch until hover/focus intent.
 */
export function shouldAutoPrefetchRoute(href: string | null | undefined): boolean {
  const normalized = normalizeNavPrefetchHref(href);
  if (!normalized) return false;
  return PRIMARY_PREFETCH_ROUTES.has(normalized);
}
