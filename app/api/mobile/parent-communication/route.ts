import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
  parsePagination,
} from "@/lib/mobile-api";
import { getMadrasaMetadata } from "@/lib/sessions";
import { resolvePortalGuardianStudentIds } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const ACTION_TYPE_MAP: Record<string, string> = {
  COMPLAINT: "অভিযোগ",
  SUGGESTION: "পরামর্শ",
  APPOINTMENT: "মুহতামিম/শিক্ষক সাক্ষাতকার",
  GENERAL: "সাধারণ আবেদন",
};

const URGENCY_MAP: Record<string, string> = {
  Normal: "সাধারণ",
  Important: "জরুরি",
  Urgent: "অতি জরুরি",
};

function parseFeedbackRow(r: any) {
  let parsed: Record<string, any> = {};
  try {
    parsed = JSON.parse(r.details || "{}");
  } catch {
    parsed = {};
  }
  const description = String(parsed.description ?? parsed.message ?? "");
  const guardianName = String(
    r.user_name || parsed.guardian_name || parsed.parent_name || "সম্মানিত অভিভাবক"
  );
  return {
    id: r.id,
    madrasa_id: r.madrasa_id,
    action_type: parsed.action_type || "GENERAL",
    type_bangla: parsed.type_bangla || ACTION_TYPE_MAP[parsed.action_type] || "সাধারণ আবেদন",
    category: parsed.category || "সাধারণ",
    subject: parsed.subject || "সাধারণ বিষয়",
    description,
    message: description,
    student_id: parsed.student_id || "",
    student_name: parsed.student_name || "",
    student_roll: parsed.student_roll || "",
    class_name: parsed.class_name || "",
    guardian_name: guardianName,
    parent_name: guardianName,
    guardian_phone: parsed.guardian_phone || parsed.phone || "",
    urgency: parsed.urgency || "Normal",
    urgency_bangla: parsed.urgency_bangla || URGENCY_MAP[parsed.urgency] || "সাধারণ",
    preferred_date: parsed.preferred_date || "",
    preferred_time: parsed.preferred_time || "",
    target_person: parsed.target_person || "মুহতামিম সাহেব",
    status: parsed.status || "PENDING",
    status_bangla: parsed.status_bangla || "অপেক্ষমান",
    official_response: parsed.official_response,
    responded_by: parsed.responded_by,
    responded_at: parsed.responded_at,
    created_at: r.created_at || parsed.created_at || "",
    updated_at: parsed.updated_at || r.created_at || "",
  };
}

function normalizeLegacyFeedback(item: any, madrasaId: string) {
  const description = String(item?.description ?? item?.message ?? "");
  const guardianName = String(item?.guardian_name ?? item?.parent_name ?? "সম্মানিত অভিভাবক");
  return {
    id: String(item.id),
    madrasa_id: String(item.madrasa_id || madrasaId),
    action_type: item.action_type || "GENERAL",
    type_bangla: item.type_bangla || ACTION_TYPE_MAP[item.action_type] || "সাধারণ আবেদন",
    category: item.category || "সাধারণ",
    subject: item.subject || "সাধারণ বিষয়",
    description,
    message: description,
    student_id: item.student_id || "",
    student_name: item.student_name || "",
    student_roll: item.student_roll || "",
    class_name: item.class_name || "",
    guardian_name: guardianName,
    parent_name: guardianName,
    guardian_phone: item.guardian_phone || item.phone || "",
    urgency: item.urgency || "Normal",
    urgency_bangla: item.urgency_bangla || URGENCY_MAP[item.urgency] || "সাধারণ",
    preferred_date: item.preferred_date || "",
    preferred_time: item.preferred_time || "",
    target_person: item.target_person || "মুহতামিম সাহেব",
    status: item.status || "PENDING",
    status_bangla: item.status_bangla || "অপেক্ষমান",
    official_response: item.official_response,
    responded_by: item.responded_by,
    responded_at: item.responded_at,
    created_at: item.created_at || "",
    updated_at: item.updated_at || item.created_at || "",
  };
}

