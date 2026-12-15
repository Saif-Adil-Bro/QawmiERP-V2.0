import HifzSummaryWidget from "@/components/widgets/HifzSummaryWidget";
import {dashboardHifzSummary} from "@/lib/hifz/widget";
import type {HifzSummary} from "@/lib/hifz-utils";
import { toDhakaDateString } from "@/lib/date-utils";
import { redirect } from "next/navigation";
import { webIdentity } from "@/lib/portal/identity";
import { createClient } from "@/lib/supabase/server";
import { getStaffRoster } from "@/app/actions/staff";
import { getFeeMetadata } from "@/app/actions/fee-management";
import ReportingCharts from "./components/ReportingCharts";
import { getEarlyWarningAlerts } from "@/app/actions/early-warning";
import EarlyWarningWidget from "@/components/EarlyWarningWidget";
import { getPortalRedirectUrl } from "@/lib/role-redirect";
import {readBooks} from "@/lib/finance/read-books";
import {canReadSchoolFinance} from "@/lib/action-authorization";
import {dashboardFinance} from "@/lib/finance/dashboard";
import DashboardViewSwitcher from "./components/DashboardViewSwitcher";
import SetupGuideCard from "@/components/setup/SetupGuideCard";
import PremiumDashboardClient from "./components/PremiumDashboardClient";
import { getFinancialAnomalies, type FinancialAnomalyRecord } from "@/lib/anomaly-detection-service";
import FinancialAnomalyBanner from "@/components/anomalies/FinancialAnomalyBanner";
import SickStudentsWidget from "@/components/widgets/SickStudentsWidget";
import { healthWidget } from "@/lib/student-health/staff";
import { getTenantWidgets } from "@/lib/widgets/service";
import type { WidgetConfigItem } from "@/lib/widgets/types";
import { computeAttendanceTruthFromCount } from "@/lib/attendance-truth";
import { getPersistedSchedulerHeartbeat, type PersistedSchedulerHeartbeat } from "@/lib/automation/in-app-scheduler";
import SchedulerDeadManAlert from "@/components/automation/SchedulerDeadManAlert";
import { getScheduledBackupStatus, type ScheduledBackupStatus } from "@/lib/backup/scheduled-backup-service";
import ScheduledBackupAlert from "@/components/backup/ScheduledBackupAlert";
import { resolveServerBranchScope } from "@/lib/branches-server";
import { isMissingBranchSchemaError, matchesBranchScope, type BranchScope } from "@/lib/branches";
import BranchScopeBadge from "@/components/branches/BranchScopeBadge";
import PrayerTimesWidget from "@/components/widgets/PrayerTimesWidget";
import { getPrayerTimesConfig } from "@/app/actions/prayer-times";
import {
  addDaysIso,
  calculatePrayerTimesForDate,
  DEFAULT_PRAYER_TIMES_CONFIG,
} from "@/lib/prayer-times";
import { autoMarkHolidayAttendanceForDate } from "@/lib/automation/attendance-cron-service";



