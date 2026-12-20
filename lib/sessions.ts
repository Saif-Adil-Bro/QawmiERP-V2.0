import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  getCachedMetaStoreRevision,
  getRequestJsonStoreRevision,
  invalidateJsonStoreServerCache,
  readMergedMetaStore,
  readMergedMetaStoreWithRevision,
} from "@/lib/madrasa-store";
import { AcademicHoliday, HOLIDAY_CATEGORIES } from "./holidays";
import { resolveShowStudentIdPrefix } from "./madrasa-prefix";
import { getStudentIdNumber, isUuid } from "./student-utils";

export * from "./holidays";

export interface AcademicSession {
  id: string;
  madrasa_id: string;
  name: string; // e.g. "১৪৪৭-৪৮ হিজরি"
  academic_year: string; // e.g. "২০২৬-২৭"
  hijri_year: string; // e.g. "১৪৪৭-৪৮"
  start_date: string; // "2026-04-15"
  end_date: string; // "2027-04-05"
  status: "ACTIVE" | "ARCHIVED";
  is_current: boolean;
  description?: string;
  created_at: string;
  updated_at: string;
}

export interface StudentEnrollment {
  id: string;
  madrasa_id: string;
  student_id: string;
  session_id: string;
  class_id?: string;
  class_name?: string;
  section?: string;
  roll_number?: string;
  status: "ACTIVE" | "PROMOTED" | "REPEAT" | "TRANSFERRED" | "GRADUATED" | "WITHDRAWN";
  enrollment_date: string;
  leaving_date?: string;
  promotion_status?: string;
  remarks?: string;
  created_at: string;
  student?: {
    id: string;
    first_name: string;
    last_name: string;
    roll_number?: string;
    parent_phone?: string;
    father_name?: string;
    photo_url?: string;
    student_id?: string;
  };
  session?: AcademicSession;
  classes?: {
    id: string;
    name: string;
  };
}

/**
 * Deduplicate academic sessions list to prevent duplicate sessions from restore or multiple initializations
 */
export function deduplicateSessions(sessions: AcademicSession[]): AcademicSession[] {
  if (!Array.isArray(sessions) || sessions.length <= 1) {
    return Array.isArray(sessions) ? sessions : [];
  }

  const seenMap = new Map<string, AcademicSession>();

  // Sort candidate sessions so active/current or more recently updated sessions take priority
  const sorted = [...sessions].sort((a, b) => {
    if (a.is_current && !b.is_current) return -1;
    if (!a.is_current && b.is_current) return 1;
    if (a.status === "ACTIVE" && b.status === "ARCHIVED") return -1;
    if (a.status === "ARCHIVED" && b.status === "ACTIVE") return 1;
    const dateA = a.updated_at || a.created_at || a.start_date || "";
    const dateB = b.updated_at || b.created_at || b.start_date || "";
    return dateB.localeCompare(dateA);
  });

  for (const s of sorted) {
    if (!s) continue;
    const normName = (s.name || "").trim().replace(/\s+/g, " ").toLowerCase();
    const normHijri = (s.hijri_year || "").trim().replace(/\s+/g, " ").toLowerCase();
    const normAcademic = (s.academic_year || "").trim().replace(/\s+/g, " ").toLowerCase();

    const keyId = s.id ? `id:${s.id}` : "";
    const keyName = normName ? `name:${normName}` : "";
    const keyYears = (normHijri || normAcademic) ? `years:${normHijri}_${normAcademic}` : "";

    if ((keyId && seenMap.has(keyId)) || (keyName && seenMap.has(keyName)) || (keyYears && seenMap.has(keyYears))) {
      continue;
    }

    if (keyId) seenMap.set(keyId, s);
    if (keyName) seenMap.set(keyName, s);
    if (keyYears) seenMap.set(keyYears, s);
  }

  // Extract unique items preserving order
  const uniqueList = Array.from(new Set(seenMap.values()));

  // Ensure exactly one current session if any current sessions are flagged
  let hasCurrent = false;
  return uniqueList.map((s) => {
    if (s.is_current) {
      if (!hasCurrent) {
        hasCurrent = true;
        return s;
      } else {
        return { ...s, is_current: false };
      }
    }
    return s;
  });
}

