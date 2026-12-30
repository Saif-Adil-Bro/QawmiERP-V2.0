"use server";

import { writeGuard } from "@/lib/action-authorization";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { isTeachingStaff } from "@/lib/staff-management";
import { logAuditEvent } from "@/lib/audit-log";
import {
  applyActiveFilter,
  isSoftDeleteCoreTable,
  restoreSoftDeletedRows,
  softDeleteRows,
} from "@/lib/soft-delete";

import {
  parseClassDescription,
  formatClassDescription,
} from "@/lib/class-description";
import {
  type ClassSection,
  addSectionToList,
  renameSectionInList,
  removeSectionFromList,
  parseClassSections,
  isMissingSectionsColumnError,
  isMissingStudentSectionColumnError,
} from "@/lib/class-sections";
import {
  fetchClassWithSectionsFailSoft,
  fetchSectionStudentCountsFailSoft,
  countStudentsInSectionFailSoft,
} from "@/lib/class-sections-server";

export interface AvailableTeacher {
  id: string;
  name: string;
  staff_id_code?: string;
  designation?: string;
  phone?: string;
  email?: string;
}

export interface EnrichedClassItem {
  id: string;
  name: string;
  description: string | null;
  sequence: number;
  madrasa_id?: string;
  created_at?: string;
  sections?: ClassSection[];
  section_student_counts?: Record<string, number>;
  class_teacher_id?: string | null;
  class_teacher_name?: string | null;
  class_teacher_code?: string | null;
  class_teacher_designation?: string | null;
  class_teacher_phone?: string | null;
}

/**
 * Fetch all available teachers for class in-charge assignment
 */
export async function getTeachersForClassAssignment(): Promise<AvailableTeacher[]> {
  try {
    const authz = await writeGuard("classesRead");
    if (!authz.allowed || !authz.madrasaId) return [];

    const madrasaId = authz.madrasaId;
    const staffReadAuthz = await writeGuard("staffRead");
    const canSeeStaffPii = staffReadAuthz.allowed;

    const adminClient = await createAdminClient();

    const teachersList: AvailableTeacher[] = [];
    const seenIds = new Set<string>();

    // 1. Fetch from Madrasa Metadata (Staff Management)
    const meta = (await getMadrasaMetadata(madrasaId)) as any;
    const staffMembers = meta?.staff_members || [];

    staffMembers.forEach((s: any) => {
      if (isTeachingStaff(s) || s.employment?.category_id === "cat-teaching" || s.employment?.category_id === "cat_teaching") {
        const name = s.personal?.full_name_bn || `${s.personal?.first_name || ""} ${s.personal?.last_name || ""}`.trim() || "শিক্ষক";
        teachersList.push({
          id: s.id,
          name,
          staff_id_code: s.staff_id_code || s.employment?.staff_id_code || "",
          designation: s.employment?.designation || "মুদাররিস",
          ...(canSeeStaffPii
            ? { phone: s.contact?.phone || "", email: s.contact?.email || "" }
            : {}),
        });
        seenIds.add(s.id);
        if (s.legacy_id) seenIds.add(s.legacy_id);
      }
    });

    // 2. Fetch from SQL `teachers` table as well
    const { data: dbTeachers } = await adminClient
      .from("teachers")
      .select(
        canSeeStaffPii
          ? "id, first_name, last_name, designation, phone, email"
          : "id, first_name, last_name, designation"
      )
      .eq("madrasa_id", madrasaId);

    (dbTeachers || []).forEach((t: any) => {
      if (!seenIds.has(t.id)) {
        const name = `${t.first_name || ""} ${t.last_name || ""}`.trim() || "শিক্ষক";
        teachersList.push({
          id: t.id,
          name,
          designation: t.designation || "মুদাররিস",
          ...(canSeeStaffPii ? { phone: t.phone || "", email: t.email || "" } : {}),
        });
        seenIds.add(t.id);
      }
    });

    return teachersList;
  } catch (err) {
    console.error("Error in getTeachersForClassAssignment:", err);
    return [];
  }
}

