import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  getRequestJsonStoreRevision,
  invalidateJsonStoreServerCache,
  readMergedMetaStore,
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

const getRequestMadrasaMetaCache = cache(
  () => new Map<string, Promise<MadrasaMetaWithSessions>>()
);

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
  return cloneMetadataObject(meta);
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
 * Helper to save metadata to madrasas table with merge-preserve protection so
 * partial saves never wipe unrelated keys. Immediately updates the request cache
 * and invalidates the shared cross-request server cache so the next request re-probes.
 */
export async function saveMadrasaMetadata(
  madrasaId: string,
  meta: MadrasaMetaWithSessions,
  options?: SaveMadrasaMetadataOptions
): Promise<boolean> {
  const cacheMap = getRequestMadrasaMetaCache();
  const clearLocalKeys = () => {
    for (const k of Array.from(cacheMap.keys())) {
      if (k.startsWith(`${madrasaId}:`)) {
        cacheMap.delete(k);
      }
    }
  };
  try {
    let payload: MadrasaMetaWithSessions;
    if (options?.replace === true) {
      payload = mergeMadrasaMetadataPatch(undefined, meta, options);
    } else {
      // Uses revision-checked store (0 extra full-blob queries on warm cache) and fails closed
      // on DB read error so a failed read can never trigger a destructive overwrite.
      const existing = await readMergedMetaStore(madrasaId, true);
      payload = mergeMadrasaMetadataPatch(existing, meta, options);
    }

    const adminClient = await createAdminClient();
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

    // If keys were explicitly deleted, also prune them from dedicated `metadata` JSONB column
    // (best-effort) so merged reads cannot resurrect deleted keys from `madrasas.metadata`.
    if (Array.isArray(options?.deleteKeys) && options.deleteKeys.length > 0) {
      try {
        const { data: row } = await adminClient
          .from("madrasas")
          .select("metadata")
          .eq("id", madrasaId)
          .single();
        if (row && row.metadata && typeof row.metadata === "object") {
          const nextDedicated = { ...(row.metadata as Record<string, any>) };
          let changed = false;
          for (const key of options.deleteKeys) {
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

    invalidateJsonStoreServerCache(madrasaId, "meta");
    clearLocalKeys();
    const nextRev = getRequestJsonStoreRevision(madrasaId, "meta");
    const snap = cloneMetadataObject(payload);
    cacheMap.set(`${madrasaId}:${nextRev}:0`, Promise.resolve(snap));
    cacheMap.set(`${madrasaId}:${nextRev}:1`, Promise.resolve(snap));
    return true;
  } catch (err) {
    console.error("Exception saving madrasa metadata:", err);
    invalidateJsonStoreServerCache(madrasaId, "meta");
    clearLocalKeys();
    return false;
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
