"use server";

import { startOfDhakaDay } from "@/lib/date-utils";
import { writeGuard } from "@/lib/action-authorization";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "@/app/actions/students";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { stripHolidayRefTag } from "@/lib/holidays";
import { revalidatePath } from "next/cache";
import {
  ActivityActionType,
  ActivityModule,
  GlobalActivityLogItem,
  ActivityLogFilters,
  ActivityStats,
  MODULE_BANGLA_NAMES,
} from "@/types/activity-logs";

export type {
  ActivityActionType,
  ActivityModule,
  GlobalActivityLogItem,
  ActivityLogFilters,
  ActivityStats,
};

const EMPTY_ACTIVITY_STATS: ActivityStats = {
  totalLogs: 0,
  todayCount: 0,
  weekCount: 0,
  successCount: 0,
  moduleCounts: {},
};

const VALID_ACTIVITY_MODULES = new Set<ActivityModule>([
  "STUDENTS",
  "ADMISSIONS",
  "ACADEMIC",
  "HIFZ",
  "ATTENDANCE",
  "EXAMS",
  "FINANCE",
  "BACKUP",
  "COMMUNICATION",
  "SETTINGS",
]);

const VALID_ACTION_TYPES = new Set<ActivityActionType>([
  "CREATE",
  "UPDATE",
  "DELETE",
  "APPROVE",
  "REJECT",
  "PAYMENT",
  "ATTENDANCE",
  "BACKUP",
  "RESTORE",
  "EXAM",
  "SETTINGS",
  "NOTICE",
]);

const VALID_SEVERITIES = new Set(["SUCCESS", "INFO", "WARNING", "CRITICAL"]);

function safeTimestamp(ts: unknown, fallbackIso: string): string {
  if (typeof ts === "string" && ts.trim()) {
    const parsed = new Date(ts).getTime();
    if (Number.isFinite(parsed)) return ts;
  } else if (ts instanceof Date && Number.isFinite(ts.getTime())) {
    return ts.toISOString();
  }
  return fallbackIso;
}

function safeString(val: unknown, fallback = ""): string {
  if (typeof val === "string") return val;
  if (val === null || val === undefined) return fallback;
  if (typeof val === "object") {
    try {
      return JSON.stringify(val);
    } catch {
      return fallback;
    }
  }
  return String(val);
}

function normalizeActivityLogItem(
  raw: any,
  index: number,
  fallbackActor: string,
  fallbackIso: string
): GlobalActivityLogItem | null {
  if (!raw || typeof raw !== "object") return null;
  const mod: ActivityModule = VALID_ACTIVITY_MODULES.has(raw.module)
    ? raw.module
    : "SETTINGS";
  const actionType: ActivityActionType = VALID_ACTION_TYPES.has(raw.action_type)
    ? raw.action_type
    : "UPDATE";
  const severity = VALID_SEVERITIES.has(raw.severity)
    ? (raw.severity as "SUCCESS" | "INFO" | "WARNING" | "CRITICAL")
    : "INFO";

  return {
    id: safeString(raw.id, `act_norm_${index}`).trim() || `act_norm_${index}`,
    action_type: actionType,
    module: mod,
    module_name_bn:
      safeString(raw.module_name_bn).trim() ||
      MODULE_BANGLA_NAMES[mod] ||
      "সিস্টেম ও সেটিংস",
    title: safeString(raw.title, "সিস্টেম কার্যক্রম").trim() || "সিস্টেম কার্যক্রম",
    description: safeString(raw.description, ""),
    actor_name: safeString(raw.actor_name, fallbackActor).trim() || fallbackActor,
    actor_role: safeString(raw.actor_role, "অ্যাডমিন").trim() || "অ্যাডমিন",
    actor_email: typeof raw.actor_email === "string" ? raw.actor_email : undefined,
    timestamp: safeTimestamp(raw.timestamp || raw.created_at, fallbackIso),
    severity,
    entity_id: typeof raw.entity_id === "string" ? raw.entity_id : undefined,
    entity_type: typeof raw.entity_type === "string" ? raw.entity_type : undefined,
    link: typeof raw.link === "string" && raw.link.trim() ? raw.link.trim() : undefined,
    metadata:
      raw.metadata && typeof raw.metadata === "object" ? raw.metadata : undefined,
    ip_address: typeof raw.ip_address === "string" ? raw.ip_address : undefined,
    device: typeof raw.device === "string" ? raw.device : undefined,
  };
}

/**
 * Filter out legacy fake dummy seed logs that were previously generated
 */
