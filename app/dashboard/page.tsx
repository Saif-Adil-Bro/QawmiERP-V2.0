import { Suspense } from "react";
import HifzSummaryWidget from "@/components/widgets/HifzSummaryWidget";
import {dashboardHifzSummary} from "@/lib/hifz/widget";
import type {HifzSummary} from "@/lib/hifz-utils";
import { toDhakaDateString } from "@/lib/date-utils";
import { redirect } from "next/navigation";
import { webIdentity, hasRole } from "@/lib/portal/identity";
import { studentRoles, teacherRoles, published } from "@/lib/portal/rules";
import { publicationFlags } from "@/lib/portal/exams";
import { getMadrasaMetadata } from "@/lib/sessions";
import { createClient } from "@/lib/supabase/server";
import { getStaffRoster } from "@/app/actions/staff";
import { getFeeMetadata } from "@/app/actions/fee-management";
import ReportingCharts from "./components/ReportingCharts";
import { getEarlyWarningAlerts } from "@/app/actions/early-warning";
import EarlyWarningWidget from "@/components/EarlyWarningWidget";
import { getPortalRedirectUrl } from "@/lib/role-redirect";
import { canReadSchoolFinance, MODULE_POLICIES } from "@/lib/action-authorization";
import { getDashboardFinanceSummary } from "@/lib/finance/dashboard-summary";
import DashboardViewSwitcher from "./components/DashboardViewSwitcher";
import SetupGuideCard from "@/components/setup/SetupGuideCard";
import PremiumDashboardClient from "./components/PremiumDashboardClient";
import { getFinancialAnomalies, type FinancialAnomalyRecord } from "@/lib/anomaly-detection-service";
import FinancialAnomalyBanner from "@/components/anomalies/FinancialAnomalyBanner";
import SickStudentsWidget from "@/components/widgets/SickStudentsWidget";
import { healthWidget } from "@/lib/student-health/staff";
import { HEALTH_ROLES } from "@/lib/student-health/model";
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
import { computeDashboardExamPassRates } from "@/lib/exam-grading";
import { getStructuredExamGradingConfig } from "@/lib/structured-config";

async function DashboardEarlyWarningSection({
  promise,
  showAttendance,
  showExams,
}: {
  promise: Promise<any>;
  showAttendance: boolean;
  showExams: boolean;
}) {
  const alerts = await promise;
  const earlyWarningData = {
    ...alerts,
    attendance_alerts: showAttendance ? alerts?.attendance_alerts || [] : [],
    exam_drop_alerts: showExams ? alerts?.exam_drop_alerts || [] : [],
  };
  return <EarlyWarningWidget initialData={earlyWarningData} isTeacherView={false} />;
}

async function DashboardAnomalyBannerSection({
  promise,
}: {
  promise: Promise<FinancialAnomalyRecord[]>;
}) {
  const anomalies = await promise;
  return <FinancialAnomalyBanner anomalies={anomalies} />;
}

async function DashboardHifzSummarySection({
  promise,
}: {
  promise: Promise<HifzSummary | null>;
}) {
  const hifzSummary = await promise;
  return hifzSummary ? <HifzSummaryWidget summary={hifzSummary} /> : null;
}

async function DashboardSickStudentsSection({
  promise,
  tenant,
  actor,
}: {
  promise: Promise<Awaited<ReturnType<typeof healthWidget>>>;
  tenant: string;
  actor: string;
}) {
  const health = await promise;
  return health ? <SickStudentsWidget summary={health} tenant={tenant} actor={actor} /> : null;
}

