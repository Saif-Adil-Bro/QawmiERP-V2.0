/**
 * Shared per-tenant module class (jamaat) scope helper for Noorani Tajweed Tracker
 * and Hifz module (FOLLOWUP96 Part A).
 *
 * Stored in `public.madrasa_settings` with:
 *   namespace   = "module_scope"
 *   setting_key = "module_scope"
 *   setting_value = {
 *     noorani_class_ids: string[] | null,
 *     hifz_class_ids: string[] | null
 *   }
 *
 * Semantics:
 * - `null` / absent = unset = all classes (exact backward-compatible default).
 * - `[]`            = deliberately no classes (module shows nobody).
 * - `["id1", ...]`  = only the selected classes are in scope.
 */

import {
  getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting,
} from "@/lib/structured-config";

export type ScopedModuleKey = "noorani" | "hifz";

export interface ModuleClassScopeSettings {
  noorani_class_ids: string[] | null;
  hifz_class_ids: string[] | null;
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

/**
 * Reads the full per-tenant module class scope record from `madrasa_settings`.
 */
export async function getModuleClassScopeSettings(
  madrasaId: string
): Promise<ModuleClassScopeSettings> {
  if (!madrasaId) {
    return { noorani_class_ids: null, hifz_class_ids: null };
  }
  const stored = await getStructuredMadrasaSetting<ModuleClassScopeSettings>(
    madrasaId,
    MODULE_SCOPE_NAMESPACE,
    MODULE_SCOPE_SETTING_KEY
  );
  if (!stored.found || !stored.value) {
    return { noorani_class_ids: null, hifz_class_ids: null };
  }
  return normalizeModuleClassScopeSettings(stored.value);
}

/**
 * Reads the class-id scope for a single module (`"noorani"` or `"hifz"`).
 * Returns `null` when unset (= all classes), `[]` when deliberately empty,
 * or `string[]` when restricted to specific classes.
 */
export async function getModuleClassScope(
  madrasaId: string,
  module: ScopedModuleKey
): Promise<string[] | null> {
  const settings = await getModuleClassScopeSettings(madrasaId);
  return module === "noorani"
    ? settings.noorani_class_ids
    : settings.hifz_class_ids;
}

/**
 * Updates ONLY the targeted module's class-id scope inside the shared `module_scope`
 * record in `madrasa_settings`, keeping the other module's list untouched.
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
