"use server";
import { realAssignments, studentHomework, studentRoles, teacherRoles } from '@/lib/portal/rules';
import { webIdentity, hasRole, webTeacher, teacherStudents } from '@/lib/portal/identity';
import { getPortalStudentData } from '@/lib/portal-data';

import { toDhakaDateString } from "@/lib/date-utils";
import { writeGuard } from "@/lib/action-authorization";
import { revalidatePath } from "next/cache";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId, getClasses } from "@/app/actions/students";
import { getMadrasaMetadata, getMadrasaMetadataWithRevision, saveMadrasaMetadata } from "@/lib/sessions";
import { toBanglaNumber } from "@/lib/numberToBangla";
import {
  AssignmentItem,
  AssignmentType,
  AssignmentTargetType,
  ASSIGNMENT_TYPE_MAP,
} from "@/lib/assignmentTypes";
import { getMadrasaSyllabuses } from "@/lib/syllabus-server";
import { recordDailyClassAction } from "@/app/actions/syllabus";

export type { AssignmentItem, AssignmentType, AssignmentTargetType };

export async function getAssignments(filters?: {
  class_id?: string;
  student_id?: string;
  type?: string;
  status?: string;
  target_type?: string;
  search?: string;
  date?: string;
}): Promise<{
  assignments: AssignmentItem[];
  classes: any[];
  teachers: any[];
  currentTeacherName: string;
}> {
  try {
    const __readGuard = await writeGuard("syllabusRead");
    if (!__readGuard.allowed) {
      return { assignments: [], classes: [], teachers: [], currentTeacherName: "" };
    }
    const i = await webIdentity();
    if (
      !i ||
      (hasRole(i, studentRoles) &&
        !hasRole(i, [...teacherRoles, "super_admin", "admin", "muhtamim", "naib_muhtamim", "exam_manager", "office_staff"]))
    ) {
      return { assignments: [], classes: [], teachers: [], currentTeacherName: "" };
    }
    const teacher = await webTeacher();
    const meta = teacher?.scope.meta || (await getMadrasaMetadata(i.tenant));
    const classes = teacher ? teacher.scope.classes : await getClasses();
    const teachers = teacher
      ? teacher.scope.teacher
        ? [
            {
              id: teacher.scope.teacher.id,
              first_name: teacher.scope.teacher.first_name,
              last_name: teacher.scope.teacher.last_name,
              designation: teacher.scope.teacher.designation,
            },
          ]
        : []
      : (
          await i.db
            .from("teachers")
            .select("id,first_name,last_name,designation")
            .eq("madrasa_id", i.tenant)
        ).data || [];
    const currentTeacherName = i.userRow.full_name || "";
    let list = realAssignments(meta.assignments).filter(
      (a) => !teacher || classes.some((c: any) => c.id === a.class_id)
    );
    // Filter by class_id
    if (filters?.class_id && filters.class_id !== "ALL") {
      list = list.filter((item) => item.class_id === filters.class_id);
    }

    // Filter by student_id
    if (filters?.student_id && filters.student_id !== "ALL") {
      list = list.filter(
        (item) => item.target_type === "CLASS" || item.student_id === filters.student_id
      );
    }

    // Filter by type
    if (filters?.type && filters.type !== "ALL") {
      list = list.filter((item) => item.type === filters.type);
    }

    // Filter by status
    if (filters?.status && filters.status !== "ALL") {
      list = list.filter((item) => item.status === filters.status);
    }

    // Filter by target_type
    if (filters?.target_type && filters.target_type !== "ALL") {
      list = list.filter((item) => item.target_type === filters.target_type);
    }

    // Filter by date
    if (filters?.date && filters.date.trim()) {
      list = list.filter((item) => item.assigned_date === filters.date);
    }

    // Filter by search query
    if (filters?.search && filters.search.trim()) {
      const q = filters.search.toLowerCase().trim();
      list = list.filter(
        (item) =>
          item.title.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q) ||
          item.class_name.toLowerCase().includes(q) ||
          (item.subject_name && item.subject_name.toLowerCase().includes(q)) ||
          (item.student_name && item.student_name.toLowerCase().includes(q)) ||
          item.teacher_name.toLowerCase().includes(q)
      );
    }

    // Sort: newest first
    list.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

    return {
      assignments: list,
      classes: classes || [],
      teachers: teachers || [],
      currentTeacherName: currentTeacherName || "উস্তাদ",
    };
  } catch (err) {
    console.error("getAssignments error:", err);
    return { assignments: [], classes: [], teachers: [], currentTeacherName: "উস্তাদ" };
  }
}

