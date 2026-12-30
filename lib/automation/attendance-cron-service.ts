import { createAdminClient } from "@/lib/supabase/admin";
import { isMissingTableError, logAuditEvent } from "@/lib/audit-log";
import { DHAKA_TIME_ZONE, toDhakaDateString } from "@/lib/date-utils";
import {
  getMadrasaMetadata,
  type AcademicHoliday,
} from "@/lib/sessions";

type MadrasaMetadataLike = Partial<Awaited<ReturnType<typeof getMadrasaMetadata>>>;
import { dispatchNotification } from "@/lib/notifications/orchestrator";
import { upsertActiveRows } from "@/lib/soft-delete";
import { toBanglaNumber } from "@/lib/numberToBangla";
import { runTrackedCronJob } from "@/lib/automation/cron-auth";
import { resolveStudentClassName } from "@/lib/attendance-truth";
import { holidayApplies, validDate } from "@/lib/portal/rules";
import { isStudentExcludedFromSessionOps } from "@/lib/admission-session";

import {
  getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting,
} from "@/lib/structured-config";
import { rows } from "@/lib/portal/queries";

export const AUTO_HOLIDAY_WEEKEND_NOTE_BN = "স্বয়ংক্রিয় ছুটি — সাপ্তাহিক ছুটি";

export function formatAutoHolidayNote(holidayTitle?: string | null): string {
  const cleaned = String(holidayTitle || "").trim();
  if (!cleaned) return AUTO_HOLIDAY_WEEKEND_NOTE_BN;
  return `স্বয়ংক্রিয় ছুটি — ${cleaned}`;
}

async function getTargetMadrasaIds(madrasaId?: string | null): Promise<string[]> {
  if (madrasaId) return [madrasaId];
  const admin = await createAdminClient();
  const data = await rows(() => admin.from("madrasas").select("id"));
  return (data || []).map((m: any) => String(m.id)).filter(Boolean);
}

async function isRuleEnabled(madrasaId: string, ruleKey: string): Promise<boolean> {
  try {
    const admin = await createAdminClient();
    const { data, error } = await admin
      .from("automation_rules")
      .select("is_enabled")
      .eq("madrasa_id", madrasaId)
      .eq("rule_key", ruleKey)
      .maybeSingle();

    if (!error) {
      return data?.is_enabled !== false;
    }
    if (isMissingTableError(error)) {
      const fb = await getStructuredMadrasaSetting<any[]>(
        madrasaId,
        "automation",
        "automation_rules",
        true
      );
      if (Array.isArray(fb?.value)) {
        return fb.value.find((r) => r?.rule_key === ruleKey)?.is_enabled !== false;
      }
      return true;
    }
  } catch {
    // default enabled
  }
  return true;
}

export function getDhakaWeekdayName(dateStr: string): string {
  const refDate = new Date(`${dateStr}T12:00:00+06:00`);
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: DHAKA_TIME_ZONE,
      weekday: "long",
    }).format(refDate);
  } catch {
    const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    return days[refDate.getUTCDay()];
  }
}

export interface AutoHolidayStudentRecord {
  id: string;
  class_id?: string | null;
  classes?: any;
}

export interface AutoHolidayAttendanceRow {
  madrasa_id: string;
  student_id: string;
  date: string;
  status: "Leave";
  notes: string;
}

export interface AutoHolidayDateEvaluation {
  isWeekend: boolean;
  weekday: string;
  activeHolidays: AcademicHoliday[];
  hasHolidayOrWeekend: boolean;
}

export function evaluateDateHolidayStatus(
  date: string,
  meta: MadrasaMetadataLike | null | undefined,
): AutoHolidayDateEvaluation {
  const weekday = getDhakaWeekdayName(date);
  const weekendDays: string[] =
    Array.isArray(meta?.weekend_days) && meta.weekend_days.length > 0
      ? meta.weekend_days
      : ["Friday"];
  const isWeekend = weekendDays.includes(weekday);

  const holidays: AcademicHoliday[] = Array.isArray(meta?.academic_holidays)
    ? meta.academic_holidays
    : [];
  const activeHolidays = holidays.filter(
    (h) =>
      h &&
      !h.is_archived &&
      typeof h.start_date === "string" &&
      typeof h.end_date === "string" &&
      date >= h.start_date &&
      date <= h.end_date,
  );

  return {
    isWeekend,
    weekday,
    activeHolidays,
    hasHolidayOrWeekend: isWeekend || activeHolidays.length > 0,
  };
}

