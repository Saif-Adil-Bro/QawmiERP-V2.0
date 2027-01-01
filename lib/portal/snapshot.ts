import { readHifz } from "../hifz/read";
import { familyHealth } from "@/lib/student-health/portal";
import { withExamLocks } from "@/lib/lock-guards";
import { teacherExamData } from "./teacher-entry";
import {
  linkedStudents,
  teacherScope,
  teacherSchedule,
  teacherStudents,
  hasRole,
  sanitizeStudentPortalChild,
  projectStudentPortalSibling,
  type Identity,
} from "./identity";
import {
  studentRoles,
  teacherRoles,
  studentHomework,
  realAssignments,
  portalHolidays,
} from "./rules";
import { notices, routines, childLogs, rows, PORTAL_NOTICES_LIMIT, PORTAL_LOGS_LIMIT } from "./queries";
import { portalExams, studentExam } from "./exams";
import { studentLedger } from "./ledger";

function sanitizePortalStudentRecord<T extends Record<string, any>>(student: T): T {
  return sanitizeStudentPortalChild(student);
}

function projectSnapshotTeacher(
  teacherRow: Record<string, any> | null | undefined,
  staffRow: Record<string, any> | null | undefined,
  display: { name: string; designation: string },
) {
  if (teacherRow) {
    const fullName = `${teacherRow.first_name || ""} ${teacherRow.last_name || ""}`.trim();
    return {
      id: teacherRow.id,
      first_name: teacherRow.first_name ?? null,
      last_name: teacherRow.last_name ?? null,
      name: fullName || display.name,
      full_name: fullName || display.name,
      designation: teacherRow.designation ?? display.designation ?? null,
      photo_url: teacherRow.photo_url ?? null,
    };
  }
  if (staffRow) {
    return {
      id: staffRow.id,
      name: display.name,
      full_name: display.name,
      designation: display.designation,
      photo_url: staffRow.photo_url ?? null,
    };
  }
  return null;
}

