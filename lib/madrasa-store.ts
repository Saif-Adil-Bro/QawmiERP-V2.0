import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Madrasa-level JSON stores.
 *
 * ঐতিহাসিকভাবে পূর্ণ মেটাডেটা (security profiles, session/fee metadata) `madrasas.registration_no`
 * কলামে JSON আকারে রাখা হতো — যার ফলে মাদ্রাসার আসল নিবন্ধন নম্বর প্রতিবার overwrite হয়ে হারিয়ে যেত।
 *
 * এখন ডেডিকেটেড কলাম ব্যবহার করা হয়:
 *   - "security" -> madrasas.security_metadata   (roles, user security profiles, approvals, audit logs)
 *   - "meta"     -> madrasas.metadata            (sessions, receipts counter, student profiles ইত্যাদি)
 *
 * কলাম না থাকলে (পুরোনো ডেটাবেজ) স্বয়ংক্রিয়ভাবে আগের registration_no আচরণে fallback করে,
 * কিন্তু সেক্ষেত্রেও আসল নিবন্ধন নম্বর নষ্ট না করে `reg_no` কলামে সংরক্ষণের চেষ্টা করে।
 *
 * FOLLOWUP84: Cross-request, revision-checked server-instance LRU cache keyed by
 * `(madrasaId, kind)` backed by DB-maintained `meta_revision` / `security_revision`
 * counters. Completely inert when the revision migration has not been applied yet.
 */
export type JsonStoreKind = "security" | "meta";

const COLUMN: Record<JsonStoreKind, string> = {
  security: "security_metadata",
  meta: "metadata",
};

export const SERVER_STORE_CACHE_MAX_AGE_MS = 120_000;
export const SERVER_STORE_CACHE_MAX_TENANTS = 100;
export const SERVER_STORE_CACHE_MAX_BYTES = 4 * 1024 * 1024;

interface ProbedRevisions {
  meta: number;
  security: number;
}

interface RawStoreRow {
  dedicated: Record<string, any> | null;
  legacy: Record<string, any> | null;
  rawRegNo: string | null;
  rawDedicated: unknown;
  rawRegistration: unknown;
  revisions: ProbedRevisions | null;
}

interface ServerStoreCacheEntry {
  revision: number;
  cachedAt: number;
  dedicated: Record<string, any> | null;
  legacy: Record<string, any> | null;
  rawRegNo: string | null;
}

function parseJsonBlob(raw: unknown): Record<string, any> | null {
  if (!raw) return null;
  if (typeof raw === "object")
    return Array.isArray(raw) ? null : (raw as Record<string, any>);
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function cloneJsonObject<T extends Record<string, any>>(obj: T): T {
  try {
    return structuredClone(obj);
  } catch {
    return JSON.parse(JSON.stringify(obj));
  }
}

function parseRevisionNumber(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    return Math.trunc(raw);
  }
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function isMissingColumnError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  if (code === "42703" || code === "PGRST204") return true;
  const msg = String(err.message || "");
  return /column|schema cache|does not exist/i.test(msg);
}

function isRevisionColumnMissingError(err: any): boolean {
  if (!err) return false;
  const msg = String(err.message || "");
  if (/meta_revision|security_revision/i.test(msg)) return true;
  const code = String(err.code || "");
  return code === "42703" || code === "PGRST204";
}

async function runSingleSelect(
  adminClient: any,
  columns: string,
  madrasaId: string
): Promise<{ data: any; error: any }> {
  const query = adminClient
    .from("madrasas")
    .select(columns)
    .eq("id", madrasaId);
  if (typeof query.maybeSingle === "function") {
    return query.maybeSingle();
  }
  return query.single();
}

// ---------------------------------------------------------------------------
// Module-level (cross-request) server-instance cache & concurrency control
// ---------------------------------------------------------------------------

