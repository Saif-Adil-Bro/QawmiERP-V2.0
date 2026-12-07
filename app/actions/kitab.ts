"use server";

import { writeGuard } from "@/lib/action-authorization";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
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
    const { data: logs } = await admin
      .from("kitab_logs")
      .select("id, kitab_name, page_from, page_to, notes")
      .eq("madrasa_id", madrasaId)
      .eq("log_date", logDate)
      .in("student_id", studentIds);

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

export async function getKitabStudents() {
  try {
    const allStudents = await getStudents();
    if (!allStudents || allStudents.length === 0) {
      return [];
    }

    // Filter out Hifz department students if department/class explicitly contains Hifz,
    // while ensuring Kitab and General students are included.
    const kitabStudents = allStudents.filter((s: any) => {
      const clsName = (s.class_name || s.classes?.name || "").toLowerCase();
      const dept = (s.department || s.section || "").toLowerCase();
      
      const isHifz =
        clsName.includes("hifz") ||
        clsName.includes("হিফজ") ||
        dept.includes("hifz") ||
        dept.includes("হিফজ");

      return !isHifz;
    });

    // If all students happen to be under general or filtering resulted in 0, return all students as fallback
    return kitabStudents.length > 0 ? kitabStudents : allStudents;
  } catch (err) {
    console.error("Error in getKitabStudents:", err);
    return [];
  }
}

export async function getKitabLogs(studentId: string, limit = 10) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("kitab_logs")
    .select(`
      *,
      teachers (first_name, last_name)
    `)
    .eq("student_id", studentId)
    .order("log_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    try {
      const admin = await createAdminClient();
      const { data: aData } = await admin
        .from("kitab_logs")
        .select(`
          *,
          teachers (first_name, last_name)
        `)
        .eq("student_id", studentId)
        .order("log_date", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(limit);
      return aData || [];
    } catch {
      return [];
    }
  }
  return data || [];
}

