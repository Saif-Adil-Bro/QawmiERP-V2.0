"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient, createClient, getAuthUser } from "@/lib/supabase/server";
import { writeGuard } from "@/lib/action-authorization";
import { getAuthMadrasaId } from "@/app/actions/students";
import { webTeacher } from "@/lib/portal/identity";
import { getPortalStudentData } from "@/lib/portal-data";
import { isAdminBranchRole } from "@/lib/branches";
import { logAuditEvent } from "@/lib/audit-log";
import { toDhakaDateString } from "@/lib/date-utils";
import {
  canTeacherMarkStudentBranch,
  computeClassPrayerSummary,
  computeMissingPrayerAlerts,
  computeStudentPrayerStats,
  isMissingPrayerTableError,
  isValidIsoDate,
  isValidPrayerStatus,
  isValidWaqt,
  WAQT_LABELS_BN,
  type PrayerAttendanceRecord,
  type PrayerStatus,
  type PrayerWaqt,
} from "@/lib/prayer-attendance";

export interface SavePrayerAttendanceInput {
  date: string;
  waqt: PrayerWaqt;
  classId?: string | null;
  entries: Array<{
    studentId: string;
    status: PrayerStatus;
    notes?: string;
  }>;
}

export async function savePrayerAttendance(input: SavePrayerAttendanceInput) {
  try {
    if (!isValidIsoDate(input?.date) || input.date > toDhakaDateString()) {
      return { error: "সঠিক বর্তমান বা পূর্ববর্তী তারিখ নির্বাচন করুন (YYYY-MM-DD)।" };
    }
    if (!isValidWaqt(input?.waqt)) {
      return { error: "সঠিক ওয়াক্ত নির্বাচন করুন (ফজর/যোহর/আসর/মাগরিব/এশা)।" };
    }
    if (!Array.isArray(input?.entries) || input.entries.length === 0) {
      return { error: "কমপক্ষে একজন শিক্ষার্থীর হাজিরা নির্বাচন করুন।" };
    }
    for (const e of input.entries) {
      if (!e?.studentId || !isValidPrayerStatus(e.status)) {
        return { error: "শিক্ষার্থী বা হাজিরার স্ট্যাটাস সঠিক নয়।" };
      }
    }

    // Resolve caller: either Admin/Staff with attendance write guard OR Teacher Portal user
    let madrasaId = "";
    let actorId: string | null = null;
    let actorEmail: string | null = null;
    let actorName: string | null = null;
    let isAdmin = false;
    let multiBranchAccess = false;
    let teacherBranchId: string | null = null;
    let allowedClassIds: Set<string> | null = null;
    let db: any = null;

    const teacherCtx = await webTeacher(true).catch(() => null);
    if (teacherCtx) {
      const guard = await writeGuard("attendance");
      if (!guard.allowed) return guard.fallback;
      madrasaId = teacherCtx.i.tenant;
      actorId = teacherCtx.i.user?.id
        ? String(teacherCtx.i.user.id)
        : teacherCtx.i.userRow?.id
          ? String(teacherCtx.i.userRow.id)
          : null;
      actorEmail = teacherCtx.i.userRow?.email || null;
      actorName = teacherCtx.i.userRow?.full_name || null;
      isAdmin = isAdminBranchRole([
        teacherCtx.i.userRow?.role,
        teacherCtx.i.perms.profile.primaryRole,
        ...teacherCtx.i.perms.roles,
      ]);
      multiBranchAccess = Boolean(teacherCtx.i.userRow?.multi_branch_access);
      teacherBranchId = teacherCtx.i.userRow?.branch_id
        ? String(teacherCtx.i.userRow.branch_id).trim()
        : null;
      if (!isAdmin) {
        allowedClassIds = new Set(teacherCtx.scope.classes.map((c) => String(c.id)));
      }
      db = teacherCtx.i.db;
    } else {
      const guard = await writeGuard("attendance");
      if (!guard.allowed) return guard.fallback;
      madrasaId = guard.madrasaId || "";
      actorId = guard.userId || null;
      actorEmail = guard.actorEmail || null;
      actorName = guard.actorName || null;
      isAdmin = isAdminBranchRole(guard.roles || [guard.actorRole]);
      multiBranchAccess = isAdmin;
      db = await createAdminClient();
    }

    if (!madrasaId) {
      return { error: "প্রতিষ্ঠান পাওয়া যায়নি।" };
    }

    const studentIds = Array.from(new Set(input.entries.map((e) => e.studentId)));

    // Verify every student belongs to this tenant + enforce teacher branch/class lock
    const { data: studentRows, error: stuErr } = await db
      .from("students")
      .select("id, madrasa_id, class_id, branch_id, first_name, last_name")
      .eq("madrasa_id", madrasaId)
      .in("id", studentIds);

    if (stuErr) {
      console.error("[savePrayerAttendance] student lookup failed:", stuErr);
      return { error: "নামাজের হাজিরা সংরক্ষণ ব্যর্থ হয়েছে। আবার চেষ্টা করুন।" };
    }

    const stuMap = new Map<string, any>(
      (Array.isArray(studentRows) ? studentRows : []).map((s: any) => [String(s.id), s])
    );

    if (stuMap.size !== studentIds.length) {
      return { error: "নির্বাচিত শিক্ষার্থীদের কেউ এই প্রতিষ্ঠানের নয়।" };
    }

    for (const s of stuMap.values()) {
      if (
        !canTeacherMarkStudentBranch({
          isAdmin,
          multiBranchAccess,
          teacherBranchId,
          studentBranchId: s.branch_id,
        })
      ) {
        return {
          error: "অন্য শাখার শিক্ষার্থীর নামাজের হাজিরা এন্ট্রি করার অনুমতি নেই।",
        };
      }
      if (allowedClassIds && s.class_id && !allowedClassIds.has(String(s.class_id))) {
        return {
          error: "আপনার নির্ধারিত জামাতের বাইরের শিক্ষার্থীর নামাজের হাজিরা এন্ট্রি করা যাবে না।",
        };
      }
    }

    // Fetch existing rows BEFORE upsert so we can detect & audit corrections
    const { data: existingRows, error: existErr } = await db
      .from("prayer_attendance")
      .select("id, student_id, status, notes")
      .eq("madrasa_id", madrasaId)
      .eq("date", input.date)
      .eq("waqt", input.waqt)
      .in("student_id", studentIds);

    if (existErr) {
      if (isMissingPrayerTableError(existErr)) {
        return {
          error:
            "নামাজের হাজিরা টেবিল তৈরি হয়নি। প্রথমে Round 17 মাইগ্রেশন (supabase_round17_prayer_attendance_migration.sql) প্রয়োগ করুন।",
        };
      }
      console.error("[savePrayerAttendance] existing attendance lookup failed:", existErr);
      return { error: "নামাজের হাজিরা সংরক্ষণ ব্যর্থ হয়েছে। আবার চেষ্টা করুন।" };
    }

    const existingMap = new Map<string, { status: string; notes?: string | null }>(
      (Array.isArray(existingRows) ? existingRows : []).map((r: any) => [
        String(r.student_id),
        { status: String(r.status), notes: r.notes },
      ])
    );

    const nowIso = new Date().toISOString();
    const upsertRows = input.entries.map((entry) => {
      const stu = stuMap.get(entry.studentId);
      return {
        madrasa_id: madrasaId,
        student_id: entry.studentId,
        class_id: input.classId || stu?.class_id || null,
        branch_id: stu?.branch_id || null,
        date: input.date,
        waqt: input.waqt,
        status: entry.status,
        marked_by: actorId,
        notes: entry.notes ? String(entry.notes).trim().slice(0, 300) : null,
        updated_at: nowIso,
      };
    });

    const { error: upsertErr } = await db
      .from("prayer_attendance")
      .upsert(upsertRows, { onConflict: "madrasa_id,student_id,date,waqt" });

    if (upsertErr) {
      if (isMissingPrayerTableError(upsertErr)) {
        return {
          error:
            "নামাজের হাজিরা টেবিল তৈরি হয়নি। প্রথমে Round 17 মাইগ্রেশন (supabase_round17_prayer_attendance_migration.sql) প্রয়োগ করুন।",
        };
      }
      console.error("[savePrayerAttendance] upsert failed:", upsertErr);
      return { error: "নামাজের হাজিরা সংরক্ষণ ব্যর্থ হয়েছে। আবার চেষ্টা করুন।" };
    }

    // Detect corrections (previously marked rows whose status changed) and write audit log
    const corrections: Array<{
      student_id: string;
      student_name: string;
      from: string;
      to: string;
    }> = [];

    for (const entry of input.entries) {
      const prev = existingMap.get(entry.studentId);
      if (prev && prev.status !== entry.status) {
        const stu = stuMap.get(entry.studentId);
        const name =
          `${stu?.first_name || ""} ${stu?.last_name || ""}`.trim() || entry.studentId;
        corrections.push({
          student_id: entry.studentId,
          student_name: name,
          from: prev.status,
          to: entry.status,
        });
      }
    }

    if (corrections.length > 0) {
      const waqtBn = WAQT_LABELS_BN[input.waqt];
      await logAuditEvent({
        madrasaId,
        actorId,
        actorEmail,
        actorName,
        module: "attendance",
        action: "PRAYER_ATTENDANCE_CORRECTED",
        entityType: "prayer_attendance",
        entityId: `${input.date}:${input.waqt}:${input.classId || "all"}`,
        entityLabel: `${waqtBn} (${input.date})`,
        summary: `${actorEmail || actorName || "শিক্ষক"} ${input.date} তারিখের ${waqtBn} ওয়াক্তের নামাজের হাজিরায় ${corrections.length} জন শিক্ষার্থীর তথ্য সংশোধন করেছেন।`,
        oldValue: corrections.map((c) => ({
          student_id: c.student_id,
          student_name: c.student_name,
          status: c.from,
        })),
        newValue: corrections.map((c) => ({
          student_id: c.student_id,
          student_name: c.student_name,
          status: c.to,
        })),
        metadata: {
          date: input.date,
          waqt: input.waqt,
          class_id: input.classId || null,
          correction_count: corrections.length,
        },
      });
    }

    for (const path of [
      "/dashboard/attendance/prayer",
      "/teacher-portal/attendance",
      "/portal/attendance",
    ]) {
      try {
        revalidatePath(path);
      } catch {}
    }

    return {
      success: true,
      savedCount: upsertRows.length,
      correctedCount: corrections.length,
    };
  } catch (err: any) {
    console.error("[savePrayerAttendance] unexpected error:", err);
    return { error: "নামাজের হাজিরা সংরক্ষণ ব্যর্থ হয়েছে। আবার চেষ্টা করুন।" };
  }
}