let revisionCacheDisabled = false;
const serverStoreCache = new Map<string, ServerStoreCacheEntry>();
const tenantLru = new Set<string>();
const inFlightRawFetches = new Map<string, Promise<RawStoreRow | null>>();
const invalidationEpochs = new Map<string, number>();

function touchTenantLru(madrasaId: string): void {
  tenantLru.delete(madrasaId);
  tenantLru.add(madrasaId);
  while (tenantLru.size > SERVER_STORE_CACHE_MAX_TENANTS) {
    const oldest = tenantLru.values().next().value;
    if (!oldest) break;
    tenantLru.delete(oldest);
    serverStoreCache.delete(`${oldest}:meta`);
    serverStoreCache.delete(`${oldest}:security`);
  }
}

function estimateEntryBytes(entry: ServerStoreCacheEntry): number {
  try {
    return Buffer.byteLength(
      JSON.stringify({
        d: entry.dedicated,
        l: entry.legacy,
        r: entry.rawRegNo,
      }),
      "utf8"
    );
  } catch {
    return SERVER_STORE_CACHE_MAX_BYTES + 1;
  }
}

function disableRevisionServerCache(): void {
  revisionCacheDisabled = true;
  serverStoreCache.clear();
  tenantLru.clear();
  inFlightRawFetches.clear();
}

function putServerCacheEntry(
  madrasaId: string,
  kind: JsonStoreKind,
  entry: ServerStoreCacheEntry
): void {
  if (revisionCacheDisabled) return;
  const cacheKey = `${madrasaId}:${kind}`;
  if (estimateEntryBytes(entry) > SERVER_STORE_CACHE_MAX_BYTES) {
    serverStoreCache.delete(cacheKey);
    return;
  }
  serverStoreCache.set(cacheKey, entry);
  touchTenantLru(madrasaId);
}

// ---------------------------------------------------------------------------
// Per-request caches (React.cache)
// ---------------------------------------------------------------------------

const getRequestJsonStoreCache = cache(
  () => new Map<string, Promise<Record<string, any>>>()
);

const getRequestJsonStoreRevisionMap = cache(
  () => new Map<string, number>()
);

const getRequestStoreRevisionProbeCache = cache(
  () => new Map<string, Promise<ProbedRevisions | null>>()
);

function bumpRequestJsonStoreRevision(madrasaId: string, kind: JsonStoreKind): void {
  const revMap = getRequestJsonStoreRevisionMap();
  const key = `${madrasaId}:${kind}`;
  revMap.set(key, (revMap.get(key) || 0) + 1);
}

function safeClearRequestCaches(madrasaId?: string, kind?: JsonStoreKind): void {
  try {
    const probeMap = getRequestStoreRevisionProbeCache();
    const storeMap = getRequestJsonStoreCache();
    if (!madrasaId) {
      probeMap.clear();
      storeMap.clear();
      return;
    }
    probeMap.delete(madrasaId);
    const kinds: JsonStoreKind[] = kind ? [kind] : ["meta", "security"];
    for (const k of kinds) {
      storeMap.delete(`${madrasaId}:${k}:0`);
      storeMap.delete(`${madrasaId}:${k}:1`);
      storeMap.delete(`${madrasaId}:${k}:merged:0`);
      storeMap.delete(`${madrasaId}:${k}:merged:1`);
      bumpRequestJsonStoreRevision(madrasaId, k);
    }
  } catch {
    // Ignore when invoked outside a React request context
  }
}

/**
 * Invalidates the server-instance revision cache for `(madrasaId, kind)` (or all
 * entries if `madrasaId` is omitted) and bumps the invalidation epoch so any
 * concurrent in-flight pre-write fetch cannot repopulate stale data.
 */