export async function getClasses(): Promise<EnrichedClassItem[]> {
  try {
    const authz = await writeGuard("classesRead");
    if (!authz.allowed || !authz.madrasaId) return [];

    const madrasaId = authz.madrasaId;
    const staffReadAuthz = await writeGuard("staffRead");
    const canSeeStaffPii = staffReadAuthz.allowed;

    const supabase = await createClient();
    const adminClient = await createAdminClient();

    let rawData: any[] = [];
    const { data: userData, error: userError } = await supabase
      .from("classes")
      .select("*")
      .eq("madrasa_id", madrasaId)
      .order("name");

    if (!userError && userData && userData.length > 0) {
      rawData = userData;
    } else {
      const { data: adminData } = await adminClient
        .from("classes")
        .select("*")
        .eq("madrasa_id", madrasaId)
        .order("name");
      rawData = adminData || [];
    }

    // Load metadata to attach class teachers and fail-soft per-section student counts
    let meta: any = null;
    let classTeacherMap: Record<string, any> = {};
    const teachersMap = new Map<string, AvailableTeacher>();
    let sectionCountsByClass: Record<string, Record<string, number>> = {};

    const [loadedMeta, teachers, counts] = await Promise.all([
      getMadrasaMetadata(madrasaId),
      getTeachersForClassAssignment(),
      fetchSectionStudentCountsFailSoft(adminClient, madrasaId),
    ]);
    meta = loadedMeta;
    classTeacherMap = meta?.class_teachers || {};
    sectionCountsByClass = counts;

    teachers.forEach((t) => {
      teachersMap.set(t.id, t);
    });

    const processed = rawData.map((cls) => {
      const { sequence, actualDescription } = parseClassDescription(cls.description);
      const assignment = classTeacherMap[cls.id];
      const teacher = assignment?.teacher_id ? teachersMap.get(assignment.teacher_id) : null;
      const sections = parseClassSections(cls.sections);

      return {
        ...cls,
        sequence,
        description: actualDescription,
        sections,
        section_student_counts: sectionCountsByClass[cls.id] || {},
        class_teacher_id: teacher?.id || assignment?.teacher_id || null,
        class_teacher_name: teacher?.name || assignment?.teacher_name || null,
        class_teacher_code: teacher?.staff_id_code || assignment?.teacher_code || null,
        class_teacher_designation: teacher?.designation || assignment?.teacher_designation || null,
        class_teacher_phone: canSeeStaffPii
          ? teacher?.phone || assignment?.teacher_phone || null
          : null,
      };
    });

    processed.sort((a, b) => {
      if (a.sequence !== b.sequence) {
        return a.sequence - b.sequence;
      }
      return (a.name || "").localeCompare(b.name || "");
    });

    return processed;
  } catch (err) {
    console.error("Exception in getClasses:", err);
    return [];
  }
}

/**
 * Assign or change a class's Jimmadar / Class Teacher
 */
export async function assignClassTeacher(classId: string, teacherId: string | null) {
  const __authz = await writeGuard("classes");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const madrasaId = __authz.madrasaId;
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const adminClient = await createAdminClient();

    // Cross-tenant guard on BOTH assign and clear
    const { data: clsRow, error: clsErr } = await adminClient
      .from("classes")
      .select("id, madrasa_id")
      .eq("id", classId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();
    if (clsErr || !clsRow) return { error: "জামাত খুঁজে পাওয়া যায়নি।" };

    const meta = ((await getMadrasaMetadata(madrasaId, true)) as any) || {};
    if (!meta.class_teachers) meta.class_teachers = {};

    if (!teacherId || teacherId === "NONE") {
      delete meta.class_teachers[classId];
    } else {
      const teachers = await getTeachersForClassAssignment();
      const teacher = teachers.find((t) => t.id === teacherId);
      if (!teacher) {
        return { error: "নির্বাচিত শিক্ষক এই প্রতিষ্ঠানে পাওয়া যায়নি।" };
      }

      meta.class_teachers[classId] = {
        teacher_id: teacherId,
        teacher_name: teacher.name || "শ্রেণি শিক্ষক",
        teacher_code: teacher.staff_id_code || "",
        teacher_designation: teacher.designation || "মুদাররিস",
        teacher_phone: teacher.phone || "",
        assigned_at: new Date().toISOString(),
        assigned_by: __authz.actorEmail || "অ্যাডমিন",
      };
    }

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "শ্রেণি শিক্ষকের তথ্য সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    await logAuditEvent({
      madrasaId,
      actorId: __authz.userId || __authz.user?.id || null,
      actorEmail: __authz.actorEmail || null,
      module: "staff",
      action: teacherId && teacherId !== "NONE" ? "CLASS_TEACHER_ASSIGNED" : "CLASS_TEACHER_REMOVED",
      entityType: "class",
      entityId: classId,
      summary:
        teacherId && teacherId !== "NONE"
          ? `জামাতের শ্রেণি শিক্ষক নির্ধারণ করা হয়েছে (${meta.class_teachers[classId]?.teacher_name || teacherId})`
          : `জামাতের শ্রেণি শিক্ষক বরাদ্দ বাতিল করা হয়েছে (${classId})`,
      newValue: { class_id: classId, teacher_id: teacherId || null },
    });

    revalidatePath("/dashboard/classes");
    revalidatePath("/dashboard/academic");
    revalidatePath("/dashboard/staff");

    return { success: true };
  } catch (err: any) {
    console.error("Error assigning class teacher:", err);
    return { error: err.message || "শ্রেণি শিক্ষক নির্ধারণে ত্রুটি হয়েছে।" };
  }
}

