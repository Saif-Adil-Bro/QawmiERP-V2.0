/**
 * Pure domain logic for Congregational Prayer Attendance (জামাতে নামাজের হাজিরা).
 * Zero DB / Next.js side effects — safe to import anywhere and unit-test directly.
 */

export type PrayerWaqt = "fajr" | "zuhr" | "asr" | "maghrib" | "isha";
export type PrayerStatus = "Present" | "Absent" | "Leave";

export const WAQT_LIST: readonly PrayerWaqt[] = [
  "fajr",
  "zuhr",
  "asr",
  "maghrib",
  "isha",
] as const;

export const WAQT_LABELS_BN: Record<PrayerWaqt, string> = {
  fajr: "ফজর",
  zuhr: "যোহর",
  asr: "আসর",
  maghrib: "মাগরিব",
  isha: "এশা",
};

export const PRAYER_STATUS_LABELS_BN: Record<PrayerStatus, string> = {
  Present: "উপস্থিত",
  Absent: "অনুপস্থিত",
  Leave: "ছুটি",
};

export function isValidWaqt(value: unknown): value is PrayerWaqt {
  return typeof value === "string" && (WAQT_LIST as readonly string[]).includes(value);
}

export function isValidPrayerStatus(value: unknown): value is PrayerStatus {
  return value === "Present" || value === "Absent" || value === "Leave";
}

export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

/**
 * Detects Postgres / PostgREST errors indicating Round 17 `prayer_attendance`
 * table has not been created yet (pre-migration safety).
 */
export function isMissingPrayerTableError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: string; message?: string; details?: string; hint?: string };
  const code = String(err.code || "");
  const text = `${err.message || ""} ${err.details || ""} ${err.hint || ""}`.toLowerCase();
  if (code === "42P01" || code === "PGRST205") return true;
  return (
    text.includes("prayer_attendance") &&
    (text.includes("does not exist") ||
      text.includes("schema cache") ||
      text.includes("could not find"))
  );
}

/**
 * Enforces teacher branch lock (`users.branch_id`):
 * - Admins or users with `multi_branch_access` may mark any branch.
 * - Branch-locked teachers (`teacherBranchId` set) may ONLY mark students
 *   whose `studentBranchId` matches `teacherBranchId` (or is null/unassigned).
 * - A student explicitly belonging to another branch is strictly refused.
 */
export function canTeacherMarkStudentBranch(params: {
  isAdmin: boolean;
  multiBranchAccess?: boolean;
  teacherBranchId?: string | null;
  studentBranchId?: string | null;
}): boolean {
  if (params.isAdmin || params.multiBranchAccess) return true;
  const tBranch = String(params.teacherBranchId || "").trim();
  if (!tBranch) return true;
  const sBranch = String(params.studentBranchId || "").trim();
  if (!sBranch) return true;
  return sBranch === tBranch;
}

export interface PrayerAttendanceRecord {
  id?: string;
  madrasa_id?: string;
  student_id: string;
  class_id?: string | null;
  branch_id?: string | null;
  date: string;
  waqt: PrayerWaqt;
  status: PrayerStatus;
  marked_by?: string | null;
  notes?: string | null;
  updated_at?: string;
}

export interface PrayerStudentLite {
  id: string;
  first_name?: string;
  last_name?: string;
  roll_number?: string | number | null;
  class_id?: string | null;
  class_name?: string | null;
  branch_id?: string | null;
}

export interface PrayerClassLite {
  id: string;
  name: string;
}

export interface StudentPrayerReportRow {
  studentId: string;
  studentName: string;
  rollNumber: string;
  classId: string;
  className: string;
  present: number;
  absent: number;
  leave: number;
  markedWaqt: number;
  jamaatRate: number; // 0..100 based on markedWaqt (0 when unmarked)
  byWaqt: Record<PrayerWaqt, { present: number; absent: number; leave: number }>;
}