export default async function DashboardPage() {
  // Reuse the layout's verified session (including secondary roles). A missing
  // or ambiguous raw profile join must not turn a real clinic into an empty dashboard.
  const [identity, supabase] = await Promise.all([webIdentity(), createClient()]);
  if (!identity) return <div className="p-8">ড্যাশবোর্ডে প্রবেশ করতে অনুগ্রহ করে লগইন করুন।</div>;
  const { user, userRow: profile } = identity;
  let madrasaName: string | null = null, error: { message?: string } | undefined;
  const targetUrl = getPortalRedirectUrl(profile.role, identity.perms.roles);
  if (targetUrl !== "/dashboard") {
    redirect(targetUrl);
  }

  const { getEffectiveBlockedModulesForUser } = await import("@/lib/module-access-server");
  const {
    findFirstAllowedRoute,
    getDashboardWidgetAccess,
    isRouteBlocked,
    MODULE_BLOCKED_PATH,
  } = await import("@/lib/module-access");
  const moduleAccess = await getEffectiveBlockedModulesForUser(identity.tenant, user.id);
  if (isRouteBlocked("/dashboard", moduleAccess.effectiveBlocked)) {
    const roles = [
      profile.role,
      identity.perms.profile.primaryRole,
      ...identity.perms.roles,
    ].filter(Boolean) as string[];
    const firstAllowed = findFirstAllowedRoute(moduleAccess.effectiveBlocked, {
      roles,
      permissions: identity.perms.summary.effectivePermissions,
    });
    redirect(firstAllowed || MODULE_BLOCKED_PATH);
  }

  const widgetAccess = getDashboardWidgetAccess(moduleAccess.effectiveBlocked);

  const financeAllowed =
    widgetAccess.financeSummary &&
    canReadSchoolFinance(
      [profile.role, identity.perms.profile.primaryRole, ...identity.perms.roles],
      identity.perms.summary.effectivePermissions
    );
  let studentsCount = 0;
  let teachersCount = 0;
  let classesCount = 0;
  let todayPresent = 0;
  let todayAbsent = 0;
  let todayLate = 0;
  let todayLeave = 0;
  let todayUnmarked = 0;
  let financeLoaded=false;
  let todayIncome = 0;
  let todayExpense = 0;
  let totalIncome = 0, fundBalance = 0;
  let totalExpense = 0;
  let expensesSum = 0;
  let bazarSum = 0;
  let incomeExpenseData: any[] = [];
  let attendanceData: any[] = [];
  let todayAttendanceData: any[] = [];
  let examPassRateData: any[] = [];
  let earlyWarningData: any = { attendance_alerts: [], exam_drop_alerts: [], total_critical_students: 0, checked_at: "" };
  let anomaliesData: FinancialAnomalyRecord[] = [];

  let hifzSummary:HifzSummary|null=null;
  let health: Awaited<ReturnType<typeof healthWidget>> = null;
  let dashboardWidgets: WidgetConfigItem[] = [];

  let branchScope: BranchScope | null = null;
  if (profile?.madrasa_id) {
    branchScope = await resolveServerBranchScope({
      madrasaId: profile.madrasa_id,
      roles: [profile.role, identity.perms.profile.primaryRole, ...identity.perms.roles],
      userRow: profile,
      dbClient: identity.db,
    }).catch(() => null);
  }

  try {
    const today = toDhakaDateString();
    const emptyEarlyWarning = {
      attendance_alerts: [],
      exam_drop_alerts: [],
      total_critical_students: 0,
      checked_at: "",
    };
    const earlyWarningPromise = widgetAccess.earlyWarningWidget
      ? getEarlyWarningAlerts().catch(() => emptyEarlyWarning)
      : Promise.resolve(emptyEarlyWarning);
    const anomaliesPromise =
      widgetAccess.anomaliesWidget && financeAllowed && profile?.madrasa_id
        ? getFinancialAnomalies(profile.madrasa_id, { limit: 20 }).catch(() => [])
        : Promise.resolve([]);
    const widgetsPromise = profile?.madrasa_id
      ? getTenantWidgets(profile.madrasa_id).catch(() => [])
      : Promise.resolve([]);

    if (profile?.madrasa_id) {
      const needAttendanceQueries =
        widgetAccess.attendanceCard || widgetAccess.attendanceChart;
      const needRosterQuery = widgetAccess.studentsCard || needAttendanceQueries;

      if (needAttendanceQueries) {
        await autoMarkHolidayAttendanceForDate({
          madrasaId: profile.madrasa_id,
          date: today,
          trigger: "lazy",
          actorId: user.id,
        }).catch(() => null);
      }

      const isSingleBranchFilter = Boolean(
        branchScope && branchScope.activeBranchId !== "all"
      );

      const countTableForBranch = async (
        table: "students" | "teachers" | "classes",
        enabled: boolean
      ): Promise<number> => {
        if (!enabled) return 0;
        let query = supabase
          .from(table)
          .select("id", { count: "exact", head: true })
          .eq("madrasa_id", profile.madrasa_id);

        if (isSingleBranchFilter && branchScope) {
          if (
            branchScope.mainBranchId &&
            branchScope.activeBranchId === branchScope.mainBranchId
          ) {
            query = query.or(
              `branch_id.eq.${branchScope.activeBranchId},branch_id.is.null`
            );
          } else {
            query = query.eq("branch_id", branchScope.activeBranchId);
          }
        }

        const res = await query;
        if (
          res.error &&
          isSingleBranchFilter &&
          isMissingBranchSchemaError(res.error)
        ) {
          const fallback = await supabase
            .from(table)
            .select("id", { count: "exact", head: true })
            .eq("madrasa_id", profile.madrasa_id);
          return Number(fallback.count || 0);
        }
        return Number(res.count || 0);
      };

      const fetchAttendanceForBranch = async (
        enabled: boolean,
        rangeStart?: string
      ) => {
        if (!enabled) return { data: [] as any[] };
        const buildQuery = (columns: string) => {
          let q = supabase
            .from("attendance")
            .select(columns)
            .eq("madrasa_id", profile.madrasa_id);
          if (rangeStart) {
            q = q.gte("date", rangeStart).lte("date", today);
          } else {
            q = q.eq("date", today);
          }
          return q;
        };

        if (!isSingleBranchFilter) {
          const res = await buildQuery("student_id, status");
          return { data: (res.data || []) as any[] };
        }

        const res = await buildQuery(
          "student_id, status, students!inner(branch_id)"
        );
        if (res.error && isMissingBranchSchemaError(res.error)) {
          const fallback = await buildQuery("student_id, status");
          return { data: (fallback.data || []) as any[] };
        }
        return { data: (res.data || []) as any[] };
      };

      const thirtyDaysAgo = toDhakaDateString(
        new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
      );

      // Independent widgets remain available even when an unrelated statistics query fails.
      const [widgets, hifzData, healthData, { data: school }, stats] = await Promise.all([
        widgetsPromise,
        widgetAccess.hifzWidget ? dashboardHifzSummary(identity).catch(()=>null) : Promise.resolve(null),
        widgetAccess.sickStudentsWidget ? healthWidget({ tenant: identity.tenant, actor: user.id }) : Promise.resolve(null),
        supabase.from("madrasas").select("name").eq("id", identity.tenant).maybeSingle(),
        Promise.all([
          earlyWarningPromise,
          anomaliesPromise,
          countTableForBranch("students", needRosterQuery),
          countTableForBranch("teachers", widgetAccess.staffCard),
          countTableForBranch("classes", widgetAccess.classesCard),
          fetchAttendanceForBranch(needAttendanceQueries),

          financeAllowed ? readBooks(identity.tenant,getFeeMetadata).then(b=>dashboardFinance(b,today)).catch(()=>null) : null,
          fetchAttendanceForBranch(widgetAccess.attendanceChart, thirtyDaysAgo),
          widgetAccess.examsChart
            ? supabase.from("exam_results").select("marks_obtained, total_marks, exams(title)").eq("madrasa_id", profile.madrasa_id)
            : Promise.resolve({ data: [] as any[] }),
          widgetAccess.staffCard ? getStaffRoster().catch(()=>[]) : Promise.resolve([]),
        ]).then(data => ({ ok: true as const, data }), error => ({ ok: false as const, error })),
      ]);
      dashboardWidgets = widgets;
      health = healthData; hifzSummary=hifzData;
      madrasaName = school?.name ?? null;
      if (!stats.ok) throw stats.error;
      const [
        alerts,
        anomalies,
        scopedStudentsCount,
        scopedTeachersCount,
        scopedClassesCount,
        { data: rawTodayAttRows },

        finance,
        { data: rawAttendanceAllData },
        { data: examResultsData },
        staffFullData,
      ] = stats.data;
      earlyWarningData = {
        ...alerts,
        attendance_alerts: widgetAccess.attendanceChart
          ? alerts?.attendance_alerts || []
          : [],
        exam_drop_alerts: widgetAccess.examsChart
          ? alerts?.exam_drop_alerts || []
          : [],
      };
      anomaliesData = anomalies;

      const filterAttendanceByActiveBranch = (list: any[] | null | undefined): any[] => {
        const items = list || [];
        if (!isSingleBranchFilter || !branchScope) return items;
        return items.filter((item) => {
          const joined = item?.students;
          const studentBranchId = Array.isArray(joined)
            ? joined[0]?.branch_id
            : joined?.branch_id;
          if (joined === undefined) return true;
          return matchesBranchScope(
            studentBranchId,
            branchScope.activeBranchId,
            branchScope.mainBranchId
          );
        });
      };

      const todayAttRows = filterAttendanceByActiveBranch(rawTodayAttRows);
      const attendanceAllData = filterAttendanceByActiveBranch(rawAttendanceAllData);

      const truth = computeAttendanceTruthFromCount(scopedStudentsCount, todayAttRows);

      studentsCount = widgetAccess.studentsCard ? truth.totalStudents : 0;
      const staffMembers = staffFullData;
      teachersCount = widgetAccess.staffCard
        ? isSingleBranchFilter
          ? scopedTeachersCount
          : Math.max(scopedTeachersCount, staffMembers.length)
        : 0;
      classesCount = widgetAccess.classesCard ? scopedClassesCount : 0;
      todayPresent = widgetAccess.attendanceCard || widgetAccess.attendanceChart ? truth.presentCount : 0;
      todayAbsent = widgetAccess.attendanceCard || widgetAccess.attendanceChart ? truth.absentCount : 0;
      todayLate = widgetAccess.attendanceCard || widgetAccess.attendanceChart ? truth.lateCount : 0;
      todayLeave = widgetAccess.attendanceCard || widgetAccess.attendanceChart ? truth.leaveCount : 0;
      todayUnmarked = widgetAccess.attendanceCard || widgetAccess.attendanceChart ? truth.unmarkedCount : 0;


      financeLoaded=!!finance;
      if (!finance && financeAllowed) error={message:'আর্থিক হিসাব অনুপলব্ধ। নিচের আর্থিক সংখ্যাগুলি ব্যবহার করবেন না।'};
      else if(finance) ({totalIncome,totalExpense,todayIncome,todayExpense,expensesSum,bazarSum,balance:fundBalance}=finance);
      const monthlyData=finance?.monthlyData || {};

      // Process Attendance Rate (restricted to active branch students)
      let presentTotal = 0;
      let absentTotal = 0;
      let leaveTotal = 0;
      let lateTotal = 0;
      attendanceAllData.forEach((a: any) => {
        if (a.status === 'Present') presentTotal++;
        else if (a.status === 'Absent') absentTotal++;
        else if (a.status === 'Leave') leaveTotal++;
        else if (a.status === 'Late') lateTotal++;
      });

      // Process Exam Pass Rate
      const examStats: Record<string, { total: number; passed: number }> = {};
      (examResultsData || []).forEach((r: any) => {
        const examName = r.exams?.title || 'অজানা পরীক্ষা';
        if (!examStats[examName]) examStats[examName] = { total: 0, passed: 0 };
        examStats[examName].total++;
        const percent = (Number(r.marks_obtained) / Number(r.total_marks)) * 100;
        if (percent >= 33) {
          examStats[examName].passed++;
        }
      });
      
      incomeExpenseData = Object.keys(monthlyData).sort().map(month => ({
        month,
        income: monthlyData[month].income,
        expense: monthlyData[month].expense
      })).slice(-6); // last 6 months

      todayAttendanceData = [
        { name: 'উপস্থিত', value: todayPresent },
        { name: 'অনুপস্থিত', value: todayAbsent },
        { name: 'ছুটি', value: todayLeave },
        { name: 'বিলম্ব', value: todayLate },
        { name: 'হাজিরা বাকি', value: todayUnmarked },
      ].filter(d => d.value > 0);

      attendanceData = [
        { name: 'উপস্থিত', value: presentTotal },
        { name: 'ছুটি', value: leaveTotal },
        { name: 'বিলম্ব', value: lateTotal },
        { name: 'অনুপস্থিত', value: absentTotal },
      ].filter(d => d.value > 0);

      examPassRateData = Object.keys(examStats).map(exam => ({
        exam,
        passRate: (examStats[exam].passed / examStats[exam].total) * 100
      }));

    }
  } catch (err: any) {
    error = { message: err?.message };
  }

  const allUserRoles = [
    String(profile.role || "").toLowerCase(),
    String(identity.perms.profile.primaryRole || "").toLowerCase(),
    ...identity.perms.roles.map((r) => String(r).toLowerCase()),
  ];
  const isDirectorOrAdmin = allUserRoles.some((r) =>
    ["super_admin", "admin", "muhtamim", "naib_muhtamim"].includes(r)
  );
  let schedulerHeartbeat: PersistedSchedulerHeartbeat | null = null;
  let scheduledBackupStatus: ScheduledBackupStatus | null = null;
  if (isDirectorOrAdmin && profile.madrasa_id) {
    [schedulerHeartbeat, scheduledBackupStatus] = await Promise.all([
      widgetAccess.schedulerAlert
        ? getPersistedSchedulerHeartbeat(profile.madrasa_id).catch(() => null)
        : Promise.resolve(null),
      widgetAccess.backupAlert
        ? getScheduledBackupStatus(profile.madrasa_id).catch(() => null)
        : Promise.resolve(null),
    ]);
  }

  const todayForPrayer = toDhakaDateString();
  const prayerConfig = profile?.madrasa_id
    ? await getPrayerTimesConfig(profile.madrasa_id).catch(() => ({
        ...DEFAULT_PRAYER_TIMES_CONFIG,
      }))
    : { ...DEFAULT_PRAYER_TIMES_CONFIG };
  const todayPrayerTimes = calculatePrayerTimesForDate({
    date: todayForPrayer,
    config: prayerConfig,
  });
  const tomorrowPrayerTimes = calculatePrayerTimesForDate({
    date: addDaysIso(todayForPrayer, 1),
    config: prayerConfig,
  });

  const hasAnyVisibleChart =
    widgetAccess.financeChart ||
    widgetAccess.attendanceChart ||
    widgetAccess.examsChart;

  return (
    <DashboardViewSwitcher
      stats={{
        studentsCount,
        teachersCount,
        classesCount,
        todayPresent,
        todayAbsent,
        todayIncome,
        todayExpense,
        totalIncome,
        totalExpense,
        expensesSum,
        bazarSum,
      }}
    >
      <SetupGuideCard />
      <PremiumDashboardClient
        showFinance={financeAllowed && financeLoaded}
        financeIsMadrasaWide={Boolean(
          branchScope && branchScope.isMultiBranch && branchScope.activeBranchId !== "all"
        )}
        prayerTimesNode={
          <PrayerTimesWidget
            initialConfig={prayerConfig}
            initialTodayTimes={todayPrayerTimes}
            initialTomorrowFajrMinutes={tomorrowPrayerTimes.minutes.fajr}
            canEditSettings={Boolean(isDirectorOrAdmin)}
          />
        }
        todayPrayerTimes={todayPrayerTimes}
        schedulerAlertNode={
          <div className="space-y-3">
            {branchScope && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <BranchScopeBadge
                  activeBranchId={branchScope.activeBranchId}
                  activeBranchLabel={branchScope.activeBranchLabel}
                  isMultiBranch={branchScope.isMultiBranch}
                />
              </div>
            )}
            {isDirectorOrAdmin && (
              <>
                {widgetAccess.schedulerAlert && (
                  <SchedulerDeadManAlert heartbeat={schedulerHeartbeat} showLink={true} />
                )}
                {widgetAccess.backupAlert && (
                  <ScheduledBackupAlert status={scheduledBackupStatus} showLink={true} />
                )}
              </>
            )}
          </div>
        }
        hifzSummaryNode={
          widgetAccess.hifzWidget && hifzSummary ? (
            <HifzSummaryWidget summary={hifzSummary} />
          ) : null
        }
        sickStudentsNode={
          widgetAccess.sickStudentsWidget &&
          health &&
          dashboardWidgets.find((w) => w.id === "builtin-sick-students")?.enabled !== false ? (
            <SickStudentsWidget summary={health} tenant={profile.madrasa_id} actor={user.id} />
          ) : null
        }
        profile={{
          full_name: profile?.full_name,
          role: profile?.role,
          madrasa_name: madrasaName,
        }}
        stats={{
          studentsCount,
          teachersCount,
          classesCount,
          todayPresent,
          todayAbsent,
          todayLate,
          todayLeave,
          todayUnmarked,
          todayIncome,
          todayExpense,
          totalIncome,
          fundBalance,
          totalExpense,
          expensesSum,
          bazarSum,
        }}
        widgets={dashboardWidgets}
        errorMessage={error?.message || null}
        earlyWarningNode={
          widgetAccess.earlyWarningWidget ? (
            <EarlyWarningWidget initialData={earlyWarningData} isTeacherView={false} />
          ) : null
        }
        anomalyBannerNode={
          widgetAccess.anomaliesWidget ? (
            <FinancialAnomalyBanner anomalies={anomaliesData} />
          ) : null
        }
        chartsNode={
          hasAnyVisibleChart ? (
            <ReportingCharts
              incomeExpenseData={incomeExpenseData}
              attendanceData={attendanceData}
              todayAttendanceData={todayAttendanceData}
              examPassRateData={examPassRateData}
              showFinance={widgetAccess.financeChart}
              showAttendance={widgetAccess.attendanceChart}
              showExams={widgetAccess.examsChart}
            />
          ) : null
        }
      />
    </DashboardViewSwitcher>
  );

}