/**
 * Fetch assignments specifically for a student (for Parent Portal or Student view)
 */
export async function getStudentAssignments(
  studentId: string,
  classId?: string
): Promise<AssignmentItem[]> {
  const data = await getPortalStudentData(studentId);
  return data?.child ? studentHomework(data.meta.assignments,data.child) : [];
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_ASSIGNMENT_STATUSES = new Set(["ACTIVE", "COMPLETED", "ARCHIVED"]);
const VALID_TARGET_TYPES = new Set(["CLASS", "STUDENT"]);
const SAFE_ASSIGNMENT_URL_RE = /^(?:https?:\/\/|\/)[^\s"'<>]{1,500}$/i;
const MAX_ASSIGNMENT_TITLE_LEN = 200;
const MAX_ASSIGNMENT_DESC_LEN = 4000;
const MAX_ASSIGNMENT_SUBJECT_LEN = 160;
const MAX_ASSIGNMENT_IMAGES = 10;

function sanitizeAssignmentImageUrls(urls: unknown): string[] | null {
  if (urls === undefined || urls === null) return [];
  if (!Array.isArray(urls) || urls.length > MAX_ASSIGNMENT_IMAGES) return null;
  const cleaned: string[] = [];
  for (const item of urls) {
    const str = String(item || "").trim();
    if (!str) continue;
    if (!SAFE_ASSIGNMENT_URL_RE.test(str)) return null;
    cleaned.push(str);
  }
  return cleaned;
}

function canTeacherManageAssignment(
  teacher: NonNullable<Awaited<ReturnType<typeof webTeacher>>>,
  userId: string,
  assignment: Pick<AssignmentItem, "class_id" | "teacher_id">
): boolean {
  const isClassInScope = teacher.scope.classes.some((c: any) => c.id === assignment.class_id);
  if (!isClassInScope) return false;
  const isClassJimmadar = (teacher.scope.inCharge || []).some(
    (ic: any) => ic.id === assignment.class_id
  );
  if (isClassJimmadar) return true;
  const ownerId = String(assignment.teacher_id || "").trim();
  if (!ownerId) return false;
  return ownerId === userId || (teacher.scope.keys || []).includes(ownerId);
}

function canTeacherTeachAssignmentSubject(
  teacher: NonNullable<Awaited<ReturnType<typeof webTeacher>>>,
  classId: string,
  subjectName?: string
): boolean {
  const cleanSub = String(subjectName || "").trim().toLowerCase();
  if (!cleanSub) return true;
  if ((teacher.scope.inCharge || []).some((ic: any) => ic.id === classId)) return true;
  const classAssignments = (teacher.scope.assignments || []).filter(
    (a: any) => a.class_id === classId
  );
  if (classAssignments.length === 0) return true;
  return classAssignments.some((a: any) => {
    const candidate = String(a?.subjects?.name || a?.subject_name || "")
      .trim()
      .toLowerCase();
    return candidate === cleanSub;
  });
}

function isValidIsoDate(val: string): boolean {
  if (!ISO_DATE_RE.test(val)) return false;
  const d = new Date(`${val}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(val);
}

function isAllowedStatusTransition(
  currentStatus: string | undefined,
  nextStatus: string
): boolean {
  if (!VALID_ASSIGNMENT_STATUSES.has(nextStatus)) return false;
  if (currentStatus === "ARCHIVED" && nextStatus === "COMPLETED") return false;
  return true;
}

/**
 * Create or update an assignment (Admin and Teacher action)
 */
export async function saveAssignment(data: {
  id?: string;
  title: string;
  type: AssignmentType;
  target_type: AssignmentTargetType;
  class_id: string;
  class_name: string;
  student_id?: string | null;
  student_name?: string | null;
  student_roll?: string | null;
  subject_name?: string;
  description: string;
  image_urls?: string[];
  assigned_date: string;
  due_date?: string | null;
  teacher_name?: string;
  status?: "ACTIVE" | "COMPLETED" | "ARCHIVED";
  kids_care?: import("@/lib/assignmentTypes").KidsCareDetails;
  // Syllabus Auto-Sync payload
  sync_to_syllabus?: boolean;
  syllabus_id?: string;
  syllabus_topic_id?: string;
  chapter_id?: string;
  selected_topic_ids?: string[];
  page_from?: string;
  page_to?: string;
  progress_type?: "NEW_LESSON" | "REVISION" | "ASSESSMENT";
}) {
  const __authz = await writeGuard("syllabus");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই। লগইন করুন।" };

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const cleanTitle = String(data.title || "").trim();
    const cleanDescription = String(data.description || "").trim();
    const cleanSubjectName = String(data.subject_name || "").trim();
    const cleanClassId = String(data.class_id || "").trim();
    const cleanStudentId = data.student_id ? String(data.student_id).trim() : null;
    const assignedDate = String(data.assigned_date || toDhakaDateString()).trim();
    const dueDate = data.due_date ? String(data.due_date).trim() : null;

    if (!cleanTitle) return { error: "অ্যাসাইনমেন্টের শিরোনাম আবশ্যক।" };
    if (cleanTitle.length > MAX_ASSIGNMENT_TITLE_LEN) {
      return { error: `শিরোনাম সর্বোচ্চ ${MAX_ASSIGNMENT_TITLE_LEN} অক্ষরের মধ্যে হতে হবে।` };
    }
    if (cleanDescription.length > MAX_ASSIGNMENT_DESC_LEN) {
      return { error: `বিবরণ সর্বোচ্চ ${MAX_ASSIGNMENT_DESC_LEN} অক্ষরের মধ্যে হতে হবে।` };
    }
    if (cleanSubjectName.length > MAX_ASSIGNMENT_SUBJECT_LEN) {
      return { error: `বিষয়ের নাম সর্বোচ্চ ${MAX_ASSIGNMENT_SUBJECT_LEN} অক্ষরের মধ্যে হতে হবে।` };
    }
    const safeImageUrls =
      data.image_urls !== undefined ? sanitizeAssignmentImageUrls(data.image_urls) : undefined;
    if (safeImageUrls === null) {
      return { error: "সংযুক্ত ছবির লিংক সঠিক নয় বা সীমা অতিক্রম করেছে।" };
    }
    if (!ASSIGNMENT_TYPE_MAP[data.type]) return { error: "অ্যাসাইনমেন্টের ধরন সঠিক নয়।" };
    if (!VALID_TARGET_TYPES.has(data.target_type)) return { error: "টার্গেট টাইপ সঠিক নয়।" };
    if (!cleanClassId) return { error: "জামাত নির্বাচন আবশ্যক।" };
    if (!isValidIsoDate(assignedDate)) return { error: "তারিখের ফরম্যাট সঠিক নয় (YYYY-MM-DD)।" };
    if (dueDate) {
      if (!isValidIsoDate(dueDate)) return { error: "জমা দেওয়ার তারিখ সঠিক নয় (YYYY-MM-DD)।" };
      if (dueDate < assignedDate) return { error: "জমা দেওয়ার তারিখ নির্ধারিত তারিখের আগে হতে পারবে না।" };
    }
    if (data.status && !VALID_ASSIGNMENT_STATUSES.has(data.status)) {
      return { error: "অ্যাসাইনমেন্টের স্ট্যাটাস সঠিক নয়।" };
    }

    // Tenant FK validation for ALL callers (both admin and teacher)
    const admin = await createAdminClient();
    const { data: classRow } = await admin
      .from("classes")
      .select("id, name")
      .eq("madrasa_id", madrasaId)
      .eq("id", cleanClassId)
      .maybeSingle();
    if (!classRow) {
      return { error: "নির্বাচিত জামাতটি আপনার মাদরাসায় পাওয়া যায়নি।" };
    }

    let resolvedStudentName: string | null = null;
    let resolvedStudentRoll: string | null = null;
    if (data.target_type === "STUDENT") {
      if (!cleanStudentId) {
        return { error: "শিক্ষার্থী নির্বাচন আবশ্যক।" };
      }
      const { data: studentRow } = await admin
        .from("students")
        .select("id, first_name, last_name, roll_number, class_id")
        .eq("madrasa_id", madrasaId)
        .eq("id", cleanStudentId)
        .eq("class_id", cleanClassId)
        .maybeSingle();
      if (!studentRow) {
        return { error: "নির্বাচিত শিক্ষার্থী এই জামাতে পাওয়া যায়নি।" };
      }
      resolvedStudentName = `${studentRow.first_name || ""} ${studentRow.last_name || ""}`.trim() || data.student_name || null;
      resolvedStudentRoll = studentRow.roll_number || data.student_roll || null;
    }

    const { meta, revision: metaRevision } = await getMadrasaMetadataWithRevision(madrasaId, true);
    if (!meta.assignments) {
      meta.assignments = [];
    }

    const teacher = await webTeacher();
    if (teacher) {
      const existingTarget = data.id ? meta.assignments.find((a: any) => a.id === data.id) : null;
      if (
        !teacher.scope.classes.some((c: any) => c.id === cleanClassId) ||
        (data.id && (!existingTarget || !canTeacherManageAssignment(teacher, user.id, existingTarget)))
      ) {
        return { error: "জামাত বা অ্যাসাইনমেন্টটি আপনাকে বরাদ্দ করা নেই।" };
      }
      if (!canTeacherTeachAssignmentSubject(teacher, cleanClassId, cleanSubjectName)) {
        return { error: "এই বিষয়টি আপনার বরাদ্দকৃত বিষয়ের অন্তর্ভুক্ত নয়।" };
      }
      if (
        data.target_type === "STUDENT" &&
        !(await teacherStudents(teacher.i, teacher.scope, [cleanClassId])).some(
          (s: any) => s.id === cleanStudentId
        )
      ) {
        return { error: "শিক্ষার্থী এই জামাতের নয়।" };
      }
    }

    const { data: userData } = await supabase
      .from("users")
      .select("role, full_name")
      .eq("id", user.id)
      .maybeSingle();

    const role = (userData?.role as any) || "TEACHER";
    const authorRole = ["super_admin", "admin", "muhtamim", "naib_muhtamim"].includes(
      String(role).toLowerCase()
    )
      ? "ADMIN"
      : "TEACHER";
    const authorId = teacher?.scope.teacher?.id || user.id;
    // Derive authorName strictly from server identity (never trust client-supplied teacher_name)
    const serverFullName =
      teacher?.i.userRow.full_name ||
      (userData?.full_name && userData.full_name !== "user" ? userData.full_name : "") ||
      __authz.actorName ||
      "";
    const authorName = serverFullName.trim() || "শিক্ষক";

    const typeBangla = ASSIGNMENT_TYPE_MAP[data.type] || "অ্যাসাইনমেন্ট";
    const canonicalClassName = String(classRow.name || data.class_name || "").trim();

    // Topic IDs handling
    const topicIds = data.selected_topic_ids || (data.syllabus_topic_id ? [data.syllabus_topic_id] : []);
    const primaryTopicId = data.syllabus_topic_id || (topicIds.length > 0 ? topicIds[0] : null);

    let savedAssignmentId = data.id || "";
    const wasAlreadySynced = Boolean(
      data.id &&
        meta.assignments.some((a: AssignmentItem) => a.id === data.id && a.is_syllabus_synced)
    );

    if (data.id) {
      const index = meta.assignments.findIndex((a: AssignmentItem) => a.id === data.id);
      if (index === -1) return { error: "অ্যাসাইনমেন্ট পাওয়া যায়নি।" };

      const existing = meta.assignments[index];
      const nextStatus = data.status || existing.status || "ACTIVE";
      if (!isAllowedStatusTransition(existing.status, nextStatus)) {
        return { error: "অ্যাসাইনমেন্টের এই স্ট্যাটাস পরিবর্তন অনুমোদিত নয়।" };
      }

      meta.assignments[index] = {
        ...existing,
        title: cleanTitle,
        type: data.type,
        type_bangla: typeBangla,
        target_type: data.target_type,
        class_id: cleanClassId,
        class_name: canonicalClassName,
        student_id: data.target_type === "STUDENT" ? cleanStudentId : null,
        student_name: data.target_type === "STUDENT" ? resolvedStudentName : null,
        student_roll: data.target_type === "STUDENT" ? resolvedStudentRoll : null,
        subject_name: cleanSubjectName || existing.subject_name || "",
        description: cleanDescription,
        image_urls: safeImageUrls !== undefined ? safeImageUrls : existing.image_urls || [],
        assigned_date: assignedDate,
        due_date: dueDate,
        teacher_name: authorName,
        status: nextStatus,
        syllabus_id: data.syllabus_id || existing.syllabus_id || null,
        syllabus_topic_id: primaryTopicId || existing.syllabus_topic_id || null,
        syllabus_topic_ids: topicIds.length > 0 ? topicIds : existing.syllabus_topic_ids || null,
        page_from: data.page_from || existing.page_from,
        page_to: data.page_to || existing.page_to,
        kids_care: data.kids_care !== undefined ? data.kids_care : existing.kids_care,
        updated_at: new Date().toISOString(),
      };
    } else {
      savedAssignmentId = `asg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
      const newAssignment: AssignmentItem = {
        id: savedAssignmentId,
        madrasa_id: madrasaId,
        title: cleanTitle,
        type: data.type,
        type_bangla: typeBangla,
        target_type: data.target_type,
        class_id: cleanClassId,
        class_name: canonicalClassName,
        student_id: data.target_type === "STUDENT" ? cleanStudentId : null,
        student_name: data.target_type === "STUDENT" ? resolvedStudentName : null,
        student_roll: data.target_type === "STUDENT" ? resolvedStudentRoll : null,
        subject_name: cleanSubjectName,
        description: cleanDescription,
        image_urls: safeImageUrls || [],
        assigned_date: assignedDate,
        due_date: dueDate,
        teacher_id: authorId,
        teacher_name: authorName,
        created_by_role: authorRole,
        created_at: new Date().toISOString(),
        status: "ACTIVE",
        syllabus_id: data.syllabus_id || null,
        syllabus_book_name: null,
        syllabus_topic_id: primaryTopicId,
        syllabus_topic_ids: topicIds.length > 0 ? topicIds : null,
        is_syllabus_synced: false,
        page_from: data.page_from || null,
        page_to: data.page_to || null,
        kids_care: data.kids_care || undefined,
      };

      meta.assignments.unshift(newAssignment);

      // Trigger automatic system notification for bell icon
      if (!meta.system_notifications) meta.system_notifications = [];
      const notifTitle = `${typeBangla}: ${cleanTitle}`;
      const notifDesc = `${canonicalClassName} ${data.target_type === "STUDENT" && resolvedStudentName ? `(${resolvedStudentName})` : "সকল শিক্ষার্থী"} • শিক্ষক: ${authorName}`;
      meta.system_notifications.unshift({
        id: `sys-asg-${Date.now()}`,
        category: "ACADEMIC",
        title: notifTitle,
        description: notifDesc,
        timestamp: new Date().toISOString(),
        link: "/dashboard/assignments",
        status: "PENDING",
        severity: "INFO",
        sourceModule: "দৈনিক অ্যাসাইনমেন্ট",
        senderName: authorName,
      });
      if (meta.system_notifications.length > 80) {
        meta.system_notifications = meta.system_notifications.slice(0, 80);
      }
    }

    // Persist assignment metadata BEFORE syllabus auto-sync so failed saves never create orphan daily classes
    const saved = await saveMadrasaMetadata(madrasaId, meta, { expectedRevision: metaRevision });
    if (!saved) {
      return {
        error: "অন্য কোনো পরিবর্তনের সাথে সংঘর্ষ হয়েছে বা ডাটা সংরক্ষণ ব্যর্থ হয়েছে। অনুগ্রহ করে রিফ্রেশ করে আবার চেষ্টা করুন।",
      };
    }

    await __authz.logAudit({
      action: data.id ? "ASSIGNMENT_UPDATED" : "ASSIGNMENT_CREATED",
      module: "syllabus",
      entityType: "assignment",
      entityId: savedAssignmentId,
      entityLabel: cleanTitle,
      summary: data.id
        ? `অ্যাসাইনমেন্ট আপডেট করা হয়েছে (${canonicalClassName})।`
        : `নতুন অ্যাসাইনমেন্ট তৈরি করা হয়েছে (${canonicalClassName})।`,
      metadata: {
        class_id: cleanClassId,
        target_type: data.target_type,
        subject_name: cleanSubjectName || null,
      },
    }).catch((err) => {
      console.error("[AUDIT_FAIL][assignments]", err);
    });

    // Syllabus auto-sync processing (post-save)
    let syllabusSynced = wasAlreadySynced;
    if (data.sync_to_syllabus) {
      try {
        const syllabuses = await getMadrasaSyllabuses(madrasaId);
        const targetSyllabus = data.syllabus_id
          ? syllabuses.find((s) => s.id === data.syllabus_id && s.class_id === cleanClassId)
          : syllabuses.find(
              (s) =>
                s.class_id === cleanClassId &&
                ((s.book_name &&
                  data.subject_name &&
                  s.book_name.trim().toLowerCase() === data.subject_name.trim().toLowerCase()) ||
                  (s.subject_name &&
                    data.subject_name &&
                    s.subject_name.trim().toLowerCase() === data.subject_name.trim().toLowerCase()))
            );

        if (targetSyllabus) {
          const existingAssignments: AssignmentItem[] = meta.assignments || [];
          const alreadySynced =
            wasAlreadySynced ||
            existingAssignments.some((a) => {
              if (a.id === savedAssignmentId || !a.is_syllabus_synced) return false;
              if (a.class_id !== cleanClassId) return false;
              if (a.assigned_date !== assignedDate) return false;
              if (a.syllabus_id && a.syllabus_id === targetSyllabus.id) {
                if (
                  primaryTopicId &&
                  (a.syllabus_topic_id === primaryTopicId ||
                    a.syllabus_topic_ids?.includes(primaryTopicId))
                ) {
                  return true;
                }
              }
              return false;
            });

          if (alreadySynced) {
            syllabusSynced = true;
          } else {
            const classType =
              data.progress_type ||
              (data.type === "EXAM_REVISION" ? "REVISION" : "NEW_LESSON");

            const syncRes = await recordDailyClassAction({
              syllabus_id: targetSyllabus.id,
              date: assignedDate,
              class_id: cleanClassId,
              class_name: canonicalClassName,
              subject_id: targetSyllabus.subject_id || "",
              subject_name:
                targetSyllabus.book_name || targetSyllabus.subject_name || data.subject_name || "",
              teacher_id: authorId,
              teacher_name: authorName,
              class_type: classType,
              chapter_id: data.chapter_id,
              new_topic_ids: classType !== "REVISION" ? topicIds : [],
              new_topic_progress: topicIds.reduce((acc: any, id: string) => {
                acc[id] = 100;
                return acc;
              }, {}),
              revision_topic_ids: classType === "REVISION" ? topicIds : [],
              page_from: data.page_from,
              page_to: data.page_to,
              notes: `[অ্যাসাইনমেন্ট হতে সিঙ্ক] ${cleanTitle}${data.description ? `: ${data.description}` : ""}`,
              source: "assignment",
            });

            if (syncRes && syncRes.success) {
              syllabusSynced = true;
              const { meta: freshMeta, revision: freshRev } = await getMadrasaMetadataWithRevision(
                madrasaId,
                true
              );
              const idx = (freshMeta.assignments || []).findIndex(
                (a: AssignmentItem) => a.id === savedAssignmentId
              );
              if (idx !== -1) {
                freshMeta.assignments[idx] = {
                  ...freshMeta.assignments[idx],
                  syllabus_id: targetSyllabus.id,
                  syllabus_book_name: targetSyllabus.book_name || targetSyllabus.subject_name,
                  is_syllabus_synced: true,
                };
                await saveMadrasaMetadata(madrasaId, freshMeta, { expectedRevision: freshRev });
              }
            }
          }
        }
      } catch (syncErr) {
        console.warn("Auto-sync to syllabus warning:", syncErr);
      }
    }

    revalidatePath("/dashboard/assignments");
    revalidatePath("/teacher-portal/assignments");
    revalidatePath("/portal/assignments");
    revalidatePath("/portal");
    revalidatePath("/dashboard/academic/syllabus");
    revalidatePath("/teacher-portal/syllabus");

    return {
      success: true,
      syllabus_synced: syllabusSynced,
      message: syllabusSynced
        ? "পড়া সফলভাবে পাঠানো হয়েছে এবং সিলেবাস প্রোগ্রেস সিঙ্ক হয়েছে!"
        : "পড়া সফলভাবে সংরক্ষিত হয়েছে।",
    };
  } catch (err: any) {
    console.error("saveAssignment error:", err);
    return { error: err.message || "অ্যাসাইনমেন্ট সংরক্ষণে সমস্যা হয়েছে।" };
  }
}

/**
 * Delete an assignment
 */
export async function deleteAssignment(id: string) {
  const __authz = await writeGuard("syllabus");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const { meta, revision: metaRevision } = await getMadrasaMetadataWithRevision(madrasaId, true);
    const list: AssignmentItem[] = Array.isArray(meta.assignments) ? meta.assignments : [];
    const target = list.find((a) => a.id === id);
    if (!target) {
      return { error: "অ্যাসাইনমেন্টটি পাওয়া যায়নি।" };
    }

    const teacher = await webTeacher();
    if (teacher && !canTeacherManageAssignment(teacher, user.id, target)) {
      return { error: "অনুমতি নেই।" };
    }

    meta.assignments = list.filter((item) => item.id !== id);
    const saved = await saveMadrasaMetadata(madrasaId, meta, { expectedRevision: metaRevision });
    if (!saved) {
      return {
        error: "অন্য কোনো পরিবর্তনের সাথে সংঘর্ষ হয়েছে বা অ্যাসাইনমেন্ট মুছে ফেলা সংরক্ষণ করতে সমস্যা হয়েছে।",
      };
    }

    await __authz.logAudit({
      action: "ASSIGNMENT_DELETED",
      module: "syllabus",
      entityType: "assignment",
      entityId: id,
      entityLabel: target.title,
      summary: `অ্যাসাইনমেন্ট মুছে ফেলা হয়েছে (${target.class_name || target.class_id})।`,
      metadata: { class_id: target.class_id, teacher_id: target.teacher_id },
      severity: "WARNING",
    }).catch((err) => {
      console.error("[AUDIT_FAIL][assignments]", err);
    });

    revalidatePath("/dashboard/assignments");
    revalidatePath("/teacher-portal/assignments");
    revalidatePath("/portal/assignments");
    revalidatePath("/portal");

    return { success: true };
  } catch {
    return { error: "ডিলিট করতে সমস্যা হয়েছে।" };
  }
}