export interface ComputeAutoHolidayPlanParams {
  madrasaId: string;
  date: string;
  today?: string;
  meta: MadrasaMetadataLike | null | undefined;
  students: AutoHolidayStudentRecord[];
  classesById?: Map<string, any> | Record<string, any>;
  existingStudentIds?: Iterable<string>;
}

export interface AutoHolidayAttendancePlan {
  date: string;
  today: string;
  isHolidayOrWeekend: boolean;
  isWeekend: boolean;
  activeHolidayTitles: string[];
  rowsToInsert: AutoHolidayAttendanceRow[];
  skippedFutureDate: boolean;
  skippedAlreadyMarkedCount: number;
  skippedSessionExcludedCount: number;
  skippedNonApplicableCount: number;
}

/**
 * Pure decision logic for FOLLOWUP73 auto-holiday student attendance.
 * Never marks future dates (> today), never marks session-excluded students,
 * never overwrites existing attendance marks, and applies per-class holiday scope.
 */
export function computeAutoHolidayAttendancePlan(
  params: ComputeAutoHolidayPlanParams,
): AutoHolidayAttendancePlan {
  const date = String(params.date || "").trim();
  const today = String(params.today || toDhakaDateString()).trim();

  if (!validDate(date) || !validDate(today) || date > today) {
    return {
      date,
      today,
      isHolidayOrWeekend: false,
      isWeekend: false,
      activeHolidayTitles: [],
      rowsToInsert: [],
      skippedFutureDate: validDate(date) && validDate(today) && date > today,
      skippedAlreadyMarkedCount: 0,
      skippedSessionExcludedCount: 0,
      skippedNonApplicableCount: 0,
    };
  }

  const evaluation = evaluateDateHolidayStatus(date, params.meta);
  const activeHolidayTitles = evaluation.activeHolidays
    .map((h) => String(h.title || "").trim())
    .filter(Boolean);

  if (!evaluation.hasHolidayOrWeekend) {
    return {
      date,
      today,
      isHolidayOrWeekend: false,
      isWeekend: false,
      activeHolidayTitles: [],
      rowsToInsert: [],
      skippedFutureDate: false,
      skippedAlreadyMarkedCount: 0,
      skippedSessionExcludedCount: 0,
      skippedNonApplicableCount: 0,
    };
  }

  const existingSet = new Set<string>();
  if (params.existingStudentIds) {
    for (const sid of params.existingStudentIds) {
      if (sid) existingSet.add(String(sid));
    }
  }

  const lookupClass = (classId?: string | null) => {
    if (!classId || !params.classesById) return null;
    if (params.classesById instanceof Map) {
      return params.classesById.get(classId) ?? null;
    }
    return params.classesById[classId] ?? null;
  };

  const rowsToInsert: AutoHolidayAttendanceRow[] = [];
  const plannedStudentIds = new Set<string>();
  let skippedAlreadyMarkedCount = 0;
  let skippedSessionExcludedCount = 0;
  let skippedNonApplicableCount = 0;

  for (const student of params.students || []) {
    const studentId = String(student?.id || "").trim();
    if (!studentId || plannedStudentIds.has(studentId)) continue;

    if (isStudentExcludedFromSessionOps(student, params.meta as any)) {
      skippedSessionExcludedCount++;
      continue;
    }

    let studentClasses: any[] = [];
    if (Array.isArray(student.classes)) {
      studentClasses = student.classes.filter(Boolean);
    } else if (student.classes) {
      studentClasses = [student.classes];
    } else if (student.class_id) {
      const resolved = lookupClass(student.class_id);
      if (resolved) studentClasses = [resolved];
    }

    const matchedHoliday = evaluation.activeHolidays.find((h) =>
      holidayApplies(h, studentClasses),
    );

    if (!matchedHoliday && !evaluation.isWeekend) {
      skippedNonApplicableCount++;
      continue;
    }

    if (existingSet.has(studentId)) {
      skippedAlreadyMarkedCount++;
      continue;
    }

    plannedStudentIds.add(studentId);
    rowsToInsert.push({
      madrasa_id: params.madrasaId,
      student_id: studentId,
      date,
      status: "Leave",
      notes: matchedHoliday
        ? formatAutoHolidayNote(matchedHoliday.title)
        : AUTO_HOLIDAY_WEEKEND_NOTE_BN,
    });
  }

  return {
    date,
    today,
    isHolidayOrWeekend: true,
    isWeekend: evaluation.isWeekend,
    activeHolidayTitles,
    rowsToInsert,
    skippedFutureDate: false,
    skippedAlreadyMarkedCount,
    skippedSessionExcludedCount,
    skippedNonApplicableCount,
  };
}

