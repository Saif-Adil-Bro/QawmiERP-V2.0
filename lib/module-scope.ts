/**
 * Shared per-tenant module class (jamaat) scope helper for Noorani Tajweed Tracker,
 * Hifz module (FOLLOWUP96 Part A), and Kitab Hifz-inclusion toggle (FOLLOWUP115).
 *
 * Stored in `public.madrasa_settings` with:
 *   namespace   = "module_scope"
 *   setting_key = "module_scope"
 *   setting_value = {
 *     noorani_class_ids: string[] | null,
 *     hifz_class_ids: string[] | null,
 *     kitab_include_hifz: boolean
 *   }
 *
 * Semantics:
 * - `null` / absent = unset = all classes (exact backward-compatible default).
 * - `[]`            = deliberately no classes (module shows nobody).
 * - `["id1", ...]`  = only the selected classes are in scope.
 * - `kitab_include_hifz`: `false` by default (excludes Hifz students from Kitab list
 *   with 0-student fallback); `true` includes all students including Hifz.
 */

import {
  getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting,
} from "@/lib/structured-config";

export type ScopedModuleKey = "noorani" | "hifz";

export interface ModuleClassScopeSettings {
  noorani_class_ids: string[] | null;
  hifz_class_ids: string[] | null;
  kitab_include_hifz: boolean;
}

export const MODULE_SCOPE_NAMESPACE = "module_scope";
export const MODULE_SCOPE_SETTING_KEY = "module_scope";

export const NOORANI_OUT_OF_SCOPE_ERROR_BN =
  "এই শিক্ষার্থীর জামাত নূরানী ট্র্যাকারের আওতায় নেই";
export const HIFZ_OUT_OF_SCOPE_ERROR_BN =
  "এই শিক্ষার্থীর জামাত হিফজ মডিউলের আওতায় নেই";

/**
 * Normalizes a raw class-id list:
 * - `null` / `undefined` / non-array => `null` (unset = all classes)
 * - `[]` => `[]` (deliberately no classes)
 * - `string[]` => deduplicated trimmed non-empty strings
 */
