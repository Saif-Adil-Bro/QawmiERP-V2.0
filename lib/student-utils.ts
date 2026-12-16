import {
  extractMadrasaPrefix,
  formatStudentIdWithPrefix,
  normalizeStudentIdWithPrefix,
  resolveShowStudentIdPrefix,
} from "./madrasa-prefix";
import { classifyBoardingCategory } from "./finance/boarding-charges";

/**
 * Centralized utilities for student calculations and formatting.
 * Single source of truth for student ID resolution across the entire system.
 */

export type IdYearFormat = "hijri" | "gregorian" | "auto";

let cachedClientMadrasaPrefix: string = "";
let cachedClientShowStudentIdPrefix: boolean = true;
let cachedClientIdYearFormat: IdYearFormat = "hijri";

/**
 * Register or update the active madrasa prefix globally in memory & localStorage.
 * Client-only: never mutates module state on the server where multiple tenants share a process.
 */
export function setActiveMadrasaPrefix(prefix: string | null | undefined) {
  if (typeof window === "undefined") return;
  if (typeof prefix === "string") {
    const clean = prefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    cachedClientMadrasaPrefix = clean;
    try {
      if (clean) {
        localStorage.setItem("active_madrasa_prefix", clean);
      } else {
        localStorage.removeItem("active_madrasa_prefix");
      }
    } catch {}
  }
}

/**
 * Register or update whether student IDs should display the madrasa prefix (client-only).
 */
export function setActiveShowStudentIdPrefix(show: boolean | null | undefined) {
  if (typeof window === "undefined") return;
  if (typeof show === "boolean") {
    cachedClientShowStudentIdPrefix = show;
    try {
      localStorage.setItem("active_show_student_id_prefix", show ? "true" : "false");
    } catch {}
  }
}

/**
 * Retrieve whether student IDs should display the madrasa prefix (client-only, default `true`).
 */
export function getActiveShowStudentIdPrefix(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const stored = localStorage.getItem("active_show_student_id_prefix");
    if (stored === "false" || stored === "0") {
      cachedClientShowStudentIdPrefix = false;
      return false;
    }
    if (stored === "true" || stored === "1") {
      cachedClientShowStudentIdPrefix = true;
      return true;
    }
  } catch {}
  return cachedClientShowStudentIdPrefix;
}

/**
 * Retrieve the current active madrasa prefix (client-only).
 */
export function getActiveMadrasaPrefix(): string {
  if (typeof window === "undefined") return "";
  if (!getActiveShowStudentIdPrefix()) return "";
  if (cachedClientMadrasaPrefix) return cachedClientMadrasaPrefix;
  try {
    const stored =
      localStorage.getItem("active_madrasa_prefix") ||
      localStorage.getItem("pad_madrasa_prefix") ||
      localStorage.getItem("madrasa_prefix");
    if (stored) {
      cachedClientMadrasaPrefix = stored.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
      return cachedClientMadrasaPrefix;
    }
  } catch {}
  return "";
}

/**
 * Register or update the active student ID year format ("hijri" | "gregorian" | "auto")
 */
export function setActiveIdYearFormat(format: IdYearFormat | string | null | undefined) {
  if (format && (format === "hijri" || format === "gregorian" || format === "auto")) {
    cachedClientIdYearFormat = format as IdYearFormat;
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem("active_id_year_format", format);
      } catch {}
    }
  }
}

/**
 * Retrieve current active student ID year format
 */
export function getActiveIdYearFormat(): IdYearFormat {
  if (cachedClientIdYearFormat) return cachedClientIdYearFormat;
  if (typeof window !== "undefined") {
    try {
      const stored = localStorage.getItem("active_id_year_format");
      if (stored === "hijri" || stored === "gregorian" || stored === "auto") {
        cachedClientIdYearFormat = stored as IdYearFormat;
        return cachedClientIdYearFormat;
      }
    } catch {}
  }
  return "hijri";
}

/**
 * Helper to identify UUIDs (32 hex characters with dashes, or 30+ char random hashes)
 */
export function isUuid(val: any): boolean {
  if (!val || typeof val !== "string") return false;
  const clean = val.trim();
  return (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean) ||
    clean.length >= 30
  );
}

