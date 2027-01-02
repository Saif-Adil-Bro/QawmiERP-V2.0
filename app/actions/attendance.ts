"use server";
import {
  webTeacher,
  webIdentity,
  teacherStudents,
  hasRole,
} from "@/lib/portal/identity";
import { verifyRoster } from "@/lib/portal/teacher-entry";
import { upsertActiveRows } from "@/lib/soft-delete";
import {
  studentRoles,
  teacherRoles,
  validDate,
  attendanceStats,
  attendanceStatuses,
  holidayApplies,
} from "@/lib/portal/rules";
import { toDhakaDateString } from "@/lib/date-utils";
import { rows, childLogs } from "@/lib/portal/queries";

import { writeGuard } from "@/lib/action-authorization";
import {
  createClient,
  createAdminClient,
  getAuthUser,
} from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { getAuthMadrasaId } from "./students";
import { getMadrasaMetadata } from "@/lib/sessions";
import { logAuditEvent } from "@/lib/audit-log";
import { isStudentExcludedFromSessionOps } from "@/lib/admission-session";
import {
  autoMarkHolidayAttendanceForDate,
  ensureAutoHolidayAttendanceForRange,
} from "@/lib/automation/attendance-cron-service";

export async function getStudentsForAttendance(date: string, classId?: string) {
  {
    const __authz = await writeGuard("attendanceRead");
    if (!__authz.allowed) return __authz.fallback;
  }

  const i = await webIdentity();
  const hasAttendanceStaffRole = i
    ? hasRole(i, [
        ...teacherRoles,
        "super_admin",
        "admin",
        "muhtamim",
        "naib_muhtamim",
        "attendance_manager",
        "office_staff",
      ])
    : false;
  if (!i || !hasAttendanceStaffRole || !validDate(date)) return [];
  const teacher = await webTeacher(),
    target = classId && classId !== "All" ? classId : null;
  const students = teacher
    ? await teacherStudents(i, teacher.scope, target ? [target] : undefined)
    : await rows(() => {
        const q = i.db
          .from("students")
          .select("id,first_name,last_name,roll_number,class_id,classes(*)")
          .eq("madrasa_id", i.tenant);
        return target ? q.eq("class_id", target) : q;
      });
  const meta = await getMadrasaMetadata(i.tenant, true);
  const todayStr = toDhakaDateString();
  const daysDiff = Math.floor(
    (Date.parse(`${todayStr}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000,
  );
  const lazyClassIds = teacher
    ? target
      ? teacher.scope.classes.some((c: any) => c.id === target)
        ? [target]
        : []
      : teacher.scope.classes.map((c: any) => c.id)
    : target
      ? [target]
      : undefined;
  if (
    date <= todayStr &&
    daysDiff <= 7 &&
    (!lazyClassIds || lazyClassIds.length > 0)
  ) {
    await autoMarkHolidayAttendanceForDate({
      madrasaId: i.tenant,
      date,
      meta,
      trigger: "lazy",
      actorId: i.user?.id ?? null,
      ...(lazyClassIds ? { classIds: lazyClassIds } : {}),
    }).catch(() => null);
  }
  const logs = await childLogs(
    i.db,
    i.tenant,
    "attendance",
    students.map((s) => s.id),
    date,
  );
  const activeStudents = students.filter(
    (s) => !isStudentExcludedFromSessionOps(s, meta),
  );
  const marked = new Map(logs.map((r) => [r.student_id, r.status]));
  const day = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ][new Date(date + "T00:00:00Z").getUTCDay()];
  const weekend = (meta.weekend_days || ["Friday"]).includes(day);
  return activeStudents
    .map((s) => {
      const holiday = meta.academic_holidays?.some(
        (h) =>
          !h.is_archived &&
          date >= h.start_date &&
          date <= h.end_date &&
          holidayApplies(h, s.classes ? [s.classes] : []),
      );
      const savedStatus = marked.get(s.id) ?? null;
      return {
        ...s,
        savedStatus,
        isSaved: savedStatus !== null,
        isHolidayOrWeekend: Boolean(weekend || holiday),
        status: savedStatus,
      };
    })
    .sort(
      (a, b) =>
        Number(a.roll_number || Infinity) - Number(b.roll_number || Infinity),
    );
}

export async function saveAttendance(
  date: string,
  attendanceData: { student_id: string; status: string; notes?: string }[],
  _options?: { rosterVerifiedForTenant?: string },
) {
  const __authz = await writeGuard("attendance");
  if (!__authz.allowed) return __authz.fallback;

  const finalMadrasaId = __authz.madrasaId;
  if (!finalMadrasaId) return { error: "Madrasa not found" };

  if (!Array.isArray(attendanceData) || attendanceData.length === 0) {
    return { error: "সংরক্ষণের জন্য অন্তত একজন শিক্ষার্থীর হাজিরা চিহ্নিত করুন।" };
  }
  if (attendanceData.length > 500) {
    return { error: "একবারে সর্বোচ্চ ৫০০ জন শিক্ষার্থীর হাজিরা সংরক্ষণ করা যাবে।" };
  }

  const todayStr = toDhakaDateString();
  if (
    !validDate(date) ||
    date > todayStr ||
    attendanceData.some(
      (r) => !r?.student_id || !attendanceStatuses.some((s) => s === r.status),
    ) ||
    !(await verifyRoster(finalMadrasaId, attendanceData))
  ) {
    return { error: "শিক্ষার্থী বা হাজিরা বৈধ নয়।" };
  }

  const roles = (__authz.roles || []).map((r) => String(r).toLowerCase());
  const perms = __authz.permissions || [];
  const isAdminTier = roles.some((r) =>
    ["super_admin", "admin", "muhtamim", "naib_muhtamim", "attendance_manager"].includes(r),
  );
  const canApproveOrBackdate = isAdminTier || perms.includes("attendance.approve");
  const canEditPast = canApproveOrBackdate || perms.includes("attendance.edit");

  const daysDiff = Math.floor(
    (Date.parse(`${todayStr}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000,
  );
  if (daysDiff > 7 && !canApproveOrBackdate) {
    return { error: "৭ দিনের বেশি পুরোনো হাজিরা সংশোধনের জন্য attendance.approve অনুমতি প্রয়োজন।" };
  }

  const adminClient = await createAdminClient();
  const studentIds = Array.from(new Set(attendanceData.map((r) => r.student_id)));
  const { data: existingRows, error: existingErr } = await adminClient
    .from("attendance")
    .select("student_id, status, leave_request_id")
    .eq("madrasa_id", finalMadrasaId)
    .eq("date", date)
    .in("student_id", studentIds);

  if (existingErr) {
    console.error("Error inspecting existing attendance:", existingErr);
    return { error: existingErr.message };
  }

  const existingByStudent = new Map<string, any>(
    (existingRows || []).map((r: any) => [String(r.student_id), r]),
  );

  if (!canApproveOrBackdate) {
    const blockedLeave = attendanceData.some((record) => {
      const prev = existingByStudent.get(String(record.student_id));
      return Boolean(prev?.leave_request_id && record.status !== "Leave");
    });
    if (blockedLeave) {
      return { error: "অনুমোদিত ছুটির রেকর্ড পরিবর্তন করার অনুমতি (attendance.approve) আপনার নেই।" };
    }
  }

  if (date < todayStr && !canEditPast && existingByStudent.size > 0) {
    return { error: "পূর্ববর্তী তারিখের সংরক্ষিত হাজিরা সংশোধনের (attendance.edit) অনুমতি নেই।" };
  }

  const recordsToUpsert = attendanceData.map((record) => {
    const prev = existingByStudent.get(String(record.student_id));
    const preservedLeaveId =
      record.status === "Leave" && prev?.leave_request_id ? prev.leave_request_id : null;
    return {
      madrasa_id: finalMadrasaId,
      student_id: record.student_id,
      date: date,
      leave_request_id: preservedLeaveId,
      status: record.status,
      ...(record.notes !== undefined ? { notes: String(record.notes).slice(0, 300) } : {}),
    };
  });

  const { error } = await upsertActiveRows(adminClient, "attendance", recordsToUpsert, {
    onConflict: "student_id, date",
    conflictColumns: ["student_id", "date"],
    madrasaId: finalMadrasaId,
  });

  if (error) {
    console.error("Error saving attendance:", error);
    return { error: error.message };
  }

  await logAuditEvent({
    madrasaId: finalMadrasaId,
    actorId: __authz.user?.id || null,
    module: "students",
    action: "ATTENDANCE_SAVED",
    entityType: "attendance",
    entityId: date,
    entityLabel: `শিক্ষার্থী হাজিরা (${date})`,
    summary: `${date} তারিখের ${attendanceData.length} জন শিক্ষার্থীর হাজিরা সংরক্ষণ করা হয়েছে`,
    newValue: { date, count: attendanceData.length },
  });

  // Guardian push on status change only — fail-soft, never blocks the save.
  try {
    const { notifyAttendanceGuardians } = await import(
      "@/lib/notifications/attendance-push"
    );
    await notifyAttendanceGuardians({
      madrasaId: finalMadrasaId,
      date,
      actorId: __authz.user?.id || null,
      entries: attendanceData.map((record) => ({
        studentId: record.student_id,
        status: record.status,
        previousStatus:
          existingByStudent.get(String(record.student_id))?.status ?? null,
      })),
    });
  } catch {
    // push is best-effort; attendance is already saved
  }

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/attendance");
  revalidatePath("/dashboard/attendance/students");
  revalidatePath("/dashboard/attendance/reports");
  revalidatePath("/dashboard/communication/absence-alerts");
  revalidatePath("/portal/attendance");
  revalidatePath("/portal");
  revalidatePath("/teacher-portal/attendance");
  revalidatePath("/teacher-portal");
  return { success: true };
}

export async function getTeachersForAttendance(date: string) {
  {
    const __authz = await writeGuard("attendanceRead");
    if (!__authz.allowed) return __authz.fallback;
  }

  const i = await webIdentity();
  if (
    !i ||
    hasRole(i, studentRoles) ||
    (await webTeacher()) ||
    !validDate(date)
  )
    return [];
  const finalMadrasaId = i.tenant;
  // The attendance FK accepts teachers.id, not an unlinked staff metadata ID.
  const [teachersList, attendance] = await Promise.all([
    rows(() =>
      i.db
        .from("teachers")
        .select("id,first_name,last_name,designation")
        .eq("madrasa_id", i.tenant)
        .order("first_name"),
    ),
    rows(() =>
      i.db
        .from("teacher_attendance")
        .select("id,teacher_id,status")
        .eq("madrasa_id", i.tenant)
        .eq("date", date),
    ),
  ]);
  const attendanceMap = new Map(
    attendance.map((a) => [a.teacher_id, a.status]),
  );

  // Check if date is an academic holiday or weekly weekend
  let isHolidayDate = false;
  if (finalMadrasaId) {
    try {
      const meta = await getMadrasaMetadata(finalMadrasaId);
      const holidays = meta.academic_holidays || [];
      const matchedHoliday = holidays.find(
        (h: any) =>
          !h.is_archived &&
          holidayApplies(h, []) &&
          date >= h.start_date &&
          date <= h.end_date,
      );

      const [y, m, d] = date.split("-").map(Number);
      const dateObj = new Date(y, m - 1, d);
      const dayNames = [
        "Sunday",
        "Monday",
        "Tuesday",
        "Wednesday",
        "Thursday",
        "Friday",
        "Saturday",
      ];
      const currentDayName = dayNames[dateObj.getDay()];
      const weekendDays = meta.weekend_days || ["Friday"];
      const isWeekend = weekendDays.includes(currentDayName);

      isHolidayDate = Boolean(matchedHoliday) || isWeekend;
    } catch (e) {
      console.warn("Holiday check error in getTeachersForAttendance:", e);
    }
  }

  const defaultStatus = isHolidayDate ? "Leave" : "Present";

  return teachersList.map((teacher) => ({
    ...teacher,
    status: attendanceMap.get(teacher.id) || defaultStatus,
  }));
}

export async function saveTeacherAttendance(
  date: string,
  attendanceData: { teacher_id: string; status: string }[],
) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("attendance");
    if (!__authz.allowed) return __authz.fallback;
  }

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "Unauthorized" };

  const finalMadrasaId = await getAuthMadrasaId(supabase, user);
  if (!finalMadrasaId) return { error: "Madrasa not found" };

  if (
    (await webTeacher()) ||
    date > toDhakaDateString() ||
    !validDate(date) ||
    !attendanceData?.length ||
    attendanceData.some((r) => !attendanceStatuses.some((s) => s === r.status))
  )
    return { error: "কর্মীর হাজিরা বা অনুমতি সঠিক নয়।" };
  const ids = await rows(() =>
    supabase
      .from("teachers")
      .select("id")
      .eq("madrasa_id", finalMadrasaId)
      .in(
        "id",
        attendanceData.map((r) => r.teacher_id),
      ),
  );
  if (attendanceData.some((r) => !ids.some((s) => s.id === r.teacher_id)))
    return { error: "কর্মী এই প্রতিষ্ঠানের নয়।" };
  const recordsToUpsert = attendanceData.map((record) => ({
    madrasa_id: finalMadrasaId,
    teacher_id: record.teacher_id,
    date: date,
    leave_request_id: null,
    status: record.status,
  }));

  const adminClient = await createAdminClient();
  const { error } = await adminClient
    .from("teacher_attendance")
    .upsert(recordsToUpsert, { onConflict: "teacher_id, date" });

  if (error) {
    console.error("Error saving teacher attendance:", error);
    return { error: error.message };
  }

  await logAuditEvent({
    madrasaId: finalMadrasaId,
    actorId: user.id,
    actorEmail: user.email || null,
    module: "teachers",
    action: "TEACHER_ATTENDANCE_SAVED",
    entityType: "teacher_attendance",
    entityId: date,
    entityLabel: `শিক্ষক হাজিরা (${date})`,
    summary: `${date} তারিখের ${attendanceData.length} জন শিক্ষকের হাজিরা সংরক্ষণ করা হয়েছে`,
    newValue: { date, count: attendanceData.length },
  });

  revalidatePath("/dashboard/attendance");
  revalidatePath("/dashboard/attendance/teachers");
  revalidatePath("/dashboard/attendance/reports");
  return { success: true };
}

