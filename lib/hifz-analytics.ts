import { toDhakaDateString } from "@/lib/date-utils";
import {
  dailyFields,
  datePlus,
  getTotalPagesInPara,
  parseHifzLogNotes,
  type HifzBundle,
  type HifzCategory,
  type HifzProfile,
  type WeeklySabina,
} from "@/lib/hifz-utils";
import {
  computeKhatmiProgress,
  computeSabqiParaProgress,
  MUSHAF_TOTAL_PAGES,
  type ParaRevisionRecord,
} from "@/lib/hifz-mushaf";

/**
 * Explicit analytics thresholds (Phase 1 defaults — easily adjustable by director):
 * - PACE_WINDOW_DAYS: Trailing 30 calendar days used to calculate pages/day pace.
 * - MIN_PACE_ACTIVE_DAYS: Minimum distinct logged days required to project a date
 *   (prevents inventing a date from empty history or a single good day).
 * - WEAK_ERROR_THRESHOLD: >= 3 errors in a Juz (last 30 days or latest Weekly Sabina)
 *   marks the Juz as weak/needs attention (aligns with existing summarizeHifz >= 3 rule).
 * - WEAK_NO_REVISION_DAYS: A memorised Juz with no revision logged in > 30 days is flagged weak.
 * - IN_REVISION_WINDOW_DAYS: A memorised Juz revised within the last 14 days shows as "in_revision".
 * - STALLED_THRESHOLD_DAYS: No sabaq/khatmi logged in the last 7 days => stalled.
 * - PACE_TREND_TOLERANCE_PCT: +/-10% change vs last month counts as "steady".
 */
export const PACE_WINDOW_DAYS = 30;
export const MIN_PACE_ACTIVE_DAYS = 3;
export const WEAK_ERROR_THRESHOLD = 3;
export const WEAK_NO_REVISION_DAYS = 30;
export const IN_REVISION_WINDOW_DAYS = 14;
export const STALLED_THRESHOLD_DAYS = 7;
export const PACE_TREND_TOLERANCE_PCT = 10;

export type JuzHeatmapState =
  | "memorised"
  | "in_progress"
  | "in_revision"
  | "weak"
  | "not_started";

export interface JuzHeatmapCell {
  juz: number; // 1..30
  state: JuzHeatmapState;
  pagesDone: number;
  totalPages: number;
  percent: number;
  lastSabaqDate: string | null;
  lastRevisionDate: string | null;
  errorCount: number;
  recentErrorCount: number;
  weakReason: string | null;
}

export type PaceTrend = "up" | "down" | "steady" | "insufficient";

export interface KhatmProjection {
  category: HifzCategory;
  totalMushafPages: number;
  pagesDone: number;
  pagesRemaining: number;
  overallPercent: number;
  isCompleted: boolean;
  hasEnoughData: boolean;
  activeDaysInWindow: number;
  spanDays: number;
  trailingPages: number;
  pacePagesPerDay: number | null;
  projectedDaysRemaining: number | null;
  projectedDate: string | null; // YYYY-MM-DD (estimate)
  thisMonthPages: number;
  thisMonthPace: number;
  lastMonthPages: number;
  lastMonthPace: number;
  trend: PaceTrend;
  trendDeltaPct: number | null;
}

export interface StudentHifzAnalytics {
  studentId: string;
  category: HifzCategory;
  juzCells: JuzHeatmapCell[];
  juzCompletedCount: number;
  juzInProgressCount: number;
  juzInRevisionCount: number;
  juzWeakCount: number;
  juzNotStartedCount: number;
  projection: KhatmProjection;
  lastSabaqDate: string | null;
  daysSinceLastSabaq: number | null;
  isStalled: boolean;
}

export interface ClassHifzOverviewRow {
  studentId: string;
  studentName: string;
  rollNumber: string;
  category: HifzCategory;
  juzCompletedCount: number;
  juzWeakCount: number;
  juzInRevisionCount: number;
  pagesRemaining: number;
  pacePagesPerDay: number | null;
  projectedDate: string | null;
  hasEnoughData: boolean;
  isCompleted: boolean;
  trend: PaceTrend;
  lastSabaqDate: string | null;
  daysSinceLastSabaq: number | null;
  isStalled: boolean;
  juzCells: JuzHeatmapCell[];
}