function enumerateIsoDatesInclusive(
  startDate: string,
  endDate: string,
  maxDays = 90,
): string[] {
  if (!validDate(startDate) || !validDate(endDate) || startDate > endDate) {
    return [];
  }
  const dates: string[] = [];
  const startUtc = new Date(`${startDate}T00:00:00Z`);
  const endUtc = new Date(`${endDate}T00:00:00Z`);
  for (
    let cur = startUtc.getTime(), guard = 0;
    cur <= endUtc.getTime() && guard < maxDays;
    cur += 86_400_000, guard++
  ) {
    dates.push(new Date(cur).toISOString().slice(0, 10));
  }
  return dates;
}

export interface AutoMarkHolidayAttendanceResult {
  ok: boolean;
  madrasaId: string;
  date: string;
  isHolidayOrWeekend: boolean;
  isWeekend: boolean;
  activeHolidayTitles: string[];
  insertedCount: number;
  plannedCount: number;
  skippedFutureDate: boolean;
  skippedAlreadyMarkedCount: number;
  skippedSessionExcludedCount: number;
  skippedNonApplicableCount: number;
  error?: string;
}

/**
 * Single reusable, idempotent routine that settles student attendance as "Leave"
 * for one tenant + one Dhaka date (strictly <= today) when that date is a weekend
 * or covered by a non-archived academic holiday applicable to each student's class.
 */
