/**
 * Shared madrasa logo resolver (server-side).
 *
 * Root cause this fixes: a madrasa logo can live in three different stores,
 * and different surfaces read different ones, so the mobile app showed the
 * fallback icon everywhere even though the logo exists:
 *   1. `madrasas.logo_url` column
 *   2. madrasa metadata `meta.logo_url` — this is where the web settings
 *      screen actually writes it (`updateMadrasaDetails` in
 *      app/actions/tenant.ts stores it only in the metadata payload, and
 *      `getMadrasaInfo` / `getMadrasaDetails` read only `meta.logo_url`).
 *      Verified in production 2027-01-02: the real madrasa has
 *      column_logo=false, meta_logo=true (an https image URL), while the
 *      portal snapshot / auth responses read only the column.
 *   3. public website config `madrasa_settings`
 *      (`website / public_website_config`) `setting_value.logo_url` —
 *      written by the website settings panel.
 *
 * Precedence: column -> meta -> website config. This matches the existing
 * web behaviour of `fetchMadrasaBaseProfile` in lib/public-website-server.ts
 * (column first, then metadata), with the website-specific logo only as the
 * last fallback for app identity surfaces (the public website itself still
 * lets its own config win there). A value that fails sanitizing never blocks
 * the next source: a broken column URL falls through to meta, and so on.
 * `updateMadrasaDetails` now also syncs the column on save so the column
 * cannot stay stale after a web logo change.
 *
 * Sanitizing: only http(s) URLs and root-relative paths (`/uploads/...`)
 * are returned. Relative paths are turned into absolute URLs by
 * `mobileSuccess`/`deepResolveMediaUrls` in lib/mobile-api.ts, which every
 * mobile route using this resolver already passes the request to.
 * `data:` URLs are deliberately dropped (fall through to the next source):
 * the Android image loader cannot be relied on to render a data URI as a
 * network URL, the payload would bloat every response, and the upload
 * pipeline already forbids data-URL fallbacks (lib/upload-server.ts).
 * Protocol-relative (`//host/...`), other schemes (`javascript:`, `file:`),
 * bare relative paths and over-long strings are likewise dropped rather
 * than sent to the app as a broken/unsafe URL.
 */

const MAX_LOGO_URL_LENGTH = 2048;

const WEBSITE_NAMESPACE = "website";
const WEBSITE_SETTING_KEY = "public_website_config";

/** Returns a safe logo URL, or null when the value is unusable. */
export function sanitizeMadrasaLogoUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s || s.length > MAX_LOGO_URL_LENGTH) return null;
  // Root-relative path only; `//host/...` is protocol-relative (external).
  if (s.startsWith("/") && !s.startsWith("//")) {
    // Reject whitespace/control characters that would break the URL.
    if (/[\s\u0000-\u001f\u007f]/.test(s)) return null;
    return s;
  }
  try {
    const u = new URL(s);
    if (u.protocol === "https:" || u.protocol === "http:") return u.toString();
  } catch {
    // not a URL — drop it rather than leaking an arbitrary string
  }
  return null;
}

export interface MadrasaLogoSources {
  /** `madrasas.logo_url` column value. */
  columnLogoUrl?: unknown;
  /** Effective metadata `meta.logo_url` value. */
  metaLogoUrl?: unknown;
  /** Public website config `setting_value.logo_url` value. */
  websiteLogoUrl?: unknown;
}

/**
 * Pure precedence resolver: column -> meta -> website config, sanitizing
 * each candidate and falling through on an unusable value. Returns null
 * when no source holds a usable logo (app renders its fallback icon).
 */
export function resolveMadrasaLogoUrl(sources: MadrasaLogoSources): string | null {
  return (
    sanitizeMadrasaLogoUrl(sources.columnLogoUrl) ??
    sanitizeMadrasaLogoUrl(sources.metaLogoUrl) ??
    sanitizeMadrasaLogoUrl(sources.websiteLogoUrl)
  );
}

/**
 * Effective `meta.logo_url` from the two physical metadata stores, using the
 * same merge precedence as `readMergedMetaStore` (lib/madrasa-store.ts):
 * the legacy `registration_no` JSON blob overrides the dedicated
 * `metadata` column key-by-key. So when the legacy blob carries its own
 * `logo_url` key (even an empty string = logo cleared), that value wins
 * over the dedicated column; otherwise the dedicated value applies.
 */
export function metaLogoUrlFromStores(
  dedicatedMetaLogoUrl: unknown,
  legacyRegistrationNo: unknown,
): unknown {
  if (typeof legacyRegistrationNo === "string") {
    const trimmed = legacyRegistrationNo.trimStart();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && "logo_url" in parsed) {
          return parsed.logo_url;
        }
      } catch {
        // Corrupt legacy blob — fall back to the dedicated column value.
      }
    }
  }
  return dedicatedMetaLogoUrl;
}

