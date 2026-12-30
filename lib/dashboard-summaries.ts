import { createAdminClient } from "@/lib/supabase/admin";
import { computeDashboardExamPassRates } from "@/lib/exam-grading";
import { getStructuredExamGradingConfig } from "@/lib/structured-config";
import { publicationFlags } from "@/lib/portal/exams";
import { published } from "@/lib/portal/rules";
import { getMadrasaMetadata } from "@/lib/sessions";

export interface DashboardAttendance30dSummary {
  present: number;
  absent: number;
  leave: number;
  late: number;
}

export interface DashboardExamPassSummaryItem {
  exam: string;
  passRate: number;
}

/**
 * Egress-optimized 30-day attendance breakdown for web & mobile dashboards.
 * 1. Tries service_role RPC `public.dashboard_attendance_30d_summary(p_madrasa_id, p_today)`
 *    (returns 4 integer counts instead of 30 days of raw rows).
 * 2. Fails soft to the exact legacy 30-day attendance scan when RPC is not yet deployed.
 */
export async function getDashboardAttendance30dSummary(
  madrasaId: string,
  today: string,
  thirtyDaysAgo: string,
  options?: {
    adminClient?: any;
    fallbackClient?: any;
    activeRosterIds?: ReadonlySet<string> | null;
  },
): Promise<DashboardAttendance30dSummary> {
  const empty: DashboardAttendance30dSummary = { present: 0, absent: 0, leave: 0, late: 0 };
  if (!madrasaId) return empty;

  const db = options?.adminClient || (await createAdminClient());
  if (typeof db?.rpc === "function") {
    try {
      const { data, error } = await db.rpc("dashboard_attendance_30d_summary", {
        p_madrasa_id: madrasaId,
        p_today: today,
      });
      if (!error && data && typeof data === "object" && !Array.isArray(data)) {
        return {
          present: Number((data as any).present) || 0,
          absent: Number((data as any).absent) || 0,
          leave: Number((data as any).leave) || 0,
          late: Number((data as any).late) || 0,
        };
      }
    } catch {
      // Fail-soft fallback before migration runs
    }
  }

  // Fail-soft legacy path
  const readDb = options?.fallbackClient || db;
  const { applyActiveFilter } = await import("@/lib/soft-delete");
  const { data: rows } = await applyActiveFilter(
    readDb
      .from("attendance")
      .select("student_id, status")
      .eq("madrasa_id", madrasaId)
      .gte("date", thirtyDaysAgo)
      .lte("date", today),
  );

  const rosterIds = options?.activeRosterIds;
  const counts: DashboardAttendance30dSummary = { present: 0, absent: 0, leave: 0, late: 0 };
  for (const a of (rows || []) as any[]) {
    if (rosterIds && rosterIds.size > 0 && a?.student_id && !rosterIds.has(String(a.student_id))) {
      continue;
    }
    if (a?.status === "Present") counts.present += 1;
    else if (a?.status === "Absent") counts.absent += 1;
    else if (a?.status === "Leave") counts.leave += 1;
    else if (a?.status === "Late") counts.late += 1;
  }
  return counts;
}

/**
 * Egress-optimized published-exam pass-rate summary for web & mobile dashboards.
 * 1. Tries service_role RPC `public.dashboard_exam_pass_summary(p_madrasa_id)`
 *    (returns 1 summary row per published exam instead of the entire `exam_results` table).
 * 2. Fails soft to the exact legacy `computeDashboardExamPassRates` path when RPC is unavailable.
 */
