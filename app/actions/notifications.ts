"use server";

import { toDhakaDateString } from "@/lib/date-utils";
import { writeGuard } from "@/lib/action-authorization";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "@/app/actions/students";
import { getAllLeaveData, StudentLeaveApplication, TeacherLeaveApplication } from "@/app/actions/leaves";
import { getParentFeedbacks, ParentFeedbackItem } from "@/app/actions/parent-communication";
import { getAdmissionApplications } from "@/app/actions/admissions";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { toBanglaNumber } from "@/lib/numberToBangla";
import { revalidatePath } from "next/cache";

export type NotificationCategory =
  | "LEAVE"
  | "COMPLAINT"
  | "ADMISSION"
  | "ACADEMIC"
  | "FINANCE"
  | "PAYMENT"
  | "ATTENDANCE"
  | "LIBRARY"
  | "INVENTORY"
  | "SYSTEM";

export type NotificationSeverity = "INFO" | "WARNING" | "SUCCESS" | "CRITICAL";

export interface GlobalNotificationItem {
  id: string;
  category: NotificationCategory;
  title: string;
  description: string;
  timestamp: string; // ISO string
  relativeTime?: string;
  link: string;
  status: "UNREAD" | "READ" | "PENDING" | "RESOLVED";
  isRead?: boolean;
  severity: NotificationSeverity;
  metadata?: Record<string, any>;
  sourceModule: string;
  senderName?: string;
  senderRole?: string;
}

export interface NotificationStats {
  total: number;
  unread: number;
  pendingLeaves: number;
  pendingComplaints: number;
  pendingAdmissions: number;
  pendingPayments: number;
  pendingDonations: number;
  pendingAlerts: number;
}

/**
 * Format relative time in Bengali
 */
export async function getRelativeTimeBangla(dateStr: string): Promise<string> {
  try {
    const d = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    const diffSec = Math.floor(diffMs / 1000);
    const diffMin = Math.floor(diffSec / 60);
    const diffHours = Math.floor(diffMin / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffMin < 1) return "এইমাত্র";
    if (diffMin < 60) return `${toBanglaNumber(diffMin)} মিনিট আগে`;
    if (diffHours < 24) return `${toBanglaNumber(diffHours)} ঘণ্টা আগে`;
    if (diffDays === 1) return "গতকাল";
    if (diffDays < 7) return `${toBanglaNumber(diffDays)} দিন আগে`;
    return d.toLocaleDateString("bn-BD");
  } catch {
    return dateStr;
  }
}

const VALID_NOTIFICATION_CATEGORIES = new Set<NotificationCategory>([
  "LEAVE",
  "COMPLAINT",
  "ADMISSION",
  "PAYMENT",
  "FINANCE",
  "LIBRARY",
  "INVENTORY",
  "ATTENDANCE",
  "ACADEMIC",
  "SYSTEM",
]);

function inferCategoryFromEvent(eventStr: string): NotificationCategory {
  const ev = eventStr.toLowerCase();
  if (ev.includes("fee") || ev.includes("payment")) return "PAYMENT";
  if (ev.includes("donation") || ev.includes("finance") || ev.includes("salary")) return "FINANCE";
  if (ev.includes("admission") || ev.includes("admitted")) return "ADMISSION";
  if (ev.includes("attendance") || ev.includes("absent") || ev.includes("gatepass")) return "ATTENDANCE";
  if (ev.includes("leave")) return "LEAVE";
  if (ev.includes("complaint") || ev.includes("feedback")) return "COMPLAINT";
  if (ev.includes("library") || ev.includes("book")) return "LIBRARY";
  if (ev.includes("inventory") || ev.includes("stock")) return "INVENTORY";
  if (ev.includes("early_warning") || ev.includes("academic") || ev.includes("exam") || ev.includes("assignment")) {
    return "ACADEMIC";
  }
  return "SYSTEM";
}

function normalizeSystemNotificationItem(
  raw: any,
  index: number,
  isTeacher: boolean,
  fallbackIso: string
): GlobalNotificationItem | null {
  if (!raw || typeof raw !== "object") return null;

  const eventStr = typeof raw.event === "string" ? raw.event : "";
  const category: NotificationCategory = VALID_NOTIFICATION_CATEGORIES.has(raw.category)
    ? raw.category
    : inferCategoryFromEvent(eventStr);

  const titleRaw = raw.title ?? raw.subject ?? "সিস্টেম বিজ্ঞপ্তি";
  const title = (typeof titleRaw === "string" ? titleRaw.trim() : String(titleRaw || "")).trim() || "সিস্টেম বিজ্ঞপ্তি";

  const descRaw = raw.description ?? raw.body ?? raw.message ?? "";
  const description = typeof descRaw === "string" ? descRaw : String(descRaw || "");

  const tsCandidate = raw.timestamp || raw.created_at;
  const tsTime = typeof tsCandidate === "string" && tsCandidate.trim() ? new Date(tsCandidate).getTime() : NaN;
  const timestamp = Number.isFinite(tsTime) ? String(tsCandidate) : fallbackIso;

  const defaultLink = isTeacher ? "/teacher-portal/notices" : "/dashboard/notifications";
  const linkCandidate =
    (typeof raw.link === "string" && raw.link.trim()) ||
    (typeof raw.metadata?.link === "string" && raw.metadata.link.trim()) ||
    defaultLink;

  let status: "PENDING" | "RESOLVED" | "UNREAD" | "READ" = "PENDING";
  if (
    raw.status === "PENDING" ||
    raw.status === "RESOLVED" ||
    raw.status === "UNREAD" ||
    raw.status === "READ"
  ) {
    status = raw.status;
  } else if (typeof raw.read === "boolean") {
    status = raw.read ? "RESOLVED" : "PENDING";
  }

  let severity: "INFO" | "WARNING" | "CRITICAL" | "SUCCESS" = "INFO";
  if (
    raw.severity === "INFO" ||
    raw.severity === "WARNING" ||
    raw.severity === "CRITICAL" ||
    raw.severity === "SUCCESS"
  ) {
    severity = raw.severity;
  } else if (
    eventStr.includes("warning") ||
    eventStr.includes("alert") ||
    eventStr.includes("overdue") ||
    eventStr.includes("absent")
  ) {
    severity = "WARNING";
  }

  const sourceModuleRaw =
    raw.sourceModule ||
    (eventStr.includes("early_warning")
      ? "আর্লি ওয়ার্নিং সিস্টেম"
      : eventStr.includes("fee")
      ? "ফি ও হিসাব ব্যবস্থাপনা"
      : eventStr.includes("attendance")
      ? "হাজিরা ও ছুটি"
      : "সিস্টেম নোটিফিকেশন");
  const sourceModule =
    (typeof sourceModuleRaw === "string" ? sourceModuleRaw.trim() : String(sourceModuleRaw || "")).trim() ||
    "সিস্টেম নোটিফিকেশন";

  const idStr =
    (typeof raw.id === "string" && raw.id.trim()) ||
    (raw.id !== undefined && raw.id !== null ? String(raw.id).trim() : "") ||
    `sys-notif-${index}`;

  return {
    ...raw,
    id: idStr,
    category,
    title,
    description,
    timestamp,
    link: linkCandidate,
    status,
    severity,
    sourceModule,
    senderName: typeof raw.senderName === "string" ? raw.senderName : undefined,
    senderRole: typeof raw.senderRole === "string" ? raw.senderRole : undefined,
    isRead: Boolean(raw.isRead ?? raw.read ?? false),
    metadata: raw.metadata && typeof raw.metadata === "object" ? raw.metadata : undefined,
  };
}