export interface ExtendedStudentProfile {
  student_id?: string;
  student_id_formatted?: string;
  student_code?: string;
  first_name?: string;
  last_name?: string;
  roll_number?: string;
  class_id?: string;
  class_name?: string;
  section?: string;
  section_id?: string;
  department_id?: string | null;
  father_name?: string;
  parent_phone?: string;
  address?: string;
  photo_url?: string;
  blood_group?: string;
  date_of_birth?: string;
  gender?: "MALE" | "FEMALE" | string;
  residential_status?: "আবাসিক" | "অনাবাসিক" | "ডে-কেয়ার";
  is_boarding?: boolean;
  boarding_type?: "লিল্লাহ" | "সাধারণ পেইং" | "হাফ-ফ্রি" | "অনাবাসিক" | string;
  is_orphan?: boolean;
  student_category?: string;
  mother_name?: string;
  guardian_name?: string;
  guardian_relation?: string;
  emergency_contact?: string;
  nid_or_birth_cert?: string;
  previous_madrasa?: string;
  room_no?: string;
  seat_no?: string;
  student_status?: "ACTIVE" | "IRREGULAR" | "GRADUATED" | "DROPOUT" | "ALUMNI" | "TC";
  admission_fee?: number;
  monthly_fee?: number;
  khoraki_fee?: number;
  accommodation_fee?: number;
  transport_fee?: number;
  other_fee?: number;
  fee_discount?: number;
  fee_discount_reason?: string;
  total_monthly_fee?: number;
  father_occupation?: string;
  medical_notes?: string;
  remarks?: string;
  completed_hifz_paras?: number[];
  hifz_stage?: "QAIDA" | "NAZERA" | "HIFZ" | "DAWR" | string;
  updated_at?: string;
}

/**
 * Storage key in madrasa metadata
 */
export interface MadrasaMetaWithSessions {
  sessions?: AcademicSession[];
  enrollments?: StudentEnrollment[];
  student_profiles?: Record<string, ExtendedStudentProfile>;
  academic_holidays?: AcademicHoliday[];
  published_exams?: Record<string, {
    is_published: boolean;
    published_at: string;
    published_by?: string;
    note?: string;
  }>;
  weekend_days?: string[];
  biometric_devices?: any[];
  biometric_mappings?: any[];
  biometric_logs?: any[];
  [key: string]: any;
}

function cloneMetadataObject<T extends Record<string, any>>(obj: T): T {
  try {
    return structuredClone(obj);
  } catch {
    return JSON.parse(JSON.stringify(obj));
  }
}

function jsonValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return false;
  }
  const aArr = Array.isArray(a);
  const bArr = Array.isArray(b);
  if (aArr !== bArr) return false;
  if (aArr && bArr) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!jsonValuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
  const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!(k in objB) || objB[k] === undefined) return false;
    if (!jsonValuesEqual(objA[k], objB[k])) return false;
  }
  return true;
}

function isMissingPatchRpcError(error: any): boolean {
  const code = String(error?.code || "");
  const msg = String(error?.message || "");
  return (
    code === "42883" ||
    code === "PGRST202" ||
    /Could not find the function|function .*patch_madrasa_metadata.* does not exist/i.test(msg)
  );
}

function isMissingColumnError(error: any): boolean {
  const code = String(error?.code || "");
  const msg = String(error?.message || "");
  return (
    code === "42703" ||
    code === "PGRST204" ||
    /column|schema cache|does not exist/i.test(msg)
  );
}

function parseRpcRevision(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    return Math.trunc(raw);
  }
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    const parsed = Number(raw.trim());
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

const getRequestMadrasaMetaCache = cache(
  () => new Map<string, Promise<MadrasaMetaWithSessions>>()
);

const getRequestMadrasaReadBaselines = cache(
  () => new Map<string, MadrasaMetaWithSessions>()
);

const metadataReadBaselines = new WeakMap<
  object,
  { madrasaId: string; snapshot: MadrasaMetaWithSessions }
>();

const clientsWithoutPatchRpc = new WeakSet<object>();
let patchRpcBackoffUntilMs = 0;

/**
 * Uncached direct reader for madrasa metadata from the madrasas table.
 */
export async function getMadrasaMetadataUncached(
  madrasaId: string,
  strict = false
): Promise<MadrasaMetaWithSessions> {
  try {
    const adminClient = await createAdminClient();
    const { data, error } = await adminClient
      .from("madrasas")
      .select("*")
      .eq("id", madrasaId)
      .single();
    if (strict && (error || !data))
      throw new Error(error?.message || "প্রতিষ্ঠানের তথ্য পাওয়া যায়নি।");
    if (error || !data) return {};
    const dedicated =
      data.metadata && typeof data.metadata === "object" ? data.metadata : {};
    if (!data.registration_no) {
      return dedicated;
    }

    if (data.registration_no.trimStart().startsWith("{")) {
      try {
        return { ...dedicated, ...JSON.parse(data.registration_no) };
      } catch {
        if (strict) throw new Error("প্রতিষ্ঠানের সংরক্ষিত ডেটা পড়া যায়নি।");
        return { ...dedicated, reg_no: data.registration_no };
      }
    }

    return { ...dedicated, reg_no: data.registration_no };
  } catch (err) {
    if (strict) throw err;
    console.error("Error reading madrasa metadata:", err);
    return {};
  }
}

