export const CONVERSATION_TYPES = ["GUARDIAN_TEACHER", "GUARDIAN_OFFICE"] as const;
export type ConversationType = (typeof CONVERSATION_TYPES)[number];

export const PARTICIPANT_ROLES = ["guardian", "teacher", "admin", "office"] as const;
export type ParticipantRole = (typeof PARTICIPANT_ROLES)[number];

export const MESSAGING_NEW_MESSAGE_EVENT = "messaging.new_message" as const;

export const MAX_MESSAGE_BODY_LENGTH = 2000;
export const MAX_CONVERSATION_SUBJECT_LENGTH = 200;
export const MAX_ATTACHMENT_URL_LENGTH = 1000;
export const MAX_CLIENT_MESSAGE_ID_LENGTH = 128;

const CLIENT_MESSAGE_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const SAFE_ATTACHMENT_URL_RE = /^(https:\/\/[^\s]+|\/(?!\/)[^\s]*)$/i;
const SENSITIVE_PREVIEW_KEYWORD_RE =
  /(otp|ওটিপি|password|পাসওয়ার্ড|পাসওয়ার্ড|passcode|pin\s*code|verification\s*code|ভেরিফিকেশন\s*কোড|secret|token|step[\s_-]*up|recovery\s*code|backup\s*code)/i;
const DIGIT_CODE_RE = /\b[0-9০-৯]{4,8}\b/;

export type MessagingActorKind = "guardian" | "teacher" | "admin";

export interface MessagingActor {
  madrasaId: string;
  userId: string;
  name: string;
  email: string | null;
  kind: MessagingActorKind;
  participantRole: ParticipantRole;
  /** Non-null for guardians: strictly linked child student IDs in this tenant. */
  linkedStudentIds: Set<string> | null;
  /** Non-null for teachers: strictly assigned + in-charge class IDs in this tenant (after admin access control). */
  allowedClassIds: Set<string> | null;
  /** True when admin explicitly set this teacher's messaging access mode to BLOCKED. */
  messagingBlocked?: boolean;
  roles: string[];
  permissions: string[];
  deniedPermissions: string[];
}

export interface ConversationParticipantView {
  user_id: string;
  role: ParticipantRole;
  name: string;
  last_read_message_id: string | null;
  last_read_at: string | null;
  muted_at: string | null;
}

export interface ConversationSummary {
  id: string;
  madrasa_id: string;
  student_id: string;
  student_name: string;
  student_roll: string | null;
  class_id: string | null;
  class_name: string;
  type: ConversationType;
  teacher_user_id: string | null;
  subject: string | null;
  last_message_id: string | null;
  last_message_at: string | null;
  last_message_preview: string | null;
  unread_count: number;
  participants: ConversationParticipantView[];
  created_at: string;
  updated_at: string;
}

export type EligibleTeacherAssignmentRole =
  | "class_teacher"
  | "in_charge"
  | "subject_teacher";

export interface EligibleTeacherOption {
  user_id: string;
  name: string;
  role: EligibleTeacherAssignmentRole;
  role_label: string;
}

export interface MessagingStudentOption {
  id: string;
  name: string;
  roll_number: string | null;
  class_id: string | null;
  class_name: string;
}

export interface MessageView {
  id: string;
  conversation_id: string;
  madrasa_id: string;
  sender_id: string;
  sender_name: string;
  sender_role: ParticipantRole | null;
  client_message_id: string | null;
  body: string;
  attachment_url: string | null;
  edited_at: string | null;
  deleted_at: string | null;
  created_at: string;
}

export interface MessagingCursor {
  ts: string;
  id: string;
}

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
  migrationPending?: boolean;
}

export type MessagingErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "PERMISSION_DENIED"
  | "CLASS_SCOPE_DENIED"
  | "SUBSCRIPTION_READ_ONLY"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "INVALID_CURSOR"
  | "CONFLICT"
  | "MIGRATION_PENDING"
  | "INTERNAL_ERROR";

export type MessagingResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; code: MessagingErrorCode; error: string };