/**
 * Lightweight unread-count path for polling while the notification bell dropdown is closed.
 * Reads madrasa metadata once, uses narrow projections on fee_audit_logs and borrow_records
 * (without books/students joins), and skips full item formatting/aggregation.
 */
export async function getUnreadNotificationCount(): Promise<{
  unread: number;
  unreadIds: string[];
  readIds: string[];
}> {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = user ? await getAuthMadrasaId(supabase, user) : null;
    if (!madrasaId) {
      return { unread: 0, unreadIds: [], readIds: [] };
    }

    const [
      { webIdentity, webTeacher, hasRole, linkedStudents },
      { studentRoles, teacherRoles, isLeaveFeedback },
      { listStructuredStaffLeaves },
    ] = await Promise.all([
      import("@/lib/portal/identity"),
      import("@/lib/portal/rules"),
      import("@/lib/structured-config"),
    ]);

    const adminClient = await createAdminClient();
    const todayStr = toDhakaDateString();

    const [metaRes, teacherCtx, identity, leavesGuard, commGuard, overduesRes] = await Promise.all([
      getMadrasaMetadata(madrasaId).catch(() => ({})),
      webTeacher().catch(() => null),
      webIdentity().catch(() => null),
      writeGuard("leavesRead").catch(() => ({ allowed: false as const })),
      writeGuard("communication").catch(() => ({ allowed: false as const })),
      (async () => {
        try {
          const { data } = await adminClient
            .from("borrow_records")
            .select("id, student_id")
            .eq("madrasa_id", madrasaId)
            .eq("status", "BORROWED")
            .lt("due_date", todayStr)
            .limit(20);
          return Array.isArray(data) ? data : [];
        } catch {
          return [];
        }
      })(),
    ]);

    const meta: any = metaRes || {};
    const persistentReadIds: string[] = Array.isArray(meta.read_notification_ids)
      ? meta.read_notification_ids
      : [];
    const readSet = new Set(persistentReadIds);
    const isTeacher = !!teacherCtx;
    const allowedClassIds = new Set(teacherCtx?.scope.classes.map((c) => c.id) || []);
    const allowedClassNames = new Set(
      teacherCtx?.scope.classes.map((c) => String(c.name || "").trim()).filter(Boolean) || []
    );

    const isClassAllowed = (classId?: string | null, className?: string | null) => {
      if (!isTeacher) return true;
      if (classId && allowedClassIds.has(classId)) return true;
      if (className && allowedClassNames.has(String(className).trim())) return true;
      return false;
    };

    const canViewLeaves = Boolean(leavesGuard?.allowed) && !isTeacher;
    const isPortalStudent = Boolean(identity && hasRole(identity, studentRoles));
    const canViewFeedbacks = Boolean(
      identity &&
        ((Boolean(commGuard?.allowed) && !hasRole(identity, teacherRoles)) || isPortalStudent)
    );
    const needFeedbackRows = canViewLeaves || canViewFeedbacks;

    const [feedbackAuditRows, portalLinkedStudents, structuredStaffLeaves, teacherStudents] =
      await Promise.all([
        needFeedbackRows
          ? (async () => {
              try {
                const { data } = await adminClient
                  .from("fee_audit_logs")
                  .select("id, details")
                  .eq("madrasa_id", madrasaId)
                  .like("action", "PARENT_FEEDBACK%")
                  .order("created_at", { ascending: false })
                  .limit(300);
                return Array.isArray(data) ? data : [];
              } catch {
                return [];
              }
            })()
          : Promise.resolve([] as any[]),
        needFeedbackRows && isPortalStudent && identity
          ? linkedStudents(identity).catch(() => ({ students: [] as any[] }))
          : Promise.resolve(null),
        canViewLeaves
          ? listStructuredStaffLeaves(madrasaId, meta.staff_leave_requests || []).catch(() => ({
              leaves: [] as any[],
            }))
          : Promise.resolve({ leaves: [] as any[] }),
        isTeacher && allowedClassIds.size > 0
          ? (async () => {
              try {
                const { data } = await adminClient
                  .from("students")
                  .select("id, first_name, last_name")
                  .eq("madrasa_id", madrasaId)
                  .in("class_id", Array.from(allowedClassIds));
                return Array.isArray(data) ? data : [];
              } catch {
                return [];
              }
            })()
          : Promise.resolve([] as any[]),
      ]);

    const allowedStudentIds = new Set<string>();
    const allowedStudentNames = new Set<string>();
    for (const s of teacherStudents) {
      if (s?.id) allowedStudentIds.add(String(s.id));
      const fullName = `${s?.first_name || ""} ${s?.last_name || ""}`.trim();
      if (fullName) allowedStudentNames.add(fullName);
    }

    const portalStudentIds = portalLinkedStudents
      ? new Set((portalLinkedStudents.students || []).map((s: any) => String(s.id)))
      : null;

    const unreadSet = new Set<string>();
    const addUnread = (id: string) => {
      if (id && !readSet.has(id)) unreadSet.add(id);
    };

    // 1. Leaves (non-teacher with leaves permission)
    const linkedLeaveFeedbackIds = new Set<string>();
    const parsedFeedbacks: Array<{ id: string; parsed: any }> = [];
    for (const r of feedbackAuditRows) {
      try {
        const parsed = JSON.parse(r.details || "{}");
        if (portalStudentIds && identity) {
          const ownsFeedback = parsed.student_id
            ? portalStudentIds.has(String(parsed.student_id))
            : parsed.created_by_user_id === identity.user.id;
          if (!ownsFeedback) continue;
        }
        parsedFeedbacks.push({ id: String(r.id), parsed });
      } catch {
        // skip malformed JSON details
      }
    }

    if (canViewLeaves) {
      const studentLeaves: any[] = Array.isArray(meta.student_leave_applications)
        ? meta.student_leave_applications
        : [];
      for (const s of studentLeaves) {
        if (s?.feedback_id) linkedLeaveFeedbackIds.add(String(s.feedback_id));
        if (!isClassAllowed(s?.class_id, s?.class_name)) continue;
        if (s?.status === "PENDING") {
          addUnread(`leave-student-${s.id}`);
        }
      }

      for (const { id, parsed } of parsedFeedbacks) {
        if (!isLeaveFeedback(parsed)) continue;
        if (linkedLeaveFeedbackIds.has(id)) continue;
        linkedLeaveFeedbackIds.add(id);
        if (!isClassAllowed(parsed.class_id, parsed.class_name)) continue;
        if ((parsed.status || "PENDING") === "PENDING") {
          addUnread(`leave-student-portal_fb_${id}`);
        }
      }

      const teacherLeaves: any[] = Array.isArray(meta.teacher_leave_applications)
        ? meta.teacher_leave_applications
        : [];
      const seenTeacherLeaveIds = new Set<string>();
      for (const t of teacherLeaves) {
        if (t?.id) seenTeacherLeaveIds.add(String(t.id));
        if (t?.status === "PENDING") {
          addUnread(`leave-teacher-${t.id}`);
        }
      }
      for (const slr of structuredStaffLeaves.leaves || []) {
        if (!slr?.id || seenTeacherLeaveIds.has(String(slr.id))) continue;
        const st =
          slr.status === "APPROVED"
            ? "APPROVED"
            : slr.status === "REJECTED"
              ? "REJECTED"
              : "PENDING";
        if (st === "PENDING") {
          addUnread(`leave-teacher-${slr.id}`);
        }
      }
    }

    // 2. Parent Feedbacks & Complaints
    if (canViewFeedbacks) {
      for (const { id, parsed } of parsedFeedbacks) {
        const isLeaveFb =
          linkedLeaveFeedbackIds.has(id) ||
          parsed.category === "ছুটির আবেদন" ||
          parsed.action_type === "LEAVE_APPLICATION" ||
          (parsed.action_type === "GENERAL" &&
            (Boolean(parsed.subject?.includes("ছুটি")) ||
              Boolean(parsed.description?.includes("ছুটি"))));
        if (isLeaveFb) continue;
        if (!isClassAllowed(parsed.class_id, parsed.class_name)) continue;
        if ((parsed.status || "PENDING") === "PENDING") {
          addUnread(`feedback-${id}`);
        }
      }
    }

    // 3. Online Admission Applications
    const rawAdmissions: any[] = Array.isArray(meta.admissions)
      ? meta.admissions
      : [];
    for (const a of rawAdmissions) {
      if (!a || a.is_archived) continue;
      if (!isClassAllowed(a.target_class_id || a.class_id, a.target_class_name || a.class_name)) {
        continue;
      }
      if (a.status === "PENDING") {
        addUnread(`admission-${a.id}`);
      }
    }

    // 4. Online & Offline Fee Payments
    for (const txn of Array.isArray(meta.online_transactions) ? meta.online_transactions : []) {
      if (
        isTeacher &&
        !allowedStudentIds.has(txn.student_id) &&
        !allowedStudentNames.has(String(txn.student_name || "").trim()) &&
        !isClassAllowed(txn.class_id, txn.class_name)
      ) {
        continue;
      }
      const isSuccess =
        txn.status === "SUCCESS" || txn.status === "PAID" || txn.status === "COMPLETED";
      if (isSuccess) {
        addUnread(`online-pay-${txn.id || txn.transaction_id}`);
      }
    }

    for (const pay of (Array.isArray(meta.payments) ? meta.payments : []).slice(0, 30)) {
      if (
        isTeacher &&
        !allowedStudentIds.has(pay.student_id) &&
        !allowedStudentNames.has(String(pay.student_name || "").trim()) &&
        !isClassAllowed(pay.class_id, pay.class_name)
      ) {
        continue;
      }
      addUnread(`fee-pay-${pay.id || pay.receipt_no}`);
    }

    // 5. Online Donations (non-teacher)
    if (!isTeacher) {
      for (const don of (Array.isArray(meta.online_donations) ? meta.online_donations : []).slice(
        0,
        20
      )) {
        const isVerified = don.status === "VERIFIED" || don.status === "COMPLETED";
        if (!isVerified) {
          addUnread(`donation-${don.id || don.trx_id}`);
        }
      }
    }

    // 6. Inventory Low Stock Alerts (non-teacher)
    if (!isTeacher) {
      for (const item of Array.isArray(meta.inventory?.items) ? meta.inventory.items : []) {
        if (!item || item.is_deleted || item.status === "ARCHIVED" || item.status === "DELETED") {
          continue;
        }
        const rawStock = item.in_stock_qty ?? item.quantity ?? item.current_stock;
        if (rawStock === undefined || rawStock === null) continue;
        const currentQty = Number(rawStock);
        const rawMin = item.min_stock_alert ?? item.min_stock ?? item.reorder_level;
        const minStock =
          rawMin !== undefined && rawMin !== null && Number(rawMin) > 0 ? Number(rawMin) : 3;
        if (!Number.isFinite(currentQty) || minStock <= 0) continue;
        if (currentQty < minStock) {
          addUnread(`inv-low-${item.id}`);
        }
      }
    }

    // 7. Library Overdue Borrows
    for (const b of overduesRes) {
      if (isTeacher && !allowedStudentIds.has(b.student_id)) continue;
      addUnread(`lib-overdue-${b.id}`);
    }

    // 8. System Notifications
    if (Array.isArray(meta.system_notifications)) {
      const fallbackIso = new Date().toISOString();
      const activeInvMap = new Map<string, number>();
      for (const it of meta.inventory?.items || []) {
        if (it?.name) {
          activeInvMap.set(String(it.name).trim(), Number(it.in_stock_qty ?? it.quantity ?? 0));
        }
      }
      meta.system_notifications.forEach((rawSys: any, idx: number) => {
        const sys = normalizeSystemNotificationItem(rawSys, idx, isTeacher, fallbackIso);
        if (!sys) return;
        if (
          sys.category === "INVENTORY" ||
          sys.title.includes("মজুদ ঘাটতি") ||
          sys.description.includes("বর্তমান মজুদ: ০")
        ) {
          let isStaleZero = false;
          activeInvMap.forEach((qty, name) => {
            if ((sys.title.includes(name) || sys.description.includes(name)) && qty > 0) {
              isStaleZero = true;
            }
          });
          if (isStaleZero) return;
        }
        if (isTeacher) {
          if (
            sys.category === "FINANCE" ||
            sys.category === "PAYMENT" ||
            sys.category === "INVENTORY" ||
            sys.category === "ADMISSION"
          ) {
            const mentionedOwnName =
              teacherCtx?.scope.display.name &&
              (sys.title.includes(teacherCtx.scope.display.name) ||
                sys.description.includes(teacherCtx.scope.display.name));
            if (!mentionedOwnName) return;
          }
          if (sys.category === "ACADEMIC") {
            const matchesAnyOwnClass = Array.from(allowedClassNames).some(
              (cn) => sys.title.includes(cn) || sys.description.includes(cn)
            );
            const mentionsAnyClass =
              sys.title.includes("জামাত") || sys.description.includes("জামাত");
            if (mentionsAnyClass && !matchesAnyOwnClass) return;
          }
        }
        if (!sys.isRead && (sys.status === "PENDING" || sys.status === "UNREAD")) {
          addUnread(sys.id);
        }
      });
    }

    const unreadIds = Array.from(unreadSet);
    return {
      unread: unreadIds.length,
      unreadIds,
      readIds: persistentReadIds,
    };
  } catch (err) {
    console.error("getUnreadNotificationCount error:", err);
    return { unread: 0, unreadIds: [], readIds: [] };
  }
}