/**
 * Resolves the student ID number prioritizing original/custom ID, admission number, or generated standard ID.
 * Formats with the unified Madrasa prefix and hyphen (e.g. "AH-480001") when enabled, or bare digits ("480001")
 * when `madrasaPrefix` is explicitly `""` or `show_student_id_prefix` is disabled.
 */
const ISLAMIC_YEAR_FORMATTER: Intl.DateTimeFormat | null = (() => {
  try {
    return new Intl.DateTimeFormat("en-US-u-ca-islamic", { year: "numeric" });
  } catch {
    return null;
  }
})();

function resolveIslamicYear(dateObj: Date): number {
  if (ISLAMIC_YEAR_FORMATTER) {
    try {
      const parsed = parseInt(
        ISLAMIC_YEAR_FORMATTER.format(dateObj).replace(/[^0-9]/g, ""),
        10
      );
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    } catch {
      // fall through to approximation
    }
  }
  return Math.floor((dateObj.getFullYear() - 622) * 1.0307) + 1;
}

function isValidExplicitCandidate(id: unknown): id is string {
  return typeof id === "string" && id.trim() !== "" && !isUuid(id) && id.trim().length < 25;
}

function extractExplicitIdCandidate(s: any): string | undefined {
  if (!s) return undefined;
  const candidateIds = [
    s.student_id_code,
    s.student_code,
    s.student_id_formatted,
    s.admission_no,
    s.admission_number,
    s.student_id_number,
    s.student_id,
    s.custom_id,
    s.registration_no,
    s.reg_no,
    s.id_number,
  ];
  return candidateIds.find(isValidExplicitCandidate);
}

function extractClaimedIdCandidate(s: any): string | undefined {
  if (!s) return undefined;
  const candidateIds = [
    s.student_id_code,
    s.student_code,
    s.admission_no,
    s.admission_number,
    s.student_id_number,
    s.student_id,
    s.custom_id,
    s.registration_no,
    s.reg_no,
    s.id_number,
  ];
  return candidateIds.find(isValidExplicitCandidate);
}

function compareStudentsChronologically(a: any, b: any): number {
  const aTime = a?.created_at ? new Date(a.created_at).getTime() : 0;
  const bTime = b?.created_at ? new Date(b.created_at).getTime() : 0;
  if (aTime !== bTime) return aTime - bTime;
  return String(a?.id || "").localeCompare(String(b?.id || ""));
}

interface StudentIdYearBucket {
  students: any[];
  indexByStudentId: Map<any, number>;
  firstClaimedIndexByNormId: Map<string, number>;
}

export interface StudentIdLookupContext {
  prefix: string;
  sortedAll: any[];
  firstIndexByStudentId: Map<any, number>;
  firstExplicitIndexByNormId: Map<string, number>;
  explicitIdCounts: Map<string, number>;
  byGregorianYear: Map<number, StudentIdYearBucket>;
  byHijriYear: Map<number, StudentIdYearBucket>;
}

/**
 * Precomputes the sorted student order, normalized explicit-ID count/first-index maps,
 * and per-year buckets ONCE for a student list so `getStudentIdNumber` runs in O(1)
 * per student instead of O(N log N) per student.
 */