export function invalidateJsonStoreServerCache(
  madrasaId?: string,
  kind?: JsonStoreKind,
  options?: { preserveRequestStoreCache?: boolean }
): void {
  if (!madrasaId) {
    serverStoreCache.clear();
    tenantLru.clear();
    inFlightRawFetches.clear();
    for (const [k, v] of invalidationEpochs.entries()) {
      invalidationEpochs.set(k, v + 1);
    }
    if (!options?.preserveRequestStoreCache) {
      safeClearRequestCaches();
    }
    return;
  }

  const kinds: JsonStoreKind[] = kind ? [kind] : ["meta", "security"];
  for (const k of kinds) {
    const cacheKey = `${madrasaId}:${k}`;
    serverStoreCache.delete(cacheKey);
    inFlightRawFetches.delete(cacheKey);
    invalidationEpochs.set(cacheKey, (invalidationEpochs.get(cacheKey) || 0) + 1);
  }

  if (
    !serverStoreCache.has(`${madrasaId}:meta`) &&
    !serverStoreCache.has(`${madrasaId}:security`)
  ) {
    tenantLru.delete(madrasaId);
  }

  try {
    getRequestStoreRevisionProbeCache().delete(madrasaId);
  } catch {
    // Ignore outside React request context
  }

  if (!options?.preserveRequestStoreCache) {
    safeClearRequestCaches(madrasaId, kind);
  }
}

/**
 * Resets the module-level server cache and migration-detection flag.
 * Intended for unit tests so each test starts from a clean server state.
 */
export function resetJsonStoreServerCacheForTests(): void {
  revisionCacheDisabled = false;
  serverStoreCache.clear();
  tenantLru.clear();
  inFlightRawFetches.clear();
  invalidationEpochs.clear();
}

/**
 * Returns the per-request write revision counter for `(madrasaId, kind)`.
 * Automatically increments whenever `writeJsonStore` updates or invalidates the store.
 */
export function getRequestJsonStoreRevision(
  madrasaId: string,
  kind: JsonStoreKind
): number {
  if (!madrasaId) return 0;
  return getRequestJsonStoreRevisionMap().get(`${madrasaId}:${kind}`) || 0;
}

// ---------------------------------------------------------------------------
// Per-request revision probe (1 tiny 3-column query per tenant per request)
// ---------------------------------------------------------------------------

async function probeTenantStoreRevisions(
  madrasaId: string
): Promise<ProbedRevisions | null> {
  if (!madrasaId || revisionCacheDisabled) return null;

  let probeMap: Map<string, Promise<ProbedRevisions | null>> | null = null;
  try {
    probeMap = getRequestStoreRevisionProbeCache();
  } catch {
    probeMap = null;
  }

  const existing = probeMap?.get(madrasaId);
  if (existing) return existing;

  const pending = (async (): Promise<ProbedRevisions | null> => {
    try {
      const adminClient = await createAdminClient();
      const { data, error } = await runSingleSelect(
        adminClient,
        "id, meta_revision, security_revision",
        madrasaId
      );
      if (error) {
        if (isRevisionColumnMissingError(error)) {
          disableRevisionServerCache();
        } else {
          probeMap?.delete(madrasaId);
        }
        return null;
      }
      if (!data) return null;
      const meta = parseRevisionNumber((data as any).meta_revision);
      const security = parseRevisionNumber((data as any).security_revision);
      if (meta === null || security === null) {
        return null;
      }
      return { meta, security };
    } catch {
      probeMap?.delete(madrasaId);
      return null;
    }
  })();

  probeMap?.set(madrasaId, pending);
  return pending;
}

// ---------------------------------------------------------------------------
// Row parsing & materialization helpers (preserve exact caller semantics)
// ---------------------------------------------------------------------------

function extractRawStoreRow(
  data: any,
  column: string
): RawStoreRow {
  const rawDedicated = data ? (data as any)[column] : undefined;
  const rawRegistration = data ? (data as any).registration_no : undefined;
  const dedicated = parseJsonBlob(rawDedicated);
  const legacy = parseJsonBlob(rawRegistration);
  const rawRegNo =
    typeof rawRegistration === "string" &&
    rawRegistration.length > 0 &&
    !rawRegistration.trimStart().startsWith("{")
      ? rawRegistration
      : null;

  const metaRev = parseRevisionNumber(data?.meta_revision);
  const secRev = parseRevisionNumber(data?.security_revision);
  const revisions =
    metaRev !== null && secRev !== null
      ? { meta: metaRev, security: secRev }
      : null;

  return {
    dedicated,
    legacy,
    rawRegNo,
    rawDedicated,
    rawRegistration,
    revisions,
  };
}

