"use server";

import {webIdentity,hasRole,webTeacher,linkedStudents,teacherStudents} from '@/lib/portal/identity';
import {validDate,studentRoles,isLeaveFeedback} from '@/lib/portal/rules';
import { toDhakaDateStringFrom, toDhakaDateString } from "@/lib/date-utils";
import { writeGuard } from "@/lib/action-authorization";
import { revalidatePath } from "next/cache";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId, getStudents, getClasses } from "@/app/actions/students";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import {listStructuredStaffLeaves} from "@/lib/structured-config";
import { getStaffRoster } from "@/app/actions/staff";
import { softDeleteRows, upsertActiveRows } from "@/lib/soft-delete";
import { loadServerPermissions } from "@/lib/permissions-server";
import { canViewUnmaskedField, maskPhoneNumber } from "@/lib/pii-masking";
import { logAuditEvent } from "@/lib/audit-log";
import {
  getParentFeedbacks,
  updateParentFeedbackStatus,
  ParentFeedbackItem,
} from "@/app/actions/parent-communication";

export interface StudentLeaveApplication {
  id: string;
  madrasa_id: string;
  student_id: string;
  student_name: string;
  student_roll?: string;
  class_name?: string;
  class_id?: string;
  guardian_name?: string;
  guardian_phone?: string;
  leave_type: string;
  start_date: string; // YYYY-MM-DD
  end_date: string;   // YYYY-MM-DD
  total_days: number;
  reason: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" | "ARCHIVED";
  admin_remarks?: string;
  approved_start_date?: string;
  approved_end_date?: string;
  approved_total_days?: number;
  reviewed_by?: string;
  reviewed_at?: string;
  created_at: string;
  source?: "PORTAL" | "ADMIN" | "TEACHER";
  feedback_id?: string;
}

export interface TeacherLeaveApplication {
  id: string;
  madrasa_id: string;
  teacher_id: string;
  teacher_name: string;
  staff_id_code?: string;
  designation?: string;
  phone?: string;
  leave_type: "CASUAL" | "SICK" | "ANNUAL" | "EMERGENCY" | "OTHER";
  leave_type_name_bn: string;
  start_date: string;
  end_date: string;
  total_days: number;
  reason: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" | "ARCHIVED";
  admin_remarks?: string;
  approved_start_date?: string;
  approved_end_date?: string;
  approved_total_days?: number;
  reviewed_by?: string;
  reviewed_at?: string;
  created_at: string;
  source?: "PORTAL" | "ADMIN" | "SELF";
}

const VALID_TEACHER_LEAVE_TYPES = new Set(["CASUAL", "SICK", "ANNUAL", "EMERGENCY", "OTHER"]);
const VALID_LEAVE_DECISIONS = new Set(["APPROVED", "REJECTED", "CANCELLED"]);

/**
 * Calculates dates between startDate and endDate (inclusive, YYYY-MM-DD)
 */
function calculateDatesInRange(startDate: string, endDate: string): string[] {
  try {
    const dates: string[] = [];
    const [sy, sm, sd] = startDate.split("-").map(Number);
    const [ey, em, ed] = endDate.split("-").map(Number);
    const curr = new Date(sy, sm - 1, sd);
    const end = new Date(ey, em - 1, ed);

    let guard = 0;
    while (curr <= end && guard < 180) {
      const y = curr.getFullYear();
      const m = String(curr.getMonth() + 1).padStart(2, "0");
      const d = String(curr.getDate()).padStart(2, "0");
      dates.push(`${y}-${m}-${d}`);
      curr.setDate(curr.getDate() + 1);
      guard++;
    }
    return dates.length > 0 ? dates : [startDate];
  } catch {
    return [startDate];
  }
}

/**
 * Normalizes number of days between two dates
 */
function calculateDays(startDate: string, endDate: string): number {
  try {
    const d1 = new Date(startDate);
    const d2 = new Date(endDate);
    const diffTime = Math.abs(d2.getTime() - d1.getTime());
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
    return isNaN(diffDays) || diffDays < 1 ? 1 : diffDays;
  } catch {
    return 1;
  }
}

/**
 * Fetch all leave data (both student and teacher applications)
 */
function validLeaveRange(start:string,end:string) {return validDate(start) && validDate(end) && start<=end && calculateDays(start,end)<=180;}
async function syncApprovedAttendance(db:any,tenant:string,kind:'student'|'teacher',person:string,request:string,status:string,start:string,end:string) {
  const table=kind==='student'?'attendance':'teacher_attendance', key=`${kind}_id`;
  // Never remove a holiday, an independent request or a manually posted mark.
  if (table === "attendance") {
    const { error } = await softDeleteRows(db, "attendance", (q) => {
      let clean = q
        .eq("madrasa_id", tenant)
        .eq(key, person)
        .eq("leave_request_id", request)
        .eq("status", "Leave");
      if (status === "APPROVED") clean = clean.or(`date.lt.${start},date.gt.${end}`);
      return clean;
    });
    if (error) throw new Error(error.message);
  } else {
    let clean=db.from(table).delete().eq('madrasa_id',tenant).eq(key,person).eq('leave_request_id',request).eq('status','Leave');
    if(status==='APPROVED') clean=clean.or(`date.lt.${start},date.gt.${end}`);
    const {error}=await clean; if(error) throw new Error(error.message);
  }
  const dates=calculateDatesInRange(start,end).filter(date=>date<=toDhakaDateString());
  if(status==='APPROVED' && dates.length){
    const records=dates.map(date=>({madrasa_id:tenant,[key]:person,date,status:'Leave',leave_request_id:request}));
    if (table === "attendance") {
      const { error } = await upsertActiveRows(db, "attendance", records, {
        onConflict: `${key},date`,
        conflictColumns: [key, "date"],
        madrasaId: tenant,
        ignoreDuplicates: true,
      });
      if (error) throw new Error(error.message);
    } else {
      const {error}=await db.from(table).upsert(records,{onConflict:`${key},date`,ignoreDuplicates:true});if(error) throw new Error(error.message);
    }
  }
}

