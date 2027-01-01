import { isMissingTableError } from "@/lib/audit-log";
import { readJsonStore } from "@/lib/madrasa-store";
import { dispatchNotification } from "@/lib/notifications/orchestrator";
import { teacherRoles } from "@/lib/portal/rules";
import {
  getMessagingAccessControl,
  type MessagingAccessControlConfig,
} from "./settings";
import {
  buildConversationThreadKey,
  buildSafeMessagePreview,
  decodeMessagingCursor,
  encodeMessagingCursor,
  MAX_CONVERSATION_SUBJECT_LENGTH,
  MAX_MESSAGE_BODY_LENGTH,
  MESSAGING_NEW_MESSAGE_EVENT,
  normalizeConversationType,
  resolveConversationType,
  validateAttachmentUrl,
  validateClientMessageId,
  type ConversationParticipantView,
  type ConversationSummary,
  type ConversationType,
  type CursorPage,
  type EligibleTeacherAssignmentRole,
  type EligibleTeacherOption,
  type MessageView,
  type MessagingActor,
  type MessagingResult,
  type MessagingStudentOption,
  type ParticipantRole,
} from "./types";

const TEACHER_ROLE_SET = new Set(teacherRoles.map((r) => r.toLowerCase()));
const OFFICE_STAFF_ROLES = [
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
  "office_staff",
];
const MIGRATION_PENDING_MSG =
  "মেসেজিং ডেটাবেজ টেবিল এখনো যুক্ত করা হয়নি। প্রশাসকের সাথে যোগাযোগ করুন।";

export const CONVERSATION_SELECT_COLUMNS =
  "id, madrasa_id, student_id, type, thread_key, teacher_user_id, subject, last_message_id, last_message_at, last_message_preview, created_by, created_at, updated_at";
export const MESSAGE_SELECT_COLUMNS =
  "id, conversation_id, madrasa_id, sender_id, client_message_id, body, attachment_url, edited_at, deleted_at, created_at";
export const PARTICIPANT_SELECT_COLUMNS =
  "id, conversation_id, madrasa_id, user_id, role, last_read_message_id, last_read_at, muted_at, joined_at, updated_at";

function isUniqueViolation(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || "");
  return code === "23505" || /duplicate key|unique constraint/i.test(msg);
}

function isMessagingTableMissing(err: any): boolean {
  if (!err) return false;
  return isMissingTableError(err);
}

function isMessagingRpcMissing(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || "");
  return (
    code === "PGRST202" ||
    code === "42883" ||
    /could not find the function|function .* does not exist/i.test(msg)
  );
}

function compareIsoAsc(aTs: string, aId: string, bTs: string, bId: string): number {
  const ta = Date.parse(aTs || "") || 0;
  const tb = Date.parse(bTs || "") || 0;
  if (ta !== tb) return ta - tb;
  if (aTs !== bTs) return aTs < bTs ? -1 : 1;
  return aId < bId ? -1 : aId > bId ? 1 : 0;
}

function compareIsoDesc(aTs: string, aId: string, bTs: string, bId: string): number {
  return compareIsoAsc(bTs, bId, aTs, aId);
}

function isStrictlyAfterCursorDesc(
  itemTs: string,
  itemId: string,
  cursor: { ts: string; id: string },
): boolean {
  // For DESC order, "next page" items are strictly older than cursor
  return compareIsoAsc(itemTs, itemId, cursor.ts, cursor.id) < 0;
}

interface VerifiedStudentRow {
  id: string;
  madrasaId: string;
  name: string;
  rollNumber: string | null;
  classId: string | null;
  className: string;
}

async function verifyStudentAccess(
  db: any,
  actor: MessagingActor,
  studentId: string,
): Promise<MessagingResult<VerifiedStudentRow>> {
  const cleanId = typeof studentId === "string" ? studentId.trim() : "";
  if (!cleanId) {
    return { ok: false, status: 400, code: "VALIDATION_ERROR", error: "student_id আবশ্যক।" };
  }

  // Guardians: check linked student set BEFORE DB lookup so unlinked/other students never leak existence
  if (actor.kind === "guardian") {
    if (!actor.linkedStudentIds || !actor.linkedStudentIds.has(cleanId)) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        error: "এই শিক্ষার্থীর সাথে আপনার সংযোগ নেই।",
      };
    }
  }

  const { data: row, error } = await db
    .from("students")
    .select("id, madrasa_id, first_name, last_name, roll_number, class_id, classes(id, name)")
    .eq("id", cleanId)
    .eq("madrasa_id", actor.madrasaId)
    .maybeSingle();

  if (error || !row || String(row.madrasa_id || "") !== actor.madrasaId) {
    return {
      ok: false,
      status: 404,
      code: "NOT_FOUND",
      error: "শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।",
    };
  }

  const classId = row.class_id ? String(row.class_id).trim() : null;
  if (actor.kind === "teacher") {
    if (!classId || !actor.allowedClassIds || !actor.allowedClassIds.has(classId)) {
      return {
        ok: false,
        status: 403,
        code: "CLASS_SCOPE_DENIED",
        error: "নির্ধারিত জামাতের বাইরের শিক্ষার্থীর কথোপকথনে আপনার অনুমতি নেই।",
      };
    }
  }

  const joinedClass = Array.isArray(row.classes) ? row.classes[0] : row.classes;
  const className = String(joinedClass?.name || row.class_name || "").trim();
  const fullName =
    [row.first_name, row.last_name].filter(Boolean).join(" ").trim() || "শিক্ষার্থী";
  const rollNumber =
    row.roll_number !== undefined && row.roll_number !== null && String(row.roll_number).trim()
      ? String(row.roll_number).trim()
      : null;

  return {
    ok: true,
    data: {
      id: String(row.id),
      madrasaId: String(row.madrasa_id),
      name: fullName,
      rollNumber,
      classId,
      className,
    },
  };
}

interface VerifiedConversationContext {
  conversation: any;
  student: VerifiedStudentRow;
  participants: any[];
}

async function verifyConversationAccess(
  db: any,
  actor: MessagingActor,
  conversationId: string,
): Promise<MessagingResult<VerifiedConversationContext>> {
  const cleanId = typeof conversationId === "string" ? conversationId.trim() : "";
  if (!cleanId) {
    return { ok: false, status: 400, code: "VALIDATION_ERROR", error: "conversation_id আবশ্যক।" };
  }

  const { data: conv, error: convErr } = await db
    .from("conversations")
    .select("*")
    .eq("id", cleanId)
    .eq("madrasa_id", actor.madrasaId)
    .maybeSingle();

  if (convErr) {
    if (isMessagingTableMissing(convErr)) {
      return {
        ok: false,
        status: 503,
        code: "MIGRATION_PENDING",
        error: MIGRATION_PENDING_MSG,
      };
    }
    return {
      ok: false,
      status: 500,
      code: "INTERNAL_ERROR",
      error: "কথোপকথন লোড করা যায়নি।",
    };
  }

  if (!conv || String(conv.madrasa_id || "") !== actor.madrasaId) {
    return {
      ok: false,
      status: 404,
      code: "NOT_FOUND",
      error: "কথোপকথন পাওয়া যায়নি।",
    };
  }

  const studentRes = await verifyStudentAccess(db, actor, String(conv.student_id || ""));
  if (!studentRes.ok) {
    return studentRes;
  }

  const { data: partRows, error: partErr } = await db
    .from("conversation_participants")
    .select("*")
    .eq("conversation_id", cleanId)
    .eq("madrasa_id", actor.madrasaId);

  if (partErr && isMessagingTableMissing(partErr)) {
    return {
      ok: false,
      status: 503,
      code: "MIGRATION_PENDING",
      error: MIGRATION_PENDING_MSG,
    };
  }

  const participants = Array.isArray(partRows)
    ? partRows.filter((p: any) => String(p?.madrasa_id || "") === actor.madrasaId)
    : [];

  if (actor.kind === "teacher") {
    if (String(conv.type || "") !== "GUARDIAN_TEACHER") {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        error: "অফিস কথোপকথনে শিক্ষকের প্রবেশাধিকার নেই।",
      };
    }
    const isAssignedTeacher =
      String(conv.teacher_user_id || "") === actor.userId ||
      participants.some((p: any) => String(p.user_id) === actor.userId);
    if (!isAssignedTeacher) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        error: "অন্য শিক্ষকের কথোপকথনে আপনার প্রবেশাধিকার নেই।",
      };
    }
  }

  return {
    ok: true,
    data: {
      conversation: conv,
      student: studentRes.data,
      participants,
    },
  };
}

async function ensureParticipants(
  db: any,
  madrasaId: string,
  conversationId: string,
  desired: Array<{ userId: string; role: ParticipantRole }>,
): Promise<any[]> {
  const uniqueMap = new Map<string, ParticipantRole>();
  for (const d of desired) {
    const uid = String(d.userId || "").trim();
    if (uid && !uniqueMap.has(uid)) {
      uniqueMap.set(uid, d.role);
    }
  }

  const { data: existingRows } = await db
    .from("conversation_participants")
    .select("*")
    .eq("conversation_id", conversationId)
    .eq("madrasa_id", madrasaId);

  const existing = Array.isArray(existingRows)
    ? existingRows.filter((p: any) => String(p?.madrasa_id || "") === madrasaId)
    : [];
  const existingUserIds = new Set(existing.map((p: any) => String(p.user_id)));

  const nowIso = new Date().toISOString();
  const toInsert: any[] = [];
  for (const [uid, role] of uniqueMap.entries()) {
    if (!existingUserIds.has(uid)) {
      toInsert.push({
        conversation_id: conversationId,
        madrasa_id: madrasaId,
        user_id: uid,
        role,
        last_read_message_id: null,
        last_read_at: null,
        muted_at: null,
        joined_at: nowIso,
        updated_at: nowIso,
      });
    }
  }

  if (toInsert.length > 0) {
    for (const row of toInsert) {
      const { data: inserted, error } = await db
        .from("conversation_participants")
        .insert(row)
        .select("*")
        .maybeSingle();
      if (!error && inserted) {
        existing.push(inserted);
      } else if (error && !isUniqueViolation(error)) {
        // Non-fatal if concurrent race inserted the same participant
      }
    }
  }

  return existing;
}

async function loadTenantUserDirectory(
  db: any,
  madrasaId: string,
  userIds: string[],
  includeContact = false,
): Promise<Map<string, { id: string; name: string; role: string; email: string | null; phone: string | null }>> {
  const map = new Map<
    string,
    { id: string; name: string; role: string; email: string | null; phone: string | null }
  >();
  const cleanIds = Array.from(new Set(userIds.map((u) => String(u || "").trim()).filter(Boolean)));
  if (cleanIds.length === 0) return map;

  try {
    const selectCols = includeContact
      ? "id, madrasa_id, full_name, email, phone, role"
      : "id, madrasa_id, full_name, email, role";
    const { data } = await db
      .from("users")
      .select(selectCols)
      .eq("madrasa_id", madrasaId)
      .in("id", cleanIds);
    for (const u of Array.isArray(data) ? data : []) {
      if (!u?.id || String(u.madrasa_id || "") !== madrasaId) continue;
      map.set(String(u.id), {
        id: String(u.id),
        name: String(u.full_name || u.email || "ব্যবহারকারী").trim(),
        role: String(u.role || "").toLowerCase(),
        email: u.email ? String(u.email).trim() : null,
        phone: includeContact && u.phone ? String(u.phone).trim() : null,
      });
    }
  } catch {
    // Non-fatal hydration fallback
  }
  return map;
}

