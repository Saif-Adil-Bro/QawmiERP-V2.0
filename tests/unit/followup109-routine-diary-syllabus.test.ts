import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

import {
  AcademicWorkingDayCalculator,
  SyllabusProgressEngine,
  computeTodayActivitySummary,
  isTeachingRoutineItem,
  selectHeadlineRemainingWorkingDays,
  type Syllabus,
  type SyllabusTopic,
  type DailyClassRecord,
} from "@/lib/syllabus";
import { encodeRoutineMeta } from "@/lib/routine-helper";
import { formatBanglaDate } from "@/lib/date-utils";
import type { AcademicHoliday } from "@/lib/holidays";

const routineQueryCalls: Array<{ method: string; args: any[] }> = [];
let mockRoutineResult: { data: any[]; error: any } = { data: [], error: null };
let mockAuthUser: any = { id: "user-1" };
let mockMadrasaId: string | null = "mad-1";

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      routineQueryCalls.push({ method: "from", args: [table] });
      const builder: any = {
        select: (...args: any[]) => {
          routineQueryCalls.push({ method: "select", args });
          return builder;
        },
        eq: (...args: any[]) => {
          routineQueryCalls.push({ method: "eq", args });
          return builder;
        },
        in: (...args: any[]) => {
          routineQueryCalls.push({ method: "in", args });
          return builder;
        },
        order: (...args: any[]) => {
          routineQueryCalls.push({ method: "order", args });
          return Promise.resolve(mockRoutineResult);
        },
      };
      return builder;
    },
  }),
  getAuthUser: async () => mockAuthUser,
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: async () => mockMadrasaId,
  getStudents: async () => [],
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: vi.fn(async () => ({
    allowed: Boolean(mockAuthUser && mockMadrasaId),
    madrasaId: mockMadrasaId,
    userId: mockAuthUser?.id || null,
    logAudit: vi.fn(async () => {}),
  })),
}));

vi.mock("@/lib/portal/identity", () => ({
  webIdentity: vi.fn(async () =>
    mockAuthUser && mockMadrasaId
      ? {
          user: mockAuthUser,
          tenant: mockMadrasaId,
          userRow: { id: mockAuthUser.id, role: "admin" },
          perms: {
            roles: ["admin"],
            profile: { primaryRole: "admin" },
            summary: { effectivePermissions: ["routine.view"], deniedPermissions: [] },
          },
        }
      : null
  ),
  hasRole: vi.fn((identity: any, roles: string[]) => {
    const r = String(identity?.userRow?.role || "").toLowerCase();
    return roles.map((x) => x.toLowerCase()).includes(r);
  }),
  linkedStudents: vi.fn(async () => ({ students: [] })),
  teacherScope: vi.fn(async () => ({ classes: [] })),
  webTeacher: vi.fn(async () => null),
}));

import { getRoutinesAction } from "@/app/actions/routine";