export async function createClass(prevState: any, formData: FormData) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  // P2-Fix: function-scope — try-ব্লকের by-ID tenant guard-ও __authz.madrasaId ব্যবহার করবে
  const __authz = await writeGuard("classes");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const adminClient = await createAdminClient();

    let madrasaId = "";
    try {
      const user = await getAuthUser(supabase);
      if (user) {
        const { getAuthMadrasaId } = await import("./students");
        madrasaId = (await getAuthMadrasaId(supabase, user)) || "";
      }
    } catch (e) {
      console.warn("Could not get user madrasa:", e);
    }

    // P2-Fix: first-madrasa fallback সরানো — fail-closed

    if (!madrasaId) {
      return { error: "কোনো মাদরাসা খুঁজে পাওয়া যায়নি।" };
    }

    const name = (formData.get("name") as string)?.trim();
    const description = (formData.get("description") as string)?.trim();
    const sequenceVal = formData.get("sequence") ? parseInt(formData.get("sequence") as string, 10) : 0;
    const classTeacherId = (formData.get("class_teacher_id") as string)?.trim();
    const rawSectionsStr = (formData.get("sections") as string | null)?.trim() || "";

    if (!name) {
      return { error: "জামাতের নাম আবশ্যক।" };
    }

    // Tenant-scoped duplicate class name check
    const { data: existingClasses } = await adminClient
      .from("classes")
      .select("id, name")
      .eq("madrasa_id", madrasaId);
    const normName = name.toLowerCase().replace(/\s+/g, " ");
    const duplicateClass = (existingClasses || []).find(
      (c: any) => String(c?.name || "").trim().toLowerCase().replace(/\s+/g, " ") === normName
    );
    if (duplicateClass) {
      return { error: `"${name}" নামে একটি জামাত ইতিমধ্যেই রয়েছে।` };
    }

    // Parse & validate optional initial sections (reject duplicates in the same class)
    let initialSections: ClassSection[] = [];
    if (rawSectionsStr) {
      let parsedRaw: unknown;
      try {
        parsedRaw = JSON.parse(rawSectionsStr);
      } catch {
        return { error: "শাখার তালিকা সঠিক ফরম্যাটে নেই।" };
      }
      if (Array.isArray(parsedRaw)) {
        for (const item of parsedRaw) {
          const secName =
            typeof item === "string"
              ? item
              : item && typeof item === "object" && typeof (item as any).name === "string"
              ? (item as any).name
              : "";
          const added = addSectionToList(initialSections, secName);
          if (!added.ok) {
            return { error: added.error };
          }
          initialSections = added.sections;
        }
      }
    }

    const formattedDescription = formatClassDescription(sequenceVal, description);

    const insertPayload: Record<string, any> = {
      madrasa_id: madrasaId,
      name,
      description: formattedDescription,
      ...(initialSections.length > 0 ? { sections: initialSections } : {}),
    };

    // Insert class
    const { data: newClassData, error: userError } = await supabase
      .from("classes")
      .insert(insertPayload)
      .select("id")
      .single();

    let createdClassId = newClassData?.id;

    if (userError || !createdClassId) {
      if (initialSections.length > 0 && isMissingSectionsColumnError(userError)) {
        return {
          error:
            "শাখা সংরক্ষণের জন্য ডাটাবেজ মাইগ্রেশন (classes.sections) এখনো প্রয়োগ করা হয়নি।",
        };
      }
      const { data: adminCreated, error: adminError } = await adminClient
        .from("classes")
        .insert(insertPayload)
        .select("id")
        .single();

      if (adminError) {
        if (initialSections.length > 0 && isMissingSectionsColumnError(adminError)) {
          return {
            error:
              "শাখা সংরক্ষণের জন্য ডাটাবেজ মাইগ্রেশন (classes.sections) এখনো প্রয়োগ করা হয়নি।",
          };
        }
        return { error: userError?.message || adminError.message };
      }
      createdClassId = adminCreated?.id;
    }

    // If a class teacher is selected, record in metadata
    if (createdClassId && classTeacherId && classTeacherId !== "NONE") {
      await assignClassTeacher(createdClassId, classTeacherId);
    }

    await logAuditEvent({
      madrasaId,
      actorId: __authz.user?.id || null,
      module: "settings",
      action: "CLASS_CREATED",
      entityType: "class",
      entityId: createdClassId || name,
      entityLabel: name,
      summary: `"${name}" জামাত তৈরি করা হয়েছে`,
      newValue: {
        id: createdClassId,
        name,
        sequence: sequenceVal,
        ...(initialSections.length > 0 ? { sections: initialSections } : {}),
      },
    });

    revalidatePath("/dashboard/classes");
    revalidatePath("/dashboard/academic");
    revalidatePath("/dashboard/students");
    revalidatePath("/dashboard/students/new");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