export interface ClassPrayerSummaryRow {
  classId: string;
  className: string;
  studentCount: number;
  present: number;
  absent: number;
  leave: number;
  markedWaqt: number;
  jamaatRate: number; // 0..100 (0 when nothing marked)
}

export interface MissingPrayerAlert {
  classId: string;
  className: string;
  waqt: PrayerWaqt;
  waqtLabelBn: string;
  studentCount: number;
  markedCount: number;
  status: "UNMARKED" | "PARTIAL";
}

/**
 * Reconciles per-student congregational prayer counts from marked rows.
 * Unmarked days/waqts are NEVER counted as Present.
 */
export function computeStudentPrayerStats(
  students: PrayerStudentLite[],
  rows: PrayerAttendanceRecord[]
): StudentPrayerReportRow[] {
  const byStudent = new Map<string, PrayerAttendanceRecord[]>();
  for (const r of rows) {
    if (!isValidWaqt(r.waqt) || !isValidPrayerStatus(r.status)) continue;
    const list = byStudent.get(r.student_id) || [];
    list.push(r);
    byStudent.set(r.student_id, list);
  }

  return students.map((s) => {
    const sRows = byStudent.get(s.id) || [];
    const byWaqt: Record<PrayerWaqt, { present: number; absent: number; leave: number }> = {
      fajr: { present: 0, absent: 0, leave: 0 },
      zuhr: { present: 0, absent: 0, leave: 0 },
      asr: { present: 0, absent: 0, leave: 0 },
      maghrib: { present: 0, absent: 0, leave: 0 },
      isha: { present: 0, absent: 0, leave: 0 },
    };

    let present = 0;
    let absent = 0;
    let leave = 0;

    for (const r of sRows) {
      if (r.status === "Present") {
        present += 1;
        byWaqt[r.waqt].present += 1;
      } else if (r.status === "Absent") {
        absent += 1;
        byWaqt[r.waqt].absent += 1;
      } else if (r.status === "Leave") {
        leave += 1;
        byWaqt[r.waqt].leave += 1;
      }
    }

    const markedWaqt = present + absent + leave;
    const jamaatRate = markedWaqt > 0 ? Math.round((present / markedWaqt) * 100) : 0;

    return {
      studentId: s.id,
      studentName: `${s.first_name || ""} ${s.last_name || ""}`.trim() || "শিক্ষার্থী",
      rollNumber: s.roll_number != null ? String(s.roll_number) : "-",
      classId: String(s.class_id || ""),
      className: String(s.class_name || "অনির্ধারিত"),
      present,
      absent,
      leave,
      markedWaqt,
      jamaatRate,
      byWaqt,
    };
  });
}

/**
 * Computes per-class jamaat attendance rate.
 */
export function computeClassPrayerSummary(
  classes: PrayerClassLite[],
  students: PrayerStudentLite[],
  rows: PrayerAttendanceRecord[]
): ClassPrayerSummaryRow[] {
  const studentClassMap = new Map<string, string>();
  const classStudentCounts = new Map<string, number>();

  for (const s of students) {
    const cid = String(s.class_id || "");
    if (!cid) continue;
    studentClassMap.set(s.id, cid);
    classStudentCounts.set(cid, (classStudentCounts.get(cid) || 0) + 1);
  }

  const agg = new Map<string, { present: number; absent: number; leave: number }>();
  for (const r of rows) {
    if (!isValidWaqt(r.waqt) || !isValidPrayerStatus(r.status)) continue;
    const cid = String(r.class_id || studentClassMap.get(r.student_id) || "");
    if (!cid) continue;
    const cur = agg.get(cid) || { present: 0, absent: 0, leave: 0 };
    if (r.status === "Present") cur.present += 1;
    else if (r.status === "Absent") cur.absent += 1;
    else if (r.status === "Leave") cur.leave += 1;
    agg.set(cid, cur);
  }

  return classes.map((c) => {
    const counts = agg.get(c.id) || { present: 0, absent: 0, leave: 0 };
    const markedWaqt = counts.present + counts.absent + counts.leave;
    return {
      classId: c.id,
      className: c.name,
      studentCount: classStudentCounts.get(c.id) || 0,
      present: counts.present,
      absent: counts.absent,
      leave: counts.leave,
      markedWaqt,
      jamaatRate: markedWaqt > 0 ? Math.round((counts.present / markedWaqt) * 100) : 0,
    };
  });
}

