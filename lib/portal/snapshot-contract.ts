import { resolveGradeRule, type GradeRule } from "../exam-grading";
// Pure projection helpers for the portal snapshot mobile contract.
// No DB access here: callers fetch tenant-scoped rows, these helpers only
// shape them, so tenant/privacy guards stay unit-testable.

export function strOrNull(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/** madrasas.address first, then the metadata address fields, else null. */
export function resolveMadrasaAddress(
  rowAddress: unknown,
  meta: Record<string, any> | null | undefined,
): string | null {
  return (
    strOrNull(rowAddress) ??
    strOrNull(meta?.address) ??
    strOrNull(meta?.madrasa_info?.address) ??
    null
  );
}

function joinedTeacher(row: Record<string, any>): Record<string, any> | null {
  const teacher = Array.isArray(row?.teachers) ? row.teachers[0] : row?.teachers;
  return teacher && typeof teacher === "object" ? teacher : null;
}

/**
 * Teacher name for one routine slot. The routines query is tenant-scoped,
 * but a corrupt/cross-tenant teacher_id must never surface another
 * tenant's teacher name, so the joined row's madrasa_id is verified too.
 */
export function routineTeacherName(
  row: Record<string, any>,
  tenant: string,
): string | null {
  if (!row?.teacher_id) return null;
  const teacher = joinedTeacher(row);
  if (!teacher) return null;
  if (teacher.madrasa_id && teacher.madrasa_id !== tenant) return null;
  if (teacher.id && String(teacher.id) !== String(row.teacher_id)) return null;
  return (
    strOrNull(
      [teacher.first_name, teacher.last_name].filter(Boolean).join(" "),
    ) ?? null
  );
}

export type PortalClassTeacher = {
  name: string;
  designation: string | null;
} | null;

/**
 * নিগরান/জিম্মাদার for the active child's class.
 * Candidate order: classes.class_teacher_id, classes.in_charge_teacher_id,
 * meta.class_teachers[class_id].teacher_id. `teacherRows` must come from a
 * tenant-scoped lookup (name + designation only, never phone); rows whose
 * madrasa_id does not match the tenant are rejected here as a second guard.
 * The tenant's own metadata name/designation is the fallback for a matching
 * candidate id. No candidate and no recorded name -> null, never invented.
 */
export function projectClassTeacher(args: {
  tenant: string;
  classRow: Record<string, any> | null | undefined;
  metaEntry: Record<string, any> | null | undefined;
  teacherRows: Record<string, any>[];
}): PortalClassTeacher {
  const { tenant, metaEntry } = args;
  const classRow =
    args.classRow && (!args.classRow.madrasa_id || args.classRow.madrasa_id === tenant)
      ? args.classRow
      : null;
  const metaName = strOrNull(metaEntry?.teacher_name);
  const metaDesignation =
    strOrNull(metaEntry?.teacher_designation) ?? strOrNull(metaEntry?.designation);
  const metaTeacherId = strOrNull(metaEntry?.teacher_id);

  const candidates: string[] = [];
  for (const raw of [
    classRow?.class_teacher_id,
    classRow?.in_charge_teacher_id,
    metaTeacherId,
  ]) {
    const id = strOrNull(raw);
    if (id && !candidates.includes(id)) candidates.push(id);
  }

  const byId = new Map<string, Record<string, any>>();
  for (const row of args.teacherRows || []) {
    if (!row?.id) continue;
    if (row.madrasa_id && row.madrasa_id !== tenant) continue;
    byId.set(String(row.id), row);
  }

  for (const candidate of candidates) {
    const row = byId.get(candidate);
    const rowName = row
      ? strOrNull([row.first_name, row.last_name].filter(Boolean).join(" "))
      : null;
    if (row && rowName) {
      return {
        name: rowName,
        designation:
          strOrNull(row.designation) ??
          (metaTeacherId === candidate ? metaDesignation : null),
      };
    }
    if (metaName && metaTeacherId === candidate) {
      return { name: metaName, designation: metaDesignation };
    }
  }
  // Metadata recorded a name without an id: that is still this tenant's
  // own assignment record for the class.
  if (!candidates.length && metaName) {
    return { name: metaName, designation: metaDesignation };
  }
  return null;
}

export type StudentAdmissionDetail = {
  admission_date: string | null;
  session_name: string | null;
  father_name: string | null;
  mother_name: string | null;
  guardian_relation: string | null;
  address: string | null;
  residential_status: string | null;
  previous_madrasa: string | null;
};

function dateOrNull(value: unknown): string | null {
  const raw = strOrNull(value);
  if (!raw) return null;
  // Explicit timestamps (e.g. a confirmed_at) project to their date part.
  return /^\d{4}-\d{2}-\d{2}T/.test(raw) ? raw.slice(0, 10) : raw;
}

/**
 * Admission detail for the ACTIVE linked child only (never siblings).
 * Sources: the hydrated student row, meta.student_profiles[child.id] and
 * meta.admissions[confirmed_student_id === child.id] of the same tenant.
 * admission_date comes only from an explicit admission_date/confirmed
 * field; created_at is never presented as the admission date.
 */
export function studentAdmissionDetail(
  child: Record<string, any>,
  meta: Record<string, any> | null | undefined,
  tenant: string,
): StudentAdmissionDetail {
  const profile = meta?.student_profiles?.[child.id] || {};
  const admission = (Array.isArray(meta?.admissions) ? meta.admissions : []).find(
    (a: any) =>
      a?.confirmed_student_id === child.id &&
      (!a.madrasa_id || a.madrasa_id === tenant),
  );
  return {
    admission_date:
      dateOrNull(child.admission_date) ??
      dateOrNull(profile.admission_date) ??
      dateOrNull(admission?.admission_date) ??
      dateOrNull(admission?.confirmed_at) ??
      dateOrNull(admission?.confirmed_date) ??
      null,
    session_name:
      strOrNull(admission?.session_name) ??
      strOrNull(child.session_name) ??
      strOrNull(profile.session_name) ??
      null,
    father_name:
      strOrNull(child.father_name) ?? strOrNull(admission?.father_name) ?? null,
    mother_name:
      strOrNull(child.mother_name) ?? strOrNull(admission?.mother_name) ?? null,
    guardian_relation:
      strOrNull(child.guardian_relation) ??
      strOrNull(admission?.guardian_relation) ??
      null,
    address:
      strOrNull(child.address) ??
      strOrNull(admission?.present_address) ??
      strOrNull(admission?.permanent_address) ??
      strOrNull(admission?.address) ??
      null,
    residential_status:
      strOrNull(child.residential_status) ??
      strOrNull(profile.residential_status) ??
      strOrNull(admission?.residential_status) ??
      null,
    previous_madrasa:
      strOrNull(child.previous_madrasa) ??
      strOrNull(profile.previous_madrasa) ??
      strOrNull(admission?.previous_institution) ??
      strOrNull(admission?.previous_madrasa) ??
      null,
  };
}

// --- Exam result contract (grade / subject serial / position) ---


const SERIAL_FIELDS = [
  "subject_serial",
  "sort_order",
  "serial",
  "serial_no",
  "order_index",
  "display_order",
] as const;

function explicitSerial(row: Record<string, any>): number | null {
  for (const field of SERIAL_FIELDS) {
    const value = Number(row?.[field]);
    if (Number.isFinite(value) && value > 0) return Math.trunc(value);
  }
  return null;
}

const ROUTINE_DAY_ORDER: Record<string, number> = {
  Saturday: 0,
  Sunday: 1,
  Monday: 2,
  Tuesday: 3,
  Wednesday: 4,
  Thursday: 5,
  Friday: 6,
  শনিবার: 0,
  রবিবার: 1,
  সোমবার: 2,
  মঙ্গলবার: 3,
  বুধবার: 4,
  বৃহস্পতিবার: 5,
  শুক্রবার: 6,
};

function routineSubjectName(row: Record<string, any>): string | null {
  const joined = Array.isArray(row?.subjects) ? row.subjects[0] : row?.subjects;
  const name =
    strOrNull(joined?.name) ??
    (row?.item_type && row.item_type !== "SUBJECT"
      ? null
      : strOrNull(row?.subject_name));
  return name;
}

/**
 * Subject serials from the class routine: an explicit serial/order field
 * on a routine row wins; otherwise subjects are numbered by first
 * appearance in the week (Saturday first, then start_time), which is the
 * serial the routine itself presents. Keys are `id:<subject_id>` and
 * `name:<trimmed subject name>` so exam rows can match either way.
 */
export function routineSubjectSerials(
  routineRows: Record<string, any>[],
): Map<string, number> {
  const sorted = (routineRows || [])
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => row?.subject_id || routineSubjectName(row))
    .sort((a, b) => {
      const dayA = ROUTINE_DAY_ORDER[String(a.row.day_of_week)] ?? 7;
      const dayB = ROUTINE_DAY_ORDER[String(b.row.day_of_week)] ?? 7;
      if (dayA !== dayB) return dayA - dayB;
      const timeA = String(a.row.start_time || "");
      const timeB = String(b.row.start_time || "");
      if (timeA !== timeB) return timeA < timeB ? -1 : 1;
      return a.index - b.index;
    });
  const serials = new Map<string, number>();
  const assign = (row: Record<string, any>, serial: number) => {
    if (row.subject_id && !serials.has(`id:${row.subject_id}`))
      serials.set(`id:${row.subject_id}`, serial);
    const name = routineSubjectName(row);
    if (name && !serials.has(`name:${name}`)) serials.set(`name:${name}`, serial);
  };
  let maxExplicit = 0;
  for (const { row } of sorted) {
    const serial = explicitSerial(row);
    if (serial !== null) {
      assign(row, serial);
      maxExplicit = Math.max(maxExplicit, serial);
    }
  }
  let next = maxExplicit + 1;
  for (const { row } of sorted) {
    const known =
      (row.subject_id && serials.has(`id:${row.subject_id}`)) ||
      (routineSubjectName(row) && serials.has(`name:${routineSubjectName(row)}`));
    if (!known) assign(row, next++);
  }
  return serials;
}