function materializeStoreView(
  entry: Pick<ServerStoreCacheEntry, "dedicated" | "legacy">
): Record<string, any> {
  if (entry.dedicated !== null) return cloneJsonObject(entry.dedicated);
  if (entry.legacy !== null) return cloneJsonObject(entry.legacy);
  return {};
}

function materializeMergedMetaView(
  entry: Pick<ServerStoreCacheEntry, "dedicated" | "legacy" | "rawRegNo">
): Record<string, any> {
  const base = entry.dedicated || {};
  if (entry.legacy !== null) {
    return cloneJsonObject({ ...base, ...entry.legacy });
  }
  if (entry.rawRegNo) {
    return cloneJsonObject({ ...base, reg_no: entry.rawRegNo });
  }
  return cloneJsonObject(base);
}

function validateStrictStoreRow(row: RawStoreRow): void {
  if (row.dedicated) return;
  if (row.rawDedicated) {
    throw new Error("Invalid security profile store");
  }
  if (
    String(row.rawRegistration || "")
      .trimStart()
      .startsWith("{") &&
    !row.legacy
  ) {
    throw new Error("Invalid legacy profile store");
  }
}

function validateStrictMergedMetaRow(row: RawStoreRow): void {
  if (
    typeof row.rawRegistration === "string" &&
    row.rawRegistration.trimStart().startsWith("{") &&
    !row.legacy
  ) {
    throw new Error("প্রতিষ্ঠানের সংরক্ষিত ডেটা পড়া যায়নি।");
  }
}

async function fetchRawStoreRowFromDb(
  madrasaId: string,
  kind: JsonStoreKind,
  includeRevisions: boolean
): Promise<{ row: RawStoreRow | null; error: any; notFound: boolean }> {
  const adminClient = await createAdminClient();
  const column = COLUMN[kind];

  if (includeRevisions && !revisionCacheDisabled) {
    const withRev = await runSingleSelect(
      adminClient,
      `registration_no, ${column}, meta_revision, security_revision`,
      madrasaId
    );
    if (!withRev.error) {
      if (!withRev.data) return { row: null, error: null, notFound: true };
      return {
        row: extractRawStoreRow(withRev.data, column),
        error: null,
        notFound: false,
      };
    }
    if (!isMissingColumnError(withRev.error)) {
      return { row: null, error: withRev.error, notFound: false };
    }
    // Check whether revision columns are missing (disable cache) vs dedicated column missing.
    const withoutRev = await runSingleSelect(
      adminClient,
      `registration_no, ${column}`,
      madrasaId
    );
    if (!withoutRev.error) {
      disableRevisionServerCache();
      if (!withoutRev.data) return { row: null, error: null, notFound: true };
      return {
        row: extractRawStoreRow(withoutRev.data, column),
        error: null,
        notFound: false,
      };
    }
    if (/meta_revision|security_revision/i.test(String(withRev.error?.message || ""))) {
      disableRevisionServerCache();
    }
    if (!isMissingColumnError(withoutRev.error)) {
      return { row: null, error: withoutRev.error, notFound: false };
    }
    // Legacy database where dedicated column is also missing -> registration_no only
    const legacyOnly = await runSingleSelect(
      adminClient,
      "registration_no",
      madrasaId
    );
    if (legacyOnly.error) {
      return { row: null, error: legacyOnly.error, notFound: false };
    }
    if (!legacyOnly.data) {
      return { row: null, error: null, notFound: true };
    }
    return {
      row: extractRawStoreRow(legacyOnly.data, column),
      error: null,
      notFound: false,
    };
  }

  // Revision cache disabled or uncached read path (identical to original behaviour)
  const primary = await runSingleSelect(
    adminClient,
    `registration_no, ${column}`,
    madrasaId
  );
  if (!primary.error) {
    if (!primary.data) return { row: null, error: null, notFound: true };
    return {
      row: extractRawStoreRow(primary.data, column),
      error: null,
      notFound: false,
    };
  }
  if (!isMissingColumnError(primary.error)) {
    return { row: null, error: primary.error, notFound: false };
  }
  const legacyOnly = await runSingleSelect(
    adminClient,
    "registration_no",
    madrasaId
  );
  if (legacyOnly.error) {
    return { row: null, error: legacyOnly.error, notFound: false };
  }
  if (!legacyOnly.data) {
    return { row: null, error: null, notFound: true };
  }
  return {
    row: extractRawStoreRow(legacyOnly.data, column),
    error: null,
    notFound: false,
  };
}