export async function autoMarkHolidayAttendanceForDate(opts: {
  madrasaId: string;
  date?: string;
  today?: string;
  meta?: MadrasaMetadataLike | null;
  trigger?: "cron" | "lazy" | "holiday_sync" | "manual";
  actorId?: string | null;
  classIds?: string[];
}): Promise<AutoMarkHolidayAttendanceResult> {
  const madrasaId = String(opts.madrasaId || "").trim();
  const today = String(opts.today || toDhakaDateString()).trim();
  const date = String(opts.date || today).trim();
  const trigger = opts.trigger || "lazy";
  const scopedClassIds = Array.isArray(opts.classIds)
    ? Array.from(new Set(opts.classIds.map((c) => String(c || "").trim()).filter(Boolean)))
    : null;

  if (
    !madrasaId ||
    !validDate(date) ||
    !validDate(today) ||
    date > today ||
    (scopedClassIds !== null && scopedClassIds.length === 0)
  ) {
    return {
      ok: true,
      madrasaId,
      date,
      isHolidayOrWeekend: false,
      isWeekend: false,
      activeHolidayTitles: [],
      insertedCount: 0,
      plannedCount: 0,
      skippedFutureDate: validDate(date) && validDate(today) && date > today,
      skippedAlreadyMarkedCount: 0,
      skippedSessionExcludedCount: 0,
      skippedNonApplicableCount: 0,
    };
  }

  try {
    const meta = opts.meta ?? (await getMadrasaMetadata(madrasaId, true));
    const quickEval = evaluateDateHolidayStatus(date, meta);
    if (!quickEval.hasHolidayOrWeekend) {
      return {
        ok: true,
        madrasaId,
        date,
        isHolidayOrWeekend: false,
        isWeekend: false,
        activeHolidayTitles: [],
        insertedCount: 0,
        plannedCount: 0,
        skippedFutureDate: false,
        skippedAlreadyMarkedCount: 0,
        skippedSessionExcludedCount: 0,
        skippedNonApplicableCount: 0,
      };
    }

    const admin = await createAdminClient();
    const studentsQuery = (() => {
      const q = admin
        .from("students")
        .select("id, class_id, classes(*)")
        .eq("madrasa_id", madrasaId);
      return scopedClassIds && scopedClassIds.length > 0
        ? q.in("class_id", scopedClassIds)
        : q;
    })();
    const [studentsRes, existingAttRes] = await Promise.all([
      studentsQuery,
      admin
        .from("attendance")
        .select("student_id")
        .eq("madrasa_id", madrasaId)
        .eq("date", date),
    ]);

    if (studentsRes.error) {
      return {
        ok: false,
        madrasaId,
        date,
        isHolidayOrWeekend: true,
        isWeekend: quickEval.isWeekend,
        activeHolidayTitles: quickEval.activeHolidays
          .map((h) => h.title)
          .filter(Boolean),
        insertedCount: 0,
        plannedCount: 0,
        skippedFutureDate: false,
        skippedAlreadyMarkedCount: 0,
        skippedSessionExcludedCount: 0,
        skippedNonApplicableCount: 0,
        error: studentsRes.error.message,
      };
    }

    if (existingAttRes.error) {
      return {
        ok: false,
        madrasaId,
        date,
        isHolidayOrWeekend: true,
        isWeekend: quickEval.isWeekend,
        activeHolidayTitles: quickEval.activeHolidays
          .map((h) => h.title)
          .filter(Boolean),
        insertedCount: 0,
        plannedCount: 0,
        skippedFutureDate: false,
        skippedAlreadyMarkedCount: 0,
        skippedSessionExcludedCount: 0,
        skippedNonApplicableCount: 0,
        error: existingAttRes.error.message,
      };
    }

    const existingStudentIds = new Set<string>(
      (existingAttRes.data || [])
        .map((r: any) => String(r.student_id || ""))
        .filter(Boolean),
    );

    const plan = computeAutoHolidayAttendancePlan({
      madrasaId,
      date,
      today,
      meta,
      students: (studentsRes.data || []) as AutoHolidayStudentRecord[],
      existingStudentIds,
    });

    let insertedCount = 0;
    for (let i = 0; i < plan.rowsToInsert.length; i += 250) {
      const chunk = plan.rowsToInsert.slice(i, i + 250);
      const { data: insertedRows, error: upsertErr } = await upsertActiveRows(
        admin,
        "attendance",
        chunk,
        {
          onConflict: "student_id, date",
          conflictColumns: ["student_id", "date"],
          madrasaId,
          ignoreDuplicates: true,
          select: "id",
        },
      );

      if (upsertErr) {
        return {
          ok: false,
          madrasaId,
          date,
          isHolidayOrWeekend: plan.isHolidayOrWeekend,
          isWeekend: plan.isWeekend,
          activeHolidayTitles: plan.activeHolidayTitles,
          insertedCount,
          plannedCount: plan.rowsToInsert.length,
          skippedFutureDate: false,
          skippedAlreadyMarkedCount: plan.skippedAlreadyMarkedCount,
          skippedSessionExcludedCount: plan.skippedSessionExcludedCount,
          skippedNonApplicableCount: plan.skippedNonApplicableCount,
          error: upsertErr.message,
        };
      }
      insertedCount += Array.isArray(insertedRows) ? insertedRows.length : 0;
    }

    if (insertedCount > 0) {
      const reasonLabel =
        plan.activeHolidayTitles.length > 0
          ? plan.activeHolidayTitles.join(", ")
          : "সাপ্তাহিক ছুটি";
      await logAuditEvent({
        madrasaId,
        actorId: opts.actorId ?? null,
        module: "attendance",
        action: "AUTO_HOLIDAY_ATTENDANCE_MARKED",
        entityType: "attendance",
        entityId: date,
        entityLabel: `স্বয়ংক্রিয় ছুটির হাজিরা (${date})`,
        summary: `${date} তারিখে (${reasonLabel}) ${toBanglaNumber(insertedCount)} জন শিক্ষার্থীর হাজিরা স্বয়ংক্রিয়ভাবে 'ছুটি (Leave)' হিসেবে সংরক্ষণ করা হয়েছে`,
        newValue: {
          madrasaId,
          date,
          insertedCount,
          trigger,
          isWeekend: plan.isWeekend,
          holidayTitles: plan.activeHolidayTitles,
          skippedAlreadyMarkedCount: plan.skippedAlreadyMarkedCount,
          skippedSessionExcludedCount: plan.skippedSessionExcludedCount,
          skippedNonApplicableCount: plan.skippedNonApplicableCount,
        },
      }).catch(() => {});
    }

    return {
      ok: true,
      madrasaId,
      date,
      isHolidayOrWeekend: plan.isHolidayOrWeekend,
      isWeekend: plan.isWeekend,
      activeHolidayTitles: plan.activeHolidayTitles,
      insertedCount,
      plannedCount: plan.rowsToInsert.length,
      skippedFutureDate: false,
      skippedAlreadyMarkedCount: plan.skippedAlreadyMarkedCount,
      skippedSessionExcludedCount: plan.skippedSessionExcludedCount,
      skippedNonApplicableCount: plan.skippedNonApplicableCount,
    };
  } catch (err: any) {
    console.warn("autoMarkHolidayAttendanceForDate warning:", err);
    return {
      ok: false,
      madrasaId,
      date,
      isHolidayOrWeekend: false,
      isWeekend: false,
      activeHolidayTitles: [],
      insertedCount: 0,
      plannedCount: 0,
      skippedFutureDate: false,
      skippedAlreadyMarkedCount: 0,
      skippedSessionExcludedCount: 0,
      skippedNonApplicableCount: 0,
      error: err?.message || "Auto-holiday attendance failed",
    };
  }
}