/**
 * Pure unread calculator using a participant's `(last_read_message_id, last_read_at)` pointer.
 * Excludes soft-deleted messages and messages sent by `actorUserId`.
 */
export function computeUnreadCountForThread(
  threadMessages: Array<{
    id: string;
    sender_id: string;
    created_at: string;
    deleted_at?: string | null;
  }>,
  actorUserId: string,
  participant?: {
    last_read_message_id?: string | null;
    last_read_at?: string | null;
  } | null,
): number {
  const active = threadMessages
    .filter((m) => !m.deleted_at)
    .sort((a, b) => compareIsoAsc(String(a.created_at || ""), String(a.id), String(b.created_at || ""), String(b.id)));

  if (active.length === 0) return 0;

  const pointerId = participant?.last_read_message_id
    ? String(participant.last_read_message_id).trim()
    : "";
  const pointerAt = participant?.last_read_at ? String(participant.last_read_at).trim() : "";

  if (pointerId) {
    const idx = active.findIndex((m) => String(m.id) === pointerId);
    if (idx >= 0) {
      let count = 0;
      for (let i = idx + 1; i < active.length; i++) {
        if (String(active[i].sender_id) !== actorUserId) count++;
      }
      return count;
    }
  }

  if (pointerAt) {
    const pointerMs = Date.parse(pointerAt) || 0;
    let count = 0;
    for (const m of active) {
      if (String(m.sender_id) === actorUserId) continue;
      const msgMs = Date.parse(String(m.created_at || "")) || 0;
      if (msgMs > pointerMs) count++;
    }
    return count;
  }

  return active.filter((m) => String(m.sender_id) !== actorUserId).length;
}

function hydrateConversationSummary(params: {
  conv: any;
  student: VerifiedStudentRow | null;
  participants: any[];
  userDir: Map<string, { id: string; name: string; role: string }>;
  unreadCount: number;
}): ConversationSummary {
  const { conv, student, participants, userDir, unreadCount } = params;
  const partViews: ConversationParticipantView[] = participants.map((p: any) => {
    const u = userDir.get(String(p.user_id));
    return {
      user_id: String(p.user_id),
      role: (p.role || "guardian") as ParticipantRole,
      name: u?.name || (p.role === "guardian" ? "অভিভাবক" : p.role === "teacher" ? "উস্তাদ" : "অফিস"),
      last_read_message_id: p.last_read_message_id ? String(p.last_read_message_id) : null,
      last_read_at: p.last_read_at ? String(p.last_read_at) : null,
      muted_at: p.muted_at ? String(p.muted_at) : null,
    };
  });

  return {
    id: String(conv.id),
    madrasa_id: String(conv.madrasa_id),
    student_id: String(conv.student_id),
    student_name: student?.name || "শিক্ষার্থী",
    student_roll: student?.rollNumber ?? null,
    class_id: student?.classId ?? null,
    class_name: student?.className || "",
    type: conv.type as ConversationType,
    teacher_user_id: conv.teacher_user_id ? String(conv.teacher_user_id) : null,
    subject: conv.subject ? String(conv.subject) : null,
    last_message_id: conv.last_message_id ? String(conv.last_message_id) : null,
    last_message_at: conv.last_message_at ? String(conv.last_message_at) : null,
    last_message_preview: conv.last_message_preview ? String(conv.last_message_preview) : null,
    unread_count: unreadCount,
    participants: partViews,
    created_at: String(conv.created_at || ""),
    updated_at: String(conv.updated_at || conv.created_at || ""),
  };
}

const ASSIGNMENT_ROLE_PRIORITY: Record<EligibleTeacherAssignmentRole, number> = {
  class_teacher: 1,
  in_charge: 2,
  subject_teacher: 3,
};

const ASSIGNMENT_ROLE_LABEL_BN: Record<EligibleTeacherAssignmentRole, string> = {
  class_teacher: "শ্রেণি শিক্ষক",
  in_charge: "জামাত ইন-চার্জ",
  subject_teacher: "বিষয় শিক্ষক",
};

/**
 * Resolves teachers assigned to `classId` (class teacher, in-charge, or subject teacher)
 * who also have a tenant-matched user account in `users`.
 * Strictly returns `{ user_id, name, role, role_label }` — NEVER phone or email.
 */
async function resolveEligibleTeachersForClass(
  db: any,
  madrasaId: string,
  classId: string | null,
  accessControl?: MessagingAccessControlConfig,
): Promise<EligibleTeacherOption[]> {
  if (!madrasaId || !classId) return [];

  const effectiveControl = accessControl || (await getMessagingAccessControl(madrasaId)).config;

  const [classRes, tsRes, teachersRes, usersRes, meta] = await Promise.all([
    Promise.resolve(
      db
        .from("classes")
        .select("*")
        .eq("madrasa_id", madrasaId)
        .eq("id", classId)
        .maybeSingle(),
    ).catch(() => ({ data: null })),
    Promise.resolve(
      db
        .from("teacher_subjects")
        .select("teacher_id, class_id, madrasa_id")
        .eq("madrasa_id", madrasaId)
        .eq("class_id", classId),
    ).catch(() => ({ data: [] })),
    Promise.resolve(
      db
        .from("teachers")
        .select("*")
        .eq("madrasa_id", madrasaId),
    ).catch(() => ({ data: [] })),
    Promise.resolve(
      db
        .from("users")
        .select("id, madrasa_id, full_name, role, teacher_id")
        .eq("madrasa_id", madrasaId),
    ).catch(() => ({ data: [] })),
    Promise.resolve(readJsonStore(madrasaId, "meta")).catch(() => ({})),
  ]);

  const classRow =
    classRes?.data && String(classRes.data.madrasa_id || "") === madrasaId
      ? classRes.data
      : null;
  const tsRows = Array.isArray(tsRes?.data)
    ? tsRes.data.filter(
        (r: any) =>
          r &&
          String(r.madrasa_id || "") === madrasaId &&
          String(r.class_id || "") === classId,
      )
    : [];
  const teacherRows = Array.isArray(teachersRes?.data)
    ? teachersRes.data.filter((t: any) => t && String(t.madrasa_id || "") === madrasaId)
    : [];
  const userRows = Array.isArray(usersRes?.data)
    ? usersRes.data.filter((u: any) => u?.id && String(u.madrasa_id || "") === madrasaId)
    : [];

  if (userRows.length === 0) return [];

  // Collect (teacherOrUserKey, assignmentRole) strictly for this classId
  const assignments: Array<{ key: string; role: EligibleTeacherAssignmentRole }> = [];
  if (classRow?.class_teacher_id) {
    assignments.push({ key: String(classRow.class_teacher_id).trim(), role: "class_teacher" });
  }
  if (classRow?.in_charge_teacher_id) {
    assignments.push({ key: String(classRow.in_charge_teacher_id).trim(), role: "in_charge" });
  }

  const metaClassTeacher = (meta as any)?.class_teachers?.[classId];
  if (typeof metaClassTeacher === "string" && metaClassTeacher.trim()) {
    assignments.push({ key: metaClassTeacher.trim(), role: "class_teacher" });
  } else if (metaClassTeacher && typeof metaClassTeacher === "object") {
    const metaTid = String(metaClassTeacher.teacher_id || "").trim();
    if (metaTid) {
      assignments.push({ key: metaTid, role: "class_teacher" });
    }
  }

  for (const ts of tsRows) {
    const tid = String(ts?.teacher_id || "").trim();
    if (tid) {
      assignments.push({ key: tid, role: "subject_teacher" });
    }
  }

  const teacherByKey = new Map<string, any>();
  for (const t of teacherRows) {
    if (t.id) teacherByKey.set(String(t.id), t);
    if (t.user_id) teacherByKey.set(String(t.user_id), t);
    if (t.auth_user_id) teacherByKey.set(String(t.auth_user_id), t);
  }

  const userById = new Map<string, any>();
  const userByTeacherId = new Map<string, any>();
  for (const u of userRows) {
    userById.set(String(u.id), u);
    if (u.teacher_id) {
      userByTeacherId.set(String(u.teacher_id), u);
    }
  }

  const resolvedMap = new Map<
    string,
    { user: any; teacher: any; roles: Set<EligibleTeacherAssignmentRole>; adminGranted?: boolean }
  >();

  for (const item of assignments) {
    if (!item.key) continue;
    const teacher = teacherByKey.get(item.key) || null;
    const user =
      userById.get(item.key) ||
      (teacher?.user_id ? userById.get(String(teacher.user_id)) : null) ||
      (teacher?.auth_user_id ? userById.get(String(teacher.auth_user_id)) : null) ||
      userByTeacherId.get(item.key) ||
      (teacher?.id ? userByTeacherId.get(String(teacher.id)) : null) ||
      null;

    // Only include teachers who have a tenant-matched user account
    if (!user?.id || String(user.madrasa_id || "") !== madrasaId) continue;

    const uid = String(user.id);
    const rule = effectiveControl.teacherRules?.[uid];
    // Respect admin BLOCKED and CUSTOM overrides
    if (rule?.mode === "BLOCKED") continue;
    if (rule?.mode === "CUSTOM" && !(rule.classIds || []).includes(classId)) continue;

    const existing = resolvedMap.get(uid);
    if (existing) {
      existing.roles.add(item.role);
      if (!existing.teacher && teacher) existing.teacher = teacher;
    } else {
      resolvedMap.set(uid, { user, teacher, roles: new Set([item.role]) });
    }
  }

  // Include teachers explicitly granted CUSTOM access to this classId by admin
  for (const [uid, rule] of Object.entries(effectiveControl.teacherRules || {})) {
    if (!rule || rule.mode !== "CUSTOM" || !(rule.classIds || []).includes(classId)) continue;
    if (resolvedMap.has(uid)) continue;
    const user = userById.get(uid);
    if (!user?.id || String(user.madrasa_id || "") !== madrasaId) continue;
    const teacher =
      teacherByKey.get(uid) ||
      (user.teacher_id ? teacherByKey.get(String(user.teacher_id)) : null) ||
      null;
    const isTeacherAccount =
      TEACHER_ROLE_SET.has(String(user.role || "").toLowerCase()) || Boolean(teacher);
    if (!isTeacherAccount) continue;
    resolvedMap.set(uid, {
      user,
      teacher,
      roles: new Set<EligibleTeacherAssignmentRole>(["class_teacher"]),
      adminGranted: true,
    });
  }

  const results: EligibleTeacherOption[] = [];
  for (const [uid, entry] of resolvedMap.entries()) {
    const orderedRoles = Array.from(entry.roles).sort(
      (a, b) => ASSIGNMENT_ROLE_PRIORITY[a] - ASSIGNMENT_ROLE_PRIORITY[b],
    );
    const primaryRole = orderedRoles[0];
    const teacherName = entry.teacher
      ? [entry.teacher.first_name, entry.teacher.last_name].filter(Boolean).join(" ").trim()
      : "";
    // Never fall back to email or phone for display name
    const safeName = String(entry.user.full_name || "").trim() || teacherName || "উস্তাদ";

    results.push({
      user_id: uid,
      name: safeName,
      role: primaryRole,
      role_label: entry.adminGranted
        ? "প্রশাসন নির্ধারিত উস্তাদ"
        : orderedRoles.map((r) => ASSIGNMENT_ROLE_LABEL_BN[r]).join(" ও "),
    });
  }

  results.sort((a, b) => {
    const diff = ASSIGNMENT_ROLE_PRIORITY[a.role] - ASSIGNMENT_ROLE_PRIORITY[b.role];
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name, "bn");
  });

  return results;
}

