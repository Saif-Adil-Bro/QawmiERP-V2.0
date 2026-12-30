"use server";
import {rows} from "@/lib/portal/queries";
import {webIdentity, hasRole, linkedStudents} from '@/lib/portal/identity';
import {studentRoles,teacherRoles,isLeaveFeedback,validDate} from '@/lib/portal/rules';

import { toDhakaDateString } from "@/lib/date-utils";
import { writeGuard } from "@/lib/action-authorization";
import { loadServerPermissions } from "@/lib/permissions-server";
import { canViewUnmaskedField, maskPhoneNumber } from "@/lib/pii-masking";
import { revalidatePath } from "next/cache";
import { createAdminClient, createClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "./students";
import { getMadrasaMetadata, patchMadrasaMetadata } from "@/lib/sessions";
import { sendSMS, sendBulkSMS, getSMSGatewayConfig } from "./communication";
import { normalizePhoneNumber } from "@/lib/sms-gateway";
import { toBanglaNumber } from "@/lib/numberToBangla";
import { logAuditEvent } from "@/lib/audit-log";
import {
  computeAbsenceStreakAndMonthly,
  computeRosterAttendanceTruth,
  resolveStudentClassName,
} from "@/lib/attendance-truth";
import {
  ParentFeedbackItem,
  AbsenceAlertSettings,
  AbsentStudentInfo,
  FeeAlertStudentInfo,
  DEFAULT_ABSENCE_SETTINGS,
  DEFAULT_FEE_ALERT_TEMPLATE,
  type AdminMessagingClassOption,
  type AdminMessagingControlOverview,
  type AdminTeacherAccessRow,
  type ConversationSummary,
  type ConversationType,
  type EligibleTeacherOption,
  type MessageView,
  type MessagingAccessControlConfig,
  type MessagingErrorCode,
  type MessagingStudentOption,
  type MessagingUiPreferences,
} from "./parent-communication-types";
import {
  canManageMessagingAccessControl,
  DEFAULT_MESSAGING_ACCESS_CONTROL,
  DEFAULT_MESSAGING_UI_PREFS,
  findOrCreateConversation,
  getUnreadSummary,
  getUserMessagingUiPrefs,
  listConversations,
  listEligibleTeachersForStudent,
  listMessages,
  listMessagingStudents,
  loadAdminMessagingControlOverview,
  markConversationRead,
  resolveWebMessagingActor,
  saveMessagingAccessControl,
  saveUserMessagingUiPrefs,
  sendMessage,
} from "@/lib/messaging";

export type {
  ParentFeedbackItem,
  AbsenceAlertSettings,
  AbsentStudentInfo,
  FeeAlertStudentInfo,
  AdminMessagingClassOption,
  AdminMessagingControlOverview,
  AdminTeacherAccessRow,
  ConversationSummary,
  ConversationType,
  EligibleTeacherOption,
  MessageView,
  MessagingAccessControlConfig,
  MessagingErrorCode,
  MessagingStudentOption,
  MessagingUiPreferences,
};

// -------------------------------------------------------------
// 1. PARENT FEEDBACK & APPOINTMENTS (CRUD)
// -------------------------------------------------------------

export async function getParentFeedbacks(filter?: {
  studentId?: string;
  leaveOnly?: boolean;
  status?: string;
  type?: string;
}): Promise<ParentFeedbackItem[]> {
  try {
    const adminClient = await createAdminClient();
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = user ? await getAuthMadrasaId(supabase, user) : null;

    // ⛔ আগে মাদ্রাসা না পেলে "প্রথম মাদ্রাসা"-তে fallback হতো — ফলে ভিন্ন/অনিবন্ধিত
    // ব্যবহারকারী অন্য মাদ্রাসার অভিভাবক-অভিযোগ পড়তে পারত। এখন fail-closed।
    if (!madrasaId) return [];

    // ⛔ পোর্টাল প্রাইভেসি: অভিভাবক/শিক্ষার্থী যেন অন্য অভিভাবকের অভিযোগ,
    // পরামর্শ বা সাক্ষাতের আবেদন পড়তে না পারেন। স্টাফ/কর্মকর্তা (যাঁদের
    // communication মডিউলে অনুমতি আছে) আগের মতোই মাদ্রাসার সব ফিডব্যাক দেখবেন।
    const staffView = (
      await writeGuard(
        filter?.leaveOnly ? "leavesRead" : "communication",
        undefined,
        { allowInReadOnly: true }
      )
    ).allowed;

    const i = await webIdentity(true); if (!i) return [];
    const portal = hasRole(i,studentRoles);
    if ((!staffView || hasRole(i,teacherRoles)) && !portal) return [];
    const isSeniorAdminStaff =
      staffView &&
      !hasRole(i, teacherRoles) &&
      hasRole(i, ["super_admin", "admin", "muhtamim", "naib_muhtamim"]);
    const portalOwnership =
      portal && (!isSeniorAdminStaff || !filter?.leaveOnly)
        ? { userId: i.user.id, studentIds: new Set((await linkedStudents(i)).students.map((s) => s.id)) }
        : null;
    const allowUnmaskedPhone = portal
      ? true
      : canViewUnmaskedField(i.perms?.summary, "leaves", "phone");
    const records = await rows(()=>adminClient
      .from("fee_audit_logs")
      .select("id, madrasa_id, action, user_name, user_role, record_id, details, created_at")
      .eq("madrasa_id", madrasaId)
      .like("action", "PARENT_FEEDBACK%")
      .order("created_at", { ascending: false }), false, "id", 300);

    const items: ParentFeedbackItem[] = [];

    for (const r of records) {
      try {
        const parsed = JSON.parse(r.details || "{}");

        if (filter?.leaveOnly && !isLeaveFeedback(parsed)) continue;
        // ⛔ পোর্টাল ব্যবহারকারী কেবল নিজের/নিজের সন্তানের ফিডব্যাক দেখবেন
        if (portalOwnership) {
          const ownsFeedback =
            parsed.student_id ? portalOwnership.studentIds.has(String(parsed.student_id)) : parsed.created_by_user_id === portalOwnership.userId;

          if (!ownsFeedback) continue;
        }

        // Filter by studentId if specified
        if (filter?.studentId && parsed.student_id !== filter.studentId) {
          continue;
        }

        // Filter by status if specified
        if (filter?.status && filter.status !== "ALL" && parsed.status !== filter.status) {
          continue;
        }

        // Filter by action_type if specified
        if (filter?.type && filter.type !== "ALL" && parsed.action_type !== filter.type) {
          continue;
        }

        items.push({
          id: r.id,
          madrasa_id: r.madrasa_id,
          action_type: parsed.action_type || "SUGGESTION",
          type_bangla: parsed.type_bangla || "পরামর্শ",
          category: parsed.category || "সাধারণ",
          subject: parsed.subject || "সাধারণ বিষয়",
          description: parsed.description || "",
          student_id: parsed.student_id,
          student_name: parsed.student_name,
          student_roll: parsed.student_roll,
          class_name: parsed.class_name,
          guardian_name: r.user_name || parsed.guardian_name || "সম্মানিত অভিভাবক",
          guardian_phone: allowUnmaskedPhone
            ? parsed.guardian_phone || ""
            : maskPhoneNumber(parsed.guardian_phone),
          urgency: parsed.urgency || "Normal",
          urgency_bangla: parsed.urgency_bangla || "সাধারণ",
          preferred_date: parsed.preferred_date,
          preferred_time: parsed.preferred_time,
          target_person: parsed.target_person || "মুহতামিম সাহেব",
          status: parsed.status || "PENDING",
          status_bangla: parsed.status_bangla || "অপেক্ষমান",
          official_response: parsed.official_response,
          responded_by: parsed.responded_by,
          responded_at: parsed.responded_at,
          created_at: r.created_at,
          updated_at: parsed.updated_at,
        });
      } catch {
        // Skip corrupted JSON
      }
    }

    return items;
  } catch (err) {
    console.error("getParentFeedbacks exception:", err);
    throw err;
  }
}

const VALID_FEEDBACK_TYPES = new Set([
  "COMPLAINT",
  "SUGGESTION",
  "APPOINTMENT",
  "GENERAL",
]);

const VALID_FEEDBACK_URGENCIES = new Set(["Normal", "Important", "Urgent"]);

const VALID_FEEDBACK_STATUSES = new Set([
  "PENDING",
  "IN_REVIEW",
  "RESOLVED",
  "CLOSED",
]);

const VALID_FEEDBACK_CATEGORIES = new Set(
  [
    "পড়াশোনা ও হিফজ",
    "পড়াশোনা ও হিফজ",
    "বোর্ডিং ও খাবার",
    "স্বাস্থ্য ও আচরণ",
    "ফি ও হিসাব",
    "ছুটি ও হাজিরা",
    "অন্যান্য",
    "সাধারণ",
    "শিক্ষা",
    "অফিস",
  ].map((c) => c.normalize("NFC"))
);

export async function createParentFeedback(data: {
  action_type: "COMPLAINT" | "SUGGESTION" | "APPOINTMENT" | "GENERAL";
  category: string;
  subject: string;
  description: string;
  student_id?: string;
  student_name?: string;
  student_roll?: string;
  class_name?: string;
  guardian_name: string;
  guardian_phone: string;
  urgency?: "Normal" | "Important" | "Urgent";
  preferred_date?: string;
  preferred_time?: string;
  target_person?: string;
}) {
  try {
    const i = await webIdentity();
    if (!i || !i.tenant || !i.user?.id) {
      return { error: "অননুমোদিত অ্যাক্সেস। অনুগ্রহ করে লগইন করুন।" };
    }
    const madrasaId = i.tenant;
    const adminClient = await createAdminClient();

    // Strict enum + length validation
    const actionType = String(data.action_type || "").trim();
    if (!VALID_FEEDBACK_TYPES.has(actionType)) {
      return { error: "আবেদনের ধরন সঠিক নয়।" };
    }

    const urgency = String(data.urgency || "Normal").trim();
    if (!VALID_FEEDBACK_URGENCIES.has(urgency)) {
      return { error: "জরুরিতার মাত্রা সঠিক নয়।" };
    }

    const subject = String(data.subject || "").trim();
    const description = String(data.description || "").trim();
    if (!subject || !description) {
      return { error: "বিষয় এবং বিস্তারিত বিবরণ লেখা আবশ্যক" };
    }
    if (subject.length > 200) {
      return { error: "আবেদনের বিষয় সর্বোচ্চ ২০০ অক্ষরের মধ্যে হতে হবে।" };
    }
    if (description.length > 2000) {
      return { error: "আবেদনের বিবরণ সর্বোচ্চ ২০০০ অক্ষরের মধ্যে হতে হবে।" };
    }

    const rawCategory =
      data.category === undefined || data.category === null
        ? "পড়াশোনা ও হিফজ".normalize("NFC")
        : String(data.category).normalize("NFC").trim();
    if (!rawCategory || !VALID_FEEDBACK_CATEGORIES.has(rawCategory)) {
      return { error: "আবেদনের ক্যাটাগরি সঠিক নয়।" };
    }
    const category = rawCategory.slice(0, 80);
    const targetPerson = String(data.target_person || "মুহতামিম সাহেব").trim().slice(0, 100);
    const preferredDate = String(data.preferred_date || "").trim();
    if (preferredDate && !validDate(preferredDate)) {
      return { error: "পছন্দের তারিখের ফরম্যাট সঠিক নয় (YYYY-MM-DD)।" };
    }
    const preferredTime = String(data.preferred_time || "").trim().slice(0, 50);

    const isPortalUser = hasRole(i, studentRoles);
    const requestedStudentId = String(data.student_id || "").trim();

    let resolvedStudentId = "";
    let resolvedStudentName = "";
    let resolvedStudentRoll = "";
    let resolvedClassName = "";
    let resolvedGuardianName = "";
    let resolvedGuardianPhone = "";
    let recordedUserRole = "Parent";
    let recordedUserName = "অভিভাবক";
    let isStaffSubmission = false;

    if (isPortalUser) {
      const linked = await linkedStudents(i, requestedStudentId || null);
      if (requestedStudentId && !linked.child) {
        return { error: "শিক্ষার্থী সংযুক্ত নয়।" };
      }
      if (!linked.child) {
        return { error: "আপনার অ্যাকাউন্টের সাথে কোনো শিক্ষার্থী সংযুক্ত নেই।" };
      }
      const child = linked.child;
      resolvedStudentId = String(child.id || "");
      resolvedStudentName = [child.first_name, child.last_name]
        .filter(Boolean)
        .join(" ")
        .trim();
      resolvedStudentRoll =
        child.roll_number !== undefined && child.roll_number !== null
          ? String(child.roll_number)
          : "";
      resolvedClassName = String(
        (Array.isArray(child.classes) ? child.classes[0]?.name : child.classes?.name) ||
          child.class_name ||
          "",
      ).trim();
      resolvedGuardianName = String(
        child.guardian_name ||
          child.father_name ||
          i.userRow?.full_name ||
          "সম্মানিত অভিভাবক",
      ).trim();
      resolvedGuardianPhone = String(
        child.parent_phone || i.userRow?.phone || "",
      ).trim();
      recordedUserRole = "Parent";
      recordedUserName = resolvedGuardianName || "অভিভাবক";
    } else {
      const commAuth = await writeGuard("communication");
      const leavesAuth = commAuth.allowed ? commAuth : await writeGuard("leaves");
      if (!leavesAuth.allowed || leavesAuth.madrasaId !== madrasaId) {
        return { error: commAuth.allowed ? "অনুমতি নেই।" : commAuth.error || "অনুমতি নেই।" };
      }

      isStaffSubmission = true;
      const serverStaffRole =
        String(
          i.perms?.profile?.primaryRole ||
            i.userRow?.role ||
            leavesAuth.actorRole ||
            "staff",
        )
          .trim() || "staff";
      recordedUserRole =
        serverStaffRole.toLowerCase() === "parent" ? "staff" : serverStaffRole;
      recordedUserName =
        String(
          i.userRow?.full_name ||
            i.perms?.profile?.fullName ||
            leavesAuth.actorName ||
            i.user?.email ||
            "মাদরাসা স্টাফ",
        ).trim() || "মাদরাসা স্টাফ";

      if (requestedStudentId) {
        const { data: studentRow, error: studentErr } = await adminClient
          .from("students")
          .select(
            "id, first_name, last_name, roll_number, guardian_name, father_name, parent_phone, classes(name)",
          )
          .eq("madrasa_id", madrasaId)
          .eq("id", requestedStudentId)
          .maybeSingle();

        if (studentErr || !studentRow) {
          return { error: "নির্বাচিত শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।" };
        }

        resolvedStudentId = String(studentRow.id);
        resolvedStudentName = [studentRow.first_name, studentRow.last_name]
          .filter(Boolean)
          .join(" ")
          .trim();
        resolvedStudentRoll =
          studentRow.roll_number !== undefined && studentRow.roll_number !== null
            ? String(studentRow.roll_number)
            : "";
        resolvedClassName = String(
          (Array.isArray(studentRow.classes)
            ? studentRow.classes[0]?.name
            : (studentRow.classes as any)?.name) || "",
        ).trim();
        resolvedGuardianName = String(
          studentRow.guardian_name ||
            studentRow.father_name ||
            recordedUserName,
        ).trim();
        resolvedGuardianPhone = String(studentRow.parent_phone || "").trim();
      } else {
        resolvedGuardianName = recordedUserName;
        resolvedGuardianPhone = String(i.userRow?.phone || "").trim();
      }
    }

    // ⛔ User-ভিত্তিক fail-closed rate limit (পোর্টাল: ২৪ ঘণ্টায় ৫টি, স্টাফ: ৫০টি)
    const maxPerDay = isPortalUser ? 5 : 50;
    const dayAgoIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: recentFeedbackRows, error: recentFeedbackError } = await adminClient
      .from("fee_audit_logs")
      .select("details")
      .eq("madrasa_id", madrasaId)
      .like("action", "PARENT_FEEDBACK%")
      .gte("created_at", dayAgoIso);

    if (recentFeedbackError) {
      return { error: "আবেদন সীমা যাচাই করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    let ownRecentCount = 0;
    for (const row of recentFeedbackRows || []) {
      try {
        if (JSON.parse(row.details || "{}").created_by_user_id === i.user.id) ownRecentCount++;
      } catch {}
      if (ownRecentCount >= maxPerDay) break;
    }
    if (ownRecentCount >= maxPerDay) {
      return {
        error: isPortalUser
          ? "২৪ ঘণ্টায় সর্বোচ্চ ৫টি আবেদন জমা দেওয়া যাবে — পরে আবার চেষ্টা করুন।"
          : "২৪ ঘণ্টায় সর্বোচ্চ আবেদন সীমা পূর্ণ হয়েছে — পরে আবার চেষ্টা করুন।",
      };
    }

    const typeMap: Record<string, string> = {
      COMPLAINT: "অভিযোগ",
      SUGGESTION: "পরামর্শ",
      APPOINTMENT: "মুহতামিম/শিক্ষক সাক্ষাতকার",
      GENERAL: "সাধারণ আবেদন",
    };

    const urgencyMap: Record<string, string> = {
      Normal: "সাধারণ",
      Important: "জরুরি",
      Urgent: "অতি জরুরি",
    };

    const payload = {
      action_type: actionType,
      type_bangla: typeMap[actionType] || "পরামর্শ",
      category,
      subject,
      description,
      student_id: resolvedStudentId,
      student_name: resolvedStudentName,
      student_roll: resolvedStudentRoll,
      class_name: resolvedClassName,
      guardian_name: resolvedGuardianName || "সম্মানিত অভিভাবক",
      guardian_phone: resolvedGuardianPhone,
      urgency,
      urgency_bangla: urgencyMap[urgency] || "সাধারণ",
      preferred_date: preferredDate,
      preferred_time: preferredTime,
      target_person: targetPerson,
      status: "PENDING",
      status_bangla: "অপেক্ষমান",
      created_at: new Date().toISOString(),
      created_by_user_id: i.user.id,
      submitted_by_role: recordedUserRole,
      is_staff_submission: isStaffSubmission,
    };

    const recordId = `fb_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

    const { data: inserted, error } = await adminClient
      .from("fee_audit_logs")
      .insert({
        madrasa_id: madrasaId,
        action: `PARENT_FEEDBACK_${actionType}`,
        user_name: recordedUserName,
        user_role: recordedUserRole,
        record_id: recordId,
        details: JSON.stringify(payload),
      })
      .select()
      .single();

    if (error) {
      return { error: "আবেদন জমা ব্যর্থ হয়েছে: " + error.message };
    }

    await logAuditEvent({
      madrasaId,
      actorId: i.user.id,
      actorName: recordedUserName,
      actorEmail: i.user?.email || null,
      actorRole: recordedUserRole,
      module: "communication",
      action: "PARENT_FEEDBACK_CREATED",
      entityType: "parent_feedback",
      entityId: String(inserted.id),
      entityLabel: subject,
      summary: `নতুন ফিডব্যাক/আবেদন জমা হয়েছে (${recordedUserRole}): ${subject}`,
      newValue: {
        action_type: actionType,
        category,
        student_id: resolvedStudentId || null,
        submitted_by_role: recordedUserRole,
        guardian_phone: maskPhoneNumber(resolvedGuardianPhone),
      },
      severity: "INFO",
    }).catch(() => {});

    revalidatePath("/portal/feedback");
    revalidatePath("/portal/leave");
    revalidatePath("/dashboard/communication/feedback");
    return { success: true, id: inserted.id };
  } catch (err: any) {
    return { error: err.message || "আবেদন সেভ করতে সমস্যা হয়েছে" };
  }
}

export async function updateParentFeedbackStatus(data: {
  id: string;
  status: "PENDING" | "IN_REVIEW" | "RESOLVED" | "CLOSED";
  official_response?: string;
  responded_by?: string;
  notifyViaSMS?: boolean;
  notifyViaWhatsApp?: boolean;
}) {
  const commAuth = await writeGuard("communication");
  const auth = commAuth.allowed ? commAuth : await writeGuard("leavesApprove");
  if (!auth.allowed) return commAuth.allowed ? auth.fallback : commAuth.fallback;
  const scopeMadrasaId = auth.madrasaId;
  if (!scopeMadrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

  const nextStatus = String(data.status || "").trim();
  if (!VALID_FEEDBACK_STATUSES.has(nextStatus)) {
    return { error: "আবেদনের স্ট্যাটাস সঠিক নয়।" };
  }

  const officialResponse =
    data.official_response !== undefined
      ? String(data.official_response).trim()
      : undefined;
  if (officialResponse !== undefined && officialResponse.length > 2000) {
    return { error: "প্রশাসনিক উত্তর সর্বোচ্চ ২০০০ অক্ষরের মধ্যে হতে হবে।" };
  }

  try {
    const adminClient = await createAdminClient();

    const { data: record, error: fetchErr } = await adminClient
      .from("fee_audit_logs")
      .select("*")
      .eq("id", data.id)
      .eq("madrasa_id", scopeMadrasaId)
      .single();

    if (fetchErr || !record) {
      return { error: "রেকর্ড পাওয়া যায়নি" };
    }

    if (!String((record as any).action || "").startsWith("PARENT_FEEDBACK")) {
      return { error: "অননুমোদিত রেকর্ড পরিবর্তন প্রচেষ্টা ব্লক করা হয়েছে।" };
    }

    const currentDetails = JSON.parse(record.details || "{}");
    if (!commAuth.allowed && !isLeaveFeedback(currentDetails)) {
      return { error: "এই ফিডব্যাকের স্ট্যাটাস পরিবর্তনের অনুমতি আপনার নেই।" };
    }

    const statusMap: Record<string, string> = {
      PENDING: "অপেক্ষমান",
      IN_REVIEW: "পর্যালোচনাধীন",
      RESOLVED: "সমাধানকৃত",
      CLOSED: "সম্পন্ন / সমাপ্ত",
    };

    // Derive responded_by strictly from server actor (never trust client-supplied responded_by)
    const serverRespondedBy =
      String(auth.actorName || auth.actorEmail || "মাদরাসা কর্তৃপক্ষ").trim() ||
      "মাদরাসা কর্তৃপক্ষ";

    const updatedDetails = {
      ...currentDetails,
      status: nextStatus,
      status_bangla: statusMap[nextStatus] || "পর্যালোচনাধীন",
      official_response:
        officialResponse !== undefined ? officialResponse : currentDetails.official_response,
      responded_by: serverRespondedBy,
      responded_by_user_id: auth.userId || null,
      responded_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const { error: updateErr } = await adminClient
      .from("fee_audit_logs")
      .update({
        details: JSON.stringify(updatedDetails),
      })
      .eq("id", data.id)
      .eq("madrasa_id", scopeMadrasaId);

    if (updateErr) {
      return { error: "আপডেট ব্যর্থ হয়েছে: " + updateErr.message };
    }

    await logAuditEvent({
      madrasaId: scopeMadrasaId,
      actorId: auth.userId || null,
      actorName: serverRespondedBy,
      actorEmail: auth.actorEmail || null,
      actorRole: auth.actorRole || null,
      module: "communication",
      action: "PARENT_FEEDBACK_STATUS_UPDATED",
      entityType: "parent_feedback",
      entityId: String(data.id),
      entityLabel: String(currentDetails.subject || data.id),
      summary: `ফিডব্যাক স্ট্যাটাস "${currentDetails.status || "PENDING"}" থেকে "${nextStatus}" করা হয়েছে।`,
      oldValue: { status: currentDetails.status || "PENDING" },
      newValue: {
        status: nextStatus,
        responded_by: serverRespondedBy,
        responded_by_user_id: auth.userId || null,
        guardian_phone: maskPhoneNumber(currentDetails.guardian_phone),
      },
      severity: "INFO",
    }).catch(() => {});

    // Send SMS notification if requested
    if (data.notifyViaSMS && currentDetails.guardian_phone && officialResponse) {
      const smsText = `আসসালামু আলাইকুম। আপনার "${currentDetails.subject}" সংক্রান্ত আবেদনের সমাধান দেওয়া হয়েছে: "${officialResponse.substring(0, 100)}..." - মাদরাসা প্রশাসন`;
      const formData = new FormData();
      formData.append("recipient_name", currentDetails.guardian_name || "অভিভাবক");
      formData.append("recipient_phone", currentDetails.guardian_phone);
      formData.append("message", smsText);
      formData.append("message_type", "Notice");
      await sendSMS(formData).catch(() => {});
    }

    revalidatePath("/dashboard/communication/feedback");
    revalidatePath("/portal/feedback");
    return { success: true, updated: updatedDetails };
  } catch (e: any) {
    return { error: e.message || "স্ট্যাটাস পরিবর্তন ব্যর্থ হয়েছে" };
  }
}

/**
 * অভিভাবক-ফিডব্যাক মুছে ফেলা।
 * কেবল স্রষ্টা (created_by_user_id === actor.id) অথবা communication স্টাফ টিয়ার মুছতে পারবেন।
 */
export async function deleteParentFeedback(id: string) {
  try {
    const i = await webIdentity();
    if (!i || !i.tenant || !i.user?.id) {
      return { error: "অননুমোদিত অ্যাক্সেস। অনুগ্রহ করে লগইন করুন।" };
    }
    const madrasaId = i.tenant;
    const adminClient = await createAdminClient();

    const { data: record, error: fetchErr } = await adminClient
      .from("fee_audit_logs")
      .select("id, madrasa_id, details, action")
      .eq("id", id)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (fetchErr || !record) {
      return { error: "রেকর্ড পাওয়া যায়নি।" };
    }

    if (!String((record as any).action || "").startsWith("PARENT_FEEDBACK")) {
      return { error: "অননুমোদিত রেকর্ড মুছে ফেলার চেষ্টা ব্লক করা হয়েছে।" };
    }

    let details: any = {};
    try {
      details = JSON.parse((record as any).details || "{}");
    } catch {
      details = {};
    }

    // স্টাফ-পারমিশন থাকলে অনুমোদন; অন্যথায় কেবল স্রষ্টা (created_by_user_id === user.id)
    const staffAuth = await writeGuard("communication");
    const isStaffAllowed = staffAuth.allowed && staffAuth.madrasaId === madrasaId;
    const isCreator =
      typeof details.created_by_user_id === "string" &&
      details.created_by_user_id.trim() !== "" &&
      details.created_by_user_id === i.user.id;

    if (!isStaffAllowed && !isCreator) {
      return { error: "এই আবেদনটি মুছে ফেলার অনুমতি নেই।" };
    }

    const { error } = await adminClient
      .from("fee_audit_logs")
      .delete()
      .eq("id", id)
      .eq("madrasa_id", madrasaId);

    if (error) return { error: error.message };

    await logAuditEvent({
      madrasaId,
      actorId: i.user.id,
      actorName: i.userRow?.full_name || i.user?.email || "ব্যবহারকারী",
      actorEmail: i.user?.email || null,
      actorRole: isStaffAllowed ? staffAuth.actorRole || i.userRow?.role || "staff" : "Parent",
      module: "communication",
      action: "PARENT_FEEDBACK_DELETED",
      entityType: "parent_feedback",
      entityId: String(id),
      entityLabel: String(details.subject || id),
      summary: `ফিডব্যাক/আবেদন মুছে ফেলা হয়েছে (${isStaffAllowed ? "staff" : "creator"})।`,
      oldValue: {
        action_type: details.action_type || null,
        student_id: details.student_id || null,
        guardian_phone: maskPhoneNumber(details.guardian_phone),
      },
      severity: "WARNING",
    }).catch(() => {});

    revalidatePath("/dashboard/communication/feedback");
    revalidatePath("/portal/feedback");
    return { success: true };
  } catch (e: any) {
    return { error: e.message || "মুছে ফেলা ব্যর্থ হয়েছে" };
  }
}


// -------------------------------------------------------------
// 2. ABSENCE & FAJR TALIM ALERTS (AUTOMATED & 1-CLICK)
// -------------------------------------------------------------

async function requireAlertModuleAccess(secondaryModule: "attendance" | "finance") {
  const commAuth = await writeGuard("communication");
  if (commAuth.allowed) return commAuth;
  return writeGuard(secondaryModule);
}

export async function getAbsenceAlertData(targetDate?: string, classFilter?: string) {
  try {
    const auth = await requireAlertModuleAccess("attendance");
    if (!auth.allowed) {
      return {
        absentStudents: [],
        totalStudents: 0,
        presentCount: 0,
        absentCount: 0,
        lateCount: 0,
        leaveCount: 0,
        unmarkedCount: 0,
        madrasaName: "মাদরাসা",
        error: auth.error,
      };
    }

    const adminClient = await createAdminClient();
    const madrasaId = auth.madrasaId;

    if (!madrasaId) {
      return {
        absentStudents: [],
        totalStudents: 0,
        presentCount: 0,
        absentCount: 0,
        lateCount: 0,
        leaveCount: 0,
        unmarkedCount: 0,
        madrasaName: "মাদরাসা",
      };
    }

    const { data: madrasaRow } = await adminClient
      .from("madrasas")
      .select("name, registration_no")
      .eq("id", madrasaId)
      .single();

    const madrasaName = madrasaRow?.name || "কওমি মাদরাসা";
    const requestedDate = typeof targetDate === "string" ? targetDate.trim() : "";
    let date = requestedDate || toDhakaDateString();

    // 1. Fetch all students of this madrasa with classes(id, name)
    let studentQuery = adminClient
      .from("students")
      .select("id, first_name, last_name, roll_number, class_name, class_id, father_name, parent_phone, classes(id, name)")
      .eq("madrasa_id", madrasaId)
      .order("roll_number", { ascending: true });

    if (classFilter && classFilter !== "ALL") {
      studentQuery = studentQuery.eq("class_id", classFilter);
    }

    const [{ data: students, error: studentErr }, { data: classList }] = await Promise.all([
      studentQuery,
      adminClient.from("classes").select("id, name").eq("madrasa_id", madrasaId),
    ]);
    if (studentErr || !students) {
      return {
        absentStudents: [],
        totalStudents: 0,
        presentCount: 0,
        absentCount: 0,
        lateCount: 0,
        leaveCount: 0,
        unmarkedCount: 0,
        madrasaName,
      };
    }

    const classMap = new Map<string, string>(
      (classList || []).map((c: any) => [String(c.id), String(c.name || "")])
    );

    // 2. Fetch attendance for this date
    let { data: attList } = await adminClient
      .from("attendance")
      .select("student_id, status")
      .eq("madrasa_id", madrasaId)
      .eq("date", date);

    let usedFallbackLatestDate = false;
    // N6 Fix: When no explicit date was requested and today has zero attendance rows yet,
    // fall back to the most recent recorded attendance date for this madrasa so summary
    // counters reflect the latest saved attendance register instead of showing 0 present / all unmarked.
    if (!requestedDate && (!attList || attList.length === 0)) {
      const { data: latestRow } = await adminClient
        .from("attendance")
        .select("date")
        .eq("madrasa_id", madrasaId)
        .order("date", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (latestRow?.date && String(latestRow.date) !== date) {
        date = String(latestRow.date);
        usedFallbackLatestDate = true;
        const { data: fallbackAtt } = await adminClient
          .from("attendance")
          .select("student_id, status")
          .eq("madrasa_id", madrasaId)
          .eq("date", date);
        attList = fallbackAtt || [];
      }
    }

    const truth = computeRosterAttendanceTruth(students, attList || []);

    // Settings
    const settings = await getAbsenceAlertSettings();

    // 3. Fetch past 30 days attendance to compute consecutive absences and monthly count
    const targetDateObj = new Date(date);
    const thirtyDaysAgo = new Date(targetDateObj);
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 35);
    const startDateStr = toDhakaDateString(thirtyDaysAgo);

    const { data: pastAttList } = await adminClient
      .from("attendance")
      .select("student_id, date, status")
      .eq("madrasa_id", madrasaId)
      .gte("date", startDateStr)
      .lte("date", date)
      .order("date", { ascending: false });

    const studentHistoryMap = new Map<string, Array<{ date: string; status: string }>>();
    if (pastAttList) {
      for (const item of pastAttList) {
        if (!studentHistoryMap.has(item.student_id)) {
          studentHistoryMap.set(item.student_id, []);
        }
        studentHistoryMap.get(item.student_id)!.push({ date: item.date, status: item.status });
      }
    }

    const absentStudents: AbsentStudentInfo[] = [];
    const thresholdDays = Math.max(1, settings.absenceThresholdDays || 1);

    for (const s of students) {
      const status = truth.statusByStudentId.get(String(s.id)) || "Unmarked";
      // N6: Only strictly "Absent" students belong in the absence alerts table.
      // "Late" and "Unmarked" ("হাজিরা বাকি") must NEVER be counted as Absent or Present.
      if (status !== "Absent") {
        continue;
      }

      const fullName = `${s.first_name || ""} ${s.last_name || ""}`.trim() || "শিক্ষার্থী";
      const rollStr = toBanglaNumber(s.roll_number ?? "১");
      const classNameStr = resolveStudentClassName(s, classMap, "সাধারণ জামাত");

      const history = studentHistoryMap.get(s.id) || [];
      const { consecutiveAbsent, monthlyAbsent } = computeAbsenceStreakAndMonthly(
        history,
        date,
        settings.excludeExcusedLeaves
      );

      const consecutiveDays = Math.max(1, consecutiveAbsent);
      const monthlyAbsenceCount = Math.max(consecutiveDays, monthlyAbsent);

      // Determine threshold matching
      let isThresholdMet = false;
      let thresholdReason = "";

      if (settings.triggerType === "daily") {
        isThresholdMet = consecutiveDays >= thresholdDays;
        thresholdReason =
          consecutiveDays > 1
            ? `টানা ${toBanglaNumber(consecutiveDays)} দিন অনুপস্থিত`
            : "দৈনিক অনুপস্থিতি";
      } else if (settings.triggerType === "consecutive") {
        isThresholdMet = consecutiveDays >= thresholdDays;
        thresholdReason = `টানা ${toBanglaNumber(consecutiveDays)} দিন অনুপস্থিত (থ্রেশহোল্ড: ${toBanglaNumber(thresholdDays)} দিন)`;
      } else if (settings.triggerType === "total_in_month") {
        isThresholdMet = monthlyAbsenceCount >= thresholdDays;
        thresholdReason = `মাসে মোট ${toBanglaNumber(monthlyAbsenceCount)} বার অনুপস্থিত (থ্রেশহোল্ড: ${toBanglaNumber(thresholdDays)} বার)`;
      } else {
        isThresholdMet = true;
        thresholdReason = "অনুপস্থিতি";
      }

      // Render template - choose consecutive template if consecutive >= 2 and configured
      const msg =
        consecutiveDays >= 2 && settings.consecutiveTemplate
          ? settings.consecutiveTemplate
              .replace(/\[ছাত্রের নাম\]/g, fullName)
              .replace(/\[রোল\]/g, rollStr)
              .replace(/\[জামাত\]/g, classNameStr)
              .replace(/\[মাদরাসা\]/g, madrasaName)
              .replace(/\[অনুপস্থিতির দিন\]/g, toBanglaNumber(consecutiveDays))
          : settings.template
              .replace(/\[ছাত্রের নাম\]/g, fullName)
              .replace(/\[রোল\]/g, rollStr)
              .replace(/\[জামাত\]/g, classNameStr)
              .replace(/\[মাদরাসা\]/g, madrasaName);

      const cleanPhone = normalizePhoneNumber(s.parent_phone || "", false);
      const intlPhone = normalizePhoneNumber(s.parent_phone || "", true);

      const whatsappUrl =
        intlPhone.length >= 11
          ? `https://wa.me/${intlPhone}?text=${encodeURIComponent(msg)}`
          : "";

      absentStudents.push({
        id: s.id,
        first_name: s.first_name || "",
        last_name: s.last_name || "",
        full_name: fullName,
        roll_number: s.roll_number || "",
        class_name: classNameStr,
        class_id: s.class_id || "",
        father_name: s.father_name || "",
        parent_phone: cleanPhone,
        status: "Absent",
        date,
        customMessage: msg,
        whatsappUrl,
        consecutiveDays,
        monthlyAbsenceCount,
        isThresholdMet,
        thresholdReason,
      });
    }

    return {
      absentStudents,
      totalStudents: truth.totalStudents,
      presentCount: truth.presentCount,
      absentCount: truth.absentCount,
      lateCount: truth.lateCount,
      leaveCount: truth.leaveCount,
      unmarkedCount: truth.unmarkedCount,
      madrasaName,
      date,
      usedFallbackLatestDate,
      settings,
    };
  } catch (e) {
    console.error("getAbsenceAlertData error:", e);
    return {
      absentStudents: [],
      totalStudents: 0,
      presentCount: 0,
      absentCount: 0,
      lateCount: 0,
      leaveCount: 0,
      unmarkedCount: 0,
      madrasaName: "মাদরাসা",
    };
  }
}

export async function sendAbsenceAlertSMS(
  students: Array<{ id: string; name: string; phone: string; message: string }>
) {
  try {
    const validRecipients = students.filter((s) => s.phone && s.phone.length >= 10);
    if (validRecipients.length === 0) {
      return { error: "সঠিক মোবাইল নম্বর সহ কোনো ছাত্র নির্বাচিত নেই" };
    }

    const messages = validRecipients.map((s) => ({
      recipient_name: s.name,
      recipient_phone: s.phone,
      message: s.message,
      message_type: "Attendance",
    }));

    const result = await sendBulkSMS(messages);
    return result;
  } catch (err: any) {
    return { error: err.message || "এসএমএস প্রেরণে ত্রুটি ঘটেছে" };
  }
}

export async function getAbsenceAlertSettings(): Promise<AbsenceAlertSettings> {
  try {
    const auth = await requireAlertModuleAccess("attendance");
    if (!auth.allowed || !auth.madrasaId) return DEFAULT_ABSENCE_SETTINGS;

    const meta = await getMadrasaMetadata(auth.madrasaId);
    const stored = meta?.absence_alerts || meta?.absence_alert_settings;
    if (stored && typeof stored === "object") {
      return {
        ...DEFAULT_ABSENCE_SETTINGS,
        ...stored,
      };
    }
    return DEFAULT_ABSENCE_SETTINGS;
  } catch {
    return DEFAULT_ABSENCE_SETTINGS;
  }
}

export async function saveAbsenceAlertSettings(settings: Partial<AbsenceAlertSettings>) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("communication");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const madrasaId = __authz.madrasaId;
    if (!madrasaId) return { error: "মাদরাসা পাওয়া যায়নি" };

    const currentMeta = await getMadrasaMetadata(madrasaId);
    const existing = currentMeta?.absence_alerts || currentMeta?.absence_alert_settings || {};
    const nextSettings: AbsenceAlertSettings = {
      ...DEFAULT_ABSENCE_SETTINGS,
      ...(typeof existing === "object" && existing ? existing : {}),
      ...settings,
    };

    const saved = await patchMadrasaMetadata(madrasaId, {
      absence_alerts: nextSettings,
    });
    if (!saved) return { error: "সেটিংস সংরক্ষণ ব্যর্থ হয়েছে" };

    await logAuditEvent({
      madrasaId,
      actorId: __authz.userId || null,
      actorEmail: __authz.actorEmail || null,
      module: "settings",
      action: "ABSENCE_ALERT_SETTINGS_UPDATED",
      entityType: "madrasa_settings",
      entityId: madrasaId,
      summary: "অনুপস্থিতি ও হোয়াটসঅ্যাপ অ্যালার্ট সেটিংস হালনাগাদ করা হয়েছে",
      newValue: nextSettings,
    });

    revalidatePath("/dashboard/communication/absence-alerts");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "সেটিংস সংরক্ষণ ব্যর্থ হয়েছে" };
  }
}