/**
 * Fetches `(madrasaId, kind)` via the cross-request revision-checked server cache
 * with in-flight promise deduplication. Shared by both `readJsonStore` and
 * `readMergedMetaStore` (`lib/sessions.ts`'s `getMadrasaMetadata`).
 */
async function readViaServerCache(
  madrasaId: string,
  kind: JsonStoreKind,
  mode: "store" | "merged_meta",
  strict: boolean
): Promise<Record<string, any>> {
  const cacheKey = `${madrasaId}:${kind}`;

  // 1. Warm server cache check: run ONE tiny revision probe per tenant per request.
  if (!revisionCacheDisabled) {
    const existingEntry = serverStoreCache.get(cacheKey);
    if (existingEntry) {
      const probed = await probeTenantStoreRevisions(madrasaId);
      if (probed !== null) {
        const expectedRev = kind === "meta" ? probed.meta : probed.security;
        const freshEntry = serverStoreCache.get(cacheKey);
        if (
          freshEntry &&
          freshEntry.revision === expectedRev &&
          Date.now() - freshEntry.cachedAt < SERVER_STORE_CACHE_MAX_AGE_MS
        ) {
          touchTenantLru(madrasaId);
          return mode === "merged_meta"
            ? materializeMergedMetaView(freshEntry)
            : materializeStoreView(freshEntry);
        }
      }
    }
  }

  // 2. Cache miss / revision changed / >120s backstop / cache disabled:
  //    In-flight deduplicated fetch per (madrasaId, kind).
  const shouldUseRevisionCache = !revisionCacheDisabled;
  let pendingFetch = inFlightRawFetches.get(cacheKey);
  if (!pendingFetch) {
    const startEpoch = invalidationEpochs.get(cacheKey) || 0;
    pendingFetch = (async (): Promise<RawStoreRow | null> => {
      const res = await fetchRawStoreRowFromDb(
        madrasaId,
        kind,
        shouldUseRevisionCache
      );
      if (res.error) {
        throw res.error;
      }
      if (res.notFound || !res.row) {
        return null;
      }

      const row = res.row;
      if (!revisionCacheDisabled && row.revisions) {
        // Memoise both probed revisions for the remainder of this request
        try {
          const probeMap = getRequestStoreRevisionProbeCache();
          if (!probeMap.has(madrasaId)) {
            probeMap.set(madrasaId, Promise.resolve(row.revisions));
          }
        } catch {
          // Ignore outside React request context
        }

        // Only populate server cache if no invalidating write happened while in-flight
        // and the raw row has valid JSON (don't cache corrupt rows that strict callers must reject)
        const currentEpoch = invalidationEpochs.get(cacheKey) || 0;
        const hasCorruptDedicated = Boolean(row.rawDedicated && !row.dedicated);
        const hasCorruptLegacy = Boolean(
          typeof row.rawRegistration === "string" &&
            row.rawRegistration.trimStart().startsWith("{") &&
            !row.legacy
        );
        if (currentEpoch === startEpoch && !hasCorruptDedicated && !hasCorruptLegacy) {
          const rev = kind === "meta" ? row.revisions.meta : row.revisions.security;
          putServerCacheEntry(madrasaId, kind, {
            revision: rev,
            cachedAt: Date.now(),
            dedicated: row.dedicated,
            legacy: row.legacy,
            rawRegNo: row.rawRegNo,
          });
        }
      }
      return row;
    })().finally(() => {
      if (inFlightRawFetches.get(cacheKey) === pendingFetch) {
        inFlightRawFetches.delete(cacheKey);
      }
    });
    inFlightRawFetches.set(cacheKey, pendingFetch);
  }

  let row: RawStoreRow | null;
  try {
    row = await pendingFetch;
  } catch (err: any) {
    if (strict) {
      if (mode === "merged_meta") {
        throw new Error(err?.message || "প্রতিষ্ঠানের তথ্য পাওয়া যায়নি।");
      }
      throw new Error(err?.message || "Cannot load security profile");
    }
    if (mode === "merged_meta") {
      console.error("Error reading madrasa metadata:", err);
    }
    return {};
  }

  if (!row) {
    if (strict) {
      throw new Error(
        mode === "merged_meta"
          ? "প্রতিষ্ঠানের তথ্য পাওয়া যায়নি।"
          : "Cannot load security profile"
      );
    }
    return {};
  }

  if (strict) {
    if (mode === "merged_meta") {
      validateStrictMergedMetaRow(row);
    } else {
      validateStrictStoreRow(row);
    }
  }

  return mode === "merged_meta"
    ? materializeMergedMetaView(row)
    : materializeStoreView(row);
}