export function daysBetweenIso(earlierDate: string, laterDate: string): number {
  const a = Date.parse(`${earlierDate}T00:00:00Z`);
  const b = Date.parse(`${laterDate}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.floor((b - a) / 86_400_000);
}

function getPreviousMonthKey(monthKey: string): string {
  const [yStr, mStr] = monthKey.split("-");
  let year = Number(yStr) || 2026;
  let month = (Number(mStr) || 1) - 1;
  if (month < 1) {
    month = 12;
    year -= 1;
  }
  return `${year}-${String(month).padStart(2, "0")}`;
}

function getDaysInMonth(monthKey: string): number {
  const [yStr, mStr] = monthKey.split("-");
  const year = Number(yStr) || 2026;
  const month = Math.max(1, Math.min(12, Number(mStr) || 1));
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function maxDate(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}

function khatmiSessionPages(fromRaw: any, toRaw: any, explicitRaw: any): number {
  const fromP = Number(fromRaw);
  if (!Number.isInteger(fromP) || fromP < 1 || fromP > 30) return 0;
  const toP = Number(toRaw) >= fromP && Number(toRaw) <= 30 ? Number(toRaw) : fromP;
  const explicit = Number(explicitRaw);
  if (Number.isFinite(explicit) && explicit > 0) return Math.floor(explicit);
  let sum = 0;
  for (let p = fromP; p <= toP; p++) sum += getTotalPagesInPara(p);
  return sum;
}

/**
 * Extracts how many new sabaq (or khatmi cycle) pages a single khata log represents.
 */
export function extractLoggedPacePages(log: any, category: HifzCategory): number {
  if (!log) return 0;
  const df = dailyFields(log);
  const { meta } = parseHifzLogNotes(log.notes);

  if (category === "khatmi" || df.student_category === "khatmi") {
    if (df.student_category !== "khatmi") return 0;
    let total = 0;
    if (df.morning_session_done) {
      total += khatmiSessionPages(df.morning_para_from, df.morning_para_to, df.morning_pages);
    }
    if (df.afternoon_session_done) {
      total += khatmiSessionPages(
        df.afternoon_para_from,
        df.afternoon_para_to,
        df.afternoon_pages
      );
    }
    return total;
  }

  // Sabqi student: count new sabaq pages (ignore paused sabaq)
  if (meta.is_sabak_paused) return 0;

  const para = Number(log.sabak_para);
  if (!Number.isInteger(para) || para < 1 || para > 30) return 0;

  const fromPage = Number(meta.sabak_page_from);
  const toPage = Number(meta.sabak_page_to ?? log.sabak_page);
  if (Number.isFinite(fromPage) && fromPage > 0 && Number.isFinite(toPage) && toPage > 0) {
    return Math.max(1, Math.abs(Math.floor(toPage) - Math.floor(fromPage)) + 1);
  }
  if (Number.isFinite(toPage) && toPage > 0) {
    return 1;
  }
  return 0;
}

/**
 * Computes per-student 30-Juz heatmap, projected khatm completion date, monthly pacing,
 * and 7-day stalled indicator directly from existing khata logs & weekly sabinas.
 */
export function computeStudentHifzAnalytics(params: {
  studentId: string;
  profile: HifzProfile | null | undefined;
  logs: any[];
  weeklySabinas?: WeeklySabina[];
  revisionsMap?: Record<number, ParaRevisionRecord>;
  today?: string;
}): StudentHifzAnalytics {
  const {
    studentId,
    profile,
    logs = [],
    weeklySabinas = [],
    revisionsMap,
    today = toDhakaDateString(),
  } = params;

  const studentLogs = logs.filter(
    (l) => !l?.student_id || String(l.student_id) === String(studentId)
  );
  const studentSabinas = weeklySabinas.filter(
    (w) => !w?.student_id || String(w.student_id) === String(studentId)
  );

  const category: HifzCategory =
    profile?.hifz_category === "khatmi" ? "khatmi" : "sabqi";

  const sabqiProgress =
    category === "sabqi"
      ? computeSabqiParaProgress(profile, studentLogs, studentSabinas, revisionsMap)
      : null;
  const khatmiProgress =
    category === "khatmi"
      ? computeKhatmiProgress(profile, studentLogs, studentSabinas)
      : null;

  const baseParas =
    category === "khatmi" ? khatmiProgress!.paras : sabqiProgress!.paras;

  const window30Start = datePlus(today, -(PACE_WINDOW_DAYS - 1));

  // Per-Juz telemetry extracted purely from existing logs & sabinas
  const lastSabaqByJuz = new Map<number, string>();
  const lastRevisionByJuz = new Map<number, string>();
  const totalErrorsByJuz = new Map<number, number>();
  const recentErrorsByJuz = new Map<number, number>();

  const addErrors = (juz: number, count: number, dateStr: string) => {
    if (juz < 1 || juz > 30 || count <= 0) return;
    totalErrorsByJuz.set(juz, (totalErrorsByJuz.get(juz) || 0) + count);
    if (dateStr >= window30Start && dateStr <= today) {
      recentErrorsByJuz.set(juz, (recentErrorsByJuz.get(juz) || 0) + count);
    }
  };

  let overallLastSabaqDate: string | null = null;
  let earliestPaceLogDate: string | null = null;

  // Daily aggregated pace pages (by log_date)
  const pagesByDate = new Map<string, number>();

  for (const log of studentLogs) {
    const dateStr = String(log.log_date || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;

    const df = dailyFields(log);
    const { meta } = parseHifzLogNotes(log.notes);

    // 1. Pace pages
    const pacePages = extractLoggedPacePages(log, category);
    if (pacePages > 0 && dateStr <= today) {
      pagesByDate.set(dateStr, (pagesByDate.get(dateStr) || 0) + pacePages);
      overallLastSabaqDate = maxDate(overallLastSabaqDate, dateStr);
      if (!earliestPaceLogDate || dateStr < earliestPaceLogDate) {
        earliestPaceLogDate = dateStr;
      }
    }

    // 2. Per-Juz sabaq, revision, and errors
    if (df.student_category === "khatmi") {
      const recordKhatmiRange = (
        fromRaw: any,
        toRaw: any,
        mistakes: number
      ) => {
        const fromP = Number(fromRaw);
        if (!Number.isInteger(fromP) || fromP < 1 || fromP > 30) return;
        const toP = Number(toRaw) >= fromP && Number(toRaw) <= 30 ? Number(toRaw) : fromP;
        const span = toP - fromP + 1;
        const perJuzMistakes = span === 1 ? mistakes : Math.ceil(mistakes / span);
        for (let p = fromP; p <= toP; p++) {
          lastSabaqByJuz.set(p, maxDate(lastSabaqByJuz.get(p) || null, dateStr)!);
          lastRevisionByJuz.set(p, maxDate(lastRevisionByJuz.get(p) || null, dateStr)!);
          if (mistakes > 0) addErrors(p, perJuzMistakes, dateStr);
        }
      };
      if (df.morning_session_done) {
        recordKhatmiRange(df.morning_para_from, df.morning_para_to, df.morning_mistakes || 0);
      }
      if (df.afternoon_session_done) {
        recordKhatmiRange(
          df.afternoon_para_from,
          df.afternoon_para_to,
          df.afternoon_mistakes || 0
        );
      }
    } else {
      const sPara = Number(log.sabak_para);
      if (Number.isInteger(sPara) && sPara >= 1 && sPara <= 30 && !meta.is_sabak_paused) {
        lastSabaqByJuz.set(sPara, maxDate(lastSabaqByJuz.get(sPara) || null, dateStr)!);
        addErrors(sPara, Number(df.sabak_mistakes || 0), dateStr);
      }

      const satPara = Number(log.saboki_para);
      if (Number.isInteger(satPara) && satPara >= 1 && satPara <= 30) {
        lastRevisionByJuz.set(satPara, maxDate(lastRevisionByJuz.get(satPara) || null, dateStr)!);
        addErrors(satPara, Number(df.sat_sabak_mistakes || 0), dateStr);
      }

      const amPara = Number(log.amukhta_para);
      if (Number.isInteger(amPara) && amPara >= 1 && amPara <= 30) {
        lastRevisionByJuz.set(amPara, maxDate(lastRevisionByJuz.get(amPara) || null, dateStr)!);
        addErrors(amPara, Number(df.amukhta_mistakes || 0), dateStr);
      }
    }
  }

  // Merge Weekly Sabina revisions & errors
  for (const s of studentSabinas) {
    const sDate = String(s.sabina_date || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sDate)) continue;
    for (const row of s.para_breakdown || []) {
      if (row.para >= 1 && row.para <= 30) {
        lastRevisionByJuz.set(row.para, maxDate(lastRevisionByJuz.get(row.para) || null, sDate)!);
        addErrors(row.para, Number(row.mistakes || 0), sDate);
      }
    }
  }

  // Merge explicit ParaRevisionRecord dates if present
  const mergedRevisions: Record<number, ParaRevisionRecord> = {
    ...(profile?.para_revisions || {}),
    ...(revisionsMap || {}),
  };
  for (const [k, rec] of Object.entries(mergedRevisions)) {
    const p = Number(k);
    if (p >= 1 && p <= 30 && rec?.revised && rec.revision_date) {
      const rDate = String(rec.revision_date).slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(rDate)) {
        lastRevisionByJuz.set(p, maxDate(lastRevisionByJuz.get(p) || null, rDate)!);
      }
    }
  }

  // Build 30 Juz heatmap cells
  const juzCells: JuzHeatmapCell[] = [];
  let juzCompletedCount = 0;
  let juzInProgressCount = 0;
  let juzInRevisionCount = 0;
  let juzWeakCount = 0;
  let juzNotStartedCount = 0;

  for (const base of baseParas) {
    const p = base.para;
    const lastSabaqDate = lastSabaqByJuz.get(p) || null;
    const lastRevisionDate = lastRevisionByJuz.get(p) || null;
    const errorCount = totalErrorsByJuz.get(p) || 0;
    const recentErrorCount = recentErrorsByJuz.get(p) || 0;

    const daysSinceRevision = lastRevisionDate
      ? daysBetweenIso(lastRevisionDate, today)
      : null;
    const daysSinceSabaq = lastSabaqDate ? daysBetweenIso(lastSabaqDate, today) : null;

    const hasHighErrors =
      base.latestSabinaStatus === "weak" ||
      (base.latestSabinaMistakes ?? 0) >= WEAK_ERROR_THRESHOLD ||
      recentErrorCount >= WEAK_ERROR_THRESHOLD;

    const revisionOverdue =
      base.isCompleted &&
      !base.isPreMemorized &&
      ((daysSinceRevision !== null && daysSinceRevision > WEAK_NO_REVISION_DAYS) ||
        (daysSinceRevision === null &&
          daysSinceSabaq !== null &&
          daysSinceSabaq > WEAK_NO_REVISION_DAYS));

    let state: JuzHeatmapState;
    let weakReason: string | null = null;

    if (base.completedPages === 0 && !lastSabaqDate && !lastRevisionDate) {
      state = "not_started";
    } else if (hasHighErrors) {
      state = "weak";
      weakReason =
        base.latestSabinaStatus === "weak"
          ? "সাপ্তাহিক সবিনায় দুর্বল হিসেবে চিহ্নিত"
          : `সাম্প্রতিক ভুল ${Math.max(recentErrorCount, base.latestSabinaMistakes || 0)}টি (সীমা ≥ ${WEAK_ERROR_THRESHOLD})`;
    } else if (revisionOverdue) {
      state = "weak";
      weakReason =
        daysSinceRevision !== null
          ? `শেষ দোহরাই ${daysSinceRevision} দিন আগে (সীমা > ${WEAK_NO_REVISION_DAYS} দিন)`
          : `${WEAK_NO_REVISION_DAYS} দিনের বেশি দোহরাই লগ নেই`;
    } else if (!base.isCompleted) {
      state = "in_progress";
    } else if (
      (daysSinceRevision !== null && daysSinceRevision <= IN_REVISION_WINDOW_DAYS) ||
      base.revisionPending
    ) {
      state = "in_revision";
    } else {
      state = "memorised";
    }

    if (base.isCompleted) juzCompletedCount += 1;
    if (state === "in_progress") juzInProgressCount += 1;
    else if (state === "in_revision") juzInRevisionCount += 1;
    else if (state === "weak") juzWeakCount += 1;
    else if (state === "not_started") juzNotStartedCount += 1;

    juzCells.push({
      juz: p,
      state,
      pagesDone: base.completedPages,
      totalPages: base.totalPages,
      percent: base.percent,
      lastSabaqDate,
      lastRevisionDate,
      errorCount,
      recentErrorCount,
      weakReason,
    });
  }

  // Projection calculation (trailing 30 days, or fewer if less history exists)
  const pagesDone =
    category === "khatmi"
      ? khatmiProgress!.currentCyclePagesDone
      : sabqiProgress!.totalPagesDone;
  const pagesRemaining = Math.max(0, MUSHAF_TOTAL_PAGES - pagesDone);
  const overallPercent = Math.min(
    100,
    Math.round((pagesDone / MUSHAF_TOTAL_PAGES) * 1000) / 10
  );
  const isCompleted = pagesRemaining === 0;

  let trailingPages = 0;
  let activeDaysInWindow = 0;

  const thisMonthKey = today.slice(0, 7);
  const lastMonthKey = getPreviousMonthKey(thisMonthKey);
  let thisMonthPages = 0;
  let thisMonthActiveDays = 0;
  let lastMonthPages = 0;

  for (const [dateStr, pages] of pagesByDate.entries()) {
    if (dateStr >= window30Start && dateStr <= today) {
      trailingPages += pages;
      activeDaysInWindow += 1;
    }
    if (dateStr.startsWith(thisMonthKey) && dateStr <= today) {
      thisMonthPages += pages;
      thisMonthActiveDays += 1;
    } else if (dateStr.startsWith(lastMonthKey)) {
      lastMonthPages += pages;
    }
  }

  const spanDays = earliestPaceLogDate
    ? Math.min(PACE_WINDOW_DAYS, Math.max(1, daysBetweenIso(earliestPaceLogDate, today) + 1))
    : PACE_WINDOW_DAYS;

  const hasEnoughData =
    !isCompleted && activeDaysInWindow >= MIN_PACE_ACTIVE_DAYS && trailingPages > 0;

  const pacePagesPerDay = hasEnoughData
    ? Math.round((trailingPages / spanDays) * 100) / 100
    : null;
  const projectedDaysRemaining =
    hasEnoughData && pacePagesPerDay && pacePagesPerDay > 0
      ? Math.ceil(pagesRemaining / pacePagesPerDay)
      : null;
  const projectedDate =
    projectedDaysRemaining !== null ? datePlus(today, projectedDaysRemaining) : null;

  // Monthly pacing trend (this month vs last month)
  const elapsedDaysThisMonth = Math.max(1, Number(today.slice(8, 10)) || 1);
  const daysInLastMonth = getDaysInMonth(lastMonthKey);
  const thisMonthPace = Math.round((thisMonthPages / elapsedDaysThisMonth) * 100) / 100;
  const lastMonthPace = Math.round((lastMonthPages / daysInLastMonth) * 100) / 100;

  let trend: PaceTrend = "insufficient";
  let trendDeltaPct: number | null = null;
  if (lastMonthPace > 0 && thisMonthPages > 0) {
    trendDeltaPct = Math.round(((thisMonthPace - lastMonthPace) / lastMonthPace) * 100);
    if (trendDeltaPct >= PACE_TREND_TOLERANCE_PCT) trend = "up";
    else if (trendDeltaPct <= -PACE_TREND_TOLERANCE_PCT) trend = "down";
    else trend = "steady";
  } else if (lastMonthPace > 0 && thisMonthPages === 0 && elapsedDaysThisMonth >= 3) {
    trend = "down";
    trendDeltaPct = -100;
  } else if (lastMonthPace === 0 && thisMonthActiveDays >= MIN_PACE_ACTIVE_DAYS) {
    trend = "up";
    trendDeltaPct = null;
  }

  const daysSinceLastSabaq = overallLastSabaqDate
    ? daysBetweenIso(overallLastSabaqDate, today)
    : null;
  const isStalled =
    !isCompleted &&
    (daysSinceLastSabaq === null || daysSinceLastSabaq >= STALLED_THRESHOLD_DAYS);

  return {
    studentId,
    category,
    juzCells,
    juzCompletedCount,
    juzInProgressCount,
    juzInRevisionCount,
    juzWeakCount,
    juzNotStartedCount,
    projection: {
      category,
      totalMushafPages: MUSHAF_TOTAL_PAGES,
      pagesDone,
      pagesRemaining,
      overallPercent,
      isCompleted,
      hasEnoughData,
      activeDaysInWindow,
      spanDays,
      trailingPages,
      pacePagesPerDay,
      projectedDaysRemaining,
      projectedDate,
      thisMonthPages,
      thisMonthPace,
      lastMonthPages,
      lastMonthPace,
      trend,
      trendDeltaPct,
    },
    lastSabaqDate: overallLastSabaqDate,
    daysSinceLastSabaq,
    isStalled,
  };
}

/**
 * Computes class-level Hifz overview rows for the teacher portal from an already
 * tenant-scoped roster + HifzBundle.
 */
export function computeClassHifzOverview(params: {
  students: any[];
  bundle: HifzBundle;
  today?: string;
}): ClassHifzOverviewRow[] {
  const { students = [], bundle, today = toDhakaDateString() } = params;

  const profileById = new Map(
    (bundle.hifz_profiles || []).map((p) => [String(p.student_id), p])
  );
  const logsById = new Map<string, any[]>();
  for (const log of bundle.hifz_logs || []) {
    const sid = String(log.student_id || "");
    if (!sid) continue;
    const arr = logsById.get(sid) || [];
    arr.push(log);
    logsById.set(sid, arr);
  }
  const sabinasById = new Map<string, WeeklySabina[]>();
  for (const s of bundle.hifz_weekly_sabina || []) {
    const sid = String(s.student_id || "");
    if (!sid) continue;
    const arr = sabinasById.get(sid) || [];
    arr.push(s);
    sabinasById.set(sid, arr);
  }

  return students.map((st) => {
    const sid = String(st.id);
    const analytics = computeStudentHifzAnalytics({
      studentId: sid,
      profile: profileById.get(sid),
      logs: logsById.get(sid) || [],
      weeklySabinas: sabinasById.get(sid) || [],
      today,
    });
    const fullName = `${st.first_name || ""} ${st.last_name || ""}`.trim() || st.name || "—";
    return {
      studentId: sid,
      studentName: fullName,
      rollNumber: String(st.roll_number ?? ""),
      category: analytics.category,
      juzCompletedCount: analytics.juzCompletedCount,
      juzWeakCount: analytics.juzWeakCount,
      juzInRevisionCount: analytics.juzInRevisionCount,
      pagesRemaining: analytics.projection.pagesRemaining,
      pacePagesPerDay: analytics.projection.pacePagesPerDay,
      projectedDate: analytics.projection.projectedDate,
      hasEnoughData: analytics.projection.hasEnoughData,
      isCompleted: analytics.projection.isCompleted,
      trend: analytics.projection.trend,
      lastSabaqDate: analytics.lastSabaqDate,
      daysSinceLastSabaq: analytics.daysSinceLastSabaq,
      isStalled: analytics.isStalled,
      juzCells: analytics.juzCells,
    };
  });
}