export async function resolveCurrentAppBaseUrl(customBaseUrl?: string): Promise<string> {
  if (customBaseUrl && customBaseUrl.trim()) {
    let url = customBaseUrl.trim().replace(/\/+$/, "");
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      url = `https://${url}`;
    }
    return url;
  }

  // 1. Check incoming request headers dynamically
  try {
    const { headers } = await import("next/headers");
    const headerList = await headers();
    const forwardedHost = headerList.get("x-forwarded-host");
    const host = forwardedHost || headerList.get("host");
    const proto = headerList.get("x-forwarded-proto") || "https";
    if (host) {
      return `${proto}://${host}`.replace(/\/+$/, "");
    }
  } catch {
    // headers() might not be available in non-request contexts
  }

  // 2. Check environment variables
  if (process.env.APP_URL) {
    let url = process.env.APP_URL.trim().replace(/\/+$/, "");
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      url = `https://${url}`;
    }
    return url;
  }
  if (process.env.NEXT_PUBLIC_APP_URL) {
    let url = process.env.NEXT_PUBLIC_APP_URL.trim().replace(/\/+$/, "");
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      url = `https://${url}`;
    }
    return url;
  }

  return "";
}

// -------------------------------------------------------------
// 3. MONTHLY FEE DUE & DIRECT PAYMENT LINK ALERTS
// -------------------------------------------------------------

