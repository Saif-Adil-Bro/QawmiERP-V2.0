import type { AcademicSession, MadrasaMetaWithSessions } from "@/lib/sessions";

export interface AdmissionSessionResolution {
  targetSession: AcademicSession | null;
  currentSession: AcademicSession | null;
  usedFallback: boolean;
}

/**
 * Returns true if a session is active (not archived).
 */
export function isActiveAdmissionSession(
  session: AcademicSession | null | undefined,
): boolean {
  if (!session) return false;
  if (String(session.status || "").toUpperCase() === "ARCHIVED") return false;
  return true;
}

/**
 * Resolves the target admission session from the tenant's sessions list.
 * - If `requestedSessionId` matches an ACTIVE session belonging to `expectedMadrasaId`,
 *   that session wins.
 * - Otherwise (missing, unknown, other tenant, or archived), falls back cleanly to the
 *   current session (`is_current`), or the first active/available session.
 */
export function resolveAdmissionSession(
  sessions: AcademicSession[] | null | undefined,
  requestedSessionId?: string | null,
  expectedMadrasaId?: string | null,
): AdmissionSessionResolution {
  const list = Array.isArray(sessions) ? sessions : [];
  const tenantScoped = expectedMadrasaId
    ? list.filter((s) => !s.madrasa_id || s.madrasa_id === expectedMadrasaId)
    : list;

  const activeSessions = tenantScoped.filter(isActiveAdmissionSession);
  const currentSession =
    activeSessions.find((s) => s.is_current) ||
    tenantScoped.find((s) => s.is_current) ||
    activeSessions[0] ||
    tenantScoped[0] ||
    null;

  const reqId = String(requestedSessionId || "").trim();
  if (!reqId) {
    return {
      targetSession: currentSession,
      currentSession,
      usedFallback: false,
    };
  }

  const matched = activeSessions.find((s) => s.id === reqId);
  if (matched) {
    return {
      targetSession: matched,
      currentSession,
      usedFallback: false,
    };
  }

  return {
    targetSession: currentSession,
    currentSession,
    usedFallback: true,
  };
}

/**
 * Returns true when an admission into `targetSession` must be staged via
 * `schedulePlacement` (because `targetSession` is NOT the currently active session).
 */
export function shouldStageAdmissionPlacement(
  targetSession: AcademicSession | null,
  currentSession: AcademicSession | null,
): boolean {
  if (!targetSession) return false;
  if (targetSession.is_current) return false;
  if (currentSession && targetSession.id === currentSession.id) return false;
  return true;
}

export interface StagedAdmissionInfo {
  sessionId: string;
  sessionName: string;
  classId: string | null;
  className: string | null;
  rollNumber: string | null;
}

/**
 * Looks up whether `studentId` has a staged placement in `meta.pending_portal_promotions`
 * (typically a future-session admission or promotion waiting for that session to become current).
 */
export function getStagedAdmissionSessionInfo(
  studentId: string,
  meta: MadrasaMetaWithSessions | null | undefined,
): StagedAdmissionInfo | null {
  const sid = String(studentId || "").trim();
  if (!sid || !meta?.pending_portal_promotions) return null;

  const sessions = Array.isArray(meta.sessions) ? meta.sessions : [];
  for (const [sessionId, rawMap] of Object.entries(
    meta.pending_portal_promotions as Record<string, Record<string, any>>,
  )) {
    const placement = rawMap?.[sid];
    if (!placement) continue;
    const sessionObj = sessions.find((s) => s.id === sessionId);
    if (sessionObj?.is_current) continue;
    return {
      sessionId,
      sessionName: sessionObj?.name || sessionId,
      classId: placement.class_id ?? null,
      className: placement.class_name ?? null,
      rollNumber: placement.roll_number ?? null,
    };
  }
  return null;
}

/**
 * Returns true when a student has no live `class_id` in the current directory AND
 * has a staged placement in `meta.pending_portal_promotions` for a session other than
 * `forSessionId` (used to exclude future-session staged admissions from today's
 * attendance roster and current-session monthly fee generation).
 */
export function isStudentStagedOnlyForOtherSession(
  student: { id: string; class_id?: string | null },
  meta: MadrasaMetaWithSessions | null | undefined,
  forSessionId?: string | null,
): boolean {
  if (student.class_id) return false;
  const staged = getStagedAdmissionSessionInfo(student.id, meta);
  if (!staged) return false;
  if (forSessionId && staged.sessionId === forSessionId) return false;
  return true;
}
