/**
 * Client-safe pure helpers & types for Class Sections (FOLLOWUP118).
 *
 * Intentionally has ZERO server imports so both `"use client"` components and
 * server actions share a single source of truth without pulling server chains
 * into the client bundle.
 */

export interface ClassSection {
  id: string;
  name: string;
}

export const DEFAULT_SECTION_PRESETS_BN = ["ক", "খ", "গ", "ঘ"] as const;

export function normalizeSectionName(raw: string | null | undefined): string {
  return String(raw ?? "")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Case-insensitive and Bengali Unicode-normalized comparison key for
 * same-class duplicate section detection (e.g. `য়` U+09AF+U+09BC vs `য়` U+09DF).
 */
export function normalizeSectionNameKey(raw: string | null | undefined): string {
  return normalizeSectionName(raw)
    .normalize("NFC")
    .replace(/\u09AF\u09BC/g, "\u09DF")
    .toLowerCase();
}

/**
 * Generates a stable UUID-formatted section id (works seamlessly whether
 * `students.section_id` is `text` or `uuid` in PostgreSQL).
 */
export function generateClassSectionId(): string {
  if (typeof globalThis !== "undefined" && typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  // RFC4122 v4 fallback for environments without crypto.randomUUID
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Fail-soft parser for `classes.sections` jsonb values.
 * Always returns a clean, deduplicated `ClassSection[]` (or `[]` if absent/invalid).
 */
export function parseClassSections(raw: unknown): ClassSection[] {
  let list: unknown = raw;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];

  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const result: ClassSection[] = [];

  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const id = String(obj.id ?? "").trim();
    const name = normalizeSectionName(typeof obj.name === "string" ? obj.name : "");
    if (!id || !name) continue;
    const key = normalizeSectionNameKey(name);
    if (seenIds.has(id) || seenKeys.has(key)) continue;
    seenIds.add(id);
    seenKeys.add(key);
    result.push({ id, name });
  }

  return result;
}

/**
 * Detects Postgres / PostgREST missing-column errors specifically for `classes.sections`
 * so reads and sectionless writes fail-soft before the SQL migration is applied.
 */
export function isMissingSectionsColumnError(err: unknown): boolean {
  if (!err) return false;
  const obj = err as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown };
  const code = String(obj.code ?? "").trim();
  const text = `${obj.message ?? ""} ${obj.details ?? ""} ${obj.hint ?? ""}`.toLowerCase();
  if (!text.includes("sections")) return false;
  return (
    code === "42703" ||
    code === "PGRST204" ||
    text.includes("does not exist") ||
    text.includes("could not find") ||
    text.includes("schema cache")
  );
}

/**
 * Detects Postgres / PostgREST missing-column errors for `students.section` / `students.section_id`.
 */
export function isMissingStudentSectionColumnError(err: unknown): boolean {
  if (!err) return false;
  const obj = err as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown };
  const code = String(obj.code ?? "").trim();
  const text = `${obj.message ?? ""} ${obj.details ?? ""} ${obj.hint ?? ""}`.toLowerCase();
  const mentionsSection =
    text.includes("section_id") ||
    /\bsection\b/.test(text) ||
    text.includes("'section'") ||
    text.includes('"section"');
  if (!mentionsSection) return false;
  return (
    code === "42703" ||
    code === "PGRST204" ||
    text.includes("does not exist") ||
    text.includes("could not find") ||
    text.includes("schema cache")
  );
}

export type SectionMutationResult =
  | { ok: true; sections: ClassSection[]; section: ClassSection; previousName?: string }
  | { ok: false; error: string };

/**
 * Pure helper: add a new section to a class's section list.
 * Rejects blank names and duplicate names within the same class.
 */
export function addSectionToList(
  existing: ClassSection[],
  rawName: string,
  idGenerator: () => string = generateClassSectionId
): SectionMutationResult {
  const name = normalizeSectionName(rawName);
  if (!name) {
    return { ok: false, error: "শাখার নাম আবশ্যক।" };
  }
  const key = normalizeSectionNameKey(name);
  const duplicate = existing.find((s) => normalizeSectionNameKey(s.name) === key);
  if (duplicate) {
    return {
      ok: false,
      error: `এই জামাতে "${duplicate.name}" নামে একটি শাখা ইতিমধ্যে রয়েছে।`,
    };
  }
  const section: ClassSection = { id: idGenerator(), name };
  return { ok: true, sections: [...existing, section], section };
}

/**
 * Pure helper: rename an existing section within a class.
 * Rejects blank names, missing section IDs, or duplicate names colliding with another section in the same class.
 */