export async function getFeeAlertStudentsData(classFilter?: string, customBaseUrl?: string) {
  try {
    const auth = await requireAlertModuleAccess("finance");
    if (!auth.allowed) {
      return {
        feeStudents: [],
        totalDueOverall: 0,
        madrasaName: "মাদরাসা",
        detectedBaseUrl: "",
        error: auth.error,
      };
    }

    const adminClient = await createAdminClient();
    const madrasaId = auth.madrasaId;

    if (!madrasaId) {
      return { feeStudents: [], totalDueOverall: 0, madrasaName: "মাদরাসা", detectedBaseUrl: "" };
    }

    const { data: madrasaRow } = await adminClient
      .from("madrasas")
      .select("name, registration_no")
      .eq("id", madrasaId)
      .single();

    const madrasaName = madrasaRow?.name || "কওমি মাদরাসা";

    // 1. Fetch Students with classes(id, name)
    let studentQuery = adminClient
      .from("students")
      .select("id, first_name, last_name, roll_number, class_name, class_id, father_name, parent_phone, classes(id, name)")
      .eq("madrasa_id", madrasaId);

    if (classFilter && classFilter !== "ALL") {
      studentQuery = studentQuery.eq("class_id", classFilter);
    }

    const [{ data: students }, { data: classList }] = await Promise.all([
      studentQuery,
      adminClient.from("classes").select("id, name").eq("madrasa_id", madrasaId),
    ]);
    if (!students || students.length === 0) {
      return { feeStudents: [], totalDueOverall: 0, madrasaName, detectedBaseUrl: "" };
    }

    const classMap = new Map<string, string>(
      (classList || []).map((c: any) => [String(c.id), String(c.name || "")])
    );

    // 2. Fetch Unpaid / Partial Student Fees
    const { data: fees } = await adminClient
      .from("student_fees")
      .select("id, student_id, due_amount, payable_amount, billing_period, status")
      .eq("madrasa_id", madrasaId)
      .in("status", ["UNPAID", "PARTIAL", "OVERDUE"]);

    const duesMap = new Map<string, { totalDue: number; count: number; period: string }>();

    for (const f of fees || []) {
      const curr = duesMap.get(f.student_id) || { totalDue: 0, count: 0, period: f.billing_period || "চলতি মাস" };
      curr.totalDue += Number(f.due_amount || 0);
      curr.count += 1;
      duesMap.set(f.student_id, curr);
    }

    // Determine public domain or app host for payment links dynamically
    const appBaseUrl = await resolveCurrentAppBaseUrl(customBaseUrl);

    const feeStudents: FeeAlertStudentInfo[] = [];
    let totalDueOverall = 0;

    for (const s of students) {
      const dueInfo = duesMap.get(s.id);
      if (dueInfo && dueInfo.totalDue > 0) {
        totalDueOverall += dueInfo.totalDue;
        const fullName = `${s.first_name || ""} ${s.last_name || ""}`.trim() || "শিক্ষার্থী";
        const rollStr = toBanglaNumber(s.roll_number ?? "১");
        const dueStr = toBanglaNumber(dueInfo.totalDue.toLocaleString());
        const classNameStr = resolveStudentClassName(s, classMap, "সাধারণ জামাত");
        const paymentLink = appBaseUrl
          ? `${appBaseUrl}/portal/fees?student_id=${s.id}`
          : `/portal/fees?student_id=${s.id}`;

        const msg = DEFAULT_FEE_ALERT_TEMPLATE
          .replace(/\[ছাত্রের নাম\]/g, fullName)
          .replace(/\[রোল\]/g, rollStr)
          .replace(/\[বকেয়া টাকা\]/g, dueStr)
          .replace(/\[পেমেন্ট লিংক\]/g, paymentLink)
          .replace(/\[মাদরাসা\]/g, madrasaName);

        const cleanPhone = normalizePhoneNumber(s.parent_phone || "", false);
        const intlPhone = normalizePhoneNumber(s.parent_phone || "", true);
        const whatsappUrl = intlPhone.length >= 11
          ? `https://wa.me/${intlPhone}?text=${encodeURIComponent(msg)}`
          : "";

        feeStudents.push({
          id: s.id,
          first_name: s.first_name || "",
          last_name: s.last_name || "",
          full_name: fullName,
          roll_number: s.roll_number || "",
          class_name: classNameStr,
          class_id: s.class_id || "",
          parent_phone: cleanPhone,
          father_name: s.father_name || "",
          total_due: dueInfo.totalDue,
          unpaid_invoices_count: dueInfo.count,
          period_name: dueInfo.period,
          payment_url: paymentLink,
          custom_message: msg,
          whatsapp_url: whatsappUrl,
        });
      }
    }

    return {
      feeStudents,
      totalDueOverall,
      madrasaName,
      detectedBaseUrl: appBaseUrl,
    };
  } catch (err) {
    console.error("getFeeAlertStudentsData error:", err);
    return { feeStudents: [], totalDueOverall: 0, madrasaName: "মাদরাসা", detectedBaseUrl: "" };
  }
}