export async function getPrayerAttendanceForDate(params: {
  date: string;
  waqt: PrayerWaqt;
  classId?: string | null;
}): Promise<{ schemaReady: boolean; rows: PrayerAttendanceRecord[] }> {
  if (!isValidIsoDate(params.date) || !isValidWaqt(params.waqt)) {
    return { schemaReady: true, rows: [] };
  }

  const guard = await writeGuard("attendanceRead");
  if (!guard.allowed || !guard.madrasaId) {
    return { schemaReady: true, rows: [] };
  }
  const madrasaId = guard.madrasaId;

  const teacherCtx = await webTeacher(true).catch(() => null);
  const isTeacherAdmin = teacherCtx
    ? isAdminBranchRole([
        teacherCtx.i.userRow?.role,
        teacherCtx.i.perms.profile.primaryRole,
        ...teacherCtx.i.perms.roles,
      ])
    : true;
  const allowedClassIds =
    teacherCtx && !isTeacherAdmin
      ? teacherCtx.scope.classes.map((c) => String(c.id))
      : null;

  if (allowedClassIds) {
    if (allowedClassIds.length === 0) {
      return { schemaReady: true, rows: [] };
    }
    if (params.classId && !allowedClassIds.includes(String(params.classId))) {
      return { schemaReady: true, rows: [] };
    }
  }

  const admin = await createAdminClient();
  let query = admin
    .from("prayer_attendance")
    .select("*")
    .eq("madrasa_id", madrasaId)
    .eq("date", params.date)
    .eq("waqt", params.waqt);

  if (params.classId) {
    query = query.eq("class_id", params.classId);
  } else if (allowedClassIds) {
    query = query.in("class_id", allowedClassIds);
  }

  const { data, error } = await query;
  if (error) {
    if (isMissingPrayerTableError(error)) {
      return { schemaReady: false, rows: [] };
    }
    console.error("getPrayerAttendanceForDate error:", error);
    return { schemaReady: true, rows: [] };
  }
  return { schemaReady: true, rows: (data || []) as PrayerAttendanceRecord[] };
}