/**
 * Helper to get parsed metadata from madrasas table with per-request deduplication,
 * shared cross-request revision-checked server caching (`lib/madrasa-store.ts`),
 * and write-through cache invalidation on saveMadrasaMetadata.
 */
export async function getMadrasaMetadata(
  madrasaId: string,
  strict = false
): Promise<MadrasaMetaWithSessions> {
  if (!madrasaId) return {};
  const cacheMap = getRequestMadrasaMetaCache();
  const rev = getRequestJsonStoreRevision(madrasaId, "meta");
  const key = `${madrasaId}:${rev}:${strict ? "1" : "0"}`;
  let pending = cacheMap.get(key);
  if (!pending && !strict) {
    const strictPending = cacheMap.get(`${madrasaId}:${rev}:1`);
    if (strictPending) {
      pending = strictPending.catch(() => ({}));
      cacheMap.set(key, pending);
    }
  }
  if (!pending) {
    pending = readMergedMetaStore(madrasaId, strict)
      .then((res) => {
        if (strict && !cacheMap.has(`${madrasaId}:${rev}:0`)) {
          cacheMap.set(`${madrasaId}:${rev}:0`, Promise.resolve(res));
        }
        return res;
      })
      .catch((err) => {
        cacheMap.delete(key);
        throw err;
      });
    cacheMap.set(key, pending);
  }
  const meta = await pending;
  const cloned = cloneMetadataObject(meta);
  metadataReadBaselines.set(cloned, { madrasaId, snapshot: meta });
  try {
    getRequestMadrasaReadBaselines().set(madrasaId, meta);
  } catch {
    // Ignore outside React request context
  }
  return cloned;
}

/**
 * Reads madrasa metadata along with its current `meta_revision` (when available)
 * so callers performing whole-array read-modify-write can pass `expectedRevision`
 * to `saveMadrasaMetadata` and fail closed on concurrent conflicts instead of silent overwrite.
 */
export async function getMadrasaMetadataWithRevision(
  madrasaId: string,
  strict = true
): Promise<{ meta: MadrasaMetaWithSessions; revision: number | null }> {
  if (!madrasaId) return { meta: {}, revision: null };
  const { meta, revision } = await readMergedMetaStoreWithRevision(madrasaId, strict, {
    bypassCache: true,
  });
  const cloned = cloneMetadataObject(meta);
  metadataReadBaselines.set(cloned, { madrasaId, snapshot: meta });
  try {
    getRequestMadrasaReadBaselines().set(madrasaId, meta);
  } catch {
    // Ignore outside React request context
  }
  return { meta: cloned, revision };
}

/**
 * Invalidate both the per-request madrasa metadata cache and the shared
 * cross-request server cache after direct DB or RPC updates that bypass
 * saveMadrasaMetadata (e.g. payroll RPCs / direct updates).
 */
export function invalidateMadrasaMetadataCache(madrasaId: string): void {
  if (!madrasaId) return;
  invalidateJsonStoreServerCache(madrasaId, "meta");
  try {
    const cacheMap = getRequestMadrasaMetaCache();
    for (const k of Array.from(cacheMap.keys())) {
      if (k.startsWith(`${madrasaId}:`)) {
        cacheMap.delete(k);
      }
    }
    getRequestMadrasaReadBaselines().delete(madrasaId);
  } catch {
    // Ignore outside React request context
  }
}

export interface SaveMadrasaMetadataOptions {
  /**
   * Explicit top-level keys to remove from the merged metadata object.
   * Absent keys are preserved by default so partial saves can never wipe unrelated keys.
   */
  deleteKeys?: string[];
  /**
   * When explicitly set to `true`, writes `meta` verbatim instead of merge-preserving
   * existing keys. Use only for intentional full-document replacements.
   */
  replace?: boolean;
  /**
   * When `true`, treats every defined own key of `meta` as an explicit partial patch
   * (no diff filtering against prior read baselines).
   */
  partial?: boolean;
  /**
   * Optimistic-concurrency guard: when provided (non-null), the write MUST match this
   * `meta_revision` and fails closed (`false`) on concurrent conflict instead of silently
   * retrying/overwriting a stale array snapshot.
   */
  expectedRevision?: number | null;
}

/**
 * Pure merge-preserve combiner for madrasa metadata writes.
 * Absent keys in `patch` survive from `existing` unless listed in `options.deleteKeys`
 * or `options.replace === true`.
 */
