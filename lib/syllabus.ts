// lib/syllabus.ts
// QawmiERP Advanced Syllabus, Daily Class & Progress Intelligence Engine
// Deep integration with Daily Class, Revision, Attendance, Holidays & Remaining Working Days

import { AcademicHoliday } from "@/lib/holidays";
import { parseRoutineItem } from "@/lib/routine-helper";
import { banglaToEnglishDigits } from "@/lib/madrasa-prefix";

export type TopicProgressStatus = "NOT_STARTED" | "IN_PROGRESS" | "COMPLETED";

export type DailyClassRecordSource = "syllabus" | "kitab" | "assignment";

export type ClassType =
  | "NEW_LESSON"
  | "REVISION"
  | "NEW_AND_REVISION"
  | "PRACTICE"
  | "ASSESSMENT"
  | "NO_ACADEMIC_CLASS";

export type CancellationReason =
  | "TEACHER_ABSENT"
  | "INSTITUTIONAL_PROGRAM"
  | "EMERGENCY"
  | "HOLIDAY"
  | "EXAM"
  | "OTHER";

export type StudentEvaluationRating = "GOOD" | "MEDIUM" | "WEAK" | "NOT_ASSESSED";

export interface StudentEvaluation {
  student_id: string;
  student_name: string;
  rating: StudentEvaluationRating;
  notes?: string;
}

export interface TopicRevisionEntry {
  id: string;
  date: string; // YYYY-MM-DD
  teacher_id?: string;
  teacher_name?: string;
  class_type: ClassType;
  notes?: string;
  student_evaluations?: StudentEvaluation[];
}

export interface StudentAbsentFollowup {
  student_id: string;
  student_name: string;
  roll_number?: string;
  missed_date: string;
  is_makeup_done: boolean;
  makeup_date?: string;
}

export interface SyllabusTopic {
  id: string;
  name: string; // e.g. "اسم کی تعریف", "اسم کی اقسام"
  code?: string;
  start_page?: number;
  end_page?: number;
  estimated_periods?: number;
  progress_percentage: number; // 0 to 100
  status: TopicProgressStatus;
  initial_completed_date?: string;
  initial_completed_by_teacher_id?: string;
  initial_completed_by_teacher_name?: string;
  revision_count: number;
  last_revised_date?: string;
  revision_history: TopicRevisionEntry[];
  absent_followup?: StudentAbsentFollowup[];
}

export interface SyllabusChapter {
  id: string;
  name: string; // e.g. "اسم", "فعل", "حرف"
  order: number;
  topics: SyllabusTopic[];
}

export interface Syllabus {
  id: string;
  madrasa_id: string;
  class_id: string;
  class_name: string;
  subject_id: string;
  subject_name: string;
  book_name?: string; // কিতাব / বইয়ের নাম
  total_pages?: number; // বইয়ের মোট পৃষ্ঠা
  start_page?: number; // পাঠ শুরুর পৃষ্ঠা (default 1)
  end_page?: number; // পাঠ সমাপ্তির পৃষ্ঠা
  current_page?: number; // বর্তমান পঠিত পৃষ্ঠা
  planned_daily_pages?: number; // পরিকল্পিত দৈনিক পৃষ্ঠা
  planned_daily_topics?: number; // পরিকল্পিত দৈনিক টপিক
  teacher_id?: string;
  teacher_name?: string;
  session_id?: string;
  academic_year?: string;
  start_date: string; // YYYY-MM-DD
  end_date: string; // YYYY-MM-DD
  chapters: SyllabusChapter[];
  revision_interval_days: number; // default: 7
  status: "ACTIVE" | "ARCHIVED" | "COMPLETED";
  created_at: string;
  updated_at: string;
}

export interface DailyClassRecord {
  id: string;
  madrasa_id: string;
  syllabus_id?: string;
  source?: DailyClassRecordSource;
  kitab_session_key?: string;
  kitab_log_ids?: string[];
  date: string; // YYYY-MM-DD
  class_id: string;
  class_name: string;
  subject_id: string;
  subject_name: string;
  teacher_id?: string;
  teacher_name?: string;
  class_type: ClassType;
  cancellation_reason?: CancellationReason;
  cancellation_notes?: string;
  chapter_id?: string;
  chapter_name?: string;
  new_topic_ids: string[];
  new_topic_names: string[];
  new_topic_progress?: Record<string, number>; // topicId -> new %
  revision_topic_ids: string[];
  revision_topic_names: string[];
  page_from?: string;
  page_to?: string;
  notes?: string;
  student_attendance_summary?: {
    total: number;
    present: number;
    absent: number;
    leave: number;
    marked?: number;
    unmarked?: number;
    attendance_taken?: boolean;
    absent_students: Array<{ id: string; name: string; roll?: string }>;
  };
  student_evaluations?: StudentEvaluation[];
  created_at: string;
  updated_at: string;
}

export interface WorkingDayCalculationResult {
  total_calendar_days: number;
  total_working_days: number;
  elapsed_working_days: number;
  remaining_working_days: number;
  all_working_dates: string[];
  holidays_count: number;
  fridays_count: number;
  is_today_working_day: boolean;
  truncated?: boolean;
}

export interface SyllabusIntelligenceMetrics {
  syllabus_id: string;
  subject_name: string;
  book_name?: string;
  class_name: string;
  teacher_name: string;
  // Page-level metrics
  total_pages: number;
  start_page: number;
  end_page: number;
  current_page: number;
  completed_pages: number;
  remaining_pages: number;
  pages_progress_percentage: number;
  required_pages_per_day: number;
  current_pages_per_day: number;
  target_pages_label: string;
  target_weekly_pages_label: string;
  // Topic-level metrics
  total_topics: number;
  completed_topics: number;
  in_progress_topics: number;
  unstarted_topics: number;
  remaining_topics: number;
  actual_progress_percentage: number;
  expected_progress_percentage: number;
  // Working days & calendar metrics
  total_calendar_days: number;
  fridays_count: number;
  holidays_count: number;
  total_working_days: number;
  elapsed_working_days: number;
  remaining_working_days: number;
  weekly_routine_periods: number;
  remaining_scheduled_classes: number;
  current_pace_per_day: number;
  required_pace_per_day: number;
  current_pace_per_class: number;
  required_pace_per_class: number;
  status: "COMPLETED" | "ON_TRACK" | "AT_RISK" | "BEHIND" | "NOT_STARTED";
  status_label: string;
  status_description: string;
  today_target_label: string;
  weekly_target_label: string;
  catch_up_target_label: string;
  forecast_completion_date: string;
  forecast_variance_days: number; // positive = early, negative = delayed
  forecast_label: string;
  total_revisions_done: number;
  revision_due_count: number;
  revision_due_topics: SyllabusTopic[];
}

/**
 * -------------------------------------------------------------
 * 1. ACADEMIC WORKING DAY CALCULATOR
 * -------------------------------------------------------------
 * Rules:
 * 1. Friday MUST be excluded (Friday is the Islamic weekly holiday).
 * 2. Academic holidays and vacations MUST be excluded.
 * 3. Exam or officially configured non-teaching days excluded.
 */