/**
 * Lists eligible teachers (class teacher / in-charge / subject teacher with user account)
 * for `studentId`'s class, respecting admin access control rules.
 * Enforces guardian linked-child, teacher own-class, and admin tenant scope.
 * Never returns phone or email.
 */
export async function listEligibleTeachersForStudent(
  db: any,
  actor: MessagingActor,
  studentId: string,
): Promise<MessagingResult<EligibleTeacherOption[]>> {
  const studentRes = await verifyStudentAccess(db, actor, studentId);
  if (!studentRes.ok) return studentRes;

  const { config: accessControl } = await getMessagingAccessControl(actor.madrasaId);
  if (actor.kind === "guardian" && !accessControl.allowGuardianToTeacher) {
    return { ok: true, data: [] };
  }

  const teachers = await resolveEligibleTeachersForClass(
    db,
    actor.madrasaId,
    studentRes.data.classId,
    accessControl,
  );
  return { ok: true, data: teachers };
}

/**
 * Lists students the actor is authorized to start a conversation for (new-conversation picker).
 * Strictly scoped by role & tenant; returns id/name/roll/class only (no phone/email).
 */
export async function listMessagingStudents(
  db: any,
  actor: MessagingActor,
): Promise<MessagingResult<MessagingStudentOption[]>> {
  if (actor.kind === "guardian" && (!actor.linkedStudentIds || actor.linkedStudentIds.size === 0)) {
    return { ok: true, data: [] };
  }
  if (actor.kind === "teacher" && (!actor.allowedClassIds || actor.allowedClassIds.size === 0)) {
    return { ok: true, data: [] };
  }

  let query = db
    .from("students")
    .select("id, madrasa_id, first_name, last_name, roll_number, class_id, classes(id, name)")
    .eq("madrasa_id", actor.madrasaId)
    .order("roll_number", { ascending: true });

  if (actor.kind === "guardian") {
    query = query.in("id", Array.from(actor.linkedStudentIds!));
  } else if (actor.kind === "teacher") {
    query = query.in("class_id", Array.from(actor.allowedClassIds!));
  }

  const { data, error } = await query;
  if (error) {
    return {
      ok: false,
      status: 500,
      code: "INTERNAL_ERROR",
      error: "শিক্ষার্থী তালিকা লোড করা যায়নি।",
    };
  }

  const options: MessagingStudentOption[] = [];
  for (const s of Array.isArray(data) ? data : []) {
    if (!s?.id || String(s.madrasa_id || "") !== actor.madrasaId) continue;
    const sid = String(s.id);
    const cid = s.class_id ? String(s.class_id).trim() : null;
    if (actor.kind === "guardian" && !actor.linkedStudentIds?.has(sid)) continue;
    if (actor.kind === "teacher" && (!cid || !actor.allowedClassIds?.has(cid))) continue;
    const joinedClass = Array.isArray(s.classes) ? s.classes[0] : s.classes;
    options.push({
      id: sid,
      name: [s.first_name, s.last_name].filter(Boolean).join(" ").trim() || "শিক্ষার্থী",
      roll_number:
        s.roll_number !== undefined && s.roll_number !== null && String(s.roll_number).trim()
          ? String(s.roll_number).trim()
          : null,
      class_id: cid,
      class_name: String(joinedClass?.name || s.class_name || "").trim(),
    });
  }

  return { ok: true, data: options };
}

/**
 * Find-or-create a student-based conversation (GUARDIAN_TEACHER or GUARDIAN_OFFICE).
 * Prevents duplicate threads via deterministic `(madrasa_id, thread_key)` uniqueness.
 */
export async function findOrCreateConversation(
  db: any,
  actor: MessagingActor,
  input: {
    studentId: string;
    type: unknown;
    teacherUserId?: unknown;
    subject?: unknown;
  },
): Promise<MessagingResult<{ conversation: ConversationSummary; created: boolean }>> {
  // Missing/empty type is inferred from the request shape (chosen
  // teacher -> GUARDIAN_TEACHER, otherwise GUARDIAN_OFFICE); an explicit
  // invalid type still fails validation below.
  const convType = resolveConversationType(input.type, {
    teacherUserId: input.teacherUserId,
    actorKind: actor.kind,
  });
  if (!convType) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_ERROR",
      error: "কথোপকথনের ধরন সঠিক নয় (GUARDIAN_TEACHER অথবা GUARDIAN_OFFICE হতে হবে)।",
    };
  }

  let subject: string | null = null;
  if (input.subject !== undefined && input.subject !== null && input.subject !== "") {
    if (typeof input.subject !== "string") {
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_ERROR",
        error: "বিষয় টেক্সট ফরম্যাটে হতে হবে।",
      };
    }
    const cleanSubject = input.subject.trim();
    if (cleanSubject.length > MAX_CONVERSATION_SUBJECT_LENGTH) {
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_ERROR",
        error: `বিষয় সর্বোচ্চ ${MAX_CONVERSATION_SUBJECT_LENGTH} অক্ষরের মধ্যে হতে হবে।`,
      };
    }
    subject = cleanSubject || null;
  }

  const studentRes = await verifyStudentAccess(db, actor, input.studentId);
  if (!studentRes.ok) return studentRes;
  const student = studentRes.data;

  let targetTeacherUserId: string | null = null;

  if (convType === "GUARDIAN_OFFICE") {
    if (actor.kind === "teacher") {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        error: "শিক্ষক অভিভাবক-অফিস কথোপকথন তৈরি করতে পারবেন না।",
      };
    }
    targetTeacherUserId = null;
  } else {
    // GUARDIAN_TEACHER
    if (actor.kind === "teacher") {
      // Strictly server-derived: teacher can only open a thread as themselves
      targetTeacherUserId = actor.userId;
    } else {
      const requestedTeacher =
        typeof input.teacherUserId === "string" ? input.teacherUserId.trim() : "";
      if (!requestedTeacher) {
        return {
          ok: false,
          status: 400,
          code: "VALIDATION_ERROR",
          error: "শিক্ষকের সাথে কথোপকথনের জন্য teacher_user_id আবশ্যক।",
        };
      }

      const { data: teacherUser, error: tuErr } = await db
        .from("users")
        .select("id, madrasa_id, role")
        .eq("id", requestedTeacher)
        .eq("madrasa_id", actor.madrasaId)
        .maybeSingle();

      if (tuErr || !teacherUser || String(teacherUser.madrasa_id || "") !== actor.madrasaId) {
        return {
          ok: false,
          status: 404,
          code: "NOT_FOUND",
          error: "নির্বাচিত শিক্ষক এই মাদরাসায় পাওয়া যায়নি।",
        };
      }

      const targetRole = String(teacherUser.role || "").toLowerCase();
      let isValidTeacher = TEACHER_ROLE_SET.has(targetRole);
      if (!isValidTeacher) {
        try {
          const { data: tRow } = await db
            .from("teachers")
            .select("id")
            .eq("madrasa_id", actor.madrasaId)
            .eq("user_id", requestedTeacher)
            .maybeSingle();
          if (tRow?.id) isValidTeacher = true;
        } catch {
          // Ignore optional lookup failure
        }
      }

      if (!isValidTeacher) {
        return {
          ok: false,
          status: 400,
          code: "VALIDATION_ERROR",
          error: "নির্বাচিত ব্যবহারকারী শিক্ষক নন।",
        };
      }
      targetTeacherUserId = String(teacherUser.id);
    }
  }

  const threadKey = buildConversationThreadKey(convType, student.id, targetTeacherUserId);

  // 1. Check existing conversation first (idempotent no-duplicate find; existing threads stay intact)
  const { data: existingConv, error: findErr } = await db
    .from("conversations")
    .select("*")
    .eq("madrasa_id", actor.madrasaId)
    .eq("thread_key", threadKey)
    .maybeSingle();

  if (findErr) {
    if (isMessagingTableMissing(findErr)) {
      return {
        ok: false,
        status: 503,
        code: "MIGRATION_PENDING",
        error: MIGRATION_PENDING_MSG,
      };
    }
    return {
      ok: false,
      status: 500,
      code: "INTERNAL_ERROR",
      error: "কথোপকথন যাচাই করা যায়নি।",
    };
  }

  let convRow = existingConv;
  let created = false;

  if (actor.messagingBlocked) {
    return {
      ok: false,
      status: 403,
      code: "PERMISSION_DENIED",
      error: "প্রশাসন আপনার অভিভাবক মেসেজিং অ্যাক্সেস বন্ধ রেখেছে।",
    };
  }

  if (!convRow) {
    const { config: accessControl } = await getMessagingAccessControl(actor.madrasaId);

    if (actor.kind === "guardian" && convType === "GUARDIAN_TEACHER" && !accessControl.allowGuardianToTeacher) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        error: "মাদরাসা প্রশাসন অভিভাবক থেকে শিক্ষকে সরাসরি নতুন বার্তা শুরু করা বন্ধ রেখেছে।",
      };
    }
    if (actor.kind === "guardian" && convType === "GUARDIAN_OFFICE" && !accessControl.allowGuardianToOffice) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        error: "মাদরাসা প্রশাসন অভিভাবক থেকে অফিসে নতুন বার্তা শুরু করা বন্ধ রেখেছে।",
      };
    }
    if (actor.kind === "teacher" && !accessControl.allowTeacherInitiate) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        error: "মাদরাসা প্রশাসন শিক্ষকদের পক্ষ থেকে নতুন কথোপকথন শুরু করা বন্ধ রেখেছে।",
      };
    }

    // Enforce class-scoped teacher eligibility (including admin CUSTOM/BLOCKED rules)
    if (convType === "GUARDIAN_TEACHER" && targetTeacherUserId) {
      const eligibleTeachers = await resolveEligibleTeachersForClass(
        db,
        actor.madrasaId,
        student.classId,
        accessControl,
      );
      if (!eligibleTeachers.some((t) => t.user_id === targetTeacherUserId)) {
        return {
          ok: false,
          status: 400,
          code: "VALIDATION_ERROR",
          error: "নির্বাচিত শিক্ষক এই শিক্ষার্থীর জামাতের নির্ধারিত শিক্ষক নন।",
        };
      }
    }

    const nowIso = new Date().toISOString();
    const { data: inserted, error: insertErr } = await db
      .from("conversations")
      .insert({
        madrasa_id: actor.madrasaId,
        student_id: student.id,
        type: convType,
        thread_key: threadKey,
        teacher_user_id: targetTeacherUserId,
        subject,
        created_by: actor.userId,
        created_at: nowIso,
        updated_at: nowIso,
      })
      .select("*")
      .maybeSingle();

    if (insertErr) {
      if (isMessagingTableMissing(insertErr)) {
        return {
          ok: false,
          status: 503,
          code: "MIGRATION_PENDING",
          error: MIGRATION_PENDING_MSG,
        };
      }
      if (isUniqueViolation(insertErr)) {
        // Concurrent create race: re-fetch the winning row cleanly
        const { data: raced } = await db
          .from("conversations")
          .select("*")
          .eq("madrasa_id", actor.madrasaId)
          .eq("thread_key", threadKey)
          .maybeSingle();
        if (!raced) {
          return {
            ok: false,
            status: 500,
            code: "INTERNAL_ERROR",
            error: "কথোপকথন তৈরি করা যায়নি।",
          };
        }
        convRow = raced;
        created = false;
      } else {
        return {
          ok: false,
          status: 500,
          code: "INTERNAL_ERROR",
          error: "কথোপকথন তৈরি করা যায়নি।",
        };
      }
    } else if (!inserted) {
      return {
        ok: false,
        status: 500,
        code: "INTERNAL_ERROR",
        error: "কথোপকথন সংরক্ষণ করা যায়নি।",
      };
    } else {
      convRow = inserted;
      created = true;
    }
  }

  // 2. Sync tenant-scoped participants without clobbering existing read pointers
  const desiredParticipants: Array<{ userId: string; role: ParticipantRole }> = [
    { userId: actor.userId, role: actor.participantRole },
  ];

  if (convType === "GUARDIAN_TEACHER" && targetTeacherUserId) {
    desiredParticipants.push({ userId: targetTeacherUserId, role: "teacher" });
  }

  // Add linked guardian user(s) of this student within the same tenant
  try {
    const { data: guardianUsers } = await db
      .from("users")
      .select("id, madrasa_id")
      .eq("madrasa_id", actor.madrasaId)
      .eq("student_id", student.id);
    for (const gu of Array.isArray(guardianUsers) ? guardianUsers : []) {
      if (gu?.id && String(gu.madrasa_id || "") === actor.madrasaId) {
        desiredParticipants.push({ userId: String(gu.id), role: "guardian" });
      }
    }
  } catch {
    // Optional lookup fallback
  }

  // For GUARDIAN_OFFICE, enroll tenant office/admin staff so they see unread counts & notifications
  if (convType === "GUARDIAN_OFFICE") {
    try {
      const { data: officeUsers } = await db
        .from("users")
        .select("id, madrasa_id, role")
        .eq("madrasa_id", actor.madrasaId)
        .in("role", OFFICE_STAFF_ROLES)
        .limit(25);
      for (const ou of Array.isArray(officeUsers) ? officeUsers : []) {
        if (ou?.id && String(ou.madrasa_id || "") === actor.madrasaId) {
          const r = String(ou.role || "").toLowerCase();
          desiredParticipants.push({
            userId: String(ou.id),
            role: r === "office_staff" ? "office" : "admin",
          });
        }
      }
    } catch {
      // Optional lookup fallback
    }
  }

  const participants = await ensureParticipants(
    db,
    actor.madrasaId,
    String(convRow.id),
    desiredParticipants,
  );

  // Compute unread count for the caller on existing threads
  let unreadCount = 0;
  if (!created) {
    try {
      const { data: msgs } = await db
        .from("messages")
        .select("id, sender_id, created_at, deleted_at")
        .eq("madrasa_id", actor.madrasaId)
        .eq("conversation_id", String(convRow.id));
      const selfPart = participants.find((p: any) => String(p.user_id) === actor.userId);
      unreadCount = computeUnreadCountForThread(
        Array.isArray(msgs) ? msgs : [],
        actor.userId,
        selfPart,
      );
    } catch {
      unreadCount = 0;
    }
  }

  const userDir = await loadTenantUserDirectory(
    db,
    actor.madrasaId,
    participants.map((p: any) => String(p.user_id)),
  );

  return {
    ok: true,
    data: {
      conversation: hydrateConversationSummary({
        conv: convRow,
        student,
        participants,
        userDir,
        unreadCount,
      }),
      created,
    },
  };
}

