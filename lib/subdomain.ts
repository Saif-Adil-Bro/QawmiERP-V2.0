/**
 * Pure host -> tenant-subdomain parsing and middleware routing decision helpers
 * for per-madrasa subdomains (e.g. `<slug>.qawmierp.shop`) — FOLLOWUP81.
 *
 * When `SUBDOMAIN_BASE_DOMAIN` is unset or empty, all subdomain behaviour is
 * completely inert (`getSubdomainBaseDomain()` returns `null`).
 */

export const PLATFORM_SUBDOMAIN_LABEL = "platform";
export const SIGNUP_SUBDOMAIN_LABEL = "signup";

export const RESERVED_SUBDOMAIN_LABELS = new Set<string>([
  "www",
  "mail",
  "ftp",
  "api",
  "app",
  "admin",
  "static",
  "assets",
  PLATFORM_SUBDOMAIN_LABEL,
  SIGNUP_SUBDOMAIN_LABEL,
]);

export const SUBDOMAIN_HEADER_NAME = "x-tenant-subdomain";
export const HOST_ROLE_HEADER_NAME = "x-qawmi-host-role";
export const SUBDOMAIN_MISMATCH_REWRITE_PATH = "/auth/tenant-mismatch";
export const PLATFORM_LOGIN_INTERNAL_PATH = "/platform-login";
export const PLATFORM_NOT_FOUND_INTERNAL_PATH = "/platform-not-found";
export const SIGNUP_PORTAL_INTERNAL_PATH = "/signup-portal";

export type SubdomainHostRole = "default" | "platform" | "signup" | "tenant";

const PUBLIC_SUBDOMAIN_EXACT_PATHS = new Set<string>([
  "/notices",
  "/ifta",
  "/gallery",
  "/teachers",
  "/students",
  "/results",
]);

const GUARDED_TENANT_PAGE_PREFIXES = [
  "/dashboard",
  "/portal",
  "/teacher-portal",
  "/platform",
] as const;

/**
 * Normalizes a configured base domain (e.g. `"qawmierp.shop"`).
 * Returns `null` if unset, empty, whitespace, an IP literal, `localhost`, or malformed.
 */
export function normalizeBaseDomain(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  let cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;

  // Strip optional leading dot (e.g. ".qawmierp.shop")
  if (cleaned.startsWith(".")) {
    cleaned = cleaned.slice(1);
  }
  if (!cleaned) return null;

  // Reject protocols, paths, ports, spaces, or invalid characters
  if (
    cleaned.includes("://") ||
    cleaned.includes("/") ||
    cleaned.includes(":") ||
    cleaned.includes(" ") ||
    cleaned.includes("\t") ||
    cleaned === "localhost"
  ) {
    return null;
  }

  // Must contain at least two valid DNS labels (e.g. "qawmierp.shop")
  const labels = cleaned.split(".");
  if (labels.length < 2) return null;

  // Reject pure numeric TLD / IPv4 literals
  if (/^\d+$/.test(labels[labels.length - 1])) return null;

  for (const label of labels) {
    if (!isValidDnsLabel(label)) return null;
  }

  return cleaned;
}

/**
 * Reads `process.env.SUBDOMAIN_BASE_DOMAIN` (server-side only, never `NEXT_PUBLIC_`).
 * Returns `null` when unset or empty, disabling all subdomain behaviour.
 */
export function getSubdomainBaseDomain(
  envVal: string | null | undefined = process.env.SUBDOMAIN_BASE_DOMAIN
): string | null {
  return normalizeBaseDomain(envVal);
}

function isValidDnsLabel(label: string): boolean {
  if (!label || label.length > 63) return false;
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label);
}

function isIpLiteral(hostname: string): boolean {
  // IPv4 dotted quad or numeric-only labels
  if (/^\d+(?:\.\d+){3}$/.test(hostname)) return true;
  // IPv6 contains colons or brackets
  if (hostname.includes(":") || hostname.includes("[") || hostname.includes("]")) {
    return true;
  }
  return false;
}

/**
 * Extracts a single clean host header value from `x-forwarded-host` or `host`.
 * If `x-forwarded-host` contains a comma-separated proxy list, takes the first entry.
 */
export function extractHostFromHeaders(
  headersLike: { get(name: string): string | null } | null | undefined
): string | null {
  if (!headersLike || typeof headersLike.get !== "function") return null;
  const forwarded = headersLike.get("x-forwarded-host");
  if (forwarded && forwarded.trim()) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const host = headersLike.get("host");
  if (host && host.trim()) {
    return host.trim();
  }
  return null;
}