export async function getAttendanceReport(
  month: string,
  year: string,
  type: "student" | "teacher",
) {
  if (
    !/^\d{4}$/.test(year) ||
    !/^(?:0?[1-9]|1[0-2])$/.test(month) ||
    !(await writeGuard("attendanceRead")).allowed
  )
    return [];

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return [];

  const finalMadrasaId = await getAuthMadrasaId(supabase, user);
  if (!finalMadrasaId) return [];

  const teacher = await webTeacher();
  if (teacher && type === "teacher") return [];
  const startDate = `${year}-${month.padStart(2, "0")}-01`;
  const endDate = new Date(Date.UTC(parseInt(year), parseInt(month), 0))
    .toISOString()
    .split("T")[0];

  const table = type === "student" ? "attendance" : "teacher_attendance";
  const personTable = type === "student" ? "students" : "teachers";
  const personIdColumn = type === "student" ? "student_id" : "teacher_id";

  const teacherClassIds =
    teacher && type === "student"
      ? teacher.scope.classes.map((c: any) => c.id).filter(Boolean)
      : undefined;

  if (type === "student") {
    const todayStr = toDhakaDateString();
    const recentCutoff = new Date(Date.parse(`${todayStr}T00:00:00Z`) - 31 * 86400000)
      .toISOString()
      .slice(0, 10);
    const boundedStart = startDate < recentCutoff ? recentCutoff : startDate;
    const boundedEnd = endDate > todayStr ? todayStr : endDate;
    if (
      boundedStart <= boundedEnd &&
      (!teacherClassIds || teacherClassIds.length > 0)
    ) {
      await ensureAutoHolidayAttendanceForRange({
        madrasaId: finalMadrasaId,
        startDate: boundedStart,
        endDate: boundedEnd,
        trigger: "lazy",
        actorId: user.id,
        ...(teacherClassIds ? { classIds: teacherClassIds } : {}),
      }).catch(() => null);
    }
  }

  if (teacherClassIds && teacherClassIds.length === 0) {
    return [];
  }

  const personsPromise = rows(() => {
    let q = supabase
      .from(personTable)
      .select(
        type === "student"
          ? "id,first_name,last_name,roll_number,class_id,classes(name)"
          : "id,first_name,last_name,designation",
      )
      .eq("madrasa_id", finalMadrasaId);
    if (teacherClassIds && type === "student") {
      q = q.in("class_id", teacherClassIds);
    }
    return q;
  });

  // Fast path: DB-side monthly aggregate RPC (0 raw daily rows transferred)
  let rpcStatsByPerson: Map<
    string,
    { present: number; absent: number; late: number; leave: number; total: number; percentage: number | null }
  > | null = null;

  const rpcPromise = (async () => {
    try {
      const adminClient = await createAdminClient();
      if (typeof (adminClient as any)?.rpc !== "function") return null;
      const { data, error } = await (adminClient as any).rpc("attendance_monthly_summary", {
        p_madrasa_id: finalMadrasaId,
        p_start_date: startDate,
        p_end_date: endDate,
        p_type: type,
        p_class_ids: teacherClassIds ?? null,
      });
      if (error || !Array.isArray(data)) return null;
      const map = new Map<
        string,
        { present: number; absent: number; late: number; leave: number; total: number; percentage: number | null }
      >();
      for (const r of data) {
        const pid = String(r?.person_id || "").trim();
        if (!pid) continue;
        const present = Number(r?.present_count) || 0;
        const absent = Number(r?.absent_count) || 0;
        const late = Number(r?.late_count) || 0;
        const leave = Number(r?.leave_count) || 0;
        const total = Number(r?.total_count) || present + absent + late + leave;
        map.set(pid, {
          present,
          absent,
          late,
          leave,
          total,
          // Leave excluded from the denominator (attendanceStats parity).
          percentage:
            present + absent + late
              ? Math.round((present * 100) / (present + absent + late))
              : null,
        });
      }
      return map;
    } catch {
      return null;
    }
  })();

  const [persons, rpcMap] = await Promise.all([personsPromise, rpcPromise]);
  rpcStatsByPerson = rpcMap;

  const scopedPersons = persons.filter(
    (s) => !teacher || teacher.scope.classes.some((c) => c.id === s.class_id),
  );

  let statsByPerson: Map<
    string,
    { present: number; absent: number; late: number; leave: number; total: number; percentage: number | null }
  >;

  if (rpcStatsByPerson) {
    statsByPerson = rpcStatsByPerson;
  } else {
    // Fail-soft fallback before migration runs: narrow columns (status + personId only)
    const scopedStudentIds =
      teacher && type === "student" ? scopedPersons.map((p: any) => p.id).filter(Boolean) : null;
    const records = await rows(() => {
      let q = supabase
        .from(table)
        .select(`status,${personIdColumn}`)
        .eq("madrasa_id", finalMadrasaId)
        .gte("date", startDate)
        .lte("date", endDate);
      if (scopedStudentIds && scopedStudentIds.length > 0 && scopedStudentIds.length <= 200) {
        q = q.in("student_id", scopedStudentIds);
      }
      return q;
    });
    const byPerson = new Map<string, any[]>();
    for (const r of records) {
      const id = r[personIdColumn];
      if (!byPerson.has(id)) byPerson.set(id, []);
      byPerson.get(id)!.push(r);
    }
    statsByPerson = new Map();
    for (const [id, recs] of byPerson.entries()) {
      statsByPerson.set(id, attendanceStats(recs));
    }
  }

  const emptyStats = { present: 0, absent: 0, late: 0, leave: 0, total: 0, percentage: null };
  const result = scopedPersons.map((person) => ({
    ...person,
    stats: statsByPerson.get(person.id) || { ...emptyStats },
  }));

  if (type === "student") {
    return result.sort(
      (a: any, b: any) =>
        (parseInt(a.roll_number) || 999999) -
        (parseInt(b.roll_number) || 999999),
    );
  }

  return result;
}
