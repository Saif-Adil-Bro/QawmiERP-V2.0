"use server";

import { MODULE_POLICIES, PORTAL_ROLES, writeGuard } from "@/lib/action-authorization";
import { webTeacher } from "@/lib/portal/identity";
import { toDhakaDateString } from "@/lib/date-utils";
import { createClient, createAdminClient, getAuthUser, getWebAppSession } from "@/lib/supabase/server";
import { requirePermission } from "@/lib/permissions-server";
import { revalidatePath } from "next/cache";
import { logAuditEvent } from "@/lib/audit-log";
import { applyActiveFilter, softDeleteRows } from "@/lib/soft-delete";
import { getAuthMadrasaId, getStudents } from "./students";
import {
  deriveCommonSessionNote,
  deriveCommonSessionPageRange,
  normalizeKitabBookTitle,
} from "@/lib/syllabus";
import {
  syncKitabSessionToSyllabusAction,
  reconcileDeletedKitabSessionAction,
  type KitabSyllabusSyncResult,
} from "./syllabus";
import {
  filterKitabStudents,
  getKitabIncludeHifz,
} from "@/lib/module-scope";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_KITAB_NAME_LEN = 120;
const MAX_KITAB_PAGE_LEN = 40;
const MAX_KITAB_NOTES_LEN = 1000;
const VALID_KITAB_RATINGS = new Set([
  "Excellent",
  "Good",
  "Average",
  "Poor",
  "চমৎকার",
  "ভালো",
  "মোটামুটি",
  "খারাপ",
  "উন্নতি প্রয়োজন",
  "উন্নতি প্রয়োজন",
]);