function isRealLog(log: GlobalActivityLogItem): boolean {
  if (!log || typeof log !== "object") return false;
  const titleStr = safeString((log as any).title).trim();
  if (!titleStr) return false;
  const fakeActors = [
    "মাওলানা আব্দুল্লাহ আল-মামুন",
    "মাওলানা মাহমুদুল হাসান",
    "মুফতি আব্দুর রহমান",
    "হাফেজ কারী নূরুল ইসলাম",
    "মুহতামিম সাহেব",
  ];
  const actorStr = safeString((log as any).actor_name).trim();
  if (fakeActors.includes(actorStr)) return false;
  const idStr = safeString((log as any).id);
  if (
    idStr.startsWith("act_") &&
    (titleStr === "দৈনিক শ্রেণি হাজিরা গ্রহণ সম্পন্ন" ||
      titleStr === "নতুন শিক্ষার্থীর পূর্ণাঙ্গ প্রোফাইল এন্ট্রি" ||
      titleStr === "হিফজুল কুরআন মাসিক পরীক্ষার নম্বর এন্ট্রি" ||
      titleStr === "সাপ্তাহিক ক্লাস রুটিন সমন্বয়" ||
      titleStr === "রমজানুল মুবারকের ছুটি ও সময়সূচি নোটিশ জারি" ||
      titleStr === "মাদরাসার প্রাতিষ্ঠানিক তথ্য ও লোগো আপডেট")
  ) {
    return false;
  }
  return true;
}

/**
 * Fetch all global activity history logs dynamically aggregated from
 * 100% REAL system events, database tables, and metadata audits.
 */