export function buildStudentIdContext(
  allStudents: any[],
  madrasaPrefix?: string,
  options?: { showPrefix?: boolean }
): StudentIdLookupContext {
  const effectivePrefix =
    options?.showPrefix === false
      ? ""
      : typeof madrasaPrefix === "string"
        ? madrasaPrefix.trim().toUpperCase()
        : "";

  const sortedAll = Array.isArray(allStudents) && allStudents.length > 0
    ? [...allStudents].sort(compareStudentsChronologically)
    : [];

  const firstIndexByStudentId = new Map<any, number>();
  const firstExplicitIndexByNormId = new Map<string, number>();
  const explicitIdCounts = new Map<string, number>();
  const byGregorianYear = new Map<number, StudentIdYearBucket>();
  const byHijriYear = new Map<number, StudentIdYearBucket>();

  const now = new Date();

  const appendToBucket = (
    buckets: Map<number, StudentIdYearBucket>,
    yearKey: number,
    s: any,
    claimedNorm: string | null
  ) => {
    let bucket = buckets.get(yearKey);
    if (!bucket) {
      bucket = {
        students: [],
        indexByStudentId: new Map(),
        firstClaimedIndexByNormId: new Map(),
      };
      buckets.set(yearKey, bucket);
    }
    const pos = bucket.students.length;
    bucket.students.push(s);
    if (!bucket.indexByStudentId.has(s?.id)) {
      bucket.indexByStudentId.set(s?.id, pos);
    }
    if (claimedNorm && !bucket.firstClaimedIndexByNormId.has(claimedNorm)) {
      bucket.firstClaimedIndexByNormId.set(claimedNorm, pos);
    }
  };

  for (let idx = 0; idx < sortedAll.length; idx++) {
    const s = sortedAll[idx];
    if (!firstIndexByStudentId.has(s?.id)) {
      firstIndexByStudentId.set(s?.id, idx);
    }

    const explicitCand = extractExplicitIdCandidate(s);
    if (explicitCand) {
      const norm = normalizeStudentIdWithPrefix(explicitCand, effectivePrefix);
      explicitIdCounts.set(norm, (explicitIdCounts.get(norm) || 0) + 1);
      if (!firstExplicitIndexByNormId.has(norm)) {
        firstExplicitIndexByNormId.set(norm, idx);
      }
    }

    const claimedCand = extractClaimedIdCandidate(s);
    const claimedNorm = claimedCand
      ? normalizeStudentIdWithPrefix(claimedCand, effectivePrefix).toUpperCase()
      : null;

    const sDate = s?.created_at ? new Date(s.created_at) : now;
    appendToBucket(byGregorianYear, sDate.getFullYear(), s, claimedNorm);
    appendToBucket(byHijriYear, resolveIslamicYear(sDate), s, claimedNorm);
  }

  return {
    prefix: effectivePrefix,
    sortedAll,
    firstIndexByStudentId,
    firstExplicitIndexByNormId,
    explicitIdCounts,
    byGregorianYear,
    byHijriYear,
  };
}

