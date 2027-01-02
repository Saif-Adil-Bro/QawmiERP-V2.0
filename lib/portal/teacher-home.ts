/**
 * Teacher portal home DTO projections (pure, unit-testable).
 *
 * The mobile teacher home needs typed, ready-to-render shapes instead of
 * re-deriving them from the raw snapshot arrays on the phone: today's
 * routine slots, attendance KPI, pending-task counts, exam-wise marks
 * summary and upcoming exam routine. Everything here is a projection of
 * rows the snapshot already scoped to the teacher's own classes — no new
 * data source, no widening of scope.
 */

const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const BN_TO_EN_DAY: Record<string, string> = {
  রবিবার: "Sunday",
  সোমবার: "Monday",
  মঙ্গলবার: "Tuesday",
  বুধবার: "Wednesday",
  বৃহস্পতিবার: "Thursday",
  শুক্রবার: "Friday",
  শনিবার: "Saturday",
};

/** English day name for a YYYY-MM-DD date (calendar date, no TZ shift). */
export function dayNameForDate(ymd: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd || "")) return null;
  const d = new Date(`${ymd}T00:00:00Z`);
  if (!Number.isFinite(d.valueOf()) || d.toISOString().slice(0, 10) !== ymd)
    return null;
  return DAY_NAMES[d.getUTCDay()];
}

export function normalizeRoutineDay(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  if (BN_TO_EN_DAY[raw]) return BN_TO_EN_DAY[raw];
  const hit = DAY_NAMES.find((d) => d.toLowerCase() === raw.toLowerCase());
  return hit ?? null;
}

export type TeacherTodaySlot = {
  id: string | null;
  class_id: string | null;
  class_name: string | null;
  subject_id: string | null;
  subject_name: string | null;
  day_of_week: string | null;
  start_time: string | null;
  end_time: string | null;
  room: string | null;
  item_type: string;
};

/**
 * Today's slots from the teacher's (already scoped) routine rows.
 * day_of_week may be stored in English or Bengali; room comes from the
 * parsed clean_room so BREAK:/CUSTOM: metadata never leaks as a "room".
 */
export function teacherTodayRoutine(
  routines: any[],
  todayYmd: string,
): TeacherTodaySlot[] {
  const today = dayNameForDate(todayYmd);
  if (!today || !Array.isArray(routines)) return [];
  return routines
    .filter((r) => normalizeRoutineDay(r?.day_of_week) === today)
    .map((r) => ({
      id: r.id ?? null,
      class_id: r.class_id ?? null,
      class_name: r.class_name ?? r.classes?.name ?? null,
      subject_id: r.subject_id ?? null,
      subject_name:
        r.subject_name ?? r.subjects?.name ?? r.display_title ?? null,
      day_of_week: today,
      start_time: r.start_time ?? null,
      end_time: r.end_time ?? null,
      room: (r.clean_room ?? r.room_number ?? "") || null,
      item_type: String(r.item_type || "SUBJECT"),
    }))
    .sort((a, b) =>
      String(a.start_time || "").localeCompare(String(b.start_time || "")),
    );
}

export type TeacherHomeKpi = {
  date: string;
  total_students: number;
  present: number;
  absent: number;
  late: number;
  leave: number;
  marked: number;
  unmarked: number;
  attendance_percentage: number | null;
};

/**
 * Today KPI over the teacher's own roster. Attendance rows are the
 * snapshot's (own students only); only rows dated today count, and a
 * student counts once even if duplicate rows exist.
 */
