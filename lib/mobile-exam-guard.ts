import { assertExamUnlocked } from "@/lib/lock-guards";
import { logAuditEvent } from "@/lib/audit-log";
import { mobileError, type MobileAuthContext, type MobileWriteCheck } from "@/lib/mobile-api";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { withTenantSerialLock } from "@/lib/document-serials";
import { publicationFlags } from "@/lib/portal/exams";
import { published } from "@/lib/portal/rules";
import { examCohort } from "@/lib/portal/cohort";
import { rows } from "@/lib/portal/queries";
import {
  enforceMobileOpPermission,
  isMobileAcademicAdmin,
  resolveMobileTeacherScope,
} from "@/lib/mobile-academic-guard";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EXAM_LOCK_FIELDS = [
  "is_locked",
  "locked_by",
  "locked_by_name",
  "locked_at",
  "lock_reason",
];
const EXAM_PUBLISH_FIELDS = [
  "status",
  "is_published",
  "published_at",
  "published_by",
  "publish_note",
];
const EXAM_ALLOWED_FIELDS = new Set([
  "madrasa_id",
  "title",
  "year",
  "start_date",
  "end_date",
]);
const RESULT_ALLOWED_FIELDS = new Set([
  "madrasa_id",
  "exam_id",
  "student_id",
  "subject_name",
  "marks_obtained",
  "total_marks",
  "written_marks",
  "oral_marks",
  "tutorial_marks",
  "attendance_marks",
  "remarks",
]);
const ROUTINE_ALLOWED_FIELDS = new Set([
  "madrasa_id",
  "exam_id",
  "class_id",
  "subject_id",
  "exam_date",
  "start_time",
  "end_time",
  "room_number",
]);