export function mergeMadrasaMetadataPatch(
  existing: MadrasaMetaWithSessions | null | undefined,
  patch: MadrasaMetaWithSessions | null | undefined,
  options?: SaveMadrasaMetadataOptions
): MadrasaMetaWithSessions {
  if (options?.replace === true) {
    const replaced: MadrasaMetaWithSessions = { ...(patch || {}) };
    if (Array.isArray(options.deleteKeys)) {
      for (const key of options.deleteKeys) {
        delete replaced[key];
      }
    }
    return replaced;
  }
  const merged: MadrasaMetaWithSessions = {
    ...(existing || {}),
    ...(patch || {}),
  };
  if (Array.isArray(options?.deleteKeys)) {
    for (const key of options.deleteKeys) {
      delete merged[key];
    }
  }
  return merged;
}

/**
 * Pure delta extractor (FOLLOWUP142): compares `incoming` against the `baseline`
 * snapshot the caller originally read and returns ONLY the top-level keys whose
 * values changed or were newly added. Absent keys are never added to the patch
 * (preserving F137 merge-preserve semantics).
 */
export function extractMadrasaMetadataDelta(
  baseline: MadrasaMetaWithSessions | null | undefined,
  incoming: MadrasaMetaWithSessions | null | undefined
): { patch: Record<string, any>; changedKeys: string[] } {
  const patch: Record<string, any> = {};
  const changedKeys: string[] = [];
  if (!incoming || typeof incoming !== "object") {
    return { patch, changedKeys };
  }
  const base = baseline && typeof baseline === "object" ? baseline : null;
  for (const [k, v] of Object.entries(incoming)) {
    if (v === undefined) continue;
    if (!base || !(k in base) || !jsonValuesEqual(base[k], v)) {
      patch[k] = v;
      changedKeys.push(k);
    }
  }
  return { patch, changedKeys };
}

function resolveDeltaPatchForWrite(
  madrasaId: string,
  meta: MadrasaMetaWithSessions,
  options?: SaveMadrasaMetadataOptions
): {
  patch: Record<string, any>;
  knownFullBefore: MadrasaMetaWithSessions | null;
  trackedObject: boolean;
} {
  const tracked =
    meta && typeof meta === "object" ? metadataReadBaselines.get(meta) : undefined;
  let reqBase: MadrasaMetaWithSessions | null = null;
  try {
    reqBase = getRequestMadrasaReadBaselines().get(madrasaId) ?? null;
  } catch {
    reqBase = null;
  }

  // Explicit partial caller (e.g. patchMadrasaMetadata): send every defined key directly.
  if (options?.partial === true) {
    const patch: Record<string, any> = {};
    for (const [k, v] of Object.entries(meta || {})) {
      if (v !== undefined) patch[k] = v;
    }
    return { patch, knownFullBefore: reqBase, trackedObject: false };
  }

  // Caller mutated the cloned object returned by getMadrasaMetadata(madrasaId) in place.
  if (tracked && tracked.madrasaId === madrasaId) {
    const { patch } = extractMadrasaMetadataDelta(tracked.snapshot, meta);
    return { patch, knownFullBefore: tracked.snapshot, trackedObject: true };
  }

  // Caller spread `{ ...meta, changedKey: nextVal }` from a getMadrasaMetadata() read in this request.
  if (reqBase && meta && typeof meta === "object") {
    const baseKeys = Object.keys(reqBase).filter((k) => reqBase![k] !== undefined);
    const isFullSpread = baseKeys.length > 0 && baseKeys.every((k) => k in meta);
    if (isFullSpread) {
      const { patch } = extractMadrasaMetadataDelta(reqBase, meta);
      return { patch, knownFullBefore: reqBase, trackedObject: false };
    }
  }

  // Caller passed an explicit partial object (subset of keys) without replace=true.
  const patch: Record<string, any> = {};
  for (const [k, v] of Object.entries(meta || {})) {
    if (v !== undefined) patch[k] = v;
  }
  return { patch, knownFullBefore: reqBase, trackedObject: false };
}

/**
 * Explicit partial/merge writer for small madrasa metadata saves (FOLLOWUP142).
 * Sends ONLY the supplied top-level `patch` keys (and optional `deleteKeys`)
 * to `public.patch_madrasa_metadata` (or falls back to revision-checked CAS merge
 * before the SQL migration is applied). Untouched keys always survive.
 */
export async function patchMadrasaMetadata(
  madrasaId: string,
  patch: Partial<MadrasaMetaWithSessions>,
  options?: Omit<SaveMadrasaMetadataOptions, "replace" | "partial">
): Promise<boolean> {
  return saveMadrasaMetadata(madrasaId, patch as MadrasaMetaWithSessions, {
    ...options,
    partial: true,
  });
}