/**
 * Aggregates all global notifications across all madrasa modules with persistent read tracking
 */
export async function getGlobalNotifications(limit = 60): Promise<{
  notifications: GlobalNotificationItem[];
  stats: NotificationStats;
  readIds: string[];
}> {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    let madrasaId = user ? await getAuthMadrasaId(supabase, user) : null;

    // P2-Fix: first-madrasa fallback সরানো — fail-closed (meta/reads খালি থাকবে)

    const items: GlobalNotificationItem[] = [];
    let meta: any = {};
    let persistentReadIds: string[] = [];
    const fallbackIso = new Date().toISOString();

    const { webTeacher } = await import("@/lib/portal/identity");
    const { maskPhoneNumber } = await import("@/lib/data-access-guards");

    const [
      metaRes,
      leaveResult,
      feedbacksRes,
      admissionsRes,
      teacherCtx,
      overduesRes,
    ] = await Promise.all([
      madrasaId
        ? getMadrasaMetadata(madrasaId).catch((err) => {
            console.warn("Error fetching madrasa metadata for notifications:", err);
            return {};
          })
        : Promise.resolve({}),
      getAllLeaveData({ includeDirectory: false }).catch((err) => {
        console.warn("Notification error fetching leaves:", err);
        return null;
      }),
      getParentFeedbacks().catch((err) => {
        console.warn("Notification error fetching feedbacks:", err);
        return [] as ParentFeedbackItem[];
      }),
      getAdmissionApplications().catch((err) => {
        console.warn("Notification error fetching admissions:", err);
        return [] as any[];
      }),
      webTeacher().catch(() => null),
      madrasaId
        ? (async () => {
            try {
              const adminClient = await createAdminClient();
              const todayStr = toDhakaDateString();
              const { data } = await adminClient
                .from("borrow_records")
                .select(
                  "id, book_id, student_id, due_date, status, books(title), students(first_name, last_name, roll_number)"
                )
                .eq("madrasa_id", madrasaId)
                .eq("status", "BORROWED")
                .lt("due_date", todayStr)
                .limit(20);
              return Array.isArray(data) ? data : [];
            } catch {
              return [];
            }
          })()
        : Promise.resolve([]),
    ]);

    meta = metaRes || {};
    persistentReadIds = Array.isArray(meta.read_notification_ids) ? meta.read_notification_ids : [];
    const readSet = new Set(persistentReadIds);
    const isTeacher = !!teacherCtx;
    const allowedClassIds = new Set(teacherCtx?.scope.classes.map((c) => c.id) || []);
    const allowedClassNames = new Set(
      teacherCtx?.scope.classes.map((c) => String(c.name || "").trim()).filter(Boolean) || []
    );

    const isClassAllowed = (classId?: string | null, className?: string | null) => {
      if (!isTeacher) return true;
      if (classId && allowedClassIds.has(classId)) return true;
      if (className && allowedClassNames.has(String(className).trim())) return true;
      return false;
    };

    // Map students for fee payment scoping when caller is a teacher
    let allowedStudentIds = new Set<string>();
    let allowedStudentNames = new Set<string>();
    if (isTeacher && madrasaId && allowedClassIds.size > 0) {
      const adminClient = await createAdminClient();
      const { data: tStudents } = await adminClient
        .from("students")
        .select("id, first_name, last_name, class_id")
        .eq("madrasa_id", madrasaId)
        .in("class_id", Array.from(allowedClassIds));
      for (const s of tStudents || []) {
        allowedStudentIds.add(s.id);
        const fullName = `${s.first_name || ""} ${s.last_name || ""}`.trim();
        if (fullName) allowedStudentNames.add(fullName);
      }
    }

    // 1. Fetch Leaves Data (Both Student and Teacher)
    const linkedLeaveFeedbackIds = new Set<string>();
    if (leaveResult && !leaveResult.error) {
      const studentLeaves: StudentLeaveApplication[] = leaveResult.studentLeaves || [];
      const teacherLeaves: TeacherLeaveApplication[] = leaveResult.teacherLeaves || [];

      studentLeaves.forEach((s) => {
        if (s.feedback_id) linkedLeaveFeedbackIds.add(s.feedback_id);
        if (!isClassAllowed((s as any).class_id, s.class_name)) return;
        const isPending = s.status === "PENDING";
        items.push({
          id: `leave-student-${s.id}`,
          category: "LEAVE",
          title: `শিক্ষার্থীর ছুটির আবেদন: ${s.student_name}`,
          description: `${s.leave_type || "ছুটি"} • জামাত: ${s.class_name || "অনির্দিষ্ট"} • মেয়াদ: ${s.start_date} হতে ${s.end_date} (${toBanglaNumber(s.total_days)} দিন)। কারণ: ${s.reason}`,
          timestamp: s.created_at || new Date().toISOString(),
          link: isTeacher ? "/teacher-portal/leaves" : "/dashboard/attendance/leaves",
          status: isPending ? "PENDING" : "RESOLVED",
          severity: isPending ? "WARNING" : "INFO",
          sourceModule: "হাজিরা ও ছুটি",
          senderName: s.student_name,
          senderRole: "শিক্ষার্থী",
          metadata: {
            leave_id: s.id,
            type: "student",
            status: s.status,
          },
        });
      });

      teacherLeaves.forEach((t) => {
        if (
          isTeacher &&
          !teacherCtx?.scope.keys.includes((t as any).teacher_id) &&
          t.teacher_name !== teacherCtx?.scope.display.name
        ) {
          return;
        }
        const isPending = t.status === "PENDING";
        items.push({
          id: `leave-teacher-${t.id}`,
          category: "LEAVE",
          title: `উস্তাদের ছুটির আবেদন: ${t.teacher_name}`,
          description: `${t.leave_type_name_bn || "ছুটি"} • পদবি: ${t.designation || "শিক্ষক"} • মেয়াদ: ${t.start_date} হতে ${t.end_date} (${toBanglaNumber(t.total_days)} দিন)। কারণ: ${t.reason}`,
          timestamp: t.created_at || new Date().toISOString(),
          link: isTeacher ? "/teacher-portal/leaves" : "/dashboard/attendance/leaves",
          status: isPending ? "PENDING" : "RESOLVED",
          severity: isPending ? "WARNING" : "INFO",
          sourceModule: "হাজিরা ও ছুটি",
          senderName: t.teacher_name,
          senderRole: "শিক্ষক/স্টাফ",
          metadata: {
            leave_id: t.id,
            type: "teacher",
            status: t.status,
          },
        });
      });
    }

    // 2. Fetch Parent Feedbacks & Complaints (skip leave requests already shown in section 1)
    const feedbacks: ParentFeedbackItem[] = Array.isArray(feedbacksRes) ? feedbacksRes : [];
    feedbacks.forEach((f) => {
      const isLeaveFeedback =
        linkedLeaveFeedbackIds.has(f.id) ||
        f.category === "ছুটির আবেদন" ||
        (f.action_type as string) === "LEAVE_APPLICATION" ||
        (f.action_type === "GENERAL" &&
          (Boolean(f.subject?.includes("ছুটি")) || Boolean(f.description?.includes("ছুটি"))));
      if (isLeaveFeedback) return;
      if (!isClassAllowed((f as any).class_id, f.class_name)) return;

      const isComplaint = f.action_type === "COMPLAINT";
      const isPending = f.status === "PENDING";
      items.push({
        id: `feedback-${f.id}`,
        category: "COMPLAINT",
        title: isComplaint ? `অভিযোগ: ${f.guardian_name || "অভিভাবক"}` : `মতামত/পরামর্শ: ${f.guardian_name || "অভিভাবক"}`,
        description: `বিষয়: ${f.subject} • শিক্ষার্থী: ${f.student_name || "অনির্দিষ্ট"} (${f.class_name || ""}) • বিবরণ: ${f.description?.slice(0, 90) || ""}`,
        timestamp: f.created_at || new Date().toISOString(),
        link: isTeacher ? "/teacher-portal/notices" : "/dashboard/communication/feedback",
        status: isPending ? "PENDING" : "RESOLVED",
        severity: isComplaint ? "CRITICAL" : "INFO",
        sourceModule: "অভিভাবক যোগাযোগ",
        senderName: f.guardian_name,
        senderRole: "অভিভাবক",
        metadata: {
          feedback_id: f.id,
          action_type: f.action_type,
          status: f.status,
        },
      });
    });

    // 3. Fetch Online Admissions Applications
    const admissions = Array.isArray(admissionsRes) ? admissionsRes : [];
    admissions.forEach((a) => {
      if (!isClassAllowed(a.target_class_id || a.class_id, a.target_class_name || a.class_name)) {
        return;
      }
      const isPending = a.status === "PENDING";
      const displayPhone = isTeacher
        ? maskPhoneNumber(a.guardian_phone || "")
        : a.guardian_phone || "N/A";
      items.push({
        id: `admission-${a.id}`,
        category: "ADMISSION",
        title: `নতুন ভর্তি আবেদন: ${a.applicant_name_bn}`,
        description: `আবেদন নং: ${a.application_no} • শ্রেণি: ${a.target_class_name || "অনির্দিষ্ট"} • অভিভাবকের ফোন: ${displayPhone}`,
        timestamp: a.created_at || a.submitted_at || new Date().toISOString(),
        link: isTeacher ? "/teacher-portal/students" : "/dashboard/admissions",
        status: isPending ? "PENDING" : "RESOLVED",
        severity: isPending ? "INFO" : "SUCCESS",
        sourceModule: "ভর্তি ব্যবস্থাপনা",
        senderName: a.applicant_name_bn,
        senderRole: "ভর্তিচ্ছু শিক্ষার্থী",
        metadata: {
          admission_id: a.id,
          status: a.status,
        },
      });
    });

    // 4. Fetch Online & Offline Fee Payments (New Payments)
    if (madrasaId) {
      try {
        // Online transactions (bKash, Nagad, etc.)
        const onlineTxns: any[] = meta.online_transactions || [];
        onlineTxns.forEach((txn) => {
          if (
            isTeacher &&
            !allowedStudentIds.has(txn.student_id) &&
            !allowedStudentNames.has(String(txn.student_name || "").trim()) &&
            !isClassAllowed(txn.class_id, txn.class_name)
          ) {
            return;
          }
          const isSuccess = txn.status === "SUCCESS" || txn.status === "PAID" || txn.status === "COMPLETED";
          const txnAmount = Number(
            txn.total_amount_received ?? txn.paid_amount ?? txn.amount ?? txn.total_amount ?? 0
          );
          items.push({
            id: `online-pay-${txn.id || txn.transaction_id}`,
            category: "PAYMENT",
            title: `অনলাইন পেমেন্ট: ${txn.student_name || "শিক্ষার্থী"} (৳${toBanglaNumber(txnAmount)})`,
            description: `গেটওয়ে: ${txn.payment_channel || "অনলাইন"} • ট্রানজেকশন আইডি: ${txn.transaction_id || txn.gateway_trx_id || "N/A"} • রোল: ${txn.student_roll || txn.roll_number || "অনির্দিষ্ট"}`,
            timestamp: txn.created_at || (txn.payment_date ? `${txn.payment_date}T12:00:00.000Z` : new Date().toISOString()),
            link: isTeacher ? "/teacher-portal/students" : "/dashboard/accounting/gateway",
            status: isSuccess ? "PENDING" : "RESOLVED", // Pending review by accountant until acknowledged
            severity: "SUCCESS",
            sourceModule: "অনলাইন পেমেন্ট গেটওয়ে",
            senderName: txn.student_name,
            senderRole: "অভিভাবক / শিক্ষার্থী",
            metadata: {
              transaction_id: txn.transaction_id,
              amount: txnAmount,
              status: txn.status,
            },
          });
        });

        // General fee payments from fee management
        const feePayments: any[] = meta.payments || [];
        feePayments.slice(0, 30).forEach((pay) => {
          if (
            isTeacher &&
            !allowedStudentIds.has(pay.student_id) &&
            !allowedStudentNames.has(String(pay.student_name || "").trim()) &&
            !isClassAllowed(pay.class_id, pay.class_name)
          ) {
            return;
          }
          const payAmount = Number(
            pay.total_amount_received ??
              pay.paid_amount ??
              pay.net_amount ??
              pay.total_amount ??
              pay.amount ??
              0
          );
          items.push({
            id: `fee-pay-${pay.id || pay.receipt_no}`,
            category: "FINANCE",
            title: `ফি আদায়: রসিদ নং #${toBanglaNumber(pay.receipt_no || "")} (৳${toBanglaNumber(payAmount)})`,
            description: `শিক্ষার্থী: ${pay.student_name || "শিক্ষার্থী"} • মাধ্যম: ${pay.payment_method || "নগদ"} • তারিখ: ${pay.payment_date || ""}`,
            timestamp: pay.created_at || (pay.payment_date ? `${pay.payment_date}T12:00:00.000Z` : new Date().toISOString()),
            link: isTeacher ? "/teacher-portal/students" : "/dashboard/accounting/payments",
            status: "PENDING",
            severity: "INFO",
            sourceModule: "ফি ও হিসাব ব্যবস্থাপনা",
            senderName: pay.collected_by_name || "হিসাবরক্ষক",
            senderRole: "হিসাব বিভাগ",
            metadata: {
              payment_id: pay.id,
              receipt_no: pay.receipt_no,
              amount: payAmount,
            },
          });
        });
      } catch (err) {
        console.warn("Notification error fetching fee payments:", err);
      }

      // 5. Fetch Online Donations & Fundraising Collections (Admin / Finance only)
      if (!isTeacher) {
        try {
          const seenDonIds = new Set<string>();
          const onlineDonations: any[] = [
            ...(Array.isArray(meta.online_donations) ? meta.online_donations : []),
            ...(Array.isArray((meta as any).zakat_donations) ? (meta as any).zakat_donations : []),
          ].filter((d) => {
            const key = String(d?.id || d?.trx_id || "");
            if (!key) return true;
            if (seenDonIds.has(key)) return false;
            seenDonIds.add(key);
            return true;
          });
          onlineDonations.slice(0, 20).forEach((don) => {
            const isVerified = don.status === "VERIFIED" || don.status === "COMPLETED";
            items.push({
              id: `donation-${don.id || don.trx_id}`,
              category: "FINANCE",
              title: `অনলাইন দান প্রাপ্তি: ৳${toBanglaNumber(don.amount)} (${don.donor_name || "নাম প্রকাশে অনিচ্ছুক"})`,
              description: `ফান্ড: ${don.fund_name || "সাধারণ ফান্ড"} • মাধ্যম: ${don.payment_method || "অনলাইন"} • ট্রানজেকশন: ${don.trx_id || "N/A"} • ফোন: ${don.donor_phone || "N/A"}`,
              timestamp: don.date || don.created_at || new Date().toISOString(),
              link: "/dashboard/fundraising/online-donations",
              status: isVerified ? "RESOLVED" : "PENDING",
              severity: "SUCCESS",
              sourceModule: "অনলাইন অনুদান ও তহবিল",
              senderName: don.donor_name,
              senderRole: "সম্মানিত দাতা",
              metadata: {
                donation_id: don.id,
                amount: don.amount,
                fund_id: don.fund_id,
              },
            });
          });
        } catch (err) {
          console.warn("Notification error fetching donations:", err);
        }
      }

      // 6. Fetch Inventory Low Stock Alerts (Admin / Inventory Manager only)
      if (!isTeacher) {
        try {
          const invItems: any[] = meta.inventory?.items || [];
          invItems.forEach((item) => {
            if (!item || item.is_deleted || item.status === "ARCHIVED" || item.status === "DELETED") {
              return;
            }
            const rawStock = item.in_stock_qty ?? item.quantity ?? item.current_stock;
            if (rawStock === undefined || rawStock === null) return;
            const currentQty = Number(rawStock);
            const rawMin = item.min_stock_alert ?? item.min_stock ?? item.reorder_level;
            const minStock =
              rawMin !== undefined && rawMin !== null && Number(rawMin) > 0
                ? Number(rawMin)
                : 3;
            if (!Number.isFinite(currentQty) || minStock <= 0) return;
            if (currentQty < minStock) {
              items.push({
                id: `inv-low-${item.id}`,
                category: "INVENTORY",
                title: `মজুদ ঘাটতি সতর্কতা: ${item.name}`,
                description: `বর্তমান মজুদ: ${toBanglaNumber(currentQty)} ${item.unit || "টি"} (সর্বনিম্ন সতর্কতা সীমা: ${toBanglaNumber(minStock)} ${item.unit || "টি"}) • ক্যাটাগরি: ${item.category || "মালামাল"}`,
                timestamp: item.updated_at || item.created_at || new Date().toISOString(),
                link: "/dashboard/inventory",
                status: "PENDING",
                severity: "WARNING",
                sourceModule: "সম্পদ ও ইনভেন্টরি",
                senderName: "সিস্টেম ইনভেন্টরি মনিটর",
                senderRole: "অটোমেশন",
                metadata: {
                  item_id: item.id,
                  quantity: currentQty,
                  min_stock: minStock,
                },
              });
            }
          });
        } catch (err) {
          console.warn("Notification error fetching inventory alerts:", err);
        }
      }
    }

    // 7. Fetch Library Overdue Book Returns (Borrow Records)
    if (madrasaId && Array.isArray(overduesRes) && overduesRes.length > 0) {
      overduesRes.forEach((b: any) => {
        if (isTeacher && !allowedStudentIds.has(b.student_id)) return;
        const bookTitle = b.books?.title || "কিতাব";
        const studentName = `${b.students?.first_name || ""} ${b.students?.last_name || ""}`.trim() || "শিক্ষার্থী";
        items.push({
          id: `lib-overdue-${b.id}`,
          category: "LIBRARY",
          title: `কিতাব ফেরত বিলম্ব: ${bookTitle}`,
          description: `গ্রহীতা: ${studentName} (রোল: ${toBanglaNumber(b.students?.roll_number || "")}) • নির্ধারিত শেষ তারিখ: ${b.due_date}`,
          timestamp: b.due_date ? `${b.due_date}T00:00:00.000Z` : fallbackIso,
          link: isTeacher ? "/teacher-portal/students" : "/dashboard/library",
          status: "PENDING",
          severity: "WARNING",
          sourceModule: "মাদরাসা গ্রন্থাগার",
          senderName: studentName,
          senderRole: "শিক্ষার্থী",
          metadata: {
            borrow_id: b.id,
            due_date: b.due_date,
          },
        });
      });
    }

    // 8. Fetch Custom System Notifications & Broadcasts
    if (madrasaId && Array.isArray(meta.system_notifications)) {
      try {
        const sysList: any[] = meta.system_notifications;
        const activeInvMap = new Map<string, number>();
        for (const it of meta.inventory?.items || []) {
          if (it?.name) {
            activeInvMap.set(String(it.name).trim(), Number(it.in_stock_qty ?? it.quantity ?? 0));
          }
        }
        sysList.forEach((rawSys, idx) => {
          const sys = normalizeSystemNotificationItem(rawSys, idx, isTeacher, fallbackIso);
          if (!sys) return;
          // Skip stale inventory 0-stock notifications when the item currently has positive stock
          if (
            sys.category === "INVENTORY" ||
            sys.title.includes("মজুদ ঘাটতি") ||
            sys.description.includes("বর্তমান মজুদ: ০")
          ) {
            let isStaleZero = false;
            activeInvMap.forEach((qty, name) => {
              if ((sys.title.includes(name) || sys.description.includes(name)) && qty > 0) {
                isStaleZero = true;
              }
            });
            if (isStaleZero) return;
          }
          if (isTeacher) {
            // Hide madrasa-wide accounting/expense/salary/other-class system alerts from regular teachers
            if (
              sys.category === "FINANCE" ||
              sys.category === "PAYMENT" ||
              sys.category === "INVENTORY" ||
              sys.category === "ADMISSION"
            ) {
              const mentionedOwnName =
                teacherCtx?.scope.display.name &&
                (sys.title.includes(teacherCtx.scope.display.name) ||
                  sys.description.includes(teacherCtx.scope.display.name));
              if (!mentionedOwnName) return;
            }
            if (sys.category === "ACADEMIC") {
              const matchesAnyOwnClass = Array.from(allowedClassNames).some(
                (cn) => sys.title.includes(cn) || sys.description.includes(cn)
              );
              const mentionsAnyClass =
                sys.title.includes("জামাত") || sys.description.includes("জামাত");
              if (mentionsAnyClass && !matchesAnyOwnClass) return;
            }
          }
          items.push(sys);
        });
      } catch (err) {
        console.warn("Notification error fetching system notifications:", err);
      }
    }

    // Apply persistent read statuses
    items.forEach((item) => {
      const isRead = readSet.has(item.id);
      item.isRead = Boolean(item.isRead || isRead);
      if (item.isRead) {
        item.status = "RESOLVED";
      }
    });

    // Sort by timestamp descending (newest first) with NaN-safe comparator
    items.sort((a, b) => {
      const tb = new Date(b.timestamp).getTime();
      const ta = new Date(a.timestamp).getTime();
      return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
    });

    // Calculate dynamic stats taking persistent read tracking into account
    const unreadItems = items.filter((i) => !readSet.has(i.id) && !i.isRead && (i.status === "PENDING" || i.status === "UNREAD"));
    const pendingLeaves = items.filter((i) => i.category === "LEAVE" && !readSet.has(i.id) && i.status === "PENDING").length;
    const pendingComplaints = items.filter((i) => i.category === "COMPLAINT" && !readSet.has(i.id) && i.status === "PENDING").length;
    const pendingAdmissions = items.filter((i) => i.category === "ADMISSION" && !readSet.has(i.id) && i.status === "PENDING").length;
    const pendingPayments = items.filter((i) => (i.category === "PAYMENT" || i.category === "FINANCE") && !readSet.has(i.id) && i.status === "PENDING").length;
    const pendingDonations = items.filter((i) => String(i.id || "").startsWith("donation-") && !readSet.has(i.id) && i.status === "PENDING").length;
    const pendingAlerts = items.filter((i) => (i.category === "ATTENDANCE" || i.category === "LIBRARY" || i.category === "INVENTORY") && !readSet.has(i.id) && i.status === "PENDING").length;

    const stats: NotificationStats = {
      total: items.length,
      unread: unreadItems.length,
      pendingLeaves,
      pendingComplaints,
      pendingAdmissions,
      pendingPayments,
      pendingDonations,
      pendingAlerts,
    };

    return {
      notifications: items.slice(0, limit),
      stats,
      readIds: persistentReadIds,
    };
  } catch (err) {
    console.error("getGlobalNotifications error:", err);
    return {
      notifications: [],
      stats: {
        total: 0,
        unread: 0,
        pendingLeaves: 0,
        pendingComplaints: 0,
        pendingAdmissions: 0,
        pendingPayments: 0,
        pendingDonations: 0,
        pendingAlerts: 0,
      },
      readIds: [],
    };
  }
}