// -------------------------------------------------------------
// 4. TWO-WAY MESSAGING CORE ACTIONS (PORTAL + DASHBOARD)
//    Extends parent-communication; UI wired in Batch 25B.
// -------------------------------------------------------------

export async function listMessagingConversationsAction(params?: {
  cursor?: string | null;
  limit?: number;
  studentId?: string | null;
  type?: ConversationType | null;
}): Promise<{
  success: boolean;
  items: ConversationSummary[];
  nextCursor: string | null;
  hasMore: boolean;
  totalUnread: number;
  migrationPending?: boolean;
  error?: string;
  code?: MessagingErrorCode;
}> {
  const auth = await resolveWebMessagingActor("read");
  if (!auth.ok) {
    return {
      success: false,
      items: [],
      nextCursor: null,
      hasMore: false,
      totalUnread: 0,
      error: auth.error,
      code: auth.code,
    };
  }

  const res = await listConversations(auth.db, auth.actor, {
    cursor: params?.cursor,
    limit: params?.limit,
    studentId: params?.studentId,
    type: params?.type ?? undefined,
  });

  if (!res.ok) {
    return {
      success: false,
      items: [],
      nextCursor: null,
      hasMore: false,
      totalUnread: 0,
      error: res.error,
      code: res.code,
    };
  }

  return {
    success: true,
    items: res.data.items,
    nextCursor: res.data.nextCursor,
    hasMore: res.data.hasMore,
    totalUnread: res.data.totalUnread,
    ...(res.data.migrationPending ? { migrationPending: true } : {}),
  };
}

