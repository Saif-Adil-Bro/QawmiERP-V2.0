import { NextRequest } from "next/server";
import { authenticateMobileRequest, mobileError, mobileSuccess } from "@/lib/mobile-api";
import { toDhakaDateString } from "@/lib/date-utils";
import { attendanceStatuses } from "@/lib/portal/rules";
import { softDeleteRows } from "@/lib/soft-delete";
import {
  canEditPastAttendanceCtx,
  isAttendanceAdminOrApprover,
  parseIsoDateYmdStrict,
  resolvePortalTeacherStudentIds,
} from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const STATUS_SET = new Set<string>(attendanceStatuses as readonly string[]);

export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "attendance",
    requireWrite: true,
    // Portal teachers are admitted below, scoped to their own students only.
    // Guardians/students are rejected by the teacher-role check below.
    allowPortalRoles: true,
    requiredPermissions: ["attendance.create"],
  });
  if (!auth.ok) return auth.response;

  let teacherScopeIds: Set<string> | null = null;
  if (auth.ctx.isPortalUser) {
    try {
      teacherScopeIds = await resolvePortalTeacherStudentIds(auth);
    } catch {
      teacherScopeIds = null;
    }
    if (!teacherScopeIds) {
      return mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");
    }
  }

  try {
    const body = await req.json();
    const rawDate = String(body?.date || "").trim();
    const date = parseIsoDateYmdStrict(rawDate);
    const records: Array<{ student_id: string; status: string; notes?: string; remarks?: string }> =
      Array.isArray(body?.records) ? body.records : [];

    if (!date || records.length === 0) {
      return mobileError(
        "বৈধ date (YYYY-MM-DD) এবং records অ্যারে আবশ্যক।",
        400,
        "VALIDATION_ERROR"
      );
    }

    if (records.length > 500) {
      return mobileError(
        "একবারে সর্বোচ্চ ৫০০ জন শিক্ষার্থীর হাজিরা সংরক্ষণ করা যাবে।",
        400,
        "BATCH_LIMIT_EXCEEDED"
      );
    }

    const todayStr = toDhakaDateString();
    if (date > todayStr) {
      return mobileError(
        "ভবিষ্যতের তারিখে হাজিরা সংরক্ষণ করা যাবে না।",
        400,
        "FUTURE_DATE_FORBIDDEN"
      );
    }

    const canApprove = isAttendanceAdminOrApprover(auth.ctx);
    const daysDiff = Math.floor(
      (Date.parse(`${todayStr}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000
    );
    if (daysDiff > 7 && !canApprove) {
      return mobileError(
        "৭ দিনের বেশি পুরোনো হাজিরা সংশোধনের জন্য attendance.approve অনুমতি প্রয়োজন।",
        403,
        "BACKDATE_REQUIRES_APPROVAL"
      );
    }

    for (const r of records) {
      const sid = String(r?.student_id || "").trim();
      const st = String(r?.status || "").trim();
      if (!sid || !STATUS_SET.has(st)) {
        return mobileError(
          "প্রতিটি রেকর্ডে বৈধ student_id এবং status (Present, Absent, Late, Leave) আবশ্যক।",
          400,
          "VALIDATION_ERROR"
        );
      }
    }

    // Offline queue retries / double-taps can send the same student
    // twice; last record wins instead of inserting duplicate rows.
    const dedupedRecords = [
      ...new Map(
        records.map((r) => [String(r.student_id).trim(), r]),
      ).values(),
    ];
    const uniqueStudentIds = Array.from(
      new Set(dedupedRecords.map((r) => String(r.student_id).trim()).filter(Boolean))
    );
    const { data: ownedStudents, error: stuErr } = await auth.adminClient
      .from("students")
      .select("id, class_id")
      .eq("madrasa_id", auth.ctx.madrasaId)
      .in("id", uniqueStudentIds);

    if (stuErr) return mobileError("শিক্ষার্থী যাচাই করা যায়নি।", 500, "STUDENT_QUERY_ERROR");

    const ownedMap = new Map<string, any>(
      (ownedStudents || []).map((s: any) => [String(s.id), s])
    );
    if (ownedMap.size !== uniqueStudentIds.length) {
      return mobileError(
        "অন্য প্রতিষ্ঠানের বা অজানা শিক্ষার্থীর হাজিরা সংরক্ষণ করা যাবে না।",
        403,
        "TENANT_MISMATCH"
      );
    }

    if (teacherScopeIds && uniqueStudentIds.some((sid) => !teacherScopeIds!.has(sid))) {
      return mobileError(
        "নির্ধারিত জামাতের বাইরের শিক্ষার্থীর হাজিরা সংরক্ষণ করা যাবে না।",
        403,
        "CLASS_SCOPE_FORBIDDEN"
      );
    }

    const assignedClassIds = auth.ctx.permCtx?.profile?.assignedClassIds;
    if (
      !canApprove &&
      Array.isArray(assignedClassIds) &&
      assignedClassIds.length > 0
    ) {
      const outOfScope = uniqueStudentIds.some(
        (sid) => !assignedClassIds.includes(String(ownedMap.get(sid)?.class_id || ""))
      );
      if (outOfScope) {
        return mobileError(
          "নির্ধারিত জামাতের বাইরের শিক্ষার্থীর হাজিরা সংরক্ষণ করা যাবে না।",
          403,
          "CLASS_SCOPE_FORBIDDEN"
        );
      }
    }

    const { data: existingRows, error: existingErr } = await auth.adminClient
      .from("attendance")
      .select("student_id, status, leave_request_id")
      .eq("madrasa_id", auth.ctx.madrasaId)
      .eq("date", date)
      .in("student_id", uniqueStudentIds);

    if (existingErr) return mobileError("হাজিরা যাচাই করা যায়নি।", 500, "ATTENDANCE_QUERY_ERROR");

    const existingByStudent = new Map<string, any>(
      (existingRows || []).map((r: any) => [String(r.student_id), r])
    );

    if (!canApprove) {
      const blockedLeave = dedupedRecords.some((r) => {
        const prev = existingByStudent.get(String(r.student_id).trim());
        return Boolean(prev?.leave_request_id && String(r.status).trim() !== "Leave");
      });
      if (blockedLeave) {
        return mobileError(
          "অনুমোদিত ছুটির রেকর্ড পরিবর্তন করার অনুমতি (attendance.approve) আপনার নেই।",
          403,
          "LEAVE_OVERRIDE_FORBIDDEN"
        );
      }
    }

    if (date < todayStr && existingByStudent.size > 0 && !canEditPastAttendanceCtx(auth.ctx)) {
      return mobileError(
        "পূর্ববর্তী তারিখের সংরক্ষিত হাজিরা সংশোধনের (attendance.edit) অনুমতি নেই।",
        403,
        "PAST_ATTENDANCE_EDIT_FORBIDDEN"
      );
    }

    const validRows = dedupedRecords.map((r) => {
      const sid = String(r.student_id).trim();
      const st = String(r.status).trim();
      const prev = existingByStudent.get(sid);
      const preservedLeaveId =
        st === "Leave" && prev?.leave_request_id ? prev.leave_request_id : null;
      const rawNote = r.notes ?? r.remarks;
      return {
        madrasa_id: auth.ctx.madrasaId,
        student_id: sid,
        date,
        status: st,
        leave_request_id: preservedLeaveId,
        notes: rawNote !== undefined && rawNote !== null ? String(rawNote).slice(0, 300) : null,
      };
    });

    await softDeleteRows(auth.adminClient, "attendance", (q) =>
      q
        .eq("madrasa_id", auth.ctx.madrasaId)
        .eq("date", date)
        .in("student_id", uniqueStudentIds),
    );

    const { data, error } = await auth.adminClient
      .from("attendance")
      .insert(validRows)
      .select("*");

    if (error) return mobileError("হাজিরা সংরক্ষণ হয়নি।", 500, "ATTENDANCE_SAVE_ERROR");

    // Guardian push on status change only — fail-soft, never blocks the save.
    try {
      const { notifyAttendanceGuardians } = await import(
        "@/lib/notifications/attendance-push"
      );
      await notifyAttendanceGuardians({
        madrasaId: auth.ctx.madrasaId,
        date,
        actorId: auth.ctx.userId || null,
        entries: validRows.map((r) => ({
          studentId: r.student_id,
          status: r.status,
          previousStatus: existingByStudent.get(r.student_id)?.status ?? null,
        })),
      });
    } catch {
      // push is best-effort; attendance is already saved
    }

    return mobileSuccess(
      { savedCount: data?.length || 0, date, records: data || [] },
      "হাজিরা সফলভাবে সংরক্ষিত হয়েছে।",
      undefined,
      201,
      req
    );
  } catch {
    return mobileError("সার্ভার ত্রুটি হয়েছে।", 500, "INTERNAL_ERROR");
  }
}
