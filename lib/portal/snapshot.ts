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
import { portalExams, publicationFlags, studentExam } from "./exams";
import { published } from "./rules";
import { toDhakaDateString } from "@/lib/date-utils";
import {
  dayNameForDate,
  teacherExamRoutines,
  teacherHomeKpi,
  teacherMarksSummary,
  teacherTodayRoutine,
} from "./teacher-home";
import { studentLedger } from "./ledger";
import { getMadrasaMetadata } from "@/lib/sessions";
import { fetchMadrasaLogoUrl, sanitizeMadrasaLogoUrl } from "@/lib/madrasa-logo";
import {
  examResultGrade,
  projectClassTeacher,
  projectExamSummary,
  resolveMadrasaAddress,
  routineSubjectSerials,
  sortBySubjectSerial,
  studentAdmissionDetail,
  subjectSerialFor,
  type PortalClassTeacher,
} from "./snapshot-contract";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * নিগরান/জিম্মাদার of the active child's class. The teachers lookup is
 * tenant-scoped and reads name + designation only (never phone);
 * projectClassTeacher re-verifies tenant and falls back to this tenant's
 * metadata assignment. Fail-soft: a lookup hiccup must not break the
 * snapshot, and an unresolvable assignment is null, never invented.
 */
async function resolvePortalClassTeacher(
  i: Identity,
  child: Record<string, any>,
  meta: Record<string, any>,
): Promise<PortalClassTeacher> {
  const classRow = Array.isArray(child.classes)
    ? child.classes[0]
    : child.classes;
  const metaEntry = child.class_id
    ? meta?.class_teachers?.[child.class_id]
    : undefined;
  const candidateIds = [
    classRow?.class_teacher_id,
    classRow?.in_charge_teacher_id,
    metaEntry?.teacher_id,
  ]
    .map((v) => (typeof v === "string" ? v.trim() : ""))
    // Non-UUID ids (staff-directory aliases) would make the uuid column
    // query error out wholesale; the metadata fallback covers those.
    .filter((v) => UUID_RE.test(v));
  let teacherRows: Record<string, any>[] = [];
  if (candidateIds.length) {
    try {
      const { data } = await i.db
        .from("teachers")
        .select("id,first_name,last_name,designation,madrasa_id")
        .eq("madrasa_id", i.tenant)
        .in("id", [...new Set(candidateIds)]);
      if (Array.isArray(data)) teacherRows = data;
    } catch {
      // keep the metadata fallback in projectClassTeacher
    }
  }
  return projectClassTeacher({
    tenant: i.tenant,
    classRow,
    metaEntry,
    teacherRows,
  });
}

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
      // teachers table has no photo column in practice; the uploaded
      // profile photo lives on the staff record (personal.photo_url).
      photo_url:
        teacherRow.photo_url ||
        staffRow?.photo_url ||
        staffRow?.personal?.photo_url ||
        null,
    };
  }
  if (staffRow) {
    return {
      id: staffRow.id,
      name: display.name,
      full_name: display.name,
      designation: display.designation,
      photo_url: staffRow.photo_url ?? staffRow.personal?.photo_url ?? null,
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
  // Madrasa identity for portal headers/drawers (logo + address included).
  // Fail-soft: a lookup hiccup must not break the whole snapshot.
  let madrasa: {
    id: string;
    name: string | null;
    address: string | null;
    logo_url: string | null;
  } = {
    id: i.tenant,
    name: null,
    address: null,
    logo_url: null,
  };
  try {
    let { data, error } = await i.db
      .from("madrasas")
      .select("id,name,address,logo_url")
      .eq("id", i.tenant)
      .maybeSingle();
    if (error) {
      // Older schemas may lack the address column; retry without it so
      // name/logo still resolve, then fall back to metadata below.
      ({ data } = await i.db
        .from("madrasas")
        .select("id,name,logo_url")
        .eq("id", i.tenant)
        .maybeSingle());
    }
    if (data) {
      madrasa = {
        id: data.id,
        name: data.name ?? null,
        address: resolveMadrasaAddress(data.address, null),
        logo_url: sanitizeMadrasaLogoUrl(data.logo_url),
      };
    }
    // The logo usually lives in metadata (meta.logo_url), not the column —
    // web settings write it only there, so a column-only read left the app
    // with the fallback icon. Load the same strict, request-cached metadata
    // linkedStudents / teacherScope already perform for this tenant when
    // either the address or a usable column logo is missing, then resolve
    // column -> meta -> website config through the shared resolver.
    let meta: Record<string, any> | null = null;
    if (!madrasa.address || !madrasa.logo_url) {
      meta = await getMadrasaMetadata(i.tenant, true).catch(() => null);
      if (!madrasa.address) {
        madrasa.address = resolveMadrasaAddress(null, meta as any);
      }
    }
    madrasa.logo_url = await fetchMadrasaLogoUrl(i.db, i.tenant, {
      columnLogoUrl: madrasa.logo_url,
      metaLogoUrl: meta?.logo_url,
      metaKnown: meta !== null,
    });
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
    const todayYmd = toDhakaDateString();
    const [attendance, todayAttendance, hifz, kitab_logs, listeners] =
      await Promise.all([
      childLogs(i.db, i.tenant, "attendance", ids),
      childLogs(i.db, i.tenant, "attendance", ids, todayYmd),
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
    // Teacher home DTOs: typed projections of the already-scoped rows
    // above (today routine, KPI, pending counts, marks summary, upcoming
    // exam routine, notice class names). Fail-soft: a projection hiccup
    // must not break the whole snapshot.
    const lockedExams = await withExamLocks(i.tenant, exams, s.meta);
    let examFlags: Record<string, any> = {};
    try {
      examFlags = await publicationFlags(i.db, i.tenant, s.meta);
    } catch {
      examFlags = { ...(s.meta.published_exams || {}) };
    }
    const teacherExams = lockedExams.map((e: any) => ({
      ...e,
      is_published: published(examFlags, e),
      published_at: examFlags[e.id]?.published_at ?? null,
    }));
    let examRoutineRows: any[] = [];
    try {
      if (s.classes.length) {
        examRoutineRows = await rows(
          () =>
            i.db
              .from("exam_routines")
              .select(
                "id,exam_id,class_id,subject_id,exam_date,start_time,end_time,room_number, subject:subjects(id,name), class:classes(id,name), exam:exams(id,title)",
              )
              .eq("madrasa_id", i.tenant)
              .in("class_id", s.classes.map((c) => c.id))
              .gte("exam_date", todayYmd)
              .order("exam_date"),
          true,
          "id",
          100,
        );
      }
    } catch {
      examRoutineRows = [];
    }
    const marksSummary = teacherMarksSummary({
      exams: teacherExams,
      subjects,
      marks,
      students,
      classes: s.classes,
    });
    const ownLeaveKeys = new Set(
      [i.user.id, s.teacher?.id, s.staff?.id, i.userRow.teacher_id]
        .filter(Boolean)
        .map(String),
    );
    const leavePending = (
      Array.isArray(s.meta.leave_applications)
        ? s.meta.leave_applications
        : []
    ).filter(
      (l: any) =>
        [l?.applicant_user_id, l?.applicant_id, l?.staff_id].some(
          (k) => k && ownLeaveKeys.has(String(k)),
        ) &&
        ["pending", "PENDING", "Pending"].includes(String(l?.status || "")),
    ).length;
    const classNameById = new Map(
      s.classes.map((c: any) => [String(c.id), c.name ?? null]),
    );
    const teacherNotices = news
      .slice(0, PORTAL_NOTICES_LIMIT)
      .map((n: any) => ({
        ...n,
        class_name: n.class_id
          ? (classNameById.get(String(n.class_id)) ?? null)
          : null,
      }));
    const home = {
      date: todayYmd,
      day_of_week: dayNameForDate(todayYmd),
      madrasa,
      teacher,
      today_routine: teacherTodayRoutine(schedule.routines, todayYmd),
      kpi: teacherHomeKpi({ students, attendance: todayAttendance, todayYmd }),
      pending: {
        marks_entry_pending: marksSummary.reduce(
          (sum, r) => sum + (r.is_locked ? 0 : r.pending_count),
          0,
        ),
        leave_pending: leavePending,
        attendance_unmarked: teacherHomeKpi({
          students,
          attendance: todayAttendance,
          todayYmd,
        }).unmarked,
      },
    };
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
      notices: teacherNotices,
      exams: teacherExams,
      home,
      today_routine: home.today_routine,
      kpi: home.kpi,
      marks_summary: marksSummary,
      result_summary: marksSummary,
      exam_routines: teacherExamRoutines({
        rows: examRoutineRows,
        classIds: s.classes.map((c) => c.id),
        todayYmd,
      }),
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
  const sanitizedChild = rawChild ? sanitizePortalStudentRecord(rawChild) : null;
  // Admission detail belongs to the active linked child only; siblings
  // keep the narrow projection without these fields (privacy).
  const child = sanitizedChild
    ? { ...sanitizedChild, ...studentAdmissionDetail(sanitizedChild, meta, i.tenant) }
    : null;
  const students = rawStudents.map((st) =>
    child && st.id === child.id
      ? { ...sanitizePortalStudentRecord(st), ...studentAdmissionDetail(st, meta, i.tenant) }
      : projectStudentPortalSibling(st),
  );
  if (!child)
    return {
      ...base,
      is_admin_preview: Boolean(isAdminPreview),
      students,
      class_teacher: null as PortalClassTeacher,
    };
  const classTeacher = await resolvePortalClassTeacher(i, child, meta);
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
  // Subject serial follows the class routine (explicit serial field if a
  // routine row carries one, else first appearance in the week).
  const subjectSerials = routineSubjectSerials(timetable);
  for (const ex of exams.filter((e) => e.is_published === true)) {
    const { summary, merit, rawResults, gradingRules } = await studentExam(
      i.db,
      i.tenant,
      ex,
      child.id,
      meta,
    );
    // Mobile contract: each result row carries its exam title, subject
    // grade and routine serial (raw exam_results rows have none of
    // these). Grade is computed per row: the summary only covers
    // exam_subjects definitions, so a subject outside them (e.g.
    // প্রাক্টিকাল) used to arrive gradeless.
    const examRows = sortBySubjectSerial(
      rawResults.map((r: any) => {
        const summarySubject = (summary.subjects || []).find(
          (s: any) =>
            String(s.subjectName || "").trim() ===
            String(r.subject_name || "").trim(),
        );
        const totalMarks =
          Number(r.total_marks) > 0
            ? Number(r.total_marks)
            : Number(summarySubject?.totalMarks) > 0
              ? Number(summarySubject.totalMarks)
              : 100;
        const obtained =
          r.marks_obtained === null || r.marks_obtained === undefined || r.marks_obtained === ""
            ? null
            : Number(r.marks_obtained);
        return {
          ...r,
          exam_name: ex.title ?? null,
          total_marks: totalMarks,
          percentage:
            obtained !== null && Number.isFinite(obtained) && totalMarks > 0
              ? Number(((obtained / totalMarks) * 100).toFixed(2))
              : null,
          grade: examResultGrade(r, summary.subjects, gradingRules),
          subject_serial: subjectSerialFor(subjectSerials, r),
        };
      }),
    );
    results.push(...examRows);
    const subjects = sortBySubjectSerial(
      (summary.subjects || []).map((s: any) => ({
        ...s,
        subject_serial: subjectSerialFor(subjectSerials, s),
      })),
    );
    summaries.push(
      projectExamSummary({ childId: child.id, exam: ex, summary, merit, subjects }),
    );
  }
  const classes = child.classes ? [child.classes] : [];
  const boundedPayments = ledger.payments.slice(0, PORTAL_LOGS_LIMIT);
  return {
    ...base,
    is_admin_preview: Boolean(isAdminPreview),
    students,
    classes,
    active_student: child,
    class_teacher: classTeacher,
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