function isValidIsoDate(val: unknown): val is string {
  if (typeof val !== "string" || !ISO_DATE_RE.test(val.trim())) return false;
  const d = new Date(`${val.trim()}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(val.trim());
}

function parseStrictFiniteNumber(val: unknown): number | null {
  if (typeof val === "number") {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function normalizeComparableTime(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  const m = trimmed.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = m[3] ? Number(m[3]) : 0;
  if (h < 0 || h > 23 || min < 0 || min > 59 || sec < 0 || sec > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

async function checkExamUnlocked(tenant: string, examId: unknown) {
  if (typeof examId !== "string" || !examId.trim()) {
    return mobileError("পরীক্ষা নির্বাচন করুন।", 400, "INVALID_EXAM");
  }
  const lock = await assertExamUnlocked(tenant, examId);
  return lock.locked
    ? mobileError(lock.error, lock.code === "EXAM_LOCKED" ? 409 : 503, lock.code)
    : undefined;
}

export const guardMobileExam: MobileWriteCheck = async ({ db, tenant, id, operation, payload }) => {
  if (operation === "delete") {
    if (!id) return mobileError("পরীক্ষা আইডি আবশ্যক।", 400, "INVALID_EXAM");
    const { data: examRow, error } = await db
      .from("exams")
      .select("id, title, year, status")
      .eq("madrasa_id", tenant)
      .eq("id", id)
      .maybeSingle();
    if (error) return mobileError("পরীক্ষার তথ্য যাচাই করা যায়নি।", 503, "EXAM_LOOKUP_FAILED");
    if (!examRow) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");

    const locked = await checkExamUnlocked(tenant, id);
    if (locked) return locked;

    const meta = await getMadrasaMetadata(tenant, true);
    const flags = await publicationFlags(db, tenant, meta);
    if (published(flags, examRow)) {
      return mobileError(
        "প্রকাশিত পরীক্ষা মুছে ফেলা যাবে না। আগে প্রকাশনা স্থগিত করুন।",
        409,
        "EXAM_PUBLISHED",
      );
    }
    return undefined;
  }

  // Lock changes belong to the privileged, audited lock action, not generic staff CRUD.
  if (EXAM_LOCK_FIELDS.some((k) => k in payload)) {
    return mobileError(
      "লক পরিবর্তনের জন্য পরীক্ষা ফ্রিজ প্যানেল ব্যবহার করুন।",
      403,
      "LOCK_ACTION_REQUIRED",
    );
  }

  // Publication/status changes belong exclusively to the audited publish action.
  if (EXAM_PUBLISH_FIELDS.some((k) => k in payload)) {
    return mobileError(
      "পরীক্ষা প্রকাশ বা স্ট্যাটাস পরিবর্তনের জন্য ফলাফল প্রকাশ প্যানেল ব্যবহার করুন।",
      403,
      "PUBLISH_ACTION_REQUIRED",
    );
  }

  const forbiddenField = Object.keys(payload).find((k) => !EXAM_ALLOWED_FIELDS.has(k));
  if (forbiddenField) {
    return mobileError(
      `অননুমোদিত ফিল্ড গ্রহণযোগ্য নয়: ${forbiddenField}`,
      400,
      "FORBIDDEN_FIELD",
    );
  }

  if ("title" in payload) {
    const title = String(payload.title ?? "").trim();
    if (!title) return mobileError("পরীক্ষার নাম আবশ্যক।", 400, "VALIDATION_ERROR");
    payload.title = title;
  }
  if ("year" in payload && payload.year !== null && payload.year !== undefined) {
    const year = String(payload.year).trim();
    if (!year) return mobileError("পরীক্ষার বছর সঠিক নয়।", 400, "VALIDATION_ERROR");
    payload.year = year;
  }

  const startDate = payload.start_date;
  const endDate = payload.end_date;
  if (startDate !== undefined && startDate !== null && String(startDate).trim() !== "") {
    if (!isValidIsoDate(startDate)) {
      return mobileError("শুরুর তারিখ সঠিক নয় (YYYY-MM-DD)।", 400, "VALIDATION_ERROR");
    }
    payload.start_date = String(startDate).trim();
  }
  if (endDate !== undefined && endDate !== null && String(endDate).trim() !== "") {
    if (!isValidIsoDate(endDate)) {
      return mobileError("শেষের তারিখ সঠিক নয় (YYYY-MM-DD)।", 400, "VALIDATION_ERROR");
    }
    payload.end_date = String(endDate).trim();
  }
  if (
    typeof payload.start_date === "string" &&
    typeof payload.end_date === "string" &&
    payload.start_date > payload.end_date
  ) {
    return mobileError("শেষের তারিখ শুরুর তারিখের আগে হতে পারবে না।", 400, "VALIDATION_ERROR");
  }

  if (id) return checkExamUnlocked(tenant, id);
  return undefined;
};

const RESULT_ROLE_FALLBACK = new Set([
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
  "teacher",
  "ustad",
  "hifz_teacher",
  "hifz_supervisor",
  "exam_manager",
  "attendance_manager",
  "office_staff",
]);

/** marks.enter = create only, marks.edit = update, delete = its own tier. Explicit denial wins. */
function enforceResultOperation(
  ctx: MobileAuthContext | undefined,
  operation: "create" | "update" | "delete" | undefined
) {
  if (!ctx) return undefined;
  if (operation === "delete") {
    const denied = new Set(ctx.deniedPermissions || []);
    if (denied.has("exam.marks.delete")) {
      return mobileError("নম্বর মুছে ফেলার অনুমতি বাতিল করা হয়েছে।", 403, "PERMISSION_DENIED");
    }
    const hasDeletePerm = (ctx.permissions || []).includes("exam.marks.delete");
    if (!isMobileAcademicAdmin(ctx) && !hasDeletePerm) {
      return mobileError("নম্বর মুছে ফেলার আলাদা অনুমতি (exam.marks.delete) প্রয়োজন।", 403, "PERMISSION_DENIED");
    }
    return undefined;
  }
  return enforceMobileOpPermission(ctx, operation, {
    createPerms: ["exam.marks.enter"],
    updatePerms: ["exam.marks.edit"],
    roleFallback: RESULT_ROLE_FALLBACK,
    label: "পরীক্ষার নম্বর",
  });
}

/**
 * Teacher callers (incl. in-charge classes, same resolver as kitab) may only touch results
 * for students of their classes; subject-only assignees are limited to their subjects.
 * Admin/non-teacher callers are unchanged.
 */
async function enforceTeacherResultScope(
  db: any,
  tenant: string,
  ctx: MobileAuthContext | undefined,
  classId: string | null | undefined,
  subjectName: string
) {
  if (!ctx) return undefined;
  const scope = await resolveMobileTeacherScope(db, tenant, ctx, { includePortalScope: true });
  if (!scope.isTeacherScoped) return undefined;
  if (!classId || !scope.allowedClassIds.has(String(classId))) {
    return mobileError("এই জামাতের শিক্ষার্থীর নম্বর পরিবর্তনের অনুমতি আপনার নেই।", 403, "CLASS_SCOPE_DENIED");
  }
  if (scope.teacherId) {
    const [{ data: cls }, { data: tsRows }] = await Promise.all([
      db
        .from("classes")
        .select("id, class_teacher_id, in_charge_teacher_id")
        .eq("madrasa_id", tenant)
        .eq("id", classId)
        .maybeSingle(),
      db
        .from("teacher_subjects")
        .select("subject_id, subjects(name)")
        .eq("madrasa_id", tenant)
        .eq("teacher_id", scope.teacherId)
        .eq("class_id", classId),
    ]);
    const owns =
      String(cls?.class_teacher_id || "") === scope.teacherId ||
      String(cls?.in_charge_teacher_id || "") === scope.teacherId;
    const subjectRows: any[] = Array.isArray(tsRows) ? tsRows : [];
    if (!owns && subjectRows.length > 0) {
      const want = subjectName.trim().toLowerCase();
      const ok = subjectRows.some((r) => {
        const sub = Array.isArray(r.subjects) ? r.subjects[0] : r.subjects;
        return String(sub?.name || "").trim().toLowerCase() === want;
      });
      if (!ok) {
        return mobileError("এই বিষয়ের নম্বর পরিবর্তনের অনুমতি আপনার নেই।", 403, "SUBJECT_SCOPE_DENIED");
      }
    }
  }
  return undefined;
}

export const guardMobileResult: MobileWriteCheck = async ({ db, tenant, ctx, id, operation, payload }) => {
  const opDenied = enforceResultOperation(ctx, operation);
  if (opDenied) return opDenied;

  if (operation === "delete") {
    if (!id) return mobileError("রেকর্ড আইডি আবশ্যক।", 400, "INVALID_ID");
    const { data, error } = await db
      .from("exam_results")
      .select("id, exam_id, student_id, subject_name")
      .eq("madrasa_id", tenant)
      .eq("id", id)
      .maybeSingle();
    if (error) return mobileError("পরীক্ষার রেকর্ড যাচাই করা যায়নি।", 503, "EXAM_LOCK_UNAVAILABLE");
    if (!data) return mobileError("রেকর্ড পাওয়া যায়নি।", 404, "NOT_FOUND");
    const locked = await checkExamUnlocked(tenant, data.exam_id);
    if (locked) return locked;
    if (ctx) {
      const { data: stu } = await db
        .from("students")
        .select("id, class_id")
        .eq("madrasa_id", tenant)
        .eq("id", data.student_id)
        .maybeSingle();
      const scopeDenied = await enforceTeacherResultScope(
        db,
        tenant,
        ctx,
        stu?.class_id,
        String(data.subject_name || "")
      );
      if (scopeDenied) return scopeDenied;
    }
    return undefined;
  }

  const forbiddenField = Object.keys(payload).find((k) => !RESULT_ALLOWED_FIELDS.has(k));
  if (forbiddenField) {
    return mobileError(
      `অননুমোদিত ফিল্ড গ্রহণযোগ্য নয়: ${forbiddenField}`,
      400,
      "FORBIDDEN_FIELD",
    );
  }

  let existing: any = null;
  if (id) {
    const { data, error } = await db
      .from("exam_results")
      .select(
        "id, exam_id, student_id, subject_name, marks_obtained, total_marks, written_marks, oral_marks, tutorial_marks, attendance_marks"
      )
      .eq("madrasa_id", tenant)
      .eq("id", id)
      .maybeSingle();
    if (error) return mobileError("পরীক্ষার রেকর্ড যাচাই করা যায়নি।", 503, "EXAM_LOCK_UNAVAILABLE");
    if (!data) return mobileError("রেকর্ড পাওয়া যায়নি।", 404, "NOT_FOUND");
    existing = data;
    const blocked = await checkExamUnlocked(tenant, data.exam_id);
    if (blocked) return blocked;
  }

  const examId = String(payload.exam_id ?? existing?.exam_id ?? "").trim();
  const studentId = String(payload.student_id ?? existing?.student_id ?? "").trim();
  const subjectName = String(payload.subject_name ?? existing?.subject_name ?? "").trim();

  if (!examId || !studentId || !subjectName) {
    return mobileError("পরীক্ষা, শিক্ষার্থী এবং বিষয়ের নাম আবশ্যক।", 400, "VALIDATION_ERROR");
  }
  if ("subject_name" in payload) payload.subject_name = subjectName;

  if (!existing || examId !== existing.exam_id) {
    const blocked = await checkExamUnlocked(tenant, examId);
    if (blocked) return blocked;
  }

  const rawObtained = "marks_obtained" in payload ? payload.marks_obtained : existing?.marks_obtained;
  const rawTotal = "total_marks" in payload ? payload.total_marks : existing?.total_marks;
  const marksObtained = parseStrictFiniteNumber(rawObtained);
  const totalMarks = parseStrictFiniteNumber(rawTotal);

  if (
    marksObtained === null ||
    totalMarks === null ||
    totalMarks <= 0 ||
    marksObtained < 0 ||
    marksObtained > totalMarks
  ) {
    return mobileError("প্রাপ্ত নম্বর ও পূর্ণমান সঠিক নয়।", 400, "INVALID_MARKS_RANGE");
  }
  if ("marks_obtained" in payload) payload.marks_obtained = marksObtained;
  if ("total_marks" in payload) payload.total_marks = totalMarks;

  const compFields = ["written_marks", "oral_marks", "tutorial_marks", "attendance_marks"] as const;
  const effectiveParts: number[] = [];
  let anyCompPresent = false;
  for (const field of compFields) {
    const rawVal = field in payload ? payload[field] : existing?.[field];
    if (rawVal === null || rawVal === undefined || rawVal === "") {
      if (field in payload) payload[field] = null;
      continue;
    }
    const v = parseStrictFiniteNumber(rawVal);
    if (v === null || v < 0) {
      return mobileError("বিভাগভিত্তিক নম্বর সঠিক নয়।", 400, "INVALID_MARKS_RANGE");
    }
    if (field in payload) payload[field] = v;
    anyCompPresent = true;
    effectiveParts.push(v);
  }
  if (anyCompPresent && Math.abs(effectiveParts.reduce((a, b) => a + b, 0) - marksObtained) > 0.000001) {
    return mobileError("বিভাগভিত্তিক নম্বরের যোগফল মোট প্রাপ্ত নম্বরের সমান হতে হবে।", 400, "INVALID_MARKS_RANGE");
  }

  // Validate exam & student belong to the same tenant
  const [{ data: examRow, error: examErr }, { data: studentRow, error: studentErr }] = await Promise.all([
    db.from("exams").select("*").eq("madrasa_id", tenant).eq("id", examId).maybeSingle(),
    db.from("students").select("id, class_id").eq("madrasa_id", tenant).eq("id", studentId).maybeSingle(),
  ]);
  if (examErr || !examRow) {
    return mobileError("পরীক্ষাটি এই মাদ্রাসায় পাওয়া যায়নি।", 404, "INVALID_EXAM");
  }
  if (studentErr || !studentRow) {
    return mobileError("শিক্ষার্থী এই মাদ্রাসায় পাওয়া যায়নি।", 404, "INVALID_STUDENT");
  }

  // Validate subject & total_marks against configured exam_subjects for the student's exam cohort class
  const meta = await getMadrasaMetadata(tenant, true);
  const cohort = await examCohort(db, tenant, examRow, meta);
  const studentClassId = cohort(studentRow).class_id;
  if (!studentClassId) {
    return mobileError("শিক্ষার্থীর পরীক্ষার জামাত নির্ধারিত নেই।", 400, "COHORT_CLASS_MISSING");
  }
  const scopeDenied = await enforceTeacherResultScope(db, tenant, ctx, studentClassId, subjectName);
  if (scopeDenied) return scopeDenied;
  if (existing && (existing.student_id !== studentId || existing.subject_name !== subjectName)) {
    const { data: prevStu } =
      existing.student_id === studentId
        ? { data: studentRow }
        : await db
            .from("students")
            .select("id, class_id")
            .eq("madrasa_id", tenant)
            .eq("id", existing.student_id)
            .maybeSingle();
    const prevClassId = prevStu ? cohort(prevStu).class_id : null;
    const prevDenied = await enforceTeacherResultScope(
      db,
      tenant,
      ctx,
      prevClassId,
      String(existing.subject_name || "")
    );
    if (prevDenied) return prevDenied;
  }
  const defs = await rows(
    () =>
      db
        .from("exam_subjects")
        .select("subject_name, total_marks")
        .eq("madrasa_id", tenant)
        .eq("exam_id", examId)
        .eq("class_id", studentClassId),
    true,
  );
  if (
    defs.length > 0 &&
    !defs.some((d: any) => d.subject_name === subjectName && Number(d.total_marks) === totalMarks)
  ) {
    return mobileError("পরীক্ষার জামাত, বিষয় বা পূর্ণমান কনফিগারেশনের সাথে মিলছে না।", 400, "EXAM_SUBJECT_MISMATCH");
  }

  // Duplicate check on (exam_id, student_id, subject_name)
  const { data: dupRows, error: dupErr } = await db
    .from("exam_results")
    .select("id")
    .eq("madrasa_id", tenant)
    .eq("exam_id", examId)
    .eq("student_id", studentId)
    .eq("subject_name", subjectName);
  if (dupErr) return mobileError("নম্বরের ডুপ্লিকেট যাচাই করা যায়নি।", 503, "DUPLICATE_CHECK_FAILED");
  if ((dupRows || []).some((r: any) => r.id !== id)) {
    return mobileError("এই শিক্ষার্থীর এই বিষয়ের নম্বর ইতিমধ্যে সংরক্ষিত আছে।", 409, "DUPLICATE_EXAM_RESULT");
  }

  return undefined;
};

export const guardMobileExamRoutine: MobileWriteCheck = async ({ db, tenant, id, operation, payload }) => {
  if (operation === "delete") {
    if (!id) return mobileError("রুটিন আইডি আবশ্যক।", 400, "INVALID_ID");
    const { data, error } = await db
      .from("exam_routines")
      .select("id, exam_id")
      .eq("madrasa_id", tenant)
      .eq("id", id)
      .maybeSingle();
    if (error) return mobileError("রুটিন যাচাই করা যায়নি।", 503, "ROUTINE_LOOKUP_FAILED");
    if (!data) return mobileError("রুটিনটি খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    return checkExamUnlocked(tenant, data.exam_id);
  }

  const forbiddenField = Object.keys(payload).find((k) => !ROUTINE_ALLOWED_FIELDS.has(k));
  if (forbiddenField) {
    return mobileError(`অননুমোদিত ফিল্ড গ্রহণযোগ্য নয়: ${forbiddenField}`, 400, "FORBIDDEN_FIELD");
  }

  let existing: any = null;
  if (id) {
    const { data, error } = await db
      .from("exam_routines")
      .select("id, exam_id, class_id, subject_id, exam_date, start_time, end_time, room_number")
      .eq("madrasa_id", tenant)
      .eq("id", id)
      .maybeSingle();
    if (error) return mobileError("রুটিন যাচাই করা যায়নি।", 503, "ROUTINE_LOOKUP_FAILED");
    if (!data) return mobileError("রুটিনটি খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    existing = data;
    const blocked = await checkExamUnlocked(tenant, data.exam_id);
    if (blocked) return blocked;
  }

  const examId = String(payload.exam_id ?? existing?.exam_id ?? "").trim();
  const classId = String(payload.class_id ?? existing?.class_id ?? "").trim();
  const subjectId =
    payload.subject_id !== undefined ? String(payload.subject_id ?? "").trim() : String(existing?.subject_id ?? "").trim();
  const examDate = String(payload.exam_date ?? existing?.exam_date ?? "").trim();
  const startTime = String(payload.start_time ?? existing?.start_time ?? "").trim();
  const endTime = String(payload.end_time ?? existing?.end_time ?? "").trim();

  if (!examId || !classId || !examDate) {
    return mobileError("পরীক্ষা, জামাত এবং পরীক্ষার তারিখ আবশ্যক।", 400, "VALIDATION_ERROR");
  }
  if (!isValidIsoDate(examDate)) {
    return mobileError("পরীক্ষার তারিখ সঠিক নয় (YYYY-MM-DD)।", 400, "VALIDATION_ERROR");
  }
  if ("exam_date" in payload) payload.exam_date = examDate;

  if (!startTime || !endTime) {
    return mobileError("শুরুর সময় ও শেষের সময় আবশ্যক।", 400, "VALIDATION_ERROR");
  }
  const normStart = normalizeComparableTime(startTime);
  const normEnd = normalizeComparableTime(endTime);
  if (!normStart || !normEnd) {
    return mobileError("শুরুর সময় ও শেষের সময়ের ফরম্যাট সঠিক নয় (HH:MM)।", 400, "VALIDATION_ERROR");
  }
  if (normStart >= normEnd) {
    return mobileError("শেষের সময় শুরুর সময়ের পরে হতে হবে।", 400, "VALIDATION_ERROR");
  }

  if (!existing || examId !== existing.exam_id) {
    const blocked = await checkExamUnlocked(tenant, examId);
    if (blocked) return blocked;
  }

  const [{ data: examRow }, { data: classRow }] = await Promise.all([
    db.from("exams").select("id").eq("madrasa_id", tenant).eq("id", examId).maybeSingle(),
    db.from("classes").select("id").eq("madrasa_id", tenant).eq("id", classId).maybeSingle(),
  ]);
  if (!examRow || !classRow) {
    return mobileError("পরীক্ষা বা জামাত এই মাদ্রাসায় পাওয়া যায়নি।", 404, "INVALID_REFERENCE");
  }

  if (!subjectId || !UUID_RE.test(subjectId)) {
    return mobileError("বৈধ বিষয় (subject_id UUID) নির্বাচন আবশ্যক।", 400, "VALIDATION_ERROR");
  }
  const { data: subRow } = await db
    .from("subjects")
    .select("id")
    .eq("madrasa_id", tenant)
    .eq("id", subjectId)
    .maybeSingle();
  if (!subRow) {
    return mobileError("নির্বাচিত বিষয় এই মাদ্রাসায় পাওয়া যায়নি।", 404, "INVALID_REFERENCE");
  }

  let dupQuery = db
    .from("exam_routines")
    .select("id, subject_id")
    .eq("madrasa_id", tenant)
    .eq("exam_id", examId)
    .eq("class_id", classId)
    .eq("exam_date", examDate);
  if (subjectId) {
    dupQuery = dupQuery.eq("subject_id", subjectId);
  }
  const { data: dupRows, error: dupErr } = await dupQuery;
  if (dupErr) return mobileError("রুটিন ডুপ্লিকেট যাচাই করা যায়নি।", 503, "DUPLICATE_CHECK_FAILED");
  if ((dupRows || []).some((r: any) => r.id !== id)) {
    return mobileError("একই পরীক্ষা, জামাত, বিষয় ও তারিখে রুটিন ইতিমধ্যে রয়েছে।", 409, "DUPLICATE_EXAM_ROUTINE");
  }

  // Same-date time-overlap check for same class_id or same physical room_number
  const { data: sameDateRows, error: overlapErr } = await db
    .from("exam_routines")
    .select("id, class_id, start_time, end_time, room_number")
    .eq("madrasa_id", tenant)
    .eq("exam_date", examDate);
  if (overlapErr) {
    return mobileError("পরীক্ষার রুটিন সময় কনফ্লিক্ট যাচাই করা যায়নি।", 503, "CONFLICT_CHECK_FAILED");
  }
  const newRoom = String(payload.room_number ?? existing?.room_number ?? "").trim().toLowerCase();
  for (const r of sameDateRows || []) {
    if (id && String(r.id) === String(id)) continue;
    const rStart = normalizeComparableTime(r.start_time);
    const rEnd = normalizeComparableTime(r.end_time);
    if (!rStart || !rEnd) continue;
    if (!(normStart < rEnd && rStart < normEnd)) continue;

    if (String(r.class_id) === classId) {
      return mobileError(
        "এই জামাতে একই তারিখ ও সময়ে অন্য পরীক্ষার রুটিন নির্ধারিত আছে।",
        409,
        "EXAM_ROUTINE_CLASS_CONFLICT"
      );
    }
    const existingRoom = String(r.room_number || "").trim().toLowerCase();
    if (newRoom && existingRoom && newRoom === existingRoom) {
      return mobileError(
        "একই তারিখ ও সময়ে এই কক্ষে অন্য পরীক্ষার রুটিন নির্ধারিত আছে।",
        409,
        "EXAM_ROUTINE_ROOM_CONFLICT"
      );
    }
  }

  return undefined;
};

function actorMeta(ctx: MobileAuthContext) {
  return {
    madrasaId: ctx.madrasaId,
    actorId: ctx.userId,
    actorName: ctx.permCtx?.profile?.fullName || ctx.email || "স্টাফ",
    actorEmail: ctx.email || null,
    actorRole: ctx.role || null,
    module: "exams" as const,
  };
}

export async function auditMobileExamEvent(
  action: "EXAM_CREATED" | "EXAM_UPDATED" | "EXAM_DELETED",
  entityId: string,
  ctx: MobileAuthContext,
  row?: any,
) {
  await logAuditEvent({
    ...actorMeta(ctx),
    action,
    entityType: "exam",
    entityId,
    entityLabel: row?.title ? `${row.title}${row.year ? ` (${row.year})` : ""}` : entityId,
    summary:
      action === "EXAM_CREATED"
        ? `মোবাইল API থেকে পরীক্ষা তৈরি হয়েছে: ${row?.title || entityId}`
        : action === "EXAM_UPDATED"
          ? `মোবাইল API থেকে পরীক্ষা হালনাগাদ হয়েছে: ${row?.title || entityId}`
          : `মোবাইল API থেকে পরীক্ষা মুছে ফেলা হয়েছে (${entityId})।`,
    newValue: row || null,
    severity: action === "EXAM_DELETED" ? "CRITICAL" : "INFO",
  });
}

export async function auditMobileExamResultEvent(
  action: "EXAM_MARKS_ENTERED" | "EXAM_MARKS_UPDATED" | "EXAM_MARKS_DELETED",
  entityId: string,
  ctx: MobileAuthContext,
  row?: any,
) {
  await logAuditEvent({
    ...actorMeta(ctx),
    action,
    entityType: "exam_marks",
    entityId,
    entityLabel: row?.subject_name || entityId,
    summary:
      action === "EXAM_MARKS_ENTERED"
        ? `মোবাইল API থেকে পরীক্ষার নম্বর এন্ট্রি হয়েছে (${row?.subject_name || entityId})।`
        : action === "EXAM_MARKS_UPDATED"
          ? `মোবাইল API থেকে পরীক্ষার নম্বর সংশোধন হয়েছে (${row?.subject_name || entityId})।`
          : `মোবাইল API থেকে পরীক্ষার নম্বর মুছে ফেলা হয়েছে (${entityId})।`,
    newValue: row || null,
    severity: action === "EXAM_MARKS_ENTERED" ? "INFO" : "WARNING",
  });
}

export async function auditMobileExamRoutineEvent(
  action: "EXAM_ROUTINE_CREATED" | "EXAM_ROUTINE_UPDATED" | "EXAM_ROUTINE_DELETED",
  entityId: string,
  ctx: MobileAuthContext,
  row?: any,
) {
  await logAuditEvent({
    ...actorMeta(ctx),
    action,
    entityType: "exam_routine",
    entityId,
    entityLabel: row?.exam_date ? `${row.exam_date} (${row.start_time || ""})` : entityId,
    summary:
      action === "EXAM_ROUTINE_CREATED"
        ? `মোবাইল API থেকে পরীক্ষার রুটিন যুক্ত হয়েছে।`
        : action === "EXAM_ROUTINE_UPDATED"
          ? `মোবাইল API থেকে পরীক্ষার রুটিন হালনাগাদ হয়েছে।`
          : `মোবাইল API থেকে পরীক্ষার রুটিন মুছে ফেলা হয়েছে (${entityId})।`,
    newValue: row || null,
    severity: action === "EXAM_ROUTINE_DELETED" ? "WARNING" : "INFO",
  });
}

function examRoutineDedupeKey(r: {
  exam_id?: unknown;
  class_id?: unknown;
  subject_id?: unknown;
  exam_date?: unknown;
}): string {
  return `${String(r.exam_id || "")}:${String(r.class_id || "")}:${String(r.subject_id || "")}:${String(r.exam_date || "")}`;
}

/**
 * Promotes legacy `madrasas.metadata.exam_routines` rows into canonical SQL `exam_routines`
 * (deduplicated by exam:class:subject:date) and persists deletion of the metadata key via `deleteKeys`.
 * Fail-soft: any row that cannot be inserted into SQL remains in metadata so nothing is lost.
 */
export async function promoteLegacyExamRoutines(
  madrasaId: string,
  db: any
): Promise<{ promoted: number; remaining: any[] }> {
  if (!madrasaId || !db) return { promoted: 0, remaining: [] };

  return await withTenantSerialLock(`${madrasaId}:exam_routines_migrate`, async () => {
    let meta: Record<string, any>;
    try {
      meta = await getMadrasaMetadata(madrasaId, true);
    } catch {
      return { promoted: 0, remaining: [] };
    }

    if (!("exam_routines" in meta)) {
      return { promoted: 0, remaining: [] };
    }

    const legacyList = Array.isArray(meta.exam_routines) ? meta.exam_routines : [];
    if (legacyList.length === 0) {
      delete meta.exam_routines;
      try {
        await saveMadrasaMetadata(madrasaId, meta, { deleteKeys: ["exam_routines"] });
      } catch {
        // Non-blocking cleanup
      }
      return { promoted: 0, remaining: [] };
    }

    const { data: existingSql, error: sqlFetchErr } = await db
      .from("exam_routines")
      .select("exam_id, class_id, subject_id, exam_date")
      .eq("madrasa_id", madrasaId);

    if (sqlFetchErr) {
      return { promoted: 0, remaining: legacyList };
    }

    const seenKeys = new Set<string>(
      (Array.isArray(existingSql) ? existingSql : []).map((r: any) => examRoutineDedupeKey(r))
    );

    let promoted = 0;
    const remaining: any[] = [];

    for (const raw of legacyList) {
      if (!raw || typeof raw !== "object") continue;
      const examId = String(raw.exam_id || "").trim();
      const classId = String(raw.class_id || "").trim();
      const examDate = String(raw.exam_date || "").trim();
      const startTime = String(raw.start_time || "").trim();
      const endTime = String(raw.end_time || "").trim();
      const subjectId = raw.subject_id ? String(raw.subject_id).trim() : null;
      const roomNumber = String(raw.room_number || "").trim();

      if (!examId || !classId || !examDate || !startTime || !endTime) {
        remaining.push(raw);
        continue;
      }

      const key = examRoutineDedupeKey({
        exam_id: examId,
        class_id: classId,
        subject_id: subjectId,
        exam_date: examDate,
      });

      if (seenKeys.has(key)) {
        // Already present in SQL — drop duplicate legacy copy
        continue;
      }

      const insertRow: Record<string, any> = {
        madrasa_id: madrasaId,
        exam_id: examId,
        class_id: classId,
        subject_id: subjectId,
        exam_date: examDate,
        start_time: startTime,
        end_time: endTime,
        room_number: roomNumber,
      };
      if (raw.id && UUID_RE.test(String(raw.id))) {
        insertRow.id = String(raw.id);
      }

      const { error: insErr } = await db.from("exam_routines").insert(insertRow);
      if (!insErr || insErr.code === "23505") {
        seenKeys.add(key);
        if (!insErr) promoted++;
      } else {
        remaining.push(raw);
      }
    }

    if (remaining.length === 0) {
      delete meta.exam_routines;
      try {
        await saveMadrasaMetadata(madrasaId, meta, { deleteKeys: ["exam_routines"] });
      } catch {
        // Non-blocking
      }
    } else if (remaining.length < legacyList.length) {
      meta.exam_routines = remaining;
      try {
        await saveMadrasaMetadata(madrasaId, meta);
      } catch {
        // Non-blocking
      }
    }

    return { promoted, remaining };
  });
}