const REPO_ROOT = process.cwd();
function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function makeSyllabus(overrides: Partial<Syllabus> = {}): Syllabus {
  return {
    id: "syl-1",
    madrasa_id: "mad-1",
    class_id: "cls-1",
    class_name: "নাহবেমীর",
    subject_id: "sub-1",
    subject_name: "নাহবেমীর",
    book_name: "নাহবেমীর",
    total_pages: 100,
    start_page: 1,
    end_page: 100,
    current_page: 1,
    teacher_id: "t-1",
    teacher_name: "মাওলানা আহমদ",
    academic_year: "১৪৪৭-৪৮ হিজরি",
    start_date: "2026-04-01",
    end_date: "2026-09-30",
    chapters: [],
    revision_interval_days: 7,
    status: "ACTIVE",
    created_at: "2026-04-01T00:00:00.000Z",
    updated_at: "2026-04-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("FOLLOWUP109 ITEM 1 — Routine filter without full page reload", () => {
  beforeEach(() => {
    routineQueryCalls.length = 0;
    mockAuthUser = { id: "user-1" };
    mockMadrasaId = "mad-1";
    mockRoutineResult = {
      data: [{ id: "r-1", routine_type: "Class", start_time: "08:00" }],
      error: null,
    };
  });

  it("getRoutinesAction queries ['Class', 'OffDay'] for Class type and scopes by madrasa_id & class_id", async () => {
    const res = await getRoutinesAction("cls-1", "Class");
    expect(res.error).toBeUndefined();
    expect(res.routines).toHaveLength(1);
    expect(routineQueryCalls).toContainEqual({ method: "from", args: ["routines"] });
    expect(routineQueryCalls).toContainEqual({ method: "eq", args: ["madrasa_id", "mad-1"] });
    expect(routineQueryCalls).toContainEqual({ method: "eq", args: ["class_id", "cls-1"] });
    expect(routineQueryCalls).toContainEqual({
      method: "in",
      args: ["routine_type", ["Class", "OffDay"]],
    });
  });

  it("getRoutinesAction queries exact routine_type for Daily and Exam", async () => {
    await getRoutinesAction("cls-2", "Exam");
    expect(routineQueryCalls).toContainEqual({ method: "eq", args: ["routine_type", "Exam"] });

    routineQueryCalls.length = 0;
    await getRoutinesAction("cls-2", "Daily");
    expect(routineQueryCalls).toContainEqual({ method: "eq", args: ["routine_type", "Daily"] });
  });

  it("getRoutinesAction returns empty routines without hitting DB when classId is blank", async () => {
    const res = await getRoutinesAction("", "Class");
    expect(res).toEqual({ routines: [] });
    expect(routineQueryCalls).toHaveLength(0);
  });

  it("routine page delegates filter UI and dynamic builderHref to RoutineFilterWrapper without GET form", () => {
    const pageSrc = readRepoFile("app/dashboard/academic/routine/page.tsx");
    const clientSrc = readRepoFile("app/dashboard/academic/routine/RoutineClient.tsx");
    expect(pageSrc).toContain("RoutineFilterWrapper");
    expect(pageSrc).not.toMatch(/<form\b/i);
    expect(clientSrc).toContain("getRoutinesAction(nextClassId, nextType)");
    expect(clientSrc).toContain("/dashboard/academic/routine/builder?class_id=");
  });
});

describe("FOLLOWUP109 ITEM 2 — KidsDailyDiaryModal single student selection", () => {
  it("supports CLASS and STUDENT target types and passes student fields to saveAssignment", () => {
    const src = readRepoFile("components/assignments/KidsDailyDiaryModal.tsx");
    expect(src).toContain('targetType === "STUDENT"');
    expect(src).toContain('setTargetType("CLASS")');
    expect(src).toContain('setTargetType("STUDENT")');
    expect(src).toContain("getStudents()");
    expect(src).toContain("target_type: targetType");
    expect(src).toContain("student_id: targetType === \"STUDENT\" ? selectedStudentId : null");
    expect(src).toContain("student_name: targetType === \"STUDENT\" ? studentFullName : null");
    expect(src).toContain("student_roll:");
  });
});

