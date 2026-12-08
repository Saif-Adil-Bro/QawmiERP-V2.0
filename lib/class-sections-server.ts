/**
 * Server-side fail-soft database helpers for Class Sections (FOLLOWUP118).
 *
 * Used strictly by server actions (`app/actions/classes.ts`, `app/actions/students.ts`).
 * Never import this file from `"use client"` components.
 */

import {
  type ClassSection,
  isMissingSectionsColumnError,
  isMissingStudentSectionColumnError,
  parseClassSections,
} from "@/lib/class-sections";

export interface ClassWithSectionsLookup {
  row: {
    id: string;
    name: string;
    madrasa_id?: string | null;
    sections: ClassSection[];
  } | null;
  sections: ClassSection[];
  sectionsColumnMissing: boolean;
  error: any;
}

/**
 * Reads a class row including `sections` jsonb.
 * Fail-soft before migration: if `classes.sections` does not exist yet, retries
 * without `sections` and returns `sections: []` + `sectionsColumnMissing: true`.
 */
export async function fetchClassWithSectionsFailSoft(
  client: any,
  classId: string,
  madrasaId?: string
): Promise<ClassWithSectionsLookup> {
  const buildQuery = (columns: string) => {
    let q = client.from("classes").select(columns).eq("id", classId);
    if (madrasaId) {
      q = q.eq("madrasa_id", madrasaId);
    }
    return q.maybeSingle();
  };

  const { data, error } = await buildQuery("id, name, madrasa_id, sections");
  if (!error) {
    if (!data) {
      return { row: null, sections: [], sectionsColumnMissing: false, error: null };
    }
    const sections = parseClassSections(data.sections);
    return {
      row: {
        id: data.id,
        name: data.name || "",
        madrasa_id: data.madrasa_id ?? null,
        sections,
      },
      sections,
      sectionsColumnMissing: false,
      error: null,
    };
  }

  if (isMissingSectionsColumnError(error)) {
    const { data: fallback, error: fbError } = await buildQuery("id, name, madrasa_id");
    return {
      row: fallback
        ? {
            id: fallback.id,
            name: fallback.name || "",
            madrasa_id: fallback.madrasa_id ?? null,
            sections: [],
          }
        : null,
      sections: [],
      sectionsColumnMissing: true,
      error: fbError || null,
    };
  }

  return { row: null, sections: [], sectionsColumnMissing: false, error };
}

/**
 * Fetches assigned student counts grouped by `classId -> sectionId -> count`.
 * Fail-soft before migration: returns `{}` if `students.section_id` does not exist yet.
 */
export async function fetchSectionStudentCountsFailSoft(
  client: any,
  madrasaId: string
): Promise<Record<string, Record<string, number>>> {
  if (!madrasaId) return {};
  try {
    const { data, error } = await client
      .from("students")
      .select("class_id, section_id")
      .eq("madrasa_id", madrasaId)
      .not("section_id", "is", null);

    if (error) {
      if (isMissingStudentSectionColumnError(error)) {
        return {};
      }
      return {};
    }

    const map: Record<string, Record<string, number>> = {};
    for (const row of data || []) {
      const cid = String(row?.class_id ?? "").trim();
      const sid = String(row?.section_id ?? "").trim();
      if (!cid || !sid) continue;
      if (!map[cid]) map[cid] = {};
      map[cid][sid] = (map[cid][sid] || 0) + 1;
    }
    return map;
  } catch {
    return {};
  }
}

/**
 * Counts how many students in `madrasaId` are currently assigned to `(classId, sectionId)`.
 * Fail-soft before migration: returns `{ count: 0, columnMissing: true }` if `section_id` is absent.
 */
export async function countStudentsInSectionFailSoft(
  client: any,
  madrasaId: string,
  classId: string,
  sectionId: string
): Promise<{ count: number; columnMissing: boolean; error?: any }> {
  try {
    const { count, error } = await client
      .from("students")
      .select("id", { count: "exact", head: true })
      .eq("madrasa_id", madrasaId)
      .eq("class_id", classId)
      .eq("section_id", sectionId);

    if (error) {
      if (isMissingStudentSectionColumnError(error)) {
        return { count: 0, columnMissing: true };
      }
      return { count: 0, columnMissing: false, error };
    }
    return { count: Number(count || 0), columnMissing: false };
  } catch (err) {
    return { count: 0, columnMissing: false, error: err };
  }
}