/**
 * Update assignment status (e.g. COMPLETED or ARCHIVED)
 */
export async function updateAssignmentStatus(
  id: string,
  status: "ACTIVE" | "COMPLETED" | "ARCHIVED"
) {
  const __authz = await writeGuard("syllabus");
  if (!__authz.allowed) return __authz.fallback;

  try {
    if (!VALID_ASSIGNMENT_STATUSES.has(status)) {
      return { error: "অ্যাসাইনমেন্টের স্ট্যাটাস সঠিক নয়।" };
    }

    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const { meta, revision: metaRevision } = await getMadrasaMetadataWithRevision(madrasaId, true);
    const list: AssignmentItem[] = Array.isArray(meta.assignments) ? meta.assignments : [];

    const index = list.findIndex((item) => item.id === id);
    if (index === -1) {
      return { error: "অ্যাসাইনমেন্টটি পাওয়া যায়নি।" };
    }

    const teacher = await webTeacher();
    if (teacher && !canTeacherManageAssignment(teacher, user.id, list[index])) {
      return { error: "অনুমতি নেই।" };
    }

    if (!isAllowedStatusTransition(list[index].status, status)) {
      return { error: "অ্যাসাইনমেন্টের এই স্ট্যাটাস পরিবর্তন অনুমোদিত নয়।" };
    }

    const previousStatus = list[index].status;
    list[index].status = status;
    list[index].updated_at = new Date().toISOString();
    meta.assignments = list;
    const saved = await saveMadrasaMetadata(madrasaId, meta, { expectedRevision: metaRevision });
    if (!saved) {
      return {
        error: "অন্য কোনো পরিবর্তনের সাথে সংঘর্ষ হয়েছে বা স্ট্যাটাস সংরক্ষণ করতে সমস্যা হয়েছে।",
      };
    }

    await __authz.logAudit({
      action: "ASSIGNMENT_STATUS_UPDATED",
      module: "syllabus",
      entityType: "assignment",
      entityId: id,
      entityLabel: list[index].title,
      summary: `অ্যাসাইনমেন্ট স্ট্যাটাস ${previousStatus || "ACTIVE"} থেকে ${status}-এ পরিবর্তন করা হয়েছে।`,
      metadata: { class_id: list[index].class_id, previous_status: previousStatus, status },
    }).catch((err) => {
      console.error("[AUDIT_FAIL][assignments]", err);
    });

    revalidatePath("/dashboard/assignments");
    revalidatePath("/teacher-portal/assignments");
    revalidatePath("/portal/assignments");
    revalidatePath("/portal");

    return { success: true };
  } catch {
    return { error: "স্ট্যাটাস পরিবর্তন ব্যর্থ হয়েছে।" };
  }
}