/**
 * Lazy-backfills any holiday or weekend dates (<= today) within [startDate, endDate]
 * for a single tenant, loading madrasa metadata once for the whole range.
 */
export async function ensureAutoHolidayAttendanceForRange(opts: {
  madrasaId: string;
  startDate: string;
  endDate: string;
  today?: string;
  meta?: MadrasaMetadataLike | null;
  trigger?: "cron" | "lazy" | "holiday_sync" | "manual";
  actorId?: string | null;
  classIds?: string[];
}): Promise<{
  totalInserted: number;
  holidayDatesChecked: number;
  results: AutoMarkHolidayAttendanceResult[];
}> {
  const madrasaId = String(opts.madrasaId || "").trim();
  const today = String(opts.today || toDhakaDateString()).trim();
  if (
    !madrasaId ||
    !validDate(opts.startDate) ||
    !validDate(opts.endDate) ||
    (Array.isArray(opts.classIds) && opts.classIds.length === 0)
  ) {
    return { totalInserted: 0, holidayDatesChecked: 0, results: [] };
  }

  const effectiveEnd = opts.endDate > today ? today : opts.endDate;
  if (opts.startDate > effectiveEnd) {
    return { totalInserted: 0, holidayDatesChecked: 0, results: [] };
  }

  const meta = opts.meta ?? (await getMadrasaMetadata(madrasaId, true));
  const allDates = enumerateIsoDatesInclusive(opts.startDate, effectiveEnd, 90);
  const holidayDates = allDates.filter(
    (d) => evaluateDateHolidayStatus(d, meta).hasHolidayOrWeekend,
  );

  let totalInserted = 0;
  const results: AutoMarkHolidayAttendanceResult[] = [];
  for (const d of holidayDates) {
    const res = await autoMarkHolidayAttendanceForDate({
      madrasaId,
      date: d,
      today,
      meta,
      trigger: opts.trigger || "lazy",
      actorId: opts.actorId ?? null,
      ...(Array.isArray(opts.classIds) ? { classIds: opts.classIds } : {}),
    });
    totalInserted += res.insertedCount;
    results.push(res);
  }

  return {
    totalInserted,
    holidayDatesChecked: holidayDates.length,
    results,
  };
}