export function normalizeModuleScopeIds(raw: unknown): string[] | null {
  if (raw === null || raw === undefined || !Array.isArray(raw)) {
    return null;
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const id = String(item ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function normalizeModuleClassScopeSettings(
  raw: unknown
): ModuleClassScopeSettings {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    noorani_class_ids: normalizeModuleScopeIds(obj.noorani_class_ids),
    hifz_class_ids: normalizeModuleScopeIds(obj.hifz_class_ids),
    kitab_include_hifz: obj.kitab_include_hifz === true,
  };
}

/**
 * Pure membership predicate: returns `true` when `classId` is inside the module's scope.
 * - `scopeClassIds === null` => `true` (unset = all classes).
 * - `scopeClassIds.length === 0` => `false` (deliberately no classes).
 * - otherwise => `classId` matches one of `scopeClassIds`.
 */
export function isClassInModuleScope(
  classId: string | null | undefined,
  scopeClassIds: string[] | null
): boolean {
  if (scopeClassIds === null) return true;
  if (scopeClassIds.length === 0) return false;
  const cleanId = String(classId ?? "").trim();
  if (!cleanId) return false;
  return scopeClassIds.includes(cleanId);
}

/**
 * Extracts a student's class_id (direct `class_id` or nested `classes.id`) and
 * evaluates membership against `scopeClassIds`.
 */
export function isStudentInModuleScope(
  student:
    | {
        class_id?: string | null;
        classes?: { id?: string | null } | Array<{ id?: string | null }> | null;
      }
    | null
    | undefined,
  scopeClassIds: string[] | null
): boolean {
  if (scopeClassIds === null) return true;
  if (!student) return false;
  const nestedClassId = Array.isArray(student.classes)
    ? student.classes[0]?.id
    : student.classes?.id;
  const resolvedClassId = student.class_id || nestedClassId || null;
  return isClassInModuleScope(resolvedClassId, scopeClassIds);
}

export function filterClassesByModuleScope<T extends { id: string }>(
  classes: T[],
  scopeClassIds: string[] | null
): T[] {
  if (scopeClassIds === null) return classes;
  if (scopeClassIds.length === 0) return [];
  const allowed = new Set(scopeClassIds);
  return classes.filter((c) => allowed.has(String(c.id)));
}

export function filterStudentsByModuleScope<
  T extends {
    class_id?: string | null;
    classes?: { id?: string | null } | Array<{ id?: string | null }> | null;
  },
>(students: T[], scopeClassIds: string[] | null): T[] {
  if (scopeClassIds === null) return students;
  if (scopeClassIds.length === 0) return [];
  return students.filter((s) => isStudentInModuleScope(s, scopeClassIds));
}

export type KitabStudentLike = {
  class_name?: string | null;
  classes?: { name?: string | null } | Array<{ name?: string | null }> | null;
  department?: string | null;
  section?: string | null;
};

/**
 * Returns `true` when a student's class name or department/section explicitly
 * indicates Hifz (`"hifz"` / `"হিফজ"`, case-insensitive).
 */
export function isHifzStudentForKitab(
  student: KitabStudentLike | null | undefined
): boolean {
  if (!student) return false;
  const nestedClassName = Array.isArray(student.classes)
    ? student.classes[0]?.name
    : student.classes?.name;
  const clsName = String(student.class_name || nestedClassName || "").toLowerCase();
  const dept = String(student.department || student.section || "").toLowerCase();

  return (
    clsName.includes("hifz") ||
    clsName.includes("হিফজ") ||
    dept.includes("hifz") ||
    dept.includes("হিফজ")
  );
}

/**
 * Single source of truth for Kitab student list filtering (FOLLOWUP115):
 * - `includeHifz === true`  => returns all students without Hifz exclusion.
 * - `includeHifz === false` => excludes Hifz students, keeping the legacy fallback
 *   of returning `allStudents` when filtering results in 0 students.
 */
export function filterKitabStudents<T extends KitabStudentLike>(
  allStudents: T[],
  includeHifz: boolean
): T[] {
  if (!Array.isArray(allStudents) || allStudents.length === 0) {
    return [];
  }
  if (includeHifz) {
    return allStudents;
  }
  const kitabStudents = allStudents.filter((s) => !isHifzStudentForKitab(s));
  return kitabStudents.length > 0 ? kitabStudents : allStudents;
}

/**
 * Reads the full per-tenant module class scope record from `madrasa_settings`.
 */
export async function getModuleClassScopeSettings(
  madrasaId: string,
  strict = false
): Promise<ModuleClassScopeSettings> {
  if (!madrasaId) {
    return {
      noorani_class_ids: null,
      hifz_class_ids: null,
      kitab_include_hifz: false,
    };
  }
  const stored = await getStructuredMadrasaSetting<ModuleClassScopeSettings>(
    madrasaId,
    MODULE_SCOPE_NAMESPACE,
    MODULE_SCOPE_SETTING_KEY,
    strict
  );
  if (!stored.found || !stored.value) {
    return {
      noorani_class_ids: null,
      hifz_class_ids: null,
      kitab_include_hifz: false,
    };
  }
  return normalizeModuleClassScopeSettings(stored.value);
}

/**
 * Reads the class-id scope for a single module (`"noorani"` or `"hifz"`).
 * Returns `null` when unset (= all classes), `[]` when deliberately empty,
 * or `string[]` when restricted to specific classes.
 * Pass `strict = true` to propagate DB read errors (fail-closed).
 */
export async function getModuleClassScope(
  madrasaId: string,
  module: ScopedModuleKey,
  strict = false
): Promise<string[] | null> {
  const settings = await getModuleClassScopeSettings(madrasaId, strict);
  return module === "noorani"
    ? settings.noorani_class_ids
    : settings.hifz_class_ids;
}

/**
 * Updates ONLY the targeted module's class-id scope inside the shared `module_scope`
 * record in `madrasa_settings`, keeping the other settings untouched.
 */
export async function saveModuleClassScope(
  madrasaId: string,
  module: ScopedModuleKey,
  classIds: string[] | null,
  updatedBy?: string | null
): Promise<{ ok: boolean; settings: ModuleClassScopeSettings }> {
  const current = await getModuleClassScopeSettings(madrasaId);
  const normalized = normalizeModuleScopeIds(classIds);
  const next: ModuleClassScopeSettings =
    module === "noorani"
      ? { ...current, noorani_class_ids: normalized }
      : { ...current, hifz_class_ids: normalized };

  const saved = await saveStructuredMadrasaSetting(
    madrasaId,
    MODULE_SCOPE_NAMESPACE,
    MODULE_SCOPE_SETTING_KEY,
    next,
    updatedBy
  );
  return { ok: saved.ok, settings: next };
}

/**
 * Reads the per-tenant `kitab_include_hifz` boolean setting from `madrasa_settings`
 * (`namespace = "module_scope"`, `setting_key = "module_scope"`).
 * Defaults to `false` when unset.
 */
export async function getKitabIncludeHifz(madrasaId: string): Promise<boolean> {
  const settings = await getModuleClassScopeSettings(madrasaId);
  return settings.kitab_include_hifz;
}

/**
 * Updates ONLY `kitab_include_hifz` inside the shared `module_scope` record in
 * `madrasa_settings`, preserving `noorani_class_ids` and `hifz_class_ids`.
 */
export async function saveKitabIncludeHifz(
  madrasaId: string,
  includeHifz: boolean,
  updatedBy?: string | null
): Promise<{ ok: boolean; kitab_include_hifz: boolean; settings: ModuleClassScopeSettings }> {
  const current = await getModuleClassScopeSettings(madrasaId);
  const normalized = Boolean(includeHifz);
  const next: ModuleClassScopeSettings = {
    ...current,
    kitab_include_hifz: normalized,
  };

  const saved = await saveStructuredMadrasaSetting(
    madrasaId,
    MODULE_SCOPE_NAMESPACE,
    MODULE_SCOPE_SETTING_KEY,
    next,
    updatedBy
  );
  return { ok: saved.ok, kitab_include_hifz: normalized, settings: next };
}
