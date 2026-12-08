import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/server";
import {
  extractMadrasaPrefix,
  extractSavedMadrasaPrefix,
  generateSuggestedPrefix,
  findUniquePrefix,
  resolveMadrasaPrefix,
  resolveShowStudentIdPrefix,
} from "./madrasa-prefix";

const getRequestMadrasaRowCache = cache(
  () => new Map<string, Promise<any>>()
);

async function fetchMadrasaRowById(madrasaId: string, dbClient?: any): Promise<any> {
  if (dbClient) {
    const { data } = await dbClient
      .from("madrasas")
      .select("*")
      .eq("id", madrasaId)
      .maybeSingle();
    return data;
  }
  const cacheMap = getRequestMadrasaRowCache();
  let pending = cacheMap.get(madrasaId);
  if (!pending) {
    pending = (async () => {
      const db = await createAdminClient();
      const { data } = await db
        .from("madrasas")
        .select("*")
        .eq("id", madrasaId)
        .maybeSingle();
      return data;
    })().catch((err) => {
      cacheMap.delete(madrasaId);
      throw err;
    });
    cacheMap.set(madrasaId, pending);
  }
  return pending;
}

/**
 * Resolves a single tenant's prefix on the server in strict priority order:
 * 1. Saved prefix (metadata id_prefix / prefix / short_code / madrasa_info.prefix / registration_no)
 * 2. Derived from that madrasah's own name
 * 3. Neutral generic default ("QM")
 */
export async function getMadrasaPrefixById(
  madrasaId?: string | null,
  meta?: any,
  dbClient?: any
): Promise<string> {
  const fromMeta = extractSavedMadrasaPrefix(meta);
  if (fromMeta) return fromMeta;

  if (madrasaId) {
    try {
      const madrasaRow = await fetchMadrasaRowById(madrasaId, dbClient);
      if (madrasaRow) {
        return resolveMadrasaPrefix(
          { ...madrasaRow, metadata: meta || (madrasaRow as any).metadata },
          madrasaRow.name || meta?.name || ""
        );
      }
    } catch {
      // Fall through to metadata/name/QM resolution
    }
  }

  return resolveMadrasaPrefix(meta);
}

/**
 * Resolves whether a tenant's `show_student_id_prefix` setting is enabled (default `true`).
 * Checks both `meta` and the tenant's `madrasas` row (`registration_no` / `metadata`).
 */
export async function getMadrasaShowStudentIdPrefixById(
  madrasaId?: string | null,
  meta?: any,
  dbClient?: any
): Promise<boolean> {
  if (meta && typeof meta === "object") {
    if (
      meta.show_student_id_prefix !== undefined ||
      meta.madrasa_info?.show_student_id_prefix !== undefined
    ) {
      return resolveShowStudentIdPrefix(meta);
    }
  }

  if (madrasaId) {
    try {
      const madrasaRow = await fetchMadrasaRowById(madrasaId, dbClient);
      if (madrasaRow) {
        return resolveShowStudentIdPrefix({
          ...madrasaRow,
          metadata: meta || (madrasaRow as any).metadata,
        });
      }
    } catch {
      // Fall through to default true
    }
  }

  return resolveShowStudentIdPrefix(meta);
}

/**
 * Resolves the display prefix for a tenant on the server:
 * - Returns `""` when `show_student_id_prefix` is `false`.
 * - Otherwise returns `getMadrasaPrefixById(madrasaId, meta, dbClient)`.
 */
export async function getDisplayMadrasaPrefixById(
  madrasaId?: string | null,
  meta?: any,
  dbClient?: any
): Promise<string> {
  const showPrefix = await getMadrasaShowStudentIdPrefixById(madrasaId, meta, dbClient);
  if (!showPrefix) return "";
  return getMadrasaPrefixById(madrasaId, meta, dbClient);
}

export const PREFIX_DIRECTORY_TTL_MS = 30_000;

let cachedDirectoryEntries: Array<{ id: string; name: string; prefix: string; raw: any }> | null = null;
let cachedDirectoryExpiresAt = 0;
let inFlightDirectoryPromise: Promise<Array<{ id: string; name: string; prefix: string; raw: any }>> | null = null;

/**
 * Invalidates the in-memory madrasa prefix directory cache and per-request row cache.
 * Must be called whenever a tenant is created or its settings/metadata are updated.
 */