export async function getDashboardExamPassSummary(
  madrasaId: string,
  options?: {
    adminClient?: any;
    fallbackClient?: any;
    meta?: Record<string, any> | null;
    studentClassById?: Record<string, string | null>;
    unknownExamLabel?: string;
    includeStudentJoin?: boolean;
  },
): Promise<DashboardExamPassSummaryItem[]> {
  if (!madrasaId) return [];
  const unknownExamLabel = options?.unknownExamLabel || "অজানা পরীক্ষা";

  const db = options?.adminClient || (await createAdminClient());
  if (typeof db?.rpc === "function") {
    try {
      const { data, error } = await db.rpc("dashboard_exam_pass_summary", {
        p_madrasa_id: madrasaId,
      });
      if (!error && Array.isArray(data)) {
        return data
          .map((row: any) => ({
            exam: String(row?.exam || unknownExamLabel).trim() || unknownExamLabel,
            passRate: Number(row?.pass_rate ?? row?.passRate) || 0,
          }))
          .filter((r) => Boolean(r.exam));
      }
    } catch {
      // Fail-soft fallback before migration runs
    }
  }

  // Fail-soft legacy path
  const readDb = options?.fallbackClient || db;
  const { applyActiveFilter } = await import("@/lib/soft-delete");
  const selectCols = options?.includeStudentJoin
    ? "exam_id, student_id, subject_name, marks_obtained, total_marks, exams(id, title, status), students(class_id)"
    : "exam_id, student_id, subject_name, marks_obtained, total_marks, exams(id, title, status)";

  const [
    { data: examResultsData },
    { data: examSubjectsData },
    examGradingConfig,
    { data: examSettingsData },
    examMeta,
  ] = await Promise.all([
    applyActiveFilter(
      readDb
        .from("exam_results")
        .select(selectCols)
        .eq("madrasa_id", madrasaId),
    ),
    readDb
      .from("exam_subjects")
      .select("exam_id, class_id, subject_name, total_marks, pass_marks")
      .eq("madrasa_id", madrasaId)
      .then((r: any) => r, () => ({ data: [] })),
    getStructuredExamGradingConfig(madrasaId).catch(() => undefined),
    readDb
      .from("exam_settings")
      .select("scope_key, setting_key, setting_value")
      .eq("madrasa_id", madrasaId)
      .then((r: any) => r, () => ({ data: [] })),
    options?.meta !== undefined
      ? Promise.resolve(options.meta || {})
      : getMadrasaMetadata(madrasaId).catch(() => ({} as Record<string, any>)),
  ]);

  const examSubjectsByExam: Record<string, any[]> = {};
  for (const s of examSubjectsData || []) {
    if (!s?.exam_id) continue;
    if (!examSubjectsByExam[s.exam_id]) examSubjectsByExam[s.exam_id] = [];
    examSubjectsByExam[s.exam_id].push(s);
  }
  const compulsorySubjectsByExam: Record<string, Record<string, boolean>> = {
    ...((examMeta as any)?.exam_compulsory_subjects || {}),
  };
  const failPolicyByExam: Record<string, string> = {};
  for (const [eid, rule] of Object.entries(
    (((examMeta as any)?.exam_evaluation_rules || {}) as Record<string, any>),
  )) {
    if (rule?.fail_policy) failPolicyByExam[eid] = String(rule.fail_policy);
  }
  for (const row of examSettingsData || []) {
    if (!row?.scope_key) continue;
    if (
      row.setting_key === "compulsory_subjects" &&
      row.setting_value &&
      typeof row.setting_value === "object"
    ) {
      compulsorySubjectsByExam[row.scope_key] = row.setting_value;
    } else if (row.setting_key === "evaluation_rules" && row.setting_value?.fail_policy) {
      failPolicyByExam[row.scope_key] = String(row.setting_value.fail_policy);
    }
  }

  const pubFlags = await publicationFlags(readDb, madrasaId, examMeta || {}).catch(() => ({}));
  return computeDashboardExamPassRates(examResultsData || [], {
    gradingConfig: examGradingConfig,
    examSubjectsByExam,
    compulsorySubjectsByExam,
    failPolicyByExam,
    studentClassById: options?.studentClassById,
    unknownExamLabel,
    isExamPublished: (examId, joinedExam) =>
      published(pubFlags, { id: examId, status: joinedExam?.status }),
  }).map(({ exam, passRate }) => ({ exam, passRate }));
}