/** `logo_url` out of a website-config `setting_value` (object or JSON string). */
export function websiteLogoUrlFromSettingValue(settingValue: unknown): unknown {
  let val: unknown = settingValue;
  if (typeof val === "string") {
    try {
      val = JSON.parse(val);
    } catch {
      return null;
    }
  }
  if (val && typeof val === "object") {
    return (val as Record<string, unknown>).logo_url;
  }
  return null;
}

export interface KnownMadrasaLogoSources {
  /** Column value the caller already loaded (skips re-reading it). */
  columnLogoUrl?: unknown;
  /** Effective meta value the caller already loaded. */
  metaLogoUrl?: unknown;
  /**
   * True when `metaLogoUrl` is authoritative (caller already loaded the
   * merged metadata), so no metadata query is needed even when it is empty.
   */
  metaKnown?: boolean;
  /** Website-config value the caller already loaded. */
  websiteLogoUrl?: unknown;
  /** True when `websiteLogoUrl` is authoritative, even when empty. */
  websiteKnown?: boolean;
}

function isMissingColumnError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || "");
  if (code === "42703" || code === "PGRST204") return true;
  return /column|schema cache|does not exist/i.test(String(error.message || ""));
}

/**
 * Loads the missing logo sources for ONE tenant and resolves them.
 *
 * Tenant guard: every query is scoped to `madrasaId`, which callers must
 * take from the authenticated session / verified tenant context (or, for
 * pre-login lookup, from the active-madrasa candidate list) — never from
 * client input. Only the logo fields are selected; the metadata blob
 * itself never leaves this module.
 *
 * Cost: a usable column logo returns immediately with no extra query.
 * Otherwise one targeted `madrasas` row read (dedicated metadata logo via
 * JSON extraction + the legacy blob, parsed here for `logo_url` only),
 * and only if that also fails, one targeted website-config read.
 * Fail-soft: any lookup error resolves to the next source / null, never
 * throws into the calling route.
 */
export async function fetchMadrasaLogoUrl(
  db: any,
  madrasaId: string,
  known: KnownMadrasaLogoSources = {},
): Promise<string | null> {
  const column = sanitizeMadrasaLogoUrl(known.columnLogoUrl);
  if (column) return column;
  if (!db || !madrasaId) {
    return resolveMadrasaLogoUrl({
      metaLogoUrl: known.metaLogoUrl,
      websiteLogoUrl: known.websiteLogoUrl,
    });
  }

  let metaLogoUrl: unknown = known.metaLogoUrl;
  if (!known.metaKnown) {
    try {
      let { data, error } = await db
        .from("madrasas")
        .select("logo_url, meta_logo:metadata->>logo_url, registration_no")
        .eq("id", madrasaId)
        .maybeSingle();
      if (error && isMissingColumnError(error)) {
        // Older schema without the dedicated metadata column.
        ({ data, error } = await db
          .from("madrasas")
          .select("logo_url, registration_no")
          .eq("id", madrasaId)
          .maybeSingle());
      }
      if (!error && data) {
        // The row is this tenant's own (eq id); re-check the column too in
        // case the caller did not load it.
        const rowColumn = sanitizeMadrasaLogoUrl(data.logo_url);
        if (rowColumn) return rowColumn;
        metaLogoUrl = metaLogoUrlFromStores(data.meta_logo, data.registration_no);
      }
    } catch {
      // fail-soft: fall through to the website config
    }
  }
  const meta = sanitizeMadrasaLogoUrl(metaLogoUrl);
  if (meta) return meta;

  if (!known.websiteKnown) {
    try {
      const { data, error } = await db
        .from("madrasa_settings")
        .select("website_logo:setting_value->>logo_url")
        .eq("madrasa_id", madrasaId)
        .eq("namespace", WEBSITE_NAMESPACE)
        .eq("setting_key", WEBSITE_SETTING_KEY)
        .maybeSingle();
      if (!error && data) {
        return sanitizeMadrasaLogoUrl(data.website_logo);
      }
    } catch {
      // fail-soft: no logo rather than a broken response
    }
    return null;
  }
  return sanitizeMadrasaLogoUrl(known.websiteLogoUrl);
}

/**
 * Returns a copy of a madrasa identity object (`{ id, name, logo_url, ... }`
 * from a users->madrasas join) with `logo_url` resolved through all three
 * sources. If the joined row belongs to a different tenant than the
 * authenticated one, its logo is dropped instead of leaked.
 */
export async function enrichMadrasaLogo<T extends Record<string, any>>(
  db: any,
  tenantMadrasaId: string,
  madrasa: T | null | undefined,
): Promise<T | null> {
  if (!madrasa || typeof madrasa !== "object") return null;
  if (madrasa.id && String(madrasa.id) !== String(tenantMadrasaId)) {
    return { ...madrasa, logo_url: null };
  }
  const logoUrl = await fetchMadrasaLogoUrl(db, tenantMadrasaId, {
    columnLogoUrl: madrasa.logo_url,
  });
  return { ...madrasa, logo_url: logoUrl };
}