/**
 * Helper to save metadata to madrasas table with partial/merge writes (FOLLOWUP142)
 * and merge-preserve protection (FOLLOWUP137) so small saves neither rewrite the
 * whole metadata blob nor wipe unrelated/concurrent keys.
 *
 * Execution tiers:
 *   1. Primary: atomic server-side JSONB merge via `public.patch_madrasa_metadata`
 *      under a single-tenant `FOR UPDATE` row lock (uploads ONLY changed keys).
 *   2. Fail-soft fallback (before SQL migration or when `replace: true`):
 *      optimistic-concurrency CAS retry loop on `meta_revision` so concurrent small
 *      saves never lose each other's keys.
 *
 * Preserves FOLLOWUP84 freshness (`meta_revision` bump + cross-request invalidation),
 * tenant isolation, `finance_source_revision` / `round7_guard_registry` triggers,
 * and F137 merge-preserve semantics.
 */
export async function saveMadrasaMetadata(
  madrasaId: string,
  meta: MadrasaMetaWithSessions,
  options?: SaveMadrasaMetadataOptions
): Promise<boolean> {
  if (!madrasaId) return false;
  const cacheMap = getRequestMadrasaMetaCache();
  const clearLocalKeys = () => {
    for (const k of Array.from(cacheMap.keys())) {
      if (k.startsWith(`${madrasaId}:`)) {
        cacheMap.delete(k);
      }
    }
  };
  const deleteKeys = Array.isArray(options?.deleteKeys)
    ? Array.from(
        new Set(
          options.deleteKeys
            .map((k) => String(k || "").trim())
            .filter(Boolean)
        )
      )
    : [];

  try {
    const adminClient = await createAdminClient();

    // -----------------------------------------------------------------------
    // Intentional full-document replacement (`options.replace === true`)
    // -----------------------------------------------------------------------
    if (options?.replace === true) {
      const payload = mergeMadrasaMetadataPatch(undefined, meta, {
        ...options,
        deleteKeys,
      });
      const jsonStr = JSON.stringify(payload);
      const { error } = await adminClient
        .from("madrasas")
        .update({ registration_no: jsonStr })
        .eq("id", madrasaId);

      if (error) {
        console.error("Error saving madrasa metadata:", error);
        invalidateJsonStoreServerCache(madrasaId, "meta");
        clearLocalKeys();
        return false;
      }

      if (deleteKeys.length > 0) {
        await pruneDedicatedMetadataKeys(adminClient, madrasaId, deleteKeys);
      }

      invalidateJsonStoreServerCache(madrasaId, "meta");
      clearLocalKeys();
      const nextRev = getRequestJsonStoreRevision(madrasaId, "meta");
      const snap = cloneMetadataObject(payload);
      cacheMap.set(`${madrasaId}:${nextRev}:0`, Promise.resolve(snap));
      cacheMap.set(`${madrasaId}:${nextRev}:1`, Promise.resolve(snap));
      return true;
    }

    // -----------------------------------------------------------------------
    // Extract ONLY the changed/explicit keys so untouched keys are never overwritten
    // -----------------------------------------------------------------------
    const { patch, knownFullBefore, trackedObject } = resolveDeltaPatchForWrite(
      madrasaId,
      meta,
      options
    );
    const hasPatchKeys = Object.keys(patch).length > 0;
    if (!hasPatchKeys && deleteKeys.length === 0) {
      return true;
    }

    // -----------------------------------------------------------------------
    // Tier 1: Atomic server-side partial JSONB merge RPC (zero full-blob upload)
    // Skip Tier 1 when caller requests strict `expectedRevision` CAS conflict check.
    // -----------------------------------------------------------------------
    const hasExpectedRevision =
      options?.expectedRevision !== undefined && options.expectedRevision !== null;
    const isTestEnv = Boolean(process.env.VITEST);
    const rpcBackoffActive = !isTestEnv && Date.now() < patchRpcBackoffUntilMs;
    const canTryPatchRpc =
      !hasExpectedRevision &&
      typeof (adminClient as any)?.rpc === "function" &&
      !clientsWithoutPatchRpc.has(adminClient as unknown as object) &&
      !rpcBackoffActive;

    if (canTryPatchRpc) {
      const cachedRevBefore = getCachedMetaStoreRevision(madrasaId);
      const { data: rpcData, error: rpcError } = await (adminClient as any).rpc(
        "patch_madrasa_metadata",
        {
          p_tenant: madrasaId,
          p_patch: patch,
          p_delete_keys: deleteKeys,
        }
      );

      if (!rpcError) {
        invalidateJsonStoreServerCache(madrasaId, "meta");
        clearLocalKeys();

        const rpcPrevRev = parseRpcRevision(rpcData?.prev_revision);
        const concurrentWriteOccurred =
          rpcPrevRev !== null &&
          cachedRevBefore !== null &&
          rpcPrevRev !== cachedRevBefore;

        if (knownFullBefore && !concurrentWriteOccurred) {
          const nextFull = mergeMadrasaMetadataPatch(knownFullBefore, patch, {
            deleteKeys,
          });
          const nextRev = getRequestJsonStoreRevision(madrasaId, "meta");
          const snap = cloneMetadataObject(nextFull);
          cacheMap.set(`${madrasaId}:${nextRev}:0`, Promise.resolve(snap));
          cacheMap.set(`${madrasaId}:${nextRev}:1`, Promise.resolve(snap));
          if (trackedObject) {
            metadataReadBaselines.set(meta, { madrasaId, snapshot: snap });
          }
        } else if (trackedObject) {
          metadataReadBaselines.set(meta, {
            madrasaId,
            snapshot: cloneMetadataObject(meta),
          });
        }
        return true;
      }

      if (isMissingPatchRpcError(rpcError)) {
        clientsWithoutPatchRpc.add(adminClient as unknown as object);
        if (!isTestEnv) {
          patchRpcBackoffUntilMs = Date.now() + 30_000;
        }
      } else {
        // Real DB/trigger error (e.g. finance_guard_source_revision / round7_guard_registry):
        // fail closed immediately — never bypass DB guards via fallback overwrite.
        console.error("Error patching madrasa metadata via RPC:", rpcError);
        invalidateJsonStoreServerCache(madrasaId, "meta");
        clearLocalKeys();
        return false;
      }
    }

    // -----------------------------------------------------------------------
    // Tier 2 (Fail-Soft Fallback): Optimistic-concurrency CAS merge on meta_revision
    // Attempt 0 reuses warm FOLLOWUP84 cache (0 extra full-blob SELECTs);
    // concurrent conflict retries re-read fresh from DB and re-apply ONLY `patch`.
    // -----------------------------------------------------------------------
    const MAX_CAS_ATTEMPTS = hasExpectedRevision ? 1 : 5;
    let finalPayload: MadrasaMetaWithSessions | null = null;
    let committed = false;

    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      const { meta: existing, revision: currentRev } =
        await readMergedMetaStoreWithRevision(madrasaId, true, {
          bypassCache: hasExpectedRevision || attempt > 0,
        });
      if (
        hasExpectedRevision &&
        currentRev !== null &&
        currentRev !== options!.expectedRevision
      ) {
        // Concurrent write already bumped meta_revision — fail fast instead of silently overwriting
        invalidateJsonStoreServerCache(madrasaId, "meta");
        clearLocalKeys();
        return false;
      }
      const expectedRev = hasExpectedRevision
        ? (currentRev !== null ? options!.expectedRevision! : null)
        : currentRev;
      const payload = mergeMadrasaMetadataPatch(existing, patch, { deleteKeys });
      const jsonStr = JSON.stringify(payload);
      const eqIdQuery: any = adminClient
        .from("madrasas")
        .update({ registration_no: jsonStr })
        .eq("id", madrasaId);

      if (expectedRev !== null && typeof eqIdQuery?.eq === "function") {
        const casQuery = eqIdQuery.eq("meta_revision", expectedRev);
        const supportsSelect = typeof casQuery?.select === "function";
        const casRes = supportsSelect
          ? await casQuery.select("id").maybeSingle()
          : await casQuery;

        if (casRes?.error) {
          if (isMissingColumnError(casRes.error)) {
            const plainRes = await adminClient
              .from("madrasas")
              .update({ registration_no: jsonStr })
              .eq("id", madrasaId);
            if (plainRes.error) {
              console.error("Error saving madrasa metadata:", plainRes.error);
              invalidateJsonStoreServerCache(madrasaId, "meta");
              clearLocalKeys();
              return false;
            }
            finalPayload = payload;
            committed = true;
            break;
          }
          console.error("Error saving madrasa metadata:", casRes.error);
          invalidateJsonStoreServerCache(madrasaId, "meta");
          clearLocalKeys();
          return false;
        }

        if (supportsSelect && !casRes?.data) {
          // Concurrent update bumped meta_revision — fail fast when expectedRevision was specified,
          // otherwise invalidate and retry with fresh row.
          invalidateJsonStoreServerCache(madrasaId, "meta");
          clearLocalKeys();
          if (hasExpectedRevision) return false;
          continue;
        }

        finalPayload = payload;
        committed = true;
        break;
      }

      const plainRes = await eqIdQuery;
      if (plainRes?.error) {
        console.error("Error saving madrasa metadata:", plainRes.error);
        invalidateJsonStoreServerCache(madrasaId, "meta");
        clearLocalKeys();
        return false;
      }
      finalPayload = payload;
      committed = true;
      break;
    }

    if (!committed || !finalPayload) {
      console.error("Concurrent conflict saving madrasa metadata after retries");
      invalidateJsonStoreServerCache(madrasaId, "meta");
      clearLocalKeys();
      return false;
    }

    if (deleteKeys.length > 0) {
      await pruneDedicatedMetadataKeys(adminClient, madrasaId, deleteKeys);
    }

    invalidateJsonStoreServerCache(madrasaId, "meta");
    clearLocalKeys();
    const nextRev = getRequestJsonStoreRevision(madrasaId, "meta");
    const snap = cloneMetadataObject(finalPayload);
    cacheMap.set(`${madrasaId}:${nextRev}:0`, Promise.resolve(snap));
    cacheMap.set(`${madrasaId}:${nextRev}:1`, Promise.resolve(snap));
    if (trackedObject) {
      metadataReadBaselines.set(meta, { madrasaId, snapshot: snap });
    }
    return true;
  } catch (err) {
    console.error("Exception saving madrasa metadata:", err);
    invalidateJsonStoreServerCache(madrasaId, "meta");
    clearLocalKeys();
    return false;
  }
}