export function normalizeConversationType(raw: unknown): ConversationType | null {
  if (typeof raw !== "string") return null;
  // Case- and separator-tolerant: "guardian-teacher", "Guardian Teacher"
  // and "GUARDIAN_TEACHER" are the same type; anything else is rejected.
  const upper = raw.trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (upper === "GUARDIAN_TEACHER" || upper === "TEACHER") return "GUARDIAN_TEACHER";
  if (upper === "GUARDIAN_OFFICE" || upper === "OFFICE") return "GUARDIAN_OFFICE";
  return null;
}

/**
 * Conversation type for find-or-create. An explicit valid type wins; an
 * explicit invalid type is rejected (null). A missing/empty type is
 * inferred from the request shape only — a chosen teacher means
 * GUARDIAN_TEACHER, no teacher means GUARDIAN_OFFICE, and a teacher actor
 * always opens GUARDIAN_TEACHER as themselves. Inference never widens
 * access: student-link, teacher-eligibility and access-control checks
 * run unchanged on the resolved type.
 */
export function resolveConversationType(
  raw: unknown,
  hints: { teacherUserId?: unknown; actorKind?: string },
): ConversationType | null {
  if (raw !== undefined && raw !== null && String(raw).trim() !== "") {
    return normalizeConversationType(raw);
  }
  if (hints.actorKind === "teacher") return "GUARDIAN_TEACHER";
  const teacherUserId =
    typeof hints.teacherUserId === "string" ? hints.teacherUserId.trim() : "";
  return teacherUserId ? "GUARDIAN_TEACHER" : "GUARDIAN_OFFICE";
}

export function buildConversationThreadKey(
  type: ConversationType,
  studentId: string,
  teacherUserId?: string | null,
): string {
  const sid = String(studentId || "").trim();
  if (type === "GUARDIAN_OFFICE") {
    return `office:${sid}`;
  }
  const tid = String(teacherUserId || "").trim();
  return `teacher:${sid}:${tid}`;
}

export function validateClientMessageId(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, value: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "client_message_id টেক্সট ফরম্যাটে হতে হবে।" };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > MAX_CLIENT_MESSAGE_ID_LENGTH || !CLIENT_MESSAGE_ID_RE.test(trimmed)) {
    return { ok: false, error: "client_message_id ফরম্যাট সঠিক নয়।" };
  }
  return { ok: true, value: trimmed };
}

export function validateAttachmentUrl(
  raw: unknown,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, value: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "সংযুক্তির লিংক টেক্সট ফরম্যাটে হতে হবে।" };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > MAX_ATTACHMENT_URL_LENGTH || !SAFE_ATTACHMENT_URL_RE.test(trimmed)) {
    return { ok: false, error: "সংযুক্তির লিংক নিরাপদ নয় (শুধুমাত্র https:// বা আপেক্ষিক পাথ অনুমোদিত)।" };
  }
  return { ok: true, value: trimmed };
}

export function encodeMessagingCursor(cursor: MessagingCursor): string {
  return Buffer.from(JSON.stringify({ ts: cursor.ts, id: cursor.id }), "utf8").toString(
    "base64url",
  );
}

export function decodeMessagingCursor(raw: string | null | undefined): MessagingCursor | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  try {
    const parsed = JSON.parse(Buffer.from(trimmed, "base64url").toString("utf8"));
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.ts !== "string" ||
      typeof parsed.id !== "string"
    ) {
      return null;
    }
    const ts = parsed.ts.trim();
    const id = parsed.id.trim();
    if (!ts || !id || Number.isNaN(Date.parse(ts))) return null;
    return { ts, id };
  } catch {
    return null;
  }
}

/**
 * Produces a short, safe preview string for conversation list & non-confidential
 * notifications. Redacts potential OTP/PIN/password content so no sensitive
 * secret can leak over push/telegram/sms/email notifications.
 */
export function buildSafeMessagePreview(body: string, hasAttachment = false): string {
  const clean = String(body || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) {
    return hasAttachment ? "একটি সংযুক্তি পাঠানো হয়েছে।" : "";
  }
  if (SENSITIVE_PREVIEW_KEYWORD_RE.test(clean) || (clean.length <= 24 && DIGIT_CODE_RE.test(clean))) {
    return "নতুন বার্তা এসেছে — বিস্তারিত দেখতে অ্যাপ বা পোর্টাল খুলুন।";
  }
  return clean.length > 120 ? `${clean.slice(0, 117)}...` : clean;
}