export async function getAllLeaveData(options?: { includeDirectory?: boolean }) {
  const __readAuthz = await writeGuard("leavesRead");
  if (!__readAuthz.allowed || (await webTeacher())) {
    return { error: "ছুটির তালিকা দেখার অনুমতি নেই।" };
  }
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const includeDirectory = options?.includeDirectory !== false;
    const permCtx = await loadServerPermissions(user.id, madrasaId).catch(() => null);
    const allowUnmasked = canViewUnmaskedField(permCtx?.summary, "leaves", "phone");

    const [meta, allParentFeedbacks, studentsData, classesData, teachersData] = await Promise.all([
      getMadrasaMetadata(madrasaId),
      getParentFeedbacks({ leaveOnly: true }),
      includeDirectory ? getStudents() : Promise.resolve(null),
      includeDirectory ? getClasses() : Promise.resolve([]),
      includeDirectory ? getStaffRoster() : Promise.resolve([]),
    ]);

    const studentLeaves: StudentLeaveApplication[] = Array.isArray(meta.student_leave_applications)
      ? [...meta.student_leave_applications]
      : [];
    const teacherLeaves: TeacherLeaveApplication[] = Array.isArray(meta.teacher_leave_applications)
      ? [...meta.teacher_leave_applications]
      : [];

    // Also fetch staff metadata to merge any leave_requests if not yet present
    const {leaves:rawStaffLeaves}=await listStructuredStaffLeaves(madrasaId,meta.staff_leave_requests || []);
    const existingTeacherLeaveIds = new Set(teacherLeaves.map((t) => t.id));
    rawStaffLeaves.forEach((slr: any) => {
      if (!existingTeacherLeaveIds.has(slr.id)) {
        teacherLeaves.push({
          id: slr.id,
          madrasa_id: madrasaId,
          teacher_id: slr.staff_id,
          teacher_name: slr.staff_name,
          staff_id_code: slr.staff_id_code,
          designation: "শিক্ষক / স্টাফ",
          leave_type: slr.leave_type || "OTHER",
          leave_type_name_bn: slr.leave_type_name_bn || "ছুটি",
          start_date: slr.start_date,
          end_date: slr.end_date,
          total_days: slr.total_days || 1,
          reason: slr.reason || "",
          status: slr.status === "APPROVED" ? "APPROVED" : slr.status === "REJECTED" ? "REJECTED" : "PENDING",
          admin_remarks: slr.review_reason || "",
          reviewed_by: slr.reviewed_by,
          reviewed_at: slr.reviewed_at,
          created_at: slr.created_at || new Date().toISOString(),
          source: "SELF",
        });
      }
    });

    const existingFeedbackIds = new Set(studentLeaves.map((sl) => sl.feedback_id).filter(Boolean));
    const leaveFeedbacks = (allParentFeedbacks || []).filter(isLeaveFeedback);

    let studentsList: any[] = studentsData || [];
    if (!includeDirectory) {
      const missingStudentIds = Array.from(
        new Set(
          leaveFeedbacks
            .filter(
              (fb) =>
                !existingFeedbackIds.has(fb.id) &&
                fb.student_id &&
                (!fb.student_name || !fb.class_name)
            )
            .map((fb) => String(fb.student_id))
        )
      );
      if (missingStudentIds.length > 0) {
        try {
          const adminClient = await createAdminClient();
          const { data: lightStudents } = await adminClient
            .from("students")
            .select("id, first_name, last_name, roll_number, parent_phone, classes(name)")
            .eq("madrasa_id", madrasaId)
            .in("id", missingStudentIds);
          studentsList = lightStudents || [];
        } catch {
          studentsList = [];
        }
      }
    }
    const studentsMap = new Map<string, any>(studentsList.map((s: any) => [s.id, s]));

    leaveFeedbacks.forEach((fb: ParentFeedbackItem) => {
      if (!existingFeedbackIds.has(fb.id)) {
        let startDate = fb.preferred_date || (fb.created_at ? toDhakaDateStringFrom(fb.created_at) : toDhakaDateString());
        let endDate = startDate;
        const reasonText = fb.description || "";

        // Parse date pattern like "মেয়াদ: 2026-09-01 হতে 2026-09-03" or "2026-09-01 হতে 2026-09-03" or "2026-09-01 to 2026-09-03"
        const dateMatch = fb.description?.match(/(\d{4}-\d{2}-\d{2})\s*(?:হতে|থেকে|-|to)\s*(\d{4}-\d{2}-\d{2})/i);
        if (dateMatch) {
          startDate = dateMatch[1];
          endDate = dateMatch[2];
        }

        const matchedStudent=fb.student_id ? studentsMap.get(fb.student_id) : undefined;
        const resolvedStudentName =
          fb.student_name ||
          (matchedStudent ? `${matchedStudent.first_name || ""} ${matchedStudent.last_name || ""}`.trim() : "শিক্ষার্থী");

        const resolvedRoll =
          fb.student_roll ||
          (matchedStudent?.roll_number !== undefined && matchedStudent?.roll_number !== null
            ? String(matchedStudent.roll_number)
            : "");

        const resolvedClass =
          fb.class_name ||
          matchedStudent?.class_name ||
          (Array.isArray(matchedStudent?.classes)
            ? matchedStudent?.classes[0]?.name
            : matchedStudent?.classes?.name) ||
          "";

        const resolvedPhone =
          fb.guardian_phone ||
          matchedStudent?.parent_phone ||
          matchedStudent?.phone ||
          "";

        studentLeaves.push({
          id: `portal_fb_${fb.id}`,
          feedback_id: fb.id,
          madrasa_id: madrasaId,
          student_id: fb.student_id || matchedStudent?.id || "",
          student_name: resolvedStudentName,
          student_roll: resolvedRoll,
          class_name: resolvedClass,
          guardian_name: fb.guardian_name || "সম্মানিত অভিভাবক",
          guardian_phone: resolvedPhone,
          leave_type: fb.subject?.split("-")[0]?.trim() || "সাধারণ ছুটি",
          start_date: startDate,
          end_date: endDate,
          total_days: calculateDays(startDate, endDate),
          reason: reasonText,
          status: fb.status === "RESOLVED" ? "APPROVED" : fb.status === "CLOSED" ? "REJECTED" : "PENDING",
          admin_remarks: fb.official_response || "",
          reviewed_by: fb.responded_by,
          reviewed_at: fb.responded_at,
          created_at: fb.created_at || new Date().toISOString(),
          source: "PORTAL",
        });
      }
    });

    // Sort by created_at desc & mask phone PII unless data.unmask is allowed
    const maskedStudentLeaves = studentLeaves
      .map((item) => ({
        ...item,
        guardian_phone: allowUnmasked
          ? item.guardian_phone || ""
          : maskPhoneNumber(item.guardian_phone),
      }))
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

    const maskedTeacherLeaves = teacherLeaves
      .map((item) => ({
        ...item,
        phone: allowUnmasked ? item.phone || "" : maskPhoneNumber(item.phone),
      }))
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

    const directoryStudents = includeDirectory
      ? studentsList.map((s: any) => ({
          id: s.id,
          first_name: s.first_name || "",
          last_name: s.last_name || "",
          roll_number: s.roll_number ?? "",
          class_id: s.class_id || "",
          class_name:
            s.class_name ||
            (Array.isArray(s.classes) ? s.classes[0]?.name : s.classes?.name) ||
            "",
          classes: s.classes || null,
          guardian_name: s.guardian_name || s.father_name || "",
        }))
      : [];

    const directoryTeachers = includeDirectory
      ? (Array.isArray(teachersData) ? teachersData : []).map((t: any) => ({
          id: t.id,
          first_name: t.first_name || t.personal?.first_name || "",
          last_name: t.last_name || t.personal?.last_name || "",
          full_name: t.full_name || t.personal?.full_name_bn || "",
          designation: t.designation || t.employment?.designation || "",
          staff_id_code: t.staff_id_code || "",
        }))
      : [];

    return {
      studentLeaves: maskedStudentLeaves,
      teacherLeaves: maskedTeacherLeaves,
      students: directoryStudents,
      teachers: directoryTeachers,
      classes: classesData || [],
    };
  } catch (err: any) {
    console.error("Error in getAllLeaveData:", err);
    return { error: err.message || "ছুটির তথ্য লোড করতে সমস্যা হয়েছে।" };
  }
}