async function pruneDedicatedMetadataKeys(
  adminClient: any,
  madrasaId: string,
  deleteKeys: string[]
): Promise<void> {
  try {
    const { data: row } = await adminClient
      .from("madrasas")
      .select("metadata")
      .eq("id", madrasaId)
      .single();
    if (row && row.metadata && typeof row.metadata === "object") {
      const nextDedicated = { ...(row.metadata as Record<string, any>) };
      let changed = false;
      for (const key of deleteKeys) {
        if (key in nextDedicated) {
          delete nextDedicated[key];
          changed = true;
        }
      }
      if (changed) {
        await adminClient
          .from("madrasas")
          .update({ metadata: nextDedicated })
          .eq("id", madrasaId);
      }
    }
  } catch {
    // Dedicated `metadata` column may not exist on older schemas; non-fatal.
  }
}

/**
 * Pure data helper to enrich student object with metadata profile & admissions
 */
export function hydrateStudentWithMetadata(
  student: any,
  meta: any,
  admissionByStudentId?: Map<string, any>
) {
  if (!student) return student;
  const profile = meta?.student_profiles?.[student.id] || {};
  const admission = admissionByStudentId
    ? admissionByStudentId.get(student.id)
    : (meta?.admissions || []).find((a: any) => a.confirmed_student_id === student.id);

  const residentialStatus = profile.residential_status !== undefined
    ? profile.residential_status
    : (admission?.residential_status || student.residential_status || "অনাবাসিক");

  const isBoarding = profile.is_boarding !== undefined
    ? Boolean(profile.is_boarding)
    : (student.is_boarding !== undefined ? Boolean(student.is_boarding) : (residentialStatus === "আবাসিক"));

  const boardingType = profile.boarding_type !== undefined
    ? profile.boarding_type
    : (isBoarding ? "সাধারণ পেইং" : "অনাবাসিক");

  // Promotion/transfer updates students.class_id (including an intentional NULL).
  const resolvedClassId = ('class_id' in student ? student.class_id : profile.class_id) || '';
  const sameClass = resolvedClassId && (!profile.class_id || profile.class_id === resolvedClassId);
  const resolvedClassName = (Array.isArray(student.classes) ? student.classes[0]?.name : student.classes?.name) || (sameClass && profile.class_name) || (resolvedClassId && student.class_name) || "";

  const rawExplicitId =
    profile.student_code ||
    profile.student_id_formatted ||
    (!isUuid(profile.student_id) ? profile.student_id : "") ||
    student.student_code ||
    student.student_id_formatted ||
    (!isUuid(student.student_id) ? student.student_id : "") ||
    (!isUuid(student.id_number) ? student.id_number : "") ||
    admission?.student_id ||
    admission?.admission_no ||
    "";

  const resolvedStudentId = rawExplicitId || "";

  const rawFirst = String(profile.first_name ?? student.first_name ?? "").trim();
  const rawLast = String(
    profile.last_name !== undefined ? profile.last_name : student.last_name ?? "",
  ).trim();
  const dedupedLast =
    rawFirst && rawLast && rawLast.startsWith(rawFirst)
      ? rawLast.slice(rawFirst.length).trim()
      : rawLast === rawFirst
        ? ""
        : rawLast;

  const rawPhotoUrl = String(
    profile.photo_url || student.photo_url || admission?.photo_url || "",
  ).trim();
  const isLegacyStockPhoto =
    rawPhotoUrl.includes("photo-1544717305-2782549b5136") ||
    rawPhotoUrl.includes("photo-1534528741775-53994a69daeb") ||
    rawPhotoUrl.includes("images.unsplash.com");
  const cleanPhotoUrl = isLegacyStockPhoto ? "" : rawPhotoUrl;

  return {
    ...student,
    first_name: rawFirst,
    last_name: dedupedLast,
    student_id: resolvedStudentId,
    student_id_formatted: resolvedStudentId,
    roll_number: 'roll_number' in student ? (student.roll_number || '') : (profile.roll_number || ''),
    section: 'section' in student ? student.section || '' : sameClass && profile.section || '',
    section_id: 'section_id' in student ? (student.section_id || null) : (sameClass ? (profile.section_id || null) : null),
    department_id: student.department_id ?? profile.department_id ?? null,
    class_id: resolvedClassId,
    class_name: resolvedClassName,
    classes: student.classes || (resolvedClassName ? { id: resolvedClassId, name: resolvedClassName } : undefined),
    father_name: profile.father_name || student.father_name || "",
    parent_phone: profile.parent_phone || student.parent_phone || "",
    address: profile.address || student.address || "",
    photo_url: cleanPhotoUrl,
    residential_status: residentialStatus,
    is_boarding: isBoarding,
    boarding_type: boardingType,
    is_orphan: Boolean(
      profile.is_orphan ||
        student.is_orphan ||
        String(profile.student_category || student.student_category || "").toUpperCase() === "ORPHAN"
    ),
    student_category:
      profile.student_category ||
      student.student_category ||
      (profile.is_orphan || student.is_orphan ? "ORPHAN" : undefined),
    mother_name: profile.mother_name || admission?.mother_name || student.mother_name || "",
    guardian_name: profile.guardian_name || admission?.guardian_name || student.guardian_name || "",
    guardian_relation: profile.guardian_relation || admission?.guardian_relation || student.guardian_relation || "",
    emergency_contact: profile.emergency_contact || admission?.emergency_contact || student.emergency_contact || "",
    nid_or_birth_cert: profile.nid_or_birth_cert || admission?.birth_certificate_no || student.nid_or_birth_cert || "",
    previous_madrasa: profile.previous_madrasa || admission?.previous_institution || student.previous_madrasa || "",
    room_no: profile.room_no !== undefined ? profile.room_no : (student.room_no || ""),
    seat_no: profile.seat_no !== undefined ? profile.seat_no : (student.seat_no || ""),
    student_status: profile.student_status || student.student_status || "ACTIVE",
    admission_fee: profile.admission_fee !== undefined ? Number(profile.admission_fee) : 0,
    monthly_fee: profile.monthly_fee !== undefined ? Number(profile.monthly_fee) : (student.monthly_fee || 0),
    khoraki_fee: profile.khoraki_fee !== undefined ? Number(profile.khoraki_fee) : 0,
    accommodation_fee: profile.accommodation_fee !== undefined ? Number(profile.accommodation_fee) : 0,
    transport_fee: profile.transport_fee !== undefined ? Number(profile.transport_fee) : 0,
    other_fee: profile.other_fee !== undefined ? Number(profile.other_fee) : 0,
    fee_discount: profile.fee_discount !== undefined ? Number(profile.fee_discount) : 0,
    fee_discount_reason: profile.fee_discount_reason || "",
    total_monthly_fee: profile.total_monthly_fee !== undefined ? Number(profile.total_monthly_fee) : (
      Number(profile.monthly_fee || student.monthly_fee || 0) +
      Number(profile.khoraki_fee || 0) +
      Number(profile.accommodation_fee || 0) +
      Number(profile.transport_fee || 0) +
      Number(profile.other_fee || 0) -
      Number(profile.fee_discount || 0)
    ),
    father_occupation: profile.father_occupation || "",
    medical_notes: profile.medical_notes !== undefined ? profile.medical_notes : (student.medical_notes || ""),
    remarks: profile.remarks !== undefined ? profile.remarks : (student.remarks || ""),
    blood_group: profile.blood_group || student.blood_group || admission?.blood_group || "",
    date_of_birth: profile.date_of_birth || student.date_of_birth || admission?.date_of_birth || "",
    gender: profile.gender || student.gender || admission?.gender || "",
    show_student_id_prefix: resolveShowStudentIdPrefix(meta),
    madrasa_prefix: resolveShowStudentIdPrefix(meta)
      ? meta?.id_prefix ||
        meta?.prefix ||
        meta?.short_code ||
        meta?.madrasa_info?.id_prefix ||
        meta?.madrasa_info?.prefix ||
        meta?.madrasa_info?.short_code ||
        student.madrasa_prefix ||
        ""
      : "",
    prefix: resolveShowStudentIdPrefix(meta)
      ? meta?.id_prefix ||
        meta?.prefix ||
        meta?.short_code ||
        meta?.madrasa_info?.id_prefix ||
        meta?.madrasa_info?.prefix ||
        meta?.madrasa_info?.short_code ||
        student.prefix ||
        ""
      : "",
  };
}
