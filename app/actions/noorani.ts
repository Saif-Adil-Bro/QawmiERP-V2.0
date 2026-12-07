"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient, createClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId, getClasses, getStudents } from "./students";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { webIdentity } from "@/lib/portal/identity";
import { requirePermission } from "@/lib/permissions-server";
import {
  getModuleClassScope,
  isClassInModuleScope,
  NOORANI_OUT_OF_SCOPE_ERROR_BN,
} from "@/lib/module-scope";
import {
  NOORANI_TAKHTIS,
  MAKHRAJ_LIST,
  StudentNooraniProgress,
} from "@/lib/noorani-utils";

const NOORANI_SCOPE_PORTAL_ROLES = ["parent", "student", "guardian"];

export interface NooraniPageData {
  classes: any[];
  students: any[];
  nooraniMap: Record<string, StudentNooraniProgress>;
  scope: {
    classIds: string[] | null;
    canEdit: boolean;
  };
}

export async function getNooraniCurriculum() {
  return {
    takhtis: NOORANI_TAKHTIS,
    makharij: MAKHRAJ_LIST,
  };
}

export async function getStudentNooraniProgress(studentId: string): Promise<StudentNooraniProgress> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  const madrasaId = user ? await getAuthMadrasaId(supabase, user) : null;

  const defaultProgress: StudentNooraniProgress = {
    studentId,
    currentTakhtiId: 1,
    completedTakhtis: [],
    makhrajWeaknesses: [],
    evaluationStatus: "BEGINNER",
    teacherNotes: "",
    updatedAt: new Date().toISOString(),
  };

  if (!madrasaId) return defaultProgress;

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const existing = (meta as any)?.noorani_progress?.[studentId];
    if (existing) {
      return {
        ...defaultProgress,
        ...existing,
      };
    }
  } catch (err) {
    console.error("Error reading noorani progress:", err);
  }

  return defaultProgress;
}

export async function saveStudentNooraniProgress(
  studentId: string,
  updates: Partial<StudentNooraniProgress>
): Promise<{ success: boolean; data?: StudentNooraniProgress; error?: string }> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { success: false, error: "অননুমোদিত অ্যাক্সেস" };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { success: false, error: "মাদ্রাসা পাওয়া যায়নি" };

  try {
    const [meta, nooraniScope] = await Promise.all([
      getMadrasaMetadata(madrasaId),
      getModuleClassScope(madrasaId, "noorani"),
    ]);

    if (nooraniScope !== null) {
      let studentClassId: string | null = null;
      try {
        const adminClient = await createAdminClient();
        const { data: stRow } = await adminClient
          .from("students")
          .select("class_id")
          .eq("id", studentId)
          .eq("madrasa_id", madrasaId)
          .maybeSingle();
        studentClassId = stRow?.class_id ? String(stRow.class_id) : null;
      } catch {
        // Fallback to metadata profile if SQL query fails
      }
      if (!studentClassId) {
        const profileClassId = (meta as any)?.student_profiles?.[studentId]?.class_id;
        studentClassId = profileClassId ? String(profileClassId) : null;
      }
      if (!isClassInModuleScope(studentClassId, nooraniScope)) {
        return { success: false, error: NOORANI_OUT_OF_SCOPE_ERROR_BN };
      }
    }

    const allProgress = (meta as any)?.noorani_progress || {};

    const current = allProgress[studentId] || {
      studentId,
      currentTakhtiId: 1,
      completedTakhtis: [],
      makhrajWeaknesses: [],
      evaluationStatus: "BEGINNER",
      teacherNotes: "",
    };

    const updated: StudentNooraniProgress = {
      ...current,
      ...updates,
      studentId,
      updatedAt: new Date().toISOString(),
    };

    allProgress[studentId] = updated;

    await saveMadrasaMetadata(madrasaId, {
      ...meta,
      noorani_progress: allProgress,
    });

    revalidatePath(`/dashboard/noorani/${studentId}`);
    revalidatePath("/dashboard/noorani");
    revalidatePath(`/dashboard/hifz/${studentId}`);
    revalidatePath("/dashboard/hifz");
    revalidatePath("/teacher-portal/hifz");
    return { success: true, data: updated };
  } catch (err: any) {
    console.error("Error saving noorani progress:", err);
    return { success: false, error: err?.message || "সংরক্ষণ করা যায়নি" };
  }
}

export async function getAllNooraniProgressMap(): Promise<Record<string, StudentNooraniProgress>> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  const madrasaId = user ? await getAuthMadrasaId(supabase, user) : null;
  if (!madrasaId) return {};

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    return (meta as any)?.noorani_progress || {};
  } catch (err) {
    console.error("Error fetching all noorani progress:", err);
    return {};
  }
}

/**
 * Combined server action for the Noorani tracker list page (`/dashboard/noorani`).
 * Resolves authenticated identity once, fetches module class scope + classes + metadata
 * in parallel, and then loads only scoped lightweight students via `getStudents`.
 */
export async function getNooraniPageData(): Promise<NooraniPageData> {
  const empty: NooraniPageData = {
    classes: [],
    students: [],
    nooraniMap: {},
    scope: { classIds: null, canEdit: false },
  };

  try {
    const identity = await webIdentity();
    if (!identity) return empty;

    const [classes, scopeClassIds, editPerm, meta] = await Promise.all([
      getClasses(),
      getModuleClassScope(identity.tenant, "noorani"),
      requirePermission({
        userId: identity.user.id,
        madrasaId: identity.tenant,
        permissions: ["settings.edit", "settings.manage", "academic.manage"],
        roles: ["super_admin", "admin", "muhtamim"],
        denyRoles: NOORANI_SCOPE_PORTAL_ROLES,
      }),
      getMadrasaMetadata(identity.tenant).catch(() => ({})),
    ]);

    const students =
      scopeClassIds !== null && scopeClassIds.length === 0
        ? []
        : scopeClassIds !== null
          ? await getStudents({ classIds: scopeClassIds, lite: true })
          : await getStudents({ lite: true });

    return {
      classes: Array.isArray(classes) ? classes : [],
      students: Array.isArray(students) ? students : [],
      nooraniMap: ((meta as any)?.noorani_progress || {}) as Record<
        string,
        StudentNooraniProgress
      >,
      scope: {
        classIds: scopeClassIds ?? null,
        canEdit: Boolean(editPerm?.allowed),
      },
    };
  } catch (err) {
    console.error("Error in getNooraniPageData:", err);
    return empty;
  }
}
