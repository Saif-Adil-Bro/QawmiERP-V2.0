import { NextRequest } from "next/server";
import { authenticateMobileRequest, mobileError, mobileSuccess } from "@/lib/mobile-api";
import { toDhakaDateString, toDhakaDateStringFrom } from "@/lib/date-utils";
import { canReadSchoolFinance } from "@/lib/action-authorization";
import { getDashboardFinanceSummary } from "@/lib/finance/dashboard-summary";
import { getFeeMetadata } from "@/lib/fee-store";
import { readJsonStore } from "@/lib/madrasa-store";
import { computeRosterAttendanceTruth } from "@/lib/attendance-truth";
import { computeDashboardExamPassRates } from "@/lib/exam-grading";
import { getStructuredExamGradingConfig } from "@/lib/structured-config";
import { publicationFlags } from "@/lib/portal/exams";
import { published } from "@/lib/portal/rules";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    requireWrite: false,
  });
  if (!auth.ok) return auth.response;

  try {
    const madrasaId = auth.ctx.madrasaId;
    const today = toDhakaDateString();
    const thirtyDaysAgo = toDhakaDateString(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000));

    const [
      { data: rosterStudents },
      { count: teachersCount },
      { count: classesCount },
      { data: todayAttRows },
      finance,
      { data: attendance30Data },
      { data: examResultsData },
      { data: examSubjectsData },
      { data: examSettingsData },
      examGradingConfig,
      metaStore,
    ] = await Promise.all([
      auth.adminClient.from("students").select("id, class_id").eq("madrasa_id", madrasaId),
      auth.adminClient.from("teachers").select("*", { count: "exact", head: true }).eq("madrasa_id", madrasaId),
      auth.adminClient.from("classes").select("*", { count: "exact", head: true }).eq("madrasa_id", madrasaId),
      auth.adminClient.from("attendance").select("student_id, status").eq("madrasa_id", madrasaId).eq("date", today),
      canReadSchoolFinance([auth.ctx.role, ...auth.ctx.roles], auth.ctx.permissions)
        ? getDashboardFinanceSummary(madrasaId, today, {
            adminClient: auth.adminClient,
            fallbackReadFees: (t) =>
              getFeeMetadata(t, {
                slices: ["fee_types", "payments"],
                includeReferencedBillFunds: true,
                through: today,
              }),
          })
        : null,
      auth.adminClient.from("attendance").select("student_id, status").eq("madrasa_id", madrasaId).gte("date", thirtyDaysAgo).lte("date", today),
      auth.adminClient.from("exam_results").select("exam_id, student_id, subject_name, marks_obtained, total_marks, exams(id, title, status)").eq("madrasa_id", madrasaId),
      auth.adminClient
        .from("exam_subjects")
        .select("exam_id, class_id, subject_name, total_marks, pass_marks")
        .eq("madrasa_id", madrasaId)
        .then((r: any) => r, () => ({ data: [] })),
      auth.adminClient
        .from("exam_settings")
        .select("scope_key, setting_key, setting_value")
        .eq("madrasa_id", madrasaId)
        .then((r: any) => r, () => ({ data: [] })),
      getStructuredExamGradingConfig(madrasaId).catch(() => undefined),
      readJsonStore(madrasaId, "meta"),
    ]);

    const activeRoster = rosterStudents || [];
    const rosterIdSet = new Set(activeRoster.map((s: any) => String(s.id)));
    const truth = computeRosterAttendanceTruth(activeRoster, todayAttRows || []);

    const staffMembers = Array.isArray(metaStore.staff_members) ? metaStore.staff_members : [];
    const effectiveTeachersCount = Math.max(teachersCount || 0, staffMembers.length);

    const monthlyMap=finance?.monthlyData ?? {};

    const monthly_income_expense = Object.keys(monthlyMap)
      .sort()
      .slice(-6)
      .map((month) => ({
        month,
        income: monthlyMap[month].income,
        expense: monthlyMap[month].expense,
      }));

    // 30-day attendance breakdown (restricted to active roster students)
    const attCounts = { Present: 0, Absent: 0, Leave: 0, Late: 0 };
    (attendance30Data || []).forEach((a: any) => {
      if (rosterIdSet.size > 0 && a.student_id && !rosterIdSet.has(String(a.student_id))) return;
      if (a.status in attCounts) (attCounts as any)[a.status]++;
    });

    // Exam pass rate (per-student, matching tabulation computeStudentExamSummary)
    const examSubjectsByExam: Record<string, any[]> = {};
    for (const s of examSubjectsData || []) {
      if (!s?.exam_id) continue;
      if (!examSubjectsByExam[s.exam_id]) examSubjectsByExam[s.exam_id] = [];
      examSubjectsByExam[s.exam_id].push(s);
    }
    const compulsorySubjectsByExam: Record<string, Record<string, boolean>> = {
      ...(metaStore.exam_compulsory_subjects || {}),
    };
    const failPolicyByExam: Record<string, string> = {};
    for (const [eid, rule] of Object.entries((metaStore.exam_evaluation_rules || {}) as Record<string, any>)) {
      if (rule?.fail_policy) failPolicyByExam[eid] = String(rule.fail_policy);
    }
    for (const row of examSettingsData || []) {
      if (!row?.scope_key) continue;
      if (row.setting_key === "compulsory_subjects" && row.setting_value && typeof row.setting_value === "object") {
        compulsorySubjectsByExam[row.scope_key] = row.setting_value;
      } else if (row.setting_key === "evaluation_rules" && row.setting_value?.fail_policy) {
        failPolicyByExam[row.scope_key] = String(row.setting_value.fail_policy);
      }
    }
    const studentClassById: Record<string, string | null> = {};
    for (const s of activeRoster) {
      studentClassById[String(s.id)] = s.class_id ? String(s.class_id) : null;
    }
    const pubFlags = await publicationFlags(auth.adminClient, madrasaId, metaStore || {}).catch(
      () => ({})
    );
    const exam_pass_rate = computeDashboardExamPassRates(examResultsData || [], {
      gradingConfig: examGradingConfig,
      examSubjectsByExam,
      compulsorySubjectsByExam,
      failPolicyByExam,
      studentClassById,
      unknownExamLabel: "পরীক্ষা",
      isExamPublished: (examId, joinedExam) =>
        published(pubFlags, { id: examId, status: joinedExam?.status }),
    }).map(({ exam, passRate }) => ({ exam, passRate }));

    return mobileSuccess(
      {
        stats: {
          students_count: truth.totalStudents,
          teachers_count: effectiveTeachersCount,
          classes_count: classesCount || 0,
          today_present: truth.presentCount,
          today_absent: truth.absentCount,
          today_leave: truth.leaveCount,
          today_late: truth.lateCount,
          today_unmarked: truth.unmarkedCount,
          ...(finance
            ? {
                today_income: finance.todayIncome,
                today_expense: finance.todayExpense,
                total_income: finance.totalIncome,
                total_expense: finance.totalExpense,
                net_balance: finance.balance,
                review_balance: finance.reviewBalance,
                review_count: finance.reviewCount,
                ledger_net_balance: finance.ledgerNetBalance,
                expenses_sum: finance.expensesSum,
                bazar_sum: finance.bazarSum,
              }
            : {}),
        },
        charts: {
          ...(finance ? {monthly_income_expense} : {}),
          today_attendance: [
            { name: "উপস্থিত", value: truth.presentCount },
            { name: "অনুপস্থিত", value: truth.absentCount },
            { name: "ছুটি", value: truth.leaveCount },
            { name: "বিলম্ব", value: truth.lateCount },
            { name: "হাজিরা বাকি", value: truth.unmarkedCount },
          ].filter((x) => x.value > 0),
          thirty_day_attendance: [
            { name: "উপস্থিত", value: attCounts.Present },
            { name: "অনুপস্থিত", value: attCounts.Absent },
            { name: "ছুটি", value: attCounts.Leave },
            { name: "বিলম্ব", value: attCounts.Late },
          ].filter((x) => x.value > 0),
          exam_pass_rate,
        },
      },
      "Success",
      undefined,
      200,
      req
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