export function getStudentIdNumber(
  student: any,
  allStudents?: any[],
  madrasaPrefix?: string,
  options?: {
    idYearFormat?: IdYearFormat | string;
    showPrefix?: boolean;
    precomputed?: StudentIdLookupContext;
  }
): string {
  if (!student) return "";

  const isPrefixDisabledOnStudent =
    options?.showPrefix === false ||
    (options?.showPrefix !== true && (
      student.show_student_id_prefix === false ||
      (student.madrasas && !resolveShowStudentIdPrefix(student.madrasas)) ||
      (student.madrasa && !resolveShowStudentIdPrefix(student.madrasa))
    ));

  const prefix = isPrefixDisabledOnStudent
    ? ""
    : typeof madrasaPrefix === "string"
      ? madrasaPrefix.trim().toUpperCase()
      : (
          student.madrasa_prefix ||
          student.prefix ||
          (student.madrasas ? extractMadrasaPrefix(student.madrasas) : "") ||
          (student.madrasa ? extractMadrasaPrefix(student.madrasa) : "") ||
          getActiveMadrasaPrefix() ||
          ""
        )
          .trim()
          .toUpperCase();

  // Keep cache up to date if a prefix is found
  if (prefix && typeof window !== "undefined") {
    setActiveMadrasaPrefix(prefix);
  }

  // 1. If student has an explicit custom / original student ID or admission number
  const explicitId = extractExplicitIdCandidate(student);

  const normalizeExplicit = (raw: string): string => {
    return normalizeStudentIdWithPrefix(raw, prefix);
  };

  const precomputed = options?.precomputed;
  const canUsePrecomputedMaps = Boolean(precomputed && precomputed.prefix === prefix);

  // Check if explicitId is duplicated by an earlier student in allStudents
  let isExplicitIdDuplicated = false;
  if (explicitId && ((precomputed && precomputed.sortedAll.length > 0) || (allStudents && allStudents.length > 0))) {
    const normTarget = normalizeExplicit(explicitId);
    if (canUsePrecomputedMaps && precomputed) {
      const studentIdx = precomputed.firstIndexByStudentId.has(student.id)
        ? precomputed.firstIndexByStudentId.get(student.id)!
        : Infinity;
      const firstNormIdx = precomputed.firstExplicitIndexByNormId.get(normTarget);
      if (firstNormIdx !== undefined && firstNormIdx < studentIdx) {
        isExplicitIdDuplicated = true;
      }
    } else {
      const sortedAll = precomputed
        ? precomputed.sortedAll
        : [...(allStudents || [])].sort(compareStudentsChronologically);
      for (const other of sortedAll) {
        if (other?.id === student.id) break;
        const otherCand = extractExplicitIdCandidate(other);
        if (otherCand && normalizeExplicit(otherCand) === normTarget) {
          isExplicitIdDuplicated = true;
          break;
        }
      }
    }
  }

  if (explicitId && !isExplicitIdDuplicated) {
    return normalizeExplicit(explicitId);
  }

  // 2. Resolve Year Format (hijri vs gregorian vs auto)
  const resolvedFormat: IdYearFormat = (
    options?.idYearFormat ||
    student.id_year_format ||
    student.madrasa?.id_year_format ||
    student.madrasas?.id_year_format ||
    student.madrasa?.metadata?.id_year_format ||
    student.metadata?.id_year_format ||
    getActiveIdYearFormat() ||
    "hijri"
  ) as IdYearFormat;

  if (resolvedFormat && typeof window !== "undefined") {
    setActiveIdYearFormat(resolvedFormat);
  }

  // Use student's custom created_at if exists, otherwise fallback to current date
  const dateObj = student.created_at ? new Date(student.created_at) : new Date();
  const gregYear = dateObj.getFullYear(); // e.g. 2026
  const hijriYear = resolveIslamicYear(dateObj);

  // Determine effective 2-digit year code
  let firstTwoDigits = String(hijriYear).slice(-2); // default e.g. "48"

  if (resolvedFormat === "gregorian") {
    firstTwoDigits = String(gregYear).slice(-2); // e.g. "26"
  } else if (resolvedFormat === "auto") {
    const sessionName = String(
      student.session?.name ||
      student.session_name ||
      student.academic_session ||
      student.classes?.session_name ||
      ""
    );
    const isExplicitEnglish =
      (sessionName.includes("202") || sessionName.includes("২০২")) &&
      !sessionName.includes("হিজরি") &&
      !sessionName.includes("144") &&
      !sessionName.includes("১৪৪");

    if (isExplicitEnglish) {
      firstTwoDigits = String(gregYear).slice(-2); // "26"
    } else {
      firstTwoDigits = String(hijriYear).slice(-2); // "48"
    }
  }

  const hasAllStudents = Boolean(
    (precomputed && precomputed.sortedAll.length > 0) ||
    (allStudents && allStudents.length > 0)
  );

  // If no students array is provided, check if student has a roll number to construct a deterministic ID
  if (!hasAllStudents) {
    if (student.roll_number) {
      const cleanRoll = String(student.roll_number).replace(/[^0-9]/g, "");
      if (cleanRoll) {
        const code = `${firstTwoDigits}${cleanRoll.padStart(4, "0")}`;
        return formatStudentIdWithPrefix(prefix, code);
      }
    }
    const code = `${firstTwoDigits}0001`;
    return formatStudentIdWithPrefix(prefix, code);
  }

  if (canUsePrecomputedMaps && precomputed) {
    const bucket =
      resolvedFormat === "gregorian"
        ? precomputed.byGregorianYear.get(gregYear)
        : precomputed.byHijriYear.get(hijriYear);
    const index =
      bucket && bucket.indexByStudentId.has(student.id)
        ? bucket.indexByStudentId.get(student.id)!
        : -1;
    const stopPos = index !== -1 ? index : bucket ? bucket.students.length : 0;
    let seq = index !== -1 ? index + 1 : (bucket ? bucket.students.length : 0) + 1;
    let formatted = formatStudentIdWithPrefix(
      prefix,
      `${firstTwoDigits}${String(seq).padStart(4, "0")}`
    );
    if (bucket) {
      while (true) {
        const firstPos = bucket.firstClaimedIndexByNormId.get(formatted.toUpperCase());
        if (firstPos === undefined || firstPos >= stopPos) break;
        seq += 1;
        formatted = formatStudentIdWithPrefix(
          prefix,
          `${firstTwoDigits}${String(seq).padStart(4, "0")}`
        );
      }
    }
    return formatted;
  }

  // Group and sort students of the same target year code (deterministic tie-breaker on id)
  const sourceList = precomputed ? precomputed.sortedAll : allStudents || [];
  const sameYearStudents = sourceList
    .filter((s) => {
      const sDate = s.created_at ? new Date(s.created_at) : new Date();
      if (resolvedFormat === "gregorian") {
        return sDate.getFullYear() === gregYear;
      }
      return resolveIslamicYear(sDate) === hijriYear;
    })
    .sort(compareStudentsChronologically);

  // Collect IDs already claimed by earlier students in sameYearStudents to guarantee zero collisions
  const claimedIds = new Set<string>();
  for (const s of sameYearStudents) {
    if (s.id === student.id) break;
    const sCand = extractClaimedIdCandidate(s);
    if (sCand) {
      claimedIds.add(normalizeExplicit(sCand));
    }
  }

  const index = sameYearStudents.findIndex((s) => s.id === student.id);
  let seq = index !== -1 ? index + 1 : sameYearStudents.length + 1;
  let formatted = formatStudentIdWithPrefix(prefix, `${firstTwoDigits}${String(seq).padStart(4, "0")}`);
  while (claimedIds.has(formatted.toUpperCase())) {
    seq += 1;
    formatted = formatStudentIdWithPrefix(prefix, `${firstTwoDigits}${String(seq).padStart(4, "0")}`);
  }

  return formatted;
}