async function DashboardSchedulerAlertsSection({
  heartbeatPromise,
  backupPromise,
  showScheduler,
  showBackup,
}: {
  heartbeatPromise: Promise<PersistedSchedulerHeartbeat | null>;
  backupPromise: Promise<ScheduledBackupStatus | null>;
  showScheduler: boolean;
  showBackup: boolean;
}) {
  const [schedulerHeartbeat, scheduledBackupStatus] = await Promise.all([
    heartbeatPromise,
    backupPromise,
  ]);
  return (
    <>
      {showScheduler && (
        <SchedulerDeadManAlert heartbeat={schedulerHeartbeat} showLink={true} />
      )}
      {showBackup && (
        <ScheduledBackupAlert status={scheduledBackupStatus} showLink={true} />
      )}
    </>
  );
}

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

  const allUserRoles = [
    String(profile.role || "").toLowerCase(),
    String(identity.perms.profile.primaryRole || "").toLowerCase(),
    ...identity.perms.roles.map((r) => String(r).toLowerCase()),
  ];
  const isDirectorOrAdmin = allUserRoles.some((r) =>
    ["super_admin", "admin", "muhtamim", "naib_muhtamim"].includes(r)
  );

  const hifzPolicy = MODULE_POLICIES.hifz;
  const canRenderHifzWidget = Boolean(
    widgetAccess.hifzWidget &&
      profile?.madrasa_id &&
      !hasRole(identity, [...studentRoles, ...teacherRoles]) &&
      (hasRole(identity, hifzPolicy.roles || []) ||
        hifzPolicy.permissions?.some((p) =>
          identity.perms.summary.effectivePermissions.includes(p)
        ))
  );
  const canRenderHealthWidget = Boolean(
    widgetAccess.sickStudentsWidget &&
      profile?.madrasa_id &&
      hasRole(identity, HEALTH_ROLES) &&
      !hasRole(identity, studentRoles)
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
  let reviewBalance = 0, reviewCount = 0;
  let totalExpense = 0;
  let expensesSum = 0;
  let bazarSum = 0;
  let incomeExpenseData: any[] = [];
  let attendanceData: any[] = [];
  let todayAttendanceData: any[] = [];
  let examPassRateData: any[] = [];
  let dashboardWidgets: WidgetConfigItem[] = [];
  let branchScope: BranchScope | null = null;
  let prayerConfig = { ...DEFAULT_PRAYER_TIMES_CONFIG };

  const today = toDhakaDateString();
  const emptyEarlyWarning = {
    attendance_alerts: [],
    exam_drop_alerts: [],
    total_critical_students: 0,
    checked_at: "",
  };

  // Start secondary/heavy widget fetches immediately in parallel, then stream them via
  // React Suspense so First Paint is never blocked by alerts, Hifz, health, or setup checks.
  const earlyWarningPromise = widgetAccess.earlyWarningWidget
    ? getEarlyWarningAlerts().catch(() => emptyEarlyWarning)
    : Promise.resolve(emptyEarlyWarning);
  const anomaliesPromise =
    widgetAccess.anomaliesWidget && financeAllowed && profile?.madrasa_id
      ? getFinancialAnomalies(profile.madrasa_id, { limit: 20 }).catch(() => [])
      : Promise.resolve([] as FinancialAnomalyRecord[]);
  const hifzPromise = canRenderHifzWidget
    ? dashboardHifzSummary(identity).catch(() => null)
    : Promise.resolve(null);
  const healthPromise = canRenderHealthWidget
    ? healthWidget({ tenant: identity.tenant, actor: user.id }).catch(() => null)
    : Promise.resolve(null);
  const schedulerHeartbeatPromise =
    isDirectorOrAdmin && profile?.madrasa_id && widgetAccess.schedulerAlert
      ? getPersistedSchedulerHeartbeat(profile.madrasa_id).catch(() => null)
      : Promise.resolve(null);
  const scheduledBackupStatusPromise =
    isDirectorOrAdmin && profile?.madrasa_id && widgetAccess.backupAlert
      ? getScheduledBackupStatus(profile.madrasa_id).catch(() => null)
      : Promise.resolve(null);

  const widgetsPromise = profile?.madrasa_id
    ? getTenantWidgets(profile.madrasa_id).catch(() => [])
    : Promise.resolve([] as WidgetConfigItem[]);
  const prayerConfigPromise = profile?.madrasa_id
    ? getPrayerTimesConfig(profile.madrasa_id).catch(() => ({
        ...DEFAULT_PRAYER_TIMES_CONFIG,
      }))
    : Promise.resolve({ ...DEFAULT_PRAYER_TIMES_CONFIG });

  try {
    if (profile?.madrasa_id) {
      const needAttendanceQueries =
        widgetAccess.attendanceCard || widgetAccess.attendanceChart;
      const needRosterQuery = widgetAccess.studentsCard || needAttendanceQueries;
      const thirtyDaysAgo = toDhakaDateString(
        new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
      );

      // Start branch scope & holiday auto-mark concurrently with branch-independent queries
      // (madrasa name, widgets, prayer times, finance books, exam results, staff roster).
      const branchScopePromise = resolveServerBranchScope({
        madrasaId: profile.madrasa_id,
        roles: [profile.role, identity.perms.profile.primaryRole, ...identity.perms.roles],
        userRow: profile,
        dbClient: identity.db,
      }).catch(() => null);

      const holidayAutoMarkPromise = needAttendanceQueries
        ? autoMarkHolidayAttendanceForDate({
            madrasaId: profile.madrasa_id,
            date: today,
            trigger: "lazy",
            actorId: user.id,
          }).catch(() => null)
        : Promise.resolve(null);

      const branchStatsPromise = branchScopePromise.then(async (resolvedBranchScope) => {
        const isSingleBranchFilter = Boolean(
          resolvedBranchScope && resolvedBranchScope.activeBranchId !== "all"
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

          if (isSingleBranchFilter && resolvedBranchScope) {
            if (
              resolvedBranchScope.mainBranchId &&
              resolvedBranchScope.activeBranchId === resolvedBranchScope.mainBranchId
            ) {
              query = query.or(
                `branch_id.eq.${resolvedBranchScope.activeBranchId},branch_id.is.null`
              );
            } else {
              query = query.eq("branch_id", resolvedBranchScope.activeBranchId);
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

        const [
          scopedStudentsCount,
          scopedTeachersCount,
          scopedClassesCount,
          attendancePair,
        ] = await Promise.all([
          countTableForBranch("students", needRosterQuery),
          countTableForBranch("teachers", widgetAccess.staffCard),
          countTableForBranch("classes", widgetAccess.classesCard),
          holidayAutoMarkPromise.then(() =>
            Promise.all([
              fetchAttendanceForBranch(needAttendanceQueries),
              fetchAttendanceForBranch(widgetAccess.attendanceChart, thirtyDaysAgo),
            ])
          ),
        ]);

        return {
          resolvedBranchScope,
          isSingleBranchFilter,
          scopedStudentsCount,
          scopedTeachersCount,
          scopedClassesCount,
          rawTodayAttRows: attendancePair[0].data,
          rawAttendanceAllData: attendancePair[1].data,
        };
      });

      // Independent widgets & prayer config remain available even when an unrelated statistics query fails.
      const [widgets, resolvedPrayerConfig, { data: school }, stats] = await Promise.all([
        widgetsPromise,
        prayerConfigPromise,
        supabase.from("madrasas").select("name").eq("id", identity.tenant).maybeSingle(),
        Promise.all([
          branchStatsPromise,
          financeAllowed
            ? getDashboardFinanceSummary(identity.tenant, today, {
                fallbackReadFees: (t) =>
                  getFeeMetadata(t, {
                    slices: ["fee_types", "payments"],
                    includeReferencedBillFunds: true,
                    through: today,
                  }),
              }).catch(() => null)
            : Promise.resolve(null),
          widgetAccess.examsChart
            ? Promise.all([
                supabase
                  .from("exam_results")
                  .select("exam_id, student_id, subject_name, marks_obtained, total_marks, exams(id, title, status), students(class_id)")
                  .eq("madrasa_id", profile.madrasa_id),
                supabase
                  .from("exam_subjects")
                  .select("exam_id, class_id, subject_name, total_marks, pass_marks")
                  .eq("madrasa_id", profile.madrasa_id),
                getStructuredExamGradingConfig(profile.madrasa_id).catch(() => undefined),
                supabase
                  .from("exam_settings")
                  .select("scope_key, setting_key, setting_value")
                  .eq("madrasa_id", profile.madrasa_id)
                  .in("setting_key", ["compulsory_subjects", "evaluation_rules"]),
                getMadrasaMetadata(profile.madrasa_id).catch(() => ({} as Record<string, any>)),
              ])
            : Promise.resolve([
                { data: [] as any[] },
                { data: [] as any[] },
                undefined,
                { data: [] as any[] },
                {} as Record<string, any>,
              ] as const),
          widgetAccess.staffCard ? getStaffRoster().catch(()=>[]) : Promise.resolve([]),
        ]).then(data => ({ ok: true as const, data }), error => ({ ok: false as const, error })),
      ]);
      dashboardWidgets = widgets;
      prayerConfig = resolvedPrayerConfig;
      madrasaName = school?.name ?? null;
      if (!stats.ok) {
        branchScope = await branchScopePromise;
        throw stats.error;
      }
      const [
        branchStats,
        finance,
        examChartBundle,
        staffFullData,
      ] = stats.data;
      const [
        { data: examResultsData },
        { data: examSubjectsData },
        examGradingConfig,
        { data: examSettingsData },
        examMeta,
      ] = examChartBundle;
      branchScope = branchStats.resolvedBranchScope;
      const {
        isSingleBranchFilter,
        scopedStudentsCount,
        scopedTeachersCount,
        scopedClassesCount,
        rawTodayAttRows,
        rawAttendanceAllData,
      } = branchStats;

      const filterAttendanceByActiveBranch = (list: any[] | null | undefined): any[] => {
        const items = list || [];
        const activeBranchScope = branchScope;
        if (!isSingleBranchFilter || !activeBranchScope) return items;
        return items.filter((item) => {
          const joined = item?.students;
          const studentBranchId = Array.isArray(joined)
            ? joined[0]?.branch_id
            : joined?.branch_id;
          if (joined === undefined) return true;
          return matchesBranchScope(
            studentBranchId,
            activeBranchScope.activeBranchId,
            activeBranchScope.mainBranchId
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
      else if(finance) ({totalIncome,totalExpense,todayIncome,todayExpense,expensesSum,bazarSum,balance:fundBalance,reviewBalance,reviewCount}=finance);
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

      // Process Exam Pass Rate (per-student, published exams only, matching tabulation computeStudentExamSummary)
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
        (((examMeta as any)?.exam_evaluation_rules || {}) as Record<string, any>)
      )) {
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
      const pubFlags = widgetAccess.examsChart
        ? await publicationFlags(supabase, profile.madrasa_id, examMeta || {}).catch(() => ({}))
        : {};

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

      examPassRateData = computeDashboardExamPassRates(examResultsData || [], {
        gradingConfig: examGradingConfig,
        examSubjectsByExam,
        compulsorySubjectsByExam,
        failPolicyByExam,
        unknownExamLabel: "অজানা পরীক্ষা",
        isExamPublished: (examId, joinedExam) =>
          published(pubFlags, { id: examId, status: joinedExam?.status }),
      }).map(({ exam, passRate }) => ({ exam, passRate }));
    } else {
      [dashboardWidgets, prayerConfig] = await Promise.all([
        widgetsPromise,
        prayerConfigPromise,
      ]);
    }
  } catch (err: any) {
    error = { message: err?.message };
    prayerConfig = await prayerConfigPromise;
  }

  const todayForPrayer = today;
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

  const sickStudentsWidgetEnabled =
    dashboardWidgets.find((w) => w.id === "builtin-sick-students")?.enabled !== false;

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
      <Suspense fallback={null}>
        <SetupGuideCard />
      </Suspense>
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
              <Suspense fallback={null}>
                <DashboardSchedulerAlertsSection
                  heartbeatPromise={schedulerHeartbeatPromise}
                  backupPromise={scheduledBackupStatusPromise}
                  showScheduler={widgetAccess.schedulerAlert}
                  showBackup={widgetAccess.backupAlert}
                />
              </Suspense>
            )}
          </div>
        }
        hifzSummaryNode={
          canRenderHifzWidget ? (
            <Suspense fallback={null}>
              <DashboardHifzSummarySection promise={hifzPromise} />
            </Suspense>
          ) : null
        }
        sickStudentsNode={
          canRenderHealthWidget && sickStudentsWidgetEnabled ? (
            <Suspense fallback={null}>
              <DashboardSickStudentsSection
                promise={healthPromise}
                tenant={profile.madrasa_id}
                actor={user.id}
              />
            </Suspense>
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
          reviewBalance,
          reviewCount,
          totalExpense,
          expensesSum,
          bazarSum,
        }}
        widgets={dashboardWidgets}
        errorMessage={error?.message || null}
        earlyWarningNode={
          widgetAccess.earlyWarningWidget ? (
            <Suspense fallback={null}>
              <DashboardEarlyWarningSection
                promise={earlyWarningPromise}
                showAttendance={widgetAccess.attendanceChart}
                showExams={widgetAccess.examsChart}
              />
            </Suspense>
          ) : null
        }
        anomalyBannerNode={
          widgetAccess.anomaliesWidget ? (
            <Suspense fallback={null}>
              <DashboardAnomalyBannerSection promise={anomaliesPromise} />
            </Suspense>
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