/**
 * Computes missing-marking alerts for a given date: any (class, waqt) where
 * active students exist and 0 rows (UNMARKED) or fewer than all students
 * (PARTIAL) have been marked. A day with no markings always shows as missing,
 * never as present.
 */
export function computeMissingPrayerAlerts(
  classes: PrayerClassLite[],
  students: PrayerStudentLite[],
  dateRows: PrayerAttendanceRecord[]
): MissingPrayerAlert[] {
  const studentsByClass = new Map<string, Set<string>>();
  for (const s of students) {
    const cid = String(s.class_id || "");
    if (!cid) continue;
    if (!studentsByClass.has(cid)) studentsByClass.set(cid, new Set());
    studentsByClass.get(cid)!.add(s.id);
  }

  const markedByClassWaqt = new Map<string, Set<string>>();
  for (const r of dateRows) {
    if (!isValidWaqt(r.waqt) || !isValidPrayerStatus(r.status)) continue;
    for (const [cid, sSet] of studentsByClass.entries()) {
      if (sSet.has(r.student_id)) {
        const key = `${cid}::${r.waqt}`;
        if (!markedByClassWaqt.has(key)) markedByClassWaqt.set(key, new Set());
        markedByClassWaqt.get(key)!.add(r.student_id);
      }
    }
  }

  const alerts: MissingPrayerAlert[] = [];
  for (const c of classes) {
    const sSet = studentsByClass.get(c.id);
    if (!sSet || sSet.size === 0) continue;
    for (const waqt of WAQT_LIST) {
      const markedCount = markedByClassWaqt.get(`${c.id}::${waqt}`)?.size || 0;
      if (markedCount < sSet.size) {
        alerts.push({
          classId: c.id,
          className: c.name,
          waqt,
          waqtLabelBn: WAQT_LABELS_BN[waqt],
          studentCount: sSet.size,
          markedCount,
          status: markedCount === 0 ? "UNMARKED" : "PARTIAL",
        });
      }
    }
  }
  return alerts;
}

export interface ChildDailyPrayerRow {
  date: string;
  waqts: Record<PrayerWaqt, PrayerStatus | null>;
}

/**
 * Groups a single child's prayer rows by date (descending) for the read-only
 * Parent/Student Portal view. Unmarked waqts are explicitly `null` (never Present).
 */
export function groupChildPrayerByDate(
  rows: PrayerAttendanceRecord[]
): {
  present: number;
  absent: number;
  leave: number;
  markedWaqt: number;
  jamaatRate: number;
  days: ChildDailyPrayerRow[];
} {
  const byDate = new Map<string, Record<PrayerWaqt, PrayerStatus | null>>();
  let present = 0;
  let absent = 0;
  let leave = 0;

  for (const r of rows) {
    if (!isValidIsoDate(r.date) || !isValidWaqt(r.waqt) || !isValidPrayerStatus(r.status)) {
      continue;
    }
    if (!byDate.has(r.date)) {
      byDate.set(r.date, {
        fajr: null,
        zuhr: null,
        asr: null,
        maghrib: null,
        isha: null,
      });
    }
    byDate.get(r.date)![r.waqt] = r.status;
    if (r.status === "Present") present += 1;
    else if (r.status === "Absent") absent += 1;
    else if (r.status === "Leave") leave += 1;
  }

  const markedWaqt = present + absent + leave;
  const jamaatRate = markedWaqt > 0 ? Math.round((present / markedWaqt) * 100) : 0;
  const days: ChildDailyPrayerRow[] = Array.from(byDate.entries())
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([date, waqts]) => ({ date, waqts }));

  return { present, absent, leave, markedWaqt, jamaatRate, days };
}