function extractSingleBaseDomainLabel(
  host: string | null | undefined,
  baseDomain: string | null | undefined
): string | null {
  const normalizedBase = normalizeBaseDomain(baseDomain);
  if (!normalizedBase) return null;

  if (typeof host !== "string") return null;
  const trimmedHost = host.trim().toLowerCase();
  if (!trimmedHost) return null;

  // Reject any host with whitespace, slashes, commas, query/hash, or userinfo
  if (/[\s/,?#@\\]/.test(trimmedHost)) {
    return null;
  }

  // Strip optional `:port` (strictly digits after a single colon)
  let hostname = trimmedHost;
  const colonIdx = trimmedHost.indexOf(":");
  if (colonIdx !== -1) {
    // Multiple colons (e.g. IPv6) or brackets -> not a domain host
    if (trimmedHost.indexOf(":", colonIdx + 1) !== -1) {
      return null;
    }
    const portPart = trimmedHost.slice(colonIdx + 1);
    if (!/^\d{1,5}$/.test(portPart)) {
      return null;
    }
    const portNum = Number(portPart);
    if (portNum < 1 || portNum > 65535) {
      return null;
    }
    hostname = trimmedHost.slice(0, colonIdx);
  }

  if (!hostname || hostname === "localhost" || isIpLiteral(hostname)) {
    return null;
  }

  // Apex domain does not match a subdomain label
  if (hostname === normalizedBase) {
    return null;
  }

  const suffix = `.${normalizedBase}`;
  if (!hostname.endsWith(suffix)) {
    return null;
  }

  const label = hostname.slice(0, hostname.length - suffix.length);
  // Reject multi-label prefixes (e.g. "a.b") or empty prefixes
  if (!label || label.includes(".")) {
    return null;
  }

  if (!isValidDnsLabel(label)) {
    return null;
  }

  return label;
}

export interface SubdomainHostClassification {
  role: SubdomainHostRole;
  slug: string | null;
}

/**
 * Classifies a request host against `baseDomain`:
 * - `platform.<baseDomain>` -> `{ role: "platform", slug: null }`
 * - `signup.<baseDomain>`   -> `{ role: "signup", slug: null }`
 * - `<tenant>.<baseDomain>` (non-reserved) -> `{ role: "tenant", slug: "<tenant>" }`
 * - Everything else (or when `baseDomain` is unset) -> `{ role: "default", slug: null }`
 */
export function classifySubdomainHost(
  host: string | null | undefined,
  baseDomain: string | null | undefined
): SubdomainHostClassification {
  const label = extractSingleBaseDomainLabel(host, baseDomain);
  if (!label) {
    return { role: "default", slug: null };
  }
  if (label === PLATFORM_SUBDOMAIN_LABEL) {
    return { role: "platform", slug: null };
  }
  if (label === SIGNUP_SUBDOMAIN_LABEL) {
    return { role: "signup", slug: null };
  }
  if (RESERVED_SUBDOMAIN_LABELS.has(label)) {
    return { role: "default", slug: null };
  }
  return { role: "tenant", slug: label };
}

/**
 * Resolves the tenant slug from a `Host` header against `baseDomain`, or returns `null`.
 *
 * Rules:
 * - Lowercase, strip `:port`
 * - Must have exactly ONE label before `baseDomain` (`<slug>.<baseDomain>`)
 * - Reserved labels (`www`, `mail`, `ftp`, `api`, `app`, `admin`, `static`, `assets`, `platform`, `signup`) return `null`
 * - Apex (`qawmierp.shop`), multi-label (`a.b.qawmierp.shop`), IP, `localhost`,
 *   other domains, or malformed hosts return `null`.
 */
export function parseTenantSubdomain(
  host: string | null | undefined,
  baseDomain: string | null | undefined
): string | null {
  const classified = classifySubdomainHost(host, baseDomain);
  return classified.role === "tenant" ? classified.slug : null;
}

/** Returns `https://signup.<baseDomain>` when `baseDomain` is configured, else `null`. */
export function getSignupHostUrl(
  baseDomain: string | null | undefined = getSubdomainBaseDomain()
): string | null {
  const norm = normalizeBaseDomain(baseDomain);
  return norm ? `https://${SIGNUP_SUBDOMAIN_LABEL}.${norm}` : null;
}

/** Returns `https://platform.<baseDomain>` when `baseDomain` is configured, else `null`. */
export function getPlatformHostUrl(
  baseDomain: string | null | undefined = getSubdomainBaseDomain()
): string | null {
  const norm = normalizeBaseDomain(baseDomain);
  return norm ? `https://${PLATFORM_SUBDOMAIN_LABEL}.${norm}` : null;
}

/** Returns `https://<slug>.<baseDomain>` when both `slug` and `baseDomain` are valid, else `null`. */
export function getTenantSubdomainUrl(
  slug: string | null | undefined,
  baseDomain: string | null | undefined = getSubdomainBaseDomain()
): string | null {
  const normBase = normalizeBaseDomain(baseDomain);
  const cleanSlug = typeof slug === "string" ? slug.trim().toLowerCase() : "";
  if (
    !normBase ||
    !cleanSlug ||
    !isValidDnsLabel(cleanSlug) ||
    RESERVED_SUBDOMAIN_LABELS.has(cleanSlug)
  ) {
    return null;
  }
  return `https://${cleanSlug}.${normBase}`;
}

/**
 * Resolves the canonical redirect destination for legacy `/signup` and `/register` routes:
 * - When `SUBDOMAIN_BASE_DOMAIN` is configured: `https://signup.<baseDomain>`
 * - When unset (local dev): `/signup-portal`
 */
export function resolveSignupRedirectTarget(
  baseDomain: string | null | undefined = getSubdomainBaseDomain()
): string {
  return getSignupHostUrl(baseDomain) || SIGNUP_PORTAL_INTERNAL_PATH;
}

function normalizePathname(pathname: string): string {
  const raw = String(pathname || "/").trim();
  if (!raw || raw === "/") return "/";
  const withLeadingSlash = raw.startsWith("/") ? raw : `/${raw}`;
  // Strip trailing slash for non-root paths
  return withLeadingSlash.length > 1 && withLeadingSlash.endsWith("/")
    ? withLeadingSlash.replace(/\/+$/, "")
    : withLeadingSlash;
}

function isSameOrChildPath(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * Returns true if `pathname` is an `/api` or `/api/*` route.
 * `/api/*` routes must NEVER be rewritten or host-guarded.
 */
export function isApiPath(pathname: string): boolean {
  const norm = normalizePathname(pathname);
  return isSameOrChildPath(norm, "/api");
}

/**
 * Maps a public-website path on a tenant subdomain to its canonical `/s/<slug>...`
 * rewrite destination, or returns `null` if the path should not be rewritten.
 *
 * Supported public-site paths:
 * - `/`               -> `/s/<slug>`
 * - `/notices`        -> `/s/<slug>/notices`
 * - `/notice/<id>`    -> `/s/<slug>/notice/<id>`
 * - `/ifta`           -> `/s/<slug>/ifta`
 * - `/gallery`        -> `/s/<slug>/gallery`
 * - `/teachers`       -> `/s/<slug>/teachers`
 * - `/students`       -> `/s/<slug>/students`
 * - `/p/<pageSlug>`   -> `/s/<slug>/p/<pageSlug>`
 */
export function resolveSubdomainPublicRewrite(
  pathname: string,
  slug: string | null | undefined
): string | null {
  const cleanSlug = typeof slug === "string" ? slug.trim().toLowerCase() : "";
  if (!cleanSlug || !isValidDnsLabel(cleanSlug) || RESERVED_SUBDOMAIN_LABELS.has(cleanSlug)) {
    return null;
  }

  const norm = normalizePathname(pathname);

  // Never rewrite API routes or canonical /s/* routes
  if (isApiPath(norm) || isSameOrChildPath(norm, "/s")) {
    return null;
  }

  if (norm === "/") {
    return `/s/${cleanSlug}`;
  }

  if (PUBLIC_SUBDOMAIN_EXACT_PATHS.has(norm)) {
    return `/s/${cleanSlug}${norm}`;
  }

  if (/^\/notice\/[^/]+$/.test(norm)) {
    return `/s/${cleanSlug}${norm}`;
  }

  if (/^\/p\/[^/]+$/.test(norm)) {
    return `/s/${cleanSlug}${norm}`;
  }

  return null;
}

/**
 * Returns true for authenticated dashboard/portal page routes that must enforce
 * tenant match on a tenant subdomain (`/dashboard/*`, `/portal/*`, `/teacher-portal/*`, `/platform/*`).
 *
 * Excludes `/api/*`, `/login`, `/auth/*`, `/s/*`, `/portal/donate` (which redirects to `/donate`), etc.
 */
export function isSubdomainTenantGuardedPath(pathname: string): boolean {
  const norm = normalizePathname(pathname);
  if (isApiPath(norm)) return false;
  if (isSameOrChildPath(norm, "/login")) return false;
  if (isSameOrChildPath(norm, "/auth")) return false;
  if (isSameOrChildPath(norm, "/s")) return false;
  if (isSameOrChildPath(norm, "/portal/donate")) return false;

  return GUARDED_TENANT_PAGE_PREFIXES.some((prefix) => isSameOrChildPath(norm, prefix));
}

export type SubdomainRequestDecision =
  | {
      action: "pass";
      slug: string | null;
    }
  | {
      action: "rewrite-public";
      slug: string;
      rewritePath: string;
    }
  | {
      action: "mismatch-block";
      slug: string;
      rewritePath: string;
    };

/**
 * Pure decision helper for middleware / guard evaluation on an incoming request.
 *
 * - Returns `{ action: "pass", slug: null }` when not on a tenant subdomain (or when `baseDomain` is unset).
 * - Never rewrites or blocks `/api/*` routes.
 * - Rewrites public-site paths (`/`, `/notices`, `/notice/<id>`, `/ifta`, `/gallery`, `/teachers`, `/students`, `/p/<page>`)
 *   to `/s/<slug>...`.
 * - On guarded dashboard/portal page routes when a signed-in user's `sessionMadrasaId` is present,
 *   blocks with `mismatch-block` if `subdomainMadrasaId` is missing or does not equal `sessionMadrasaId`.
 */
export function evaluateSubdomainRequest(params: {
  host: string | null | undefined;
  baseDomain: string | null | undefined;
  pathname: string;
  sessionMadrasaId?: string | null;
  subdomainMadrasaId?: string | null;
}): SubdomainRequestDecision {
  const slug = parseTenantSubdomain(params.host, params.baseDomain);
  if (!slug) {
    return { action: "pass", slug: null };
  }

  const normPath = normalizePathname(params.pathname);

  // Never rewrite or host-guard /api/* routes (SSLCommerz callbacks/IPN, webhooks, cron, auth APIs)
  if (isApiPath(normPath)) {
    return { action: "pass", slug };
  }

  const publicRewrite = resolveSubdomainPublicRewrite(normPath, slug);
  if (publicRewrite) {
    return {
      action: "rewrite-public",
      slug,
      rewritePath: publicRewrite,
    };
  }

  const sessionTenant =
    typeof params.sessionMadrasaId === "string" && params.sessionMadrasaId.trim()
      ? params.sessionMadrasaId.trim()
      : null;

  if (sessionTenant && isSubdomainTenantGuardedPath(normPath)) {
    const targetTenant =
      typeof params.subdomainMadrasaId === "string" && params.subdomainMadrasaId.trim()
        ? params.subdomainMadrasaId.trim()
        : null;

    if (!targetTenant || targetTenant !== sessionTenant) {
      return {
        action: "mismatch-block",
        slug,
        rewritePath: SUBDOMAIN_MISMATCH_REWRITE_PATH,
      };
    }
  }

  return { action: "pass", slug };
}

export interface SubdomainTenantPrecedenceResult {
  effectiveIdentifier: string | null;
  isSubdomainLocked: boolean;
  overrodeParam: boolean;
}

/**
 * Pure precedence resolver for public tenant-scoped links (`/donate`, `/admission`) — FOLLOWUP82:
 *
 * - When `subdomainMadrasaId` is resolved server-side from a tenant subdomain host:
 *   (a) missing `queryParam` -> fills with `subdomainMadrasaId` (never falls back to default madrasa)
 *   (b) matching `queryParam` -> preserves `subdomainMadrasaId`
 *   (c) conflicting `queryParam` -> host wins (`subdomainMadrasaId` overrides `queryParam`)
 *   and sets `isSubdomainLocked: true`.
 * - When `subdomainMadrasaId` is null/empty (non-subdomain host), returns `queryParam`
 *   unchanged with `isSubdomainLocked: false`.
 */
export function resolveSubdomainTenantPrecedence(
  subdomainMadrasaId: string | null | undefined,
  queryParam: string | null | undefined
): SubdomainTenantPrecedenceResult {
  const hostTenant =
    typeof subdomainMadrasaId === "string" && subdomainMadrasaId.trim()
      ? subdomainMadrasaId.trim()
      : null;
  const cleanParam =
    typeof queryParam === "string" && queryParam.trim() ? queryParam.trim() : null;

  if (hostTenant) {
    const overrodeParam =
      cleanParam !== null && cleanParam.toLowerCase() !== hostTenant.toLowerCase();
    return {
      effectiveIdentifier: hostTenant,
      isSubdomainLocked: true,
      overrodeParam,
    };
  }

  return {
    effectiveIdentifier: cleanParam,
    isSubdomainLocked: false,
    overrodeParam: false,
  };
}

export type SpecialHostDecision =
  | {
      role: "default" | "tenant";
      action: "continue";
    }
  | {
      role: "signup";
      action: "rewrite";
      rewritePath: string;
    }
  | {
      role: "signup";
      action: "pass";
    }
  | {
      role: "signup";
      action: "redirect-root";
      redirectPath: "/";
    }
  | {
      role: "signup";
      action: "not-found-api";
    }
  | {
      role: "platform";
      action: "rewrite";
      rewritePath: string;
    }
  | {
      role: "platform";
      action: "pass";
    }
  | {
      role: "platform";
      action: "redirect-root";
      redirectPath: "/";
    }
  | {
      role: "platform";
      action: "not-found-page";
      rewritePath: string;
    }
  | {
      role: "platform";
      action: "not-found-api";
    };

/**
 * Pure middleware host-scoping helper for dedicated hosts:
 *
 * 1. `signup.<baseDomain>` (FOLLOWUP85 Part A):
 *    - `/` -> rewrite to `/signup-portal` (registration application form only)
 *    - `/signup-portal` -> pass
 *    - `/api/*` -> 404 (never serve tenant APIs on the signup host)
 *    - Every other path -> redirect to `/` (the application form)
 *
 * 2. `platform.<baseDomain>` (FOLLOWUP85 Part B):
 *    - `/` -> rewrite to `/platform-login` (standalone platform admin login)
 *    - `/platform-login`, `/platform`, `/platform/*` -> pass
 *    - `/login` -> redirect to `/` (platform login)
 *    - `/api/*` -> 404 (no tenant APIs reachable from platform host)
 *    - Every other path (`/dashboard`, `/portal`, `/teacher-portal`, `/s/*`,
 *      `/donate`, `/admission`, `/pay`, `/verify`, `/signup`, `/register`, etc.)
 *      -> neutral 404 (`/platform-not-found`)
 *
 * Completely inert (`action: "continue"`) when `baseDomain` is unset or host is
 * neither `signup.<baseDomain>` nor `platform.<baseDomain>`.
 */
export function evaluateSpecialHostRequest(params: {
  host: string | null | undefined;
  baseDomain: string | null | undefined;
  pathname: string;
}): SpecialHostDecision {
  const classified = classifySubdomainHost(params.host, params.baseDomain);
  if (classified.role === "default" || classified.role === "tenant") {
    return { role: classified.role, action: "continue" };
  }

  const normPath = normalizePathname(params.pathname);

  if (classified.role === "signup") {
    // Sole public API exception: promo demo-request intake (no tenant data).
    if (normPath === "/api/demo-request") {
      return { role: "signup", action: "pass" };
    }
    if (isApiPath(normPath)) {
      return { role: "signup", action: "not-found-api" };
    }
    if (normPath === "/") {
      return {
        role: "signup",
        action: "rewrite",
        rewritePath: SIGNUP_PORTAL_INTERNAL_PATH,
      };
    }
    if (normPath === SIGNUP_PORTAL_INTERNAL_PATH) {
      return { role: "signup", action: "pass" };
    }
    return { role: "signup", action: "redirect-root", redirectPath: "/" };
  }

  // classified.role === "platform"
  if (isApiPath(normPath)) {
    return { role: "platform", action: "not-found-api" };
  }
  if (normPath === "/") {
    return {
      role: "platform",
      action: "rewrite",
      rewritePath: PLATFORM_LOGIN_INTERNAL_PATH,
    };
  }
  if (
    normPath === PLATFORM_LOGIN_INTERNAL_PATH ||
    isSameOrChildPath(normPath, "/platform")
  ) {
    return { role: "platform", action: "pass" };
  }
  if (isSameOrChildPath(normPath, "/login")) {
    return { role: "platform", action: "redirect-root", redirectPath: "/" };
  }
  return {
    role: "platform",
    action: "not-found-page",
    rewritePath: PLATFORM_NOT_FOUND_INTERNAL_PATH,
  };
}