export function invalidateMadrasaPrefixDirectoryCache(madrasaId?: string): void {
  cachedDirectoryEntries = null;
  cachedDirectoryExpiresAt = 0;
  inFlightDirectoryPromise = null;
  try {
    const rowCache = getRequestMadrasaRowCache();
    if (madrasaId) {
      rowCache.delete(madrasaId);
    } else {
      rowCache.clear();
    }
  } catch {
    // Ignore if called outside a React request context
  }
}

/**
 * Pure helper that computes unique prefixes across an ordered list of madrasa rows.
 * Preserves exact priority order:
 *   1. Saved prefix in metadata or registration_no JSON (id_prefix / prefix / short_code / code / madrasa_info)
 *   2. Derived from the madrasa's own name
 *   3. Disambiguated via findUniquePrefix when a collision occurs
 */
export function computeMadrasasWithPrefixes(
  madrasas: any[]
): Array<{ id: string; name: string; prefix: string; raw: any }> {
  if (!Array.isArray(madrasas) || madrasas.length === 0) return [];

  const assignedPrefixes: string[] = [];
  const results: Array<{ id: string; name: string; prefix: string; raw: any }> = [];

  for (const m of madrasas) {
    let p = extractMadrasaPrefix(m);
    if (!p) {
      p = generateSuggestedPrefix(m.name, assignedPrefixes);
    } else if (assignedPrefixes.includes(p.toUpperCase())) {
      // If manually extracted prefix was already claimed, resolve to next unique variant
      p = findUniquePrefix(p, assignedPrefixes);
    }
    assignedPrefixes.push(p.toUpperCase());
    results.push({
      id: m.id,
      name: m.name,
      prefix: p.toUpperCase(),
      raw: m,
    });
  }

  return results;
}

async function fetchAllMadrasasWithPrefixesFromDb(
  dbClient?: any
): Promise<{
  entries: Array<{ id: string; name: string; prefix: string; raw: any }>;
  cacheable: boolean;
}> {
  const adminClient = dbClient || (await createAdminClient());
  let { data: madrasas, error } = await adminClient
    .from("madrasas")
    .select("id, name, registration_no, metadata, created_at, platform_status")
    .order("created_at", { ascending: true });

  if (error && /column|schema cache|does not exist/i.test(error.message || "")) {
    const fallbackWithMeta = await adminClient
      .from("madrasas")
      .select("id, name, registration_no, metadata, created_at")
      .order("created_at", { ascending: true });
    madrasas = fallbackWithMeta.data;
    error = fallbackWithMeta.error;

    if (error && /column|schema cache|does not exist/i.test(error.message || "")) {
      const fallbackMinimal = await adminClient
        .from("madrasas")
        .select("id, name, registration_no, created_at")
        .order("created_at", { ascending: true });
      madrasas = fallbackMinimal.data;
      error = fallbackMinimal.error;
    }
  }

  if (error || !madrasas) {
    return { entries: [], cacheable: false };
  }

  return {
    entries: computeMadrasasWithPrefixes(madrasas),
    cacheable: true,
  };
}

/**
 * Fetches all existing prefixes across all madrasas in the database.
 * SERVER-ONLY function. Guarantees 100% uniqueness across all madrasas.
 * Uses a short in-memory TTL cache (30s) and in-flight deduplication on the
 * server instance, invalidated immediately on tenant create/update.
 */
export async function getAllMadrasasWithPrefixes(dbClient?: any): Promise<
  Array<{ id: string; name: string; prefix: string; raw: any }>
> {
  if (dbClient) {
    const { entries, cacheable } = await fetchAllMadrasasWithPrefixesFromDb(dbClient);
    if (cacheable) {
      cachedDirectoryEntries = entries;
      cachedDirectoryExpiresAt = Date.now() + PREFIX_DIRECTORY_TTL_MS;
    }
    return entries.map((entry) => ({ ...entry }));
  }

  const now = Date.now();
  if (cachedDirectoryEntries && now < cachedDirectoryExpiresAt) {
    return cachedDirectoryEntries.map((entry) => ({ ...entry }));
  }

  if (!inFlightDirectoryPromise) {
    inFlightDirectoryPromise = (async () => {
      const { entries, cacheable } = await fetchAllMadrasasWithPrefixesFromDb();
      if (cacheable) {
        cachedDirectoryEntries = entries;
        cachedDirectoryExpiresAt = Date.now() + PREFIX_DIRECTORY_TTL_MS;
      }
      return entries;
    })().finally(() => {
      inFlightDirectoryPromise = null;
    });
  }

  const resolved = await inFlightDirectoryPromise;
  return resolved.map((entry) => ({ ...entry }));
}