export async function findOrCreateConversationAction(input: {
  studentId: string;
  type: ConversationType;
  teacherUserId?: string | null;
  subject?: string | null;
}): Promise<{
  success: boolean;
  conversation?: ConversationSummary;
  created?: boolean;
  error?: string;
  code?: MessagingErrorCode;
}> {
  const auth = await resolveWebMessagingActor("write");
  if (!auth.ok) {
    return { success: false, error: auth.error, code: auth.code };
  }

  const res = await findOrCreateConversation(auth.db, auth.actor, {
    studentId: input.studentId,
    type: input.type,
    teacherUserId: input.teacherUserId,
    subject: input.subject,
  });

  if (!res.ok) {
    return { success: false, error: res.error, code: res.code };
  }

  return {
    success: true,
    conversation: res.data.conversation,
    created: res.data.created,
  };
}

export async function listConversationMessagesAction(
  conversationId: string,
  params?: { cursor?: string | null; limit?: number },
): Promise<{
  success: boolean;
  items: MessageView[];
  nextCursor: string | null;
  hasMore: boolean;
  migrationPending?: boolean;
  error?: string;
  code?: MessagingErrorCode;
}> {
  const auth = await resolveWebMessagingActor("read");
  if (!auth.ok) {
    return {
      success: false,
      items: [],
      nextCursor: null,
      hasMore: false,
      error: auth.error,
      code: auth.code,
    };
  }

  const res = await listMessages(auth.db, auth.actor, conversationId, {
    cursor: params?.cursor,
    limit: params?.limit,
  });

  if (!res.ok) {
    return {
      success: false,
      items: [],
      nextCursor: null,
      hasMore: false,
      error: res.error,
      code: res.code,
    };
  }

  return {
    success: true,
    items: res.data.items,
    nextCursor: res.data.nextCursor,
    hasMore: res.data.hasMore,
    ...(res.data.migrationPending ? { migrationPending: true } : {}),
  };
}