export function subjectSerialFor(
  serials: Map<string, number>,
  row: Record<string, any>,
): number | null {
  if (row?.subject_id && serials.has(`id:${row.subject_id}`))
    return serials.get(`id:${row.subject_id}`)!;
  const name = strOrNull(row?.subject_name) ?? strOrNull(row?.subjectName);
  if (name && serials.has(`name:${name}`)) return serials.get(`name:${name}`)!;
  return null;
}

/** Serial ascending, unknown serials last, existing order otherwise stable. */
export function sortBySubjectSerial<T extends { subject_serial: number | null }>(
  rows: T[],
): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const serialA = a.row.subject_serial ?? Number.POSITIVE_INFINITY;
      const serialB = b.row.subject_serial ?? Number.POSITIVE_INFINITY;
      return serialA - serialB || a.index - b.index;
    })
    .map(({ row }) => row);
}

/**
 * Grade for one raw exam_results row, always computed when marks exist.
 * The summary only covers subjects defined in exam_subjects, so a raw
 * subject outside the definitions (e.g. প্রাক্টিকাল) or a name with stray
 * whitespace used to miss the grade map entirely. Falls back to the
 * existing web grade scale (the exam's configured rules) on the row's
 * own marks/total; no entered marks -> null.
 */
export function examResultGrade(
  row: Record<string, any>,
  summarySubjects: Record<string, any>[] | undefined,
  rules: GradeRule[] | null | undefined,
): string | null {
  const stored = strOrNull(row?.grade);
  if (stored) return stored;
  const name = strOrNull(row?.subject_name);
  const fromSummary = (summarySubjects || []).find(
    (s) => strOrNull(s?.subjectName) === name && s?.hasEntered,
  );
  const summaryLabel = strOrNull(fromSummary?.gradeLabel);
  if (summaryLabel && summaryLabel !== "—") return summaryLabel;
  if (row?.marks_obtained === null || row?.marks_obtained === undefined || row?.marks_obtained === "")
    return null;
  const obtained = Number(row.marks_obtained);
  if (!Number.isFinite(obtained)) return null;
  const total =
    Number(row.total_marks) > 0
      ? Number(row.total_marks)
      : Number(fromSummary?.totalMarks) > 0
        ? Number(fromSummary?.totalMarks)
        : 100;
  const passMarks =
    row.pass_marks !== null &&
    row.pass_marks !== undefined &&
    Number.isFinite(Number(row.pass_marks)) &&
    Number(row.pass_marks) >= 0
      ? Number(row.pass_marks)
      : 33;
  const percentage = total > 0 ? (Math.min(total, Math.max(0, obtained)) / total) * 100 : 0;
  return resolveGradeRule(percentage, rules ?? undefined, obtained < passMarks).label;
}

/**
 * exam_summaries[] entry. position/merit_position are the same class-scoped
 * merit rank (null when it cannot be computed: no marks, or failed), so
 * result cards never have to guess which field to read.
 */
export function projectExamSummary(args: {
  childId: string;
  exam: Record<string, any>;
  summary: Record<string, any>;
  merit: Record<string, any>;
  subjects: Record<string, any>[];
}) {
  const { childId, exam, summary, merit, subjects } = args;
  const position =
    typeof merit?.meritPosition === "number" ? merit.meritPosition : null;
  return {
    id: `${childId}_${exam.id}`,
    student_id: childId,
    exam_id: exam.id,
    exam_title: exam.title ?? null,
    exam_year: exam.year ?? null,
    has_marks: Boolean(summary.hasMarks),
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
    subjects,
    position,
    merit_position: position,
    merit_label: merit.formattedPosition,
    formatted_merit: merit.formattedPosition,
    total_candidates:
      typeof merit.totalCandidates === "number" ? merit.totalCandidates : 0,
    summary: { ...summary, subjects },
    merit,
  };
}