/**
 * Generates a strictly unique sequential student ID on the server using a Set of already-used IDs.
 */
export function generateNextUniqueStudentId(
  allStudents: any[],
  targetStudent: any,
  madrasaPrefix: string,
  usedIds: Set<string>,
  options?: { idYearFormat?: IdYearFormat | string }
): string {
  const cleanStudent = {
    id: targetStudent?.id,
    created_at: targetStudent?.created_at || new Date().toISOString(),
  };
  const candidate = getStudentIdNumber(cleanStudent, allStudents, madrasaPrefix, options);
  const match = candidate.match(/^(.*?)(\d{2})(\d{4,})$/);
  if (!usedIds.has(candidate.toUpperCase())) {
    usedIds.add(candidate.toUpperCase());
    return candidate;
  }
  const yearPart = match ? match[2] : candidate.replace(/[^0-9]/g, "").slice(0, 2) || "48";
  let seq = match ? parseInt(match[3], 10) : 1;
  let nextId = formatStudentIdWithPrefix(madrasaPrefix, `${yearPart}${String(seq).padStart(4, "0")}`);
  while (usedIds.has(nextId.toUpperCase())) {
    seq += 1;
    nextId = formatStudentIdWithPrefix(madrasaPrefix, `${yearPart}${String(seq).padStart(4, "0")}`);
  }
  usedIds.add(nextId.toUpperCase());
  return nextId;
}

/**
 * Returns formatted student ID in English alphanumeric format (e.g., AHA480001 or AHA260001) as required globally
 */
export function resolveStudentIdBn(
  student: any,
  allStudents?: any[],
  madrasaPrefix?: string,
  options?: { idYearFormat?: IdYearFormat | string }
): string {
  return getStudentIdNumber(student, allStudents, madrasaPrefix, options);
}

/**
 * Converts any number or numeric string from English digits to Bengali digits.
 * e.g., 480001 -> ৪৮০০০১, 260001 -> ২৬০০০১
 */
export function convertToBanglaNumber(num: string | number | null | undefined): string {
  if (num === null || num === undefined) return "";
  const banglaDigits = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
  return String(num).replace(/[0-9]/g, (digit) => banglaDigits[parseInt(digit, 10)]);
}