export async function getAdminPrayerDashboardData(params?: {
  startDate?: string;
  endDate?: string;
  classId?: string | null;
}) {
  const today = toDhakaDateString();
  const endDate = isValidIsoDate(params?.endDate) ? params!.endDate! : today;
  const defaultStart = (() => {
    const [y, m, d] = endDate.split("-").map(Number);
    const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) - 6));
    return dt.toISOString().slice(0, 10);
  })();
  const startDate = isValidIsoDate(params?.startDate) ? params!.startDate! : defaultStart;

  const emptyDashboard = {
    schemaReady: true,
    madrasaId: "",
    today,
    startDate,
    endDate,
    classes: [] as Array<{ id: string; name: string }>,
    students: [] as any[],
    rangeRows: [] as PrayerAttendanceRecord[],
    todayRows: [] as PrayerAttendanceRecord[],
    studentStats: [] as ReturnType<typeof computeStudentPrayerStats>,
    classSummary: [] as ReturnType<typeof computeClassPrayerSummary>,
    missingTodayAlerts: [] as ReturnType<typeof computeMissingPrayerAlerts>,
  };

  const guard = await writeGuard("attendanceRead");
  if (!guard.allowed || !guard.madrasaId) {
    return emptyDashboard;
  }
  const madrasaId = guard.madrasaId;

  const teacherCtx = await webTeacher(true).catch(() => null);
  const isTeacherAdmin = teacherCtx
    ? isAdminBranchRole([
        teacherCtx.i.userRow?.role,
        teacherCtx.i.perms.profile.primaryRole,
        ...teacherCtx.i.perms.roles,
      ])
    : true;
  const allowedClassIdSet =
    teacherCtx && !isTeacherAdmin
      ? new Set(teacherCtx.scope.classes.map((c) => String(c.id)))
      : null;

  const admin = await createAdminClient();
  const [classesRes, studentsRes, rangeRes, todayRes] = await Promise.all([
    admin
      .from("classes")
      .select("id, name")
      .eq("madrasa_id", madrasaId)
      .order("name", { ascending: true }),
    admin
      .from("students")
      .select("id, first_name, last_name, roll_number, class_id, class_name, branch_id, classes(name)")
      .eq("madrasa_id", madrasaId)
      .order("roll_number", { ascending: true }),
    admin
      .from("prayer_attendance")
      .select("*")
      .eq("madrasa_id", madrasaId)
      .gte("date", startDate)
      .lte("date", endDate),
    admin
      .from("prayer_attendance")
      .select("*")
      .eq("madrasa_id", madrasaId)
      .eq("date", today),
  ]);

  const schemaReady =
    !isMissingPrayerTableError(rangeRes.error) && !isMissingPrayerTableError(todayRes.error);

  const allClasses = (classesRes.data || []) as Array<{ id: string; name: string }>;
  const classes = allowedClassIdSet
    ? allClasses.filter((c) => allowedClassIdSet.has(String(c.id)))
    : allClasses;
  const students = (studentsRes.data || [])
    .map((s: any) => {
      const cls = Array.isArray(s.classes) ? s.classes[0] : s.classes;
      return {
        id: String(s.id),
        first_name: s.first_name || "",
        last_name: s.last_name || "",
        roll_number: s.roll_number,
        class_id: s.class_id ? String(s.class_id) : null,
        class_name: s.class_name || cls?.name || "অনির্ধারিত",
        branch_id: s.branch_id ? String(s.branch_id) : null,
      };
    })
    .filter((s: any) => !allowedClassIdSet || (s.class_id && allowedClassIdSet.has(s.class_id)));

  const allowedStudentIds = new Set(students.map((s: any) => s.id));

  const filteredStudents = params?.classId
    ? students.filter((s) => s.class_id === params.classId)
    : students;

  const rawRangeRows = (schemaReady ? rangeRes.data || [] : []) as PrayerAttendanceRecord[];
  const rawTodayRows = (schemaReady ? todayRes.data || [] : []) as PrayerAttendanceRecord[];
  const rangeRows = allowedClassIdSet
    ? rawRangeRows.filter((r) => allowedStudentIds.has(String(r.student_id)))
    : rawRangeRows;
  const todayRows = allowedClassIdSet
    ? rawTodayRows.filter((r) => allowedStudentIds.has(String(r.student_id)))
    : rawTodayRows;

  return {
    schemaReady,
    madrasaId,
    today,
    startDate,
    endDate,
    classes,
    students,
    rangeRows,
    todayRows,
    studentStats: computeStudentPrayerStats(filteredStudents, rangeRows),
    classSummary: computeClassPrayerSummary(classes, students, rangeRows),
    missingTodayAlerts: computeMissingPrayerAlerts(classes, students, todayRows),
  };
}