/**
 * Send a message inside a verified conversation.
 * Idempotent on `(sender_id, client_message_id)`.
 * Dispatches notification orchestrator respecting per-madrasa channel settings;
 * never notifies the sender and strips confidential/OTP content from notification text.
 */
export async function sendMessage(
  db: any,
  actor: MessagingActor,
  input: {
    conversationId: string;
    body?: unknown;
    attachmentUrl?: unknown;
    clientMessageId?: unknown;
  },
): Promise<MessagingResult<{ message: MessageView; idempotent: boolean }>> {
  if (actor.messagingBlocked) {
    return {
      ok: false,
      status: 403,
      code: "PERMISSION_DENIED",
      error: "প্রশাসন আপনার অভিভাবক মেসেজিং অ্যাক্সেস বন্ধ রেখেছে।",
    };
  }

  let cleanBody = "";
  if (input.body !== undefined && input.body !== null) {
    if (typeof input.body !== "string") {
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_ERROR",
        error: "বার্তার বিষয়বস্তু টেক্সট ফরম্যাটে হতে হবে।",
      };
    }
    cleanBody = input.body.trim();
    if (cleanBody.length > MAX_MESSAGE_BODY_LENGTH) {
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_ERROR",
        error: `বার্তা সর্বোচ্চ ${MAX_MESSAGE_BODY_LENGTH} অক্ষরের মধ্যে হতে হবে।`,
      };
    }
  }

  const attCheck = validateAttachmentUrl(input.attachmentUrl);
  if (!attCheck.ok) {
    return { ok: false, status: 400, code: "VALIDATION_ERROR", error: attCheck.error };
  }
  const cleanAttachmentUrl = attCheck.value;

  if (!cleanBody && !cleanAttachmentUrl) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_ERROR",
      error: "বার্তা অথবা সংযুক্তি আবশ্যক।",
    };
  }

  const clientIdCheck = validateClientMessageId(input.clientMessageId);
  if (!clientIdCheck.ok) {
    return { ok: false, status: 400, code: "VALIDATION_ERROR", error: clientIdCheck.error };
  }
  const clientMessageId = clientIdCheck.value;

  const access = await verifyConversationAccess(db, actor, input.conversationId);
  if (!access.ok) return access;
  const { conversation, student, participants: initialParticipants } = access.data;
  const conversationId = String(conversation.id);

  // 1. Pre-insert idempotency lookup on (sender_id, client_message_id)
  if (clientMessageId) {
    const { data: existingMsg, error: dupErr } = await db
      .from("messages")
      .select("*")
      .eq("madrasa_id", actor.madrasaId)
      .eq("sender_id", actor.userId)
      .eq("client_message_id", clientMessageId)
      .maybeSingle();

    if (dupErr && isMessagingTableMissing(dupErr)) {
      return {
        ok: false,
        status: 503,
        code: "MIGRATION_PENDING",
        error: MIGRATION_PENDING_MSG,
      };
    }

    if (existingMsg && String(existingMsg.madrasa_id || "") === actor.madrasaId) {
      if (String(existingMsg.conversation_id) !== conversationId) {
        return {
          ok: false,
          status: 409,
          code: "CONFLICT",
          error: "এই client_message_id অন্য কথোপকথনে ব্যবহৃত হয়েছে।",
        };
      }
      return {
        ok: true,
        data: {
          message: {
            id: String(existingMsg.id),
            conversation_id: String(existingMsg.conversation_id),
            madrasa_id: String(existingMsg.madrasa_id),
            sender_id: String(existingMsg.sender_id),
            sender_name: actor.name,
            sender_role: actor.participantRole,
            client_message_id: existingMsg.client_message_id
              ? String(existingMsg.client_message_id)
              : null,
            body: existingMsg.deleted_at ? "" : String(existingMsg.body || ""),
            attachment_url: existingMsg.deleted_at
              ? null
              : existingMsg.attachment_url
                ? String(existingMsg.attachment_url)
                : null,
            edited_at: existingMsg.edited_at ? String(existingMsg.edited_at) : null,
            deleted_at: existingMsg.deleted_at ? String(existingMsg.deleted_at) : null,
            created_at: String(existingMsg.created_at || ""),
          },
          idempotent: true,
        },
      };
    }
  }

  // Ensure sender is enrolled as a participant
  const participants = await ensureParticipants(db, actor.madrasaId, conversationId, [
    { userId: actor.userId, role: actor.participantRole },
  ]);
  const allParticipants = participants.length > 0 ? participants : initialParticipants;

  const nowIso = new Date().toISOString();
  const { data: inserted, error: insertErr } = await db
    .from("messages")
    .insert({
      conversation_id: conversationId,
      madrasa_id: actor.madrasaId,
      sender_id: actor.userId,
      client_message_id: clientMessageId,
      body: cleanBody,
      attachment_url: cleanAttachmentUrl,
      edited_at: null,
      deleted_at: null,
      created_at: nowIso,
    })
    .select("*")
    .maybeSingle();

  if (insertErr) {
    if (isMessagingTableMissing(insertErr)) {
      return {
        ok: false,
        status: 503,
        code: "MIGRATION_PENDING",
        error: MIGRATION_PENDING_MSG,
      };
    }
    if (clientMessageId && isUniqueViolation(insertErr)) {
      // Concurrent idempotent retry won the unique index (sender_id, client_message_id)
      const { data: racedMsg } = await db
        .from("messages")
        .select("*")
        .eq("madrasa_id", actor.madrasaId)
        .eq("sender_id", actor.userId)
        .eq("client_message_id", clientMessageId)
        .maybeSingle();
      if (racedMsg) {
        if (String(racedMsg.conversation_id) !== conversationId) {
          return {
            ok: false,
            status: 409,
            code: "CONFLICT",
            error: "এই client_message_id অন্য কথোপকথনে ব্যবহৃত হয়েছে।",
          };
        }
        return {
          ok: true,
          data: {
            message: {
              id: String(racedMsg.id),
              conversation_id: String(racedMsg.conversation_id),
              madrasa_id: String(racedMsg.madrasa_id),
              sender_id: String(racedMsg.sender_id),
              sender_name: actor.name,
              sender_role: actor.participantRole,
              client_message_id: racedMsg.client_message_id
                ? String(racedMsg.client_message_id)
                : null,
              body: racedMsg.deleted_at ? "" : String(racedMsg.body || ""),
              attachment_url: racedMsg.deleted_at
                ? null
                : racedMsg.attachment_url
                  ? String(racedMsg.attachment_url)
                  : null,
              edited_at: racedMsg.edited_at ? String(racedMsg.edited_at) : null,
              deleted_at: racedMsg.deleted_at ? String(racedMsg.deleted_at) : null,
              created_at: String(racedMsg.created_at || ""),
            },
            idempotent: true,
          },
        };
      }
    }
    return {
      ok: false,
      status: 500,
      code: "INTERNAL_ERROR",
      error: "বার্তা পাঠানো যায়নি।",
    };
  }

  if (!inserted) {
    return {
      ok: false,
      status: 500,
      code: "INTERNAL_ERROR",
      error: "বার্তা সংরক্ষণ করা যায়নি।",
    };
  }

  const safePreview = buildSafeMessagePreview(cleanBody, Boolean(cleanAttachmentUrl));
  const msgCreatedAt = String(inserted.created_at || nowIso);

  // Update conversation summary & advance sender's read pointer
  await Promise.all([
    db
      .from("conversations")
      .update({
        last_message_id: inserted.id,
        last_message_at: msgCreatedAt,
        last_message_preview: safePreview,
        updated_at: nowIso,
      })
      .eq("id", conversationId)
      .eq("madrasa_id", actor.madrasaId),
    db
      .from("conversation_participants")
      .update({
        last_read_message_id: inserted.id,
        last_read_at: msgCreatedAt,
        updated_at: nowIso,
      })
      .eq("conversation_id", conversationId)
      .eq("madrasa_id", actor.madrasaId)
      .eq("user_id", actor.userId),
  ]).catch(() => {});

  // Dispatch notification orchestrator to other non-muted participants (NEVER notify sender)
  const recipients = allParticipants.filter(
    (p: any) =>
      p?.user_id &&
      String(p.user_id) !== actor.userId &&
      !p.muted_at &&
      String(p.madrasa_id || "") === actor.madrasaId,
  );

  if (recipients.length > 0) {
    const userDir = await loadTenantUserDirectory(
      db,
      actor.madrasaId,
      recipients.map((r: any) => String(r.user_id)),
      true,
    );
    const subject = `নতুন বার্তা — ${student.name}`;
    const notifBody = `${actor.name}: ${safePreview}`;

    // Deliberately omit `channels` / `fallbackChannels` so orchestrator respects
    // per-madrasa channel enable/disable & priority settings.
    await Promise.all(
      recipients.map((recipient: any) => {
        const uid = String(recipient.user_id);
        const info = userDir.get(uid);
        return dispatchNotification(MESSAGING_NEW_MESSAGE_EVENT, {
          madrasaId: actor.madrasaId,
          recipientUserId: uid,
          recipientStudentId: recipient.role === "guardian" ? student.id : null,
          recipientPhone: info?.phone || null,
          recipientEmail: info?.email || null,
          subject,
          body: notifBody,
          confidential: false,
          actorId: actor.userId,
          metadata: {
            conversationId,
            messageId: String(inserted.id),
            studentId: student.id,
            conversationType: conversation.type,
          },
        }).catch(() => {});
      }),
    );
  }

  return {
    ok: true,
    data: {
      message: {
        id: String(inserted.id),
        conversation_id: conversationId,
        madrasa_id: actor.madrasaId,
        sender_id: actor.userId,
        sender_name: actor.name,
        sender_role: actor.participantRole,
        client_message_id: inserted.client_message_id ? String(inserted.client_message_id) : null,
        body: String(inserted.body || ""),
        attachment_url: inserted.attachment_url ? String(inserted.attachment_url) : null,
        edited_at: inserted.edited_at ? String(inserted.edited_at) : null,
        deleted_at: inserted.deleted_at ? String(inserted.deleted_at) : null,
        created_at: msgCreatedAt,
      },
      idempotent: false,
    },
  };
}