async function recordStudentLeaveFeedbackLog(params: {
  adminClient: any;
  madrasaId: string;
  userId: string;
  userEmail?: string | null;
  isPortalUser: boolean;
  recordedUserRole: string;
  recordedUserName: string;
  subject: string;
  description: string;
  studentId: string;
  studentName: string;
  studentRoll: string;
  className: string;
  guardianName: string;
  guardianPhone: string;
  preferredDate: string;
}): Promise<{ id?: string; error?: string }> {
  const {
    adminClient,
    madrasaId,
    userId,
    userEmail,
    isPortalUser,
    recordedUserRole,
    recordedUserName,
    subject,
    description,
    studentId,
    studentName,
    studentRoll,
    className,
    guardianName,
    guardianPhone,
    preferredDate,
  } = params;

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
      if (JSON.parse(row.details || "{}").created_by_user_id === userId) ownRecentCount++;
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

  const recordId = `fb_leave_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;
  const feedbackPayload = {
    action_type: "GENERAL",
    type_bangla: "সাধারণ আবেদন",
    category: "ছুটির আবেদন",
    subject,
    description,
    student_id: studentId,
    student_name: studentName,
    student_roll: studentRoll,
    class_name: className,
    guardian_name: guardianName || "সম্মানিত অভিভাবক",
    guardian_phone: guardianPhone,
    urgency: "Normal",
    urgency_bangla: "সাধারণ",
    preferred_date: preferredDate,
    preferred_time: "",
    target_person: "মুহতামিম সাহেব",
    status: "PENDING",
    status_bangla: "অপেক্ষমান",
    created_at: new Date().toISOString(),
    created_by_user_id: userId,
    submitted_by_role: recordedUserRole,
    is_staff_submission: !isPortalUser,
  };

  const { data: inserted, error } = await adminClient
    .from("fee_audit_logs")
    .insert({
      madrasa_id: madrasaId,
      action: "PARENT_FEEDBACK_GENERAL",
      user_name: recordedUserName,
      user_role: recordedUserRole,
      record_id: recordId,
      details: JSON.stringify(feedbackPayload),
    })
    .select("id")
    .single();

  if (error || !inserted?.id) {
    return { error: "আবেদন জমা ব্যর্থ হয়েছে: " + (error?.message || "অজানা ত্রুটি") };
  }

  await Promise.resolve(
    logAuditEvent({
      madrasaId,
      actorId: userId,
      actorName: recordedUserName,
      actorEmail: userEmail || null,
      actorRole: recordedUserRole,
      module: "attendance",
      action: "STUDENT_LEAVE_SUBMITTED",
      entityType: "student_leave",
      entityId: String(inserted.id),
      entityLabel: studentName,
      summary: `শিক্ষার্থীর ছুটির আবেদন জমা হয়েছে (${recordedUserRole}): ${studentName}`,
      newValue: {
        student_id: studentId,
        preferred_date: preferredDate,
        submitted_by_role: recordedUserRole,
        guardian_phone: maskPhoneNumber(guardianPhone),
      },
      severity: "INFO",
    })
  ).catch(() => {});

  return { id: String(inserted.id) };
}

/**
 * Submit Student Leave Request (from Admin, Teacher, or Portal)
 */
export type SubmitStudentLeaveResult =
  | {
      success: true;
      application: StudentLeaveApplication;
      overlapWarning?: string;
      error?: undefined;
    }
  | {
      success?: false;
      error: string;
      application?: undefined;
      overlapWarning?: undefined;
    };

export async function submitStudentLeaveRequest(payload: {
  studentId: string;
  leaveType: string;
  startDate: string;
  endDate: string;
  reason: string;
  guardianName?: string;
  guardianPhone?: string;
  source?: "PORTAL" | "ADMIN" | "TEACHER";
}): Promise<SubmitStudentLeaveResult> {
  try {
    const i = await webIdentity();
    if (!i) return { error: "অনুমতি নেই।" };

    const trimmedReason = String(payload.reason || "").trim();
    if (!trimmedReason || trimmedReason.length > 2000 || !validLeaveRange(payload.startDate, payload.endDate)) {
      return { error: "ছুটির কারণ ও তারিখ যাচাই করুন।" };
    }

    const leaveType = String(payload.leaveType || "অসুস্থতাজনিত ছুটি").trim().slice(0, 80) || "অসুস্থতাজনিত ছুটি";
    const teacher = await webTeacher();
    const hasPortalRole = hasRole(i, studentRoles);
    const hasAdminLeaveRole = hasRole(i, [
      "super_admin",
      "admin",
      "muhtamim",
      "naib_muhtamim",
      "attendance_manager",
      "office_staff",
    ]);

    let source: "PORTAL" | "ADMIN" | "TEACHER";
    if (payload.source === "PORTAL") {
      if (!hasPortalRole) return { error: "পোর্টাল অভিভাবক অনুমতি নেই।" };
      source = "PORTAL";
    } else if (payload.source === "TEACHER") {
      if (!teacher) return { error: "শিক্ষকের ছুটির আবেদন করার অনুমতি নেই।" };
      source = "TEACHER";
    } else if (payload.source === "ADMIN") {
      if (!hasAdminLeaveRole) return { error: "প্রশাসনিক অনুমতি নেই।" };
      source = "ADMIN";
    } else {
      source = hasPortalRole ? "PORTAL" : teacher ? "TEACHER" : "ADMIN";
    }

    if ((source === "ADMIN" || source === "TEACHER") && !(await writeGuard("leaves")).allowed) {
      return { error: "অনুমতি নেই।" };
    }

    const madrasaId = i.tenant;
    const student =
      source === "PORTAL"
        ? (await linkedStudents(i, payload.studentId)).child
        : teacher && source === "TEACHER"
          ? (await teacherStudents(i, teacher.scope)).find((s) => s.id === payload.studentId)
          : (
              await i.db
                .from("students")
                .select("*, classes(name)")
                .eq("madrasa_id", madrasaId)
                .eq("id", payload.studentId)
                .maybeSingle()
            ).data;

    if (!student) return { error: "শিক্ষার্থী পাওয়া যায়নি।" };

    const studentName = `${student.first_name || ""} ${student.last_name || ""}`.trim() || student.name || "শিক্ষার্থী";
    const className =
      student.class_name ||
      (Array.isArray(student.classes) ? student.classes[0]?.name : student.classes?.name) ||
      "";
    const studentRoll = student.roll_number !== undefined && student.roll_number !== null ? String(student.roll_number) : "";
    const totalDays = calculateDays(payload.startDate, payload.endDate);

    // Derive guardian identity strictly from server on PORTAL submissions (never trust client spoofing)
    const serverGuardianName =
      String(student.guardian_name || student.father_name || i.userRow?.full_name || "সম্মানিত অভিভাবক").trim() ||
      "সম্মানিত অভিভাবক";
    const serverGuardianPhone = String(student.parent_phone || student.phone || i.userRow?.phone || "").trim();
    const guardianName =
      source === "PORTAL"
        ? serverGuardianName
        : String(payload.guardianName || "").trim().slice(0, 120) || serverGuardianName;
    const guardianPhone =
      source === "PORTAL"
        ? serverGuardianPhone
        : String(payload.guardianPhone || "").trim().slice(0, 30) || serverGuardianPhone;

    // Check overlapping pending/approved leave requests for warning
    let overlapWarning: string | undefined;
    try {
      const meta = await getMadrasaMetadata(madrasaId, true);
      const existingLeaves: StudentLeaveApplication[] = Array.isArray(meta?.student_leave_applications)
        ? meta.student_leave_applications
        : [];
      const hasMetaOverlap = existingLeaves.some((l) => {
        if (!l || l.student_id !== student.id) return false;
        if (l.status !== "PENDING" && l.status !== "APPROVED") return false;
        const sDate = l.approved_start_date || l.start_date;
        const eDate = l.approved_end_date || l.end_date;
        return Boolean(sDate && eDate && sDate <= payload.endDate && eDate >= payload.startDate);
      });
      if (hasMetaOverlap) {
        overlapWarning = "সতর্কতা: এই শিক্ষার্থীর জন্য নির্বাচিত তারিখে ইতিমধ্যে একটি অপেক্ষমাণ বা অনুমোদিত ছুটির আবেদন রয়েছে।";
      } else {
        const { data: recentLeaveLogs } = await i.db
          .from("fee_audit_logs")
          .select("details")
          .eq("madrasa_id", madrasaId)
          .like("action", "PARENT_FEEDBACK%")
          .order("created_at", { ascending: false })
          .limit(50);
        const hasLogOverlap = (recentLeaveLogs || []).some((r: any) => {
          try {
            const p = JSON.parse(r.details || "{}");
            if (!isLeaveFeedback(p) || p.student_id !== student.id) return false;
            if (p.status === "CLOSED" || p.status === "REJECTED" || p.status === "CANCELLED") return false;
            const m = String(p.description || "").match(/(\d{4}-\d{2}-\d{2})\s*(?:হতে|থেকে|-|to)\s*(\d{4}-\d{2}-\d{2})/i);
            const sDate = m ? m[1] : p.preferred_date;
            const eDate = m ? m[2] : sDate;
            return Boolean(sDate && eDate && sDate <= payload.endDate && eDate >= payload.startDate);
          } catch {
            return false;
          }
        });
        if (hasLogOverlap) {
          overlapWarning = "সতর্কতা: এই শিক্ষার্থীর জন্য নির্বাচিত তারিখে ইতিমধ্যে একটি পূর্ববর্তী ছুটির আবেদন রয়েছে।";
        }
      }
    } catch {
      // Non-blocking overlap check
    }

    const adminClient = await createAdminClient();
    const recordedUserRole =
      source === "PORTAL"
        ? "Parent"
        : String(i.perms?.profile?.primaryRole || i.userRow?.role || "staff").trim() || "staff";
    const recordedUserName =
      source === "PORTAL"
        ? serverGuardianName
        : String(i.userRow?.full_name || i.perms?.profile?.fullName || i.user?.email || "মাদরাসা স্টাফ").trim();

    const fbRes = await recordStudentLeaveFeedbackLog({
      adminClient,
      madrasaId,
      userId: i.user.id,
      userEmail: i.user?.email || null,
      isPortalUser: source === "PORTAL",
      recordedUserRole,
      recordedUserName,
      subject: `${leaveType} - ছুটির আবেদন`,
      description: `ছুটির মেয়াদ: ${payload.startDate} হতে ${payload.endDate}\nকারণ: ${trimmedReason}`,
      studentId: student.id,
      studentName,
      studentRoll,
      className,
      guardianName,
      guardianPhone,
      preferredDate: payload.startDate,
    });

    if (fbRes.error) return { error: fbRes.error };
    const syncedFeedbackId = fbRes.id;
    if (!syncedFeedbackId) return { error: "আবেদন সংরক্ষিত হয়নি।" };

    const newApp: StudentLeaveApplication = {
      id: `portal_fb_${syncedFeedbackId}`,
      feedback_id: syncedFeedbackId,
      madrasa_id: madrasaId,
      student_id: student.id,
      student_name: studentName,
      student_roll: studentRoll,
      class_name: className,
      guardian_name: guardianName,
      guardian_phone: guardianPhone,
      leave_type: leaveType,
      start_date: payload.startDate,
      end_date: payload.endDate,
      total_days: totalDays,
      reason: trimmedReason,
      status: "PENDING",
      created_at: new Date().toISOString(),
      source,
    };

    revalidatePath("/dashboard/attendance");
    revalidatePath("/dashboard/attendance/leaves");
    revalidatePath("/dashboard/attendance/students");
    revalidatePath("/portal/leave");
    revalidatePath("/dashboard/communication/feedback");

    return {
      success: true,
      application: newApp,
      ...(overlapWarning ? { overlapWarning } : {}),
    };
  } catch (err: any) {
    console.error("Error submitting student leave:", err);
    return { error: err.message || "ছুটির আবেদন জমা দেওয়া ব্যর্থ হয়েছে।" };
  }
}

export async function getMyTeacherLeaves(): Promise<TeacherLeaveApplication[]> {
  const t = await webTeacher(true);
  if (!t || !t.scope) return [];
  const { i, scope } = t;
  const teacherId = scope.teacher?.id || scope.staff?.id || "";
  if (!teacherId) return [];

  const keys = new Set([teacherId, scope.staff?.legacy_id, ...(scope.keys || [])].filter(Boolean));
  const meta = await getMadrasaMetadata(i.tenant, true);
  const teacherLeaves: TeacherLeaveApplication[] = Array.isArray(meta.teacher_leave_applications)
    ? meta.teacher_leave_applications.filter((l: TeacherLeaveApplication) => keys.has(l.teacher_id))
    : [];

  const existingIds = new Set(teacherLeaves.map((l) => l.id));
  const { leaves: rawStaffLeaves } = await listStructuredStaffLeaves(
    i.tenant,
    meta.staff_leave_requests || []
  );
  for (const slr of rawStaffLeaves) {
    if (!keys.has(slr.staff_id) || existingIds.has(slr.id)) continue;
    teacherLeaves.push({
      id: slr.id,
      madrasa_id: i.tenant,
      teacher_id: slr.staff_id,
      teacher_name: slr.staff_name,
      staff_id_code: slr.staff_id_code,
      designation: scope.display?.designation || "শিক্ষক / স্টাফ",
      leave_type: (slr.leave_type as TeacherLeaveApplication["leave_type"]) || "OTHER",
      leave_type_name_bn: slr.leave_type_name_bn || "ছুটি",
      start_date: slr.start_date,
      end_date: slr.end_date,
      total_days: slr.total_days || 1,
      reason: slr.reason || "",
      status: slr.status === "APPROVED" ? "APPROVED" : slr.status === "REJECTED" ? "REJECTED" : "PENDING",
      admin_remarks: slr.review_reason || "",
      reviewed_by: slr.reviewed_by,
      reviewed_at: slr.reviewed_at,
      created_at: slr.created_at || new Date().toISOString(),
      source: "SELF",
    });
  }

  return teacherLeaves.sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );
}

const TEACHER_LEAVE_TYPE_LABELS: Record<TeacherLeaveApplication["leave_type"], string> = {
  CASUAL: "নৈমিত্তিক ছুটি",
  SICK: "অসুস্থতাজনিত ছুটি",
  ANNUAL: "বার্ষিক ছুটি",
  EMERGENCY: "জরুরি ছুটি",
  OTHER: "অন্যান্য ছুটি",
};

export async function submitSelfTeacherLeave(payload: {
  leaveType: "CASUAL" | "SICK" | "ANNUAL" | "EMERGENCY" | "OTHER";
  startDate: string;
  endDate: string;
  reason: string;
}) {
  try {
    const t = await webTeacher(true);
    if (!t || !t.scope) {
      return { error: "শিক্ষকের ছুটির আবেদন করার অনুমতি নেই।" };
    }
    const { i, scope } = t;
    const teacherId = scope.teacher?.id || scope.staff?.id || "";
    if (!teacherId) {
      return { error: "আপনার অ্যাকাউন্টের সাথে কোনো শিক্ষক প্রোফাইল সংযুক্ত নেই।" };
    }

    if (!VALID_TEACHER_LEAVE_TYPES.has(payload.leaveType)) {
      return { error: "অবৈধ ছুটির ধরন।" };
    }
    const trimmedReason = String(payload.reason || "").trim();
    if (!trimmedReason || trimmedReason.length > 1000) {
      return { error: "ছুটির কারণ (সর্বোচ্চ ১০০০ অক্ষর) উল্লেখ করা আবশ্যক।" };
    }
    if (!validLeaveRange(payload.startDate, payload.endDate)) {
      return { error: "ছুটির শুরুর ও শেষের তারিখ সঠিক নয়।" };
    }

    const madrasaId = i.tenant;
    const keys = new Set([teacherId, scope.staff?.legacy_id, ...(scope.keys || [])].filter(Boolean));
    const meta = await getMadrasaMetadata(madrasaId, true);
    const existingTeacherLeaves: TeacherLeaveApplication[] = Array.isArray(meta.teacher_leave_applications)
      ? [...meta.teacher_leave_applications]
      : [];

    const hasOverlap = existingTeacherLeaves.some(
      (l) =>
        keys.has(l.teacher_id) &&
        (l.status === "PENDING" || l.status === "APPROVED") &&
        (l.approved_start_date || l.start_date) <= payload.endDate &&
        (l.approved_end_date || l.end_date) >= payload.startDate
    );
    if (hasOverlap) {
      return { error: "এই তারিখের মধ্যে আপনার ইতিমধ্যে একটি সক্রিয় বা অপেক্ষমাণ ছুটির আবেদন রয়েছে।" };
    }

    const teacherName = scope.display?.name || i.userRow?.full_name || "শিক্ষক";
    const totalDays = calculateDays(payload.startDate, payload.endDate);
    const newApp: TeacherLeaveApplication = {
      id: `tch_leave_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
      madrasa_id: madrasaId,
      teacher_id: teacherId,
      teacher_name: teacherName,
      designation: scope.display?.designation || "শিক্ষক",
      phone: scope.teacher?.phone || scope.staff?.contact?.phone || i.userRow?.phone || "",
      leave_type: payload.leaveType,
      leave_type_name_bn: TEACHER_LEAVE_TYPE_LABELS[payload.leaveType] || "ছুটি",
      start_date: payload.startDate,
      end_date: payload.endDate,
      total_days: totalDays,
      reason: trimmedReason,
      status: "PENDING",
      created_at: new Date().toISOString(),
      source: "SELF",
    };

    const nextLeaves = [newApp, ...existingTeacherLeaves];
    const nextMeta = { ...meta, teacher_leave_applications: nextLeaves };
    if (!(await saveMadrasaMetadata(madrasaId, nextMeta))) {
      return { error: "পরিবর্তন সংরক্ষিত হয়নি।" };
    }

    await Promise.resolve(
      logAuditEvent({
        madrasaId,
        actorId: i.user.id,
        actorName: teacherName,
        actorEmail: i.user?.email || null,
        actorRole: i.userRow?.role || "teacher",
        module: "attendance",
        action: "TEACHER_SELF_LEAVE_SUBMITTED",
        entityType: "teacher_leave",
        entityId: newApp.id,
        entityLabel: teacherName,
        summary: `শিক্ষক নিজ পোর্টাল থেকে ছুটির আবেদন জমা দিয়েছেন (${payload.startDate} হতে ${payload.endDate})`,
        newValue: {
          teacher_id: teacherId,
          leave_type: payload.leaveType,
          start_date: payload.startDate,
          end_date: payload.endDate,
          total_days: totalDays,
        },
        severity: "INFO",
      })
    ).catch(() => {});

    revalidatePath("/teacher-portal/profile");
    revalidatePath("/dashboard/attendance");
    revalidatePath("/dashboard/attendance/leaves");
    revalidatePath("/dashboard/attendance/teachers");

    return { success: true, application: newApp };
  } catch (err: any) {
    console.error("Error submitting self teacher leave:", err);
    return { error: err.message || "শিক্ষকের ছুটির আবেদন জমা দেওয়া ব্যর্থ হয়েছে।" };
  }
}

