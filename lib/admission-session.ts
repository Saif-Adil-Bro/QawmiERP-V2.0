import type {
  AcademicSession,
  MadrasaMetaWithSessions,
  StudentEnrollment,
} from "@/lib/sessions";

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

export interface NonCurrentSessionBadgeInfo extends StagedAdmissionInfo {
  kind: "FUTURE_STAGED" | "FUTURE_ENROLLED" | "OTHER_SESSION";
  badgeLabel: string;
  isArchived: boolean;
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
 * Returns true when `studentId` has at least one enrollment record in `enrollments`,
 * AND none of their enrollments is an ACTIVE enrollment in `targetSessionId`.
 *
 * Legacy safety:
 * - If `targetSessionId` is missing/empty, returns `false`.
 * - If the student has ZERO enrollment records, returns `false` (legacy students
 *   without enrollment rows are NOT excluded from daily operations).
 * - If the student has an ACTIVE enrollment in `targetSessionId`, returns `false`.
 * - Otherwise (enrolled only in other session(s), or enrollment in `targetSessionId`
 *   has a non-ACTIVE status such as PROMOTED / GRADUATED / WITHDRAWN), returns `true`.
 */
export function isEnrolledOnlyOutsideSession(
  studentId: string,
  enrollments: StudentEnrollment[] | null | undefined,
  targetSessionId: string | null | undefined,
): boolean {
  const sid = String(studentId || "").trim();
  const target = String(targetSessionId || "").trim();
  if (!sid || !target || !Array.isArray(enrollments) || enrollments.length === 0) {
    return false;
  }

  const studentEnrollments = enrollments.filter(
    (e) => e && String(e.student_id || "").trim() === sid,
  );
  if (studentEnrollments.length === 0) {
    return false;
  }

  const hasActiveInTarget = studentEnrollments.some(
    (e) =>
      String(e.session_id || "").trim() === target &&
      String(e.status || "").toUpperCase() === "ACTIVE",
  );
  return !hasActiveInTarget;
}

/**
 * Returns true when a student has no live `class_id` in the current directory AND
 * has a staged placement in `meta.pending_portal_promotions` for a session other than
 * `forSessionId`.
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

/**
 * Combined session-scoping guard for daily operations (attendance roster & monthly
 * fee generation). Excludes a student when EITHER:
 * 1. They are staged-only for a different session (`isStudentStagedOnlyForOtherSession`), OR
 * 2. They have enrollment record(s) and NONE of them is ACTIVE in the target/current
 *    session (`isEnrolledOnlyOutsideSession`).
 *
 * Legacy students with no enrollment records and no staged placement remain included.
 */
export function isStudentExcludedFromSessionOps(
  student: { id: string; class_id?: string | null },
  meta: MadrasaMetaWithSessions | null | undefined,
  forSessionId?: string | null,
): boolean {
  if (isStudentStagedOnlyForOtherSession(student, meta, forSessionId)) {
    return true;
  }
  const sessions = Array.isArray(meta?.sessions) ? meta.sessions : [];
  const targetSessionId =
    String(forSessionId || "").trim() ||
    sessions.find((s) => s.is_current)?.id ||
    null;
  return isEnrolledOnlyOutsideSession(
    student.id,
    meta?.enrollments,
    targetSessionId,
  );
}

export interface NonCurrentSessionBadgeContext {
  currentSession: AcademicSession | null;
  sessionById: Map<string, AcademicSession>;
  activeInCurrentSessionStudentIds: Set<string>;
  enrollmentsByStudentId: Map<string, StudentEnrollment[]>;
  stagedByStudentId: Map<string, StagedAdmissionInfo>;
}

/**
 * Precomputes session lookup, active-in-current-session student Set, per-student
 * enrollment index, and staged-admission lookup ONCE for a batch of students so
 * `getStudentNonCurrentSessionBadge` avoids repeated O(E) linear scans.
 */
export function buildNonCurrentSessionBadgeContext(
  meta: MadrasaMetaWithSessions | null | undefined,
): NonCurrentSessionBadgeContext {
  const sessions = Array.isArray(meta?.sessions) ? meta!.sessions : [];
  const currentSession = sessions.find((s) => s.is_current) || null;
  const sessionById = new Map<string, AcademicSession>();
  for (const s of sessions) {
    if (s && s.id && !sessionById.has(s.id)) {
      sessionById.set(s.id, s);
    }
  }

  const activeInCurrentSessionStudentIds = new Set<string>();
  const enrollmentsByStudentId = new Map<string, StudentEnrollment[]>();
  const enrollments = Array.isArray(meta?.enrollments) ? meta!.enrollments : [];
  for (const e of enrollments) {
    if (!e) continue;
    const sid = String(e.student_id || "").trim();
    if (!sid) continue;
    let bucket = enrollmentsByStudentId.get(sid);
    if (!bucket) {
      bucket = [];
      enrollmentsByStudentId.set(sid, bucket);
    }
    bucket.push(e);
    if (
      currentSession &&
      String(e.session_id || "").trim() === currentSession.id &&
      String(e.status || "").toUpperCase() === "ACTIVE"
    ) {
      activeInCurrentSessionStudentIds.add(sid);
    }
  }

  const stagedByStudentId = new Map<string, StagedAdmissionInfo>();
  if (meta?.pending_portal_promotions) {
    for (const [sessionId, rawMap] of Object.entries(
      meta.pending_portal_promotions as Record<string, Record<string, any>>,
    )) {
      if (!rawMap || typeof rawMap !== "object") continue;
      const sessionObj = sessionById.get(sessionId);
      if (sessionObj?.is_current) continue;
      for (const [rawSid, placement] of Object.entries(rawMap)) {
        if (!placement) continue;
        const sid = String(rawSid || "").trim();
        if (!sid || stagedByStudentId.has(sid)) continue;
        stagedByStudentId.set(sid, {
          sessionId,
          sessionName: sessionObj?.name || sessionId,
          classId: placement.class_id ?? null,
          className: placement.class_name ?? null,
          rollNumber: placement.roll_number ?? null,
        });
      }
    }
  }

  return {
    currentSession,
    sessionById,
    activeInCurrentSessionStudentIds,
    enrollmentsByStudentId,
    stagedByStudentId,
  };
}

/**
 * Resolves a non-current session badge for the student directory (extending the
 * FOLLOWUP57 staged-admission badge to also cover students who were activated in
 * another session and are enrolled ONLY outside the current session).
 */
export function getStudentNonCurrentSessionBadge(
  studentId: string,
  meta: MadrasaMetaWithSessions | null | undefined,
  precomputed?: NonCurrentSessionBadgeContext,
): NonCurrentSessionBadgeInfo | null {
  const sid = String(studentId || "").trim();
  if (!sid || !meta) return null;

  const sessions = precomputed
    ? null
    : Array.isArray(meta.sessions)
      ? meta.sessions
      : [];
  const currentSession = precomputed
    ? precomputed.currentSession
    : sessions!.find((s) => s.is_current) || null;
  const enrollments = precomputed
    ? null
    : Array.isArray(meta.enrollments)
      ? meta.enrollments
      : [];
  const hasActiveInCurrent = precomputed
    ? precomputed.activeInCurrentSessionStudentIds.has(sid)
    : currentSession
      ? enrollments!.some(
          (e) =>
            e &&
            String(e.student_id || "").trim() === sid &&
            String(e.session_id || "").trim() === currentSession.id &&
            String(e.status || "").toUpperCase() === "ACTIVE",
        )
      : false;

  const staged = precomputed
    ? precomputed.stagedByStudentId.get(sid) || null
    : getStagedAdmissionSessionInfo(sid, meta);
  if (staged && !hasActiveInCurrent) {
    return {
      ...staged,
      kind: "FUTURE_STAGED",
      badgeLabel: `ভবিষ্যৎ শিক্ষাবর্ষে ভর্তি — ${staged.sessionName}`,
      isArchived: false,
    };
  }

  if (!currentSession) return null;

  let studentEnrollments: StudentEnrollment[];
  if (precomputed) {
    if (hasActiveInCurrent) return null;
    const found = precomputed.enrollmentsByStudentId.get(sid);
    if (!found || found.length === 0) return null;
    studentEnrollments = found;
  } else {
    if (!isEnrolledOnlyOutsideSession(sid, enrollments, currentSession.id)) {
      return null;
    }
    studentEnrollments = enrollments!.filter(
      (e) => e && String(e.student_id || "").trim() === sid,
    );
    if (studentEnrollments.length === 0) return null;
  }

  const scored = studentEnrollments
    .map((e) => {
      const sess = precomputed
        ? precomputed.sessionById.get(e.session_id) || null
        : sessions!.find((s) => s.id === e.session_id) || null;
      const isCurrent = sess?.id === currentSession.id;
      const isActiveSession = sess ? isActiveAdmissionSession(sess) : false;
      const isActiveEnrollment =
        String(e.status || "").toUpperCase() === "ACTIVE";
      const rank =
        !isCurrent && isActiveSession && isActiveEnrollment
          ? 3
          : !isCurrent && isActiveSession
            ? 2
            : !isCurrent
              ? 1
              : 0;
      const dateKey = String(sess?.start_date || e.enrollment_date || "");
      return {
        enrollment: e,
        session: sess,
        rank,
        dateKey,
        isActiveSession,
        isCurrent,
      };
    })
    .sort((a, b) => {
      if (b.rank !== a.rank) return b.rank - a.rank;
      return b.dateKey.localeCompare(a.dateKey);
    });

  const best = scored[0];
  if (!best) return null;

  const sessionId = best.enrollment.session_id;
  const sessionName = best.session?.name || sessionId;
  const isFutureActive =
    !best.isCurrent &&
    best.isActiveSession &&
    String(best.enrollment.status || "").toUpperCase() === "ACTIVE";

  return {
    sessionId,
    sessionName,
    classId: best.enrollment.class_id ?? null,
    className: best.enrollment.class_name ?? null,
    rollNumber: best.enrollment.roll_number ?? null,
    kind: isFutureActive ? "FUTURE_ENROLLED" : "OTHER_SESSION",
    badgeLabel: isFutureActive
      ? `ভবিষ্যৎ শিক্ষাবর্ষে ভর্তি — ${sessionName}`
      : `অন্য শিক্ষাবর্ষের শিক্ষার্থী — ${sessionName}`,
    isArchived: !isFutureActive,
  };
}