const PORTAL_DENIED = () =>
  mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");

function createdBy(r: any): string {
  try {
    return String(JSON.parse(r?.details || "{}")?.created_by_user_id || "");
  } catch {
    return "";
  }
}

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "communication",
    requireWrite: false,
    allowPortalRoles: true,
    portalScoped: true,
  });
  if (!auth.ok) return auth.response;

  // Guardians: only their own submissions about linked children. Other portal roles stay closed.
  let guardianIds: Set<string> | null = null;
  if (auth.ctx.isPortalUser) {
    guardianIds = await resolvePortalGuardianStudentIds(auth).catch(() => null);
    if (!guardianIds) return PORTAL_DENIED();
  }

  try {
    const { page, limit, search, searchParams } = parsePagination(req);
    const statusFilter = (searchParams.get("status") || "").trim();

    const [{ data: sqlRows, error: sqlErr }, meta] = await Promise.all([
      auth.adminClient
        .from("fee_audit_logs")
        .select("id, madrasa_id, action, user_name, user_role, record_id, details, created_at")
        .eq("madrasa_id", auth.ctx.madrasaId)
        .like("action", "PARENT_FEEDBACK%")
        .order("created_at", { ascending: false }),
      getMadrasaMetadata(auth.ctx.madrasaId).catch(() => ({})),
    ]);

    if (sqlErr) {
      return mobileError(sqlErr.message, 400, "DB_QUERY_ERROR");
    }

    const seenIds = new Set<string>();
    let items: any[] = [];

    for (const r of Array.isArray(sqlRows) ? sqlRows : []) {
      if (guardianIds) {
        const normalizedOwn = parseFeedbackRow(r);
        if (createdBy(r) !== auth.ctx.userId || !guardianIds.has(String(normalizedOwn.student_id))) continue;
      }
      const normalized = parseFeedbackRow(r);
      seenIds.add(String(normalized.id));
      items.push(normalized);
    }

    // Merge legacy metadata parent_feedbacks without data loss (read-only)
    const legacyList = Array.isArray((meta as any)?.parent_feedbacks)
      ? (meta as any).parent_feedbacks
      : [];
    for (const raw of guardianIds ? [] : legacyList) {
      if (!raw || typeof raw !== "object" || !raw.id) continue;
      if (seenIds.has(String(raw.id))) continue;
      seenIds.add(String(raw.id));
      items.push(normalizeLegacyFeedback(raw, auth.ctx.madrasaId));
    }

    if (statusFilter && statusFilter !== "ALL") {
      items = items.filter((item) => item.status === statusFilter);
    }

    if (search) {
      const lower = search.toLowerCase();
      items = items.filter((item) =>
        [
          item.guardian_name,
          item.parent_name,
          item.student_name,
          item.subject,
          item.description,
          item.status,
        ].some((val) => String(val || "").toLowerCase().includes(lower))
      );
    }

    items.sort(
      (a, b) =>
        new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
    );

    const total = items.length;
    const start = (page - 1) * limit;
    const paged = items.slice(start, start + limit);

    return mobileSuccess(
      paged,
      "Success",
      {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
      200,
      req
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "communication",
    requireWrite: true,
    allowPortalRoles: true,
    portalScoped: true,
  });
  if (!auth.ok) return auth.response;

  let guardianIds: Set<string> | null = null;
  if (auth.ctx.isPortalUser) {
    guardianIds = await resolvePortalGuardianStudentIds(auth).catch(() => null);
    if (!guardianIds) return PORTAL_DENIED();
  }

  try {
    const body = await req.json();
    if (!body || typeof body !== "object") {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }

    const description = String(body.description ?? body.message ?? "").trim();
    const subject = String(body.subject || "সাধারণ বিষয়").trim();
    if (!description) {
      return mobileError("প্রয়োজনীয় ফিল্ড অনুপস্থিত: description/message", 400, "VALIDATION_ERROR");
    }

    const rawType = String(body.action_type || "GENERAL").toUpperCase();
    const actionType = Object.prototype.hasOwnProperty.call(ACTION_TYPE_MAP, rawType)
      ? rawType
      : "GENERAL";
    const urgency = Object.prototype.hasOwnProperty.call(URGENCY_MAP, String(body.urgency || "Normal"))
      ? String(body.urgency || "Normal")
      : "Normal";
    let guardianName = String(
      body.guardian_name ?? body.parent_name ?? auth.ctx.userRow?.full_name ?? "সম্মানিত অভিভাবক"
    ).trim();
    let studentId = String(body.student_id || "").trim();
    let studentName = String(body.student_name || "").trim();
    let studentRoll = String(body.student_roll || "").trim();
    let className = String(body.class_name || "").trim();
    let guardianPhone = String(body.guardian_phone ?? body.phone ?? "").trim();
    if (guardianIds) {
      // Guardian identity and child facts are server-derived; client values are ignored.
      if (!studentId || !guardianIds.has(studentId)) {
        return mobileError("এই শিক্ষার্থীর জন্য আবেদন করার অনুমতি নেই।", 403, "FORBIDDEN");
      }
      const { data: stu } = await auth.adminClient
        .from("students")
        .select("id, first_name, last_name, roll_number, class_id, classes(name)")
        .eq("madrasa_id", auth.ctx.madrasaId)
        .eq("id", studentId)
        .maybeSingle();
      if (!stu) return mobileError("এই শিক্ষার্থীর জন্য আবেদন করার অনুমতি নেই।", 403, "FORBIDDEN");
      guardianName = String(auth.ctx.userRow?.full_name || "সম্মানিত অভিভাবক").trim();
      guardianPhone = String(auth.ctx.userRow?.phone || "").trim();
      studentName = `${stu.first_name || ""} ${stu.last_name || ""}`.trim();
      studentRoll = stu.roll_number ? String(stu.roll_number) : "";
      const cls: any = Array.isArray(stu.classes) ? stu.classes[0] : stu.classes;
      className = String(cls?.name || "");
    }
    const now = new Date().toISOString();

    const payload = {
      action_type: actionType,
      type_bangla: ACTION_TYPE_MAP[actionType],
      category: String(body.category || "সাধারণ").trim(),
      subject,
      description,
      student_id: studentId,
      student_name: studentName,
      student_roll: studentRoll,
      class_name: className,
      guardian_name: guardianName,
      guardian_phone: guardianPhone,
      urgency,
      urgency_bangla: URGENCY_MAP[urgency],
      preferred_date: String(body.preferred_date || "").trim(),
      preferred_time: String(body.preferred_time || "").trim(),
      target_person: String(body.target_person || "মুহতামিম সাহেব").trim(),
      status: "PENDING",
      status_bangla: "অপেক্ষমান",
      created_at: now,
      created_by_user_id: auth.ctx.userId,
    };

    const recordId = `fb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const { data: inserted, error } = await auth.adminClient
      .from("fee_audit_logs")
      .insert({
        madrasa_id: auth.ctx.madrasaId,
        action: `PARENT_FEEDBACK_${actionType}`,
        user_name: guardianName,
        user_role: guardianIds ? "guardian" : auth.ctx.role || "Staff",
        record_id: recordId,
        details: JSON.stringify(payload),
      })
      .select("id, madrasa_id, action, user_name, user_role, record_id, details, created_at")
      .single();

    if (error || !inserted) {
      return mobileError(error?.message || "আবেদন জমা ব্যর্থ হয়েছে", 400, "DB_INSERT_ERROR");
    }

    return mobileSuccess(parseFeedbackRow(inserted), "Created successfully", undefined, 201, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