/**
 * Accurately sorts an array of student objects ascending by roll number (1, 2, 3 ... 10, 11).
 * Seamlessly handles Bengali digits (১, ২, ৩ ...), English digits (1, 2, 3 ...), and alphanumeric rolls.
 */
export function sortStudentsByRoll<T extends Record<string, any>>(list: T[]): T[] {
  if (!Array.isArray(list) || list.length <= 1) return list ? [...list] : [];

  return [...list].sort((a, b) => {
    const rawA = a?.roll_number ?? a?.roll ?? a?.subLabel ?? a?.student_roll ?? a?.assigned_permanent_roll ?? "";
    const rawB = b?.roll_number ?? b?.roll ?? b?.subLabel ?? b?.student_roll ?? b?.assigned_permanent_roll ?? "";

    const strA = String(rawA).trim();
    const strB = String(rawB).trim();

    // Convert Bengali digits to standard integer
    const numA = parseInt(
      strA.replace(/[০-৯]/g, (d) => "০১২৩৪৫৬৭৮৯".indexOf(d).toString()).replace(/[^0-9]/g, ""),
      10
    );
    const numB = parseInt(
      strB.replace(/[০-৯]/g, (d) => "০১২৩৪৫৬৭৮৯".indexOf(d).toString()).replace(/[^0-9]/g, ""),
      10
    );

    const hasNumA = !isNaN(numA) && numA > 0;
    const hasNumB = !isNaN(numB) && numB > 0;

    if (hasNumA && hasNumB) {
      return numA - numB;
    }
    if (hasNumA) return -1;
    if (hasNumB) return 1;

    return strA.localeCompare(strB, "bn");
  });
}

/**
 * Normalises a roll number for equality comparison:
 * converts Bengali digits (০-৯) to ASCII digits (0-9), trims, and lowercases.
 */
export function normalizeRollForComparison(
  roll: string | number | null | undefined,
): string {
  if (roll === null || roll === undefined) return "";
  return String(roll)
    .trim()
    .replace(/[০-৯]/g, (d) => "০১২৩৪৫৬৭৮৯".indexOf(d).toString())
    .toLowerCase();
}

export interface SqlRollStudentRow {
  id: string;
  class_id?: string | null;
  roll_number?: string | number | null;
  first_name?: string | null;
  last_name?: string | null;
}

export interface MetaRollProfileRow {
  class_id?: string | null;
  roll_number?: string | number | null;
  first_name?: string | null;
  last_name?: string | null;
  full_name?: string | null;
  name?: string | null;
}

export interface RollConflictResult {
  available: boolean;
  conflictStudentId?: string;
  conflictStudentName?: string;
  conflictSource?: "sql" | "metadata";
}

/**
 * Merged roll-availability check across BOTH SQL `students` rows and
 * madrasa metadata `student_profiles`.
 *
 * A roll counts as TAKEN if ANY student (other than `excludeStudentId`)
 * occupies `classId` + `rollNumber` in EITHER source, with Bengali/ASCII
 * digit normalisation.
 */
export function findRollConflict(params: {
  classId: string;
  rollNumber: string | number;
  sqlStudents: SqlRollStudentRow[] | null | undefined;
  metaProfiles?: Record<string, MetaRollProfileRow | null | undefined> | null;
  excludeStudentId?: string | null;
}): RollConflictResult {
  const targetClassId = String(params.classId || "").trim();
  const normalizedTarget = normalizeRollForComparison(params.rollNumber);
  const excludeId = String(params.excludeStudentId || "").trim();

  if (!targetClassId || !normalizedTarget) {
    return { available: true };
  }

  // 1. Check SQL students rows
  for (const s of params.sqlStudents || []) {
    if (!s) continue;
    const sid = String(s.id || "").trim();
    if (excludeId && sid === excludeId) continue;
    if (
      s.class_id !== undefined &&
      String(s.class_id || "").trim() !== targetClassId
    ) {
      continue;
    }
    const sRoll = normalizeRollForComparison(s.roll_number);
    if (sRoll && sRoll === normalizedTarget) {
      const name =
        `${s.first_name || ""} ${s.last_name || ""}`.trim() || undefined;
      return {
        available: false,
        conflictStudentId: sid || undefined,
        conflictStudentName: name,
        conflictSource: "sql",
      };
    }
  }

  // 2. Check madrasa metadata student_profiles (no session-exclusion carve-out)
  if (params.metaProfiles && typeof params.metaProfiles === "object") {
    for (const [studentId, profile] of Object.entries(params.metaProfiles)) {
      if (!profile) continue;
      const sid = String(studentId || "").trim();
      if (!sid) continue;
      if (excludeId && sid === excludeId) continue;
      if (String(profile.class_id || "").trim() !== targetClassId) continue;
      const pRoll = normalizeRollForComparison(profile.roll_number);
      if (pRoll && pRoll === normalizedTarget) {
        const name =
          `${profile.first_name || ""} ${profile.last_name || ""}`.trim() ||
          String(profile.full_name || profile.name || "").trim() ||
          undefined;
        return {
          available: false,
          conflictStudentId: sid,
          conflictStudentName: name,
          conflictSource: "metadata",
        };
      }
    }
  }

  return { available: true };
}