export async function updateClass(
  classId: string,
  name: string,
  description: string,
  sequence?: number,
  classTeacherId?: string | null
) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  // P2-Fix: function-scope — try-ব্লকের by-ID tenant guard-ও __authz.madrasaId ব্যবহার করবে
  const __authz = await writeGuard("classes");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const adminClient = await createAdminClient();

    const madrasaId = __authz.madrasaId;
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const { data: clsRow, error: clsErr } = await adminClient
      .from("classes")
      .select("id, madrasa_id")
      .eq("id", classId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();
    if (clsErr || !clsRow) return { error: "জামাত খুঁজে পাওয়া যায়নি।" };

    const trimmedName = name.trim();
    if (!trimmedName) {
      return { error: "জামাতের নাম আবশ্যক।" };
    }

    // Duplicate class name check within tenant
    const { data: siblingClasses } = await adminClient
      .from("classes")
      .select("id, name")
      .eq("madrasa_id", madrasaId);
    const normName = trimmedName.toLowerCase().replace(/\s+/g, " ");
    if (
      (siblingClasses || []).some(
        (c: any) =>
          c.id !== classId &&
          String(c?.name || "").trim().toLowerCase().replace(/\s+/g, " ") === normName
      )
    ) {
      return { error: `"${trimmedName}" নামে একটি জামাত ইতিমধ্যেই রয়েছে।` };
    }

    const seqVal = sequence !== undefined ? sequence : 0;
    const formattedDescription = formatClassDescription(seqVal, description.trim());

    const { data: updatedUserRows, error: userError } = await supabase
      .from("classes")
      .update({
        name: trimmedName,
        description: formattedDescription,
      })
      .eq("id", classId)
      .eq("madrasa_id", madrasaId)
      .select("id");

    if (userError || !Array.isArray(updatedUserRows) || updatedUserRows.length === 0) {
      const { data: updatedAdminRows, error: adminError } = await adminClient
        .from("classes")
        .update({
          name: trimmedName,
          description: formattedDescription,
        })
        .eq("id", classId)
        .eq("madrasa_id", madrasaId)
        .select("id");

      if (adminError) {
        return { error: userError?.message || adminError.message };
      }
      if (!Array.isArray(updatedAdminRows) || updatedAdminRows.length === 0) {
        return { error: "জামাতটি এই প্রতিষ্ঠানে আপডেট করা যায়নি।" };
      }
    }

    // Update class teacher if provided
    if (classTeacherId !== undefined) {
      const assignRes = await assignClassTeacher(classId, classTeacherId);
      if (assignRes && "error" in assignRes && assignRes.error) {
        return { error: assignRes.error };
      }
    }

    await logAuditEvent({
      madrasaId,
      actorId: __authz.userId || __authz.user?.id || null,
      module: "settings",
      action: "CLASS_UPDATED",
      entityType: "class",
      entityId: classId,
      entityLabel: trimmedName,
      summary: `"${trimmedName}" জামাত আপডেট করা হয়েছে`,
      newValue: { id: classId, name: trimmedName, sequence: seqVal },
    });

    revalidatePath("/dashboard/classes");
    revalidatePath("/dashboard/academic");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

async function safeCountByClass(
  adminClient: any,
  table: string,
  classId: string,
  madrasaId: string,
  includeMadrasaFilter = true,
): Promise<number> {
  try {
    let q = adminClient
      .from(table)
      .select("id", { count: "exact", head: true })
      .eq("class_id", classId);
    if (includeMadrasaFilter) {
      q = q.eq("madrasa_id", madrasaId);
    }
    if (isSoftDeleteCoreTable(table)) {
      q = applyActiveFilter(q);
    }
    const { count, error } = await q;
    if (error) {
      const code = String(error.code || "");
      const msg = String(error.message || "");
      if (code === "42P01" || code === "42703" || /does not exist|schema cache/i.test(msg)) {
        return 0;
      }
      return -1;
    }
    return Number(count || 0);
  } catch {
    return 0;
  }
}

export async function deleteClass(classId: string, stepUpToken?: string) {
  const __authz = await writeGuard("classesAdmin", undefined, {
    riskLevel: "CRITICAL",
    actionScope: "class.delete",
    stepUpToken,
  });
  if (!__authz.allowed) return __authz.fallback;

  try {
    const madrasaId = __authz.madrasaId;
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const adminClient = await createAdminClient();

    const { data: clsRow, error: clsErr } = await adminClient
      .from("classes")
      .select("id, name, madrasa_id")
      .eq("id", classId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();
    if (clsErr || !clsRow) return { error: "জামাত খুঁজে পাওয়া যায়নি।" };

    // Delete safety: block hard-delete if any linked data exists (prevents silent cascade)
    const [
      studentCount,
      classSubCount,
      teacherSubCount,
      routineCount,
      examRoutineCount,
      questionCount,
      meta,
    ] = await Promise.all([
      safeCountByClass(adminClient, "students", classId, madrasaId, true),
      safeCountByClass(adminClient, "class_subjects", classId, madrasaId, false),
      safeCountByClass(adminClient, "teacher_subjects", classId, madrasaId, true),
      safeCountByClass(adminClient, "routines", classId, madrasaId, true),
      safeCountByClass(adminClient, "exam_routines", classId, madrasaId, true),
      safeCountByClass(adminClient, "question_bank", classId, madrasaId, true),
      getMadrasaMetadata(madrasaId, true).catch(() => null as any),
    ]);

    if (
      [studentCount, classSubCount, teacherSubCount, routineCount, examRoutineCount, questionCount].some(
        (c) => c < 0
      )
    ) {
      return { error: "সংযুক্ত রেকর্ড যাচাই করা যায়নি। নিরাপত্তা স্বার্থে জামাত মোছা স্থগিত করা হয়েছে।" };
    }

    const enrollmentsCount = Array.isArray(meta?.enrollments)
      ? meta.enrollments.filter((e: any) => e?.class_id === classId).length
      : 0;
    const syllabusCount = Array.isArray(meta?.syllabuses)
      ? meta.syllabuses.filter((s: any) => s?.class_id === classId).length
      : 0;
    const assignmentCount = Array.isArray(meta?.assignments)
      ? meta.assignments.filter((a: any) => a?.class_id === classId).length
      : 0;

    const blockers: string[] = [];
    if (studentCount > 0) blockers.push(`শিক্ষার্থী (${studentCount})`);
    if (classSubCount > 0) blockers.push(`বিষয় (${classSubCount})`);
    if (teacherSubCount > 0) blockers.push(`শিক্ষক বরাদ্দ (${teacherSubCount})`);
    if (routineCount > 0) blockers.push(`ক্লাস রুটিন (${routineCount})`);
    if (examRoutineCount > 0) blockers.push(`পরীক্ষার রুটিন (${examRoutineCount})`);
    if (questionCount > 0) blockers.push(`প্রশ্নব্যাংক (${questionCount})`);
    if (enrollmentsCount > 0) blockers.push(`এনরোলমেন্ট (${enrollmentsCount})`);
    if (syllabusCount > 0) blockers.push(`সিলেবাস (${syllabusCount})`);
    if (assignmentCount > 0) blockers.push(`অ্যাসাইনমেন্ট (${assignmentCount})`);

    if (blockers.length > 0) {
      return {
        error: `"${clsRow.name}" জামাতটি মুছে ফেলা যাবে না কারণ এর সাথে সংযুক্ত তথ্য রয়েছে: ${blockers.join(", ")}। আগে সংযুক্ত রেকর্ডগুলো সরান বা স্থানান্তর করুন।`,
      };
    }

    const { data: deletedRows, error: adminError } = await softDeleteRows(
      adminClient,
      "classes",
      (q) => q.eq("id", classId).eq("madrasa_id", madrasaId),
      { select: "id" },
    );

    if (adminError) {
      return { error: adminError.message || "জামাত ডিলিট করা যায়নি।" };
    }
    if (!Array.isArray(deletedRows) || deletedRows.length === 0) {
      return { error: "জামাতটি এই প্রতিষ্ঠানে পাওয়া যায়নি বা মুছে ফেলা যায়নি।" };
    }

    // Clean up class teacher from metadata
    if (meta && meta.class_teachers && meta.class_teachers[classId]) {
      delete meta.class_teachers[classId];
      const metaSaved = await saveMadrasaMetadata(madrasaId, meta);
      if (!metaSaved) {
        console.warn("Class deleted in SQL but metadata class_teachers cleanup failed:", classId);
      }
    }

    await logAuditEvent({
      madrasaId,
      actorId: __authz.userId || __authz.user?.id || null,
      module: "settings",
      action: "CLASS_DELETED",
      entityType: "class",
      entityId: classId,
      entityLabel: clsRow.name,
      summary: `"${clsRow.name}" জামাত ডিলিট করা হয়েছে (${classId})`,
      severity: "CRITICAL",
    });

    revalidatePath("/dashboard/classes");
    revalidatePath("/dashboard/academic");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

export async function restoreClass(classId: string, stepUpToken?: string) {
  const __authz = await writeGuard("classesAdmin", undefined, {
    riskLevel: "CRITICAL",
    actionScope: "class.restore",
    stepUpToken,
  });
  if (!__authz.allowed) return __authz.fallback;

  try {
    const cleanId = String(classId || "").trim();
    if (!cleanId) return { error: "জামাতের আইডি আবশ্যক।" };
    const madrasaId = __authz.madrasaId;
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const adminClient = await createAdminClient();
    const { data: restored, error } = await restoreSoftDeletedRows(
      adminClient,
      "classes",
      (q) => q.eq("id", cleanId).eq("madrasa_id", madrasaId),
      { select: "id, name" },
    );

    if (error) {
      return { error: error.message || "জামাত পুনরুদ্ধার করা যায়নি।" };
    }
    if (!Array.isArray(restored) || restored.length === 0) {
      return { error: "মুছে ফেলা জামাতটি পাওয়া যায়নি।" };
    }

    await logAuditEvent({
      madrasaId,
      actorId: __authz.userId || __authz.user?.id || null,
      module: "settings",
      action: "CLASS_RESTORED",
      entityType: "class",
      entityId: cleanId,
      entityLabel: restored[0]?.name || cleanId,
      summary: `"${restored[0]?.name || cleanId}" জামাত পুনরুদ্ধার করা হয়েছে (${cleanId})`,
      severity: "WARNING",
    });

    revalidatePath("/dashboard/classes");
    revalidatePath("/dashboard/academic");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

// Update sequence ordering for classes
export async function updateClassSequences(sequences: { id: string; sequence: number }[]) {
  const __authz = await writeGuard("classes");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const madrasaId = __authz.madrasaId;
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };
    if (!Array.isArray(sequences) || sequences.length === 0) {
      return { error: "ক্রম তালিকা খালি।" };
    }

    const adminClient = await createAdminClient();
    const { data: tenantClasses, error: fetchErr } = await adminClient
      .from("classes")
      .select("id, description")
      .eq("madrasa_id", madrasaId);

    if (fetchErr) {
      return { error: "জামাত তালিকা লোড করা যায়নি।" };
    }

    const classById = new Map<string, { id: string; description: string | null }>();
    for (const c of tenantClasses || []) {
      classById.set(c.id, c);
    }

    for (const item of sequences) {
      const existing = classById.get(item.id);
      if (!existing) {
        return { error: "তালিকায় থাকা একটি জামাত এই প্রতিষ্ঠানের নয় বা পাওয়া যায়নি।" };
      }
      const seqNum = Number(item.sequence);
      if (!Number.isFinite(seqNum) || seqNum < 0) {
        return { error: "ক্রম সংখ্যা সঠিক নয়।" };
      }
    }

    for (const item of sequences) {
      const existing = classById.get(item.id)!;
      const { actualDescription } = parseClassDescription(existing.description || "");
      const newFormattedDescription = formatClassDescription(Math.trunc(item.sequence), actualDescription);

      const { data: updatedRows, error: adminError } = await adminClient
        .from("classes")
        .update({ description: newFormattedDescription })
        .eq("id", item.id)
        .eq("madrasa_id", madrasaId)
        .select("id");

      if (adminError || !Array.isArray(updatedRows) || updatedRows.length === 0) {
        return { error: adminError?.message || `জামাতের ক্রম সংরক্ষণ করা যায়নি (${item.id})।` };
      }
    }

    revalidatePath("/dashboard/classes");
    revalidatePath("/dashboard/academic");
    return { success: true };
  } catch (err: any) {
    console.error("Exception in updateClassSequences:", err);
    return { error: err.message || "ক্রম সংরক্ষণ করা যায়নি।" };
  }
}

const SECTIONS_MIGRATION_MISSING_ERROR_BN =
  "শাখা ব্যবস্থাপনার জন্য ডাটাবেজ মাইগ্রেশন (classes.sections) এখনো প্রয়োগ করা হয়নি।";

async function persistClassSections(
  supabase: any,
  adminClient: any,
  classId: string,
  madrasaId: string,
  sections: ClassSection[]
): Promise<{ error: string | null }> {
  const { data: userData, error: userErr } = await supabase
    .from("classes")
    .update({ sections })
    .eq("id", classId)
    .eq("madrasa_id", madrasaId)
    .select("id");

  if (!userErr && (!Array.isArray(userData) || userData.length > 0)) {
    return { error: null };
  }
  if (userErr && isMissingSectionsColumnError(userErr)) {
    return { error: SECTIONS_MIGRATION_MISSING_ERROR_BN };
  }

  const { data: adminData, error: adminErr } = await adminClient
    .from("classes")
    .update({ sections })
    .eq("id", classId)
    .eq("madrasa_id", madrasaId)
    .select("id");

  if (adminErr) {
    if (isMissingSectionsColumnError(adminErr)) {
      return { error: SECTIONS_MIGRATION_MISSING_ERROR_BN };
    }
    return { error: userErr?.message || adminErr?.message || "শাখা সংরক্ষণ করা যায়নি।" };
  }
  if (Array.isArray(adminData) && adminData.length === 0) {
    return { error: "জামাতটি এই প্রতিষ্ঠানে পাওয়া যায়নি।" };
  }

  return { error: null };
}

/**
 * FOLLOWUP118 — Add a new section to a class (`classes.sections` jsonb).
 * Rejects empty or duplicate names within the same class (same name allowed in other classes).
 */
export async function addClassSection(
  classId: string,
  sectionName: string
): Promise<{ success?: boolean; section?: ClassSection; sections?: ClassSection[]; error?: string }> {
  const __authz = await writeGuard("classes");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const adminClient = await createAdminClient();
    const madrasaId = __authz.madrasaId;
    if (!madrasaId) return { error: "মাদরাসা পাওয়া যায়নি।" };

    const lookup = await fetchClassWithSectionsFailSoft(adminClient, classId);
    if (lookup.sectionsColumnMissing) {
      return { error: SECTIONS_MIGRATION_MISSING_ERROR_BN };
    }
    if (lookup.error || !lookup.row) {
      return { error: "জামাত খুঁজে পাওয়া যায়নি।" };
    }
    if (lookup.row.madrasa_id && lookup.row.madrasa_id !== madrasaId) {
      return { error: "অন্য মাদরাসার জামাতে শাখা যোগ করা যাবে না।" };
    }

    const result = addSectionToList(lookup.sections, sectionName);
    if (!result.ok) {
      return { error: result.error };
    }

    const persisted = await persistClassSections(supabase, adminClient, classId, madrasaId, result.sections);
    if (persisted.error) {
      return { error: persisted.error };
    }

    await logAuditEvent({
      madrasaId,
      actorId: __authz.user?.id || null,
      module: "settings",
      action: "CLASS_SECTION_ADDED",
      entityType: "class",
      entityId: classId,
      entityLabel: lookup.row.name,
      summary: `"${lookup.row.name}" জামাতে "${result.section.name}" শাখা যোগ করা হয়েছে`,
      newValue: { class_id: classId, section: result.section },
    });

    revalidatePath("/dashboard/classes");
    revalidatePath("/dashboard/students");
    revalidatePath("/dashboard/students/new");
    return { success: true, section: result.section, sections: result.sections };
  } catch (err: any) {
    console.error("Error in addClassSection:", err);
    return { error: err?.message || "শাখা যোগ করতে ত্রুটি হয়েছে।" };
  }
}

/**
 * FOLLOWUP118 — Rename an existing section inside a class and propagate the
 * updated section name snapshot to all students assigned to `(classId, sectionId)`.
 */
export async function renameClassSection(
  classId: string,
  sectionId: string,
  newName: string
): Promise<{
  success?: boolean;
  section?: ClassSection;
  sections?: ClassSection[];
  error?: string;
}> {
  const __authz = await writeGuard("classes");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const adminClient = await createAdminClient();
    const madrasaId = __authz.madrasaId;
    if (!madrasaId) return { error: "মাদরাসা পাওয়া যায়নি।" };

    const lookup = await fetchClassWithSectionsFailSoft(adminClient, classId);
    if (lookup.sectionsColumnMissing) {
      return { error: SECTIONS_MIGRATION_MISSING_ERROR_BN };
    }
    if (lookup.error || !lookup.row) {
      return { error: "জামাত খুঁজে পাওয়া যায়নি।" };
    }
    if (lookup.row.madrasa_id && lookup.row.madrasa_id !== madrasaId) {
      return { error: "অন্য মাদরাসার জামাতের শাখা পরিবর্তন করা যাবে না।" };
    }

    const result = renameSectionInList(lookup.sections, sectionId, newName);
    if (!result.ok) {
      return { error: result.error };
    }

    const persisted = await persistClassSections(supabase, adminClient, classId, madrasaId, result.sections);
    if (persisted.error) {
      return { error: persisted.error };
    }

    // Propagate renamed section snapshot to assigned students in SQL (fail-soft if student columns absent)
    const { error: stuUpdErr } = await adminClient
      .from("students")
      .update({ section: result.section.name })
      .eq("madrasa_id", madrasaId)
      .eq("class_id", classId)
      .eq("section_id", sectionId);

    if (stuUpdErr && !isMissingStudentSectionColumnError(stuUpdErr)) {
      console.warn("Student section snapshot update warning:", stuUpdErr);
    }

    // Sync cached student_profiles metadata snapshot as well
    try {
      const meta = ((await getMadrasaMetadata(madrasaId, true)) as any) || {};
      const profiles = meta.student_profiles || {};
      let touched = false;
      for (const sid of Object.keys(profiles)) {
        const p = profiles[sid];
        if (p && p.class_id === classId && p.section_id === sectionId) {
          p.section = result.section.name;
          touched = true;
        }
      }
      if (touched) {
        const metaSaved = await saveMadrasaMetadata(madrasaId, meta);
        if (!metaSaved) {
          return { error: "শাখার নাম শিক্ষার্থীর প্রোফাইলে সংরক্ষণ করা যায়নি।" };
        }
      }
    } catch (metaErr) {
      console.warn("Metadata section rename sync warning:", metaErr);
    }

    await logAuditEvent({
      madrasaId,
      actorId: __authz.user?.id || null,
      module: "settings",
      action: "CLASS_SECTION_RENAMED",
      entityType: "class",
      entityId: classId,
      entityLabel: lookup.row.name,
      summary: `"${lookup.row.name}" জামাতের শাখার নাম "${result.previousName || ""}" থেকে "${result.section.name}" করা হয়েছে`,
      newValue: {
        class_id: classId,
        section_id: sectionId,
        previous_name: result.previousName || null,
        new_name: result.section.name,
      },
    });

    revalidatePath("/dashboard/classes");
    revalidatePath("/dashboard/students");
    revalidatePath("/dashboard/students/new");
    return { success: true, section: result.section, sections: result.sections };
  } catch (err: any) {
    console.error("Error in renameClassSection:", err);
    return { error: err?.message || "শাখার নাম পরিবর্তন করতে ত্রুটি হয়েছে।" };
  }
}

/**
 * FOLLOWUP118 — Delete a section from a class.
 * Refuses deletion when one or more students are assigned to that section (returns exact count).
 */
export async function deleteClassSection(
  classId: string,
  sectionId: string,
  stepUpToken?: string
): Promise<{ success?: boolean; sections?: ClassSection[]; assignedCount?: number; error?: string }> {
  const __authz = await writeGuard("classesAdmin", undefined, {
    riskLevel: "CRITICAL",
    actionScope: "class.section.delete",
    stepUpToken,
  });
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const adminClient = await createAdminClient();
    const madrasaId = __authz.madrasaId;
    if (!madrasaId) return { error: "মাদরাসা পাওয়া যায়নি।" };

    const lookup = await fetchClassWithSectionsFailSoft(adminClient, classId);
    if (lookup.sectionsColumnMissing) {
      return { error: SECTIONS_MIGRATION_MISSING_ERROR_BN };
    }
    if (lookup.error || !lookup.row) {
      return { error: "জামাত খুঁজে পাওয়া যায়নি।" };
    }
    if (lookup.row.madrasa_id && lookup.row.madrasa_id !== madrasaId) {
      return { error: "অন্য মাদরাসার জামাতের শাখা মোছা যাবে না।" };
    }

    const countRes = await countStudentsInSectionFailSoft(adminClient, madrasaId, classId, sectionId);
    if (countRes.error) {
      return { error: "শাখায় নির্ধারিত শিক্ষার্থীর সংখ্যা যাচাই করা যায়নি।" };
    }

    const result = removeSectionFromList(lookup.sections, sectionId, countRes.count);
    if (!result.ok) {
      return { error: result.error, assignedCount: countRes.count };
    }

    const persisted = await persistClassSections(supabase, adminClient, classId, madrasaId, result.sections);
    if (persisted.error) {
      return { error: persisted.error };
    }

    await logAuditEvent({
      madrasaId,
      actorId: __authz.user?.id || null,
      module: "settings",
      action: "CLASS_SECTION_DELETED",
      entityType: "class",
      entityId: classId,
      entityLabel: lookup.row.name,
      summary: `"${lookup.row.name}" জামাত থেকে "${result.section.name}" শাখা মুছে ফেলা হয়েছে`,
      newValue: { class_id: classId, removed_section: result.section },
    });

    revalidatePath("/dashboard/classes");
    revalidatePath("/dashboard/students");
    revalidatePath("/dashboard/students/new");
    return { success: true, sections: result.sections };
  } catch (err: any) {
    console.error("Error in deleteClassSection:", err);
    return { error: err?.message || "শাখা মুছে ফেলতে ত্রুটি হয়েছে।" };
  }
}