export function teacherHomeKpi(args: {
  students: any[];
  attendance: any[];
  todayYmd: string;
}): TeacherHomeKpi {
  const roster = new Set(
    (args.students || []).map((s) => String(s?.id || "")).filter(Boolean),
  );
  const byStudent = new Map<string, string>();
  for (const row of args.attendance || []) {
    if (String(row?.date || "").slice(0, 10) !== args.todayYmd) continue;
    const sid = String(row?.student_id || "");
    if (!roster.has(sid) || byStudent.has(sid)) continue;
    byStudent.set(sid, String(row?.status || ""));
  }
  const count = (status: string) =>
    [...byStudent.values()].filter((s) => s === status).length;
  const present = count("Present");
  const absent = count("Absent");
  const late = count("Late");
  const leave = count("Leave");
  const marked = present + absent + late + leave;
  const counted = present + absent + late;
  return {
    date: args.todayYmd,
    total_students: roster.size,
    present,
    absent,
    late,
    leave,
    marked,
    unmarked: Math.max(0, roster.size - marked),
    attendance_percentage: counted
      ? Math.round(((present + late) * 100) / counted)
      : null,
  };
}

export type TeacherMarksSummaryRow = {
  exam_id: string;
  exam_name: string | null;
  exam_status: string | null;
  is_published: boolean;
  is_locked: boolean;
  class_id: string;
  class_name: string | null;
  subject_name: string;
  total_marks: number;
  pass_marks: number | null;
  total_students: number;
  entered_count: number;
  pending_count: number;
  average_marks: number | null;
  highest_marks: number | null;
  lowest_marks: number | null;
  pass_count: number | null;
};

/**
 * Exam-wise summary for the teacher's own class/subject grants.
 * `subjects` are the snapshot exam_subjects (own grants only), `marks`
 * the matching exam_results, `students` the own roster. A subject with
 * no definition row never appears; entered counts distinct students.
 */
export function teacherMarksSummary(args: {
  exams: any[];
  subjects: any[];
  marks: any[];
  students: any[];
  classes: any[];
  publishedByExamId?: Record<string, boolean>;
}): TeacherMarksSummaryRow[] {
  const examById = new Map(
    (args.exams || []).map((e) => [String(e?.id || ""), e]),
  );
  const className = new Map(
    (args.classes || []).map((c) => [String(c?.id || ""), c?.name ?? null]),
  );
  const rosterByClass = new Map<string, Set<string>>();
  for (const s of args.students || []) {
    const cid = String(s?.class_id || "");
    if (!cid || !s?.id) continue;
    if (!rosterByClass.has(cid)) rosterByClass.set(cid, new Set());
    rosterByClass.get(cid)!.add(String(s.id));
  }
  const out: TeacherMarksSummaryRow[] = [];
  for (const sub of args.subjects || []) {
    const examId = String(sub?.exam_id || "");
    const classId = String(sub?.class_id || "");
    const subjectName = String(sub?.subject_name || "").trim();
    if (!examId || !classId || !subjectName) continue;
    const exam = examById.get(examId);
    const roster = rosterByClass.get(classId) ?? new Set<string>();
    const entered = new Map<string, number>();
    for (const m of args.marks || []) {
      if (
        String(m?.exam_id || "") !== examId ||
        String(m?.subject_name || "").trim() !== subjectName ||
        !roster.has(String(m?.student_id || ""))
      )
        continue;
      const v = Number(m?.marks_obtained);
      if (m?.marks_obtained === null || m?.marks_obtained === undefined || !Number.isFinite(v))
        continue;
      entered.set(String(m.student_id), v);
    }
    const values = [...entered.values()];
    const totalMarks = Number(sub?.total_marks) > 0 ? Number(sub.total_marks) : 100;
    const passMarks =
      sub?.pass_marks === null || sub?.pass_marks === undefined
        ? null
        : Number(sub.pass_marks);
    out.push({
      exam_id: examId,
      exam_name: exam?.title ?? null,
      exam_status: exam?.status ?? null,
      is_published:
        args.publishedByExamId?.[examId] ??
        (exam?.is_published === true || exam?.status === "Published"),
      is_locked: exam?.is_locked === true,
      class_id: classId,
      class_name: className.get(classId) ?? null,
      subject_name: subjectName,
      total_marks: totalMarks,
      pass_marks: Number.isFinite(passMarks as number) ? passMarks : null,
      total_students: roster.size,
      entered_count: entered.size,
      pending_count: Math.max(0, roster.size - entered.size),
      average_marks: values.length
        ? Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2))
        : null,
      highest_marks: values.length ? Math.max(...values) : null,
      lowest_marks: values.length ? Math.min(...values) : null,
      pass_count:
        passMarks !== null && Number.isFinite(passMarks)
          ? values.filter((v) => v >= passMarks).length
          : null,
    });
  }
  return out.sort(
    (a, b) =>
      String(a.exam_name || "").localeCompare(String(b.exam_name || "")) ||
      String(a.class_name || "").localeCompare(String(b.class_name || "")) ||
      a.subject_name.localeCompare(b.subject_name),
  );
}