export class AcademicWorkingDayCalculator {
  /**
   * Helper to format Date to YYYY-MM-DD
   */
  static formatDate(d: Date): string {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  /**
   * Calculates total, elapsed, and remaining working days in a date range.
   */
  static calculateWorkingDays(
    startDateStr: string,
    endDateStr: string,
    holidays: AcademicHoliday[] = [],
    referenceDateStr?: string
  ): WorkingDayCalculationResult {
    const start = new Date(startDateStr);
    const end = new Date(endDateStr);
    const todayStr = referenceDateStr || this.formatDate(new Date());
    const today = new Date(todayStr);

    if (isNaN(start.getTime()) || isNaN(end.getTime()) || start > end) {
      return {
        total_calendar_days: 0,
        total_working_days: 0,
        elapsed_working_days: 0,
        remaining_working_days: 0,
        all_working_dates: [],
        holidays_count: 0,
        fridays_count: 0,
        is_today_working_day: false,
        truncated: false,
      };
    }

    // Build holiday lookup set of all holiday dates
    const holidayDateSet = buildHolidayDateSet(holidays);

    const allWorkingDates: string[] = [];
    let fridaysCount = 0;
    let holidaysCount = 0;

    const MAX_WORKING_DAY_RANGE = 2000;
    const curr = new Date(start);
    let guard = 0;
    while (curr <= end && guard < MAX_WORKING_DAY_RANGE) {
      const dateStr = this.formatDate(curr);
      const isFriday = curr.getDay() === 5; // 5 = Friday
      const isHoliday = holidayDateSet.has(dateStr);

      if (isFriday) {
        fridaysCount++;
      } else if (isHoliday) {
        holidaysCount++;
      } else {
        allWorkingDates.push(dateStr);
      }

      curr.setDate(curr.getDate() + 1);
      guard++;
    }

    const truncated = curr <= end;
    const totalWorkingDays = allWorkingDates.length;
    const elapsedWorkingDays = allWorkingDates.filter((d) => d <= todayStr).length;
    const remainingWorkingDays = allWorkingDates.filter((d) => d > todayStr).length;
    const isTodayWorkingDay = allWorkingDates.includes(todayStr);

    return {
      total_calendar_days: guard,
      total_working_days: totalWorkingDays,
      elapsed_working_days: elapsedWorkingDays,
      remaining_working_days: remainingWorkingDays,
      all_working_dates: allWorkingDates,
      holidays_count: holidaysCount,
      fridays_count: fridaysCount,
      is_today_working_day: isTodayWorkingDay,
      truncated,
    };
  }

  /**
   * Smart Syllabus Plan Generator:
   * Takes book details (pages, start/end date, holidays) and calculates:
   * Net teaching days, Friday holidays, General holidays, and daily/weekly page targets.
   */
  static calculateSmartSyllabusPlan(params: {
    start_date: string;
    end_date: string;
    total_pages?: number;
    start_page?: number;
    end_page?: number;
    total_topics?: number;
    holidays?: AcademicHoliday[];
  }) {
    const workingDays = this.calculateWorkingDays(
      params.start_date,
      params.end_date,
      params.holidays || []
    );

    const startPage = params.start_page || 1;
    const endPage = params.end_page || params.total_pages || 100;
    const totalPages = Math.max(1, endPage - startPage + 1);
    const netTeachingDays = Math.max(1, workingDays.total_working_days);

    const dailyPages = Number((totalPages / netTeachingDays).toFixed(1));
    const weeklyPages = Number((dailyPages * 6).toFixed(1));

    const totalTopics = params.total_topics || 0;
    const dailyTopics = totalTopics > 0 ? Number((totalTopics / netTeachingDays).toFixed(2)) : 0;
    const weeklyTopics = Number((dailyTopics * 6).toFixed(1));

    const truncationNotice = workingDays.truncated
      ? " (সতর্কতা: সময়কাল ২,০০০ দিনের বেশি হওয়ায় হিসাবটি প্রথম ২,০০০ দিন পর্যন্ত সীমাবদ্ধ রাখা হয়েছে।)"
      : "";

    return {
      workingDays,
      totalPages,
      startPage,
      endPage,
      netTeachingDays,
      dailyPages,
      weeklyPages,
      dailyTopics,
      weeklyTopics,
      dailyPagesLabel: `প্রতিদিন গড়ে ${dailyPages} পৃষ্ঠা`,
      weeklyPagesLabel: `প্রতি সপ্তাহে গড়ে ${weeklyPages} পৃষ্ঠা`,
      summaryBengali: `মোট ${workingDays.total_calendar_days} দিনের মধ্যে ${workingDays.fridays_count}টি শুক্রবার ও ${workingDays.holidays_count}টি ছুটি বাদে নিট পাঠদান কর্মদিবস ${netTeachingDays} দিন। সম্পূর্ণ সিলেবাস শেষ করতে প্রতিদিন গড়ে ${dailyPages} পৃষ্ঠা পড়তে হবে।${truncationNotice}`,
    };
  }
}

export function buildHolidayDateSet(holidays: AcademicHoliday[] = []): Set<string> {
  const holidayDateSet = new Set<string>();
  (holidays || [])
    .filter((h) => h && !h.is_archived)
    .forEach((h) => {
      try {
        const hStart = new Date(h.start_date);
        const hEnd = new Date(h.end_date || h.start_date);
        if (isNaN(hStart.getTime()) || isNaN(hEnd.getTime())) return;
        const curr = new Date(hStart);
        let guard = 0;
        while (curr <= hEnd && guard < 400) {
          holidayDateSet.add(AcademicWorkingDayCalculator.formatDate(curr));
          curr.setDate(curr.getDate() + 1);
          guard++;
        }
      } catch {
        // ignore malformed date
      }
    });
  return holidayDateSet;
}

export function isTeachingRoutineItem(r: any): boolean {
  if (!r) return false;
  const rType = String(r.routine_type || "Class").trim().toLowerCase();
  if (rType === "offday" || rType === "exam" || rType === "break" || rType === "custom") {
    return false;
  }
  const parsed = parseRoutineItem(r);
  return parsed.item_type === "SUBJECT";
}

function getNormalizedRoutineSubjectName(r: any): string {
  const sub = Array.isArray(r?.subjects) ? r.subjects[0] : r?.subjects;
  return String(sub?.name || r?.subject_name || "").trim().toLowerCase();
}

export function computeTodayActivitySummary(params: {
  routines: any[];
  dailyRecords: DailyClassRecord[];
  todayStr: string;
  todayDayName: string;
}) {
  const { routines = [], dailyRecords = [], todayStr, todayDayName } = params;
  const dayLower = todayDayName.toLowerCase();

  const rawTodayTeachingRoutines = (routines || []).filter(
    (r) =>
      String(r.day_of_week || "").trim().toLowerCase() === dayLower &&
      isTeachingRoutineItem(r)
  );

  // Deduplicate scheduled periods into unique (class_id, subject) teaching sessions
  // so scheduled count aligns 1-to-1 with DailyClassRecord sessions.
  const scheduledMap = new Map<string, any>();
  for (const r of rawTodayTeachingRoutines) {
    const classId = String(r.class_id || "");
    const subName = getNormalizedRoutineSubjectName(r);
    const key = r.subject_id
      ? `${classId}::id:${r.subject_id}`
      : subName
      ? `${classId}::name:${subName}`
      : `${classId}::row:${r.id}`;
    if (!scheduledMap.has(key)) {
      scheduledMap.set(key, r);
    }
  }
  const scheduledSessions = Array.from(scheduledMap.values());

  const todayDailyRecords = (dailyRecords || []).filter((d) => d.date === todayStr);

  // Count unique recorded (class_id, subject) sessions for today
  const recordedKeySet = new Set<string>();
  let todayNewLessonsCount = 0;
  let todayRevisionsCount = 0;
  let todayAssessmentsCount = 0;
  let todayCancelledCount = 0;

  todayDailyRecords.forEach((d) => {
    const classId = String(d.class_id || "");
    const subName = String(d.subject_name || "").trim().toLowerCase();
    const recKey = d.subject_id
      ? `${classId}::id:${d.subject_id}`
      : subName
      ? `${classId}::name:${subName}`
      : `${classId}::rec:${d.id}`;
    recordedKeySet.add(recKey);

    if (d.class_type === "NEW_LESSON" || d.class_type === "NEW_AND_REVISION") todayNewLessonsCount++;
    if (d.class_type === "REVISION" || d.class_type === "NEW_AND_REVISION") todayRevisionsCount++;
    if (d.class_type === "ASSESSMENT") todayAssessmentsCount++;
    if (d.class_type === "NO_ACADEMIC_CLASS") todayCancelledCount++;
  });

  const unrecordedScheduledClasses = scheduledSessions.filter((routine) => {
    const routineSubName = getNormalizedRoutineSubjectName(routine);
    const hasRecord = todayDailyRecords.some((rec) => {
      if (rec.class_id !== routine.class_id) return false;
      if (rec.subject_id && routine.subject_id && rec.subject_id === routine.subject_id) return true;
      const recSubName = String(rec.subject_name || "").trim().toLowerCase();
      return Boolean(recSubName && routineSubName && recSubName === routineSubName);
    });
    return !hasRecord;
  });

  return {
    todayStr,
    todayDayName,
    totalScheduled: scheduledSessions.length,
    totalRecorded: recordedKeySet.size,
    newLessons: todayNewLessonsCount,
    revisions: todayRevisionsCount,
    assessments: todayAssessmentsCount,
    cancelled: todayCancelledCount,
    unrecorded: unrecordedScheduledClasses,
  };
}

export function selectHeadlineRemainingWorkingDays(
  metrics: SyllabusIntelligenceMetrics[],
  syllabuses: Syllabus[],
  todayStr: string
): number {
  if (!metrics || metrics.length === 0) return 0;
  const activePairs = metrics
    .map((m) => ({
      metrics: m,
      syllabus: syllabuses.find((s) => s.id === m.syllabus_id),
    }))
    .filter((p) => p.metrics.status !== "COMPLETED");

  if (activePairs.length === 0) return 0;

  // Prefer active syllabuses with upcoming end_date >= todayStr, choosing nearest end_date
  const upcoming = activePairs
    .filter((p) => p.syllabus?.end_date && p.syllabus.end_date >= todayStr)
    .sort((a, b) => (a.syllabus!.end_date > b.syllabus!.end_date ? 1 : -1));

  if (upcoming.length > 0) {
    return upcoming[0].metrics.remaining_working_days;
  }

  // Fallback to earliest active syllabus if all end_dates are past due
  const sortedActive = [...activePairs].sort((a, b) =>
    (a.syllabus?.end_date || "") > (b.syllabus?.end_date || "") ? 1 : -1
  );
  return sortedActive[0]?.metrics.remaining_working_days ?? 0;
}

/**
 * -------------------------------------------------------------
 * 2. SYLLABUS PROGRESS & INTELLIGENCE ENGINE
 * -------------------------------------------------------------
 */
export class SyllabusProgressEngine {
  /**
   * Single source of truth for Topic Revision Due / Overdue status (B4).
   * - Only COMPLETED topics (status === "COMPLETED" or progress_percentage >= 100) are eligible for revision due alerts.
   * - Completed topics without a recorded completion/revision date are flagged as revision due (daysSinceLast: null).
   */
  static getTopicRevisionStatus(
    topic: SyllabusTopic,
    intervalDays: number = 7,
    referenceDateStr?: string
  ): {
    isEligible: boolean;
    isDue: boolean;
    daysSinceLast: number | null;
    lastDateStr: string | null;
  } {
    const todayStr = (referenceDateStr || AcademicWorkingDayCalculator.formatDate(new Date())).slice(0, 10);
    const isEligible = topic.status === "COMPLETED" || (topic.progress_percentage || 0) >= 100;
    const lastDateStr = topic.last_revised_date || topic.initial_completed_date || null;

    if (!lastDateStr) {
      return {
        isEligible,
        isDue: isEligible,
        daysSinceLast: null,
        lastDateStr: null,
      };
    }

    const normalizedLast = lastDateStr.slice(0, 10);
    const todayUtc = Date.parse(`${todayStr}T00:00:00Z`);
    const lastUtc = Date.parse(`${normalizedLast}T00:00:00Z`);
    const diffDays =
      !isNaN(todayUtc) && !isNaN(lastUtc)
        ? Math.max(0, Math.floor((todayUtc - lastUtc) / (1000 * 60 * 60 * 24)))
        : 0;

    return {
      isEligible,
      isDue: isEligible && diffDays >= Math.max(1, intervalDays || 7),
      daysSinceLast: diffDays,
      lastDateStr: normalizedLast,
    };
  }