export async function getActivityLogs(filters?: ActivityLogFilters): Promise<{
  success: boolean;
  logs: GlobalActivityLogItem[];
  stats: ActivityStats;
  error?: string;
}> {
  try {
    const __authz = await writeGuard("settingsRead");
    if (!__authz.allowed) {
      return {
        success: false,
        logs: [],
        stats: { ...EMPTY_ACTIVITY_STATS, moduleCounts: {} },
        error: (__authz.fallback as any)?.error || "অনুমতি নেই।",
      };
    }

    const supabase = await createClient();
    const adminClient = await createAdminClient();
    const user = await getAuthUser(supabase);
    const madrasaId = await getAuthMadrasaId(supabase, user);

    if (!madrasaId) {
      return {
        success: false,
        logs: [],
        stats: { ...EMPTY_ACTIVITY_STATS, moduleCounts: {} },
        error: "মাদরাসা আইডি পাওয়া যায়নি।",
      };
    }

    const currentUserName =
      user?.user_metadata?.full_name ||
      user?.email?.split("@")[0] ||
      "সুপার অ্যাডমিন";
    const fallbackIso = new Date().toISOString();

    // 1. Fetch Madrasa metadata + all 5 relational log sources concurrently
    const [
      meta,
      relationalFeeLogs,
      realStudents,
      realExams,
      realNotices,
      attRows,
    ] = await Promise.all([
      getMadrasaMetadata(madrasaId),
      Promise.resolve(
        adminClient
          .from("fee_audit_logs")
          .select("*")
          .eq("madrasa_id", madrasaId)
          .order("created_at", { ascending: false })
          .limit(50)
      )
        .then((r) => (Array.isArray(r?.data) ? r.data : []))
        .catch((feeLogErr) => {
          console.warn("Error fetching relational fee_audit_logs for activity logs:", feeLogErr);
          return [];
        }),
      Promise.resolve(
        adminClient
          .from("students")
          .select("id, first_name, last_name, roll_number, created_at, classes(name)")
          .eq("madrasa_id", madrasaId)
          .order("created_at", { ascending: false })
          .limit(20)
      )
        .then((r) => (Array.isArray(r?.data) ? r.data : []))
        .catch((stdErr) => {
          console.warn("Error fetching real students for activity logs:", stdErr);
          return [];
        }),
      Promise.resolve(
        adminClient
          .from("exams")
          .select("id, title, status, start_date, created_at")
          .eq("madrasa_id", madrasaId)
          .order("created_at", { ascending: false })
          .limit(10)
      )
        .then((r) => (Array.isArray(r?.data) ? r.data : []))
        .catch((examErr) => {
          console.warn("Error fetching real exams for activity logs:", examErr);
          return [];
        }),
      Promise.resolve(
        adminClient
          .from("notices")
          .select("id, title, content, created_at")
          .eq("madrasa_id", madrasaId)
          .order("created_at", { ascending: false })
          .limit(10)
      )
        .then((r) => (Array.isArray(r?.data) ? r.data : []))
        .catch((noticeErr) => {
          console.warn("Error fetching real notices for activity logs:", noticeErr);
          return [];
        }),
      Promise.resolve(
        adminClient
          .from("attendance")
          .select("date, created_at")
          .eq("madrasa_id", madrasaId)
          .order("created_at", { ascending: false })
          .limit(50)
      )
        .then((r) => (Array.isArray(r?.data) ? r.data : []))
        .catch((attErr) => {
          console.warn("Error fetching real attendance for activity logs:", attErr);
          return [];
        }),
    ]);

    const compiledLogs: GlobalActivityLogItem[] = [];

    // --- A. Runtime & Manual Activity Logs (Real only; never mutate cached meta or write on read) ---
    if (Array.isArray(meta.activity_logs)) {
      const realRuntimeLogs = meta.activity_logs.filter(isRealLog);
      realRuntimeLogs.forEach((rawLog: any, idx: number) => {
        const normalized = normalizeActivityLogItem(
          rawLog,
          idx,
          currentUserName,
          fallbackIso
        );
        if (normalized) compiledLogs.push(normalized);
      });
    }

    // --- B. Real Backup History ---
    if (Array.isArray(meta.backup_history)) {
      meta.backup_history.forEach((b: any, idx: number) => {
        if (!b || typeof b !== "object") return;
        const isRestore = safeString(b.type).includes("RESTORE");
        compiledLogs.push({
          id: `bk_${b.id ?? idx}`,
          action_type: isRestore ? "RESTORE" : "BACKUP",
          module: "BACKUP",
          module_name_bn: "ব্যাকআপ ও রিস্টোর",
          title: isRestore ? "ডাটাবেজ ব্যাকআপ রিস্টোর" : "ডাটাবেজ পূর্ণাঙ্গ ব্যাকআপ এক্সপোর্ট",
          description:
            safeString(b.note).trim() ||
            `মাদরাসার সম্পূর্ণ ডাটাবেজ ব্যাকআপ ${isRestore ? "রিস্টোর" : "এক্সপোর্ট"} সম্পন্ন (${b.total_records || 0} রেকর্ড${b.file_size_kb ? `, ${b.file_size_kb} KB` : ""})।`,
          actor_name: safeString(b.actor_name || b.actor_email || currentUserName, currentUserName),
          actor_role: "সুপার অ্যাডমিন",
          actor_email: b.actor_email || user?.email,
          timestamp: safeTimestamp(b.timestamp, fallbackIso),
          severity: b.status === "FAILED" ? "CRITICAL" : "SUCCESS",
          link: "/dashboard/settings/backup",
          metadata: { total_records: b.total_records, modules: b.modules },
        });
      });
    }

    // --- C. Real Certificate Audit Logs ---
    if (Array.isArray(meta.certificate_audit_logs)) {
      meta.certificate_audit_logs.forEach((c: any, idx: number) => {
        if (!c || typeof c !== "object") return;
        const actionType: ActivityActionType =
          c.action === "DELETED" ? "DELETE" : c.action === "REVOKED" ? "REJECT" : "CREATE";
        const title =
          c.action === "CREATED"
            ? "শিক্ষার্থীর প্রশংসাপত্র/সনদপত্র তৈরি"
            : c.action === "REVOKED"
            ? "সনদপত্র প্রত্যাহার/বাতিল"
            : "সনদপত্র রেকর্ড অপসারণ";
        compiledLogs.push({
          id: `cert_${c.id ?? idx}`,
          action_type: actionType,
          module: "ACADEMIC",
          module_name_bn: "জামাত ও রুটিন",
          title,
          description: safeString(c.details).trim() || `সনদপত্র নং: ${c.certificate_number || ""}`,
          actor_name: safeString(c.user_name || currentUserName, currentUserName),
          actor_role: "সনদপত্র ইনচার্জ",
          timestamp: safeTimestamp(c.created_at, fallbackIso),
          severity: c.action === "DELETED" ? "WARNING" : "SUCCESS",
          link: "/dashboard/certificates",
          metadata: { cert_no: c.certificate_number, student: c.student_name },
        });
      });
    }

    // --- D. Real ID Card Audit Logs ---
    if (Array.isArray(meta.id_card_audit_logs)) {
      meta.id_card_audit_logs.forEach((i: any, idx: number) => {
        if (!i || typeof i !== "object") return;
        compiledLogs.push({
          id: `idcard_${i.id ?? idx}`,
          action_type: "CREATE",
          module: "STUDENTS",
          module_name_bn: "ছাত্র ব্যবস্থাপনা",
          title: "শিক্ষার্থীর ডিজিটাল আইডি কার্ড জেনারেশন",
          description: safeString(i.details).trim() || "শিক্ষার্থীর ডিজিটাল পরিচয়পত্র তৈরি করা হয়েছে।",
          actor_name: safeString(i.user_name || currentUserName, currentUserName),
          actor_role: "আইডি কার্ড ইনচার্জ",
          timestamp: safeTimestamp(i.created_at, fallbackIso),
          severity: "SUCCESS",
          link: "/dashboard/academic/id-cards",
          metadata: { card_number: i.card_number, student_id: i.student_id },
        });
      });
    }

    // --- E. Real Student Leave Applications ---
    if (Array.isArray(meta.student_leave_applications)) {
      meta.student_leave_applications.forEach((l: any, idx: number) => {
        if (!l || typeof l !== "object") return;
        const isApproved = l.status === "APPROVED";
        const isRejected = l.status === "REJECTED";
        compiledLogs.push({
          id: `leave_${l.id ?? idx}`,
          action_type: isApproved ? "APPROVE" : isRejected ? "REJECT" : "CREATE",
          module: "ATTENDANCE",
          module_name_bn: "হাজিরা ও ছুটি",
          title: isApproved
            ? "শিক্ষার্থীর ছুটির আবেদন মঞ্জুর"
            : isRejected
            ? "শিক্ষার্থীর ছুটির আবেদন বাতিল"
            : "নতুন ছুটির আবেদন দাখিল",
          description: `${l.guardian_name ? `অভিভাবক: ${l.guardian_name} | ` : ""}${
            l.student_name ? `শিক্ষার্থী: ${l.student_name}` : ""
          } এর ${l.total_days || 1} দিনের ছুটি (${l.leave_type || "ছুটি"})। ${
            l.admin_remarks ? `মন্তব্য: ${l.admin_remarks}` : ""
          }`.trim(),
          actor_name: safeString(l.reviewed_by || l.guardian_name || currentUserName, currentUserName),
          actor_role: l.reviewed_by ? "হাজিরা ইনচার্জ" : "অভিভাবক",
          timestamp: safeTimestamp(l.reviewed_at || l.created_at, fallbackIso),
          severity: isApproved ? "SUCCESS" : isRejected ? "WARNING" : "INFO",
          link: "/dashboard/attendance/leaves",
          metadata: {
            leave_id: l.id,
            start: l.start_date,
            end: l.end_date,
            status: l.status,
          },
        });
      });
    }

    // --- F. Real Staff Audit Logs ---
    if (Array.isArray(meta.staff_audit_logs)) {
      meta.staff_audit_logs.forEach((s: any, idx: number) => {
        if (!s || typeof s !== "object") return;
        const actionStr = safeString(s.action).trim();
        compiledLogs.push({
          id: `stf_${s.id ?? idx}`,
          action_type: actionStr.includes("নিয়োগ") ? "CREATE" : "UPDATE",
          module: "SETTINGS",
          module_name_bn: "সিস্টেম ও সেটিংস",
          title: actionStr || "কর্মী ব্যবস্থাপনা ও পদবী হালনাগাদ",
          description: safeString(s.details).trim() || "স্টাফ রেকর্ড হালনাগাদ করা হয়েছে।",
          actor_name: safeString(s.user_email || currentUserName, currentUserName),
          actor_role: "মুহতামিম",
          timestamp: safeTimestamp(s.created_at, fallbackIso),
          severity: "INFO",
          link: "/dashboard/staff",
        });
      });
    }

    // --- G. Real Finance & Fee Audit Logs ---
    if (Array.isArray(meta.audit_logs)) {
      meta.audit_logs.forEach((f: any, idx: number) => {
        if (!f || typeof f !== "object") return;
        const isFeeCollect = f.action === "COLLECT_FEE_PAYMENT" || f.action === "COLLECT_PAYMENT";
        compiledLogs.push({
          id: `fin_${f.id ?? idx}`,
          action_type: "PAYMENT",
          module: "FINANCE",
          module_name_bn: "হিসাব ও ফি",
          title: isFeeCollect ? "শিক্ষার্থীর ফি আদায় ও রশিদ প্রদান" : "মাসিক বেতন ও ফি শিডিউল তৈরি",
          description: safeString(f.details).trim() || "ফি সংক্রান্ত হিসাব হালনাগাদ করা হয়েছে।",
          actor_name: safeString(f.user_name || currentUserName, currentUserName),
          actor_role: f.user_role === "accountant" ? "হিসাবরক্ষক" : "অ্যাডমিন",
          timestamp: safeTimestamp(f.created_at, fallbackIso),
          severity: "SUCCESS",
          link: "/dashboard/accounting/fees",
        });
      });
    }

    if (Array.isArray(relationalFeeLogs) && relationalFeeLogs.length > 0) {
      const existingIds = new Set(compiledLogs.map((l) => l.id));
      relationalFeeLogs.forEach((f: any, idx: number) => {
        if (!f || typeof f !== "object") return;
        const logId = `fin_rel_${f.id ?? idx}`;
        if (!existingIds.has(logId) && !existingIds.has(`fin_${f.id}`)) {
          const isFeeCollect = f.action === "COLLECT_FEE_PAYMENT" || f.action === "COLLECT_PAYMENT";
          compiledLogs.push({
            id: logId,
            action_type: "PAYMENT",
            module: "FINANCE",
            module_name_bn: "হিসাব ও ফি",
            title: isFeeCollect ? "শিক্ষার্থীর ফি আদায় ও রশিদ প্রদান" : "মাসিক বেতন ও ফি শিডিউল তৈরি",
            description: safeString(f.details).trim() || "ফি সংক্রান্ত হিসাব হালনাগাদ করা হয়েছে।",
            actor_name: safeString(f.user_name || currentUserName, currentUserName),
            actor_role: f.user_role === "accountant" ? "হিসাবরক্ষক" : "অ্যাডমিন",
            timestamp: safeTimestamp(f.created_at, fallbackIso),
            severity: "SUCCESS",
            link: "/dashboard/accounting/fees",
          });
        }
      });
    }

    // --- H. Real Online Admissions & Confirmations ---
    if (Array.isArray(meta.admissions)) {
      meta.admissions.forEach((adm: any, idx: number) => {
        if (!adm || typeof adm !== "object") return;
        const isConfirmed = adm.status === "CONFIRMED" || adm.confirmed_student_id;
        const applicantName =
          safeString(adm.applicant_name_bn || adm.first_name || adm.applicant_name_en).trim() ||
          "ভর্তি পরীক্ষার্থী";
        compiledLogs.push({
          id: `adm_${adm.id ?? idx}`,
          action_type: isConfirmed ? "APPROVE" : "CREATE",
          module: "ADMISSIONS",
          module_name_bn: "ভর্তি ব্যবস্থাপনা",
          title: isConfirmed
            ? `শিক্ষার্থী ভর্তি চূড়ান্তকরণ: ${applicantName}`
            : `অনলাইন ভর্তি আবেদন দাখিল: ${applicantName}`,
          description: `${adm.target_class_name ? `জামাত: ${adm.target_class_name}` : ""}${
            adm.assigned_permanent_roll ? ` | স্থায়ী রোল: ${adm.assigned_permanent_roll}` : ""
          }${adm.application_no ? ` | আবেদন নং: ${adm.application_no}` : ""}${
            adm.test_evaluation?.total_marks ? ` | প্রাপ্ত নম্বর: ${adm.test_evaluation.total_marks}` : ""
          }`.trim(),
          actor_name: safeString(adm.test_evaluation?.evaluated_by || currentUserName, currentUserName),
          actor_role: "ভর্তি ইনচার্জ",
          timestamp: safeTimestamp(adm.updated_at || adm.created_at, fallbackIso),
          severity: isConfirmed ? "SUCCESS" : "INFO",
          link: "/dashboard/admissions",
          metadata: {
            applicant: applicantName,
            status: adm.status,
            roll: adm.assigned_permanent_roll,
          },
        });
      });
    }

    // --- I. Real Students Table Records ---
    if (Array.isArray(realStudents)) {
      realStudents.forEach((st: any, idx: number) => {
        if (!st || typeof st !== "object") return;
        const sName = `${st.first_name || ""} ${st.last_name || ""}`.trim() || "শিক্ষার্থী";
        const className = Array.isArray(st.classes)
          ? st.classes[0]?.name || ""
          : st.classes?.name || "";
        compiledLogs.push({
          id: `std_reg_${st.id ?? idx}`,
          action_type: "CREATE",
          module: "STUDENTS",
          module_name_bn: "ছাত্র ব্যবস্থাপনা",
          title: `নতুন শিক্ষার্থী নিবন্ধন: ${sName}`,
          description: `শ্রেণি রোল ${st.roll_number || "অনির্ধারিত"}${
            className ? ` (${className})` : ""
          } সহ ছাত্র প্রোফাইল ডাটাবেজে সংরক্ষিত হয়েছে।`,
          actor_name: currentUserName,
          actor_role: "ছাত্র ইনচার্জ",
          timestamp: safeTimestamp(st.created_at, fallbackIso),
          severity: "SUCCESS",
          link: st.id ? `/dashboard/students/${st.id}` : "/dashboard/students",
          metadata: { student_id: st.id, roll: st.roll_number },
        });
      });
    }

    // --- J. Real Exams Table Records ---
    if (Array.isArray(realExams)) {
      realExams.forEach((ex: any, idx: number) => {
        if (!ex || typeof ex !== "object") return;
        compiledLogs.push({
          id: `exam_reg_${ex.id ?? idx}`,
          action_type: "EXAM",
          module: "EXAMS",
          module_name_bn: "পরীক্ষা ও মূল্যায়ন",
          title: `পরীক্ষা শিডিউল: ${safeString(ex.title, "পরীক্ষা")}`,
          description: `স্ট্যাটাস: ${ex.status || "চলমান"}${
            ex.start_date ? ` | শুরুর তারিখ: ${ex.start_date}` : ""
          }`,
          actor_name: currentUserName,
          actor_role: "পরীক্ষা নিয়ন্ত্রক",
          timestamp: safeTimestamp(ex.created_at, fallbackIso),
          severity: "INFO",
          link: "/dashboard/exams",
          metadata: { exam_id: ex.id, status: ex.status },
        });
      });
    }

    // --- K. Real Notices Table Records ---
    if (Array.isArray(realNotices)) {
      realNotices.forEach((nt: any, idx: number) => {
        if (!nt || typeof nt !== "object") return;
        const contentStr = stripHolidayRefTag(safeString(nt.content)).trim();
        compiledLogs.push({
          id: `nt_reg_${nt.id ?? idx}`,
          action_type: "NOTICE",
          module: "COMMUNICATION",
          module_name_bn: "অভিভাবক যোগাযোগ",
          title: `বিজ্ঞপ্তি প্রকাশ: ${safeString(nt.title).trim() || "নোটিশ"}`,
          description: contentStr
            ? contentStr.substring(0, 100) + (contentStr.length > 100 ? "..." : "")
            : "মাদরাসার অফিশিয়াল নোটিশ জারি করা হয়েছে।",
          actor_name: currentUserName,
          actor_role: "প্রধান অ্যাডমিন",
          timestamp: safeTimestamp(nt.created_at, fallbackIso),
          severity: "INFO",
          link: "/dashboard/communication/notices",
        });
      });
    }

    // --- L. Real Attendance Grouped Records ---
    if (Array.isArray(attRows) && attRows.length > 0) {
      const attByDate: Record<string, { count: number; timestamp: string }> = {};
      attRows.forEach((r: any) => {
        if (!r?.date) return;
        if (!attByDate[r.date]) {
          attByDate[r.date] = {
            count: 0,
            timestamp: safeTimestamp(r.created_at, fallbackIso),
          };
        }
        attByDate[r.date].count += 1;
      });

      Object.entries(attByDate).forEach(([dateStr, info]) => {
        compiledLogs.push({
          id: `att_day_${dateStr}`,
          action_type: "ATTENDANCE",
          module: "ATTENDANCE",
          module_name_bn: "হাজিরা ও ছুটি",
          title: `দৈনিক শ্রেণি উপস্থিতি গ্রহণ (${dateStr})`,
          description: `তারিখ ${dateStr}-এ শিক্ষার্থীদের উপস্থিতি গ্রহণ সম্পন্ন হয়েছে।`,
          actor_name: currentUserName,
          actor_role: "হাজিরা ইনচার্জ",
          timestamp: info.timestamp,
          severity: "SUCCESS",
          link: "/dashboard/attendance",
        });
      });
    }

    // Deduplicate by unique id
    const seenIds = new Set<string>();
    const uniqueLogs: GlobalActivityLogItem[] = [];
    for (const log of compiledLogs) {
      if (log.id && !seenIds.has(log.id)) {
        seenIds.add(log.id);
        uniqueLogs.push(log);
      }
    }

    // Sort strictly chronological (newest first) with NaN-safe comparator
    uniqueLogs.sort((a, b) => {
      const tb = new Date(b.timestamp).getTime();
      const ta = new Date(a.timestamp).getTime();
      return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
    });

    // Compute accurate stats
    const startOfToday = startOfDhakaDay().getTime(); // P2-Fix: 'আজ' = ঢাকা দিন
    const startOfWeek = startOfToday - 7 * 24 * 60 * 60 * 1000;

    let todayCount = 0;
    let weekCount = 0;
    let successCount = 0;
    const moduleCounts: Record<string, number> = {};

    uniqueLogs.forEach((item) => {
      const itemTime = new Date(item.timestamp).getTime();
      if (Number.isFinite(itemTime)) {
        if (itemTime >= startOfToday) todayCount++;
        if (itemTime >= startOfWeek) weekCount++;
      }
      if (item.severity === "SUCCESS") successCount++;
      moduleCounts[item.module] = (moduleCounts[item.module] || 0) + 1;
    });

    const stats: ActivityStats = {
      totalLogs: uniqueLogs.length,
      todayCount,
      weekCount,
      successCount,
      moduleCounts,
    };

    // Apply filters
    let filtered = [...uniqueLogs];

    if (filters?.module && filters.module !== "ALL") {
      filtered = filtered.filter((l) => l.module === filters.module);
    }

    if (filters?.action_type && filters.action_type !== "ALL") {
      filtered = filtered.filter((l) => l.action_type === filters.action_type);
    }

    if (filters?.severity && filters.severity !== "ALL") {
      filtered = filtered.filter((l) => l.severity === filters.severity);
    }

    if (filters?.timeRange && filters.timeRange !== "all") {
      const curTime = Date.now();
      if (filters.timeRange === "today") {
        filtered = filtered.filter((l) => new Date(l.timestamp).getTime() >= startOfToday);
      } else if (filters.timeRange === "week") {
        filtered = filtered.filter((l) => new Date(l.timestamp).getTime() >= startOfWeek);
      } else if (filters.timeRange === "month") {
        const startOfMonth = curTime - 30 * 24 * 60 * 60 * 1000;
        filtered = filtered.filter((l) => new Date(l.timestamp).getTime() >= startOfMonth);
      }
    }

    if (filters?.search && filters.search.trim()) {
      const q = filters.search.toLowerCase().trim();
      filtered = filtered.filter((l) => {
        return (
          safeString(l.title).toLowerCase().includes(q) ||
          safeString(l.description).toLowerCase().includes(q) ||
          safeString(l.actor_name).toLowerCase().includes(q) ||
          safeString(l.module_name_bn).toLowerCase().includes(q) ||
          (l.metadata && safeString(l.metadata).toLowerCase().includes(q))
        );
      });
    }

    const limit = Math.min(500, Math.max(1, Math.floor(Number(filters?.limit) || 150)));

    return {
      success: true,
      logs: filtered.slice(0, limit),
      stats,
    };
  } catch (err: any) {
    console.error("getActivityLogs error:", err);
    return {
      success: false,
      logs: [],
      stats: { ...EMPTY_ACTIVITY_STATS, moduleCounts: {} },
      error: err?.message || "অ্যাক্টিভিটি লগ লোড করতে সমস্যা হয়েছে।",
    };
  }
}