export function renameSectionInList(
  existing: ClassSection[],
  sectionId: string,
  rawNewName: string
): SectionMutationResult {
  const cleanId = String(sectionId ?? "").trim();
  const newName = normalizeSectionName(rawNewName);
  if (!cleanId) {
    return { ok: false, error: "শাখা নির্বাচন করা হয়নি।" };
  }
  if (!newName) {
    return { ok: false, error: "শাখার নতুন নাম আবশ্যক।" };
  }

  const target = existing.find((s) => s.id === cleanId);
  if (!target) {
    return { ok: false, error: "নির্বাচিত শাখাটি এই জামাতে খুঁজে পাওয়া যায়নি।" };
  }

  const newKey = normalizeSectionNameKey(newName);
  const collision = existing.find(
    (s) => s.id !== cleanId && normalizeSectionNameKey(s.name) === newKey
  );
  if (collision) {
    return {
      ok: false,
      error: `এই জামাতে "${collision.name}" নামে একটি শাখা ইতিমধ্যে রয়েছে।`,
    };
  }

  const updatedSection: ClassSection = { id: target.id, name: newName };
  const updatedList = existing.map((s) => (s.id === cleanId ? updatedSection : s));
  return {
    ok: true,
    sections: updatedList,
    section: updatedSection,
    previousName: target.name,
  };
}

/**
 * Pure helper: remove a section from a class.
 * Rejects deletion whenever `assignedStudentCount > 0`, returning an error that includes the student count.
 */
export function removeSectionFromList(
  existing: ClassSection[],
  sectionId: string,
  assignedStudentCount: number
): SectionMutationResult {
  const cleanId = String(sectionId ?? "").trim();
  const target = existing.find((s) => s.id === cleanId);
  if (!target) {
    return { ok: false, error: "নির্বাচিত শাখাটি এই জামাতে খুঁজে পাওয়া যায়নি।" };
  }
  const safeCount = Math.max(0, Number(assignedStudentCount) || 0);
  if (safeCount > 0) {
    return {
      ok: false,
      error: `"${target.name}" শাখায় ${safeCount} জন শিক্ষার্থী নির্ধারিত আছে — শিক্ষার্থী থাকা অবস্থায় শাখা মোছা যাবে না।`,
    };
  }
  return {
    ok: true,
    sections: existing.filter((s) => s.id !== cleanId),
    section: target,
  };
}

export type StudentSectionValidationResult =
  | { ok: true; section_id: string | null; section: string | null }
  | { ok: false; error: string };

/**
 * Validates and resolves a student's section assignment against the target class's sections:
 * - Class has NO sections (`[]`) -> always valid, clears assignment (`section_id: null, section: null`).
 * - Class HAS sections -> `requestedSectionId` is required and must belong to `classSections`.
 */
export function validateStudentSectionAssignment(
  classSections: ClassSection[],
  requestedSectionId: string | null | undefined
): StudentSectionValidationResult {
  if (!Array.isArray(classSections) || classSections.length === 0) {
    return { ok: true, section_id: null, section: null };
  }
  const cleanId = String(requestedSectionId ?? "").trim();
  if (!cleanId) {
    return {
      ok: false,
      error: "এই জামাতের জন্য শাখা নির্বাচন আবশ্যক।",
    };
  }
  const matched = classSections.find((s) => s.id === cleanId);
  if (!matched) {
    return {
      ok: false,
      error: "নির্বাচিত শাখাটি এই জামাতের আওতাভুক্ত নয়। অনুগ্রহ করে সঠিক শাখা নির্বাচন করুন।",
    };
  }
  return {
    ok: true,
    section_id: matched.id,
    section: matched.name,
  };
}

/**
 * Formats a section name cleanly for display (e.g. `"ক"` -> `"ক শাখা"`, `"ক শাখা"` -> `"ক শাখা"`).
 */
export function formatSectionLabel(sectionName: string | null | undefined): string {
  const clean = normalizeSectionName(sectionName);
  if (!clean) return "";
  if (clean.endsWith("শাখা")) return clean;
  return `${clean} শাখা`;
}

/**
 * Formats class name alongside section for lists and profiles (e.g. `"হিফজ — ক শাখা"`).
 * When no section is present, returns the class name unchanged.
 */
export function formatClassWithSection(
  className: string | null | undefined,
  sectionName: string | null | undefined
): string {
  const cleanClass = String(className ?? "").trim() || "অনির্ধারিত";
  const sectionLabel = formatSectionLabel(sectionName);
  if (!sectionLabel) return cleanClass;
  return `${cleanClass} — ${sectionLabel}`;
}

/**
 * Resolves a student's display section name, preferring live section definition
 * from `classes` if `section_id` matches and falling back to the stored `student.section` snapshot.
 */
export function resolveStudentSectionName(
  student:
    | {
        class_id?: string | null;
        section_id?: string | null;
        section?: string | null;
        classes?: { id?: string | null; sections?: unknown } | Array<{ id?: string | null; sections?: unknown }> | null;
      }
    | null
    | undefined,
  classes?: Array<{ id: string; sections?: unknown }>
): string {
  if (!student) return "";
  const sectionId = String(student.section_id ?? "").trim();
  const snapshot = normalizeSectionName(student.section);

  if (sectionId) {
    const joinedCls = Array.isArray(student.classes) ? student.classes[0] : student.classes;
    const classId = String(student.class_id ?? joinedCls?.id ?? "").trim();
    const classObj =
      (classId && classes ? classes.find((c) => c.id === classId) : undefined) || joinedCls;
    if (classObj && "sections" in classObj) {
      const parsed = parseClassSections(classObj.sections);
      const found = parsed.find((s) => s.id === sectionId);
      if (found) return found.name;
    }
  }

  return snapshot;
}
