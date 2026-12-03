import { describe, it, expect } from "vitest";
import type { AcademicSession, MadrasaMetaWithSessions } from "@/lib/sessions";
import {
  getStagedAdmissionSessionInfo,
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
