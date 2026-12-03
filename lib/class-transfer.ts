/**
 * Pure domain logic for Same-Session Class Transfer (জামাত পরিবর্তন) with history.
 * Zero DB / Next.js side effects — safe to import anywhere and unit-test directly.
 */

export const MAX_CLASS_TRANSFERS = 500;

export interface ClassTransferRecord {
  id: string;
  student_id: string;
  session_id: string;
  session_name?: string;
  from_class_id: string | null;
  from_class_name: string;
  to_class_id: string;
  to_class_name: string;
  from_roll: string | null;
  to_roll: string;
  effective_date: string; // YYYY-MM-DD (Asia/Dhaka)
  reason?: string;
  actor_id: string;
  actor_name?: string;
  created_at: string;
}

export interface TransferValidationInput {
  currentSession: { id: string; name?: string } | null | undefined;
  activeEnrollment: {
    session_id: string;
    class_id?: string | null;
    status?: string;
  } | null | undefined;
  currentClassId: string | null | undefined;
  targetClass: { id: string; name: string } | null | undefined;
  targetRoll: string;
  rollAvailability: { available: boolean; conflictStudentName?: string };
}

/**
 * Validates a same-session class transfer request.
 * Refuses when:
 * - No current session exists
 * - Student has no ACTIVE enrollment in the current session
 * - Target class does not belong to this madrasa
 * - Target class is the same as the student's current class
 * - Target roll is empty or already taken in the target class
 */
export function validateSameSessionTransfer(
  input: TransferValidationInput,
): { ok: true } | { ok: false; error: string } {
  if (!input.currentSession || !input.currentSession.id) {
    return {
      ok: false,
      error: "কোনো চলমান শিক্ষাবর্ষ পাওয়া যায়নি।",
    };
  }

  if (
    !input.activeEnrollment ||
    input.activeEnrollment.session_id !== input.currentSession.id ||
    String(input.activeEnrollment.status || "").toUpperCase() !== "ACTIVE"
  ) {
    return {
      ok: false,
      error: "চলমান শিক্ষাবর্ষে এই শিক্ষার্থীর সক্রিয় ভর্তি (Active Enrollment) নেই।",
    };
  }

  if (!input.targetClass || !input.targetClass.id) {
    return {
      ok: false,
      error: "নির্বাচিত গন্তব্য জামাত এই মাদ্রাসায় পাওয়া যায়নি।",
    };
  }

  const fromClassId = String(
    input.activeEnrollment.class_id || input.currentClassId || "",
  ).trim();
  if (fromClassId && fromClassId === String(input.targetClass.id).trim()) {
    return {
      ok: false,
      error: "শিক্ষার্থী ইতিমধ্যে এই জামাতেই রয়েছেন — ভিন্ন একটি গন্তব্য জামাত নির্বাচন করুন।",
    };
  }

  const cleanRoll = String(input.targetRoll || "").trim();
  if (!cleanRoll) {
    return {
      ok: false,
      error: "গন্তব্য জামাতের জন্য রোল নম্বর আবশ্যক।",
    };
  }

  if (!input.rollAvailability.available) {
    const conflict = input.rollAvailability.conflictStudentName
      ? ` (${input.rollAvailability.conflictStudentName})`
      : "";
    return {
      ok: false,
      error: `নির্বাচিত জামাতে '${cleanRoll}' রোল নম্বরটি ইতিমধ্যে অন্য শিক্ষার্থীর${conflict} জন্য নির্ধারিত আছে।`,
    };
  }

  return { ok: true };
}

/**
 * Builds a normalized ClassTransferRecord ready to be stored in `meta.class_transfers`.
 */
export function buildClassTransferRecord(input: {
  id: string;
  studentId: string;
  sessionId: string;
  sessionName?: string;
  fromClassId?: string | null;
  fromClassName?: string | null;
  toClassId: string;
  toClassName: string;
  fromRoll?: string | null;
  toRoll: string;
  effectiveDate: string;
  reason?: string | null;
  actorId: string;
  actorName?: string | null;
  createdAt?: string;
}): ClassTransferRecord {
  const cleanReason = String(input.reason || "").trim();
  const cleanActorName = String(input.actorName || "").trim();
  const cleanSessionName = String(input.sessionName || "").trim();

  return {
    id: String(input.id).trim(),
    student_id: String(input.studentId).trim(),
    session_id: String(input.sessionId).trim(),
    ...(cleanSessionName ? { session_name: cleanSessionName } : {}),
    from_class_id: input.fromClassId ? String(input.fromClassId).trim() : null,
    from_class_name: String(input.fromClassName || "অনির্ধারিত").trim() || "অনির্ধারিত",
    to_class_id: String(input.toClassId).trim(),
    to_class_name: String(input.toClassName).trim(),
    from_roll: input.fromRoll ? String(input.fromRoll).trim() : null,
    to_roll: String(input.toRoll).trim(),
    effective_date: String(input.effectiveDate).trim(),
    ...(cleanReason ? { reason: cleanReason } : {}),
    actor_id: String(input.actorId).trim(),
    ...(cleanActorName ? { actor_name: cleanActorName } : {}),
    created_at: input.createdAt || new Date().toISOString(),
  };
}

/**
 * Prepends a new transfer record (newest first) and trims beyond `cap` (default 500).
 */
export function appendClassTransferWithCap(
  existing: ClassTransferRecord[] | null | undefined,
  record: ClassTransferRecord,
  cap: number = MAX_CLASS_TRANSFERS,
): ClassTransferRecord[] {
  const safeCap = Math.max(1, Math.floor(cap));
  const list = Array.isArray(existing) ? existing : [];
  return [record, ...list].slice(0, safeCap);
}

/**
 * Returns all class transfer records for a single student, newest first.
 */
export function getStudentClassTransfers(
  allTransfers: ClassTransferRecord[] | null | undefined,
  studentId: string,
): ClassTransferRecord[] {
  const sid = String(studentId || "").trim();
  if (!sid || !Array.isArray(allTransfers)) return [];
  return allTransfers
    .filter((t) => String(t?.student_id || "").trim() === sid)
    .sort((a, b) =>
      String(b.created_at || b.effective_date || "").localeCompare(
        String(a.created_at || a.effective_date || ""),
      ),
    );
}