/**
 * Daily scheduler job: auto-marks today's student attendance as "Leave" for every
 * tenant where today (Asia/Dhaka) is a weekend or covered by a non-archived holiday.
 */
export async function runAutoHolidayAttendanceCron(opts: {
  madrasaId?: string | null;
  date?: string;
  triggerSource?: "cron" | "manual" | "retry";
} = {}) {
  const targetDate = opts.date || toDhakaDateString();
  const triggerSource = opts.triggerSource || "cron";
  const madrasaIds = await getTargetMadrasaIds(opts.madrasaId);
  const results: any[] = [];

  for (const madrasaId of madrasaIds) {
    const tracked = await runTrackedCronJob<Record<string, unknown>>(
      "auto_holiday_attendance",
      madrasaId,
      triggerSource,
      async () => {
        const enabled = await isRuleEnabled(madrasaId, "auto_holiday_attendance");
        if (!enabled) {
          return {
            processedCount: 0,
            successCount: 0,
            failedCount: 0,
            summary: { skipped: true, reason: "Rule disabled", date: targetDate },
          };
        }

        const res = await autoMarkHolidayAttendanceForDate({
          madrasaId,
          date: targetDate,
          trigger: triggerSource === "manual" ? "manual" : "cron",
        });

        return {
          processedCount: res.plannedCount,
          successCount: res.insertedCount,
          failedCount: res.ok ? 0 : 1,
          summary: {
            date: targetDate,
            isHolidayOrWeekend: res.isHolidayOrWeekend,
            isWeekend: res.isWeekend,
            holidayTitles: res.activeHolidayTitles,
            insertedCount: res.insertedCount,
            skippedAlreadyMarkedCount: res.skippedAlreadyMarkedCount,
            skippedSessionExcludedCount: res.skippedSessionExcludedCount,
            skippedNonApplicableCount: res.skippedNonApplicableCount,
            ...(res.error ? { error: res.error } : {}),
          },
        };
      },
    );

    results.push({ madrasaId, ...tracked });
  }

  return { date: targetDate, results };
}