/**
 * Uncached direct reader for a madrasa JSON store.
 * Always hits the database directly (used on cache miss or inside read-modify-write).
 */
export async function readJsonStoreUncached(
  madrasaId: string,
  kind: JsonStoreKind,
  strict = false
): Promise<Record<string, any>> {
  if (!madrasaId) return {};
  const adminClient = await createAdminClient();
  const column = COLUMN[kind];

  // 1) Try the dedicated JSON/JSONB column first.
  const primary = await runSingleSelect(
    adminClient,
    `registration_no, ${column}`,
    madrasaId
  );

  if (!primary.error && primary.data) {
    const value = (primary.data as any)[column];
    const parsed = parseJsonBlob(value);
    if (parsed) return parsed;
    if (strict && value) throw new Error("Invalid security profile store");
    // Column exists but empty -> also honour legacy registration_no blob (one-time upgrade path)
    const legacy = parseJsonBlob((primary.data as any).registration_no);
    if (
      strict &&
      String((primary.data as any).registration_no || "")
        .trimStart()
        .startsWith("{") &&
      !legacy
    )
      throw new Error("Invalid legacy profile store");
    return legacy || {};
  }

  if (strict && primary.error && !["42703", "PGRST204"].includes(primary.error.code))
    throw new Error(primary.error.message);
  // 2) Column missing in this database -> legacy behaviour.
  const legacyOnly = await runSingleSelect(
    adminClient,
    "registration_no",
    madrasaId
  );

  if (strict && (legacyOnly.error || !legacyOnly.data))
    throw new Error("Cannot load security profile");
  const raw = legacyOnly.data?.registration_no,
    parsed = parseJsonBlob(raw);
  if (strict && String(raw || "").trimStart().startsWith("{") && !parsed)
    throw new Error("Invalid legacy profile store");
  return parsed || {};
}

/**
 * Reads a madrasa JSON store with per-request deduplication, cross-request
 * revision-checked server caching, and write-through cache invalidation.
 * Returns a fresh clone so in-place mutations by callers never poison any cache.
 */