export async function sendConversationMessageAction(input: {
  conversationId: string;
  body?: string | null;
  attachmentUrl?: string | null;
  clientMessageId?: string | null;
}): Promise<{
  success: boolean;
  message?: MessageView;
  idempotent?: boolean;
  error?: string;
  code?: MessagingErrorCode;
}> {
  const auth = await resolveWebMessagingActor("write");
  if (!auth.ok) {
    return { success: false, error: auth.error, code: auth.code };
  }

  const res = await sendMessage(auth.db, auth.actor, {
    conversationId: input.conversationId,
    body: input.body,
    attachmentUrl: input.attachmentUrl,
    clientMessageId: input.clientMessageId,
  });

  if (!res.ok) {
    return { success: false, error: res.error, code: res.code };
  }

  return {
    success: true,
    message: res.data.message,
    idempotent: res.data.idempotent,
  };
}

export async function markConversationReadAction(
  conversationId: string,
  lastReadMessageId?: string | null,
): Promise<{
  success: boolean;
  conversation_id?: string;
  last_read_message_id?: string | null;
  last_read_at?: string | null;
  unread_count?: number;
  error?: string;
  code?: MessagingErrorCode;
}> {
  const auth = await resolveWebMessagingActor("read");
  if (!auth.ok) {
    return { success: false, error: auth.error, code: auth.code };
  }

  const res = await markConversationRead(auth.db, auth.actor, {
    conversationId,
    lastReadMessageId,
  });

  if (!res.ok) {
    return { success: false, error: res.error, code: res.code };
  }

  return {
    success: true,
    ...res.data,
  };
}