/**
 * Lists conversations accessible to the actor with cursor pagination & unread counts.
 * Fail-soft when messaging tables are not yet migrated.
 */
/**
 * Lightweight unread summary across accessible conversations.
 * Uses DB RPC `messaging_unread_summary` when available (1 aggregate query, 0 message rows);
 * falls back fail-soft to narrow scoped queries without scanning user directory or message bodies.
 */
async function computeLightweightUnreadSummary(
  db: any,
  actor: MessagingActor,
): Promise<
  MessagingResult<{
    totalUnread: number;
    byConversation: Record<string, number>;
    migrationPending?: boolean;
  }>
> {
  if (actor.kind === "guardian" && (!actor.linkedStudentIds || actor.linkedStudentIds.size === 0)) {
    return { ok: true, data: { totalUnread: 0, byConversation: {} } };
  }
  if (actor.kind === "teacher" && (!actor.allowedClassIds || actor.allowedClassIds.size === 0)) {
    return { ok: true, data: { totalUnread: 0, byConversation: {} } };
  }

  // Fast path: additive SQL aggregate RPC (fail-soft if migration not yet applied)
  if (typeof db?.rpc === "function") {
    try {
      const { data: rpcRows, error: rpcErr } = await db.rpc("messaging_unread_summary", {
        p_madrasa_id: actor.madrasaId,
        p_actor_kind: actor.kind,
        p_user_id: actor.userId,
        p_linked_student_ids:
          actor.kind === "guardian" ? Array.from(actor.linkedStudentIds || []) : null,
        p_allowed_class_ids:
          actor.kind === "teacher" ? Array.from(actor.allowedClassIds || []) : null,
      });
      if (!rpcErr && Array.isArray(rpcRows)) {
        const byConversation: Record<string, number> = {};
        let totalUnread = 0;
        for (const r of rpcRows) {
          const cid = String(r?.conversation_id || "").trim();
          const count = Math.max(0, Number(r?.unread_count || 0));
          if (cid && count > 0) {
            byConversation[cid] = count;
            totalUnread += count;
          }
        }
        return { ok: true, data: { totalUnread, byConversation } };
      }
      if (rpcErr && isMessagingTableMissing(rpcErr)) {
        return { ok: true, data: { totalUnread: 0, byConversation: {}, migrationPending: true } };
      }
      // If RPC missing or errored, fall through to fail-soft PostgREST path
    } catch {
      // Fail-soft fallback
    }
  }

  // Fail-soft fallback: narrow scoped queries (no user directory, no message bodies, no deleted msgs)
  let convQuery = db
    .from("conversations")
    .select("id, madrasa_id, student_id, type, teacher_user_id")
    .eq("madrasa_id", actor.madrasaId);

  if (actor.kind === "guardian") {
    convQuery = convQuery.in("student_id", Array.from(actor.linkedStudentIds || []));
  } else if (actor.kind === "teacher") {
    convQuery = convQuery.eq("type", "GUARDIAN_TEACHER");
  }

  const { data: rawConvs, error: convErr } = await convQuery;
  if (convErr) {
    if (isMessagingTableMissing(convErr)) {
      return { ok: true, data: { totalUnread: 0, byConversation: {}, migrationPending: true } };
    }
    return {
      ok: false,
      status: 500,
      code: "INTERNAL_ERROR",
      error: "অপঠিত বার্তার সংখ্যা লোড করা যায়নি।",
    };
  }

  const tenantConvs = (Array.isArray(rawConvs) ? rawConvs : []).filter(
    (c: any) => c?.id && String(c.madrasa_id || "") === actor.madrasaId,
  );
  if (tenantConvs.length === 0) {
    return { ok: true, data: { totalUnread: 0, byConversation: {} } };
  }

  const convIds = tenantConvs.map((c: any) => String(c.id));
  const studentIds = Array.from(
    new Set(tenantConvs.map((c: any) => String(c.student_id || "")).filter(Boolean)),
  );

  const [{ data: studentRows }, { data: selfPartRows, error: partErr }] = await Promise.all([
    studentIds.length > 0
      ? db
          .from("students")
          .select("id, madrasa_id, class_id")
          .eq("madrasa_id", actor.madrasaId)
          .in("id", studentIds)
      : Promise.resolve({ data: [] }),
    db
      .from("conversation_participants")
      .select("conversation_id, madrasa_id, user_id, last_read_message_id, last_read_at")
      .eq("madrasa_id", actor.madrasaId)
      .eq("user_id", actor.userId)
      .in("conversation_id", convIds),
  ]);

  if (partErr && isMessagingTableMissing(partErr)) {
    return { ok: true, data: { totalUnread: 0, byConversation: {}, migrationPending: true } };
  }

  const studentClassMap = new Map<string, string | null>();
  for (const s of Array.isArray(studentRows) ? studentRows : []) {
    if (!s?.id || String(s.madrasa_id || "") !== actor.madrasaId) continue;
    studentClassMap.set(String(s.id), s.class_id ? String(s.class_id).trim() : null);
  }

  const selfPartByConv = new Map<string, any>();
  for (const p of Array.isArray(selfPartRows) ? selfPartRows : []) {
    if (
      !p?.conversation_id ||
      String(p.madrasa_id || "") !== actor.madrasaId ||
      String(p.user_id || "") !== actor.userId
    ) {
      continue;
    }
    selfPartByConv.set(String(p.conversation_id), p);
  }

  const accessibleConvIds: string[] = [];
  for (const c of tenantConvs) {
    const cid = String(c.id);
    const sid = String(c.student_id || "");
    if (!studentClassMap.has(sid)) continue;
    if (actor.kind === "guardian") {
      if (!actor.linkedStudentIds?.has(sid)) continue;
    } else if (actor.kind === "teacher") {
      if (String(c.type || "") !== "GUARDIAN_TEACHER") continue;
      const classId = studentClassMap.get(sid);
      if (!classId || !actor.allowedClassIds?.has(classId)) continue;
      if (String(c.teacher_user_id || "") !== actor.userId && !selfPartByConv.has(cid)) continue;
    }
    accessibleConvIds.push(cid);
  }

  if (accessibleConvIds.length === 0) {
    return { ok: true, data: { totalUnread: 0, byConversation: {} } };
  }

  const pointerIds = Array.from(
    new Set(
      accessibleConvIds
        .map((cid) => String(selfPartByConv.get(cid)?.last_read_message_id || "").trim())
        .filter(Boolean),
    ),
  );

  let msgQuery = db
    .from("messages")
    .select("id, conversation_id, madrasa_id, sender_id, created_at, deleted_at")
    .eq("madrasa_id", actor.madrasaId)
    .in("conversation_id", accessibleConvIds);

  if (typeof msgQuery.is === "function") {
    msgQuery = msgQuery.is("deleted_at", null);
  }
  if (typeof msgQuery.or === "function" && pointerIds.length > 0 && pointerIds.length <= 100) {
    msgQuery = msgQuery.or(`sender_id.neq.${actor.userId},id.in.(${pointerIds.join(",")})`);
  } else if (typeof msgQuery.neq === "function" && pointerIds.length === 0) {
    msgQuery = msgQuery.neq("sender_id", actor.userId);
  }

  const { data: msgRows, error: msgErr } = await msgQuery;
  if (msgErr) {
    if (isMessagingTableMissing(msgErr)) {
      return { ok: true, data: { totalUnread: 0, byConversation: {}, migrationPending: true } };
    }
    return {
      ok: false,
      status: 500,
      code: "INTERNAL_ERROR",
      error: "অপঠিত বার্তার সংখ্যা লোড করা যায়নি।",
    };
  }

  const msgsByConv = new Map<string, any[]>();
  for (const m of Array.isArray(msgRows) ? msgRows : []) {
    if (!m?.conversation_id || String(m.madrasa_id || "") !== actor.madrasaId) continue;
    const cid = String(m.conversation_id);
    if (!msgsByConv.has(cid)) msgsByConv.set(cid, []);
    msgsByConv.get(cid)!.push(m);
  }

  const byConversation: Record<string, number> = {};
  let totalUnread = 0;
  for (const cid of accessibleConvIds) {
    const unread = computeUnreadCountForThread(
      msgsByConv.get(cid) || [],
      actor.userId,
      selfPartByConv.get(cid) || null,
    );
    if (unread > 0) {
      byConversation[cid] = unread;
      totalUnread += unread;
    }
  }

  return { ok: true, data: { totalUnread, byConversation } };
}

