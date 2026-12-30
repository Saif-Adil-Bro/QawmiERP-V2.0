import { NextResponse } from "next/server";
import { logAuditEvent } from "@/lib/audit-log";
import { mobileError, type MobileAuthContext, type MobileWriteCheck } from "@/lib/mobile-api";
import { readJsonStore } from "@/lib/madrasa-store";
import { decodeRoutineMeta } from "@/lib/routine-helper";
import { toDhakaDateString } from "@/lib/date-utils";
import { normalizeKitabBookTitle } from "@/lib/syllabus";
import { ASSIGNMENT_TYPE_MAP, type AssignmentType } from "@/lib/assignmentTypes";
import { getMadrasaDailyClasses, getMadrasaSyllabuses, saveMadrasaDailyClasses, saveMadrasaSyllabuses } from "@/lib/syllabus-server";
import { deriveCommonSessionNote, deriveCommonSessionPageRange } from "@/lib/syllabus";
import { applyActiveFilter, isSoftDeleteCoreTable } from "@/lib/soft-delete";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const VALID_ROUTINE_DAYS = new Set([
  "saturday",
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "শনিবার",
  "রবিবার",
  "সোমবার",
  "মঙ্গলবার",
  "বুধবার",
  "বৃহস্পতিবার",
  "শুক্রবার",
]);

const ACADEMIC_ADMIN_ROLES = new Set(["super_admin", "admin", "muhtamim", "naib_muhtamim"]);
const TEACHER_ONLY_ROLES = new Set(["teacher", "ustad", "hifz_teacher", "hifz_supervisor"]);
const ROUTINE_ROLE_FALLBACK = new Set([
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
  "teacher",
  "ustad",
  "exam_manager",
  "office_staff",
]);
const KITAB_ROLE_FALLBACK = new Set([
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
  "teacher",
  "ustad",
  "hifz_teacher",
  "hifz_supervisor",
]);
const QUESTION_ROLE_FALLBACK = new Set([
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
  "exam_manager",
  "teacher",
  "ustad",
]);
const CLASS_SUBJECT_ROLE_FALLBACK = new Set([
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
  "office_staff",
]);
const SYLLABUS_ROLE_FALLBACK = new Set([
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
  "teacher",
  "ustad",
  "hifz_teacher",
  "hifz_supervisor",
  "exam_manager",
  "office_staff",
]);

const SESSION_ALLOWED_FIELDS = new Set([
  "madrasa_id",
  "name",
  "code",
  "hijri_year",
  "start_date",
  "end_date",
  "status",
  "is_active",
]);
const SESSION_STATUSES = new Set(["ACTIVE", "ARCHIVED"]);

const CLASS_ALLOWED_FIELDS = new Set([
  "madrasa_id",
  "name",
  "description",
]);

const CLASS_SUBJECT_ALLOWED_FIELDS = new Set([
  "madrasa_id",
  "class_id",
  "subject_id",
  "full_marks",
  "pass_marks",
  "is_optional",
]);

const SUBJECT_ALLOWED_FIELDS = new Set(["madrasa_id", "name", "code", "description"]);

const ROUTINE_ALLOWED_FIELDS = new Set([
  "madrasa_id",
  "class_id",
  "subject_id",
  "teacher_id",
  "day_of_week",
  "start_time",
  "end_time",
  "room_number",
  "routine_type",
]);

const KITAB_ALLOWED_FIELDS = new Set([
  "madrasa_id",
  "student_id",
  "log_date",
  "kitab_name",
  "page_from",
  "page_to",
  "performance_rating",
  "notes",
  "teacher_id",
]);

const QUESTION_ALLOWED_FIELDS = new Set([
  "madrasa_id",
  "class_id",
  "subject_id",
  "question_type",
  "question_text",
  "options",
  "marks",
  "chapter",
  "difficulty",
]);

const QUESTION_DIFFICULTIES = new Set(["easy", "medium", "hard"]);

const ASSIGNMENT_ALLOWED_FIELDS = new Set([
  "title",
  "description",
  "type",
  "type_bangla",
  "target_type",
  "class_id",
  "class_name",
  "student_id",
  "student_name",
  "student_roll",
  "subject_id",
  "subject_name",
  "image_urls",
  "assigned_date",
  "due_date",
  "status",
  "syllabus_id",
  "syllabus_book_name",
  "syllabus_topic_id",
  "syllabus_topic_ids",
  "page_from",
  "page_to",
  "kids_care",
  "attachment_url",
  "notes",
]);

const ASSIGNMENT_TYPES = new Set<string>(Object.keys(ASSIGNMENT_TYPE_MAP));
const ASSIGNMENT_TARGET_TYPES = new Set(["CLASS", "STUDENT"]);
const ASSIGNMENT_STATUSES = new Set(["ACTIVE", "COMPLETED", "ARCHIVED"]);

const SYLLABUS_ALLOWED_FIELDS = new Set([
  "title",
  "book_name",
  "class_id",
  "class_name",
  "subject_id",
  "subject_name",
  "session_id",
  "academic_year",
  "teacher_id",
  "teacher_name",
  "start_date",
  "end_date",
  "status",
  "chapters",
  "total_pages",
  "description",
]);
const SYLLABUS_STATUSES = new Set(["ACTIVE", "COMPLETED", "ARCHIVED", "DRAFT"]);

// Transient in-memory stash for kitab rows being deleted so afterDelete can reconcile syllabus progress.
const deletedKitabStash = new Map<
  string,
  { student_id: string; log_date: string; kitab_name: string }
>();

