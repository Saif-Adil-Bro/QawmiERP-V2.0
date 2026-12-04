import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AUTO_HOLIDAY_WEEKEND_NOTE_BN,
  computeAutoHolidayAttendancePlan,
  evaluateDateHolidayStatus,
  formatAutoHolidayNote,
} from "@/lib/automation/attendance-cron-service";
import { DEFAULT_AUTOMATION_RULES } from "@/lib/automation/master-dispatcher";
import type { AcademicHoliday } from "@/lib/sessions";

const MADRASA_ID = "madrasa-test-001";

const CLASS_HIFZ = { id: "cls-hifz", name: "হিফজ বিভাগ", department: "hifz" };
const CLASS_KITAB = { id: "cls-kitab", name: "মিজান জামাত", department: "kitab" };
const CLASS_NURANI = { id: "cls-nurani", name: "নূরানী শাখা", department: "nurani" };

const BASE_STUDENTS = [
  { id: "stu-1", class_id: CLASS_HIFZ.id, classes: CLASS_HIFZ },
  { id: "stu-2", class_id: CLASS_KITAB.id, classes: CLASS_KITAB },
  { id: "stu-3", class_id: CLASS_NURANI.id, classes: CLASS_NURANI },
];

function makeHoliday(
  overrides: Partial<AcademicHoliday> & Pick<AcademicHoliday, "id" | "title" | "start_date" | "end_date">,
): AcademicHoliday {
  return {
    category: "general",
    total_days: 1,
    applicable_to: "all",
    applicable_classes: [],
    is_archived: false,
    created_at: "2026-04-01T00:00:00Z",
    ...overrides,
  };
}