export async function runAbsenceAlertsCron(opts: {
  madrasaId?: string | null;
  date?: string;
  triggerSource?: "cron" | "manual" | "retry";
} = {}) {
  const targetDate = opts.date || toDhakaDateString();
  const triggerSource = opts.triggerSource || "cron";
  const madrasaIds = await getTargetMadrasaIds(opts.madrasaId);
  const results: any[] = [];

  for (const madrasaId of madrasaIds) {
    const tracked = await runTrackedCronJob<Record<string, unknown>>(
      "absence_alerts",
      madrasaId,
      triggerSource,
      async () => {
        const enabled = await isRuleEnabled(madrasaId, "absence_alerts");
        if (!enabled) {
          return {
            processedCount: 0,
            successCount: 0,
            failedCount: 0,
            summary: { skipped: true, reason: "Rule disabled", date: targetDate },
          };
        }

        // Check academic_holidays & weekend_days in Asia/Dhaka
        const meta = await getMadrasaMetadata(madrasaId, true);
        const evaluation = evaluateDateHolidayStatus(targetDate, meta);
        const matchedHoliday = evaluation.activeHolidays[0] || null;
        const currentWeekday = evaluation.weekday;
        const isWeekend = evaluation.isWeekend;

        if (matchedHoliday || isWeekend) {
          const autoFill = await autoMarkHolidayAttendanceForDate({
            madrasaId,
            date: targetDate,
            meta,
            trigger: triggerSource === "manual" ? "manual" : "cron",
          }).catch(() => null);

          return {
            processedCount: 0,
            successCount: 0,
            failedCount: 0,
            summary: {
              skippedHolidayOrWeekend: true,
              date: targetDate,
              weekday: currentWeekday,
              holidayTitle: matchedHoliday?.title || null,
              autoHolidayInsertedCount: autoFill?.insertedCount ?? 0,
            },
          };
        }

        const admin = await createAdminClient();
        const [attRes, studentsRes, madrasaRes] = await Promise.all([
          admin
            .from("attendance")
            .select("id, student_id, status, date")
            .eq("madrasa_id", madrasaId)
            .eq("date", targetDate)
            .eq("status", "Absent"),
          admin
            .from("students")
            .select("id, first_name, last_name, roll_number, class_id, class_name, parent_phone, classes(id, name)")
            .eq("madrasa_id", madrasaId),
          admin.from("madrasas").select("name").eq("id", madrasaId).maybeSingle(),
        ]);

        const madrasaName = madrasaRes.data?.name || "কওমি মাদরাসা";
        const studentMap = new Map<string, any>();
        for (const s of studentsRes.data || []) {
          studentMap.set(String(s.id), s);
        }

        let alertHistory: Record<string, string[]> = {};
        try {
          const histRes = await getStructuredMadrasaSetting<Record<string, string[]>>(
            madrasaId,
            "automation",
            "absence_alert_history",
            true
          );
          if (histRes?.value && typeof histRes.value === "object" && !Array.isArray(histRes.value)) {
            alertHistory = histRes.value;
          }
        } catch {
          alertHistory = {};
        }
        const alreadyAlerted = new Set<string>(
          Array.isArray(alertHistory[targetDate])
            ? alertHistory[targetDate].map((id) => String(id))
            : []
        );

        let processedCount = 0;
        let successCount = 0;
        let failedCount = 0;
        let skippedDuplicate = 0;

        for (const att of attRes.data || []) {
          if (String(att.status) !== "Absent") continue;
          const studentIdStr = String(att.student_id || "");
          const student = studentMap.get(studentIdStr);
          if (!student) continue;
          if (alreadyAlerted.has(studentIdStr)) {
            skippedDuplicate++;
            continue;
          }

          processedCount++;
          const fullName =
            `${student.first_name || ""} ${student.last_name || ""}`.trim() || "শিক্ষার্থী";

          const dispatchRes = await dispatchNotification("attendance.absent", {
            madrasaId,
            recipientStudentId: String(student.id),
            recipientPhone: student.parent_phone || null,
            subject: "অনুপস্থিতি বিজ্ঞপ্তি",
            body: `আসসালামু আলাইকুম, আপনার সন্তান {StudentName} (রোল: {RollNumber}, জামাত: {ClassName}) আজ ({Date}) {MadrasaName}-এ অনুপস্থিত রয়েছে।`,
            variables: {
              StudentName: fullName,
              RollNumber: toBanglaNumber(student.roll_number || "১"),
              ClassName: resolveStudentClassName(student, undefined, "সাধারণ জামাত"),
              Date: targetDate,
              MadrasaName: madrasaName,
            },
            metadata: {
              studentId: student.id,
              date: targetDate,
              attendanceId: att.id,
            },
          });

          if (dispatchRes.ok) {
            successCount++;
            alreadyAlerted.add(studentIdStr);
          } else {
            failedCount++;
          }
        }

        if (successCount > 0) {
          try {
            const recentDates = Object.keys(alertHistory)
              .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d !== targetDate)
              .sort()
              .slice(-13);
            const nextHistory: Record<string, string[]> = {};
            for (const d of recentDates) {
              if (Array.isArray(alertHistory[d])) {
                nextHistory[d] = alertHistory[d];
              }
            }
            nextHistory[targetDate] = Array.from(alreadyAlerted);
            await saveStructuredMadrasaSetting(
              madrasaId,
              "automation",
              "absence_alert_history",
              nextHistory
            );
          } catch {
            // fail-soft if settings persistence is unavailable
          }
        }

        return {
          processedCount,
          successCount,
          failedCount,
          summary: {
            date: targetDate,
            skippedHolidayOrWeekend: false,
            absentCount: processedCount,
            notifiedCount: successCount,
            skippedDuplicate,
          },
        };
      }
    );

    results.push({ madrasaId, ...tracked });
  }

  return { date: targetDate, results };
}
