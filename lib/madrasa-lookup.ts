import { createAdminClient } from "@/lib/supabase/admin";
import { normalizePlatformStatus } from "@/lib/platform-admin";
import { RESERVED_WEBSITE_SLUGS, validateWebsiteSlug } from "@/lib/public-website";
import { RESERVED_SUBDOMAIN_LABELS } from "@/lib/subdomain";

/**
 * Pre-login madrasa lookup for the mobile app (slug verify + name search).
 *
 * Slug source of truth is the same store the public website / subdomain
 * routing uses: `madrasa_settings` (`website / public_website_config`)
 * `setting_value.slug`. The public-website `enabled` flag is intentionally
 * ignored — a madrasa whose website is off must still be findable in the app.
 *
 * Only active madrasas (`madrasas.platform_status` normalizes to `active`)
 * are returned, and only `{ name, slug, logo_url }` ever leaves this module:
 * no tenant id, contact, metadata or any internal field.
 */

export interface MadrasaLookupResult {
  name: string;
  slug: string;
  logo_url: string | null;
}

export const MADRASA_LOOKUP_SEARCH_LIMIT = 10;
export const MADRASA_LOOKUP_MIN_QUERY_LENGTH = 2;
export const MADRASA_LOOKUP_MAX_QUERY_LENGTH = 100;

/** Safety cap on the settings scan (tenant count is far below this today). */
const MAX_SETTINGS_SCAN = 2000;

const WEBSITE_NAMESPACE = "website";
const WEBSITE_SETTING_KEY = "public_website_config";

/**
 * Validates a lookup slug with the existing website-slug rules
 * (`^[a-z0-9]+(?:-[a-z0-9]+)*$`, 2–64 chars, reserved list) plus the
 * reserved subdomain labels (`api`, `platform`, `signup`, `www`, …).
 */
export function validateMadrasaLookupSlug(raw: string): {
  valid: boolean;
  normalized: string;
} {
  const check = validateWebsiteSlug(String(raw || ""));
  if (!check.valid) return { valid: false, normalized: check.normalized };
  if (
    RESERVED_WEBSITE_SLUGS.has(check.normalized) ||
    RESERVED_SUBDOMAIN_LABELS.has(check.normalized)
  ) {
    return { valid: false, normalized: check.normalized };
  }
  return { valid: true, normalized: check.normalized };
}

function sanitizeLogoUrl(raw: unknown): string | null {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (s.startsWith("/")) return s;
  try {
    const u = new URL(s);
    if (u.protocol === "https:" || u.protocol === "http:") return u.toString();
  } catch {
    // not a URL — drop it rather than leaking an arbitrary string
  }
  return null;
}

interface LookupCandidate extends MadrasaLookupResult {
  madrasaId: string;
}

/**
 * Loads every active madrasa that has a valid, non-reserved slug.
 * Mirrors `resolveTenantByWebsiteSlug`'s settings scan; pre-migration safe
 * when `madrasas.platform_status` does not exist yet (treated as active,
 * same as `checkMadrasaPlatformAccess`).
 */
async function loadActiveMadrasaCandidates(
  dbClient?: any
): Promise<LookupCandidate[]> {
  const db = dbClient || (await createAdminClient());

  const { data: settingRows, error: settingsError } = await db
    .from("madrasa_settings")
    .select("madrasa_id, setting_value")
    .eq("namespace", WEBSITE_NAMESPACE)
    .eq("setting_key", WEBSITE_SETTING_KEY)
    .limit(MAX_SETTINGS_SCAN);
  if (settingsError) throw settingsError;
  if (!Array.isArray(settingRows) || settingRows.length === 0) return [];

  const slugByMadrasaId = new Map<string, { slug: string; logoUrl: string | null }>();
  for (const row of settingRows as any[]) {
    const madrasaId = String(row?.madrasa_id || "");
    const val = row?.setting_value;
    if (!madrasaId || !val || typeof val !== "object") continue;
    const check = validateMadrasaLookupSlug(String(val.slug || ""));
    if (!check.valid) continue;
    // First valid slug per madrasa wins; duplicates across madrasas are
    // prevented at save time by isWebsiteSlugAvailable.
    if (!slugByMadrasaId.has(madrasaId)) {
      slugByMadrasaId.set(madrasaId, {
        slug: check.normalized,
        logoUrl: sanitizeLogoUrl(val.logo_url),
      });
    }
  }
  if (slugByMadrasaId.size === 0) return [];

  const ids = Array.from(slugByMadrasaId.keys());
  let madrasaRows: any[] = [];
  const withStatus = await db
    .from("madrasas")
    .select("id, name, logo_url, platform_status")
    .in("id", ids);
  if (withStatus.error) {
    if (!/column|schema cache|does not exist/i.test(String(withStatus.error.message || ""))) {
      throw withStatus.error;
    }
    const fallback = await db.from("madrasas").select("id, name, logo_url").in("id", ids);
    if (fallback.error) throw fallback.error;
    madrasaRows = Array.isArray(fallback.data) ? fallback.data : [];
  } else {
    madrasaRows = Array.isArray(withStatus.data) ? withStatus.data : [];
  }

  const candidates: LookupCandidate[] = [];
  const seenSlugs = new Set<string>();
  for (const row of madrasaRows) {
    const madrasaId = String(row?.id || "");
    const slugInfo = slugByMadrasaId.get(madrasaId);
    if (!slugInfo) continue;
    if (normalizePlatformStatus(row?.platform_status) !== "active") continue;
    if (seenSlugs.has(slugInfo.slug)) continue;
    seenSlugs.add(slugInfo.slug);
    candidates.push({
      madrasaId,
      name: String(row?.name || "").trim(),
      slug: slugInfo.slug,
      logo_url: slugInfo.logoUrl || sanitizeLogoUrl(row?.logo_url),
    });
  }
  return candidates;
}