describe("FOLLOWUP73 auto-holiday student attendance — pure decision logic", () => {
  it("marks all active students across all classes on a weekend day with Bengali weekend note", () => {
    // 2026-04-10 is Friday
    const plan = computeAutoHolidayAttendancePlan({
      madrasaId: MADRASA_ID,
      date: "2026-04-10",
      today: "2026-04-10",
      meta: {
        weekend_days: ["Friday"],
        academic_holidays: [],
      },
      students: BASE_STUDENTS,
    });

    expect(plan.isHolidayOrWeekend).toBe(true);
    expect(plan.isWeekend).toBe(true);
    expect(plan.skippedFutureDate).toBe(false);
    expect(plan.rowsToInsert).toHaveLength(3);
    expect(plan.rowsToInsert).toEqual([
      {
        madrasa_id: MADRASA_ID,
        student_id: "stu-1",
        date: "2026-04-10",
        status: "Leave",
        notes: AUTO_HOLIDAY_WEEKEND_NOTE_BN,
      },
      {
        madrasa_id: MADRASA_ID,
        student_id: "stu-2",
        date: "2026-04-10",
        status: "Leave",
        notes: AUTO_HOLIDAY_WEEKEND_NOTE_BN,
      },
      {
        madrasa_id: MADRASA_ID,
        student_id: "stu-3",
        date: "2026-04-10",
        status: "Leave",
        notes: AUTO_HOLIDAY_WEEKEND_NOTE_BN,
      },
    ]);
  });

  it("defaults weekend_days to Friday when weekend_days is missing or empty", () => {
    // 2026-04-10 is Friday; 2026-04-11 is Saturday
    const fridayEval = evaluateDateHolidayStatus("2026-04-10", {});
    const saturdayEval = evaluateDateHolidayStatus("2026-04-11", {});

    expect(fridayEval.isWeekend).toBe(true);
    expect(fridayEval.hasHolidayOrWeekend).toBe(true);
    expect(saturdayEval.isWeekend).toBe(false);
    expect(saturdayEval.hasHolidayOrWeekend).toBe(false);
  });

  it("applies holiday range + specific_classes scope: matching class marked, other classes untouched", () => {
    // 2026-04-12 is Sunday (normal working day)
    const plan = computeAutoHolidayAttendancePlan({
      madrasaId: MADRASA_ID,
      date: "2026-04-12",
      today: "2026-04-15",
      meta: {
        weekend_days: ["Friday"],
        academic_holidays: [
          makeHoliday({
            id: "hol-1",
            title: "হিফজ বোর্ড পরীক্ষা অবকাশ",
            category: "exam_vacation",
            start_date: "2026-04-11",
            end_date: "2026-04-14",
            total_days: 4,
            applicable_to: "specific_classes",
            applicable_classes: [CLASS_HIFZ.id],
          }),
        ],
      },
      students: BASE_STUDENTS,
    });

    expect(plan.isHolidayOrWeekend).toBe(true);
    expect(plan.isWeekend).toBe(false);
    expect(plan.rowsToInsert).toHaveLength(1);
    expect(plan.rowsToInsert[0]).toEqual({
      madrasa_id: MADRASA_ID,
      student_id: "stu-1",
      date: "2026-04-12",
      status: "Leave",
      notes: formatAutoHolidayNote("হিফজ বোর্ড পরীক্ষা অবকাশ"),
    });
    expect(plan.rowsToInsert[0].notes).toBe(
      "স্বয়ংক্রিয় ছুটি — হিফজ বোর্ড পরীক্ষা অবকাশ",
    );
    expect(plan.skippedNonApplicableCount).toBe(2);
  });

  it("applies department-scoped holidays (e.g. kitab) only to matching department classes", () => {
    const plan = computeAutoHolidayAttendancePlan({
      madrasaId: MADRASA_ID,
      date: "2026-04-12",
      today: "2026-04-12",
      meta: {
        weekend_days: ["Friday"],
        academic_holidays: [
          makeHoliday({
            id: "hol-kitab",
            title: "কিতাব বিভাগ বিশেষ ছুটি",
            start_date: "2026-04-12",
            end_date: "2026-04-12",
            applicable_to: "kitab",
          }),
        ],
      },
      students: BASE_STUDENTS,
    });

    expect(plan.rowsToInsert.map((r) => r.student_id)).toEqual(["stu-2"]);
    expect(plan.rowsToInsert[0].notes).toBe(
      "স্বয়ংক্রিয় ছুটি — কিতাব বিভাগ বিশেষ ছুটি",
    );
  });

  it("ignores archived holidays completely", () => {
    const plan = computeAutoHolidayAttendancePlan({
      madrasaId: MADRASA_ID,
      date: "2026-04-12",
      today: "2026-04-12",
      meta: {
        weekend_days: ["Friday"],
        academic_holidays: [
          makeHoliday({
            id: "hol-archived",
            title: "বাতিলকৃত ছুটি",
            start_date: "2026-04-10",
            end_date: "2026-04-15",
            total_days: 6,
            is_archived: true,
          }),
        ],
      },
      students: BASE_STUDENTS,
    });

    expect(plan.isHolidayOrWeekend).toBe(false);
    expect(plan.rowsToInsert).toHaveLength(0);
  });

  it("never marks future dates (date > today), even if weekend or active holiday", () => {
    // 2026-04-17 is Friday (weekend), and also covered by an active holiday,
    // but today is 2026-04-16 -> must strictly insert 0.
    const plan = computeAutoHolidayAttendancePlan({
      madrasaId: MADRASA_ID,
      date: "2026-04-17",
      today: "2026-04-16",
      meta: {
        weekend_days: ["Friday"],
        academic_holidays: [
          makeHoliday({
            id: "hol-future",
            title: "ঈদের ছুটি",
            category: "eid_vacation",
            start_date: "2026-04-17",
            end_date: "2026-04-20",
            total_days: 4,
          }),
        ],
      },
      students: BASE_STUDENTS,
    });

    expect(plan.skippedFutureDate).toBe(true);
    expect(plan.rowsToInsert).toHaveLength(0);
  });

  it("skips already-marked students so human marks (Present/Absent/Late/Leave) are never overwritten", () => {
    const plan = computeAutoHolidayAttendancePlan({
      madrasaId: MADRASA_ID,
      date: "2026-04-10", // Friday
      today: "2026-04-10",
      meta: {
        weekend_days: ["Friday"],
      },
      students: BASE_STUDENTS,
      existingStudentIds: ["stu-1", "stu-3"],
    });

    expect(plan.rowsToInsert.map((r) => r.student_id)).toEqual(["stu-2"]);
    expect(plan.skippedAlreadyMarkedCount).toBe(2);
  });

  it("skips students excluded from current session operations (staged-only or enrolled only in another session)", () => {
    const studentsWithExcluded = [
      ...BASE_STUDENTS,
      // Staged-only for next session (no class_id, present in admission_session_map)
      { id: "stu-staged", class_id: null, classes: null },
      // Enrolled ONLY in a past session (not current)
      { id: "stu-old-session", class_id: CLASS_KITAB.id, classes: CLASS_KITAB },
    ];

    const plan = computeAutoHolidayAttendancePlan({
      madrasaId: MADRASA_ID,
      date: "2026-04-10", // Friday
      today: "2026-04-10",
      meta: {
        weekend_days: ["Friday"],
        sessions: [
          {
            id: "sess-2025",
            madrasa_id: MADRASA_ID,
            name: "২০২৫-২৬",
            academic_year: "2025-2026",
            hijri_year: "1446-1447",
            start_date: "2025-01-01",
            end_date: "2025-12-31",
            is_current: false,
            status: "ARCHIVED",
            created_at: "2025-01-01T00:00:00Z",
            updated_at: "2025-12-31T00:00:00Z",
          },
          {
            id: "sess-2026",
            madrasa_id: MADRASA_ID,
            name: "২০২৬-২৭",
            academic_year: "2026-2027",
            hijri_year: "1447-1448",
            start_date: "2026-01-01",
            end_date: "2026-12-31",
            is_current: true,
            status: "ACTIVE",
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          },
        ],
        enrollments: [
          {
            id: "enr-old",
            madrasa_id: MADRASA_ID,
            student_id: "stu-old-session",
            session_id: "sess-2025",
            class_id: CLASS_KITAB.id,
            status: "ACTIVE",
            enrollment_date: "2025-01-10",
            created_at: "2025-01-10T00:00:00Z",
          },
          {
            id: "enr-cur",
            madrasa_id: MADRASA_ID,
            student_id: "stu-1",
            session_id: "sess-2026",
            class_id: CLASS_HIFZ.id,
            status: "ACTIVE",
            enrollment_date: "2026-01-10",
            created_at: "2026-01-10T00:00:00Z",
          },
        ],
        pending_portal_promotions: {
          "sess-next": {
            "stu-staged": {
              class_id: CLASS_HIFZ.id,
              class_name: CLASS_HIFZ.name,
              roll_number: "10",
            },
          },
        },
      },
      students: studentsWithExcluded,
    });

    expect(plan.rowsToInsert.map((r) => r.student_id)).toEqual([
      "stu-1",
      "stu-2",
      "stu-3",
    ]);
    expect(plan.skippedSessionExcludedCount).toBe(2);
  });

  it("is strictly idempotent: second run inserts 0 rows after first run persists", () => {
    const meta = {
      weekend_days: ["Friday"],
      academic_holidays: [
        makeHoliday({
          id: "hol-eid",
          title: "পবিত্র ঈদুল ফিতর",
          category: "eid_vacation",
          start_date: "2026-04-12",
          end_date: "2026-04-14",
          total_days: 3,
        }),
      ],
    };

    const firstRun = computeAutoHolidayAttendancePlan({
      madrasaId: MADRASA_ID,
      date: "2026-04-12",
      today: "2026-04-12",
      meta,
      students: BASE_STUDENTS,
      existingStudentIds: [],
    });

    expect(firstRun.rowsToInsert).toHaveLength(3);

    const persistedStudentIds = firstRun.rowsToInsert.map((r) => r.student_id);
    const secondRun = computeAutoHolidayAttendancePlan({
      madrasaId: MADRASA_ID,
      date: "2026-04-12",
      today: "2026-04-12",
      meta,
      students: BASE_STUDENTS,
      existingStudentIds: persistedStudentIds,
    });

    expect(secondRun.rowsToInsert).toHaveLength(0);
    expect(secondRun.skippedAlreadyMarkedCount).toBe(3);
  });

  it("registers auto_holiday_attendance as an enabled daily scheduler rule and never erases attendance on holiday delete", () => {
    const rule = DEFAULT_AUTOMATION_RULES.find(
      (r) => r.rule_key === "auto_holiday_attendance",
    );
    expect(rule).toBeDefined();
    expect(rule?.is_enabled).toBe(true);

    const holidaysActionSource = readFileSync(
      resolve(process.cwd(), "app/actions/holidays.ts"),
      "utf8",
    );
    const deleteBlock = holidaysActionSource.slice(
      holidaysActionSource.indexOf("export async function deleteAcademicHoliday"),
      holidaysActionSource.indexOf("export async function archiveAcademicHoliday"),
    );
    expect(deleteBlock).not.toContain("cleanupHolidayAttendanceRecords(");
  });
});
