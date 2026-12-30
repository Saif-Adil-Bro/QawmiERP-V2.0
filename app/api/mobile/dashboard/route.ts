import { NextRequest } from "next/server";
import { authenticateMobileRequest, mobileError, mobileSuccess } from "@/lib/mobile-api";
import { toDhakaDateString } from "@/lib/date-utils";
import { canReadSchoolFinance } from "@/lib/action-authorization";
import { getDashboardFinanceSummary } from "@/lib/finance/dashboard-summary";
import {
  getDashboardAttendance30dSummary,
  getDashboardExamPassSummary,
} from "@/lib/dashboard-summaries";
import { getFeeMetadata } from "@/lib/fee-store";
import { readJsonStore } from "@/lib/madrasa-store";
import { computeRosterAttendanceTruth } from "@/lib/attendance-truth";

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

    const { applyActiveFilter } = await import("@/lib/soft-delete");
    const [
      { data: rosterStudents },
      { count: teachersCount },
      { count: classesCount },
      { data: todayAttRows },
      finance,
      metaStore,
    ] = await Promise.all([
      applyActiveFilter(auth.adminClient.from("students").select("id, class_id").eq("madrasa_id", madrasaId)),
      applyActiveFilter(auth.adminClient.from("teachers").select("*", { count: "exact", head: true }).eq("madrasa_id", madrasaId)),
      applyActiveFilter(auth.adminClient.from("classes").select("*", { count: "exact", head: true }).eq("madrasa_id", madrasaId)),
      applyActiveFilter(auth.adminClient.from("attendance").select("student_id, status").eq("madrasa_id", madrasaId).eq("date", today)),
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
      readJsonStore(madrasaId, "meta"),
    ]);

    const activeRoster = rosterStudents || [];
    const rosterIdSet = new Set<string>(activeRoster.map((s: any) => String(s.id)));
    const studentClassById: Record<string, string | null> = {};
    for (const s of activeRoster) {
      studentClassById[String(s.id)] = s.class_id ? String(s.class_id) : null;
    }

    const [att30Summary, exam_pass_rate] = await Promise.all([
      getDashboardAttendance30dSummary(madrasaId, today, thirtyDaysAgo, {
        adminClient: auth.adminClient,
        activeRosterIds: rosterIdSet,
      }),
      // Published exams only (enforced via dashboard_exam_pass_summary RPC & fail-soft published filter)
      getDashboardExamPassSummary(madrasaId, {
        adminClient: auth.adminClient,
        meta: metaStore || {},
        studentClassById,
        unknownExamLabel: "পরীক্ষা",
      }),
    ]);

    const truth = computeRosterAttendanceTruth(activeRoster, todayAttRows || []);

    const staffMembers = Array.isArray(metaStore.staff_members) ? metaStore.staff_members : [];
    const effectiveTeachersCount = Math.max(teachersCount || 0, staffMembers.length);

    const monthlyMap = finance?.monthlyData ?? {};

    const monthly_income_expense = Object.keys(monthlyMap)
      .sort()
      .slice(-6)
      .map((month) => ({
        month,
        income: monthlyMap[month].income,
        expense: monthlyMap[month].expense,
      }));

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
          ...(finance ? { monthly_income_expense } : {}),
          today_attendance: [
            { name: "উপস্থিত", value: truth.presentCount },
            { name: "অনুপস্থিত", value: truth.absentCount },
            { name: "ছুটি", value: truth.leaveCount },
            { name: "বিলম্ব", value: truth.lateCount },
            { name: "হাজিরা বাকি", value: truth.unmarkedCount },
          ].filter((x) => x.value > 0),
          thirty_day_attendance: [
            { name: "উপস্থিত", value: att30Summary.present },
            { name: "অনুপস্থিত", value: att30Summary.absent },
            { name: "ছুটি", value: att30Summary.leave },
            { name: "বিলম্ব", value: att30Summary.late },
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