function isValidIsoDate(val: unknown): val is string {
  if (typeof val !== "string" || !ISO_DATE_RE.test(val.trim())) return false;
  const s = val.trim();
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

function normalizeComparableTime(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  const m = trimmed.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = m[3] ? Number(m[3]) : 0;
  if (h < 0 || h > 23 || min < 0 || min > 59 || sec < 0 || sec > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function timesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart < bEnd && bStart < aEnd;
}

function validateKitabPageRange(pageFrom: unknown, pageTo: unknown): string | null {
  const f = String(pageFrom ?? "").trim();
  const t = String(pageTo ?? "").trim();
  if (!f || !t) return null;
  if (/^-?\d+$/.test(f) && /^-?\d+$/.test(t)) {
    const fn = Number(f);
    const tn = Number(t);
    if (fn < 0 || tn < 0) return "পৃষ্ঠা নম্বর ঋণাত্মক হতে পারবে না।";
    if (fn > tn) return "শুরুর পৃষ্ঠা শেষের পৃষ্ঠার চেয়ে বড় হতে পারবে না।";
  }
  return null;
}

export function isMobileAcademicAdmin(ctx?: MobileAuthContext): boolean {
  return allCallerRoles(ctx).some((r) => ACADEMIC_ADMIN_ROLES.has(r));
}

function allCallerRoles(ctx?: MobileAuthContext): string[] {
  if (!ctx) return [];
  return Array.from(
    new Set(
      [ctx.role, ...(ctx.roles || []), String(ctx.userRow?.role || "")]
        .map((r) => String(r || "").toLowerCase())
        .filter(Boolean)
    )
  );
}

function isAdminLikeCaller(ctx?: MobileAuthContext): boolean {
  const roles = allCallerRoles(ctx);
  if (roles.some((r) => ACADEMIC_ADMIN_ROLES.has(r))) return true;
  if (ctx?.permissions?.includes("academic.manage")) return true;
  return false;
}

/**
 * Separates create vs update write permissions on mobile academic routes so a
 * create-only caller cannot PATCH/PUT and an edit-only caller cannot POST, while
 * honoring explicit denials even for admin/super_admin callers.
 */
export function enforceMobileOpPermission(
  ctx: MobileAuthContext | undefined,
  operation: "create" | "update" | "delete" | undefined,
  opts: {
    createPerms: string[];
    updatePerms: string[];
    roleFallback: Set<string>;
    label: string;
  }
): NextResponse | undefined {
  if (!ctx || (operation !== "create" && operation !== "update")) return undefined;
  const required = operation === "create" ? opts.createPerms : opts.updatePerms;
  const denied = new Set(ctx.deniedPermissions || []);
  const effective = new Set((ctx.permissions || []).filter((p) => !denied.has(p)));

  // 1. Explicit denial of all required operation permissions ALWAYS blocks (even super_admin)
  if (required.length > 0 && required.every((p) => denied.has(p))) {
    return mobileError(
      `${opts.label} ${operation === "create" ? "তৈরি" : "সম্পাদনা"} করার অনুমতি বাতিল করা হয়েছে।`,
      403,
      "PERMISSION_DENIED"
    );
  }

  // 2. Caller has an explicit non-denied required permission -> allowed
  if (required.some((p) => effective.has(p))) {
    return undefined;
  }

  // 3. Explicit denial of any required perm when no alternative allowed perm exists -> block
  if (required.some((p) => denied.has(p))) {
    return mobileError(
      `${opts.label} ${operation === "create" ? "তৈরি" : "সম্পাদনা"} করার অনুমতি নেই।`,
      403,
      "PERMISSION_DENIED"
    );
  }

  // 4. Admin-tier roles (when not explicitly denied above) -> allowed
  const roles = allCallerRoles(ctx);
  if (roles.some((r) => ACADEMIC_ADMIN_ROLES.has(r))) {
    return undefined;
  }

  // 5. If caller has explicit operation permissions from the opposite operation
  // (e.g., create-only trying update, or edit-only trying create), NEVER bleed via role fallback
  const opposite = operation === "create" ? opts.updatePerms : opts.createPerms;
  if (opposite.some((p) => effective.has(p))) {
    return mobileError(
      `${opts.label} ${operation === "create" ? "তৈরি" : "সম্পাদনা"} করার আলাদা অনুমতি (${required[0]}) প্রয়োজন।`,
      403,
      "PERMISSION_DENIED"
    );
  }

  // 6. Legacy role-only caller (no granular op permissions configured): check module role fallback
  if (roles.some((r) => opts.roleFallback.has(r))) {
    return undefined;
  }

  return mobileError(
    `${opts.label} ${operation === "create" ? "তৈরি" : "সম্পাদনা"} করার অনুমতি (${required[0]}) নেই।`,
    403,
    "PERMISSION_DENIED"
  );
}

export async function resolveMobileTeacherScope(
  db: any,
  tenant: string,
  ctx?: MobileAuthContext,
  options: { includePortalScope?: boolean } = {}
): Promise<{
  isTeacherScoped: boolean;
  teacherId: string | null;
  teacherName: string;
  allowedClassIds: Set<string>;
}> {
  const teacherName =
    ctx?.permCtx?.profile?.fullName ||
    ctx?.userRow?.full_name ||
    ctx?.email ||
    "উস্তাদ";

  if (!ctx) {
    return { isTeacherScoped: false, teacherId: null, teacherName, allowedClassIds: new Set() };
  }

  const roles = allCallerRoles(ctx);
  const hasAdminOrOffice =
    roles.some(
      (r) => ACADEMIC_ADMIN_ROLES.has(r) || r === "office_staff" || r === "exam_manager"
    ) || ctx.permissions.includes("academic.manage");

  // Always try to resolve teacher row (useful for server-derived teacher_id on kitab logs)
  let teacherId: string | null = null;
  try {
    const { data: tByUser } = await db
      .from("teachers")
      .select("id")
      .eq("madrasa_id", tenant)
      .eq("user_id", ctx.userId)
      .maybeSingle();
    if (tByUser?.id) {
      teacherId = String(tByUser.id);
    } else if (ctx.email) {
      const { data: tByEmail } = await db
        .from("teachers")
        .select("id")
        .eq("madrasa_id", tenant)
        .eq("email", ctx.email)
        .maybeSingle();
      if (tByEmail?.id) teacherId = String(tByEmail.id);
    }
  } catch {
    // Ignore optional lookup errors for admin callers
  }

  const isTeacherRole = roles.some((r) => TEACHER_ONLY_ROLES.has(r));
  if (hasAdminOrOffice || !isTeacherRole) {
    return { isTeacherScoped: false, teacherId, teacherName, allowedClassIds: new Set() };
  }

  const allowedClassIds = new Set<string>();
  if (teacherId) {
    const [{ data: ctClasses }, { data: tsRows }] = await Promise.all([
      db.from("classes").select("id").eq("madrasa_id", tenant).eq("class_teacher_id", teacherId),
      db
        .from("teacher_subjects")
        .select("class_id")
        .eq("madrasa_id", tenant)
        .eq("teacher_id", teacherId),
    ]);
    for (const c of ctClasses || []) {
      if (c?.id) allowedClassIds.add(String(c.id));
    }
    for (const r of tsRows || []) {
      if (r?.class_id) allowedClassIds.add(String(r.class_id));
    }
    try {
      const meta = await readJsonStore(tenant, "meta");
      const ctMap = (meta as any)?.class_teachers || {};
      for (const [cid, tid] of Object.entries(ctMap)) {
        if (String(tid) === teacherId) allowedClassIds.add(String(cid));
      }
    } catch {
      // Optional metadata fallback
    }
  }

  // Opt-in: also honour the portal teacher scope (in-charge + assigned classes),
  // the same resolver attendance/hifz use. Only ever adds classes; failures keep
  // the narrower set (fail-closed).
  if (options.includePortalScope && ctx?.permCtx && ctx.user && ctx.userRow) {
    try {
      const { teacherScope } = await import("@/lib/portal/identity");
      const portal = await teacherScope({
        db,
        tenant,
        user: ctx.user,
        userRow: ctx.userRow,
        perms: ctx.permCtx,
      });
      for (const c of portal.classes || []) {
        if (c?.id) allowedClassIds.add(String(c.id));
      }
    } catch {
      // keep existing scope
    }
  }

  return { isTeacherScoped: true, teacherId, teacherName, allowedClassIds };
}

async function verifyTenantRow(
  db: any,
  table: string,
  tenant: string,
  id: string
): Promise<boolean> {
  let q = db
    .from(table)
    .select("id")
    .eq("madrasa_id", tenant)
    .eq("id", id);
  if (isSoftDeleteCoreTable(table)) {
    q = applyActiveFilter(q);
  }
  const { data, error } = await q.maybeSingle();
  return !error && Boolean(data?.id);
}

async function countLinkedRows(
  db: any,
  table: string,
  tenant: string,
  column: string,
  value: string,
  optionalTable = false
): Promise<{ count: number; error: boolean }> {
  let q = db
    .from(table)
    .select("id", { count: "exact", head: true })
    .eq("madrasa_id", tenant)
    .eq(column, value);
  if (isSoftDeleteCoreTable(table)) {
    q = applyActiveFilter(q);
  }
  const { count, error } = await q;
  if (error) {
    const msg = String(error.message || "").toLowerCase();
    if (
      optionalTable &&
      (msg.includes("does not exist") || msg.includes("relation") || msg.includes("column"))
    ) {
      return { count: 0, error: false };
    }
    return { count: 0, error: true };
  }
  return { count: count || 0, error: false };
}

function actorAuditMeta(ctx: MobileAuthContext, module: string) {
  return {
    madrasaId: ctx.madrasaId,
    actorId: ctx.userId,
    actorName: ctx.permCtx?.profile?.fullName || ctx.email || "স্টাফ",
    actorEmail: ctx.email || null,
    actorRole: ctx.role || null,
    module,
  };
}

// ============================================================================
// 1. ACADEMIC SESSIONS
// ============================================================================
export const guardMobileSession: MobileWriteCheck = async ({
  db,
  tenant,
  ctx,
  id,
  operation,
  payload,
}) => {
  const opDenied = enforceMobileOpPermission(ctx, operation, {
    createPerms: ["session.create", "session.manage", "academic.create", "academic.manage"],
    updatePerms: ["session.edit", "session.manage", "academic.edit", "academic.manage"],
    roleFallback: ACADEMIC_ADMIN_ROLES,
    label: "শিক্ষাবর্ষ",
  });
  if (opDenied) return opDenied;

  if (operation === "delete") {
    if (!id) return mobileError("সেশন আইডি আবশ্যক।", 400, "INVALID_ID");
    const { data: row, error } = await db
      .from("academic_sessions")
      .select("id, name, is_active, status")
      .eq("madrasa_id", tenant)
      .eq("id", id)
      .maybeSingle();
    if (error) return mobileError("সেশন যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");
    if (!row) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    if (row.is_active === true || (row as any).is_current === true) {
      return mobileError(
        "বর্তমান সক্রিয় শিক্ষাবর্ষ মুছে ফেলা যাবে না। আগে অন্য শিক্ষাবর্ষ সক্রিয় করুন।",
        409,
        "ACTIVE_SESSION_DELETE_BLOCKED"
      );
    }

    const meta = await readJsonStore(tenant, "meta");
    const enrollments = Array.isArray(meta.enrollments) ? meta.enrollments : [];
    const syllabuses = Array.isArray(meta.syllabuses) ? meta.syllabuses : [];
    const linkedEnrollments = enrollments.filter(
      (e: any) => String(e?.session_id) === String(id)
    ).length;
    const linkedSyllabuses = syllabuses.filter(
      (s: any) => String(s?.session_id) === String(id)
    ).length;
    const examsCheck = await countLinkedRows(db, "exams", tenant, "session_id", id, true);
    if (examsCheck.error) {
      return mobileError("সেশনের যুক্ত ডেটা যাচাই করা যায়নি।", 503, "LINK_CHECK_FAILED");
    }
    const totalLinked = linkedEnrollments + linkedSyllabuses + examsCheck.count;
    if (totalLinked > 0) {
      return mobileError(
        `এই শিক্ষাবর্ষের সাথে ${totalLinked}টি রেকর্ড যুক্ত আছে — মুছে ফেলা যাবে না।`,
        409,
        "SESSION_HAS_LINKED_DATA"
      );
    }
    return undefined;
  }

  const forbidden = Object.keys(payload).find((k) => !SESSION_ALLOWED_FIELDS.has(k));
  if (forbidden) {
    return mobileError(`অননুমোদিত ফিল্ড গ্রহণযোগ্য নয়: ${forbidden}`, 400, "FORBIDDEN_FIELD");
  }

  let existing: any = null;
  if (id) {
    const { data, error } = await db
      .from("academic_sessions")
      .select("id, name, status, is_active, start_date, end_date")
      .eq("madrasa_id", tenant)
      .eq("id", id)
      .maybeSingle();
    if (error) return mobileError("সেশন যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");
    if (!data) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    existing = data;
  }

  const name = String(payload.name ?? existing?.name ?? "").trim();
  if (!name) return mobileError("শিক্ষাবর্ষের নাম আবশ্যক।", 400, "VALIDATION_ERROR");
  if ("name" in payload) payload.name = name;

  if ("status" in payload && payload.status !== undefined && payload.status !== null) {
    const status = String(payload.status).trim().toUpperCase();
    if (!SESSION_STATUSES.has(status)) {
      return mobileError("সেশনের স্ট্যাটাস অবশ্যই ACTIVE অথবা ARCHIVED হতে হবে।", 400, "INVALID_STATUS");
    }
    payload.status = status;
  }

  const effectiveStatus = String(payload.status ?? existing?.status ?? "ACTIVE").toUpperCase();
  const activating = payload.is_active === true || payload.is_current === true;
  if (activating && effectiveStatus === "ARCHIVED") {
    return mobileError("আর্কাইভ করা শিক্ষাবর্ষ সক্রিয় করা যাবে না।", 400, "ARCHIVED_SESSION");
  }

  const startDate = payload.start_date ?? existing?.start_date;
  const endDate = payload.end_date ?? existing?.end_date;
  if (startDate !== undefined && startDate !== null && String(startDate).trim() !== "") {
    if (!isValidIsoDate(startDate)) {
      return mobileError("শুরুর তারিখ সঠিক নয় (YYYY-MM-DD)।", 400, "VALIDATION_ERROR");
    }
    if ("start_date" in payload) payload.start_date = String(startDate).trim();
  }
  if (endDate !== undefined && endDate !== null && String(endDate).trim() !== "") {
    if (!isValidIsoDate(endDate)) {
      return mobileError("শেষের তারিখ সঠিক নয় (YYYY-MM-DD)।", 400, "VALIDATION_ERROR");
    }
    if ("end_date" in payload) payload.end_date = String(endDate).trim();
  }
  if (
    typeof startDate === "string" &&
    typeof endDate === "string" &&
    startDate.trim() &&
    endDate.trim() &&
    startDate.trim() > endDate.trim()
  ) {
    return mobileError("শেষের তারিখ শুরুর তারিখের আগে হতে পারবে না।", 400, "VALIDATION_ERROR");
  }

  // Duplicate session name check in tenant
  const { data: existingSessions, error: dupErr } = await db
    .from("academic_sessions")
    .select("id, name")
    .eq("madrasa_id", tenant);
  if (dupErr) return mobileError("শিক্ষাবর্ষের ডুপ্লিকেট যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");
  if (
    (existingSessions || []).some(
      (s: any) => s.id !== id && String(s.name || "").trim().toLowerCase() === name.toLowerCase()
    )
  ) {
    return mobileError("একই নামে শিক্ষাবর্ষ ইতিমধ্যে রয়েছে।", 409, "DUPLICATE_SESSION");
  }

  // Enforce single active/current session invariant
  if (activating) {
    let clearQ = db.from("academic_sessions").update({ is_active: false }).eq("madrasa_id", tenant);
    if (id) clearQ = clearQ.neq("id", id);
    const { error: clearErr } = await clearQ;
    if (clearErr) {
      return mobileError("পূর্বের সক্রিয় শিক্ষাবর্ষ আপডেট করা যায়নি।", 500, "SESSION_SYNC_FAILED");
    }
  }

  return undefined;
};

export async function auditMobileSessionEvent(
  action: "SESSION_CREATED" | "SESSION_UPDATED" | "SESSION_DELETED",
  entityId: string,
  ctx: MobileAuthContext,
  row?: any
) {
  await logAuditEvent({
    ...actorAuditMeta(ctx, "sessions"),
    action,
    entityType: "academic_session",
    entityId,
    entityLabel: row?.name || entityId,
    summary:
      action === "SESSION_CREATED"
        ? `মোবাইল API থেকে শিক্ষাবর্ষ তৈরি হয়েছে: ${row?.name || entityId}`
        : action === "SESSION_UPDATED"
          ? `মোবাইল API থেকে শিক্ষাবর্ষ হালনাগাদ হয়েছে: ${row?.name || entityId}`
          : `মোবাইল API থেকে শিক্ষাবর্ষ মুছে ফেলা হয়েছে (${entityId})।`,
    newValue: row || null,
    severity: action === "SESSION_DELETED" ? "CRITICAL" : "INFO",
  });
}

// ============================================================================
// 2. CLASSES
// ============================================================================
export const guardMobileClass: MobileWriteCheck = async ({
  db,
  tenant,
  ctx,
  id,
  operation,
  payload,
}) => {
  const opDenied = enforceMobileOpPermission(ctx, operation, {
    createPerms: ["academic.create", "academic.manage"],
    updatePerms: ["academic.edit", "academic.manage"],
    roleFallback: CLASS_SUBJECT_ROLE_FALLBACK,
    label: "জামাত",
  });
  if (opDenied) return opDenied;

  if (operation === "delete") {
    if (!id) return mobileError("জামাত আইডি আবশ্যক।", 400, "INVALID_ID");
    const exists = await verifyTenantRow(db, "classes", tenant, id);
    if (!exists) return mobileError("জামাতটি খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");

    const checks = await Promise.all([
      countLinkedRows(db, "students", tenant, "class_id", id),
      countLinkedRows(db, "class_subjects", tenant, "class_id", id, true),
      countLinkedRows(db, "teacher_subjects", tenant, "class_id", id, true),
      countLinkedRows(db, "routines", tenant, "class_id", id, true),
      countLinkedRows(db, "exam_routines", tenant, "class_id", id, true),
      countLinkedRows(db, "question_bank", tenant, "class_id", id, true),
    ]);
    if (checks.some((c) => c.error)) {
      return mobileError("জামাতের যুক্ত রেকর্ড যাচাই করা যায়নি।", 503, "LINK_CHECK_FAILED");
    }
    const meta = await readJsonStore(tenant, "meta");
    const metaLinked =
      (Array.isArray(meta.enrollments)
        ? meta.enrollments.filter((e: any) => String(e?.class_id) === String(id)).length
        : 0) +
      (Array.isArray(meta.syllabuses)
        ? meta.syllabuses.filter((s: any) => String(s?.class_id) === String(id)).length
        : 0) +
      (Array.isArray(meta.assignments)
        ? meta.assignments.filter((a: any) => String(a?.class_id) === String(id)).length
        : 0);

    const totalLinked = checks.reduce((sum, c) => sum + c.count, 0) + metaLinked;
    if (totalLinked > 0) {
      return mobileError(
        `এই জামাতের সাথে ${totalLinked}টি শিক্ষার্থী/রুটিন/বিষয়/সিলেবাস রেকর্ড যুক্ত আছে — আগে সেগুলো সরান।`,
        409,
        "CLASS_HAS_LINKED_RECORDS"
      );
    }
    return undefined;
  }

  const forbidden = Object.keys(payload).find((k) => !CLASS_ALLOWED_FIELDS.has(k));
  if (forbidden) {
    return mobileError(`অননুমোদিত ফিল্ড গ্রহণযোগ্য নয়: ${forbidden}`, 400, "FORBIDDEN_FIELD");
  }

  let existing: any = null;
  if (id) {
    const { data, error } = await db
      .from("classes")
      .select("id, name")
      .eq("madrasa_id", tenant)
      .eq("id", id)
      .maybeSingle();
    if (error) return mobileError("জামাত যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");
    if (!data) return mobileError("জামাতটি খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    existing = data;
  }

  const name = String(payload.name ?? existing?.name ?? "").trim();
  if (!name) return mobileError("জামাতের নাম আবশ্যক।", 400, "VALIDATION_ERROR");
  if ("name" in payload) payload.name = name;

  if (payload.class_teacher_id) {
    const okTeacher = await verifyTenantRow(
      db,
      "teachers",
      tenant,
      String(payload.class_teacher_id)
    );
    if (!okTeacher) {
      return mobileError("নির্বাচিত শ্রেণিশিক্ষক এই মাদ্রাসায় পাওয়া যায়নি।", 404, "INVALID_REFERENCE");
    }
  }

  const { data: allClasses, error: dupErr } = await db
    .from("classes")
    .select("id, name")
    .eq("madrasa_id", tenant);
  if (dupErr) return mobileError("জামাতের ডুপ্লিকেট যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");
  if (
    (allClasses || []).some(
      (c: any) => c.id !== id && String(c.name || "").trim().toLowerCase() === name.toLowerCase()
    )
  ) {
    return mobileError("এই নামে একটি জামাত ইতিমধ্যে রয়েছে।", 409, "DUPLICATE_CLASS");
  }

  return undefined;
};

export async function auditMobileClassEvent(
  action: "CLASS_CREATED" | "CLASS_UPDATED" | "CLASS_DELETED",
  entityId: string,
  ctx: MobileAuthContext,
  row?: any
) {
  await logAuditEvent({
    ...actorAuditMeta(ctx, "classes"),
    action,
    entityType: "class",
    entityId,
    entityLabel: row?.name || entityId,
    summary:
      action === "CLASS_CREATED"
        ? `মোবাইল API থেকে জামাত তৈরি হয়েছে: ${row?.name || entityId}`
        : action === "CLASS_UPDATED"
          ? `মোবাইল API থেকে জামাত হালনাগাদ হয়েছে: ${row?.name || entityId}`
          : `মোবাইল API থেকে জামাত মুছে ফেলা হয়েছে (${entityId})।`,
    newValue: row || null,
    severity: action === "CLASS_DELETED" ? "CRITICAL" : "INFO",
  });
}

// ============================================================================
// 3. CLASS-SUBJECTS
// ============================================================================
export const guardMobileClassSubject: MobileWriteCheck = async ({
  db,
  tenant,
  ctx,
  id,
  operation,
  payload,
}) => {
  const opDenied = enforceMobileOpPermission(ctx, operation, {
    createPerms: ["academic.create", "academic.manage"],
    updatePerms: ["academic.edit", "academic.manage"],
    roleFallback: CLASS_SUBJECT_ROLE_FALLBACK,
    label: "জামাতের বিষয়",
  });
  if (opDenied) return opDenied;

  if (operation === "delete") return undefined;

  const forbidden = Object.keys(payload).find((k) => !CLASS_SUBJECT_ALLOWED_FIELDS.has(k));
  if (forbidden) {
    return mobileError(`অননুমোদিত ফিল্ড গ্রহণযোগ্য নয়: ${forbidden}`, 400, "FORBIDDEN_FIELD");
  }

  const classId = String(payload.class_id || "").trim();
  const subjectId = String(payload.subject_id || "").trim();
  if (!classId || !subjectId) {
    return mobileError("class_id এবং subject_id আবশ্যক।", 400, "VALIDATION_ERROR");
  }

  const [classOk, subjectOk] = await Promise.all([
    verifyTenantRow(db, "classes", tenant, classId),
    verifyTenantRow(db, "subjects", tenant, subjectId),
  ]);
  if (!classOk || !subjectOk) {
    return mobileError("নির্বাচিত জামাত বা বিষয় এই মাদ্রাসায় পাওয়া যায়নি।", 404, "INVALID_REFERENCE");
  }

  const { data: dups, error: dupErr } = await db
    .from("class_subjects")
    .select("id")
    .eq("madrasa_id", tenant)
    .eq("class_id", classId)
    .eq("subject_id", subjectId);
  if (dupErr) return mobileError("ডুপ্লিকেট যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");
  if ((dups || []).some((r: any) => r.id !== id)) {
    return mobileError("এই জামাতে বিষয়টি ইতিমধ্যে যুক্ত আছে।", 409, "DUPLICATE_CLASS_SUBJECT");
  }
  return undefined;
};

// ============================================================================
// 4. SUBJECTS
// ============================================================================
export const guardMobileSubject: MobileWriteCheck = async ({
  db,
  tenant,
  ctx,
  id,
  operation,
  payload,
}) => {
  const opDenied = enforceMobileOpPermission(ctx, operation, {
    createPerms: ["academic.create", "academic.manage"],
    updatePerms: ["academic.edit", "academic.manage"],
    roleFallback: CLASS_SUBJECT_ROLE_FALLBACK,
    label: "বিষয়",
  });
  if (opDenied) return opDenied;

  if (operation === "delete") {
    if (!id) return mobileError("বিষয় আইডি আবশ্যক।", 400, "INVALID_ID");
    const exists = await verifyTenantRow(db, "subjects", tenant, id);
    if (!exists) return mobileError("বিষয়টি খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");

    const checks = await Promise.all([
      countLinkedRows(db, "class_subjects", tenant, "subject_id", id, true),
      countLinkedRows(db, "teacher_subjects", tenant, "subject_id", id, true),
      countLinkedRows(db, "routines", tenant, "subject_id", id, true),
      countLinkedRows(db, "exam_routines", tenant, "subject_id", id, true),
      countLinkedRows(db, "question_bank", tenant, "subject_id", id, true),
      countLinkedRows(db, "exam_papers", tenant, "subject_id", id, true),
    ]);
    if (checks.some((c) => c.error)) {
      return mobileError("বিষয়ের যুক্ত রেকর্ড যাচাই করা যায়নি।", 503, "LINK_CHECK_FAILED");
    }
    const meta = await readJsonStore(tenant, "meta");
    const metaLinked = Array.isArray(meta.syllabuses)
      ? meta.syllabuses.filter((s: any) => String(s?.subject_id) === String(id)).length
      : 0;
    const totalLinked = checks.reduce((sum, c) => sum + c.count, 0) + metaLinked;
    if (totalLinked > 0) {
      return mobileError(
        `এই বিষয়ের সাথে ${totalLinked}টি রেকর্ড যুক্ত আছে — আগে সেগুলো সরিয়ে নিন।`,
        409,
        "SUBJECT_HAS_LINKED_RECORDS"
      );
    }
    return undefined;
  }

  const forbidden = Object.keys(payload).find((k) => !SUBJECT_ALLOWED_FIELDS.has(k));
  if (forbidden) {
    return mobileError(`অননুমোদিত ফিল্ড গ্রহণযোগ্য নয়: ${forbidden}`, 400, "FORBIDDEN_FIELD");
  }

  let existing: any = null;
  if (id) {
    const { data, error } = await db
      .from("subjects")
      .select("id, name, code")
      .eq("madrasa_id", tenant)
      .eq("id", id)
      .maybeSingle();
    if (error) return mobileError("বিষয় যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");
    if (!data) return mobileError("বিষয়টি খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    existing = data;
  }

  const name = String(payload.name ?? existing?.name ?? "").trim();
  if (!name) return mobileError("বিষয়ের নাম আবশ্যক।", 400, "VALIDATION_ERROR");
  if ("name" in payload) payload.name = name;

  const code = String(payload.code ?? existing?.code ?? "").trim();
  if ("code" in payload) payload.code = code || null;

  const { data: allSubjects, error: dupErr } = await db
    .from("subjects")
    .select("id, name, code")
    .eq("madrasa_id", tenant);
  if (dupErr) return mobileError("বিষয়ের ডুপ্লিকেট যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");
  if (
    (allSubjects || []).some(
      (s: any) =>
        s.id !== id &&
        (String(s.name || "").trim().toLowerCase() === name.toLowerCase() ||
          (code && String(s.code || "").trim().toLowerCase() === code.toLowerCase()))
    )
  ) {
    return mobileError("একই নাম বা কোডের বিষয় ইতিমধ্যে রয়েছে।", 409, "DUPLICATE_SUBJECT");
  }

  return undefined;
};

export async function auditMobileSubjectEvent(
  action: "SUBJECT_CREATED" | "SUBJECT_UPDATED" | "SUBJECT_DELETED",
  entityId: string,
  ctx: MobileAuthContext,
  row?: any
) {
  await logAuditEvent({
    ...actorAuditMeta(ctx, "subjects"),
    action,
    entityType: "subject",
    entityId,
    entityLabel: row?.name || entityId,
    summary:
      action === "SUBJECT_CREATED"
        ? `মোবাইল API থেকে বিষয় তৈরি হয়েছে: ${row?.name || entityId}`
        : action === "SUBJECT_UPDATED"
          ? `মোবাইল API থেকে বিষয় হালনাগাদ হয়েছে: ${row?.name || entityId}`
          : `মোবাইল API থেকে বিষয় মুছে ফেলা হয়েছে (${entityId})।`,
    newValue: row || null,
    severity: action === "SUBJECT_DELETED" ? "CRITICAL" : "INFO",
  });
}

// ============================================================================
// 5. ROUTINES
// ============================================================================
export const guardMobileRoutine: MobileWriteCheck = async ({
  db,
  tenant,
  ctx,
  id,
  operation,
  payload,
}) => {
  const teacherScope = await resolveMobileTeacherScope(db, tenant, ctx);
  const opDenied = enforceMobileOpPermission(ctx, operation, {
    createPerms: ["routine.create"],
    updatePerms: ["routine.edit"],
    roleFallback: ROUTINE_ROLE_FALLBACK,
    label: "রুটিন",
  });
  if (opDenied) return opDenied;

  if (operation === "delete") {
    if (!id) return mobileError("রুটিন আইডি আবশ্যক।", 400, "INVALID_ID");
    const { data: existing, error } = await db
      .from("routines")
      .select("id, class_id")
      .eq("madrasa_id", tenant)
      .eq("id", id)
      .maybeSingle();
    if (error) return mobileError("রুটিন যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");
    if (!existing) return mobileError("রুটিনটি খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    if (teacherScope.isTeacherScoped && !teacherScope.allowedClassIds.has(String(existing.class_id))) {
      return mobileError("এই জামাতের রুটিন মুছে ফেলার অনুমতি আপনার নেই।", 403, "CLASS_SCOPE_DENIED");
    }
    return undefined;
  }

  const forbidden = Object.keys(payload).find((k) => !ROUTINE_ALLOWED_FIELDS.has(k));
  if (forbidden) {
    return mobileError(`অননুমোদিত ফিল্ড গ্রহণযোগ্য নয়: ${forbidden}`, 400, "FORBIDDEN_FIELD");
  }

  let existing: any = null;
  if (id) {
    const { data, error } = await db
      .from("routines")
      .select("id, class_id, subject_id, teacher_id, day_of_week, start_time, end_time, room_number, routine_type")
      .eq("madrasa_id", tenant)
      .eq("id", id)
      .maybeSingle();
    if (error) return mobileError("রুটিন যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");
    if (!data) return mobileError("রুটিনটি খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    existing = data;
    if (teacherScope.isTeacherScoped && !teacherScope.allowedClassIds.has(String(data.class_id))) {
      return mobileError("এই জামাতের রুটিন সম্পাদনার অনুমতি আপনার নেই।", 403, "CLASS_SCOPE_DENIED");
    }
  }

  const classId = String(payload.class_id ?? existing?.class_id ?? "").trim();
  const dayOfWeek = String(payload.day_of_week ?? existing?.day_of_week ?? "").trim();
  const routineType = String(payload.routine_type ?? existing?.routine_type ?? "Class").trim();
  const startTime = String(payload.start_time ?? existing?.start_time ?? "").trim();
  const endTime = String(payload.end_time ?? existing?.end_time ?? "").trim();
  const subjectId =
    payload.subject_id !== undefined
      ? String(payload.subject_id ?? "").trim() || null
      : existing?.subject_id || null;
  const teacherId =
    payload.teacher_id !== undefined
      ? String(payload.teacher_id ?? "").trim() || null
      : existing?.teacher_id || null;
  const roomNumber = String(payload.room_number ?? existing?.room_number ?? "").trim();

  if (!classId || !dayOfWeek || !VALID_ROUTINE_DAYS.has(dayOfWeek.toLowerCase())) {
    return mobileError("বৈধ জামাত এবং সপ্তাহের দিন আবশ্যক।", 400, "VALIDATION_ERROR");
  }
  if (teacherScope.isTeacherScoped && !teacherScope.allowedClassIds.has(classId)) {
    return mobileError("এই জামাতের রুটিন পরিবর্তনের অনুমতি আপনার নেই।", 403, "CLASS_SCOPE_DENIED");
  }

  const normStart = normalizeComparableTime(startTime);
  const normEnd = normalizeComparableTime(endTime);
  if (!normStart || !normEnd || normStart >= normEnd) {
    return mobileError("শুরুর সময় শেষের সময়ের আগে এবং বৈধ ফরম্যাটে হতে হবে (HH:MM)।", 400, "VALIDATION_ERROR");
  }

  const classOk = await verifyTenantRow(db, "classes", tenant, classId);
  if (!classOk) return mobileError("জামাতটি এই মাদ্রাসায় পাওয়া যায়নি।", 404, "INVALID_REFERENCE");

  if (subjectId) {
    const subOk = await verifyTenantRow(db, "subjects", tenant, subjectId);
    if (!subOk) return mobileError("বিষয়টি এই মাদ্রাসায় পাওয়া যায়নি।", 404, "INVALID_REFERENCE");
  }
  if (teacherId) {
    const tOk = await verifyTenantRow(db, "teachers", tenant, teacherId);
    if (!tOk) return mobileError("শিক্ষক এই মাদ্রাসায় পাওয়া যায়নি।", 404, "INVALID_REFERENCE");
  }

  // Time-overlap detection (class, teacher, physical room)
  if (routineType !== "OffDay") {
    const { data: sameDayRows, error: conflictErr } = await db
      .from("routines")
      .select("id, class_id, teacher_id, start_time, end_time, room_number")
      .eq("madrasa_id", tenant)
      .eq("day_of_week", dayOfWeek)
      .eq("routine_type", routineType);
    if (conflictErr) {
      return mobileError("রুটিন কনফ্লিক্ট যাচাই করা যায়নি।", 503, "CONFLICT_CHECK_FAILED");
    }

    const decodedNew = decodeRoutineMeta(roomNumber);
    const newRoom = decodedNew.room.trim().toLowerCase();

    for (const row of sameDayRows || []) {
      if (id && String(row.id) === String(id)) continue;
      const rStart = normalizeComparableTime(row.start_time);
      const rEnd = normalizeComparableTime(row.end_time);
      if (!rStart || !rEnd || !timesOverlap(normStart, normEnd, rStart, rEnd)) continue;

      if (String(row.class_id) === classId) {
        return mobileError(
          "এই জামাতে উল্লিখিত সময়ে ইতিমধ্যে অন্য রুটিন নির্ধারিত আছে।",
          409,
          "ROUTINE_CLASS_CONFLICT"
        );
      }
      if (teacherId && row.teacher_id && String(row.teacher_id) === teacherId) {
        return mobileError(
          "এই উস্তাদের উল্লিখিত সময়ে অন্য জামাতে ক্লাস নির্ধারিত আছে।",
          409,
          "ROUTINE_TEACHER_CONFLICT"
        );
      }
      const existingRoom = decodeRoutineMeta(row.room_number).room.trim().toLowerCase();
      if (newRoom && existingRoom && newRoom === existingRoom) {
        return mobileError(
          `কক্ষ "${decodedNew.room.trim()}" উল্লিখিত সময়ে অন্য জামাতের জন্য বরাদ্দ আছে।`,
          409,
          "ROUTINE_ROOM_CONFLICT"
        );
      }
    }
  }

  return undefined;
};

export async function auditMobileRoutineEvent(
  action: "ROUTINE_CREATED" | "ROUTINE_UPDATED" | "ROUTINE_DELETED",
  entityId: string,
  ctx: MobileAuthContext,
  row?: any
) {
  await logAuditEvent({
    ...actorAuditMeta(ctx, "routine"),
    action,
    entityType: "routine",
    entityId,
    entityLabel: row?.day_of_week ? `${row.day_of_week} (${row.start_time || ""})` : entityId,
    summary:
      action === "ROUTINE_CREATED"
        ? "মোবাইল API থেকে ক্লাস রুটিন যুক্ত হয়েছে।"
        : action === "ROUTINE_UPDATED"
          ? "মোবাইল API থেকে ক্লাস রুটিন হালনাগাদ হয়েছে।"
          : `মোবাইল API থেকে ক্লাস রুটিন মুছে ফেলা হয়েছে (${entityId})।`,
    newValue: row || null,
    severity: action === "ROUTINE_DELETED" ? "WARNING" : "INFO",
  });
}

// ============================================================================
// 6. KITAB LOGS (with student_id/teacher_id immutability + syllabus sync bridge)
// ============================================================================
export const guardMobileKitab: MobileWriteCheck = async ({
  db,
  tenant,
  ctx,
  id,
  operation,
  payload,
}) => {
  const opDenied = enforceMobileOpPermission(ctx, operation, {
    createPerms: ["kitab.create"],
    updatePerms: ["kitab.edit"],
    roleFallback: KITAB_ROLE_FALLBACK,
    label: "কিতাব লগ",
  });
  if (opDenied) return opDenied;

  const teacherScope = await resolveMobileTeacherScope(db, tenant, ctx, { includePortalScope: true });

  if (operation === "delete") {
    if (!id) return mobileError("কিতাব লগ আইডি আবশ্যক।", 400, "INVALID_ID");
    const { data: existing, error } = await db
      .from("kitab_logs")
      .select("id, student_id, log_date, kitab_name")
      .eq("madrasa_id", tenant)
      .eq("id", id)
      .maybeSingle();
    if (error) return mobileError("কিতাব লগ যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");
    if (!existing) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");

    if (teacherScope.isTeacherScoped) {
      const { data: stu } = await db
        .from("students")
        .select("class_id")
        .eq("madrasa_id", tenant)
        .eq("id", existing.student_id)
        .maybeSingle();
      if (!stu?.class_id || !teacherScope.allowedClassIds.has(String(stu.class_id))) {
        return mobileError("এই শিক্ষার্থীর কিতাব লগ মুছে ফেলার অনুমতি আপনার নেই।", 403, "CLASS_SCOPE_DENIED");
      }
    }

    deletedKitabStash.set(`${tenant}:${id}`, {
      student_id: String(existing.student_id),
      log_date: String(existing.log_date),
      kitab_name: String(existing.kitab_name || ""),
    });
    if (deletedKitabStash.size > 500) {
      const oldestKey = deletedKitabStash.keys().next().value;
      if (oldestKey) deletedKitabStash.delete(oldestKey);
    }
    return undefined;
  }

  // APK sends `date`; the column is `log_date`.
  if ("date" in payload) {
    if (payload.log_date === undefined || payload.log_date === null || payload.log_date === "") {
      payload.log_date = payload.date;
    }
    delete payload.date;
  }

  const forbidden = Object.keys(payload).find((k) => !KITAB_ALLOWED_FIELDS.has(k));
  if (forbidden) {
    return mobileError(`অননুমোদিত ফিল্ড গ্রহণযোগ্য নয়: ${forbidden}`, 400, "FORBIDDEN_FIELD");
  }

  let existing: any = null;
  if (id) {
    const { data, error } = await db
      .from("kitab_logs")
      .select("id, student_id, teacher_id, log_date, kitab_name, page_from, page_to")
      .eq("madrasa_id", tenant)
      .eq("id", id)
      .maybeSingle();
    if (error) return mobileError("কিতাব লগ যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");
    if (!data) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    existing = data;

    if (
      "student_id" in payload &&
      payload.student_id !== undefined &&
      String(payload.student_id) !== String(data.student_id)
    ) {
      return mobileError(
        "বিদ্যমান কিতাব লগে শিক্ষার্থী (student_id) পরিবর্তন করা যাবে না।",
        403,
        "IMMUTABLE_STUDENT_ID"
      );
    }
    if (
      "teacher_id" in payload &&
      payload.teacher_id !== undefined &&
      data.teacher_id &&
      String(payload.teacher_id) !== String(data.teacher_id)
    ) {
      return mobileError(
        "বিদ্যমান কিতাব লগে শিক্ষক (teacher_id) পরিবর্তন করা যাবে না।",
        403,
        "IMMUTABLE_TEACHER_ID"
      );
    }
    delete payload.student_id;
    delete payload.teacher_id;
  }

  const studentId = String(existing?.student_id ?? payload.student_id ?? "").trim();
  const kitabName = String(payload.kitab_name ?? existing?.kitab_name ?? "").trim();
  const logDate = String(payload.log_date ?? existing?.log_date ?? toDhakaDateString()).trim();
  const pageFrom = payload.page_from !== undefined ? payload.page_from : existing?.page_from;
  const pageTo = payload.page_to !== undefined ? payload.page_to : existing?.page_to;

  if (!studentId || !kitabName) {
    return mobileError("শিক্ষার্থী ও কিতাবের নাম আবশ্যক।", 400, "VALIDATION_ERROR");
  }
  if (!isValidIsoDate(logDate)) {
    return mobileError("তারিখের ফরম্যাট সঠিক নয় (YYYY-MM-DD)।", 400, "VALIDATION_ERROR");
  }
  if (logDate > toDhakaDateString()) {
    return mobileError("ভবিষ্যতের তারিখে কিতাব লগ এন্ট্রি করা যাবে না।", 400, "FUTURE_DATE_FORBIDDEN");
  }

  const pageErr = validateKitabPageRange(pageFrom, pageTo);
  if (pageErr) return mobileError(pageErr, 400, "INVALID_PAGE_RANGE");

  const { data: studentRow, error: stuErr } = await db
    .from("students")
    .select("id, class_id")
    .eq("madrasa_id", tenant)
    .eq("id", studentId)
    .maybeSingle();
  if (stuErr || !studentRow) {
    return mobileError("শিক্ষার্থী এই মাদ্রাসায় পাওয়া যায়নি।", 404, "INVALID_STUDENT");
  }

  if (
    teacherScope.isTeacherScoped &&
    (!studentRow.class_id || !teacherScope.allowedClassIds.has(String(studentRow.class_id)))
  ) {
    return mobileError("এই জামাতের শিক্ষার্থীর কিতাব লগ পরিবর্তনের অনুমতি আপনার নেই।", 403, "CLASS_SCOPE_DENIED");
  }

  // Duplicate check: same student + date + normalized kitab_name
  const { data: sameDayLogs, error: dupErr } = await db
    .from("kitab_logs")
    .select("id, kitab_name")
    .eq("madrasa_id", tenant)
    .eq("student_id", studentId)
    .eq("log_date", logDate);
  if (dupErr) return mobileError("ডুপ্লিকেট কিতাব লগ যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");
  const normBook = normalizeKitabBookTitle(kitabName);
  if (
    (sameDayLogs || []).some(
      (l: any) => l.id !== id && normalizeKitabBookTitle(l.kitab_name) === normBook
    )
  ) {
    return mobileError(
      "এই শিক্ষার্থীর জন্য এই তারিখে একই কিতাবের লগ ইতিমধ্যে সংরক্ষিত আছে।",
      409,
      "DUPLICATE_KITAB_LOG"
    );
  }

  if ("kitab_name" in payload) payload.kitab_name = kitabName;
  if ("log_date" in payload || !id) payload.log_date = logDate;

  // Derive teacher_id server-side on create (never trust arbitrary client teacher_id)
  if (!id) {
    payload.teacher_id = teacherScope.teacherId || null;
  }

  return undefined;
};

export async function syncMobileKitabToSyllabus(
  db: any,
  ctx: MobileAuthContext,
  row: { id?: string; student_id: string; log_date: string; kitab_name: string },
  mode: "upsert" | "delete"
): Promise<boolean> {
  try {
    const madrasaId = ctx.madrasaId;
    const { data: st } = await db
      .from("students")
      .select("id, class_id")
      .eq("madrasa_id", madrasaId)
      .eq("id", row.student_id)
      .maybeSingle();
    if (!st?.class_id) return true;

    const classId = String(st.class_id);
    const normBook = normalizeKitabBookTitle(row.kitab_name);
    if (!normBook) return true;

    const { data: classStudents } = await db
      .from("students")
      .select("id")
      .eq("madrasa_id", madrasaId)
      .eq("class_id", classId);
    const studentIds = (classStudents || []).map((s: any) => s.id).filter(Boolean);
    if (studentIds.length === 0) return true;

    const { data: logs } = await db
      .from("kitab_logs")
      .select("id, kitab_name, page_from, page_to, notes")
      .eq("madrasa_id", madrasaId)
      .eq("log_date", row.log_date)
      .in("student_id", studentIds);

    const remaining = (logs || []).filter(
      (l: any) => normalizeKitabBookTitle(l?.kitab_name) === normBook
    );

    const [syllabuses, dailyClasses] = await Promise.all([
      getMadrasaSyllabuses(madrasaId),
      getMadrasaDailyClasses(madrasaId),
    ]);

    const matchingSyllabus = syllabuses.find(
      (s: any) =>
        s.class_id === classId &&
        s.status === "ACTIVE" &&
        (normalizeKitabBookTitle(s.book_name) === normBook ||
          normalizeKitabBookTitle(s.subject_name) === normBook)
    );
    if (!matchingSyllabus) return true;

    const sessionKey = `${classId}::${row.log_date}::${normBook}`;
    const existingIdx = dailyClasses.findIndex(
      (d: any) => d.source === "kitab" && d.kitab_session_key === sessionKey
    );

    if (mode === "delete" && remaining.length === 0) {
      if (existingIdx !== -1) {
        dailyClasses.splice(existingIdx, 1);
        return await saveMadrasaDailyClasses(madrasaId, dailyClasses);
      }
      return true;
    }

    if (remaining.length > 0) {
      const range = deriveCommonSessionPageRange(remaining);
      const note = deriveCommonSessionNote(remaining);
      const now = new Date().toISOString();
      if (existingIdx !== -1) {
        dailyClasses[existingIdx] = {
          ...dailyClasses[existingIdx],
          page_from: range.page_from || dailyClasses[existingIdx].page_from,
          page_to: range.page_to || dailyClasses[existingIdx].page_to,
          notes: note || dailyClasses[existingIdx].notes,
          kitab_log_ids: remaining.map((r: any) => r.id).filter(Boolean),
          updated_at: now,
        };
      } else {
        dailyClasses.unshift({
          id: `dc_kitab_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          syllabus_id: matchingSyllabus.id,
          date: row.log_date,
          class_id: classId,
          class_name: matchingSyllabus.class_name || "",
          subject_id: matchingSyllabus.subject_id || "",
          subject_name: matchingSyllabus.book_name || matchingSyllabus.subject_name || row.kitab_name,
          teacher_id: "",
          teacher_name: ctx.permCtx?.profile?.fullName || ctx.email || "উস্তাদ",
          class_type: "NEW_LESSON",
          page_from: range.page_from || "",
          page_to: range.page_to || "",
          notes: note || "",
          source: "kitab",
          kitab_session_key: sessionKey,
          kitab_log_ids: remaining.map((r: any) => r.id).filter(Boolean),
          created_at: now,
          updated_at: now,
        } as any);
      }
      const savedDc = await saveMadrasaDailyClasses(madrasaId, dailyClasses);
      const savedSyl = await saveMadrasaSyllabuses(madrasaId, syllabuses);
      return savedDc && savedSyl;
    }
    return true;
  } catch {
    return false;
  }
}

export async function afterMobileKitabDelete(
  deleted: { id: string },
  ctx: MobileAuthContext,
  db?: any
): Promise<boolean> {
  const key = `${ctx.madrasaId}:${deleted.id}`;
  const stashed = deletedKitabStash.get(key);
  deletedKitabStash.delete(key);
  let synced = true;
  if (stashed && db) {
    synced = await syncMobileKitabToSyllabus(db, ctx, stashed, "delete");
  }
  await logAuditEvent({
    ...actorAuditMeta(ctx, "kitab"),
    action: "KITAB_LOG_DELETED",
    entityType: "kitab_log",
    entityId: deleted.id,
    summary: `মোবাইল API থেকে কিতাব লগ মুছে ফেলা হয়েছে (${deleted.id})।`,
    severity: "WARNING",
  });
  return synced;
}

// ============================================================================
// 7. QUESTIONS (UNIFIED ON SQL `question_bank`)
// ============================================================================
export const guardMobileQuestion: MobileWriteCheck = async ({
  db,
  tenant,
  ctx,
  id,
  operation,
  payload,
}) => {
  const opDenied = enforceMobileOpPermission(ctx, operation, {
    createPerms: ["exam.create", "academic.manage"],
    updatePerms: ["exam.edit", "academic.manage"],
    roleFallback: QUESTION_ROLE_FALLBACK,
    label: "প্রশ্নব্যাংক",
  });
  if (opDenied) return opDenied;

  if (operation === "delete") {
    if (!id) return mobileError("প্রশ্ন আইডি আবশ্যক।", 400, "INVALID_ID");
    const exists = await verifyTenantRow(db, "question_bank", tenant, id);
    if (!exists) return mobileError("প্রশ্নটি খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    return undefined;
  }

  const forbidden = Object.keys(payload).find((k) => !QUESTION_ALLOWED_FIELDS.has(k));
  if (forbidden) {
    return mobileError(`অননুমোদিত ফিল্ড গ্রহণযোগ্য নয়: ${forbidden}`, 400, "FORBIDDEN_FIELD");
  }

  let existing: any = null;
  if (id) {
    const { data, error } = await db
      .from("question_bank")
      .select("id, class_id, subject_id, question_text, marks, difficulty, question_type")
      .eq("madrasa_id", tenant)
      .eq("id", id)
      .maybeSingle();
    if (error) return mobileError("প্রশ্ন যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");
    if (!data) return mobileError("প্রশ্নটি খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    existing = data;
  }

  const classId = String(payload.class_id ?? existing?.class_id ?? "").trim();
  const subjectId = String(payload.subject_id ?? existing?.subject_id ?? "").trim();
  const questionText = String(payload.question_text ?? existing?.question_text ?? "").trim();

  if (!classId || !subjectId || !questionText) {
    return mobileError("জামাত, বিষয় ও প্রশ্নের বিবরণ আবশ্যক।", 400, "VALIDATION_ERROR");
  }
  if ("question_text" in payload) payload.question_text = questionText;

  if ("marks" in payload && payload.marks !== undefined && payload.marks !== null) {
    const m = Number(payload.marks);
    if (!Number.isFinite(m) || m <= 0 || m > 500) {
      return mobileError("প্রশ্নের নম্বর ০-এর বেশি এবং ৫০০-এর মধ্যে হতে হবে।", 400, "VALIDATION_ERROR");
    }
    payload.marks = m;
  }

  if ("difficulty" in payload && payload.difficulty !== undefined && payload.difficulty !== null) {
    const diff = String(payload.difficulty).trim().toLowerCase();
    if (!QUESTION_DIFFICULTIES.has(diff)) {
      return mobileError("কঠিনতার মান easy, medium অথবা hard হতে হবে।", 400, "VALIDATION_ERROR");
    }
    payload.difficulty = diff;
  }

  if ("question_type" in payload && payload.question_type !== undefined) {
    const qt = String(payload.question_type || "").trim();
    if (!qt || qt.length > 40) {
      return mobileError("প্রশ্নের ধরন সঠিক নয়।", 400, "VALIDATION_ERROR");
    }
    payload.question_type = qt;
  }

  const [classOk, subOk] = await Promise.all([
    verifyTenantRow(db, "classes", tenant, classId),
    verifyTenantRow(db, "subjects", tenant, subjectId),
  ]);
  if (!classOk || !subOk) {
    return mobileError("নির্বাচিত জামাত বা বিষয় এই মাদ্রাসায় পাওয়া যায়নি।", 404, "INVALID_REFERENCE");
  }

  return undefined;
};

export async function auditMobileQuestionEvent(
  action: "QUESTION_CREATED" | "QUESTION_UPDATED" | "QUESTION_DELETED",
  entityId: string,
  ctx: MobileAuthContext,
  row?: any
) {
  await logAuditEvent({
    ...actorAuditMeta(ctx, "questions"),
    action,
    entityType: "question",
    entityId,
    entityLabel: row?.question_text ? String(row.question_text).slice(0, 60) : entityId,
    summary:
      action === "QUESTION_CREATED"
        ? "মোবাইল API থেকে প্রশ্নব্যাংকে প্রশ্ন যুক্ত হয়েছে।"
        : action === "QUESTION_UPDATED"
          ? "মোবাইল API থেকে প্রশ্ন হালনাগাদ হয়েছে।"
          : `মোবাইল API থেকে প্রশ্ন মুছে ফেলা হয়েছে (${entityId})।`,
    newValue: row || null,
    severity: action === "QUESTION_DELETED" ? "WARNING" : "INFO",
  });
}

// ============================================================================
// 8. ASSIGNMENTS (metadata store)
// ============================================================================
function pickAllowed(body: Record<string, any>, allowed: Set<string>): { clean: Record<string, any>; forbidden?: string } {
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(body)) {
    if (k === "id" || k === "madrasa_id" || k === "teacher_name" || k === "created_by_role") {
      // Ignored / server-derived fields
      continue;
    }
    if (!allowed.has(k)) {
      return { clean: {}, forbidden: k };
    }
    clean[k] = v;
  }
  return { clean };
}

async function enforceTeacherSubjectScope(
  db: any,
  tenant: string,
  scope: { isTeacherScoped: boolean; teacherId: string | null },
  classId: string,
  subjectId: unknown,
  subjectName: unknown,
  label: string
): Promise<NextResponse | undefined> {
  if (!scope.isTeacherScoped || !scope.teacherId || !classId) return undefined;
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
    const wantId = String(subjectId || "").trim();
    const wantName = String(subjectName || "").trim().toLowerCase();
    if (!wantId && !wantName) {
      return mobileError(`এই জামাতে ${label} সংরক্ষণের জন্য আপনার নির্ধারিত বিষয় উল্লেখ আবশ্যক।`, 403, "SUBJECT_SCOPE_DENIED");
    }
    const ok = subjectRows.some((r) => {
      if (wantId && String(r.subject_id || "") === wantId) return true;
      const sub = Array.isArray(r.subjects) ? r.subjects[0] : r.subjects;
      if (wantName && String(sub?.name || "").trim().toLowerCase() === wantName) return true;
      return false;
    });
    if (!ok) {
      return mobileError(`এই বিষয়ের ${label} পরিবর্তনের অনুমতি আপনার নেই।`, 403, "SUBJECT_SCOPE_DENIED");
    }
  }
  return undefined;
}

export async function mobileAssignmentsBeforeCreate(input: {
  db?: any;
  body: Record<string, any>;
  ctx: MobileAuthContext;
}): Promise<{ error?: NextResponse; item?: Record<string, any> }> {
  const opDenied = enforceMobileOpPermission(input.ctx, "create", {
    createPerms: ["academic.create", "academic.manage"],
    updatePerms: ["academic.edit", "academic.manage"],
    roleFallback: SYLLABUS_ROLE_FALLBACK,
    label: "অ্যাসাইনমেন্ট",
  });
  if (opDenied) return { error: opDenied };

  const { clean, forbidden } = pickAllowed(input.body, ASSIGNMENT_ALLOWED_FIELDS);
  if (forbidden) {
    return { error: mobileError(`অননুমোদিত ফিল্ড গ্রহণযোগ্য নয়: ${forbidden}`, 400, "FORBIDDEN_FIELD") };
  }

  const title = String(clean.title || "").trim();
  const classId = String(clean.class_id || "").trim();
  if (!title || !classId) {
    return { error: mobileError("শিরোনাম ও জামাত (class_id) আবশ্যক।", 400, "VALIDATION_ERROR") };
  }
  clean.title = title;
  clean.class_id = classId;

  const type = String(clean.type || "HOMEWORK").trim().toUpperCase();
  if (!ASSIGNMENT_TYPES.has(type)) {
    return { error: mobileError("অ্যাসাইনমেন্টের ধরন সঠিক নয়।", 400, "VALIDATION_ERROR") };
  }
  clean.type = type as AssignmentType;
  clean.type_bangla = ASSIGNMENT_TYPE_MAP[type as AssignmentType];

  const targetType = String(clean.target_type || "CLASS").trim().toUpperCase();
  if (!ASSIGNMENT_TARGET_TYPES.has(targetType)) {
    return { error: mobileError("target_type অবশ্যই CLASS অথবা STUDENT হতে হবে।", 400, "VALIDATION_ERROR") };
  }
  clean.target_type = targetType;

  const status = String(clean.status || "ACTIVE").trim().toUpperCase();
  if (!ASSIGNMENT_STATUSES.has(status)) {
    return { error: mobileError("অ্যাসাইনমেন্টের স্ট্যাটাস সঠিক নয়।", 400, "VALIDATION_ERROR") };
  }
  clean.status = status;

  const assignedDate = String(clean.assigned_date || toDhakaDateString()).trim();
  if (!isValidIsoDate(assignedDate)) {
    return { error: mobileError("assigned_date সঠিক নয় (YYYY-MM-DD)।", 400, "VALIDATION_ERROR") };
  }
  clean.assigned_date = assignedDate;

  if (clean.due_date) {
    const dueDate = String(clean.due_date).trim();
    if (!isValidIsoDate(dueDate)) {
      return { error: mobileError("due_date সঠিক নয় (YYYY-MM-DD)।", 400, "VALIDATION_ERROR") };
    }
    if (dueDate < assignedDate) {
      return { error: mobileError("জমার শেষ তারিখ শুরুর তারিখের আগে হতে পারবে না।", 400, "VALIDATION_ERROR") };
    }
    clean.due_date = dueDate;
  }

  const db = input.db;
  const tenant = input.ctx.madrasaId;
  const teacherScope = await resolveMobileTeacherScope(db, tenant, input.ctx, { includePortalScope: true });

  const { data: clsRow } = await db
    .from("classes")
    .select("id, name")
    .eq("madrasa_id", tenant)
    .eq("id", classId)
    .maybeSingle();
  if (!clsRow) {
    return { error: mobileError("নির্বাচিত জামাত এই মাদ্রাসায় পাওয়া যায়নি।", 404, "INVALID_REFERENCE") };
  }
  clean.class_name = clsRow.name || clean.class_name || "";

  if (teacherScope.isTeacherScoped && !teacherScope.allowedClassIds.has(classId)) {
    return { error: mobileError("এই জামাতে অ্যাসাইনমেন্ট তৈরির অনুমতি আপনার নেই।", 403, "CLASS_SCOPE_DENIED") };
  }
  const subDenied = await enforceTeacherSubjectScope(
    db,
    tenant,
    teacherScope,
    classId,
    clean.subject_id,
    clean.subject_name,
    "অ্যাসাইনমেন্ট"
  );
  if (subDenied) return { error: subDenied };

  if (targetType === "STUDENT") {
    const studentId = String(clean.student_id || "").trim();
    if (!studentId) {
      return { error: mobileError("ব্যক্তিগত অ্যাসাইনমেন্টের জন্য student_id আবশ্যক।", 400, "VALIDATION_ERROR") };
    }
    const { data: stuRow } = await db
      .from("students")
      .select("id, class_id, first_name, last_name, roll_number")
      .eq("madrasa_id", tenant)
      .eq("id", studentId)
      .maybeSingle();
    if (!stuRow || String(stuRow.class_id) !== classId) {
      return { error: mobileError("শিক্ষার্থী এই জামাতে পাওয়া যায়নি।", 404, "INVALID_STUDENT") };
    }
    clean.student_id = studentId;
    clean.student_name = `${stuRow.first_name || ""} ${stuRow.last_name || ""}`.trim();
    clean.student_roll = stuRow.roll_number || null;
  } else {
    clean.student_id = null;
    clean.student_name = null;
  }

  // Server-derived author metadata (never trust client teacher_name)
  clean.teacher_id = teacherScope.teacherId || null;
  clean.teacher_name = teacherScope.teacherName;
  clean.created_by_role = input.ctx.role === "super_admin" ? "SUPER_ADMIN" : isAdminLikeCaller(input.ctx) ? "ADMIN" : "TEACHER";
  clean.image_urls = Array.isArray(clean.image_urls) ? clean.image_urls.slice(0, 10) : [];

  return { item: clean };
}

export async function mobileAssignmentsBeforeUpdate(input: {
  db?: any;
  body: Record<string, any>;
  existing: any;
  ctx: MobileAuthContext;
}): Promise<{ error?: NextResponse; patch?: Record<string, any> }> {
  const opDenied = enforceMobileOpPermission(input.ctx, "update", {
    createPerms: ["academic.create", "academic.manage"],
    updatePerms: ["academic.edit", "academic.manage"],
    roleFallback: SYLLABUS_ROLE_FALLBACK,
    label: "অ্যাসাইনমেন্ট",
  });
  if (opDenied) return { error: opDenied };

  const { clean, forbidden } = pickAllowed(input.body, ASSIGNMENT_ALLOWED_FIELDS);
  if (forbidden) {
    return { error: mobileError(`অননুমোদিত ফিল্ড গ্রহণযোগ্য নয়: ${forbidden}`, 400, "FORBIDDEN_FIELD") };
  }

  const db = input.db;
  const tenant = input.ctx.madrasaId;
  const teacherScope = await resolveMobileTeacherScope(db, tenant, input.ctx, { includePortalScope: true });

  const oldClassId = String(input.existing?.class_id || "");
  if (teacherScope.isTeacherScoped && (!oldClassId || !teacherScope.allowedClassIds.has(oldClassId))) {
    return { error: mobileError("এই জামাতের অ্যাসাইনমেন্ট সম্পাদনার অনুমতি আপনার নেই।", 403, "CLASS_SCOPE_DENIED") };
  }

  const nextClassId = String(clean.class_id ?? oldClassId).trim();
  if ("class_id" in clean) {
    if (!nextClassId || !(await verifyTenantRow(db, "classes", tenant, nextClassId))) {
      return { error: mobileError("নির্বাচিত জামাত এই মাদ্রাসায় পাওয়া যায়নি।", 404, "INVALID_REFERENCE") };
    }
    if (teacherScope.isTeacherScoped && !teacherScope.allowedClassIds.has(nextClassId)) {
      return { error: mobileError("এই জামাতে অ্যাসাইনমেন্ট স্থানান্তরের অনুমতি আপনার নেই।", 403, "CLASS_SCOPE_DENIED") };
    }
  }
  const oldSubDenied = await enforceTeacherSubjectScope(
    db,
    tenant,
    teacherScope,
    oldClassId,
    input.existing?.subject_id,
    input.existing?.subject_name,
    "অ্যাসাইনমেন্ট"
  );
  if (oldSubDenied) return { error: oldSubDenied };
  const nextSubId = "subject_id" in clean ? clean.subject_id : input.existing?.subject_id;
  const nextSubName = "subject_name" in clean ? clean.subject_name : input.existing?.subject_name;
  const nextSubDenied = await enforceTeacherSubjectScope(
    db,
    tenant,
    teacherScope,
    nextClassId,
    nextSubId,
    nextSubName,
    "অ্যাসাইনমেন্ট"
  );
  if (nextSubDenied) return { error: nextSubDenied };

  if ("type" in clean) {
    const t = String(clean.type || "").trim().toUpperCase();
    if (!ASSIGNMENT_TYPES.has(t)) {
      return { error: mobileError("অ্যাসাইনমেন্টের ধরন সঠিক নয়।", 400, "VALIDATION_ERROR") };
    }
    clean.type = t;
    clean.type_bangla = ASSIGNMENT_TYPE_MAP[t as AssignmentType];
  }

  if ("status" in clean) {
    const st = String(clean.status || "").trim().toUpperCase();
    if (!ASSIGNMENT_STATUSES.has(st)) {
      return { error: mobileError("অ্যাসাইনমেন্টের স্ট্যাটাস সঠিক নয়।", 400, "VALIDATION_ERROR") };
    }
    clean.status = st;
  }

  const nextTargetType = String(clean.target_type ?? input.existing?.target_type ?? "CLASS").toUpperCase();
  if ("target_type" in clean && !ASSIGNMENT_TARGET_TYPES.has(nextTargetType)) {
    return { error: mobileError("target_type সঠিক নয়।", 400, "VALIDATION_ERROR") };
  }
  if (nextTargetType === "STUDENT") {
    const sid = String(clean.student_id ?? input.existing?.student_id ?? "").trim();
    if (!sid) {
      return { error: mobileError("ব্যক্তিগত অ্যাসাইনমেন্টের জন্য student_id আবশ্যক।", 400, "VALIDATION_ERROR") };
    }
    const { data: stuRow } = await db
      .from("students")
      .select("id, class_id")
      .eq("madrasa_id", tenant)
      .eq("id", sid)
      .maybeSingle();
    if (!stuRow || (nextClassId && String(stuRow.class_id) !== nextClassId)) {
      return { error: mobileError("শিক্ষার্থী এই জামাতে পাওয়া যায়নি।", 404, "INVALID_STUDENT") };
    }
  }

  return { patch: clean };
}

export async function mobileAssignmentsBeforeDelete(input: {
  db?: any;
  existing: any;
  ctx: MobileAuthContext;
}): Promise<NextResponse | undefined> {
  const teacherScope = await resolveMobileTeacherScope(input.db, input.ctx.madrasaId, input.ctx, {
    includePortalScope: true,
  });
  const classId = String(input.existing?.class_id || "");
  if (teacherScope.isTeacherScoped && (!classId || !teacherScope.allowedClassIds.has(classId))) {
    return mobileError("এই জামাতের অ্যাসাইনমেন্ট মুছে ফেলার অনুমতি আপনার নেই।", 403, "CLASS_SCOPE_DENIED");
  }
  return enforceTeacherSubjectScope(
    input.db,
    input.ctx.madrasaId,
    teacherScope,
    classId,
    input.existing?.subject_id,
    input.existing?.subject_name,
    "অ্যাসাইনমেন্ট"
  );
}

// ============================================================================
// 9. SYLLABUS (metadata store)
// ============================================================================
export async function mobileSyllabusBeforeCreate(input: {
  db?: any;
  body: Record<string, any>;
  ctx: MobileAuthContext;
  items: any[];
}): Promise<{ error?: NextResponse; item?: Record<string, any> }> {
  const opDenied = enforceMobileOpPermission(input.ctx, "create", {
    createPerms: ["academic.create", "academic.manage"],
    updatePerms: ["academic.edit", "academic.manage"],
    roleFallback: SYLLABUS_ROLE_FALLBACK,
    label: "সিলেবাস",
  });
  if (opDenied) return { error: opDenied };

  const { clean, forbidden } = pickAllowed(input.body, SYLLABUS_ALLOWED_FIELDS);
  if (forbidden) {
    return { error: mobileError(`অননুমোদিত ফিল্ড গ্রহণযোগ্য নয়: ${forbidden}`, 400, "FORBIDDEN_FIELD") };
  }

  const title = String(clean.title || clean.book_name || "").trim();
  if (!title) {
    return { error: mobileError("সিলেবাসের শিরোনাম আবশ্যক।", 400, "VALIDATION_ERROR") };
  }
  clean.title = title;

  const db = input.db;
  const tenant = input.ctx.madrasaId;
  const teacherScope = await resolveMobileTeacherScope(db, tenant, input.ctx, { includePortalScope: true });

  const classId = String(clean.class_id || "").trim();
  if (teacherScope.isTeacherScoped && !classId) {
    return { error: mobileError("এই জামাতের সিলেবাস তৈরির অনুমতি আপনার নেই।", 403, "CLASS_SCOPE_DENIED") };
  }
  if (classId) {
    const ok = await verifyTenantRow(db, "classes", tenant, classId);
    if (!ok) return { error: mobileError("নির্বাচিত জামাত পাওয়া যায়নি।", 404, "INVALID_REFERENCE") };
    if (teacherScope.isTeacherScoped && !teacherScope.allowedClassIds.has(classId)) {
      return { error: mobileError("এই জামাতের সিলেবাস তৈরির অনুমতি আপনার নেই।", 403, "CLASS_SCOPE_DENIED") };
    }
    const subDenied = await enforceTeacherSubjectScope(
      db,
      tenant,
      teacherScope,
      classId,
      clean.subject_id,
      clean.subject_name,
      "সিলেবাস"
    );
    if (subDenied) return { error: subDenied };
  }
  if (clean.subject_id) {
    const ok = await verifyTenantRow(db, "subjects", tenant, String(clean.subject_id));
    if (!ok) return { error: mobileError("নির্বাচিত বিষয় পাওয়া যায়নি।", 404, "INVALID_REFERENCE") };
  }
  if (clean.teacher_id) {
    const ok = await verifyTenantRow(db, "teachers", tenant, String(clean.teacher_id));
    if (!ok) return { error: mobileError("নির্বাচিত শিক্ষক পাওয়া যায়নি।", 404, "INVALID_REFERENCE") };
  }

  const status = String(clean.status || "ACTIVE").trim().toUpperCase();
  if (!SYLLABUS_STATUSES.has(status)) {
    return { error: mobileError("সিলেবাসের স্ট্যাটাস সঠিক নয়।", 400, "VALIDATION_ERROR") };
  }
  clean.status = status;

  if (clean.start_date && !isValidIsoDate(clean.start_date)) {
    return { error: mobileError("start_date সঠিক নয়।", 400, "VALIDATION_ERROR") };
  }
  if (clean.end_date && !isValidIsoDate(clean.end_date)) {
    return { error: mobileError("end_date সঠিক নয়।", 400, "VALIDATION_ERROR") };
  }
  if (clean.start_date && clean.end_date && String(clean.start_date) > String(clean.end_date)) {
    return { error: mobileError("শেষের তারিখ শুরুর তারিখের আগে হতে পারবে না।", 400, "VALIDATION_ERROR") };
  }

  // Enforce single ACTIVE syllabus per (class_id, subject_id, session_id/academic_year)
  if (status === "ACTIVE" && clean.class_id && clean.subject_id) {
    const sessionKey = String(clean.session_id || clean.academic_year || "");
    const conflict = input.items.some(
      (s: any) =>
        s?.status === "ACTIVE" &&
        String(s?.class_id || "") === String(clean.class_id) &&
        String(s?.subject_id || "") === String(clean.subject_id) &&
        String(s?.session_id || s?.academic_year || "") === sessionKey
    );
    if (conflict) {
      return {
        error: mobileError(
          "এই জামাত, বিষয় ও শিক্ষাবর্ষে ইতিমধ্যে একটি সক্রিয় সিলেবাস রয়েছে।",
          409,
          "DUPLICATE_ACTIVE_SYLLABUS"
        ),
      };
    }
  }

  return { item: clean };
}

export async function mobileSyllabusBeforeUpdate(input: {
  db?: any;
  id: string;
  body: Record<string, any>;
  existing: any;
  ctx: MobileAuthContext;
  items: any[];
}): Promise<{ error?: NextResponse; patch?: Record<string, any> }> {
  const opDenied = enforceMobileOpPermission(input.ctx, "update", {
    createPerms: ["academic.create", "academic.manage"],
    updatePerms: ["academic.edit", "academic.manage"],
    roleFallback: SYLLABUS_ROLE_FALLBACK,
    label: "সিলেবাস",
  });
  if (opDenied) return { error: opDenied };

  const { clean, forbidden } = pickAllowed(input.body, SYLLABUS_ALLOWED_FIELDS);
  if (forbidden) {
    return { error: mobileError(`অননুমোদিত ফিল্ড গ্রহণযোগ্য নয়: ${forbidden}`, 400, "FORBIDDEN_FIELD") };
  }

  const db = input.db;
  const tenant = input.ctx.madrasaId;
  const teacherScope = await resolveMobileTeacherScope(db, tenant, input.ctx, { includePortalScope: true });

  const oldClassId = String(input.existing?.class_id || "");
  if (teacherScope.isTeacherScoped && (!oldClassId || !teacherScope.allowedClassIds.has(oldClassId))) {
    return { error: mobileError("এই জামাতের সিলেবাস সম্পাদনার অনুমতি আপনার নেই।", 403, "CLASS_SCOPE_DENIED") };
  }

  if (clean.class_id) {
    if (!(await verifyTenantRow(db, "classes", tenant, String(clean.class_id)))) {
      return { error: mobileError("নির্বাচিত জামাত পাওয়া যায়নি।", 404, "INVALID_REFERENCE") };
    }
    if (teacherScope.isTeacherScoped && !teacherScope.allowedClassIds.has(String(clean.class_id))) {
      return { error: mobileError("এই জামাতের সিলেবাস সম্পাদনার অনুমতি আপনার নেই।", 403, "CLASS_SCOPE_DENIED") };
    }
  }
  const oldSubDenied = await enforceTeacherSubjectScope(
    db,
    tenant,
    teacherScope,
    oldClassId,
    input.existing?.subject_id,
    input.existing?.subject_name,
    "সিলেবাস"
  );
  if (oldSubDenied) return { error: oldSubDenied };
  const nextClassIdForScope = String(clean.class_id ?? oldClassId).trim();
  const nextSubDenied = await enforceTeacherSubjectScope(
    db,
    tenant,
    teacherScope,
    nextClassIdForScope,
    "subject_id" in clean ? clean.subject_id : input.existing?.subject_id,
    "subject_name" in clean ? clean.subject_name : input.existing?.subject_name,
    "সিলেবাস"
  );
  if (nextSubDenied) return { error: nextSubDenied };
  if (clean.subject_id && !(await verifyTenantRow(db, "subjects", tenant, String(clean.subject_id)))) {
    return { error: mobileError("নির্বাচিত বিষয় পাওয়া যায়নি।", 404, "INVALID_REFERENCE") };
  }
  if (clean.teacher_id && !(await verifyTenantRow(db, "teachers", tenant, String(clean.teacher_id)))) {
    return { error: mobileError("নির্বাচিত শিক্ষক পাওয়া যায়নি।", 404, "INVALID_REFERENCE") };
  }

  const nextStatus = String(clean.status ?? input.existing?.status ?? "ACTIVE").trim().toUpperCase();
  if ("status" in clean && !SYLLABUS_STATUSES.has(nextStatus)) {
    return { error: mobileError("সিলেবাসের স্ট্যাটাস সঠিক নয়।", 400, "VALIDATION_ERROR") };
  }
  if ("status" in clean) clean.status = nextStatus;

  const nextClassId = String(clean.class_id ?? input.existing?.class_id ?? "");
  const nextSubjectId = String(clean.subject_id ?? input.existing?.subject_id ?? "");
  const nextSessionKey = String(
    clean.session_id ?? clean.academic_year ?? input.existing?.session_id ?? input.existing?.academic_year ?? ""
  );
  if (nextStatus === "ACTIVE" && nextClassId && nextSubjectId) {
    const conflict = input.items.some(
      (s: any) =>
        String(s?.id) !== String(input.id) &&
        s?.status === "ACTIVE" &&
        String(s?.class_id || "") === nextClassId &&
        String(s?.subject_id || "") === nextSubjectId &&
        String(s?.session_id || s?.academic_year || "") === nextSessionKey
    );
    if (conflict) {
      return {
        error: mobileError(
          "এই জামাত, বিষয় ও শিক্ষাবর্ষে ইতিমধ্যে একটি সক্রিয় সিলেবাস রয়েছে।",
          409,
          "DUPLICATE_ACTIVE_SYLLABUS"
        ),
      };
    }
  }

  return { patch: clean };
}

export async function mobileSyllabusBeforeDelete(input: {
  id: string;
  store: Record<string, any>;
}): Promise<NextResponse | undefined> {
  const dailyClasses = Array.isArray(input.store?.daily_classes) ? input.store.daily_classes : [];
  const linked = dailyClasses.filter((d: any) => String(d?.syllabus_id) === String(input.id)).length;
  if (linked > 0) {
    return mobileError(
      `এই সিলেবাসের সাথে ${linked}টি দৈনিক ক্লাস রেকর্ড যুক্ত রয়েছে — মুছে ফেলা যাবে না।`,
      409,
      "SYLLABUS_HAS_DAILY_CLASSES"
    );
  }
  return undefined;
}

/**
 * Class ids a portal teacher may read/write class-scoped resources (assignments, syllabus) for,
 * reusing the kitab/attendance teacher-scope resolver (including in-charge classes).
 * Null for anyone who is not an active teacher (guardian/student/other), so callers 403.
 */
export async function resolveMobileTeacherClassIds(input: {
  db: any;
  tenant: string;
  ctx: MobileAuthContext;
}): Promise<Set<string> | null> {
  const { db, tenant, ctx } = input;
  if (!ctx.permCtx || ctx.permCtx.status !== "ACTIVE" || ctx.userRow?.madrasa_id !== tenant) return null;
  const scope = await resolveMobileTeacherScope(db, tenant, ctx, { includePortalScope: true });
  if (!scope.isTeacherScoped) return null;
  return scope.allowedClassIds;
}

/**
 * Student ids a portal teacher may read/write kitab logs for (their own classes).
 * Null for anyone who is not teacher-scoped (guardian/student/other), so callers 403.
 */
export async function resolveMobileKitabTeacherStudentIds(input: {
  db: any;
  tenant: string;
  ctx: MobileAuthContext;
}): Promise<string[] | null> {
  const { db, tenant, ctx } = input;
  if (!ctx.permCtx || ctx.permCtx.status !== "ACTIVE" || ctx.userRow?.madrasa_id !== tenant) return null;
  const scope = await resolveMobileTeacherScope(db, tenant, ctx, { includePortalScope: true });
  if (!scope.isTeacherScoped) return null;
  if (scope.allowedClassIds.size === 0) return [];
  const { data, error } = await db
    .from("students")
    .select("id")
    .eq("madrasa_id", tenant)
    .in("class_id", Array.from(scope.allowedClassIds));
  if (error) return null;
  return (data || []).map((r: any) => String(r.id));
}