export async function getMessagingUnreadSummaryAction(): Promise<{
  success: boolean;
  totalUnread: number;
  byConversation: Record<string, number>;
  migrationPending?: boolean;
  error?: string;
  code?: MessagingErrorCode;
}> {
  const auth = await resolveWebMessagingActor("read");
  if (!auth.ok) {
    return {
      success: false,
      totalUnread: 0,
      byConversation: {},
      error: auth.error,
      code: auth.code,
    };
  }

  const res = await getUnreadSummary(auth.db, auth.actor);
  if (!res.ok) {
    return {
      success: false,
      totalUnread: 0,
      byConversation: {},
      error: res.error,
      code: res.code,
    };
  }

  return {
    success: true,
    totalUnread: res.data.totalUnread,
    byConversation: res.data.byConversation,
    ...(res.data.migrationPending ? { migrationPending: true } : {}),
  };
}

export async function listEligibleTeachersForStudentAction(studentId: string): Promise<{
  success: boolean;
  teachers: EligibleTeacherOption[];
  error?: string;
  code?: MessagingErrorCode;
}> {
  const auth = await resolveWebMessagingActor("read");
  if (!auth.ok) {
    return {
      success: false,
      teachers: [],
      error: auth.error,
      code: auth.code,
    };
  }

  const res = await listEligibleTeachersForStudent(auth.db, auth.actor, studentId);
  if (!res.ok) {
    return {
      success: false,
      teachers: [],
      error: res.error,
      code: res.code,
    };
  }

  return {
    success: true,
    teachers: res.data,
  };
}