/**
 * Record a new global activity log entry
 */
export async function recordActivityLog(entry: {
  action_type: ActivityActionType;
  module: ActivityModule;
  title: string;
  description: string;
  actor_name?: string;
  actor_role?: string;
  severity?: "SUCCESS" | "INFO" | "WARNING" | "CRITICAL";
  link?: string;
  metadata?: Record<string, any>;
  device?: string;
  ip_address?: string;
  entity_id?: string;
  entity_type?: string;
}): Promise<{ success: boolean; log?: GlobalActivityLogItem; error?: string }> {
  const __authz = await writeGuard("settings");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));

    if (!madrasaId) {
      return { success: false, error: "মাদরাসা আইডি পাওয়া যায়নি।" };
    }

    const cleanTitle = safeString(entry.title).trim().slice(0, 200);
    const cleanDesc = safeString(entry.description).trim().slice(0, 2000);
    if (!cleanTitle) {
      return { success: false, error: "লগ শিরোনাম আবশ্যক।" };
    }
    const actionType: ActivityActionType = VALID_ACTION_TYPES.has(entry.action_type)
      ? entry.action_type
      : "UPDATE";
    const mod: ActivityModule = VALID_ACTIVITY_MODULES.has(entry.module)
      ? entry.module
      : "SETTINGS";
    const severity = VALID_SEVERITIES.has(String(entry.severity || "SUCCESS"))
      ? (entry.severity as "SUCCESS" | "INFO" | "WARNING" | "CRITICAL")
      : "INFO";
    const cleanLink =
      typeof entry.link === "string" &&
      entry.link.trim().startsWith("/") &&
      !entry.link.trim().startsWith("//")
        ? entry.link.trim().slice(0, 300)
        : undefined;

    const meta = await getMadrasaMetadata(madrasaId, true);
    if (!meta.activity_logs) {
      meta.activity_logs = [];
    }

    const newLog: GlobalActivityLogItem = {
      id: `act_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      action_type: actionType,
      module: mod,
      module_name_bn: MODULE_BANGLA_NAMES[mod] || mod,
      title: cleanTitle,
      description: cleanDesc,
      actor_name:
        __authz.actorName ||
        entry.actor_name ||
        user?.user_metadata?.full_name ||
        user?.email?.split("@")[0] ||
        "প্রধান অ্যাডমিন",
      actor_role: __authz.actorRole || entry.actor_role || "মুহতামিম / অ্যাডমিন",
      actor_email: __authz.actorEmail || user?.email || undefined,
      timestamp: new Date().toISOString(),
      severity,
      link: cleanLink,
      metadata: entry.metadata,
      device: safeString(entry.device, "ওয়েব ড্যাশবোর্ড").slice(0, 120),
      ip_address: safeString(entry.ip_address, "লোকাল ক্লায়েন্ট").slice(0, 80),
      entity_id: entry.entity_id ? String(entry.entity_id).slice(0, 120) : undefined,
      entity_type: entry.entity_type ? String(entry.entity_type).slice(0, 80) : undefined,
    };

    meta.activity_logs.unshift(newLog);

    // Keep up to 500 recent logs to maintain clean performance
    if (meta.activity_logs.length > 500) {
      meta.activity_logs = meta.activity_logs.slice(0, 500);
    }

    await saveMadrasaMetadata(madrasaId, meta);
    revalidatePath("/dashboard/notifications");

    return { success: true, log: newLog };
  } catch (err: any) {
    console.error("recordActivityLog error:", err);
    return { success: false, error: err?.message || "লগ রেকর্ড করতে সমস্যা হয়েছে।" };
  }
}

/**
 * Clear old activity logs (for audit log maintenance)
 */
export async function clearOldActivityLogs(olderThanDays = 30): Promise<{
  success: boolean;
  clearedCount?: number;
  error?: string;
}> {
  const __authz = await writeGuard("settings");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));

    if (!madrasaId) return { success: false, error: "মাদরাসা পাওয়া যায়নি।" };

    const safeDays = Math.min(3650, Math.max(1, Math.floor(Number(olderThanDays) || 30)));
    const meta = await getMadrasaMetadata(madrasaId, true);
    const existingLogs: GlobalActivityLogItem[] = meta.activity_logs || [];

    const cutoffTime = Date.now() - safeDays * 24 * 60 * 60 * 1000;
    const remainingLogs = existingLogs.filter(
      (log) => new Date(log.timestamp).getTime() > cutoffTime
    );

    const clearedCount = existingLogs.length - remainingLogs.length;
    meta.activity_logs = remainingLogs;

    // Record audit of this clear action
    const clearAuditLog: GlobalActivityLogItem = {
      id: `act_${Date.now()}`,
      action_type: "SETTINGS",
      module: "SETTINGS",
      module_name_bn: "সিস্টেম ও সেটিংস",
      title: "পুরোনো অডিট ও অ্যাক্টিভিটি লগ ক্লিনআপ",
      description: `${safeDays} দিনের পুরোনো মোট ${clearedCount} টি লগ সফলভাবে আর্কাইভ ও ক্লিনআপ করা হয়েছে।`,
      actor_name: __authz.actorName || user?.user_metadata?.full_name || "প্রধান অ্যাডমিন",
      actor_role: __authz.actorRole || "মুহতামিম / অ্যাডমিন",
      actor_email: __authz.actorEmail || user?.email,
      timestamp: new Date().toISOString(),
      severity: "INFO",
      device: "ওয়েব ব্রাউজার",
    };

    meta.activity_logs.unshift(clearAuditLog);

    await saveMadrasaMetadata(madrasaId, meta);
    await __authz.logAudit({
      module: "settings",
      action: "ACTIVITY_LOGS_CLEARED",
      entityType: "activity_logs",
      entityId: madrasaId,
      summary: `${safeDays} দিনের পুরোনো ${clearedCount}টি অ্যাক্টিভিটি লগ ক্লিয়ার করা হয়েছে`,
      metadata: { olderThanDays: safeDays, clearedCount },
      severity: "WARNING",
    });
    revalidatePath("/dashboard/notifications");

    return { success: true, clearedCount };
  } catch (err: any) {
    console.error("clearOldActivityLogs error:", err);
    return { success: false, error: err?.message || "লগ ক্লিয়ার করতে ব্যর্থ হয়েছে।" };
  }
}