/**
 * Strictly isolated Parent/Student Portal read-only query:
 * Resolves the verified linked child via `getPortalStudentData(requestedStudentId)`
 * so a parent can NEVER read another child's prayer attendance.
 */
export async function getPortalChildPrayerAttendance(
  requestedStudentId?: string,
  month?: string
): Promise<{
  schemaReady: boolean;
  childId: string | null;
  rows: PrayerAttendanceRecord[];
}> {
  const portalData = await getPortalStudentData(requestedStudentId);
  if (!portalData || !portalData.user || !portalData.child) {
    return { schemaReady: true, childId: null, rows: [] };
  }

  const childId = String(portalData.child.id);
  const madrasaId = portalData.madrasaId;
  const admin = portalData.adminClient;

  let query = admin
    .from("prayer_attendance")
    .select("id, student_id, class_id, date, waqt, status, notes")
    .eq("madrasa_id", madrasaId)
    .eq("student_id", childId)
    .order("date", { ascending: false });

  if (month && /^\d{4}-\d{2}$/.test(month)) {
    query = query.gte("date", `${month}-01`).lte("date", `${month}-31`);
  }

  const { data, error } = await query;
  if (error) {
    if (isMissingPrayerTableError(error)) {
      return { schemaReady: false, childId, rows: [] };
    }
    return { schemaReady: true, childId, rows: [] };
  }

  return {
    schemaReady: true,
    childId,
    rows: (data || []) as PrayerAttendanceRecord[],
  };
}