/**
 * Persistently marks a notification as read in the database
 */
export async function markNotificationAsRead(notificationId: string): Promise<{
  success: boolean;
  readIds?: string[];
  error?: string;
}> {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    let madrasaId = user ? await getAuthMadrasaId(supabase, user) : null;

    // P2-Fix: first-madrasa fallback সরানো — fail-closed

    if (!madrasaId) return { success: false, error: "মাদরাসা পাওয়া যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    const existingReadIds: string[] = Array.isArray(meta.read_notification_ids) ? meta.read_notification_ids : [];

    if (!existingReadIds.includes(notificationId)) {
      existingReadIds.push(notificationId);
      // Keep up to 2500 IDs to avoid bloat
      if (existingReadIds.length > 2500) {
        existingReadIds.splice(0, existingReadIds.length - 2500);
      }
      meta.read_notification_ids = existingReadIds;
      const saved = await saveMadrasaMetadata(madrasaId, meta);
      if (!saved) {
        return { success: false, error: "পঠিত হিসেবে সংরক্ষণ ব্যর্থ হয়েছে।" };
      }
    }

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/notifications");

    return { success: true, readIds: existingReadIds };
  } catch (err: any) {
    console.error("Error marking notification as read:", err);
    return { success: false, error: err.message || "পঠিত হিসেবে সংরক্ষণ ব্যর্থ।" };
  }
}