  /**
   * Calculates comprehensive intelligence metrics for a single syllabus.
   */
  static calculateMetrics(
    syllabus: Syllabus,
    dailyRecords: DailyClassRecord[] = [],
    holidays: AcademicHoliday[] = [],
    routines: any[] = [],
    referenceDateStr?: string
  ): SyllabusIntelligenceMetrics {
    const todayStr = referenceDateStr || AcademicWorkingDayCalculator.formatDate(new Date());

    // 1. Working days
    const workingDays = AcademicWorkingDayCalculator.calculateWorkingDays(
      syllabus.start_date,
      syllabus.end_date,
      holidays,
      todayStr
    );
    const holidayDateSet = buildHolidayDateSet(holidays);

    // 2. Count topics & progress
    let totalTopics = 0;
    let completedTopics = 0;
    let inProgressTopics = 0;
    let unstartedTopics = 0;
    let totalProgressSum = 0;
    let totalRevisionsDone = 0;

    const revisionDueTopics: SyllabusTopic[] = [];
    const intervalDays = syllabus.revision_interval_days || 7;

    for (const ch of syllabus.chapters || []) {
      for (const t of ch.topics || []) {
        totalTopics++;
        totalProgressSum += t.progress_percentage || 0;
        totalRevisionsDone += t.revision_count || 0;

        const revStatus = this.getTopicRevisionStatus(t, intervalDays, todayStr);
        if (revStatus.isEligible) {
          completedTopics++;
          if (revStatus.isDue) {
            revisionDueTopics.push(t);
          }
        } else if ((t.progress_percentage || 0) > 0) {
          inProgressTopics++;
        } else {
          unstartedTopics++;
        }
      }
    }

    // 2.1 Page-level calculation (B12)
    // Semantics: `current_page` is the active/next page pointer starting at `start_page`
    // (at `start_page` = 0 completed pages; reaching `page_to` advances pointer to `min(end_page + 1, page_to + 1)`).
    const startPage = syllabus.start_page || 1;
    const hasExplicitPages =
      Boolean(syllabus.end_page && syllabus.end_page > 0) ||
      Boolean(syllabus.total_pages && syllabus.total_pages > 0);
    const endPage =
      syllabus.end_page || syllabus.total_pages || (totalTopics > 0 ? totalTopics * 10 : 100);
    const totalPages = hasExplicitPages
      ? Math.max(1, endPage >= startPage ? endPage - startPage + 1 : syllabus.total_pages || 100)
      : totalTopics > 0
      ? 0
      : Math.max(1, endPage >= startPage ? endPage - startPage + 1 : 100);

    const maxPagePointer = endPage + 1;
    const rawCurrentPage = Math.max(
      startPage,
      Math.min(maxPagePointer, syllabus.current_page ?? startPage)
    );
    const completedPages =
      totalPages > 0 ? Math.max(0, Math.min(totalPages, rawCurrentPage - startPage)) : 0;
    const currentPage = Math.min(endPage, rawCurrentPage);
    const remainingPages = totalPages > 0 ? Math.max(0, totalPages - completedPages) : 0;
    const pagesProgressPercentage =
      totalPages > 0 ? Math.min(100, Math.round((completedPages / totalPages) * 100)) : 0;

    // B7: never mix remainingPages into remainingTopics
    const remainingTopics = Math.max(0, totalTopics - completedTopics);
    const actualProgressPercentage =
      totalTopics > 0 ? Math.round(totalProgressSum / totalTopics) : pagesProgressPercentage;

    // Expected progress based on elapsed working days
    const expectedProgressPercentage =
      workingDays.total_working_days > 0
        ? Math.min(100, Math.round((workingDays.elapsed_working_days / workingDays.total_working_days) * 100))
        : 0;

    // 3. Routine integration (B10: teaching items only, strict subject match)
    const syllabusSubName = String(syllabus.subject_name || "").trim().toLowerCase();
    const matchingRoutines = (routines || []).filter((r) => {
      if (!isTeachingRoutineItem(r)) return false;
      if (r.class_id !== syllabus.class_id) return false;
      if (r.subject_id && syllabus.subject_id && r.subject_id === syllabus.subject_id) return true;
      const routineSubName = getNormalizedRoutineSubjectName(r);
      return Boolean(routineSubName && syllabusSubName && routineSubName === syllabusSubName);
    });

    const scheduledDaysOfWeek = new Set(
      matchingRoutines.map((r) => String(r.day_of_week).toLowerCase().trim())
    );

    const weeklyRoutinePeriods = matchingRoutines.length > 0 ? matchingRoutines.length : 4;

    const dayMap: Record<number, string> = {
      0: "sunday",
      1: "monday",
      2: "tuesday",
      3: "wednesday",
      4: "thursday",
      5: "friday",
      6: "saturday",
    };

    const elapsedWorkingDates = workingDays.all_working_dates.filter((d) => d <= todayStr);
    const remainingWorkingDates = workingDays.all_working_dates.filter((d) => d > todayStr);

    const remainingScheduledDates: string[] = [];
    let elapsedScheduledCount = 0;

    if (scheduledDaysOfWeek.size > 0) {
      for (const dStr of elapsedWorkingDates) {
        const dObj = new Date(`${dStr}T00:00:00Z`);
        const dayName = dayMap[dObj.getUTCDay()];
        if (dayName && scheduledDaysOfWeek.has(dayName)) {
          elapsedScheduledCount++;
        }
      }
      for (const dStr of remainingWorkingDates) {
        const dObj = new Date(`${dStr}T00:00:00Z`);
        const dayName = dayMap[dObj.getUTCDay()];
        if (dayName && scheduledDaysOfWeek.has(dayName)) {
          remainingScheduledDates.push(dStr);
        }
      }
    }

    const remainingScheduledClasses =
      scheduledDaysOfWeek.size > 0
        ? remainingScheduledDates.length
        : workingDays.remaining_working_days > 0
        ? Math.max(1, Math.round(workingDays.remaining_working_days * (weeklyRoutinePeriods / 6)))
        : 0;

    // 4. Paces
    const elapsedDays = Math.max(1, workingDays.elapsed_working_days);
    const remDays = Math.max(1, workingDays.remaining_working_days);
    const remClasses = Math.max(1, remainingScheduledClasses);
    const elapsedScheduledClasses =
      scheduledDaysOfWeek.size > 0
        ? Math.max(1, elapsedScheduledCount)
        : Math.max(1, Math.round(elapsedDays * (weeklyRoutinePeriods / 6)));

    const currentPacePerDay = Number((completedTopics / elapsedDays).toFixed(2));
    const requiredPacePerDay = Number((remainingTopics / remDays).toFixed(2));

    const currentPacePerClass = Number((completedTopics / elapsedScheduledClasses).toFixed(2));
    const requiredPacePerClass = Number((remainingTopics / remClasses).toFixed(2));

    const requiredPagesPerDay =
      totalPages > 0 && workingDays.remaining_working_days > 0
        ? Number((remainingPages / remDays).toFixed(1))
        : 0;
    const currentPagesPerDay =
      totalPages > 0 && workingDays.elapsed_working_days > 0
        ? Number((completedPages / elapsedDays).toFixed(1))
        : 0;
    const targetPagesLabel =
      totalPages === 0
        ? ""
        : remainingPages === 0
        ? "কিতাব সমাপ্ত"
        : `প্রতিদিন গড়ে ${requiredPagesPerDay} পৃষ্ঠা`;
    const targetWeeklyPagesLabel =
      totalPages === 0
        ? ""
        : remainingPages === 0
        ? "কিতাব সমাপ্ত"
        : `প্রতি সপ্তাহে গড়ে ${Math.round(requiredPagesPerDay * 6)} পৃষ্ঠা`;

    // 5. Status determination (B3: NOT_STARTED when 0 elapsed & 0 progress)
    const hasAnyProgress = completedTopics > 0 || completedPages > 0 || actualProgressPercentage > 0;
    const effectiveCurrentPace = totalTopics > 0 ? currentPacePerDay : currentPagesPerDay;
    const effectiveRequiredPace = totalTopics > 0 ? requiredPacePerDay : requiredPagesPerDay;

    let status: "COMPLETED" | "ON_TRACK" | "AT_RISK" | "BEHIND" | "NOT_STARTED" = "ON_TRACK";
    let statusLabel = "নির্ধারিত সময় অনুযায়ী এগিয়ে আছেন";
    let statusDesc = "বর্তমান গতি বজায় রাখলে নির্ধারিত সময়ের পূর্বেই সিলেবাস সফলভাবে সম্পন্ন হবে।";

    if (remainingTopics === 0 && remainingPages === 0) {
      status = "COMPLETED";
      statusLabel = "সিলেবাস সম্পন্ন";
      statusDesc = "মাশাআল্লাহ! নির্ধারিত সিলেবাস সফলভাবে শতভাগ সম্পন্ন হয়েছে।";
    } else if (!hasAnyProgress && workingDays.elapsed_working_days === 0) {
      status = "NOT_STARTED";
      statusLabel = "শুরু হয়নি";
      statusDesc = "সিলেবাসের সময়কাল এখনও শুরু হয়নি। পাঠদান শুরু হলে অগ্রগতি হিসাব করা হবে।";
    } else if (!hasAnyProgress && workingDays.elapsed_working_days > 0) {
      status = expectedProgressPercentage > 15 ? "BEHIND" : "AT_RISK";
      statusLabel = "পাঠদান শুরু অপেক্ষমাণ (০% সম্পন্ন)";
      statusDesc =
        totalPages > 0
          ? `ইতিমধ্যে ${workingDays.elapsed_working_days} কর্মদিবস অতিবাহিত হয়েছে। নির্ধারিত সময়ে শেষ করতে প্রতিদিন গড়ে ${requiredPagesPerDay} পৃষ্ঠা সম্পন্ন করা প্রয়োজন।`
          : `ইতিমধ্যে ${workingDays.elapsed_working_days} কর্মদিবস অতিবাহিত হয়েছে। নির্ধারিত সময়ে শেষ করতে প্রতিদিন গড়ে ${requiredPacePerDay}টি টপিক সম্পন্ন করা প্রয়োজন।`;
    } else if (
      hasAnyProgress &&
      (effectiveCurrentPace >= effectiveRequiredPace || actualProgressPercentage >= expectedProgressPercentage)
    ) {
      status = "ON_TRACK";
      statusLabel = "সময়মতো এগিয়ে আছেন (On Track)";
      statusDesc = "আপনি নির্ধারিত সময় অনুযায়ী সঠিক গতিতে এগিয়ে আছেন।";
    } else if (hasAnyProgress && effectiveCurrentPace >= effectiveRequiredPace * 0.75) {
      status = "AT_RISK";
      statusLabel = "সামান্য বেশি গতি প্রয়োজন (At Risk)";
      statusDesc = "সিলেবাস সময়মতো শেষ করতে বর্তমান গতির চেয়ে সামান্য বেশি গতি প্রয়োজন।";
    } else {
      status = "BEHIND";
      statusLabel = "অতিরিক্ত গতি প্রয়োজন (Behind)";
      statusDesc = "নির্ধারিত সময়ের মধ্যে শেষ করতে ক্লাসের গতি বৃদ্ধি বা অতিরিক্ত ক্লাস প্রয়োজন।";
    }

    // 6. Human-friendly targets (B14: consistent 6-day week)
    const dailyTargetNum = Math.ceil(requiredPacePerDay);
    const todayTargetLabel =
      remainingTopics === 0 && remainingPages === 0
        ? "সিলেবাস সম্পন্ন (রিভিশন করান)"
        : totalPages > 0
        ? `আজকের লক্ষ্য: ≈ ${requiredPagesPerDay} পৃষ্ঠা`
        : dailyTargetNum <= 1
        ? "আজকের লক্ষ্য: ১টি টপিক"
        : `আজকের লক্ষ্য: ${dailyTargetNum - 1}–${dailyTargetNum}টি টপিক`;

    const weeklyTargetNum = Math.ceil(requiredPacePerDay * 6);
    const weeklyTargetLabel =
      remainingTopics === 0 && remainingPages === 0
        ? "রিভিশন ও মূল্যায়ন"
        : totalPages > 0
        ? `এই সপ্তাহের লক্ষ্য: ≈ ${Math.round(requiredPagesPerDay * 6)} পৃষ্ঠা`
        : `এই সপ্তাহের লক্ষ্য: ≈ ${weeklyTargetNum}টি টপিক`;

    // Catch up target over next 10 working days
    const catchUpDailyNum = Math.ceil((remainingTopics / Math.min(remDays, 10)) * 0.8);
    const catchUpTargetLabel =
      status === "BEHIND" || status === "AT_RISK"
        ? totalTopics > 0 && totalPages > 0
          ? `আগামী ১০ কর্মদিবসে প্রতিদিন গড়ে ${Math.max(1, catchUpDailyNum)}টি টপিক বা ${Math.max(1, Math.round(requiredPagesPerDay * 1.3))} পৃষ্ঠা সম্পন্ন করলে সময়মতো শেষ করা সম্ভব।`
          : totalTopics > 0
          ? `আগামী ১০ কর্মদিবসে প্রতিদিন গড়ে ${Math.max(1, catchUpDailyNum)}টি টপিক সম্পন্ন করলে সময়মতো শেষ করা সম্ভব।`
          : `আগামী ১০ কর্মদিবসে প্রতিদিন গড়ে ${Math.max(1, Math.round(requiredPagesPerDay * 1.3))} পৃষ্ঠা সম্পন্ন করলে সময়মতো শেষ করা সম্ভব।`
        : "বর্তমান পাঠদান গতি বজায় রাখুন।";

    // 7. Forecast completion date (B11: scheduled-class-aware without 1.4 fudge factor)
    let forecastDateStr = syllabus.end_date;
    let forecastVarianceDays = 0;
    let forecastLabel = "";

    if (remainingTopics === 0 && remainingPages === 0) {
      forecastLabel = "সিলেবাস ইতিমধ্যে সম্পন্ন হয়েছে";
    } else if (!hasAnyProgress) {
      forecastDateStr = syllabus.end_date;
      forecastVarianceDays = 0;
      forecastLabel = `নির্ধারিত সমাপ্তির লক্ষ্য: ${syllabus.end_date} (পাঠদান অগ্রগতি এন্ট্রি হলে পূর্বাভাস গণনা হবে)`;
    } else {
      const itemsToComplete = totalTopics > 0 ? remainingTopics : remainingPages;
      const completedItems = totalTopics > 0 ? completedTopics : completedPages;

      const useScheduledModel = scheduledDaysOfWeek.size > 0;
      if (useScheduledModel) {
        const pacePerClass =
          completedItems > 0 ? completedItems / elapsedScheduledClasses : itemsToComplete / Math.max(1, remainingScheduledClasses);
        const sustainableClassPace = Math.max(0.1, pacePerClass);
        const sessionsNeeded = Math.max(1, Math.ceil(itemsToComplete / sustainableClassPace));

        if (sessionsNeeded <= remainingScheduledDates.length) {
          forecastDateStr = remainingScheduledDates[sessionsNeeded - 1] || syllabus.end_date;
          forecastVarianceDays = remainingScheduledDates.length - sessionsNeeded;
        } else {
          // Walk real calendar days past end_date excluding Fridays, holidays & matching scheduled routine days
          let extraNeeded = sessionsNeeded - remainingScheduledDates.length;
          const cursor = new Date(`${syllabus.end_date}T00:00:00Z`);
          let safety = 0;
          let extraWorkingDays = 0;
          while (extraNeeded > 0 && safety < 2000) {
            cursor.setUTCDate(cursor.getUTCDate() + 1);
            safety++;
            const dStr = cursor.toISOString().slice(0, 10);
            const dayIdx = cursor.getUTCDay();
            if (dayIdx === 5 || holidayDateSet.has(dStr)) continue;
            extraWorkingDays++;
            const dayName = dayMap[dayIdx];
            if (dayName && scheduledDaysOfWeek.has(dayName)) {
              extraNeeded--;
              forecastDateStr = dStr;
            }
          }
          forecastVarianceDays = -Math.max(1, extraWorkingDays);
        }
      } else {
        const measuredVelocity =
          totalTopics > 0
            ? currentPacePerDay > 0
              ? currentPacePerDay
              : requiredPacePerDay
            : currentPagesPerDay > 0
            ? currentPagesPerDay
            : requiredPagesPerDay;
        const sustainablePace = Math.max(0.1, measuredVelocity);
        const daysNeeded = Math.max(1, Math.ceil(itemsToComplete / sustainablePace));

        if (daysNeeded <= remainingWorkingDates.length) {
          forecastDateStr = remainingWorkingDates[daysNeeded - 1] || syllabus.end_date;
          forecastVarianceDays = remainingWorkingDates.length - daysNeeded;
        } else {
          let extraDaysRemaining = daysNeeded - remainingWorkingDates.length;
          const cursor = new Date(`${syllabus.end_date}T00:00:00Z`);
          let safety = 0;
          while (extraDaysRemaining > 0 && safety < 2000) {
            cursor.setUTCDate(cursor.getUTCDate() + 1);
            safety++;
            const dStr = cursor.toISOString().slice(0, 10);
            if (cursor.getUTCDay() === 5 || holidayDateSet.has(dStr)) continue;
            extraDaysRemaining--;
            forecastDateStr = dStr;
          }
          forecastVarianceDays = -(daysNeeded - remainingWorkingDates.length);
        }
      }

      if (forecastVarianceDays >= 0) {
        forecastLabel = `সম্ভাব্য সমাপ্তি: ${forecastDateStr} (নির্ধারিত সময়ের পূর্বে/সময়মতো)`;
      } else {
        forecastLabel = `সম্ভাব্য সমাপ্তি: ${forecastDateStr} (আনুমানিক ${Math.abs(forecastVarianceDays)} কর্মদিবস পিছিয়ে)`;
      }
    }

    return {
      syllabus_id: syllabus.id,
      subject_name: syllabus.subject_name,
      book_name: syllabus.book_name || syllabus.subject_name,
      class_name: syllabus.class_name,
      teacher_name: syllabus.teacher_name || "অনির্ধারিত",
      // Page metrics
      total_pages: totalPages,
      start_page: startPage,
      end_page: endPage,
      current_page: currentPage,
      completed_pages: completedPages,
      remaining_pages: remainingPages,
      pages_progress_percentage: pagesProgressPercentage,
      required_pages_per_day: requiredPagesPerDay,
      current_pages_per_day: currentPagesPerDay,
      target_pages_label: targetPagesLabel,
      target_weekly_pages_label: targetWeeklyPagesLabel,
      // Topic metrics
      total_topics: totalTopics,
      completed_topics: completedTopics,
      in_progress_topics: inProgressTopics,
      unstarted_topics: unstartedTopics,
      remaining_topics: remainingTopics,
      actual_progress_percentage: actualProgressPercentage,
      expected_progress_percentage: expectedProgressPercentage,
      // Calendar & working days
      total_calendar_days: workingDays.total_calendar_days,
      fridays_count: workingDays.fridays_count,
      holidays_count: workingDays.holidays_count,
      total_working_days: workingDays.total_working_days,
      elapsed_working_days: workingDays.elapsed_working_days,
      remaining_working_days: workingDays.remaining_working_days,
      weekly_routine_periods: weeklyRoutinePeriods,
      remaining_scheduled_classes: remainingScheduledClasses,
      current_pace_per_day: currentPacePerDay,
      required_pace_per_day: requiredPacePerDay,
      current_pace_per_class: currentPacePerClass,
      required_pace_per_class: requiredPacePerClass,
      status,
      status_label: statusLabel,
      status_description: statusDesc,
      today_target_label: todayTargetLabel,
      weekly_target_label: weeklyTargetLabel,
      catch_up_target_label: catchUpTargetLabel,
      forecast_completion_date: forecastDateStr,
      forecast_variance_days: forecastVarianceDays,
      forecast_label: forecastLabel,
      total_revisions_done: totalRevisionsDone,
      revision_due_count: revisionDueTopics.length,
      revision_due_topics: revisionDueTopics,
    };
  }
}

/**
 * Generates default rich Qawmi syllabuses for common madrasa subjects
 * if none exist yet.
 */
export function getDefaultSyllabuses(
  madrasaId: string,
  classes: any[],
  subjects: any[],
  teachers: any[],
  sessionId?: string,
  academicYear?: string
): Syllabus[] {
  const now = new Date().toISOString();
  const today = new Date();
  const startStr = "2026-04-15";
  const endStr = "2027-04-05";

  // Template chapters & topics
  const nahwChapters: SyllabusChapter[] = [
    {
      id: `ch_${Date.now()}_nahw_1`,
      name: "اسم (Noun & Categories)",
      order: 1,
      topics: [
        {
          id: `top_${Date.now()}_1`,
          name: "اسم کی تعریف اور علامات",
          estimated_periods: 3,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
        {
          id: `top_${Date.now()}_2`,
          name: "اسم کی اقسام (معرب اور مبنی)",
          estimated_periods: 4,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
        {
          id: `top_${Date.now()}_3`,
          name: "مرفوعات (فاعل، مفعول ما لم يسم فاعله)",
          estimated_periods: 5,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
        {
          id: `top_${Date.now()}_4`,
          name: "مبتدا اور خبر کے احکام",
          estimated_periods: 4,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
      ],
    },
    {
      id: `ch_${Date.now()}_nahw_2`,
      name: "منصوبات (Accusatives)",
      order: 2,
      topics: [
        {
          id: `top_${Date.now()}_5`,
          name: "مفعول به اور مفعول مطلق",
          estimated_periods: 4,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
        {
          id: `top_${Date.now()}_6`,
          name: "مفعول فيه اور مفعول معه",
          estimated_periods: 3,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
        {
          id: `top_${Date.now()}_7`,
          name: "حال اور تمييز کے قواعد",
          estimated_periods: 4,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
      ],
    },
    {
      id: `ch_${Date.now()}_nahw_3`,
      name: "مجرورات اور توابع",
      order: 3,
      topics: [
        {
          id: `top_${Date.now()}_8`,
          name: "حروف جاره اور اضافت",
          estimated_periods: 4,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
        {
          id: `top_${Date.now()}_9`,
          name: "توابع (صفت، عطف، تاکید، بدل)",
          estimated_periods: 5,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
      ],
    },
  ];

  const sarfChapters: SyllabusChapter[] = [
    {
      id: `ch_${Date.now()}_sarf_1`,
      name: "ثلاثي مجرد (Trilateral Verbs)",
      order: 1,
      topics: [
        {
          id: `top_${Date.now()}_10`,
          name: "باب نصر ينصر (صیغوں کی گردان)",
          estimated_periods: 4,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
        {
          id: `top_${Date.now()}_11`,
          name: "باب ضرب يضرب اور سمع يسمع",
          estimated_periods: 4,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
        {
          id: `top_${Date.now()}_12`,
          name: "باب فتح يفتح اور كرم يكرم",
          estimated_periods: 4,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
      ],
    },
    {
      id: `ch_${Date.now()}_sarf_2`,
      name: "ثلاثي مزيد فيه (Derived Verbs)",
      order: 2,
      topics: [
        {
          id: `top_${Date.now()}_13`,
          name: "باب افعال اور تفعيل",
          estimated_periods: 4,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
        {
          id: `top_${Date.now()}_14`,
          name: "باب مفاعلة اور تفعل",
          estimated_periods: 4,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
        {
          id: `top_${Date.now()}_15`,
          name: "باب استفعال کے خواص",
          estimated_periods: 3,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
      ],
    },
  ];

  const quranChapters: SyllabusChapter[] = [
    {
      id: `ch_${Date.now()}_quran_1`,
      name: "হরফ ও মাখরাজ পরিচিতি",
      order: 1,
      topics: [
        {
          id: `top_${Date.now()}_16`,
          name: "২৯টি হরফের মাখরাজ ও বিশুদ্ধ উচ্চারণ",
          estimated_periods: 5,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
        {
          id: `top_${Date.now()}_17`,
          name: "হারাকাত ও তানবীন পড়ার নিয়ম",
          estimated_periods: 4,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
        {
          id: `top_${Date.now()}_18`,
          name: "মাদের হরফ ও গুন্নাহর বিবরণ",
          estimated_periods: 4,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
      ],
    },
    {
      id: `ch_${Date.now()}_quran_2`,
      name: "নাজেরা ক্বেরাত ও তাজবীদ প্রয়োগ",
      order: 2,
      topics: [
        {
          id: `top_${Date.now()}_19`,
          name: "আমপারা ৩০তম পারার প্রথম ১০টি সূরা",
          estimated_periods: 6,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
        {
          id: `top_${Date.now()}_20`,
          name: "নুন সাকিন ও তানবীনের ৪টি হুকুম (ইযহার, ইদগাম, ইক্বলাব, ইখফা)",
          estimated_periods: 5,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
        {
          id: `top_${Date.now()}_21`,
          name: "ওয়াকফ ও ইবতিদার মৌলিক নিয়মাবলী",
          estimated_periods: 4,
          progress_percentage: 0,
          status: "NOT_STARTED",
          revision_count: 0,
          revision_history: [],
        },
      ],
    },
  ];

  const firstClass = classes[0] || { id: "class_default_1", name: "নাহবেমীর" };
  const secondClass = classes[1] || { id: "class_default_2", name: "মীযান" };
  const thirdClass = classes[2] || { id: "class_default_3", name: "নাজেরা" };

  const defaultTeacher = teachers[0] || { id: "teacher_default", first_name: "আবু আয়মান", last_name: "আব্দুল্লাহ" };
  const teacherName = `${defaultTeacher.first_name || ""} ${defaultTeacher.last_name || ""}`.trim() || "মাওলানা আবু আয়মান আব্দুল্লাহ";

  const firstSub = subjects.find((s) => s.name?.includes("নাহব") || s.name?.includes("ক্বায়েদা")) || { id: "sub_1", name: "ইলমুন নাহব (হেদায়াতুন্নাহব)" };
  const secondSub = subjects.find((s) => s.name?.includes("সরফ") || s.name?.includes("আমপারা")) || { id: "sub_2", name: "ইলমুস সারফ (মীযানুন্নাহব)" };
  const thirdSub = subjects.find((s) => s.name?.includes("কুরআন") || s.name?.includes("নাজেরা")) || { id: "sub_3", name: "তাজবীদুল কুরআন (নাজেরা)" };

  return [
    {
      id: `syl_${Date.now()}_1`,
      madrasa_id: madrasaId,
      class_id: firstClass.id,
      class_name: firstClass.name,
      subject_id: firstSub.id,
      subject_name: firstSub.name,
      teacher_id: defaultTeacher.id,
      teacher_name: teacherName,
      session_id: sessionId || "session_1447_48",
      academic_year: academicYear || "১৪৪৭-৪৮ হিজরি (২০২৬-২৭)",
      start_date: startStr,
      end_date: endStr,
      chapters: nahwChapters,
      revision_interval_days: 7,
      status: "ACTIVE",
      created_at: now,
      updated_at: now,
    },
    {
      id: `syl_${Date.now()}_2`,
      madrasa_id: madrasaId,
      class_id: secondClass.id,
      class_name: secondClass.name,
      subject_id: secondSub.id,
      subject_name: secondSub.name,
      teacher_id: defaultTeacher.id,
      teacher_name: teacherName,
      session_id: sessionId || "session_1447_48",
      academic_year: academicYear || "১৪৪৭-৪৮ হিজরি (২০২৬-২৭)",
      start_date: startStr,
      end_date: endStr,
      chapters: sarfChapters,
      revision_interval_days: 7,
      status: "ACTIVE",
      created_at: now,
      updated_at: now,
    },
    {
      id: `syl_${Date.now()}_3`,
      madrasa_id: madrasaId,
      class_id: thirdClass.id,
      class_name: thirdClass.name,
      subject_id: thirdSub.id,
      subject_name: thirdSub.name,
      teacher_id: defaultTeacher.id,
      teacher_name: teacherName,
      session_id: sessionId || "session_1447_48",
      academic_year: academicYear || "১৪৪৭-৪৮ হিজরি (২০২৬-২৭)",
      start_date: startStr,
      end_date: endStr,
      chapters: quranChapters,
      revision_interval_days: 7,
      status: "ACTIVE",
      created_at: now,
      updated_at: now,
    },
  ];
}

/**
 * -------------------------------------------------------------
 * 4. KITAB <-> SYLLABUS TWO-WAY BRIDGE HELPERS (FOLLOWUP112)
 * -------------------------------------------------------------
 * Pure deterministic helpers shared by both Kitab entry paths
 * (teacher-portal save-kitab & dashboard kitab actions) and
 * the syllabus daily-class recording engine.
 */

export const KITAB_SYLLABUS_ALREADY_RECORDED_NOTICE_BN =
  "আজকের পাঠ সিলেবাস ডায়েরিতে ইতিমধ্যে রেকর্ড করা আছে।";

export const KITAB_NO_ACTIVE_SYLLABUS_NOTICE_BN =
  "এই কিতাবের কোনো সক্রিয় সিলেবাস নেই, তাই অগ্রগতিতে যোগ হয়নি।";

export const ASSIGNMENTS_ROLE_SUBTITLE_BN =
  "কী পড়তে হবে — পরিকল্পনা ও কাজ দেওয়ার জায়গা।";

export const KITAB_ROLE_SUBTITLE_BN =
  "কে কতটুকু পড়ল — দৈনিক পাঠের খাতা। এখানে entry দিলে সিলেবাসের অগ্রগতিও আপডেট হয়।";

export const ASSIGNMENT_AUTOSYNC_LABEL_BN =
  "সিলেবাসে অটো-সিঙ্ক (পাঠ সম্পন্ন ধরে অগ্রগতি আপডেট হবে)";

export function normalizeKitabBookTitle(value?: string | null): string {
  if (!value) return "";
  return String(value)
    .normalize("NFC")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function parseKitabPageNumber(raw?: string | number | null): number | null {
  if (raw === null || raw === undefined) return null;
  const ascii = banglaToEnglishDigits(String(raw)).trim();
  if (!ascii) return null;
  const match = ascii.match(/\d+/);
  if (!match) return null;
  const parsed = parseInt(match[0], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function parseKitabPageRange(
  pageFromRaw?: string | number | null,
  pageToRaw?: string | number | null
): { from: number; to: number } | null {
  const rawFromStr = pageFromRaw !== null && pageFromRaw !== undefined ? banglaToEnglishDigits(String(pageFromRaw)).trim() : "";
  const rawToStr = pageToRaw !== null && pageToRaw !== undefined ? banglaToEnglishDigits(String(pageToRaw)).trim() : "";

  if (rawFromStr && !rawToStr && /[-–—]/.test(rawFromStr)) {
    const parts = rawFromStr.split(/[-–—]/).map((p) => p.trim());
    const p1 = parseKitabPageNumber(parts[0]);
    const p2 = parseKitabPageNumber(parts[1]);
    if (p1 !== null && p2 !== null) {
      return p1 <= p2 ? { from: p1, to: p2 } : { from: p2, to: p1 };
    }
    if (p1 !== null) return { from: p1, to: p1 };
    if (p2 !== null) return { from: p2, to: p2 };
    return null;
  }

  const fromNum = parseKitabPageNumber(rawFromStr);
  const toNum = parseKitabPageNumber(rawToStr);

  if (fromNum !== null && toNum !== null) {
    return fromNum <= toNum ? { from: fromNum, to: toNum } : { from: toNum, to: fromNum };
  }
  if (fromNum !== null) return { from: fromNum, to: fromNum };
  if (toNum !== null) return { from: toNum, to: toNum };
  return null;
}

export function buildKitabSyllabusSessionKey(
  madrasaId: string,
  classId: string,
  syllabusId: string,
  date: string
): string {
  return `${madrasaId}::${classId}::${syllabusId}::${date}`;
}

export function findActiveSyllabusForKitab(
  syllabuses: Syllabus[],
  classId: string,
  kitabName: string
): Syllabus | null {
  if (!classId || !kitabName || !Array.isArray(syllabuses)) return null;
  const normalizedTarget = normalizeKitabBookTitle(kitabName);
  if (!normalizedTarget) return null;

  const classActive = syllabuses.filter(
    (s) => s && s.status === "ACTIVE" && s.class_id === classId
  );
  if (classActive.length === 0) return null;

  // Pass 1: exact normalized match against book_name or subject_name
  const exact = classActive.find((s) => {
    const book = normalizeKitabBookTitle(s.book_name);
    const subj = normalizeKitabBookTitle(s.subject_name);
    return (book && book === normalizedTarget) || (subj && subj === normalizedTarget);
  });
  if (exact) return exact;

  // Pass 2: match parenthesized book title inside subject_name (e.g. "ইলমুন নাহব (হেদায়াতুন্নাহব)")
  const parenMatch = classActive.find((s) => {
    const rawSub = String(s.subject_name || "");
    const m = rawSub.match(/\(([^)]+)\)/);
    if (!m) return false;
    return normalizeKitabBookTitle(m[1]) === normalizedTarget;
  });
  return parenMatch || null;
}

export function doesDailyRecordMatchSyllabus(
  record: DailyClassRecord,
  syllabus: Syllabus,
  madrasaId: string
): boolean {
  if (!record || !syllabus) return false;
  if (record.class_id !== syllabus.class_id) return false;
  if (record.syllabus_id && record.syllabus_id === syllabus.id) return true;
  if (
    record.kitab_session_key &&
    record.kitab_session_key ===
      buildKitabSyllabusSessionKey(madrasaId, syllabus.class_id, syllabus.id, record.date)
  ) {
    return true;
  }
  if (record.subject_id && syllabus.subject_id && record.subject_id === syllabus.subject_id) {
    return true;
  }
  const recSub = normalizeKitabBookTitle(record.subject_name);
  if (!recSub) return false;
  const sylBook = normalizeKitabBookTitle(syllabus.book_name);
  const sylSub = normalizeKitabBookTitle(syllabus.subject_name);
  return (Boolean(sylBook) && recSub === sylBook) || (Boolean(sylSub) && recSub === sylSub);
}

export function findMatchingDailyRecordForKitabSession(
  dailyClasses: DailyClassRecord[],
  params: {
    madrasaId: string;
    classId: string;
    syllabus: Syllabus;
    date: string;
  }
): {
  existingManualRecord: DailyClassRecord | null;
  existingKitabRecord: DailyClassRecord | null;
} {
  const { madrasaId, classId, syllabus, date } = params;
  const matching = (dailyClasses || []).filter(
    (d) =>
      d &&
      d.date === date &&
      d.class_id === classId &&
      doesDailyRecordMatchSyllabus(d, syllabus, madrasaId)
  );

  const existingManualRecord = matching.find((d) => d.source !== "kitab") || null;
  const existingKitabRecord = matching.find((d) => d.source === "kitab") || null;
  return { existingManualRecord, existingKitabRecord };
}

/**
 * Derives the class-session common page range from per-student kitab entries.
 * Uses statistical mode so individual student page variations stay strictly in
 * kitab_logs and do not distort class-level syllabus progress.
 */
export function deriveCommonSessionPageRange(
  entries: Array<{ page_from?: string | null; page_to?: string | null }>
): { page_from?: string; page_to?: string; from?: number; to?: number } {
  const counts = new Map<
    string,
    { count: number; from: number; to: number; firstIndex: number }
  >();

  entries.forEach((entry, idx) => {
    const parsed = parseKitabPageRange(entry?.page_from, entry?.page_to);
    if (!parsed) return;
    const key = `${parsed.from}-${parsed.to}`;
    const existing = counts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(key, { count: 1, from: parsed.from, to: parsed.to, firstIndex: idx });
    }
  });

  if (counts.size > 0) {
    const ranked = Array.from(counts.values()).sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      const aSpan = a.to > a.from ? 1 : 0;
      const bSpan = b.to > b.from ? 1 : 0;
      if (bSpan !== aSpan) return bSpan - aSpan;
      return a.firstIndex - b.firstIndex;
    });
    const best = ranked[0];
    return {
      page_from: String(best.from),
      page_to: String(best.to),
      from: best.from,
      to: best.to,
    };
  }

  // Fallback for non-numeric page/chapter strings
  const rawCounts = new Map<
    string,
    { count: number; page_from?: string; page_to?: string; firstIndex: number }
  >();
  entries.forEach((entry, idx) => {
    const pf = String(entry?.page_from || "").trim();
    const pt = String(entry?.page_to || "").trim();
    if (!pf && !pt) return;
    const key = `${pf}::${pt}`;
    const existing = rawCounts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      rawCounts.set(key, {
        count: 1,
        page_from: pf || undefined,
        page_to: pt || undefined,
        firstIndex: idx,
      });
    }
  });

  if (rawCounts.size === 0) return {};
  const bestRaw = Array.from(rawCounts.values()).sort((a, b) =>
    b.count !== a.count ? b.count - a.count : a.firstIndex - b.firstIndex
  )[0];
  return { page_from: bestRaw.page_from, page_to: bestRaw.page_to };
}

/**
 * Picks the common class-level lesson note (mode across student entries) so
 * single-student remarks do not leak into the class syllabus diary when a class
 * has multiple student entries with distinct notes.
 */
export function deriveCommonSessionNote(
  entries: Array<{ notes?: string | null }>
): string | undefined {
  const counts = new Map<string, { count: number; raw: string; firstIndex: number }>();
  entries.forEach((entry, idx) => {
    const trimmed = String(entry?.notes || "").trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    const existing = counts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(key, { count: 1, raw: trimmed, firstIndex: idx });
    }
  });

  if (counts.size === 0) return undefined;
  const ranked = Array.from(counts.values()).sort((a, b) =>
    b.count !== a.count ? b.count - a.count : a.firstIndex - b.firstIndex
  );
  // If multiple entries exist and every note is unique (1 each), treat as student-specific remarks
  if (entries.length > 1 && ranked[0].count === 1) return undefined;
  return ranked[0].raw;
}

function getExplicitTopicPageRange(topic: SyllabusTopic): { from: number; to: number } | null {
  if (
    typeof topic.start_page === "number" &&
    Number.isFinite(topic.start_page) &&
    topic.start_page > 0
  ) {
    const start = topic.start_page;
    const end =
      typeof topic.end_page === "number" && Number.isFinite(topic.end_page) && topic.end_page >= start
        ? topic.end_page
        : start;
    return { from: start, to: end };
  }
  if (topic.code) {
    const asciiCode = banglaToEnglishDigits(String(topic.code)).trim();
    const m = asciiCode.match(/^(?:p\.?\s*)?(\d+)\s*[-–—]\s*(\d+)$/i);
    if (m) {
      const a = parseInt(m[1], 10);
      const b = parseInt(m[2], 10);
      if (a > 0 && b > 0) {
        return a <= b ? { from: a, to: b } : { from: b, to: a };
      }
    }
  }
  return null;
}

/**
 * Resolves which syllabus topics fall within a Kitab session's page range.
 * - If topics define explicit page bounds (start_page/end_page or page-range code),
 *   uses those exact bounds.
 * - Otherwise partitions [start_page, end_page] evenly across ordered syllabus topics.
 */
export function resolveTopicsCoveredByPageRange(
  syllabus: Syllabus,
  pageFromRaw?: string | number | null,
  pageToRaw?: string | number | null
): {
  topicIds: string[];
  topicNames: string[];
  parsedRange: { from: number; to: number } | null;
} {
  const parsedRange = parseKitabPageRange(pageFromRaw, pageToRaw);
  const allTopics: SyllabusTopic[] = [];
  for (const ch of syllabus.chapters || []) {
    for (const topic of ch.topics || []) {
      allTopics.push(topic);
    }
  }

  if (!parsedRange || allTopics.length === 0) {
    return { topicIds: [], topicNames: [], parsedRange };
  }

  const { from, to } = parsedRange;
  const explicitRanges = allTopics.map((t) => getExplicitTopicPageRange(t));
  const hasAnyExplicit = explicitRanges.some((r) => r !== null);

  const covered: SyllabusTopic[] = [];

  if (hasAnyExplicit) {
    allTopics.forEach((topic, idx) => {
      const r = explicitRanges[idx];
      if (r && r.from <= to && r.to >= from) {
        covered.push(topic);
      }
    });
  } else {
    const startPage = syllabus.start_page && syllabus.start_page > 0 ? syllabus.start_page : 1;
    const endPage =
      syllabus.end_page && syllabus.end_page >= startPage
        ? syllabus.end_page
        : syllabus.total_pages && syllabus.total_pages >= startPage
        ? syllabus.total_pages
        : Math.max(startPage, allTopics.length * 10);

    if (to >= startPage && from <= endPage) {
      const span = Math.max(1, endPage - startPage + 1);
      const count = allTopics.length;

      allTopics.forEach((topic, idx) => {
        const sliceStart = startPage + Math.floor((idx * span) / count);
        const sliceEnd =
          idx === count - 1
            ? endPage
            : Math.max(sliceStart, startPage + Math.floor(((idx + 1) * span) / count) - 1);

        if (sliceStart <= to && sliceEnd >= from) {
          covered.push(topic);
        }
      });
    }
  }

  return {
    topicIds: covered.map((t) => t.id),
    topicNames: covered.map((t) => t.name),
    parsedRange,
  };
}

/**
 * Reconciles a syllabus's topic completion & current_page pointer after a linked
 * Kitab daily record is edited down (fewer pages/topics) or deleted.
 * Only touches topics listed in `affectedTopicIds` so unrelated/manual progress
 * is never disturbed.
 */
export function reconcileSyllabusProgressAfterRecordChange(
  syllabus: Syllabus,
  remainingRecordsForSyllabus: DailyClassRecord[],
  affectedTopicIds: string[],
  options?: { recomputeCurrentPage?: boolean }
): void {
  const activeRecords = (remainingRecordsForSyllabus || []).filter(
    (r) => r && r.class_type !== "NO_ACADEMIC_CLASS"
  );

  if (affectedTopicIds.length > 0) {
    const affectedSet = new Set(affectedTopicIds);
    for (const ch of syllabus.chapters || []) {
      for (const topic of ch.topics || []) {
        if (!affectedSet.has(topic.id)) continue;

        let maxProgress = 0;
        let earliestCompletion: DailyClassRecord | null = null;

        for (const rec of activeRecords) {
          if (!rec.new_topic_ids?.includes(topic.id)) continue;
          const pct =
            rec.new_topic_progress && rec.new_topic_progress[topic.id] !== undefined
              ? rec.new_topic_progress[topic.id]
              : 100;
          if (pct > maxProgress) {
            maxProgress = pct;
          }
          if (pct >= 100) {
            if (!earliestCompletion || rec.date < earliestCompletion.date) {
              earliestCompletion = rec;
            }
          }
        }

        if (maxProgress >= 100) {
          topic.progress_percentage = 100;
          topic.status = "COMPLETED";
          if (earliestCompletion) {
            topic.initial_completed_date = earliestCompletion.date;
            topic.initial_completed_by_teacher_id = earliestCompletion.teacher_id;
            topic.initial_completed_by_teacher_name = earliestCompletion.teacher_name;
          }
        } else if (maxProgress > 0) {
          topic.progress_percentage = maxProgress;
          topic.status = "IN_PROGRESS";
          delete topic.initial_completed_date;
          delete topic.initial_completed_by_teacher_id;
          delete topic.initial_completed_by_teacher_name;
        } else {
          topic.progress_percentage = 0;
          topic.status = "NOT_STARTED";
          delete topic.initial_completed_date;
          delete topic.initial_completed_by_teacher_id;
          delete topic.initial_completed_by_teacher_name;
        }
      }
    }
  }

  if (options?.recomputeCurrentPage) {
    let maxPageTo = 0;
    for (const rec of activeRecords) {
      const parsed = parseKitabPageRange(rec.page_from, rec.page_to);
      if (parsed && parsed.to > maxPageTo) {
        maxPageTo = parsed.to;
      }
    }
    const startPage = syllabus.start_page && syllabus.start_page > 0 ? syllabus.start_page : 1;
    if (maxPageTo > 0) {
      const maxPagePointer = (syllabus.end_page || syllabus.total_pages || maxPageTo) + 1;
      syllabus.current_page = Math.min(maxPagePointer, Math.max(startPage, maxPageTo + 1));
    } else {
      syllabus.current_page = startPage;
    }
  }
}

