import { describe, it, expect } from "vitest";
import type {
  AcademicSession,
  MadrasaMetaWithSessions,
  StudentEnrollment,
} from "@/lib/sessions";
import {
  getStagedAdmissionSessionInfo,
  getStudentNonCurrentSessionBadge,
  isEnrolledOnlyOutsideSession,
  isStudentExcludedFromSessionOps,
  isStudentStagedOnlyForOtherSession,
  resolveAdmissionSession,
  shouldStageAdmissionPlacement,
} from "@/lib/admission-session";
import { activatePlacements, schedulePlacement } from "@/lib/portal/promotion";

const MADRASA_A = "11111111-1111-4111-8111-111111111111";
const MADRASA_B = "22222222-2222-4222-8222-222222222222";

const sampleSessions: AcademicSession[] = [
  {
    id: "sess-1446-archived",
    madrasa_id: MADRASA_A,
    name: "১৪৪৬-৪৭ হিজরি",
    academic_year: "২০২৪-২৫",
    hijri_year: "১৪৪৬-৪৭",
    start_date: "2024-07-01",
    end_date: "2025-06-30",
    is_current: false,
    status: "ARCHIVED",
    created_at: "2024-07-01T00:00:00Z",
    updated_at: "2025-06-30T00:00:00Z",
  },
  {
    id: "sess-1447-current",
    madrasa_id: MADRASA_A,
    name: "১৪৪৭-৪৮ হিজরি",
    academic_year: "২০২৫-২৬",
    hijri_year: "১৪৪৭-৪৮",
    start_date: "2025-07-01",
    end_date: "2026-06-30",
    is_current: true,
    status: "ACTIVE",
    created_at: "2025-07-01T00:00:00Z",
    updated_at: "2025-07-01T00:00:00Z",
  },
  {
    id: "sess-1448-next",
    madrasa_id: MADRASA_A,
    name: "১৪৪৮-৪৯ হিজরি",
    academic_year: "২০২৬-২৭",
    hijri_year: "১৪৪৮-৪৯",
    start_date: "2026-07-01",
    end_date: "2027-06-30",
    is_current: false,
    status: "ACTIVE",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "sess-other-tenant",
    madrasa_id: MADRASA_B,
    name: "অন্য মাদ্রাসার শিক্ষাবর্ষ",
    academic_year: "২০২৬-২৭",
    hijri_year: "১৪৪৮-৪৯",
    start_date: "2026-07-01",
    end_date: "2027-06-30",
    is_current: false,
    status: "ACTIVE",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

describe("FOLLOWUP57 — Session Selection at Admission", () => {
  it("1. resolveAdmissionSession: valid active session wins; missing/invalid/archived/other-tenant falls back to current", () => {
    // Missing -> current
    const missing = resolveAdmissionSession(sampleSessions, "", MADRASA_A);
    expect(missing.targetSession?.id).toBe("sess-1447-current");
    expect(missing.currentSession?.id).toBe("sess-1447-current");
    expect(missing.usedFallback).toBe(false);

    // Explicitly submitted valid non-current active session -> wins
    const nextRes = resolveAdmissionSession(
      sampleSessions,
      "sess-1448-next",
      MADRASA_A,
    );
    expect(nextRes.targetSession?.id).toBe("sess-1448-next");
    expect(nextRes.currentSession?.id).toBe("sess-1447-current");
    expect(nextRes.usedFallback).toBe(false);

    // Archived session -> falls back to current
    const archived = resolveAdmissionSession(
      sampleSessions,
      "sess-1446-archived",
      MADRASA_A,
    );
    expect(archived.targetSession?.id).toBe("sess-1447-current");
    expect(archived.usedFallback).toBe(true);

    // Other tenant's session -> falls back to current
    const otherTenant = resolveAdmissionSession(
      sampleSessions,
      "sess-other-tenant",
      MADRASA_A,
    );
    expect(otherTenant.targetSession?.id).toBe("sess-1447-current");
    expect(otherTenant.usedFallback).toBe(true);

    // Unknown/bogus session ID -> falls back to current
    const unknown = resolveAdmissionSession(
      sampleSessions,
      "sess-does-not-exist",
      MADRASA_A,
    );
    expect(unknown.targetSession?.id).toBe("sess-1447-current");
    expect(unknown.usedFallback).toBe(true);
  });

  it("2. shouldStageAdmissionPlacement: non-current session is staged; current session is immediate", () => {
    const current = sampleSessions[1];
    const next = sampleSessions[2];

    expect(shouldStageAdmissionPlacement(current, current)).toBe(false);
    expect(shouldStageAdmissionPlacement(next, current)).toBe(true);
    expect(shouldStageAdmissionPlacement(null, current)).toBe(false);
  });

  it("3. staged admission isolates student from current attendance & fee generation until activatePlacements runs", () => {
    const meta: MadrasaMetaWithSessions = {
      sessions: structuredClone(sampleSessions.filter((s) => s.madrasa_id === MADRASA_A)),
      student_profiles: {
        "stu-future-1": {
          first_name: "আহমদ",
          student_status: "ACTIVE",
        },
      },
      enrollments: [],
    };

    // Stage admission into future session 1448-49
    schedulePlacement(meta, "sess-1448-next", {
      id: "stu-future-1",
      previous_class: null,
      previous_roll: null,
      class_id: "cls-hifz",
      roll_number: "12",
      class_name: "হিফজ বিভাগ",
      student_status: "ACTIVE",
    });

    // Live directory row has class_id: null while staged
    const stagedRow = { id: "stu-future-1", class_id: null };

    // Excluded from current attendance (no session arg) and current-session fee generation
    expect(isStudentStagedOnlyForOtherSession(stagedRow, meta)).toBe(true);
    expect(
      isStudentStagedOnlyForOtherSession(stagedRow, meta, "sess-1447-current"),
    ).toBe(true);
    // Allowed if explicitly billing for the future session itself
    expect(
      isStudentStagedOnlyForOtherSession(stagedRow, meta, "sess-1448-next"),
    ).toBe(false);

    // Badge info for StudentsListClient
    expect(getStagedAdmissionSessionInfo("stu-future-1", meta)).toEqual({
      sessionId: "sess-1448-next",
      sessionName: "১৪৪৮-৪৯ হিজরি",
      classId: "cls-hifz",
      className: "হিফজ বিভাগ",
      rollNumber: "12",
    });

    // Activate placements when sess-1448-next becomes current
    const changes = activatePlacements(meta, "sess-1448-next");
    expect(changes).toEqual([
      {
        id: "stu-future-1",
        previous_class: null,
        previous_roll: null,
        class_id: "cls-hifz",
        roll_number: "12",
      },
    ]);
    expect(meta.student_profiles?.["stu-future-1"]?.class_id).toBe("cls-hifz");
    expect(meta.student_profiles?.["stu-future-1"]?.roll_number).toBe("12");
    expect(getStagedAdmissionSessionInfo("stu-future-1", meta)).toBeNull();
    expect(
      isStudentStagedOnlyForOtherSession(
        { id: "stu-future-1", class_id: "cls-hifz" },
        meta,
      ),
    ).toBe(false);
  });
});

describe("FOLLOWUP59 — Scope Attendance & Fee Generation by Current-Session Enrollment", () => {
  it("4. isEnrolledOnlyOutsideSession handles other-session, active-in-current, legacy no-enrollments, and closed-in-current", () => {
    const enrollments: StudentEnrollment[] = [
      {
        id: "enr-1",
        madrasa_id: MADRASA_A,
        student_id: "stu-other-only",
        session_id: "sess-1448-next",
        class_id: "cls-hifz",
        class_name: "হিফজ বিভাগ",
        roll_number: "1",
        status: "ACTIVE",
        enrollment_date: "2026-07-01",
        created_at: "2026-07-01T00:00:00Z",
      },
      {
        id: "enr-2",
        madrasa_id: MADRASA_A,
        student_id: "stu-active-current",
        session_id: "sess-1447-current",
        class_id: "cls-hifz",
        class_name: "হিফজ বিভাগ",
        roll_number: "2",
        status: "ACTIVE",
        enrollment_date: "2025-07-01",
        created_at: "2025-07-01T00:00:00Z",
      },
      {
        id: "enr-3",
        madrasa_id: MADRASA_A,
        student_id: "stu-promoted-out",
        session_id: "sess-1447-current",
        class_id: "cls-hifz",
        class_name: "হিফজ বিভাগ",
        roll_number: "3",
        status: "PROMOTED",
        enrollment_date: "2025-07-01",
        created_at: "2025-07-01T00:00:00Z",
      },
      {
        id: "enr-4",
        madrasa_id: MADRASA_A,
        student_id: "stu-promoted-out",
        session_id: "sess-1448-next",
        class_id: "cls-kitab",
        class_name: "কিতাব বিভাগ",
        roll_number: "4",
        status: "ACTIVE",
        enrollment_date: "2026-07-01",
        created_at: "2026-07-01T00:00:00Z",
      },
    ];

    // Enrolled only in another session -> excluded (true)
    expect(
      isEnrolledOnlyOutsideSession(
        "stu-other-only",
        enrollments,
        "sess-1447-current",
      ),
    ).toBe(true);

    // Active enrollment in current session -> included (false)
    expect(
      isEnrolledOnlyOutsideSession(
        "stu-active-current",
        enrollments,
        "sess-1447-current",
      ),
    ).toBe(false);

    // Legacy student with NO enrollments at all -> included (false)
    expect(
      isEnrolledOnlyOutsideSession(
        "stu-legacy-no-enrollment",
        enrollments,
        "sess-1447-current",
      ),
    ).toBe(false);

    // Enrollment in current session is PROMOTED (not ACTIVE) -> excluded (true)
    expect(
      isEnrolledOnlyOutsideSession(
        "stu-promoted-out",
        enrollments,
        "sess-1447-current",
      ),
    ).toBe(true);

    // Missing targetSessionId -> safe false
    expect(isEnrolledOnlyOutsideSession("stu-other-only", enrollments, null)).toBe(
      false,
    );
  });

  it("5. live regression: future-session student activated once, then current session restored & future archived, stays excluded from attendance & fee gen and gets archived badge", () => {
    const meta: MadrasaMetaWithSessions = {
      sessions: structuredClone(
        sampleSessions.filter((s) => s.madrasa_id === MADRASA_A),
      ),
      student_profiles: {
        "stu-future-1": {
          first_name: "রাশেদ",
          student_status: "ACTIVE",
        },
        "stu-legacy-1": {
          first_name: "করিম",
          class_id: "cls-hifz",
          roll_number: "1",
          student_status: "ACTIVE",
        },
      },
      enrollments: [
        {
          id: "enr-future-1",
          madrasa_id: MADRASA_A,
          student_id: "stu-future-1",
          session_id: "sess-1448-next",
          class_id: "cls-hifz",
          class_name: "হিফজ বিভাগ",
          roll_number: "12",
          status: "ACTIVE",
          enrollment_date: "2026-07-01",
          created_at: "2026-07-01T00:00:00Z",
        },
      ],
    };

    // Step 1: Admitted to future session 1448-49 (staged)
    schedulePlacement(meta, "sess-1448-next", {
      id: "stu-future-1",
      previous_class: null,
      previous_roll: null,
      class_id: "cls-hifz",
      roll_number: "12",
      class_name: "হিফজ বিভাগ",
      student_status: "ACTIVE",
    });

    expect(
      isStudentExcludedFromSessionOps({ id: "stu-future-1", class_id: null }, meta),
    ).toBe(true);
    expect(
      getStudentNonCurrentSessionBadge("stu-future-1", meta)?.badgeLabel,
    ).toBe("ভবিষ্যৎ শিক্ষাবর্ষে ভর্তি — ১৪৪৮-৪৯ হিজরি");

    // Step 2: 1448-49 made current -> placement activates on profile
    meta.sessions!.forEach((s) => {
      s.is_current = s.id === "sess-1448-next";
    });
    activatePlacements(meta, "sess-1448-next");

    const activatedRow = { id: "stu-future-1", class_id: "cls-hifz" };
    expect(isStudentExcludedFromSessionOps(activatedRow, meta)).toBe(false);
    expect(getStudentNonCurrentSessionBadge("stu-future-1", meta)).toBeNull();

    // Step 3: 1447-48 restored as current and 1448-49 archived
    meta.sessions!.forEach((s) => {
      if (s.id === "sess-1447-current") {
        s.is_current = true;
        s.status = "ACTIVE";
      } else if (s.id === "sess-1448-next") {
        s.is_current = false;
        s.status = "ARCHIVED";
      }
    });

    // Even though profile still has class_id: "cls-hifz" and pending_portal_promotions is empty:
    // - Excluded from current (1447-48) attendance roster
    expect(isStudentExcludedFromSessionOps(activatedRow, meta)).toBe(true);
    // - Excluded from current (1447-48) monthly fee generation
    expect(
      isStudentExcludedFromSessionOps(activatedRow, meta, "sess-1447-current"),
    ).toBe(true);
    // - Still allowed if explicitly billing for 1448-49
    expect(
      isStudentExcludedFromSessionOps(activatedRow, meta, "sess-1448-next"),
    ).toBe(false);

    // - Directory badge clearly identifies them as another session's student
    const badge = getStudentNonCurrentSessionBadge("stu-future-1", meta);
    expect(badge).not.toBeNull();
    expect(badge?.sessionName).toBe("১৪৪৮-৪৯ হিজরি");
    expect(badge?.isArchived).toBe(true);
    expect(badge?.badgeLabel).toBe("অন্য শিক্ষাবর্ষের শিক্ষার্থী — ১৪৪৮-৪৯ হিজরি");

    // - Legacy student with NO enrollment records stays included & has no non-current badge
    const legacyRow = { id: "stu-legacy-1", class_id: "cls-hifz" };
    expect(isStudentExcludedFromSessionOps(legacyRow, meta)).toBe(false);
    expect(getStudentNonCurrentSessionBadge("stu-legacy-1", meta)).toBeNull();
  });
});