describe("FOLLOWUP109 ITEM 3 — Syllabus Intelligence Engine & Bug Fixes (B1-B15, U1-U8)", () => {
  it("B1: selectHeadlineRemainingWorkingDays chooses nearest upcoming active syllabus and skips completed ones", () => {
    const today = "2026-06-01";
    const sCompleted = makeSyllabus({ id: "s-done", end_date: "2026-06-15", status: "COMPLETED" });
    const sFar = makeSyllabus({ id: "s-far", end_date: "2026-12-30" });
    const sNear = makeSyllabus({ id: "s-near", end_date: "2026-07-15" });

    const metrics = [
      { syllabus_id: "s-done", status: "COMPLETED", remaining_working_days: 10 },
      { syllabus_id: "s-far", status: "ON_TRACK", remaining_working_days: 150 },
      { syllabus_id: "s-near", status: "SLIGHTLY_BEHIND", remaining_working_days: 36 },
    ] as any[];

    expect(
      selectHeadlineRemainingWorkingDays(metrics, [sCompleted, sFar, sNear], today)
    ).toBe(36);
  });

  it("B2: isTeachingRoutineItem excludes OffDay/Exam/Break/Custom and computeTodayActivitySummary deduplicates sessions", () => {
    const routines = [
      {
        id: "r1",
        class_id: "cls-1",
        subject_id: "sub-1",
        day_of_week: "Monday",
        routine_type: "Class",
        room_number: encodeRoutineMeta("SUBJECT", "", "101"),
        subjects: { name: "নাহবেমীর" },
      },
      // Second period of same (class_id, subject_id) on same day -> should deduplicate
      {
        id: "r2",
        class_id: "cls-1",
        subject_id: "sub-1",
        day_of_week: "Monday",
        routine_type: "Class",
        room_number: encodeRoutineMeta("SUBJECT", "", "101"),
        subjects: { name: "নাহবেমীর" },
      },
      // Non-teaching items that must be excluded
      {
        id: "r3",
        class_id: "cls-1",
        day_of_week: "Monday",
        routine_type: "Class",
        room_number: encodeRoutineMeta("BREAK", "বিরতি", ""),
      },
      {
        id: "r4",
        class_id: "cls-1",
        day_of_week: "Monday",
        routine_type: "OffDay",
      },
      {
        id: "r5",
        class_id: "cls-1",
        subject_id: "sub-2",
        day_of_week: "Monday",
        routine_type: "Exam",
      },
    ];

    expect(isTeachingRoutineItem(routines[0])).toBe(true);
    expect(isTeachingRoutineItem(routines[2])).toBe(false);
    expect(isTeachingRoutineItem(routines[3])).toBe(false);
    expect(isTeachingRoutineItem(routines[4])).toBe(false);

    const dailyRecords: DailyClassRecord[] = [
      {
        id: "d1",
        madrasa_id: "mad-1",
        date: "2026-06-01",
        class_id: "cls-1",
        class_name: "নাহবেমীর",
        subject_id: "sub-1",
        subject_name: "নাহবেমীর",
        class_type: "NEW_LESSON",
        new_topic_ids: [],
        new_topic_names: [],
        revision_topic_ids: [],
        revision_topic_names: [],
        created_at: "2026-06-01T08:00:00Z",
        updated_at: "2026-06-01T08:00:00Z",
      },
    ];

    const summary = computeTodayActivitySummary({
      routines,
      dailyRecords,
      todayStr: "2026-06-01",
      todayDayName: "Monday",
    });

    expect(summary.totalScheduled).toBe(1);
    expect(summary.totalRecorded).toBe(1);
    expect(summary.unrecorded).toHaveLength(0);
    expect(summary.newLessons).toBe(1);
  });

  it("B3: marks syllabus as NOT_STARTED when elapsed_working_days === 0 and no progress yet", () => {
    const syl = makeSyllabus({
      start_date: "2026-07-01",
      end_date: "2026-12-01",
      current_page: 1,
    });
    const metrics = SyllabusProgressEngine.calculateMetrics(syl, [], [], [], "2026-06-15");
    expect(metrics.elapsed_working_days).toBe(0);
    expect(metrics.status).toBe("NOT_STARTED");
    expect(metrics.status_label).toBe("শুরু হয়নি");
  });

  it("B4: getTopicRevisionStatus enforces completed-only eligibility, missing-date due alert, and UTC diff", () => {
    const inProgressTopic: SyllabusTopic = {
      id: "t1",
      name: "টপিক ১",
      status: "IN_PROGRESS",
      progress_percentage: 50,
      revision_count: 0,
      revision_history: [],
    };
    const resInProgress = SyllabusProgressEngine.getTopicRevisionStatus(inProgressTopic, 7, "2026-06-15");
    expect(resInProgress.isEligible).toBe(false);
    expect(resInProgress.isDue).toBe(false);

    const completedNoDate: SyllabusTopic = {
      id: "t2",
      name: "টপিক ২",
      status: "COMPLETED",
      progress_percentage: 100,
      revision_count: 0,
      revision_history: [],
    };
    const resMissingDate = SyllabusProgressEngine.getTopicRevisionStatus(completedNoDate, 7, "2026-06-15");
    expect(resMissingDate.isEligible).toBe(true);
    expect(resMissingDate.isDue).toBe(true);
    expect(resMissingDate.daysSinceLast).toBeNull();

    const completedDue: SyllabusTopic = {
      id: "t3",
      name: "টপিক ৩",
      status: "COMPLETED",
      progress_percentage: 100,
      initial_completed_date: "2026-06-01",
      revision_count: 0,
      revision_history: [],
    };
    const resDue = SyllabusProgressEngine.getTopicRevisionStatus(completedDue, 7, "2026-06-10");
    expect(resDue.isDue).toBe(true);
    expect(resDue.daysSinceLast).toBe(9);

    const resFresh = SyllabusProgressEngine.getTopicRevisionStatus(
      { ...completedDue, last_revised_date: "2026-06-08" },
      7,
      "2026-06-10"
    );
    expect(resFresh.isDue).toBe(false);
    expect(resFresh.daysSinceLast).toBe(2);
  });

  it("B5 & B8: calculateWorkingDays handles >500 days without truncation, flags >2000 days, and deducts holidays", () => {
    const twoYearRange = AcademicWorkingDayCalculator.calculateWorkingDays(
      "2026-01-01",
      "2027-12-31",
      [],
      "2026-06-01"
    );
    expect(twoYearRange.truncated).toBe(false);
    expect(twoYearRange.total_calendar_days).toBe(730);

    const hugeRange = AcademicWorkingDayCalculator.calculateWorkingDays(
      "2026-01-01",
      "2035-01-01",
      [],
      "2026-06-01"
    );
    expect(hugeRange.truncated).toBe(true);

    const holidays: AcademicHoliday[] = [
      {
        id: "h1",
        title: "ঈদুল ফিতর",
        category: "eid_vacation",
        start_date: "2026-05-02",
        end_date: "2026-05-05", // Sat, Sun, Mon, Tue (4 non-Friday working days)
        total_days: 4,
        created_at: "2026-04-01T00:00:00Z",
      },
    ];
    const withoutHolidays = AcademicWorkingDayCalculator.calculateSmartSyllabusPlan({
      start_date: "2026-05-01",
      end_date: "2026-05-31",
      start_page: 1,
      end_page: 60,
      holidays: [],
    });
    const withHolidays = AcademicWorkingDayCalculator.calculateSmartSyllabusPlan({
      start_date: "2026-05-01",
      end_date: "2026-05-31",
      start_page: 1,
      end_page: 60,
      holidays,
    });
    expect(withHolidays.workingDays.total_working_days).toBe(
      withoutHolidays.workingDays.total_working_days - 4
    );
    // B14: weekly pages uses 6-day Qawmi week
    expect(withHolidays.weeklyPages).toBe(Number((withHolidays.dailyPages * 6).toFixed(1)));
  });

  it("B7 & B12 & B14: keeps remaining_topics 0 on page-only syllabus, monotonic current_page pointer, and 6-day week pace", () => {
    const pageOnlyAtStart = makeSyllabus({
      start_page: 11,
      end_page: 30,
      total_pages: 20,
      current_page: 11,
      chapters: [],
    });
    const m0 = SyllabusProgressEngine.calculateMetrics(pageOnlyAtStart, [], [], [], "2026-05-01");
    expect(m0.total_pages).toBe(20);
    expect(m0.completed_pages).toBe(0);
    expect(m0.remaining_pages).toBe(20);
    expect(m0.total_topics).toBe(0);
    expect(m0.remaining_topics).toBe(0);

    // After completing page 11 -> pointer advances to 12 -> exactly 1 completed page (no 0 -> 2 jump)
    const m1 = SyllabusProgressEngine.calculateMetrics(
      { ...pageOnlyAtStart, current_page: 12 },
      [],
      [],
      [],
      "2026-05-01"
    );
    expect(m1.completed_pages).toBe(1);
    expect(m1.remaining_pages).toBe(19);

    // After completing end_page 30 -> pointer advances to 31 -> 20/20 completed
    const mDone = SyllabusProgressEngine.calculateMetrics(
      { ...pageOnlyAtStart, current_page: 31 },
      [],
      [],
      [],
      "2026-05-01"
    );
    expect(mDone.completed_pages).toBe(20);
    expect(mDone.remaining_pages).toBe(0);
    expect(mDone.status).toBe("COMPLETED");

    // B14: weekly target label uses 6-day Qawmi week
    const expectedWeeklyPages = Math.round(m0.required_pages_per_day * 6);
    expect(m0.weekly_target_label).toContain(String(expectedWeeklyPages));
  });

  it("B10 & B11: forecast completion date past end_date walks real working days skipping Fridays and holidays", () => {
    // 2026-06-05 is Friday; 2026-06-06 is Saturday (holiday below)
    const holidays: AcademicHoliday[] = [
      {
        id: "h-forecast",
        title: "বিশেষ ছুটি",
        category: "general",
        start_date: "2026-06-06",
        end_date: "2026-06-06",
        total_days: 1,
        created_at: "2026-04-01T00:00:00Z",
      },
    ];
    const syl = makeSyllabus({
      start_date: "2026-05-01",
      end_date: "2026-06-04",
      start_page: 1,
      end_page: 100,
      total_pages: 100,
      current_page: 21, // 20 pages done in ~28 elapsed working days -> needs > 100 more working days
      chapters: [],
    });

    const metrics = SyllabusProgressEngine.calculateMetrics(
      syl,
      [],
      holidays,
      [],
      "2026-06-02"
    );
    expect(metrics.forecast_completion_date > syl.end_date).toBe(true);
    const forecastDay = new Date(`${metrics.forecast_completion_date}T00:00:00Z`).getUTCDay();
    expect(forecastDay).not.toBe(5); // Never lands on Friday
    expect(metrics.forecast_completion_date).not.toBe("2026-06-06"); // Never lands on holiday
  });

  it("U3: formatBanglaDate formats YYYY-MM-DD and Date values into Bengali dates cleanly", () => {
    expect(formatBanglaDate("2026-04-15")).toBe("১৫ এপ্রিল, ২০২৬");
    expect(formatBanglaDate("2026-12-01T10:30:00.000Z")).toBe("১ ডিসেম্বর, ২০২৬");
    expect(formatBanglaDate(null)).toBe("—");
    expect(formatBanglaDate("", "নির্ধারিত নয়")).toBe("নির্ধারিত নয়");
  });

  it("B9, U6, U7: no fabricated auto_syl_ bridge, no native alert/confirm, and no hardcoded session dates in syllabus UI", () => {
    const actionsSrc = readRepoFile("app/actions/syllabus.ts");
    const dashboardSrc = readRepoFile("app/dashboard/academic/syllabus/SyllabusDashboardClient.tsx");
    const formSrc = readRepoFile("components/syllabus/SyllabusFormModal.tsx");
    const absentSrc = readRepoFile("components/syllabus/StudentAbsentFollowupModal.tsx");
    const teacherSrc = readRepoFile("app/teacher-portal/syllabus/TeacherSyllabusClient.tsx");

    expect(actionsSrc).not.toMatch(/id:\s*`auto_syl_/);
    expect(actionsSrc).not.toContain('"2026-04-15"');
    expect(dashboardSrc).not.toMatch(/\b(alert|confirm)\s*\(/);
    expect(formSrc).not.toMatch(/\b(alert|confirm)\s*\(/);
    expect(absentSrc).not.toMatch(/\b(alert|confirm)\s*\(/);
    expect(teacherSrc).not.toMatch(/\b(alert|confirm)\s*\(/);
    expect(dashboardSrc).not.toContain('"2026-04-15"');
    expect(formSrc).not.toContain('"2026-04-15"');
  });
});