export async function listMessagingStudentsAction(): Promise<{
  success: boolean;
  students: MessagingStudentOption[];
  error?: string;
  code?: MessagingErrorCode;
}> {
  const auth = await resolveWebMessagingActor("read");
  if (!auth.ok) {
    return {
      success: false,
      students: [],
      error: auth.error,
      code: auth.code,
    };
  }

  const res = await listMessagingStudents(auth.db, auth.actor);
  if (!res.ok) {
    return {
      success: false,
      students: [],
      error: res.error,
      code: res.code,
    };
  }

  return {
    success: true,
    students: res.data,
  };
}

export async function getMessagingAccessControlAction(): Promise<{
  success: boolean;
  config: MessagingAccessControlConfig;
  teachers: AdminTeacherAccessRow[];
  classes: AdminMessagingClassOption[];
  error?: string;
  code?: MessagingErrorCode;
}> {
  const auth = await resolveWebMessagingActor("read");
  if (!auth.ok) {
    return {
      success: false,
      config: DEFAULT_MESSAGING_ACCESS_CONTROL,
      teachers: [],
      classes: [],
      error: auth.error,
      code: auth.code,
    };
  }
  if (!canManageMessagingAccessControl(auth.actor)) {
    return {
      success: false,
      config: DEFAULT_MESSAGING_ACCESS_CONTROL,
      teachers: [],
      classes: [],
      error: "মেসেজিং অ্যাক্সেস কন্ট্রোল দেখার অনুমতি কেবল প্রশাসনের আছে।",
      code: "PERMISSION_DENIED",
    };
  }

  const overview = await loadAdminMessagingControlOverview(auth.db, auth.actor.madrasaId);
  return {
    success: true,
    config: overview.config,
    teachers: overview.teachers,
    classes: overview.classes,
  };
}

export async function saveMessagingAccessControlAction(
  input: Partial<MessagingAccessControlConfig>,
): Promise<{
  success: boolean;
  config?: MessagingAccessControlConfig;
  storage?: "sql" | "fallback";
  error?: string;
  code?: MessagingErrorCode;
}> {
  const auth = await resolveWebMessagingActor("write");
  if (!auth.ok) {
    return { success: false, error: auth.error, code: auth.code };
  }
  if (!canManageMessagingAccessControl(auth.actor)) {
    return {
      success: false,
      error: "মেসেজিং অ্যাক্সেস কন্ট্রোল পরিবর্তনের অনুমতি কেবল প্রশাসনের আছে।",
      code: "PERMISSION_DENIED",
    };
  }

  const saved = await saveMessagingAccessControl(
    auth.db,
    auth.actor.madrasaId,
    input,
    auth.actor.userId,
  );
  if (!saved.ok) {
    return { success: false, error: saved.error, code: "INTERNAL_ERROR" };
  }

  await logAuditEvent({
    madrasaId: auth.actor.madrasaId,
    actorId: auth.actor.userId,
    actorName: auth.actor.name,
    actorEmail: auth.actor.email,
    actorRole: auth.actor.roles[0] || "admin",
    module: "communication",
    action: "MESSAGING_ACCESS_CONTROL_UPDATED",
    entityType: "madrasa_settings",
    entityId: auth.actor.madrasaId,
    summary: "শিক্ষক-জামাত গার্ডিয়ান মেসেজিং অ্যাক্সেস কন্ট্রোল হালনাগাদ করা হয়েছে।",
    newValue: saved.config,
    severity: "WARNING",
  }).catch(() => {});

  revalidatePath("/dashboard/communication/messages");
  revalidatePath("/teacher-portal/messages");
  revalidatePath("/portal/messages");

  return {
    success: true,
    config: saved.config,
    storage: saved.storage,
  };
}

export async function getMyMessagingUiPrefsAction(): Promise<{
  success: boolean;
  prefs: MessagingUiPreferences;
  error?: string;
  code?: MessagingErrorCode;
}> {
  const auth = await resolveWebMessagingActor("read");
  if (!auth.ok) {
    return {
      success: false,
      prefs: DEFAULT_MESSAGING_UI_PREFS,
      error: auth.error,
      code: auth.code,
    };
  }

  const res = await getUserMessagingUiPrefs(auth.actor.madrasaId, auth.actor.userId);
  return {
    success: true,
    prefs: res.prefs,
  };
}

export async function saveMyMessagingUiPrefsAction(
  input: Partial<MessagingUiPreferences>,
): Promise<{
  success: boolean;
  prefs?: MessagingUiPreferences;
  error?: string;
  code?: MessagingErrorCode;
}> {
  const auth = await resolveWebMessagingActor("read");
  if (!auth.ok) {
    return { success: false, error: auth.error, code: auth.code };
  }

  const saved = await saveUserMessagingUiPrefs(
    auth.actor.madrasaId,
    auth.actor.userId,
    input,
  );
  if (!saved.ok) {
    return { success: false, error: saved.error, code: "INTERNAL_ERROR" };
  }

  return {
    success: true,
    prefs: saved.prefs,
  };
}