export type StudentDivision =
  | "হিফজ"
  | "কিতাব"
  | "নূরানী"
  | "নাজেরা"
  | "ইবতেদায়ী"
  | "সাধারণ";

export type StudentDivisionFilterKey =
  | "ALL"
  | "HIFZ"
  | "KITAB"
  | "NOORANI"
  | "NAZERA"
  | "IBTEDAYI"
  | "GENERAL";

export type StudentFeeCategory = "লিল্লাহ_ফ্রি" | "মওকুফপ্রাপ্ত" | "পেইং";

/**
 * Classifies a student into one of the six mutually exclusive divisions
 * (`হিফজ`, `কিতাব`, `নূরানী`, `নাজেরা`, `ইবতেদায়ী`, `সাধারণ`) so that the
 * breakdown across divisions ALWAYS sums to 100% of total students.
 */
export function classifyStudentDivision(student: any): StudentDivision {
  const rawClassName =
    (Array.isArray(student?.classes)
      ? student.classes[0]?.name
      : student?.classes?.name) ||
    student?.class_name ||
    "";
  const cName = String(rawClassName)
    .normalize("NFC")
    .replace(/\u09AF\u09BC/g, "\u09DF")
    .toLowerCase();

  if (cName.includes("ইবতেদা") || cName.includes("ibteda")) {
    return "ইবতেদায়ী";
  }
  if (
    cName.includes("হিফজ") ||
    cName.includes("তাহফিজ") ||
    cName.includes("তাহফীজ") ||
    cName.includes("হাফেজ") ||
    cName.includes("hifz")
  ) {
    return "হিফজ";
  }
  if (
    cName.includes("নাজেরা") ||
    cName.includes("নাযেরা") ||
    cName.includes("nazera")
  ) {
    return "নাজেরা";
  }
  if (cName.includes("কুরআন") || cName.includes("কোরআন")) {
    return "হিফজ";
  }
  if (
    cName.includes("নূরানী") ||
    cName.includes("নুরানী") ||
    cName.includes("নূরানি") ||
    cName.includes("মক্তব") ||
    cName.includes("শিশু") ||
    cName.includes("কায়দা") ||
    cName.includes("noorani") ||
    cName.includes("maktab")
  ) {
    return "নূরানী";
  }
  if (
    cName.includes("মীযান") ||
    cName.includes("মিযান") ||
    cName.includes("মিজান") ||
    cName.includes("নাহবেমীর") ||
    cName.includes("নাহবেমির") ||
    cName.includes("হেদায়াত") ||
    cName.includes("হেদায়েত") ||
    cName.includes("হিদায়া") ||
    cName.includes("কাফিয়া") ||
    cName.includes("বেকায়া") ||
    cName.includes("শরহে") ||
    cName.includes("দহম") ||
    cName.includes("ইয়াযদাহুম") ||
    cName.includes("জালালাইন") ||
    cName.includes("মেশকাত") ||
    cName.includes("মিশকাত") ||
    cName.includes("দাওরা") ||
    cName.includes("তাকমীল") ||
    cName.includes("তাকমিল") ||
    cName.includes("ইফতা") ||
    cName.includes("ফযীলত") ||
    cName.includes("ফজিলত") ||
    cName.includes("সানাবিয়া") ||
    cName.includes("মুতাওয়াসসিতাহ") ||
    cName.includes("মুতাওয়াসসিতা") ||
    cName.includes("তাইসীর") ||
    cName.includes("তাইসির") ||
    cName.includes("কিতাব") ||
    cName.includes("kitab")
  ) {
    return "কিতাব";
  }
  return "সাধারণ";
}