/**
 * Lists conversations accessible to `actor` with reverse-chronological cursor pagination.
 * Uses DB-level ORDER + LIMIT (RPC `messaging_list_conversations_page` or scoped PostgREST
 * order+limit) and a lightweight separate unread query instead of whole-tenant scans.
 */
export async function listConversations(
  db: any,
  actor: MessagingActor,
  params: {
    cursor?: string | null;
    limit?: number;
    studentId?: string | null;
    type?: unknown;
  } = {},
): Promise<MessagingResult<CursorPage<ConversationSummary> & { totalUnread: number }>> {
  const limit = Math.max(1, Math.min(50, Math.floor(Number(params.limit) || 20)));

  let decodedCursor: { ts: string; id: string } | null = null;
  if (params.cursor !== undefined && params.cursor !== null && String(params.cursor).trim() !== "") {
    decodedCursor = decodeMessagingCursor(String(params.cursor));
    if (!decodedCursor) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_CURSOR",
        error: "পেজিনেশন কার্সার সঠিক নয়।",
      };
    }
  }

  let typeFilter: ConversationType | null = null;
  if (params.type !== undefined && params.type !== null && String(params.type).trim() !== "") {
    typeFilter = normalizeConversationType(params.type);
    if (!typeFilter) {
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_ERROR",
        error: "কথোপকথনের ধরন ফিল্টার সঠিক নয়।",
      };
    }
  }

  let studentFilter: string | null = null;
  if (params.studentId !== undefined && params.studentId !== null && String(params.studentId).trim() !== "") {
    const check = await verifyStudentAccess(db, actor, String(params.studentId));
    if (!check.ok) return check;
    studentFilter = check.data.id;
  }

  // Short-circuit empty guardian/teacher scopes (fail-closed)
  if (actor.kind === "guardian" && (!actor.linkedStudentIds || actor.linkedStudentIds.size === 0)) {
    return { ok: true, data: { items: [], nextCursor: null, hasMore: false, totalUnread: 0 } };
  }
  if (actor.kind === "teacher") {
    if (!actor.allowedClassIds || actor.allowedClassIds.size === 0) {
      return { ok: true, data: { items: [], nextCursor: null, hasMore: false, totalUnread: 0 } };
    }
    if (typeFilter === "GUARDIAN_OFFICE") {
      return { ok: true, data: { items: [], nextCursor: null, hasMore: false, totalUnread: 0 } };
    }
  }

  // Helper to hydrate ONLY the final page of conversations (never the whole tenant)
  const hydratePage = async (
    pageConvs: any[],
    hasMore: boolean,
    unreadByConv: Record<string, number>,
    totalUnread: number,
    preloadedStudents?: Map<string, VerifiedStudentRow>,
    preloadedParts?: Map<string, any[]>,
  ): Promise<MessagingResult<CursorPage<ConversationSummary> & { totalUnread: number }>> => {
    if (pageConvs.length === 0) {
      return { ok: true, data: { items: [], nextCursor: null, hasMore: false, totalUnread } };
    }

    const pageConvIds = pageConvs.map((c: any) => String(c.id));
    const pageStudentIds = Array.from(
      new Set(pageConvs.map((c: any) => String(c.student_id || "")).filter(Boolean)),
    );

    const [studentRowsRes, partRowsRes] = await Promise.all([
      preloadedStudents
        ? Promise.resolve({ data: null, error: null })
        : pageStudentIds.length > 0
          ? db
              .from("students")
              .select("id, madrasa_id, first_name, last_name, roll_number, class_id, classes(id, name)")
              .eq("madrasa_id", actor.madrasaId)
              .in("id", pageStudentIds)
          : Promise.resolve({ data: [], error: null }),
      preloadedParts
        ? Promise.resolve({ data: null, error: null })
        : db
            .from("conversation_participants")
            .select(PARTICIPANT_SELECT_COLUMNS)
            .eq("madrasa_id", actor.madrasaId)
            .in("conversation_id", pageConvIds),
    ]);

    if (partRowsRes.error && isMessagingTableMissing(partRowsRes.error)) {
      return {
        ok: true,
        data: { items: [], nextCursor: null, hasMore: false, totalUnread: 0, migrationPending: true },
      };
    }

    const studentMap = preloadedStudents || new Map<string, VerifiedStudentRow>();
    if (!preloadedStudents) {
      for (const s of Array.isArray(studentRowsRes.data) ? studentRowsRes.data : []) {
        if (!s?.id || String(s.madrasa_id || "") !== actor.madrasaId) continue;
        const joinedClass = Array.isArray(s.classes) ? s.classes[0] : s.classes;
        studentMap.set(String(s.id), {
          id: String(s.id),
          madrasaId: String(s.madrasa_id),
          name: [s.first_name, s.last_name].filter(Boolean).join(" ").trim() || "শিক্ষার্থী",
          rollNumber:
            s.roll_number !== undefined && s.roll_number !== null && String(s.roll_number).trim()
              ? String(s.roll_number).trim()
              : null,
          classId: s.class_id ? String(s.class_id).trim() : null,
          className: String(joinedClass?.name || s.class_name || "").trim(),
        });
      }
    }

    const partsByConv = preloadedParts || new Map<string, any[]>();
    if (!preloadedParts) {
      for (const p of Array.isArray(partRowsRes.data) ? partRowsRes.data : []) {
        if (!p?.conversation_id || String(p.madrasa_id || "") !== actor.madrasaId) continue;
        const cid = String(p.conversation_id);
        if (!partsByConv.has(cid)) partsByConv.set(cid, []);
        partsByConv.get(cid)!.push(p);
      }
    }

    const pageUserIds: string[] = [];
    for (const c of pageConvs) {
      for (const p of partsByConv.get(String(c.id)) || []) {
        if (p?.user_id) pageUserIds.push(String(p.user_id));
      }
    }
    const userDir = await loadTenantUserDirectory(db, actor.madrasaId, pageUserIds);

    const items = pageConvs.map((c: any) => {
      const cid = String(c.id);
      return hydrateConversationSummary({
        conv: c,
        student: studentMap.get(String(c.student_id)) || null,
        participants: partsByConv.get(cid) || [],
        userDir,
        unreadCount: unreadByConv[cid] || 0,
      });
    });

    const lastConv = pageConvs[pageConvs.length - 1];
    const nextCursor =
      hasMore && lastConv
        ? encodeMessagingCursor({
            ts: String(lastConv.last_message_at || lastConv.created_at || new Date(0).toISOString()),
            id: String(lastConv.id),
          })
        : null;

    return {
      ok: true,
      data: {
        items,
        nextCursor,
        hasMore,
        totalUnread,
      },
    };
  };

  // Fast path: DB-side ORDER + LIMIT + scope RPC paired with lightweight unread RPC
  if (typeof db?.rpc === "function") {
    try {
      const [pageRpc, unreadRes] = await Promise.all([
        db.rpc("messaging_list_conversations_page", {
          p_madrasa_id: actor.madrasaId,
          p_actor_kind: actor.kind,
          p_user_id: actor.userId,
          p_linked_student_ids:
            actor.kind === "guardian" ? Array.from(actor.linkedStudentIds || []) : null,
          p_allowed_class_ids:
            actor.kind === "teacher" ? Array.from(actor.allowedClassIds || []) : null,
          p_student_id: studentFilter,
          p_type: typeFilter,
          p_cursor_ts: decodedCursor?.ts ?? null,
          p_cursor_id: decodedCursor?.id ?? null,
          p_limit: limit,
        }),
        computeLightweightUnreadSummary(db, actor),
      ]);

      if (pageRpc.error && isMessagingTableMissing(pageRpc.error)) {
        return {
          ok: true,
          data: {
            items: [],
            nextCursor: null,
            hasMore: false,
            totalUnread: 0,
            migrationPending: true,
          },
        };
      }

      if (!pageRpc.error && Array.isArray(pageRpc.data) && unreadRes.ok) {
        if (unreadRes.data.migrationPending) {
          return {
            ok: true,
            data: {
              items: [],
              nextCursor: null,
              hasMore: false,
              totalUnread: 0,
              migrationPending: true,
            },
          };
        }
        const verifiedRows = pageRpc.data.filter(
          (c: any) => c?.id && String(c.madrasa_id || "") === actor.madrasaId,
        );
        const hasMore = verifiedRows.length > limit;
        const pageConvs = verifiedRows.slice(0, limit);
        return hydratePage(
          pageConvs,
          hasMore,
          unreadRes.data.byConversation,
          unreadRes.data.totalUnread,
        );
      }
      // If RPC not installed yet (`isMessagingRpcMissing`), fall through fail-soft
    } catch {
      // Fall through fail-soft
    }
  }

  // Fail-soft fallback: scoped PostgREST query with DB-level ORDER + LIMIT + lightweight unread
  let query = db
    .from("conversations")
    .select(CONVERSATION_SELECT_COLUMNS)
    .eq("madrasa_id", actor.madrasaId);

  if (studentFilter) {
    query = query.eq("student_id", studentFilter);
  } else if (actor.kind === "guardian") {
    query = query.in("student_id", Array.from(actor.linkedStudentIds || []));
  }

  if (typeFilter) {
    query = query.eq("type", typeFilter);
  } else if (actor.kind === "teacher") {
    query = query.eq("type", "GUARDIAN_TEACHER");
  }

  const supportsDbPaging = typeof query.or === "function";
  if (supportsDbPaging) {
    // `updated_at` tracks `COALESCE(last_message_at, created_at)` on insert & sendMessage
    query = query
      .order("updated_at", { ascending: false })
      .order("id", { ascending: false });
    if (decodedCursor) {
      query = query.or(
        `updated_at.lt.${decodedCursor.ts},and(updated_at.eq.${decodedCursor.ts},id.lt.${decodedCursor.id})`,
      );
    }
    const dbFetchLimit =
      actor.kind === "teacher" ? Math.min(200, (limit + 1) * 4) : limit + 1;
    query = query.limit(dbFetchLimit);
  }

  const [{ data: rawConvs, error: convErr }, unreadRes] = await Promise.all([
    query,
    computeLightweightUnreadSummary(db, actor),
  ]);

  if (convErr) {
    if (isMessagingTableMissing(convErr)) {
      return {
        ok: true,
        data: {
          items: [],
          nextCursor: null,
          hasMore: false,
          totalUnread: 0,
          migrationPending: true,
        },
      };
    }
    return {
      ok: false,
      status: 500,
      code: "INTERNAL_ERROR",
      error: "কথোপকথন তালিকা লোড করা যায়নি।",
    };
  }
  if (!unreadRes.ok) return unreadRes;
  if (unreadRes.data.migrationPending) {
    return {
      ok: true,
      data: {
        items: [],
        nextCursor: null,
        hasMore: false,
        totalUnread: 0,
        migrationPending: true,
      },
    };
  }

  const tenantConvs = (Array.isArray(rawConvs) ? rawConvs : []).filter(
    (c: any) => c?.id && String(c.madrasa_id || "") === actor.madrasaId,
  );
  if (tenantConvs.length === 0) {
    return {
      ok: true,
      data: { items: [], nextCursor: null, hasMore: false, totalUnread: unreadRes.data.totalUnread },
    };
  }

  const studentIds = Array.from(
    new Set(tenantConvs.map((c: any) => String(c.student_id || "")).filter(Boolean)),
  );
  const convIds = tenantConvs.map((c: any) => String(c.id));

  const [{ data: studentRows }, { data: allPartRows, error: partErr }] = await Promise.all([
    studentIds.length > 0
      ? db
          .from("students")
          .select("id, madrasa_id, first_name, last_name, roll_number, class_id, classes(id, name)")
          .eq("madrasa_id", actor.madrasaId)
          .in("id", studentIds)
      : Promise.resolve({ data: [] }),
    db
      .from("conversation_participants")
      .select(PARTICIPANT_SELECT_COLUMNS)
      .eq("madrasa_id", actor.madrasaId)
      .in("conversation_id", convIds),
  ]);

  if (partErr && isMessagingTableMissing(partErr)) {
    return {
      ok: true,
      data: {
        items: [],
        nextCursor: null,
        hasMore: false,
        totalUnread: 0,
        migrationPending: true,
      },
    };
  }

  const studentMap = new Map<string, VerifiedStudentRow>();
  for (const s of Array.isArray(studentRows) ? studentRows : []) {
    if (!s?.id || String(s.madrasa_id || "") !== actor.madrasaId) continue;
    const joinedClass = Array.isArray(s.classes) ? s.classes[0] : s.classes;
    studentMap.set(String(s.id), {
      id: String(s.id),
      madrasaId: String(s.madrasa_id),
      name: [s.first_name, s.last_name].filter(Boolean).join(" ").trim() || "শিক্ষার্থী",
      rollNumber:
        s.roll_number !== undefined && s.roll_number !== null && String(s.roll_number).trim()
          ? String(s.roll_number).trim()
          : null,
      classId: s.class_id ? String(s.class_id).trim() : null,
      className: String(joinedClass?.name || s.class_name || "").trim(),
    });
  }

  const partsByConv = new Map<string, any[]>();
  for (const p of Array.isArray(allPartRows) ? allPartRows : []) {
    if (!p?.conversation_id || String(p.madrasa_id || "") !== actor.madrasaId) continue;
    const cid = String(p.conversation_id);
    if (!partsByConv.has(cid)) partsByConv.set(cid, []);
    partsByConv.get(cid)!.push(p);
  }

  // Enforce actor scope per conversation
  const accessibleConvs = tenantConvs.filter((c: any) => {
    const sid = String(c.student_id || "");
    const stu = studentMap.get(sid);
    if (!stu) return false;

    if (actor.kind === "guardian") {
      return Boolean(actor.linkedStudentIds?.has(sid));
    }
    if (actor.kind === "teacher") {
      if (String(c.type || "") !== "GUARDIAN_TEACHER") return false;
      if (!stu.classId || !actor.allowedClassIds?.has(stu.classId)) return false;
      const parts = partsByConv.get(String(c.id)) || [];
      return (
        String(c.teacher_user_id || "") === actor.userId ||
        parts.some((p: any) => String(p.user_id) === actor.userId)
      );
    }
    return true;
  });

  // Sort DESC by activity timestamp (last_message_at ?? created_at), tie-break by id DESC
  accessibleConvs.sort((a: any, b: any) => {
    const tsA = String(a.last_message_at || a.created_at || "");
    const tsB = String(b.last_message_at || b.created_at || "");
    return compareIsoDesc(tsA, String(a.id), tsB, String(b.id));
  });

  const afterCursor = decodedCursor
    ? accessibleConvs.filter((c: any) => {
        const ts = String(c.last_message_at || c.created_at || "");
        return isStrictlyAfterCursorDesc(ts, String(c.id), decodedCursor!);
      })
    : accessibleConvs;

  const hasMore = afterCursor.length > limit;
  const pageConvs = afterCursor.slice(0, limit);

  return hydratePage(
    pageConvs,
    hasMore,
    unreadRes.data.byConversation,
    unreadRes.data.totalUnread,
    studentMap,
    partsByConv,
  );
}