export async function createKitabLog(prevState: any, formData: FormData) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("kitab");
  if (!__authz.allowed) return __authz.fallback;

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "Unauthorized" };

  const finalMadrasaId = (await getAuthMadrasaId(supabase, user)) || __authz.madrasaId;
  if (!finalMadrasaId) return { error: "Madrasa not found" };

  const studentId = formData.get("student_id") as string;
  const logDate = formData.get("log_date") as string;
  const kitabName = (formData.get("kitab_name") as string)?.trim();
  const pageFrom = formData.get("page_from") as string;
  const pageTo = formData.get("page_to") as string;
  const performance = formData.get("performance_rating") as string;
  const notes = formData.get("notes") as string;

  if (!studentId || !logDate || !kitabName) {
    return { error: "শিক্ষার্থী, তারিখ এবং কিতাবের নাম আবশ্যক।" };
  }

  const insertRow = {
    madrasa_id: finalMadrasaId,
    student_id: studentId,
    log_date: logDate,
    kitab_name: kitabName,
    page_from: pageFrom || null,
    page_to: pageTo || null,
    performance_rating: performance || null,
    notes: notes || null,
  };

  let insertedId: string | undefined;
  let { data: insertedData, error } = await supabase
    .from("kitab_logs")
    .insert(insertRow)
    .select("id")
    .maybeSingle();
  insertedId = insertedData?.id;

  if (error) {
    try {
      const admin = await createAdminClient();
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
    } catch (fallbackErr: any) {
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
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return [];

  const { data, error } = await supabase
    .from("kitab_logs")
    .select(`
      *,
      students (id, first_name, last_name, roll_number, class_id, class_name)
    `)
    .order("log_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error || !data) {
    try {
      const admin = await createAdminClient();
      const { data: aData } = await admin
        .from("kitab_logs")
        .select(`
          *,
          students (id, first_name, last_name, roll_number, class_id, class_name)
        `)
        .order("log_date", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(limit);
      return aData || [];
    } catch {
      return [];
    }
  }
  return data || [];
}

export async function updateKitabLog(prevState: any, formData: FormData) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("kitab");
  if (!__authz.allowed) return __authz.fallback;

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "Unauthorized" };

  const finalMadrasaId = (await getAuthMadrasaId(supabase, user)) || __authz.madrasaId;
  const logId = formData.get("log_id") as string;
  const logDate = formData.get("log_date") as string;
  const kitabName = (formData.get("kitab_name") as string)?.trim();
  const pageFrom = formData.get("page_from") as string;
  const pageTo = formData.get("page_to") as string;
  const performance = formData.get("performance_rating") as string;
  const notes = formData.get("notes") as string;

  if (!logId || !logDate || !kitabName) {
    return { error: "তারিখ এবং কিতাবের নাম আবশ্যক।" };
  }

  // Capture existing log before updating so we can sync & reconcile old session if key changed
  let existingLog: {
    id: string;
    madrasa_id?: string;
    student_id?: string;
    log_date?: string;
    kitab_name?: string;
  } | null = null;
  try {
    const admin = await createAdminClient();
    const q = admin
      .from("kitab_logs")
      .select("id, madrasa_id, student_id, log_date, kitab_name")
      .eq("id", logId);
    const { data } = await (finalMadrasaId ? q.eq("madrasa_id", finalMadrasaId) : q).maybeSingle();
    existingLog = data || null;
  } catch {
    // Non-fatal
  }

  const updatePayload = {
    log_date: logDate,
    kitab_name: kitabName,
    page_from: pageFrom || null,
    page_to: pageTo || null,
    performance_rating: performance || null,
    notes: notes || null,
  };

  let updateQuery = supabase.from("kitab_logs").update(updatePayload).eq("id", logId);
  if (finalMadrasaId) updateQuery = updateQuery.eq("madrasa_id", finalMadrasaId);
  let { error } = await updateQuery;

  if (error) {
    try {
      const admin = await createAdminClient();
      let adminQuery = admin.from("kitab_logs").update(updatePayload).eq("id", logId);
      if (finalMadrasaId) adminQuery = adminQuery.eq("madrasa_id", finalMadrasaId);
      const { error: adminErr } = await adminQuery;
      if (adminErr) {
        return { error: adminErr.message };
      }
    } catch {
      return { error: error.message };
    }
  }

  let syllabusSync: KitabSyllabusSyncResult | null = null;
  const targetMadrasaId = finalMadrasaId || existingLog?.madrasa_id;
  const targetStudentId = existingLog?.student_id || (formData.get("student_id") as string) || "";

  if (targetMadrasaId && targetStudentId) {
    syllabusSync = await syncDashboardKitabSession({
      madrasaId: targetMadrasaId,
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
      existingLog?.log_date &&
      existingLog?.kitab_name &&
      (existingLog.log_date !== logDate ||
        normalizeKitabBookTitle(existingLog.kitab_name) !== normalizeKitabBookTitle(kitabName))
    ) {
      try {
        const admin = await createAdminClient();
        const classInfo = await resolveStudentClassInfo(admin, targetMadrasaId, targetStudentId);
        if (classInfo) {
          const remainingOld = await fetchClassKitabSessionLogs(
            admin,
            targetMadrasaId,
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
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("kitab");
  if (!__authz.allowed) return __authz.fallback;

  const supabase = await createClient();
  const finalMadrasaId = __authz.madrasaId;

  // Snapshot row before deleting so linked Syllabus DailyClassRecord can be updated/deleted
  let deletedRow: {
    id: string;
    madrasa_id?: string;
    student_id?: string;
    log_date?: string;
    kitab_name?: string;
  } | null = null;
  try {
    const admin = await createAdminClient();
    const q = admin
      .from("kitab_logs")
      .select("id, madrasa_id, student_id, log_date, kitab_name")
      .eq("id", logId);
    const { data } = await (finalMadrasaId ? q.eq("madrasa_id", finalMadrasaId) : q).maybeSingle();
    deletedRow = data || null;
  } catch {
    // Non-fatal
  }

  let deleteQuery = supabase.from("kitab_logs").delete().eq("id", logId);
  if (finalMadrasaId) deleteQuery = deleteQuery.eq("madrasa_id", finalMadrasaId);
  let { error } = await deleteQuery;

  if (error) {
    try {
      const admin = await createAdminClient();
      let adminDel = admin.from("kitab_logs").delete().eq("id", logId);
      if (finalMadrasaId) adminDel = adminDel.eq("madrasa_id", finalMadrasaId);
      const { error: adminErr } = await adminDel;
      if (adminErr) {
        return { error: adminErr.message };
      }
    } catch {
      return { error: error.message };
    }
  }

  let syllabusSync: KitabSyllabusSyncResult | null = null;
  const targetMadrasaId = finalMadrasaId || deletedRow?.madrasa_id;
  const targetStudentId = deletedRow?.student_id || studentId || "";

  if (targetMadrasaId && targetStudentId && deletedRow?.log_date && deletedRow?.kitab_name) {
    try {
      const admin = await createAdminClient();
      const classInfo = await resolveStudentClassInfo(admin, targetMadrasaId, targetStudentId);
      if (classInfo) {
        const remainingLogs = await fetchClassKitabSessionLogs(
          admin,
          targetMadrasaId,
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

  revalidatePath("/dashboard/kitab");
  revalidatePath("/teacher-portal/kitab");
  revalidatePath("/portal/academic");
  revalidatePath("/dashboard/academic/syllabus");
  revalidatePath("/teacher-portal/syllabus");
  return { success: true, syllabusSync };
}