/**
 * Submit Teacher / Staff Leave Request
 */
export type SubmitTeacherLeaveResult =
  | {
      success: true;
      application: TeacherLeaveApplication;
      error?: undefined;
    }
  | {
      success?: false;
      error: string;
      application?: undefined;
    };

export async function submitTeacherLeaveRequest(payload: {
  teacherId: string;
  leaveType: "CASUAL" | "SICK" | "ANNUAL" | "EMERGENCY" | "OTHER";
  leaveTypeNameBn: string;
  startDate: string;
  endDate: string;
  reason: string;
  source?: "PORTAL" | "ADMIN" | "SELF";
}): Promise<SubmitTeacherLeaveResult> {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("leaves");
    if (!__authz.allowed) return __authz.fallback;
    if (await webTeacher()) return {error:'প্রশাসনিক অনুমতি প্রয়োজন।'};
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    if (!VALID_TEACHER_LEAVE_TYPES.has(payload.leaveType)) {
      return { error: "অবৈধ ছুটির ধরন।" };
    }
    const trimmedReason = String(payload.reason || "").trim();
    if (!trimmedReason) {
      return { error: "ছুটির কারণ উল্লেখ করা আবশ্যক।" };
    }

    const { data: teacher } = await supabase
      .from("teachers")
      .select("id, first_name, last_name, designation, phone")
      .eq("madrasa_id", madrasaId)
      .eq("id", payload.teacherId)
      .single();

    if (!teacher || !validLeaveRange(payload.startDate, payload.endDate)) {
      return { error: "শিক্ষক বা তারিখ সঠিক নয়।" };
    }

    const meta = await getMadrasaMetadata(madrasaId);
    const existingTeacherLeaves: TeacherLeaveApplication[] = Array.isArray(meta.teacher_leave_applications)
      ? meta.teacher_leave_applications
      : [];
    const hasOverlap = existingTeacherLeaves.some(
      (l) =>
        l.teacher_id === payload.teacherId &&
        (l.status === "PENDING" || l.status === "APPROVED") &&
        (l.approved_start_date || l.start_date) <= payload.endDate &&
        (l.approved_end_date || l.end_date) >= payload.startDate
    );
    if (hasOverlap) {
      return { error: "এই তারিখের মধ্যে শিক্ষকের ইতিমধ্যে একটি সক্রিয় বা অপেক্ষমাণ ছুটির আবেদন রয়েছে।" };
    }

    const teacherName = `${teacher.first_name || ""} ${teacher.last_name || ""}`.trim() || "শিক্ষক";
    const totalDays = calculateDays(payload.startDate, payload.endDate);

    const newApp: TeacherLeaveApplication = {
      id: `tch_leave_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
      madrasa_id: madrasaId,
      teacher_id: payload.teacherId,
      teacher_name: teacherName,
      designation: teacher?.designation || "শিক্ষক",
      phone: teacher?.phone || "",
      leave_type: payload.leaveType,
      leave_type_name_bn: payload.leaveTypeNameBn,
      start_date: payload.startDate,
      end_date: payload.endDate,
      total_days: totalDays,
      reason: trimmedReason,
      status: "PENDING",
      created_at: new Date().toISOString(),
      source: payload.source || "ADMIN",
    };

    if (!meta.teacher_leave_applications) meta.teacher_leave_applications = [];
    meta.teacher_leave_applications.unshift(newApp);

    if (!(await saveMadrasaMetadata(madrasaId, meta))) return { error: "পরিবর্তন সংরক্ষিত হয়নি।" };

    revalidatePath("/dashboard/attendance");
    revalidatePath("/dashboard/attendance/leaves");
    revalidatePath("/dashboard/attendance/teachers");

    return { success: true, application: newApp };
  } catch (err: any) {
    console.error("Error submitting teacher leave:", err);
    return { error: err.message || "শিক্ষকের ছুটির আবেদন জমা দেওয়া ব্যর্থ হয়েছে।" };
  }
}

/**
 * Review Student Leave Request:
 * - Admin can Approve or Disapprove / Reject
 * - Admin can change Start Date & End Date (ছুটির সময়সীমা পরিবর্তন)
 * - Admin can add Remarks / Comments (মন্তব্য যোগ)
 * - AUTOMATIC ATTENDANCE SYNC: When approved, updates `attendance` table with status 'Leave' for all dates in range!
 * - If rejected/cancelled: cleans up attendance table records!
 */
export async function reviewStudentLeaveRequest(payload: {
  requestId: string;
  status: "APPROVED" | "REJECTED" | "CANCELLED";
  startDate?: string;
  endDate?: string;
  adminRemarks?: string;
}) {
  {
    const __authz = await writeGuard("leavesApprove");
    if (!__authz.allowed) return __authz.fallback;
    if (await webTeacher()) return { error: "প্রশাসনিক অনুমতি প্রয়োজন।" };
  }

  try {
    const supabase = await createClient();
    const adminClient = await createAdminClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    let applications: StudentLeaveApplication[] = meta.student_leave_applications || [];

    let appIndex = applications.findIndex((a) => a.id === payload.requestId);
    let app: StudentLeaveApplication | undefined;

    // Check if it was imported from feedback
    if (appIndex === -1 && payload.requestId.startsWith("portal_fb_")) {
      const fbId = payload.requestId.replace("portal_fb_", "");
      const allParentFeedbacks = await getParentFeedbacks({leaveOnly:true});
      const fb = allParentFeedbacks.find((f) => f.id === fbId);
      if (fb && isLeaveFeedback(fb)) {
        let sd = fb.preferred_date || (fb.created_at ? toDhakaDateStringFrom(fb.created_at) : toDhakaDateString());
        let ed = sd;
        const dateMatch = fb.description?.match(/(\d{4}-\d{2}-\d{2})\s*(?:হতে|থেকে|-|to)\s*(\d{4}-\d{2}-\d{2})/i);
        if (dateMatch) {
          sd = dateMatch[1];
          ed = dateMatch[2];
        }

        app = {
          id: payload.requestId,
          feedback_id: fb.id,
          madrasa_id: madrasaId,
          student_id: fb.student_id || "",
          student_name: fb.student_name || "শিক্ষার্থী",
          student_roll: fb.student_roll || "",
          class_name: fb.class_name || "",
          guardian_name: fb.guardian_name || "",
          guardian_phone: fb.guardian_phone || "",
          leave_type: fb.subject?.split("-")[0]?.trim() || "ছুটির আবেদন",
          start_date: sd,
          end_date: ed,
          total_days: calculateDays(sd, ed),
          reason: fb.description || "",
          status: "PENDING",
          created_at: fb.created_at || new Date().toISOString(),
          source: "PORTAL",
        };
        applications.unshift(app);
        appIndex = 0;
      }
    } else {
      app = applications[appIndex];
    }

    if (!app) return { error: "ছুটির আবেদনটি পাওয়া যায়নি।" };

    const effectiveStartDate = payload.startDate || app.approved_start_date || app.start_date;
    const effectiveEndDate = payload.endDate || app.approved_end_date || app.end_date;
    if (!VALID_LEAVE_DECISIONS.has(payload.status) || !validLeaveRange(effectiveStartDate, effectiveEndDate)) {
      return { error: "সিদ্ধান্ত বা তারিখ সঠিক নয়।" };
    }
    // State transitions: only PENDING can be APPROVED (prevents double-approval)
    if (payload.status === "APPROVED" && app.status !== "PENDING") {
      return { error: "শুধুমাত্র অপেক্ষমাণ (PENDING) ছুটির আবেদন অনুমোদন করা যাবে।" };
    }
    if (
      (payload.status === "REJECTED" || payload.status === "CANCELLED") &&
      app.status !== "PENDING" &&
      app.status !== "APPROVED"
    ) {
      return { error: "এই ছুটির আবেদনটি ইতিমধ্যে নিষ্পত্তি হয়েছে।" };
    }

    const effectiveTotalDays = calculateDays(effectiveStartDate, effectiveEndDate);
    const nowStr = new Date().toISOString();

    if(!app.student_id || !(await adminClient.from('students').select('id').eq('madrasa_id',madrasaId).eq('id',app.student_id).maybeSingle()).data) return {error:'শিক্ষার্থী সংযুক্ত নেই।'};
    app.status = payload.status;
    app.approved_start_date = effectiveStartDate;
    app.approved_end_date = effectiveEndDate;
    app.approved_total_days = effectiveTotalDays;
    app.admin_remarks = payload.adminRemarks ?? app.admin_remarks ?? "";
    app.reviewed_by = user.email || "অ্যাডমিন";
    app.reviewed_at = nowStr;

    applications[appIndex] = app;
    meta.student_leave_applications = applications;
    if (!await saveMadrasaMetadata(madrasaId, meta)) return {error:'পরিবর্তন সংরক্ষিত হয়নি।'};

    // Sync with linked parent feedback entry if exists
    if (app.feedback_id) {
      try {
        await updateParentFeedbackStatus({
          id: app.feedback_id,
          status: payload.status === "APPROVED" ? "RESOLVED" : "CLOSED",
          official_response:
            payload.adminRemarks ||
            (payload.status === "APPROVED"
              ? `ছুটি অনুমোদিত হয়েছে (${effectiveStartDate} হতে ${effectiveEndDate}, মোট ${effectiveTotalDays} দিন)`
              : "ছুটির আবেদনটি বাতিল করা হয়েছে।"),
          responded_by: user.email || "অ্যাডমিন",
        });
      } catch (fbSyncErr) {
        console.warn("Could not sync feedback status:", fbSyncErr);
      }
    }

    await syncApprovedAttendance(adminClient,madrasaId,'student',app.student_id,app.id,payload.status,effectiveStartDate,effectiveEndDate);

    revalidatePath("/dashboard/attendance");
    revalidatePath("/dashboard/attendance/leaves");
    revalidatePath("/dashboard/attendance/students");
    revalidatePath("/dashboard/communication/feedback");
    revalidatePath("/portal/leave");

    return {
      success: true,
      application: app,
      message: payload.status === "APPROVED"
        ? `ছুটি সফলভাবে অনুমোদন করা হয়েছে ।`
        : "ছুটির আবেদনটি বাতিল করা হয়েছে।",
    };
  } catch (err: any) {
    console.error("Error reviewing student leave:", err);
    return { error: err.message || "ছুটি পর্যালোচনা করতে ব্যর্থ হয়েছে।" };
  }
}

/**
 * Review Teacher Leave Request:
 * - Approve, Reject, or Cancel
 * - Forbids self-approval and double-approval
 * - Reverses leave balance & cleans up teacher_attendance on APPROVED -> REJECTED/CANCELLED
 * - AUTOMATIC ATTENDANCE SYNC: Updates `teacher_attendance` table with status 'Leave' for dates <= today!
 */
export async function reviewTeacherLeaveRequest(payload: {
  requestId: string;
  status: "APPROVED" | "REJECTED" | "CANCELLED";
  startDate?: string;
  endDate?: string;
  adminRemarks?: string;
}) {
  {
    const __authz = await writeGuard("leavesApprove");
    if (!__authz.allowed) return __authz.fallback;
    if (await webTeacher()) return { error: "প্রশাসনিক অনুমতি প্রয়োজন।" };
  }

  try {
    const supabase = await createClient();
    const adminClient = await createAdminClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    let applications: TeacherLeaveApplication[] = meta.teacher_leave_applications || [];

    const appIndex = applications.findIndex((a) => a.id === payload.requestId);
    if (appIndex === -1) return { error: "শিক্ষকের ছুটির আবেদনটি পাওয়া যায়নি।" };

    const app = applications[appIndex];
    const effectiveStartDate = payload.startDate || app.approved_start_date || app.start_date;
    const effectiveEndDate = payload.endDate || app.approved_end_date || app.end_date;
    if (!VALID_LEAVE_DECISIONS.has(payload.status) || !validLeaveRange(effectiveStartDate, effectiveEndDate)) {
      return { error: "সিদ্ধান্ত বা তারিখ সঠিক নয়।" };
    }

    const { data: teacherRow } = await adminClient
      .from("teachers")
      .select("id, auth_user_id")
      .eq("madrasa_id", madrasaId)
      .eq("id", app.teacher_id)
      .maybeSingle();
    if (!app.teacher_id || !teacherRow) return { error: "শিক্ষক সংযুক্ত নেই।" };

    // Forbid self-approval
    let isSelfReview = Boolean(teacherRow.auth_user_id && teacherRow.auth_user_id === user.id);
    if (!isSelfReview) {
      const { data: actorUser } = await adminClient
        .from("users")
        .select("teacher_id")
        .eq("id", user.id)
        .eq("madrasa_id", madrasaId)
        .maybeSingle();
      if (actorUser?.teacher_id && String(actorUser.teacher_id) === String(app.teacher_id)) {
        isSelfReview = true;
      }
    }
    if (isSelfReview) {
      return { error: "নিজের ছুটির আবেদন নিজে অনুমোদন বা পর্যালোচনা করা যাবে না।" };
    }

    const prevStatus = app.status;
    if (payload.status === "APPROVED" && prevStatus !== "PENDING") {
      return { error: "শুধুমাত্র অপেক্ষমাণ (PENDING) ছুটির আবেদন অনুমোদন করা যাবে।" };
    }
    if (
      (payload.status === "REJECTED" || payload.status === "CANCELLED") &&
      prevStatus !== "PENDING" &&
      prevStatus !== "APPROVED"
    ) {
      return { error: "এই ছুটির আবেদনটি ইতিমধ্যে নিষ্পত্তি হয়েছে।" };
    }

    const effectiveTotalDays = calculateDays(effectiveStartDate, effectiveEndDate);
    const prevApprovedDays = app.approved_total_days || app.total_days || effectiveTotalDays;
    const nowStr = new Date().toISOString();

    app.status = payload.status;
    app.approved_start_date = effectiveStartDate;
    app.approved_end_date = effectiveEndDate;
    app.approved_total_days = effectiveTotalDays;
    app.admin_remarks = payload.adminRemarks ?? app.admin_remarks ?? "";
    app.reviewed_by = user.email || "অ্যাডমিন";
    app.reviewed_at = nowStr;

    // Sync staff leave_balance if matching staff member exists in metadata
    if (Array.isArray(meta.staff_members)) {
      const sIdx = meta.staff_members.findIndex(
        (s: any) => s.id === app.teacher_id || s.legacy_id === app.teacher_id
      );
      if (sIdx !== -1) {
        const staff = meta.staff_members[sIdx];
        if (payload.status === "APPROVED" && prevStatus === "PENDING") {
          if (!staff.leave_balance) {
            staff.leave_balance = {
              casual_allocated: 10,
              casual_used: 0,
              sick_allocated: 14,
              sick_used: 0,
              annual_allocated: 20,
              annual_used: 0,
            };
          }
          if (app.leave_type === "CASUAL") staff.leave_balance.casual_used += effectiveTotalDays;
          else if (app.leave_type === "SICK") staff.leave_balance.sick_used += effectiveTotalDays;
          else if (app.leave_type === "ANNUAL") staff.leave_balance.annual_used += effectiveTotalDays;
        } else if (
          prevStatus === "APPROVED" &&
          (payload.status === "REJECTED" || payload.status === "CANCELLED") &&
          staff.leave_balance
        ) {
          if (app.leave_type === "CASUAL") {
            staff.leave_balance.casual_used = Math.max(0, staff.leave_balance.casual_used - prevApprovedDays);
          } else if (app.leave_type === "SICK") {
            staff.leave_balance.sick_used = Math.max(0, staff.leave_balance.sick_used - prevApprovedDays);
          } else if (app.leave_type === "ANNUAL") {
            staff.leave_balance.annual_used = Math.max(0, staff.leave_balance.annual_used - prevApprovedDays);
          }
        }
        meta.staff_members[sIdx] = staff;
      }
    }

    applications[appIndex] = app;
    meta.teacher_leave_applications = applications;
    if (!await saveMadrasaMetadata(madrasaId, meta)) return {error:'পরিবর্তন সংরক্ষিত হয়নি।'};

    await syncApprovedAttendance(adminClient,madrasaId,'teacher',app.teacher_id,app.id,payload.status,effectiveStartDate,effectiveEndDate);

    revalidatePath("/dashboard/attendance");
    revalidatePath("/dashboard/attendance/leaves");
    revalidatePath("/dashboard/attendance/teachers");

    return {
      success: true,
      application: app,
      message: payload.status === "APPROVED"
        ? `শিক্ষকের ছুটি সফলভাবে অনুমোদন করা হয়েছে ।`
        : "শিক্ষকের ছুটির আবেদনটি বাতিল করা হয়েছে।",
    };
  } catch (err: any) {
    console.error("Error reviewing teacher leave:", err);
    return { error: err.message || "শিক্ষকের ছুটি পর্যালোচনা করতে ব্যর্থ হয়েছে।" };
  }
}

/**
 * Delete a leave application (verifies existence and cleans up attendance & balance if APPROVED)
 */
export async function deleteLeaveApplication(requestId: string, type: "STUDENT" | "TEACHER") {
  {
    const __authz = await writeGuard("leavesDelete");
    if (!__authz.allowed) return __authz.fallback;
    if (await webTeacher()) return { error: "প্রশাসনিক অনুমতি প্রয়োজন।" };
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    const adminClient = await createAdminClient();

    if (type === "STUDENT") {
      const list: StudentLeaveApplication[] = meta.student_leave_applications || [];
      const itemToDelete = list.find((a: StudentLeaveApplication) => a.id === requestId);
      const isPortalFeedbackOnly = !itemToDelete && requestId.startsWith("portal_fb_");
      if (!itemToDelete && !isPortalFeedbackOnly) {
        return { error: "ছুটির আবেদনটি পাওয়া যায়নি।" };
      }

      if (itemToDelete) {
        meta.student_leave_applications = list.filter((a: StudentLeaveApplication) => a.id !== requestId);
        if (!(await saveMadrasaMetadata(madrasaId, meta))) return { error: "পরিবর্তন সংরক্ষিত হয়নি।" };

        if (itemToDelete.status === "APPROVED" && itemToDelete.student_id) {
          await syncApprovedAttendance(
            adminClient,
            madrasaId,
            "student",
            itemToDelete.student_id,
            itemToDelete.id,
            "CANCELLED",
            itemToDelete.approved_start_date || itemToDelete.start_date,
            itemToDelete.approved_end_date || itemToDelete.end_date
          );
        }
      }

      const targetFeedbackId =
        itemToDelete?.feedback_id || (requestId.startsWith("portal_fb_") ? requestId.replace("portal_fb_", "") : undefined);
      if (targetFeedbackId) {
        try {
          await adminClient
            .from("fee_audit_logs")
            .delete()
            .eq("madrasa_id", madrasaId)
            .like("action", "PARENT_FEEDBACK%")
            .eq("id", targetFeedbackId);
        } catch (delLogErr) {
          console.warn("Could not delete from fee_audit_logs:", delLogErr);
        }
      }
    } else {
      const list: TeacherLeaveApplication[] = meta.teacher_leave_applications || [];
      const itemToDelete = list.find((a: TeacherLeaveApplication) => a.id === requestId);
      if (!itemToDelete) {
        return { error: "শিক্ষকের ছুটির আবেদনটি পাওয়া যায়নি।" };
      }

      // Reverse staff leave balance if deleting an already-approved leave
      if (itemToDelete.status === "APPROVED" && Array.isArray(meta.staff_members)) {
        const sIdx = meta.staff_members.findIndex(
          (s: any) => s.id === itemToDelete.teacher_id || s.legacy_id === itemToDelete.teacher_id
        );
        if (sIdx !== -1 && meta.staff_members[sIdx].leave_balance) {
          const days = itemToDelete.approved_total_days || itemToDelete.total_days || 0;
          const lb = meta.staff_members[sIdx].leave_balance;
          if (itemToDelete.leave_type === "CASUAL") lb.casual_used = Math.max(0, lb.casual_used - days);
          else if (itemToDelete.leave_type === "SICK") lb.sick_used = Math.max(0, lb.sick_used - days);
          else if (itemToDelete.leave_type === "ANNUAL") lb.annual_used = Math.max(0, lb.annual_used - days);
        }
      }

      meta.teacher_leave_applications = list.filter((a: TeacherLeaveApplication) => a.id !== requestId);
      if (!(await saveMadrasaMetadata(madrasaId, meta))) return { error: "পরিবর্তন সংরক্ষিত হয়নি।" };

      if (itemToDelete.status === "APPROVED" && itemToDelete.teacher_id) {
        await syncApprovedAttendance(
          adminClient,
          madrasaId,
          "teacher",
          itemToDelete.teacher_id,
          itemToDelete.id,
          "CANCELLED",
          itemToDelete.approved_start_date || itemToDelete.start_date,
          itemToDelete.approved_end_date || itemToDelete.end_date
        );
      }
    }

    revalidatePath("/dashboard/attendance/leaves");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "আবেদনটি মুছে ফেলতে সমস্যা হয়েছে।" };
  }
}