/**
 * Lists messages in a verified conversation with DB-side reverse-chronological ORDER + LIMIT
 * cursor pagination (no full-thread scans).
 */
export async function listMessages(
  db: any,
  actor: MessagingActor,
  conversationId: string,
  params: { cursor?: string | null; limit?: number } = {},
): Promise<MessagingResult<CursorPage<MessageView>>> {
  const limit = Math.max(1, Math.min(100, Math.floor(Number(params.limit) || 30)));

  let decodedCursor: { ts: string; id: string } | null = null;
  if (params.cursor !== undefined && params.cursor !== null && String(params.cursor).trim() !== "") {
    decodedCursor = decodeMessagingCursor(String(params.cursor));
    if (!decodedCursor) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_CURSOR",
        error: "পেজিনেশন কার্সার সঠিক নয়।",
      };
    }
  }

  const access = await verifyConversationAccess(db, actor, conversationId);
  if (!access.ok) return access;
  const { conversation, participants } = access.data;
  const cid = String(conversation.id);

  let msgQuery = db
    .from("messages")
    .select(MESSAGE_SELECT_COLUMNS)
    .eq("conversation_id", cid)
    .eq("madrasa_id", actor.madrasaId);

  const supportsDbPaging = typeof msgQuery.or === "function";
  if (supportsDbPaging) {
    msgQuery = msgQuery
      .order("created_at", { ascending: false })
      .order("id", { ascending: false });
    if (decodedCursor) {
      msgQuery = msgQuery.or(
        `created_at.lt.${decodedCursor.ts},and(created_at.eq.${decodedCursor.ts},id.lt.${decodedCursor.id})`,
      );
    }
    msgQuery = msgQuery.limit(limit + 1);
  }

  const { data: rawMsgs, error: msgErr } = await msgQuery;

  if (msgErr) {
    if (isMessagingTableMissing(msgErr)) {
      return {
        ok: true,
        data: { items: [], nextCursor: null, hasMore: false, migrationPending: true },
      };
    }
    return {
      ok: false,
      status: 500,
      code: "INTERNAL_ERROR",
      error: "বার্তা লোড করা যায়নি।",
    };
  }

  const tenantMsgs = (Array.isArray(rawMsgs) ? rawMsgs : []).filter(
    (m: any) => m?.id && String(m.madrasa_id || "") === actor.madrasaId,
  );

  tenantMsgs.sort((a: any, b: any) =>
    compareIsoDesc(String(a.created_at || ""), String(a.id), String(b.created_at || ""), String(b.id)),
  );

  const afterCursor = decodedCursor
    ? tenantMsgs.filter((m: any) =>
        isStrictlyAfterCursorDesc(String(m.created_at || ""), String(m.id), decodedCursor!),
      )
    : tenantMsgs;

  const hasMore = afterCursor.length > limit;
  const pageRows = afterCursor.slice(0, limit);

  const roleByUser = new Map<string, ParticipantRole>();
  for (const p of participants) {
    if (p?.user_id && p?.role) roleByUser.set(String(p.user_id), p.role as ParticipantRole);
  }
  const userDir = await loadTenantUserDirectory(
    db,
    actor.madrasaId,
    pageRows.map((m: any) => String(m.sender_id || "")),
  );

  const items: MessageView[] = pageRows.map((m: any) => {
    const sid = String(m.sender_id);
    const deleted = Boolean(m.deleted_at);
    return {
      id: String(m.id),
      conversation_id: cid,
      madrasa_id: actor.madrasaId,
      sender_id: sid,
      sender_name: userDir.get(sid)?.name || "ব্যবহারকারী",
      sender_role: roleByUser.get(sid) || null,
      client_message_id: m.client_message_id ? String(m.client_message_id) : null,
      body: deleted ? "" : String(m.body || ""),
      attachment_url: deleted ? null : m.attachment_url ? String(m.attachment_url) : null,
      edited_at: m.edited_at ? String(m.edited_at) : null,
      deleted_at: m.deleted_at ? String(m.deleted_at) : null,
      created_at: String(m.created_at || ""),
    };
  });

  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && lastRow
      ? encodeMessagingCursor({
          ts: String(lastRow.created_at || new Date(0).toISOString()),
          id: String(lastRow.id),
        })
      : null;

  return {
    ok: true,
    data: { items, nextCursor, hasMore },
  };
}

/**
 * Advances the caller's `last_read_message_id` / `last_read_at` pointer monotonically.
 * Never moves the read pointer backwards and verifies the target message belongs to
 * this conversation & tenant. Uses bounded point/limit(1) queries on real PostgREST.
 */
export async function markConversationRead(
  db: any,
  actor: MessagingActor,
  input: {
    conversationId: string;
    lastReadMessageId?: unknown;
  },
): Promise<
  MessagingResult<{
    conversation_id: string;
    last_read_message_id: string | null;
    last_read_at: string | null;
    unread_count: number;
  }>