function isValidIsoDate(val: string): boolean {
  if (!ISO_DATE_RE.test(val)) return false;
  const d = new Date(`${val}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(val);
}

function validateKitabFields(params: {
  kitabName: string;
  pageFrom: string | null;
  pageTo: string | null;
  notes: string | null;
  performance?: string | null;
}): string | null {
  if (!params.kitabName || params.kitabName.length > MAX_KITAB_NAME_LEN) {
    return `কিতাবের নাম ১ থেকে ${MAX_KITAB_NAME_LEN} অক্ষরের মধ্যে হতে হবে।`;
  }
  const f = String(params.pageFrom || "").trim();
  const t = String(params.pageTo || "").trim();
  if (f.length > MAX_KITAB_PAGE_LEN || t.length > MAX_KITAB_PAGE_LEN) {
    return `পৃষ্ঠা নম্বর সর্বোচ্চ ${MAX_KITAB_PAGE_LEN} অক্ষরের মধ্যে হতে হবে।`;
  }
  if (f && t && /^-?\d+$/.test(f) && /^-?\d+$/.test(t)) {
    const fn = Number(f);
    const tn = Number(t);
    if (fn < 0 || tn < 0) return "পৃষ্ঠা নম্বর ঋণাত্মক হতে পারবে না।";
    if (fn > tn) return "শুরুর পৃষ্ঠা শেষের পৃষ্ঠার চেয়ে বড় হতে পারবে না।";
  }
  if (params.notes && params.notes.length > MAX_KITAB_NOTES_LEN) {
    return `মন্তব্য সর্বোচ্চ ${MAX_KITAB_NOTES_LEN} অক্ষরের মধ্যে হতে হবে।`;
  }
  if (params.performance && !VALID_KITAB_RATINGS.has(params.performance)) {
    return "মূল্যায়ন রেটিং সঠিক নয়।";
  }
  return null;
}

async function resolveStudentClassInfo(
  admin: any,
  madrasaId: string,
  studentId: string
): Promise<{ class_id: string; class_name: string } | null> {
  if (!madrasaId || !studentId) return null;
  try {
    const { data } = await admin
      .from("students")
      .select("id, class_id, class_name, classes(name)")
      .eq("madrasa_id", madrasaId)
      .eq("id", studentId)
      .maybeSingle();
    if (!data?.class_id) return null;
    const relClass = Array.isArray(data.classes) ? data.classes[0] : data.classes;
    return {
      class_id: String(data.class_id),
      class_name: String(data.class_name || relClass?.name || ""),
    };
  } catch {
    return null;
  }
}

async function fetchClassKitabSessionLogs(
  admin: any,
  madrasaId: string,
  classId: string,
  logDate: string,
  kitabName: string
): Promise<
  Array<{
    id?: string;
    kitab_name: string;
    page_from: string | null;
    page_to: string | null;
    notes: string | null;
  }>
> {
  const normBook = normalizeKitabBookTitle(kitabName);
  if (!madrasaId || !classId || !logDate || !normBook) return [];
  try {
    const { data: classStudents } = await admin
      .from("students")
      .select("id")
      .eq("madrasa_id", madrasaId)
      .eq("class_id", classId);
    const studentIds = (classStudents || []).map((s: any) => s.id).filter(Boolean);
    if (studentIds.length === 0) return [];

    // Deliberately excludes performance_rating so per-student ratings never enter syllabus
    const { data: logs } = await applyActiveFilter(
      admin
        .from("kitab_logs")
        .select("id, kitab_name, page_from, page_to, notes")
        .eq("madrasa_id", madrasaId)
        .eq("log_date", logDate)
        .in("student_id", studentIds),
    );

    return (logs || []).filter(
      (l: any) => normalizeKitabBookTitle(l?.kitab_name) === normBook
    );
  } catch {
    return [];
  }
}

async function syncDashboardKitabSession(params: {
  madrasaId: string;
  studentId: string;
  logDate: string;
  kitabName: string;
  fallbackRow: {
    id?: string;
    kitab_name: string;
    page_from: string | null;
    page_to: string | null;
    notes: string | null;
  };
}): Promise<KitabSyllabusSyncResult | null> {
  try {
    const admin = await createAdminClient();
    const classInfo = await resolveStudentClassInfo(
      admin,
      params.madrasaId,
      params.studentId
    );
    if (!classInfo) return null;

    const classLogs = await fetchClassKitabSessionLogs(
      admin,
      params.madrasaId,
      classInfo.class_id,
      params.logDate,
      params.kitabName
    );
    const sessionRows = classLogs.length > 0 ? classLogs : [params.fallbackRow];
    const commonRange = deriveCommonSessionPageRange(sessionRows);
    const commonNote = deriveCommonSessionNote(sessionRows);
    const logIds = sessionRows.map((l) => l.id || "").filter(Boolean);

    return await syncKitabSessionToSyllabusAction({
      class_id: classInfo.class_id,
      class_name: classInfo.class_name,
      kitab_name: params.kitabName.trim(),
      date: params.logDate,
      page_from: commonRange.page_from,
      page_to: commonRange.page_to,
      notes: commonNote,
      kitab_log_ids: logIds,
    });
  } catch (err) {
    console.warn("Dashboard kitab -> syllabus sync warning:", err);
    return null;
  }
}

export async function getKitabStudents(explicitMadrasaId?: string) {
  try {
    const verified = await getWebAppSession();
    if (!verified || !verified.session?.madrasa_id) return [];

    const madrasaId = String(verified.session.madrasa_id);
    if (explicitMadrasaId && explicitMadrasaId !== madrasaId) return [];

    const policy = MODULE_POLICIES.kitabRead;
    const perm = await requirePermission({
      userId: verified.user.id,
      madrasaId,
      permissions: policy.permissions,
      roles: policy.roles,
      denyRoles: PORTAL_ROLES,
    });
    if (!perm?.allowed) return [];

    const allStudents = await getStudents();
    if (!allStudents || allStudents.length === 0) {
      return [];
    }

    const includeHifz = await getKitabIncludeHifz(madrasaId).catch(() => false);

    return filterKitabStudents(allStudents, includeHifz);
  } catch (err) {
    console.error("Error in getKitabStudents:", err);
    return [];
  }
}

export async function getKitabLogs(studentId: string, limit = 10) {
  const authz = await writeGuard("kitabRead");
  if (!authz.allowed || !authz.madrasaId) return [];

  const sid = String(studentId || "").trim();
  if (!sid) return [];

  const safeLimit = Math.min(Math.max(1, Math.trunc(Number(limit) || 10)), 200);
  const supabase = await createClient();

  const studentInfo = await resolveStudentClassInfo(supabase, authz.madrasaId, sid);
  if (!studentInfo) return [];

  const teacher = await webTeacher();
  if (teacher && !teacher.scope.classes.some((c: any) => String(c.id) === studentInfo.class_id)) {
    return [];
  }

  const { data, error } = await supabase
    .from("kitab_logs")
    .select(`
      id, madrasa_id, student_id, teacher_id, log_date, kitab_name, page_from, page_to, performance_rating, notes, created_at,
      teachers (first_name, last_name)
    `)
    .eq("madrasa_id", authz.madrasaId)
    .eq("student_id", sid)
    .order("log_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(safeLimit);

  if (error) {
    throw new Error(error.message || "কিতাব লগ লোড করা যায়নি।");
  }
  return data || [];
}

export async function createKitabLog(prevState: any, formData: FormData) {
  const __authz = await writeGuard("kitab");
  if (!__authz.allowed) return __authz.fallback;

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "Unauthorized" };

  const finalMadrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
  if (!finalMadrasaId) return { error: "Madrasa not found" };

  const studentId = String(formData.get("student_id") || "").trim();
  const logDate = String(formData.get("log_date") || "").trim();
  const kitabName = String(formData.get("kitab_name") || "").trim();
  const pageFrom = String(formData.get("page_from") || "").trim();
  const pageTo = String(formData.get("page_to") || "").trim();
  const performance = String(formData.get("performance_rating") || "").trim();
  const notes = String(formData.get("notes") || "").trim();

  if (!studentId || !logDate || !kitabName) {
    return { error: "শিক্ষার্থী, তারিখ এবং কিতাবের নাম আবশ্যক।" };
  }
  if (!isValidIsoDate(logDate)) {
    return { error: "তারিখের ফরম্যাট সঠিক নয় (YYYY-MM-DD)।" };
  }
  if (logDate > toDhakaDateString()) {
    return { error: "ভবিষ্যতের তারিখে কিতাব লগ এন্ট্রি করা যাবে না।" };
  }
  const fieldErr = validateKitabFields({
    kitabName,
    pageFrom,
    pageTo,
    notes,
    performance,
  });
  if (fieldErr) return { error: fieldErr };

  const admin = await createAdminClient();
  const studentInfo = await resolveStudentClassInfo(admin, finalMadrasaId, studentId);
  if (!studentInfo) {
    return { error: "শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।" };
  }

  const teacher = await webTeacher();
  if (teacher && !teacher.scope.classes.some((c: any) => String(c.id) === studentInfo.class_id)) {
    return { error: "এই জামাতের কিতাব লগ এন্ট্রি করার অনুমতি আপনার নেই।" };
  }

  // Prevent duplicate entry for same (student_id, log_date, normalized kitab_name)
  const { data: sameDayLogs } = await admin
    .from("kitab_logs")
    .select("id, kitab_name")
    .eq("madrasa_id", finalMadrasaId)
    .eq("student_id", studentId)
    .eq("log_date", logDate);
  const normBook = normalizeKitabBookTitle(kitabName);
  if (
    Array.isArray(sameDayLogs) &&
    sameDayLogs.some((r: any) => normalizeKitabBookTitle(r?.kitab_name) === normBook)
  ) {
    return { error: "একই শিক্ষার্থী, তারিখ ও কিতাবের লগ ইতিমধ্যে সংরক্ষিত আছে।" };
  }

  const insertRow: Record<string, any> = {
    madrasa_id: finalMadrasaId,
    student_id: studentId,
    log_date: logDate,
    kitab_name: kitabName,
    page_from: pageFrom || null,
    page_to: pageTo || null,
    performance_rating: performance || null,
    notes: notes || null,
  };
  if (teacher?.scope.teacher?.id) {
    insertRow.teacher_id = teacher.scope.teacher.id;
  }

  let insertedId: string | undefined;
  const { data: insertedData, error } = await supabase
    .from("kitab_logs")
    .insert(insertRow)
    .select("id")
    .maybeSingle();
  insertedId = insertedData?.id;

  if (error) {
    try {
      const { data: adminData, error: adminErr } = await admin
        .from("kitab_logs")
        .insert(insertRow)
        .select("id")
        .maybeSingle();
      if (adminErr) {
        console.error("Admin client insert failed for kitab log:", adminErr);
        return { error: adminErr.message };
      }
      insertedId = adminData?.id;
    } catch {
      console.error("Error creating kitab log:", error);
      return { error: error.message };
    }
  }

  const syllabusSync = await syncDashboardKitabSession({
    madrasaId: finalMadrasaId,
    studentId,
    logDate,
    kitabName,
    fallbackRow: {
      id: insertedId,
      kitab_name: kitabName,
      page_from: pageFrom || null,
      page_to: pageTo || null,
      notes: notes || null,
    },
  });

  await Promise.resolve(
    logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: user.id,
      actorEmail: user.email || null,
      module: "academic",
      action: "KITAB_LOG_CREATED",
      entityType: "kitab_log",
      entityId: insertedId || studentId,
      entityLabel: kitabName,
      summary: `শিক্ষার্থীর কিতাব লগ সংরক্ষিত হয়েছে (${logDate}: ${kitabName})`,
      newValue: {
        student_id: studentId,
        log_date: logDate,
        kitab_name: kitabName,
        performance_rating: performance || null,
      },
      severity: "INFO",
    })
  ).catch(() => {});

  revalidatePath("/dashboard/kitab");
  revalidatePath("/teacher-portal/kitab");
  revalidatePath("/portal/academic");
  revalidatePath("/dashboard/academic/syllabus");
  revalidatePath("/teacher-portal/syllabus");
  return {
    success: true,
    syllabusSync,
    syllabusNotice: syllabusSync?.notice || null,
  };
}

export async function getAllRecentKitabLogs(limit = 100) {
  const authz = await writeGuard("kitabRead");
  if (!authz.allowed || !authz.madrasaId) return [];

  const safeLimit = Math.min(Math.max(1, Math.trunc(Number(limit) || 100)), 200);
  const supabase = await createClient();

  const teacher = await webTeacher();
  let allowedStudentIds: string[] | null = null;
  if (teacher) {
    const classIds = teacher.scope.classes.map((c: any) => c.id).filter(Boolean);
    if (classIds.length === 0) return [];
    const { data: classStudents } = await supabase
      .from("students")
      .select("id")
      .eq("madrasa_id", authz.madrasaId)
      .in("class_id", classIds);
    allowedStudentIds = (classStudents || []).map((s: any) => s.id).filter(Boolean);
    if (allowedStudentIds.length === 0) return [];
  }

  let query = supabase
    .from("kitab_logs")
    .select(`
      id, madrasa_id, student_id, teacher_id, log_date, kitab_name, page_from, page_to, performance_rating, notes, created_at,
      students (id, first_name, last_name, roll_number, class_id, class_name)
    `)
    .eq("madrasa_id", authz.madrasaId);

  if (allowedStudentIds) {
    query = query.in("student_id", allowedStudentIds);
  }

  const { data, error } = await query
    .order("log_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(safeLimit);

  if (error) {
    throw new Error(error.message || "কিতাব লগ তালিকা লোড করা যায়নি।");
  }
  return data || [];
}

export async function updateKitabLog(prevState: any, formData: FormData) {
  const __authz = await writeGuard("kitab");
  if (!__authz.allowed) return __authz.fallback;

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "Unauthorized" };

  const finalMadrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
  if (!finalMadrasaId) return { error: "Madrasa not found" };

  const logId = String(formData.get("log_id") || "").trim();
  const logDate = String(formData.get("log_date") || "").trim();
  const kitabName = String(formData.get("kitab_name") || "").trim();
  const pageFrom = String(formData.get("page_from") || "").trim();
  const pageTo = String(formData.get("page_to") || "").trim();
  const performance = String(formData.get("performance_rating") || "").trim();
  const notes = String(formData.get("notes") || "").trim();

  if (!logId || !logDate || !kitabName) {
    return { error: "তারিখ এবং কিতাবের নাম আবশ্যক।" };
  }
  if (!isValidIsoDate(logDate)) {
    return { error: "তারিখের ফরম্যাট সঠিক নয় (YYYY-MM-DD)।" };
  }
  if (logDate > toDhakaDateString()) {
    return { error: "ভবিষ্যতের তারিখে কিতাব লগ এন্ট্রি করা যাবে না।" };
  }
  const fieldErr = validateKitabFields({
    kitabName,
    pageFrom,
    pageTo,
    notes,
    performance,
  });
  if (fieldErr) return { error: fieldErr };

  const admin = await createAdminClient();
  const { data: existingLog, error: existingErr } = await admin
    .from("kitab_logs")
    .select("id, madrasa_id, student_id, log_date, kitab_name")
    .eq("id", logId)
    .eq("madrasa_id", finalMadrasaId)
    .maybeSingle();

  if (existingErr) return { error: existingErr.message };
  if (!existingLog) return { error: "কিতাব লগটি পাওয়া যায়নি।" };

  const targetStudentId = String(existingLog.student_id || "");
  if (targetStudentId) {
    const teacher = await webTeacher();
    if (teacher) {
      const studentInfo = await resolveStudentClassInfo(admin, finalMadrasaId, targetStudentId);
      if (!studentInfo || !teacher.scope.classes.some((c: any) => String(c.id) === studentInfo.class_id)) {
        return { error: "এই জামাতের কিতাব লগ পরিবর্তনের অনুমতি আপনার নেই।" };
      }
    }

    // Duplicate check (excluding current logId)
    const { data: sameDayLogs } = await admin
      .from("kitab_logs")
      .select("id, kitab_name")
      .eq("madrasa_id", finalMadrasaId)
      .eq("student_id", targetStudentId)
      .eq("log_date", logDate);
    const normBook = normalizeKitabBookTitle(kitabName);
    if (
      Array.isArray(sameDayLogs) &&
      sameDayLogs.some(
        (r: any) => String(r.id) !== logId && normalizeKitabBookTitle(r?.kitab_name) === normBook
      )
    ) {
      return { error: "একই শিক্ষার্থী, তারিখ ও কিতাবের লগ ইতিমধ্যে সংরক্ষিত আছে।" };
    }
  }

  const updatePayload = {
    log_date: logDate,
    kitab_name: kitabName,
    page_from: pageFrom || null,
    page_to: pageTo || null,
    performance_rating: performance || null,
    notes: notes || null,
  };

  const { error } = await supabase
    .from("kitab_logs")
    .update(updatePayload)
    .eq("id", logId)
    .eq("madrasa_id", finalMadrasaId);

  if (error) {
    try {
      const { error: adminErr } = await admin
        .from("kitab_logs")
        .update(updatePayload)
        .eq("id", logId)
        .eq("madrasa_id", finalMadrasaId);
      if (adminErr) {
        return { error: adminErr.message };
      }
    } catch {
      return { error: error.message };
    }
  }

  let syllabusSync: KitabSyllabusSyncResult | null = null;
  if (targetStudentId) {
    syllabusSync = await syncDashboardKitabSession({
      madrasaId: finalMadrasaId,
      studentId: targetStudentId,
      logDate,
      kitabName,
      fallbackRow: {
        id: logId,
        kitab_name: kitabName,
        page_from: pageFrom || null,
        page_to: pageTo || null,
        notes: notes || null,
      },
    });

    // If the session key (date or kitab name) changed, reconcile the old session
    if (
      existingLog.log_date &&
      existingLog.kitab_name &&
      (existingLog.log_date !== logDate ||
        normalizeKitabBookTitle(existingLog.kitab_name) !== normalizeKitabBookTitle(kitabName))
    ) {
      try {
        const classInfo = await resolveStudentClassInfo(admin, finalMadrasaId, targetStudentId);
        if (classInfo) {
          const remainingOld = await fetchClassKitabSessionLogs(
            admin,
            finalMadrasaId,
            classInfo.class_id,
            existingLog.log_date,
            existingLog.kitab_name
          );
          await reconcileDeletedKitabSessionAction({
            class_id: classInfo.class_id,
            class_name: classInfo.class_name,
            kitab_name: existingLog.kitab_name,
            date: existingLog.log_date,
            remaining_logs: remainingOld,
          });
        }
      } catch (reconcileErr) {
        console.warn("Reconcile old kitab session warning:", reconcileErr);
      }
    }
  }

  await Promise.resolve(
    logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: user.id,
      actorEmail: user.email || null,
      module: "academic",
      action: "KITAB_LOG_UPDATED",
      entityType: "kitab_log",
      entityId: logId,
      entityLabel: kitabName,
      summary: `কিতাব লগ হালনাগাদ হয়েছে (${logDate}: ${kitabName})`,
      oldValue: {
        log_date: existingLog.log_date,
        kitab_name: existingLog.kitab_name,
      },
      newValue: {
        log_date: logDate,
        kitab_name: kitabName,
        performance_rating: performance || null,
      },
      severity: "INFO",
    })
  ).catch(() => {});

  revalidatePath("/dashboard/kitab");
  revalidatePath("/teacher-portal/kitab");
  revalidatePath("/portal/academic");
  revalidatePath("/dashboard/academic/syllabus");
  revalidatePath("/teacher-portal/syllabus");
  return {
    success: true,
    syllabusSync,
    syllabusNotice: syllabusSync?.notice || null,
  };
}

export async function deleteKitabLog(logId: string, studentId?: string) {
  const __authz = await writeGuard("kitabDelete");
  if (!__authz.allowed) return __authz.fallback;

  const finalMadrasaId = __authz.madrasaId;
  if (!finalMadrasaId) return { error: "Madrasa not found" };

  const cleanLogId = String(logId || "").trim();
  if (!cleanLogId) return { error: "কিতাব লগ আইডি পাওয়া যায়নি।" };

  const supabase = await createClient();
  const admin = await createAdminClient();

  const { data: deletedRow, error: fetchErr } = await admin
    .from("kitab_logs")
    .select("id, madrasa_id, student_id, log_date, kitab_name")
    .eq("id", cleanLogId)
    .eq("madrasa_id", finalMadrasaId)
    .maybeSingle();

  if (fetchErr) return { error: fetchErr.message };
  if (!deletedRow) return { error: "কিতাব লগটি পাওয়া যায়নি।" };

  const targetStudentId = String(deletedRow.student_id || studentId || "");
  if (targetStudentId) {
    const teacher = await webTeacher();
    if (teacher) {
      const studentInfo = await resolveStudentClassInfo(admin, finalMadrasaId, targetStudentId);
      if (!studentInfo || !teacher.scope.classes.some((c: any) => String(c.id) === studentInfo.class_id)) {
        return { error: "এই জামাতের কিতাব লগ মুছে ফেলার অনুমতি আপনার নেই।" };
      }
    }
  }

  const { error } = await softDeleteRows(supabase, "kitab_logs", (q) =>
    q.eq("id", cleanLogId).eq("madrasa_id", finalMadrasaId),
  );

  if (error) {
    try {
      const { error: adminErr } = await softDeleteRows(admin, "kitab_logs", (q) =>
        q.eq("id", cleanLogId).eq("madrasa_id", finalMadrasaId),
      );
      if (adminErr) {
        return { error: adminErr.message };
      }
    } catch {
      return { error: error.message };
    }
  }

  let syllabusSync: KitabSyllabusSyncResult | null = null;
  if (targetStudentId && deletedRow.log_date && deletedRow.kitab_name) {
    try {
      const classInfo = await resolveStudentClassInfo(admin, finalMadrasaId, targetStudentId);
      if (classInfo) {
        const remainingLogs = await fetchClassKitabSessionLogs(
          admin,
          finalMadrasaId,
          classInfo.class_id,
          deletedRow.log_date,
          deletedRow.kitab_name
        );
        syllabusSync = await reconcileDeletedKitabSessionAction({
          class_id: classInfo.class_id,
          class_name: classInfo.class_name,
          kitab_name: deletedRow.kitab_name,
          date: deletedRow.log_date,
          remaining_logs: remainingLogs,
        });
      }
    } catch (reconcileErr) {
      console.warn("Reconcile deleted kitab session warning:", reconcileErr);
    }
  }

  await Promise.resolve(
    logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: __authz.userId || null,
      actorEmail: __authz.actorEmail || null,
      module: "academic",
      action: "KITAB_LOG_DELETED",
      entityType: "kitab_log",
      entityId: cleanLogId,
      entityLabel: deletedRow.kitab_name || cleanLogId,
      summary: `কিতাব লগ মুছে ফেলা হয়েছে (${deletedRow.log_date || ""}: ${deletedRow.kitab_name || ""})`,
      oldValue: {
        student_id: deletedRow.student_id,
        log_date: deletedRow.log_date,
        kitab_name: deletedRow.kitab_name,
      },
      severity: "WARNING",
    })
  ).catch(() => {});

  revalidatePath("/dashboard/kitab");
  revalidatePath("/teacher-portal/kitab");
  revalidatePath("/portal/academic");
  revalidatePath("/dashboard/academic/syllabus");
  revalidatePath("/teacher-portal/syllabus");
  return { success: true, syllabusSync };
}