/**
 * Persistently marks all notifications (or a given category / explicit IDs) as read in the database
 */
export async function markAllNotificationsAsRead(
  category?: NotificationCategory,
  explicitIds?: string[]
): Promise<{
  success: boolean;
  readIds?: string[];
  error?: string;
}> {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    let madrasaId = user ? await getAuthMadrasaId(supabase, user) : null;

    // P2-Fix: first-madrasa fallback সরানো — fail-closed

    if (!madrasaId) return { success: false, error: "মাদরাসা পাওয়া যায়নি।" };

    let idsToMark: string[] = [];
    if (Array.isArray(explicitIds) && explicitIds.length > 0) {
      idsToMark = explicitIds;
    } else {
      // Fetch current notifications to gather all IDs
      const res = await getGlobalNotifications(150);
      const targetItems = category
        ? res.notifications.filter((n) =>
            category === "PAYMENT"
              ? n.category === "PAYMENT" || n.category === "FINANCE"
              : n.category === category
          )
        : res.notifications;
      idsToMark = targetItems.map((item) => item.id);
    }

    const meta = await getMadrasaMetadata(madrasaId);
    const currentReadIds: string[] = Array.isArray(meta.read_notification_ids) ? meta.read_notification_ids : [];
    const readSet = new Set(currentReadIds);

    idsToMark.forEach((id) => {
      if (id) readSet.add(id);
    });

    const updatedReadIds = Array.from(readSet);
    if (updatedReadIds.length > 2500) {
      updatedReadIds.splice(0, updatedReadIds.length - 2500);
    }

    meta.read_notification_ids = updatedReadIds;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { success: false, error: "সব পঠিত হিসেবে সংরক্ষণ ব্যর্থ হয়েছে।" };
    }

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/notifications");

    return { success: true, readIds: updatedReadIds };
  } catch (err: any) {
    console.error("Error marking all notifications as read:", err);
    return { success: false, error: err.message || "সব পঠিত হিসেবে সংরক্ষণ ব্যর্থ।" };
  }
}

