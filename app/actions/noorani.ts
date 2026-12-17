"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/server";
import { getClasses, getStudents } from "./students";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { hasRole, webIdentity, webTeacher } from "@/lib/portal/identity";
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
const NOORANI_STAFF_ROLES = [
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
  "teacher",
  "ustad",
  "hifz_teacher",
];
const VALID_EVALUATION_STATUSES = new Set([
  "BEGINNER",
  "IN_PROGRESS",
  "READY_FOR_NAZERA",
  "COMPLETED",
]);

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

async function resolveNooraniStaffIdentity(writeMode: boolean) {
  const identity = await webIdentity();
  if (!identity || hasRole(identity, NOORANI_SCOPE_PORTAL_ROLES)) {
    return null;
  }

  const permCheck = await requirePermission({
    userId: identity.user.id,
    madrasaId: identity.tenant,
    permissions: writeMode
      ? ["hifz.log", "hifz.edit", "academic.manage"]
      : ["hifz.view", "hifz.log", "academic.manage"],
    roles: NOORANI_STAFF_ROLES,
    denyRoles: NOORANI_SCOPE_PORTAL_ROLES,
  });
  if (!permCheck?.allowed) {
    return null;
  }

  return identity;
}

async function resolveTenantStudentClass(
  madrasaId: string,
  studentId: string,
  meta?: any
): Promise<{ exists: boolean; classId: string | null }> {
  try {
    const adminClient = await createAdminClient();
    const { data: stRow } = await adminClient
      .from("students")
      .select("id, class_id")
      .eq("id", studentId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();
    if (stRow?.id) {
      return { exists: true, classId: stRow.class_id ? String(stRow.class_id) : null };
    }
  } catch {
    // Fallback to metadata profile if SQL lookup fails
  }

  const profile = meta?.student_profiles?.[studentId];
  if (profile) {
    return { exists: true, classId: profile.class_id ? String(profile.class_id) : null };
  }
  return { exists: false, classId: null };
}

export async function getStudentNooraniProgress(studentId: string): Promise<StudentNooraniProgress> {
  const defaultProgress: StudentNooraniProgress = {
    studentId,
    currentTakhtiId: 1,
    completedTakhtis: [],
    makhrajWeaknesses: [],
    evaluationStatus: "BEGINNER",
    teacherNotes: "",
    updatedAt: new Date().toISOString(),
  };

  const identity = await resolveNooraniStaffIdentity(false);
  if (!identity) return defaultProgress;

  try {
    const meta = await getMadrasaMetadata(identity.tenant);
    const studentRef = await resolveTenantStudentClass(identity.tenant, studentId, meta);
    if (!studentRef.exists) return defaultProgress;

    const teacher = await webTeacher();
    if (
      teacher &&
      (!studentRef.classId ||
        !teacher.scope.classes.some((c: any) => String(c.id) === studentRef.classId))
    ) {
      return defaultProgress;
    }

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
  const identity = await resolveNooraniStaffIdentity(true);
  if (!identity) {
    return { success: false, error: "নূরানী প্রগ্রেস সংরক্ষণের অনুমতি নেই।" };
  }

  const cleanStudentId = String(studentId || "").trim();
  if (!cleanStudentId) {
    return { success: false, error: "শিক্ষার্থী আইডি সঠিক নয়।" };
  }

  const madrasaId = identity.tenant;

  try {
    const [meta, nooraniScope, teacher] = await Promise.all([
      getMadrasaMetadata(madrasaId),
      getModuleClassScope(madrasaId, "noorani"),
      webTeacher(),
    ]);

    const studentRef = await resolveTenantStudentClass(madrasaId, cleanStudentId, meta);
    if (!studentRef.exists) {
      return { success: false, error: "শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।" };
    }

    if (
      teacher &&
      (!studentRef.classId ||
        !teacher.scope.classes.some((c: any) => String(c.id) === studentRef.classId))
    ) {
      return { success: false, error: "এই জামাতের শিক্ষার্থীর নূরানী প্রগ্রেস পরিবর্তনের অনুমতি আপনার নেই।" };
    }

    if (nooraniScope !== null && !isClassInModuleScope(studentRef.classId, nooraniScope)) {
      return { success: false, error: NOORANI_OUT_OF_SCOPE_ERROR_BN };
    }

    const allProgress = { ...((meta as any)?.noorani_progress || {}) };

    const current: StudentNooraniProgress = allProgress[cleanStudentId] || {
      studentId: cleanStudentId,
      currentTakhtiId: 1,
      completedTakhtis: [],
      makhrajWeaknesses: [],
      evaluationStatus: "BEGINNER",
      teacherNotes: "",
      updatedAt: new Date().toISOString(),
    };

    // Strict allowlist of mutable progress fields (no mass assignment)
    const sanitizedUpdates: Partial<StudentNooraniProgress> = {};
    if (updates.currentTakhtiId !== undefined) {
      const tid = Number(updates.currentTakhtiId);
      if (!Number.isInteger(tid) || tid < 1 || tid > NOORANI_TAKHTIS.length) {
        return { success: false, error: "তখতি নম্বর সঠিক নয়।" };
      }
      sanitizedUpdates.currentTakhtiId = tid;
    }
    if (updates.completedTakhtis !== undefined) {
      if (!Array.isArray(updates.completedTakhtis)) {
        return { success: false, error: "সম্পন্ন তখতির তালিকা সঠিক নয়।" };
      }
      sanitizedUpdates.completedTakhtis = Array.from(
        new Set(
          updates.completedTakhtis
            .map((n) => Number(n))
            .filter((n) => Number.isInteger(n) && n >= 1 && n <= NOORANI_TAKHTIS.length)
        )
      );
    }
    if (updates.makhrajWeaknesses !== undefined) {
      if (!Array.isArray(updates.makhrajWeaknesses)) {
        return { success: false, error: "মাখরাজ দুর্বলতার তালিকা সঠিক নয়।" };
      }
      sanitizedUpdates.makhrajWeaknesses = Array.from(
        new Set(
          updates.makhrajWeaknesses
            .map((m) => Number(m))
            .filter((n) => Number.isInteger(n) && n >= 1 && n <= MAKHRAJ_LIST.length)
        )
      );
    }
    if (updates.evaluationStatus !== undefined) {
      if (!VALID_EVALUATION_STATUSES.has(String(updates.evaluationStatus))) {
        return { success: false, error: "মূল্যায়ন স্ট্যাটাস সঠিক নয়।" };
      }
      sanitizedUpdates.evaluationStatus = updates.evaluationStatus;
    }
    if (updates.teacherNotes !== undefined) {
      sanitizedUpdates.teacherNotes = String(updates.teacherNotes || "").slice(0, 2000);
    }

    const updated: StudentNooraniProgress = {
      ...current,
      ...sanitizedUpdates,
      studentId: cleanStudentId,
      updatedAt: new Date().toISOString(),
    };

    allProgress[cleanStudentId] = updated;

    const saved = await saveMadrasaMetadata(madrasaId, {
      ...meta,
      noorani_progress: allProgress,
    });
    if (!saved) {
      return { success: false, error: "নূরানী প্রগ্রেস সংরক্ষণ করা যায়নি।" };
    }

    revalidatePath(`/dashboard/noorani/${cleanStudentId}`);
    revalidatePath("/dashboard/noorani");
    revalidatePath(`/dashboard/hifz/${cleanStudentId}`);
    revalidatePath("/dashboard/hifz");
    revalidatePath("/teacher-portal/hifz");
    return { success: true, data: updated };
  } catch (err: any) {
    console.error("Error saving noorani progress:", err);
    return { success: false, error: err?.message || "সংরক্ষণ করা যায়নি" };
  }
}

export async function getAllNooraniProgressMap(): Promise<Record<string, StudentNooraniProgress>> {
  const identity = await resolveNooraniStaffIdentity(false);
  if (!identity) return {};

  try {
    const [meta, teacher] = await Promise.all([
      getMadrasaMetadata(identity.tenant),
      webTeacher(),
    ]);
    const rawMap = ((meta as any)?.noorani_progress || {}) as Record<string, StudentNooraniProgress>;
    if (!teacher) return rawMap;

    const allowedClassIds = teacher.scope.classes.map((c: any) => c.id).filter(Boolean);
    if (allowedClassIds.length === 0) return {};
    const admin = await createAdminClient();
    const { data: stRows } = await admin
      .from("students")
      .select("id")
      .eq("madrasa_id", identity.tenant)
      .in("class_id", allowedClassIds);
    const allowedIds = new Set((stRows || []).map((s: any) => String(s.id)));
    const scoped: Record<string, StudentNooraniProgress> = {};
    for (const [sid, val] of Object.entries(rawMap)) {
      if (allowedIds.has(sid)) scoped[sid] = val;
    }
    return scoped;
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
    if (!identity || hasRole(identity, NOORANI_SCOPE_PORTAL_ROLES)) return empty;

    const readPerm = await requirePermission({
      userId: identity.user.id,
      madrasaId: identity.tenant,
      permissions: ["hifz.view", "hifz.log", "academic.manage"],
      roles: NOORANI_STAFF_ROLES,
      denyRoles: NOORANI_SCOPE_PORTAL_ROLES,
    });
    if (!readPerm?.allowed) return empty;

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

    const safeStudents = Array.isArray(students) ? students : [];
    const allowedStudentIds = new Set(safeStudents.map((s: any) => String(s.id)));
    const fullMap = ((meta as any)?.noorani_progress || {}) as Record<
      string,
      StudentNooraniProgress
    >;
    const scopedMap: Record<string, StudentNooraniProgress> = {};
    for (const [sid, val] of Object.entries(fullMap)) {
      if (allowedStudentIds.has(sid)) {
        scopedMap[sid] = val;
      }
    }

    return {
      classes: Array.isArray(classes) ? classes : [],
      students: safeStudents,
      nooraniMap: scopedMap,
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