export function matchesStudentDivisionFilter(
  division: StudentDivision,
  filterKey: string
): boolean {
  if (!filterKey || filterKey === "ALL") return true;
  if (filterKey === "HIFZ") return division === "হিফজ";
  if (filterKey === "KITAB") return division === "কিতাব";
  if (filterKey === "NOORANI") return division === "নূরানী";
  if (filterKey === "NAZERA") return division === "নাজেরা";
  if (filterKey === "IBTEDAYI") return division === "ইবতেদায়ী";
  if (filterKey === "GENERAL") return division === "সাধারণ";
  return true;
}

export function computeDivisionBreakdown(students: any[]) {
  let hifzCount = 0;
  let kitabCount = 0;
  let nooraniCount = 0;
  let nazeraCount = 0;
  let ibtedayiCount = 0;
  let generalCount = 0;

  for (const s of students || []) {
    const sys = classifyStudentDivision(s);
    if (sys === "হিফজ") hifzCount++;
    else if (sys === "কিতাব") kitabCount++;
    else if (sys === "নূরানী") nooraniCount++;
    else if (sys === "নাজেরা") nazeraCount++;
    else if (sys === "ইবতেদায়ী") ibtedayiCount++;
    else generalCount++;
  }

  return {
    total: (students || []).length,
    hifzCount,
    kitabCount,
    nooraniCount,
    nazeraCount,
    ibtedayiCount,
    generalCount,
  };
}

/**
 * Classifies a student's fee category (`লিল্লাহ_ফ্রি`, `মওকুফপ্রাপ্ত`, or `পেইং`).
 * FOLLOWUP137 Part D2: Missing or zero fee fields (`monthly_fee === 0`, etc.)
 * MUST NOT by themselves classify a student as `লিল্লাহ_ফ্রি`; an explicit
 * Lillah/Free/Scholarship/100%-discount profile indicator is required.
 */
export function classifyStudentFeeCategory(student: any): StudentFeeCategory {
  const bType = String(student?.boarding_type || "").trim();
  const boardingCategory = classifyBoardingCategory(bType);
  const feeCategoryRaw = String(student?.fee_category || "")
    .trim()
    .toUpperCase();
  const statusRaw = String(student?.student_status || "")
    .trim()
    .toUpperCase();

  const discount = Number(student?.fee_discount || 0);
  const monthlyFee = Number(student?.monthly_fee || 0);
  const khorakiFee = Number(student?.khoraki_fee || 0);
  const accommodationFee = Number(student?.accommodation_fee || 0);
  const transportFee = Number(student?.transport_fee || 0);
  const otherFee = Number(student?.other_fee || 0);
  const grossFee =
    monthlyFee + khorakiFee + accommodationFee + transportFee + otherFee;
  const hasExplicitFullDiscount = grossFee > 0 && discount >= grossFee;

  const isFree =
    boardingCategory === "LILLAH" ||
    bType.includes("সম্পূর্ণ ফ্রি") ||
    student?.is_free === true ||
    student?.free_student === true ||
    statusRaw === "SCHOLARSHIP" ||
    feeCategoryRaw === "FREE" ||
    feeCategoryRaw === "LILLAH" ||
    hasExplicitFullDiscount;

  if (isFree) return "লিল্লাহ_ফ্রি";
  if (
    discount > 0 ||
    boardingCategory === "HALF" ||
    bType.includes("মওকুফ") ||
    feeCategoryRaw === "DISCOUNTED" ||
    feeCategoryRaw === "WAIVED"
  ) {
    return "মওকুফপ্রাপ্ত";
  }
  return "পেইং";
}