/**
 * Toggles or resets read status for a specific notification
 */
export async function toggleNotificationReadStatus(notificationId: string, isRead: boolean): Promise<{
  success: boolean;
  isRead: boolean;
  error?: string;
}> {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    let madrasaId = user ? await getAuthMadrasaId(supabase, user) : null;

    // P2-Fix: first-madrasa fallback সরানো — fail-closed

    if (!madrasaId) return { success: false, isRead: false, error: "মাদরাসা পাওয়া যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    let readIds: string[] = Array.isArray(meta.read_notification_ids) ? meta.read_notification_ids : [];

    if (isRead) {
      if (!readIds.includes(notificationId)) {
        readIds.push(notificationId);
      }
    } else {
      readIds = readIds.filter((id) => id !== notificationId);
    }

    meta.read_notification_ids = readIds;
    await saveMadrasaMetadata(madrasaId, meta);

    revalidatePath("/dashboard");
    revalidatePath("/dashboard/notifications");

    return { success: true, isRead };
  } catch (err: any) {
    console.error("Error toggling read status:", err);
    return { success: false, isRead, error: err.message };
  }
}

/**
 * Creates a custom system broadcast or alert notification
 */
export async function createSystemNotification(data: {
  title: string;
  description: string;
  category?: NotificationCategory;
  severity?: NotificationSeverity;
  link?: string;
  sourceModule?: string;
}) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("generic");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদরাসা পাওয়া যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    if (!meta.system_notifications) {
      meta.system_notifications = [];
    }

    const newNotification: GlobalNotificationItem = {
      id: `sys-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      category: data.category || "SYSTEM",
      title: data.title,
      description: data.description,
      timestamp: new Date().toISOString(),
      link: data.link || "/dashboard",
      status: "PENDING",
      severity: data.severity || "INFO",
      sourceModule: data.sourceModule || "সিস্টেম নোটিশ",
      senderName: user?.email || "অ্যাডমিন",
    };

    meta.system_notifications.unshift(newNotification);
    if (meta.system_notifications.length > 100) {
      meta.system_notifications = meta.system_notifications.slice(0, 100);
    }

    await saveMadrasaMetadata(madrasaId, meta);
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/notifications");
    return { success: true, notification: newNotification };
  } catch (err) {
    console.error("createSystemNotification error:", err);
    return { error: "নোটিফিকেশন তৈরি করতে সমস্যা হয়েছে।" };
  }
}

/**
 * Clears or marks all custom system notifications as read
 */
export async function clearSystemNotifications() {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("generic");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদরাসা পাওয়া যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    meta.system_notifications = [];
    await saveMadrasaMetadata(madrasaId, meta);
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/notifications");
    return { success: true };
  } catch (err) {
    return { error: "ক্লিয়ার করতে সমস্যা হয়েছে।" };
  }
}