export type TeacherExamRoutineRow = {
  id: string | null;
  exam_id: string | null;
  exam_name: string | null;
  class_id: string | null;
  class_name: string | null;
  subject_id: string | null;
  subject_name: string | null;
  exam_date: string | null;
  start_time: string | null;
  end_time: string | null;
  room_number: string | null;
};

/** Upcoming exam routine projection (own classes only, date >= today). */
export function teacherExamRoutines(args: {
  rows: any[];
  classIds: string[];
  todayYmd: string;
  limit?: number;
}): TeacherExamRoutineRow[] {
  const own = new Set((args.classIds || []).map(String));
  return (args.rows || [])
    .filter(
      (r) =>
        own.has(String(r?.class_id || "")) &&
        String(r?.exam_date || "").slice(0, 10) >= args.todayYmd,
    )
    .map((r) => ({
      id: r.id ?? null,
      exam_id: r.exam_id ?? null,
      exam_name: r.exam?.title ?? r.exams?.title ?? r.exam_name ?? null,
      class_id: r.class_id ?? null,
      class_name: r.class?.name ?? r.classes?.name ?? r.class_name ?? null,
      subject_id: r.subject_id ?? null,
      subject_name:
        r.subject?.name ?? r.subjects?.name ?? r.subject_name ?? null,
      exam_date: r.exam_date ? String(r.exam_date).slice(0, 10) : null,
      start_time: r.start_time ?? null,
      end_time: r.end_time ?? null,
      room_number: r.room_number ?? null,
    }))
    .sort(
      (a, b) =>
        String(a.exam_date || "").localeCompare(String(b.exam_date || "")) ||
        String(a.start_time || "").localeCompare(String(b.start_time || "")),
    )
    .slice(0, args.limit && args.limit > 0 ? args.limit : 100);
}

/**
 * Extract the ID-card verification token from a scanned QR payload.
 * Web ID cards encode `{origin}/verify/{verification_id}`; a bare token
 * (typed fallback) is also accepted. Certificate QRs
 * (`/verify/certificate/{token}`) and card numbers are NOT attendance
 * credentials and return null.
 */
export function parseIdCardQrToken(payload: unknown): string | null {
  const raw = String(payload ?? "").trim();
  if (!raw || raw.length > 2048) return null;
  const clean = (v: string) => {
    let t = v.trim();
    try {
      t = decodeURIComponent(t);
    } catch {
      return null;
    }
    t = t.split(/[?#]/)[0].replace(/\/+$/, "");
    // verification_id: v_<32 hex> today; older tokens are opaque >=16.
    if (t.length < 16 || t.length > 128 || /[\s/\\]/.test(t)) return null;
    return t;
  };
  const verifyMatch = raw.match(/\/verify\/([^/?#\s]+)/i);
  if (verifyMatch) {
    if (verifyMatch[1].toLowerCase() === "certificate") return null;
    return clean(verifyMatch[1]);
  }
  if (/^https?:\/\//i.test(raw)) return null;
  return clean(raw);
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Face-scan attendance sends the student id the phone matched on device.
 * Only a well-formed UUID is accepted; scope/tenant are re-checked by the
 * route, so this is purely input hygiene.
 */
export function parseFaceScanStudentId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return UUID_RE.test(v) ? v.toLowerCase() : null;
}