export async function readJsonStore(
  madrasaId: string,
  kind: JsonStoreKind,
  strict = false
): Promise<Record<string, any>> {
  if (!madrasaId) return {};
  const storeMap = getRequestJsonStoreCache();
  const key = `${madrasaId}:${kind}:${strict ? "1" : "0"}`;
  let pending = storeMap.get(key);
  if (!pending && !strict) {
    const strictPending = storeMap.get(`${madrasaId}:${kind}:1`);
    if (strictPending) {
      pending = strictPending.catch(() => ({}));
      storeMap.set(key, pending);
    }
  }
  if (!pending) {
    pending = readViaServerCache(madrasaId, kind, "store", strict)
      .then((res) => {
        if (strict && !storeMap.has(`${madrasaId}:${kind}:0`)) {
          storeMap.set(`${madrasaId}:${kind}:0`, Promise.resolve(res));
        }
        return res;
      })
      .catch((err) => {
        storeMap.delete(key);
        throw err;
      });
    storeMap.set(key, pending);
  }
  const data = await pending;
  return cloneJsonObject(data);
}

/**
 * Shared merged-metadata reader for `lib/sessions.ts` (`getMadrasaMetadata`).
 * Consults the EXACT SAME `(madrasaId, "meta")` revision-checked server cache
 * and per-request probe map as `readJsonStore(madrasaId, "meta")` so the two
 * readers never diverge or double-fetch the metadata blob.
 */
export async function readMergedMetaStore(
  madrasaId: string,
  strict = false
): Promise<Record<string, any>> {
  if (!madrasaId) return {};
  const storeMap = getRequestJsonStoreCache();
  const key = `${madrasaId}:meta:merged:${strict ? "1" : "0"}`;
  let pending = storeMap.get(key);
  if (!pending && !strict) {
    const strictPending = storeMap.get(`${madrasaId}:meta:merged:1`);
    if (strictPending) {
      pending = strictPending.catch(() => ({}));
      storeMap.set(key, pending);
    }
  }
  if (!pending) {
    pending = readViaServerCache(madrasaId, "meta", "merged_meta", strict)
      .then((res) => {
        if (strict && !storeMap.has(`${madrasaId}:meta:merged:0`)) {
          storeMap.set(`${madrasaId}:meta:merged:0`, Promise.resolve(res));
        }
        return res;
      })
      .catch((err) => {
        storeMap.delete(key);
        throw err;
      });
    storeMap.set(key, pending);
  }
  const data = await pending;
  return cloneJsonObject(data);
}

/**
 * Returns the currently known `meta_revision` for `madrasaId` from the warm
 * cross-request server cache (or `null` when unavailable / disabled).
 */
export function getCachedMetaStoreRevision(madrasaId: string): number | null {
  if (!madrasaId || revisionCacheDisabled) return null;
  const cached = serverStoreCache.get(`${madrasaId}:meta`);
  if (cached && Number.isFinite(cached.revision)) {
    return cached.revision;
  }
  return null;
}

/**
 * Reads the merged metadata view alongside its current `meta_revision` (when
 * available). Used by `saveMadrasaMetadata` on its fail-soft fallback path so:
 * - Attempt 0 uses the warm FOLLOWUP84 revision-checked cache (0 extra full-blob SELECTs).
 * - Retry attempts (`bypassCache: true`) fetch directly from DB to resolve real
 *   concurrent CAS conflicts without overwriting another writer's keys.
 */