> {
  if (
    input.lastReadMessageId !== undefined &&
    input.lastReadMessageId !== null &&
    typeof input.lastReadMessageId !== "string"
  ) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_ERROR",
      error: "last_read_message_id টেক্সট ফরম্যাটে হতে হবে।",
    };
  }
  const requestedMessageId =
    typeof input.lastReadMessageId === "string" ? input.lastReadMessageId.trim() : "";

  const access = await verifyConversationAccess(db, actor, input.conversationId);
  if (!access.ok) return access;
  const { conversation, participants: verifiedParticipants } = access.data;
  const cid = String(conversation.id);

  // Reuse already-fetched participants when caller is already enrolled
  const alreadyParticipant = verifiedParticipants.some(
    (p: any) => String(p.user_id) === actor.userId,
  );
  const participants = alreadyParticipant
    ? verifiedParticipants
    : await ensureParticipants(db, actor.madrasaId, cid, [
        { userId: actor.userId, role: actor.participantRole },
      ]);
  const selfPart = participants.find((p: any) => String(p.user_id) === actor.userId) || null;

  const probe = db.from("messages").select("id");
  const supportsDbPaging = typeof probe?.or === "function" && typeof probe?.gt === "function";

  if (supportsDbPaging) {
    let targetMsg: any = null;
    let markedLatestActive = false;

    if (requestedMessageId) {
      const { data: found, error: findErr } = await db
        .from("messages")
        .select("id, conversation_id, madrasa_id, sender_id, created_at, deleted_at")
        .eq("conversation_id", cid)
        .eq("madrasa_id", actor.madrasaId)
        .eq("id", requestedMessageId)
        .maybeSingle();

      if (findErr) {
        if (isMessagingTableMissing(findErr)) {
          return { ok: false, status: 503, code: "MIGRATION_PENDING", error: MIGRATION_PENDING_MSG };
        }
        return { ok: false, status: 500, code: "INTERNAL_ERROR", error: "বার্তার তথ্য যাচাই করা যায়নি।" };
      }
      if (!found || String(found.madrasa_id || "") !== actor.madrasaId) {
        return {
          ok: false,
          status: 404,
          code: "NOT_FOUND",
          error: "নির্বাচিত বার্তাটি এই কথোপকথনে পাওয়া যায়নি।",
        };
      }
      targetMsg = found;
    } else {
      const { data: latestActive, error: latestErr } = await db
        .from("messages")
        .select("id, conversation_id, madrasa_id, sender_id, created_at, deleted_at")
        .eq("conversation_id", cid)
        .eq("madrasa_id", actor.madrasaId)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1);

      if (latestErr) {
        if (isMessagingTableMissing(latestErr)) {
          return { ok: false, status: 503, code: "MIGRATION_PENDING", error: MIGRATION_PENDING_MSG };
        }
        return { ok: false, status: 500, code: "INTERNAL_ERROR", error: "বার্তার তথ্য যাচাই করা যায়নি।" };
      }
      targetMsg = Array.isArray(latestActive) ? latestActive[0] || null : null;
      if (targetMsg) {
        markedLatestActive = true;
      } else {
        const { data: latestAny } = await db
          .from("messages")
          .select("id, conversation_id, madrasa_id, sender_id, created_at, deleted_at")
          .eq("conversation_id", cid)
          .eq("madrasa_id", actor.madrasaId)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(1);
        targetMsg = Array.isArray(latestAny) ? latestAny[0] || null : null;
        markedLatestActive = true;
      }
    }

    const nowIso = new Date().toISOString();
    let nextPointerId: string | null = targetMsg ? String(targetMsg.id) : null;
    let nextPointerAt: string | null = targetMsg ? String(targetMsg.created_at || nowIso) : nowIso;
    let nextPointerDeleted = Boolean(targetMsg?.deleted_at);

    const curId = selfPart?.last_read_message_id ? String(selfPart.last_read_message_id) : "";
    const curAt = selfPart?.last_read_at ? String(selfPart.last_read_at) : "";

    // Monotonic check without scanning the whole thread
    if (curId || curAt) {
      let curMsgAt = curAt;
      let curMsgDeleted = false;
      if (curId && nextPointerId && curId !== nextPointerId) {
        const { data: curMsg } = await db
          .from("messages")
          .select("id, created_at, deleted_at")
          .eq("conversation_id", cid)
          .eq("madrasa_id", actor.madrasaId)
          .eq("id", curId)
          .maybeSingle();
        if (curMsg?.created_at) {
          curMsgAt = String(curMsg.created_at);
          curMsgDeleted = Boolean(curMsg.deleted_at);
        }
      }
      if (curId && nextPointerId && curMsgAt && nextPointerAt) {
        if (compareIsoAsc(curMsgAt, curId, nextPointerAt, nextPointerId) > 0) {
          nextPointerId = curId;
          nextPointerAt = curAt || curMsgAt;
          nextPointerDeleted = curMsgDeleted;
        }
      } else if (curAt && nextPointerAt && (Date.parse(curAt) || 0) > (Date.parse(nextPointerAt) || 0)) {
        nextPointerId = curId || nextPointerId;
        nextPointerAt = curAt;
      }
    }

    const pointerUnchanged =
      (curId || null) === (nextPointerId || null) &&
      (curAt || null) === (nextPointerAt || null);

    if (!pointerUnchanged) {
      const { error: updErr } = await db
        .from("conversation_participants")
        .update({
          last_read_message_id: nextPointerId,
          last_read_at: nextPointerAt,
          updated_at: nowIso,
        })
        .eq("conversation_id", cid)
        .eq("madrasa_id", actor.madrasaId)
        .eq("user_id", actor.userId);

      if (updErr) {
        if (isMessagingTableMissing(updErr)) {
          return { ok: false, status: 503, code: "MIGRATION_PENDING", error: MIGRATION_PENDING_MSG };
        }
        return {
          ok: false,
          status: 500,
          code: "INTERNAL_ERROR",
          error: "পঠিত অবস্থান সংরক্ষণ করা যায়নি।",
        };
      }
    }

    let unreadCount = 0;
    if (!markedLatestActive) {
      let countQuery = db
        .from("messages")
        .select("id", { count: "exact", head: true })
        .eq("conversation_id", cid)
        .eq("madrasa_id", actor.madrasaId)
        .is("deleted_at", null)
        .neq("sender_id", actor.userId);

      if (nextPointerId && nextPointerAt && !nextPointerDeleted) {
        countQuery = countQuery.or(
          `created_at.gt.${nextPointerAt},and(created_at.eq.${nextPointerAt},id.gt.${nextPointerId})`,
        );
      } else if (nextPointerAt) {
        countQuery = countQuery.gt("created_at", nextPointerAt);
      }
      const { count } = await countQuery;
      unreadCount = typeof count === "number" ? count : 0;
    }

    return {
      ok: true,
      data: {
        conversation_id: cid,
        last_read_message_id: nextPointerId,
        last_read_at: nextPointerAt,
        unread_count: unreadCount,
      },
    };
  }

  // Fallback for minimal mock DBs without `.or`/`.gt`
  const { data: rawMsgs, error: msgErr } = await db
    .from("messages")
    .select("id, conversation_id, madrasa_id, sender_id, created_at, deleted_at")
    .eq("conversation_id", cid)
    .eq("madrasa_id", actor.madrasaId);

  if (msgErr) {
    if (isMessagingTableMissing(msgErr)) {
      return {
        ok: false,
        status: 503,
        code: "MIGRATION_PENDING",
        error: MIGRATION_PENDING_MSG,
      };
    }
    return {
      ok: false,
      status: 500,
      code: "INTERNAL_ERROR",
      error: "বার্তার তথ্য যাচাই করা যায়নি।",
    };
  }

  const threadMsgs = (Array.isArray(rawMsgs) ? rawMsgs : [])
    .filter((m: any) => m?.id && String(m.madrasa_id || "") === actor.madrasaId)
    .sort((a: any, b: any) =>
      compareIsoAsc(String(a.created_at || ""), String(a.id), String(b.created_at || ""), String(b.id)),
    );

  let targetMsg: any = null;
  if (requestedMessageId) {
    targetMsg = threadMsgs.find((m: any) => String(m.id) === requestedMessageId) || null;
    if (!targetMsg) {
      return {
        ok: false,
        status: 404,
        code: "NOT_FOUND",
        error: "নির্বাচিত বার্তাটি এই কথোপকথনে পাওয়া যায়নি।",
      };
    }
  } else {
    const activeMsgs = threadMsgs.filter((m: any) => !m.deleted_at);
    targetMsg = activeMsgs[activeMsgs.length - 1] || threadMsgs[threadMsgs.length - 1] || null;
  }

  const nowIso = new Date().toISOString();
  let nextPointerId: string | null = targetMsg ? String(targetMsg.id) : null;
  let nextPointerAt: string | null = targetMsg ? String(targetMsg.created_at || nowIso) : nowIso;

  // Monotonic check: never move read pointer backwards
  if (selfPart?.last_read_message_id || selfPart?.last_read_at) {
    const curId = selfPart.last_read_message_id ? String(selfPart.last_read_message_id) : "";
    const curAt = selfPart.last_read_at ? String(selfPart.last_read_at) : "";
    if (curId && nextPointerId) {
      const curIdx = threadMsgs.findIndex((m: any) => String(m.id) === curId);
      const nextIdx = threadMsgs.findIndex((m: any) => String(m.id) === nextPointerId);
      if (curIdx >= 0 && nextIdx >= 0 && curIdx > nextIdx) {
        nextPointerId = curId;
        nextPointerAt = curAt || String(threadMsgs[curIdx].created_at || nowIso);
      }
    } else if (curAt && nextPointerAt && (Date.parse(curAt) || 0) > (Date.parse(nextPointerAt) || 0)) {
      nextPointerId = curId || nextPointerId;
      nextPointerAt = curAt;
    }
  }

  const { error: updErr } = await db
    .from("conversation_participants")
    .update({
      last_read_message_id: nextPointerId,
      last_read_at: nextPointerAt,
      updated_at: nowIso,
    })
    .eq("conversation_id", cid)
    .eq("madrasa_id", actor.madrasaId)
    .eq("user_id", actor.userId);

  if (updErr) {
    if (isMessagingTableMissing(updErr)) {
      return {
        ok: false,
        status: 503,
        code: "MIGRATION_PENDING",
        error: MIGRATION_PENDING_MSG,
      };
    }
    return {
      ok: false,
      status: 500,
      code: "INTERNAL_ERROR",
      error: "পঠিত অবস্থান সংরক্ষণ করা যায়নি।",
    };
  }

  const unreadCount = computeUnreadCountForThread(threadMsgs, actor.userId, {
    last_read_message_id: nextPointerId,
    last_read_at: nextPointerAt,
  });

  return {
    ok: true,
    data: {
      conversation_id: cid,
      last_read_message_id: nextPointerId,
      last_read_at: nextPointerAt,
      unread_count: unreadCount,
    },
  };
}

/**
 * Returns total & per-conversation unread counts across all threads accessible to `actor`.
 * Uses a lightweight dedicated unread query instead of running full `listConversations`.
 * Fail-soft before SQL migration runs.
 */
export async function getUnreadSummary(
  db: any,
  actor: MessagingActor,
): Promise<
  MessagingResult<{
    totalUnread: number;
    byConversation: Record<string, number>;
    migrationPending?: boolean;
  }>
> {
  return computeLightweightUnreadSummary(db, actor);
}