export async function portalSnapshot(
  i: Identity,
  portal: "student" | "teacher",
  requested?: string | null,
) {
  const allowedRoles = [
    ...(portal === "student" ? studentRoles : teacherRoles),
    "super_admin",
    "admin",
    "muhtamim",
  ];
  if (!hasRole(i, allowedRoles))
    return null;
  const profile = {
    id: i.user.id,
    madrasa_id: i.tenant,
    role: i.userRow.role,
    full_name: i.userRow.full_name,
  };
  // Madrasa identity for portal headers/drawers (logo included).
  // Fail-soft: a lookup hiccup must not break the whole snapshot.
  let madrasa: { id: string; name: string | null; logo_url: string | null } = {
    id: i.tenant,
    name: null,
    logo_url: null,
  };
  try {
    const { data } = await i.db
      .from("madrasas")
      .select("id,name,logo_url")
      .eq("id", i.tenant)
      .maybeSingle();
    if (data) madrasa = { id: data.id, name: data.name ?? null, logo_url: data.logo_url ?? null };
  } catch {
    // keep the id-only fallback above
  }
  const base = {
    version: 1,
    portal,
    is_admin_preview: false,
    profile,
    madrasa,
    students: [] as any[],
    classes: [] as any[],
    active_student: null as any,
    attendance: [] as any[],
    fees: [] as any[],
    fee_invoices: [] as any[],
    fee_payments: [] as any[],
    fee_discounts: [] as any[],
    exams: [] as any[],
    exam_results: [] as any[],
    exam_summaries: [] as any[],
    hifz_logs: [] as any[],
    hifz_profiles: [],
    hifz_weekly_sabina: [],
    hifz_special_sabina: [],
    hifz_listeners: [] as any[],
    kitab_logs: [] as any[],
    health_records: [] as any[],
    emergency_phone: "",
    notices: [] as any[],
    routines: [] as any[],
    holidays: [] as any[],
    assignments: [] as any[],
  };
  if (portal === "teacher") {
    const s = await teacherScope(i);
    const [schedule, students, news, exams] = await Promise.all([
      teacherSchedule(i, s),
      teacherStudents(i, s),
      notices(
        i.db,
        i.tenant,
        "Teachers",
        s.classes.map((c) => c.id),
        portalHolidays(s.meta.academic_holidays, s.classes),
      ),
      rows(() =>
        i.db
          .from("exams")
          .select("*")
          .eq("madrasa_id", i.tenant)
          .order("start_date", { ascending: false }),
      ),
    ]);
    const ids = students.map((s) => s.id);
    const [attendance, hifz, kitab_logs, listeners] = await Promise.all([
      childLogs(i.db, i.tenant, "attendance", ids),
      readHifz(i.db, i.tenant, students, s.meta.student_profiles),
      childLogs(i.db, i.tenant, "kitab_logs", ids),
      rows(() =>
        i.db
          .from("teachers")
          .select("id,first_name,last_name")
          .eq("madrasa_id", i.tenant),
      ),
    ]);
    const marks: any[] = [],
      subjects: any[] = [];
    for (const exam of exams) {
      const entry = await teacherExamData(i, s, exam, students);
      marks.push(...entry.marks);
      subjects.push(...entry.subjects);
    }
    const teacher = projectSnapshotTeacher(s.teacher, s.staff, s.display);
    return {
      ...base,
      is_admin_preview: Boolean(s.isAdminPreview),
      exam_results: marks,
      exam_subjects: subjects,
      teacher,
      profile: {
        ...profile,
        teacher,
        exam_subjects: subjects,
        assigned_subjects: schedule.assignedSubjects,
        in_charge_classes: schedule.inChargeClasses,
      },
      assigned_subjects: schedule.assignedSubjects,
      in_charge_classes: schedule.inChargeClasses,
      students,
      classes: s.classes,
      routines: schedule.routines,
      notices: news.slice(0, PORTAL_NOTICES_LIMIT),
      exams: await withExamLocks(i.tenant, exams, s.meta),
      attendance: attendance.slice(0, PORTAL_LOGS_LIMIT),
      ...hifz,
      hifz_listeners: listeners,
      kitab_logs: kitab_logs.slice(0, PORTAL_LOGS_LIMIT),
      holidays: portalHolidays(s.meta.academic_holidays, s.classes).slice(0, PORTAL_NOTICES_LIMIT),
      assignments: realAssignments(s.meta.assignments)
        .filter((a) => s.classes.some((c) => c.id === a.class_id))
        .slice(0, PORTAL_NOTICES_LIMIT),
    };
  }
  const {
    students: rawStudents,
    child: rawChild,
    meta,
    isAdminPreview,
  } = await linkedStudents(i, requested);
  const child = rawChild ? sanitizePortalStudentRecord(rawChild) : null;
  const students = rawStudents.map((st) =>
    child && st.id === child.id
      ? sanitizePortalStudentRecord(st)
      : projectStudentPortalSibling(st),
  );
  if (!child) return { ...base, is_admin_preview: Boolean(isAdminPreview), students };
  const ids = [child.id],
    classIds = child.class_id ? [child.class_id] : [];
  const [attendance, hifz, kitab_logs, timetable, news, exams, ledger, health] =
    await Promise.all([
      childLogs(i.db, i.tenant, "attendance", ids),
      readHifz(i.db, i.tenant, [child], meta.student_profiles, true),
      childLogs(i.db, i.tenant, "kitab_logs", ids),
      routines(i.db, i.tenant, classIds),
      notices(
        i.db,
        i.tenant,
        "Students",
        classIds,
        portalHolidays(
          meta.academic_holidays,
          child.classes ? [child.classes] : [],
        ),
      ),
      portalExams(i.db, i.tenant, meta, { publishedOnly: true }),
      studentLedger(i.db, i.tenant, child.id, meta),
      familyHealth(i.db, i.tenant, child.id, meta),
    ]);
  const results = [],
    summaries = [];
  for (const ex of exams.filter((e) => e.is_published === true)) {
    const { summary, merit, rawResults } = await studentExam(
      i.db,
      i.tenant,
      ex,
      child.id,
      meta,
    );
    // Mobile contract: each result row carries its exam title + subject
    // grade (raw exam_results rows have neither), else clients show a
    // generic "পরীক্ষা" with no grade.
    const gradeBySubject = new Map(
      (summary.subjects || []).map((s: any) => [s.subjectName, s.gradeLabel]),
    );
    results.push(
      ...rawResults.map((r: any) => ({
        ...r,
        exam_name: ex.title ?? null,
        grade: r.grade ?? gradeBySubject.get(r.subject_name) ?? null,
      })),
    );
    summaries.push({
      id: `${child.id}_${ex.id}`,
      student_id: child.id,
      exam_id: ex.id,
      exam_title: ex.title,
      exam_year: ex.year,
      has_marks: summary.hasMarks,
      is_published: true,
      total_obtained: summary.totalObtained,
      total_max: summary.totalMax,
      percentage: summary.percentage,
      gpa: summary.gpa,
      grade_label: summary.gradeLabel,
      grade_color: summary.gradeColor,
      is_passed: summary.isPassed,
      status_label: summary.statusLabel,
      failed_subject_count: summary.failedSubjectCount,
      subjects: summary.subjects,
      merit_position: merit.meritPosition,
      merit_label: merit.formattedPosition,
      formatted_merit: merit.formattedPosition,
      total_candidates: merit.totalCandidates,
      summary,
      merit,
    });
  }
  const classes = child.classes ? [child.classes] : [];
  const boundedPayments = ledger.payments.slice(0, PORTAL_LOGS_LIMIT);
  return {
    ...base,
    is_admin_preview: Boolean(isAdminPreview),
    students,
    classes,
    active_student: child,
    ...health,
    attendance: attendance.slice(0, PORTAL_LOGS_LIMIT),
    ...hifz,
    kitab_logs: kitab_logs.slice(0, PORTAL_LOGS_LIMIT),
    routines: timetable,
    notices: news.slice(0, PORTAL_NOTICES_LIMIT),
    exams,
    exam_results: results,
    exam_summaries: summaries,
    fees: boundedPayments.map((p) => ({
      ...p,
      amount: p.total_amount_received,
      fee_type: p.allocations
        ?.map((a: any) => a.fee_type_name)
        .filter(Boolean)
        .join(", "),
    })),
    fee_invoices: ledger.fees.slice(0, PORTAL_LOGS_LIMIT),
    fee_payments: boundedPayments,
    fee_discounts: ledger.discounts,
    total_paid: ledger.total_paid,
    total_due: ledger.total_due,
    holidays: portalHolidays(meta.academic_holidays, classes).slice(0, PORTAL_NOTICES_LIMIT),
    assignments: studentHomework(meta.assignments, child).slice(0, PORTAL_NOTICES_LIMIT),
  };
}