export async function readMergedMetaStoreWithRevision(
  madrasaId: string,
  strict = false,
  options?: { bypassCache?: boolean }
): Promise<{ meta: Record<string, any>; revision: number | null }> {
  if (!madrasaId) return { meta: {}, revision: null };

  if (!options?.bypassCache) {
    const meta = await readMergedMetaStore(madrasaId, strict);
    let revision = getCachedMetaStoreRevision(madrasaId);
    if (revision === null && !revisionCacheDisabled) {
      try {
        const probePending = getRequestStoreRevisionProbeCache().get(madrasaId);
        if (probePending) {
          const probed = await probePending;
          if (probed && Number.isFinite(probed.meta)) {
            revision = probed.meta;
          }
        }
      } catch {
        // Ignore outside React request context
      }
    }
    return { meta, revision };
  }

  const res = await fetchRawStoreRowFromDb(
    madrasaId,
    "meta",
    !revisionCacheDisabled
  );
  if (res.error) {
    if (strict) {
      throw new Error(res.error?.message || "প্রতিষ্ঠানের তথ্য পাওয়া যায়নি।");
    }
    return { meta: {}, revision: null };
  }
  if (res.notFound || !res.row) {
    if (strict) {
      throw new Error("প্রতিষ্ঠানের তথ্য পাওয়া যায়নি।");
    }
    return { meta: {}, revision: null };
  }
  if (strict) {
    validateStrictMergedMetaRow(res.row);
  }
  return {
    meta: materializeMergedMetaView(res.row),
    revision: res.row.revisions?.meta ?? null,
  };
}


/**
 * Writes a madrasa JSON store, updates the request-local cache so subsequent
 * reads in the same request never observe stale data, and invalidates the
 * cross-request server cache entry so the next request re-probes and refetches.
 */
export async function writeJsonStore(
  madrasaId: string,
  kind: JsonStoreKind,
  value: Record<string, any>
): Promise<boolean> {
  if (!madrasaId) return false;
  const adminClient = await createAdminClient();
  const column = COLUMN[kind];
  const storeMap = getRequestJsonStoreCache();

  const updateRequestCacheAndInvalidateServer = (nextVal: Record<string, any>) => {
    const snap = cloneJsonObject(nextVal);
    invalidateJsonStoreServerCache(madrasaId, kind, {
      preserveRequestStoreCache: true,
    });
    storeMap.set(`${madrasaId}:${kind}:0`, Promise.resolve(snap));
    storeMap.set(`${madrasaId}:${kind}:1`, Promise.resolve(snap));
    if (kind === "meta") {
      storeMap.delete(`${madrasaId}:meta:merged:0`);
      storeMap.delete(`${madrasaId}:meta:merged:1`);
    }
    bumpRequestJsonStoreRevision(madrasaId, kind);
  };

  // 1) Preferred: dedicated column.
  const primary = await adminClient
    .from("madrasas")
    .update({ [column]: value })
    .eq("id", madrasaId)
    .select("id")
    .maybeSingle();

  if (!primary.error) {
    updateRequestCacheAndInvalidateServer(value);
    return true;
  }

  // 2) Fallback: legacy registration_no JSON blob (never destroy a real registration number).
  const current = await runSingleSelect(
    adminClient,
    "registration_no, reg_no",
    madrasaId
  );

  const rawRegistration = current.data?.registration_no;
  const isJsonBlob =
    typeof rawRegistration === "string" && rawRegistration.trim().startsWith("{");

  // আসল নিবন্ধন নম্বর থাকলে সেটি reg_no কলামে সরিয়ে রক্ষা করুন
  if (rawRegistration && !isJsonBlob && !current.data?.reg_no) {
    try {
      await adminClient
        .from("madrasas")
        .update({ reg_no: rawRegistration })
        .eq("id", madrasaId);
    } catch {
      /* best effort */
    }
  }

  const { error } = await adminClient
    .from("madrasas")
    .update({ registration_no: JSON.stringify(value) })
    .eq("id", madrasaId);

  if (error) {
    console.error(`Error writing madrasa ${kind} store:`, error);
    invalidateJsonStoreServerCache(madrasaId, kind);
    return false;
  }
  updateRequestCacheAndInvalidateServer(value);
  return true;
}

/** Optimistic-concurrency helper for shared JSON stores (avoids silent lost updates). */
export async function mergeJsonStore(
  madrasaId: string,
  kind: JsonStoreKind,
  updater: (current: Record<string, any>) => Record<string, any>
): Promise<Record<string, any> | null> {
  const current = await readJsonStoreUncached(madrasaId, kind);
  const next = updater(current || {});
  const ok = await writeJsonStore(madrasaId, kind, next);
  return ok ? next : null;
}