function toPublicResult(candidate: LookupCandidate): MadrasaLookupResult {
  return { name: candidate.name, slug: candidate.slug, logo_url: candidate.logo_url };
}

/**
 * Slug verify: returns the active madrasa for an exact slug, or `null`
 * when the slug is unknown OR the madrasa is not active (the two cases are
 * deliberately indistinguishable to the caller).
 */
export async function lookupMadrasaBySlug(
  normalizedSlug: string,
  dbClient?: any
): Promise<MadrasaLookupResult | null> {
  const candidates = await loadActiveMadrasaCandidates(dbClient);
  const match = candidates.find((c) => c.slug === normalizedSlug);
  return match ? toPublicResult(match) : null;
}

/**
 * Name search: case-insensitive substring match on madrasa name (slug
 * substring also matches, so typing part of a slug works). Ranked exact
 * slug → name prefix → slug prefix → name, capped at
 * `MADRASA_LOOKUP_SEARCH_LIMIT` (10).
 */
export async function searchMadrasasByName(
  rawQuery: string,
  dbClient?: any
): Promise<MadrasaLookupResult[]> {
  const query = String(rawQuery || "").trim().toLowerCase();
  if (query.length < MADRASA_LOOKUP_MIN_QUERY_LENGTH) return [];

  const candidates = await loadActiveMadrasaCandidates(dbClient);
  const ranked = candidates
    .map((candidate) => {
      const name = candidate.name.toLowerCase();
      let rank = -1;
      if (candidate.slug === query) rank = 0;
      else if (name.startsWith(query)) rank = 1;
      else if (candidate.slug.startsWith(query)) rank = 2;
      else if (name.includes(query) || candidate.slug.includes(query)) rank = 3;
      return { candidate, rank };
    })
    .filter((entry) => entry.rank >= 0)
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        a.candidate.name.localeCompare(b.candidate.name) ||
        a.candidate.slug.localeCompare(b.candidate.slug)
    )
    .slice(0, MADRASA_LOOKUP_SEARCH_LIMIT);

  return ranked.map((entry) => toPublicResult(entry.candidate));
}

/**
 * In-memory sliding-window rate limit for the lookup endpoint, keyed by
 * client IP (the `x-api-key` is a single shared app key, so per-key
 * limiting would throttle every install together). Same local-Map pattern
 * as `app/api/demo-request`; per-instance only, which is acceptable as an
 * enumeration brake on top of the api-key guard.
 */
export const MADRASA_LOOKUP_RATE_LIMIT = 30;
export const MADRASA_LOOKUP_RATE_WINDOW_MS = 60 * 1000;
const MAX_RATE_LIMIT_KEYS = 10000;

const rateLimitHits = new Map<string, number[]>();

export function checkMadrasaLookupRateLimit(
  clientKey: string,
  now: number = Date.now()
): { allowed: boolean; retryAfterSeconds: number } {
  const key = clientKey || "unknown";
  const hits = (rateLimitHits.get(key) || []).filter(
    (t) => now - t < MADRASA_LOOKUP_RATE_WINDOW_MS
  );
  if (hits.length >= MADRASA_LOOKUP_RATE_LIMIT) {
    rateLimitHits.set(key, hits);
    const retryAfterMs = MADRASA_LOOKUP_RATE_WINDOW_MS - (now - hits[0]);
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
    };
  }
  hits.push(now);
  if (rateLimitHits.size >= MAX_RATE_LIMIT_KEYS && !rateLimitHits.has(key)) {
    // Bound memory under IP-spoofing floods: drop expired buckets first.
    for (const [k, v] of rateLimitHits) {
      if (v.every((t) => now - t >= MADRASA_LOOKUP_RATE_WINDOW_MS)) {
        rateLimitHits.delete(k);
      }
    }
  }
  rateLimitHits.set(key, hits);
  return { allowed: true, retryAfterSeconds: 0 };
}

/** Test-only reset so unit tests do not leak limiter state between cases. */
export function resetMadrasaLookupRateLimitForTests(): void {
  rateLimitHits.clear();
}

export function madrasaLookupClientKey(req: {
  headers: { get(name: string): string | null };
}): string {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "unknown";
}
