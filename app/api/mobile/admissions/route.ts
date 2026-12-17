import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
  parsePagination,
} from "@/lib/mobile-api";
import { readJsonStore, writeJsonStore } from "@/lib/madrasa-store";
import {
  generateApplicationNumber,
  generateExamRollNumber,
  normalizePhoneNumber,
  type AdmissionApplication,
} from "@/lib/admissions";
import { toDhakaDateString } from "@/lib/date-utils";

export const dynamic = "force-dynamic";

const ADMISSION_FORBIDDEN_FIELDS = new Set([
  "id",
  "madrasa_id",
  "status",
  "application_no",
  "roll_number",
  "confirmed_student_id",
  "assigned_permanent_roll",
  "assigned_class_id",
  "assigned_class_name",
  "exam_schedule",
  "test_evaluation",
  "created_at",
  "updated_at",
  "is_archived",
]);

const ADMISSION_CREATE_ALLOWLIST = new Set([
  "applicant_name_bn",
  "applicant_name_en",
  "student_name", // legacy mobile alias -> mapped to applicant_name_bn
  "date_of_birth",
  "gender",
  "blood_group",
  "birth_reg_no",
  "photo_url",
  "father_name",
  "father_occupation",
  "mother_name",
  "guardian_name",
  "guardian_relation",
  "guardian_phone",
  "phone", // legacy mobile alias -> mapped to guardian_phone
  "guardian_nid",
  "emergency_phone",
  "email",
  "present_address",
  "permanent_address",
  "target_class_id",
  "target_class_name",
  "residential_status",
  "previous_institution",
  "previous_class_or_para",
  "department_category",
  "hifz_para_memorized",
  "hifz_tajweed_quality",
  "kitab_previous_kitab",
  "kitab_previous_grade",
]);

function extractMaxSeqFromAdmissions(items: any[]): number {
  let maxSeq = 0;
  for (const item of items) {
    const appNo = String(item?.application_no || "");
    const m1 = appNo.match(/(\d+)$/);
    if (m1) {
      const n = parseInt(m1[1], 10);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
    const roll = String(item?.roll_number || "");
    const m2 = roll.match(/^ET-(\d+)$/i);
    if (m2) {
      const n = parseInt(m2[1], 10) - 1000;
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }
  return maxSeq;
}

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "admissions",
    requireWrite: false,
  });
  if (!auth.ok) return auth.response;

  try {
    const { page, limit, search } = parsePagination(req);
    const store = await readJsonStore(auth.ctx.madrasaId, "meta");
    let items: any[] = Array.isArray(store.admissions) ? store.admissions : [];

    if (search) {
      const lower = search.toLowerCase();
      items = items.filter((item) =>
        [
          item?.applicant_name_bn,
          item?.applicant_name_en,
          item?.student_name,
          item?.guardian_name,
          item?.guardian_phone,
          item?.application_no,
          item?.roll_number,
        ].some((val) => String(val || "").toLowerCase().includes(lower))
      );
    }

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
    module: "admissions",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }

    for (const key of Object.keys(body)) {
      if (ADMISSION_FORBIDDEN_FIELDS.has(key) || !ADMISSION_CREATE_ALLOWLIST.has(key)) {
        return mobileError(
          `অননুমোদিত ভর্তি আবেদন ফিল্ড: ${key}`,
          400,
          "FORBIDDEN_FIELD"
        );
      }
    }

    const applicantNameBn = String(body.applicant_name_bn || body.student_name || "").trim();
    if (applicantNameBn.length < 2) {
      return mobileError(
        "শিক্ষার্থীর নাম (applicant_name_bn) কমপক্ষে ২ অক্ষরের হতে হবে।",
        400,
        "VALIDATION_ERROR"
      );
    }

    const rawPhone = String(body.guardian_phone || body.phone || "").trim();
    const normPhone = normalizePhoneNumber(rawPhone);
    if (!/^\d{8,15}$/.test(normPhone)) {
      return mobileError("সঠিক অভিভাবকের মোবাইল নম্বর প্রদান করুন।", 400, "VALIDATION_ERROR");
    }

    const dob = String(body.date_of_birth || "").trim();
    if (dob) {
      const parsed = new Date(`${dob}T00:00:00Z`);
      const todayStr = toDhakaDateString();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || Number.isNaN(parsed.getTime()) || dob > todayStr) {
        return mobileError("অবৈধ জন্ম তারিখ।", 400, "VALIDATION_ERROR");
      }
    }

    const targetClassId = String(body.target_class_id || "").trim();
    if (!targetClassId) {
      return mobileError("প্রয়োজনীয় ফিল্ড অনুপস্থিত: target_class_id", 400, "VALIDATION_ERROR");
    }

    const { data: clsRow, error: clsErr } = await auth.adminClient
      .from("classes")
      .select("id, name")
      .eq("id", targetClassId)
      .eq("madrasa_id", auth.ctx.madrasaId)
      .maybeSingle();

    if (clsErr) {
      return mobileError("জামাত যাচাই করা যায়নি।", 500, "DB_QUERY_ERROR");
    }
    if (!clsRow) {
      return mobileError("নির্বাচিত জামাত এই প্রতিষ্ঠানের অন্তর্গত নয়।", 400, "INVALID_CLASS");
    }

    const store = await readJsonStore(auth.ctx.madrasaId, "meta");
    const items: AdmissionApplication[] = Array.isArray(store.admissions) ? store.admissions : [];

    // Monotonic sequence counter (never items.length + 1)
    const prevCounter = Number((store as any).admission_seq_counter || 0);
    const maxExisting = extractMaxSeqFromAdmissions(items);
    const nextSeq = Math.max(Number.isFinite(prevCounter) ? prevCounter : 0, maxExisting) + 1;

    const currentYear = parseInt(toDhakaDateString().slice(0, 4), 10) || new Date().getFullYear();
    const currentSession = Array.isArray(store.sessions)
      ? store.sessions.find((s: any) => s?.is_current)
      : null;

    const nowIso = new Date().toISOString();
    const newItem: AdmissionApplication = {
      id: `adm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      madrasa_id: auth.ctx.madrasaId,
      application_no: generateApplicationNumber(nextSeq, currentYear),
      roll_number: generateExamRollNumber(nextSeq),
      session_name: currentSession?.name || String(currentYear),
      academic_year: String(currentYear),
      applicant_name_bn: applicantNameBn,
      applicant_name_en: String(body.applicant_name_en || "").trim(),
      date_of_birth: dob,
      gender: body.gender === "FEMALE" ? "FEMALE" : "MALE",
      blood_group: body.blood_group ? String(body.blood_group).trim() : undefined,
      birth_reg_no: body.birth_reg_no ? String(body.birth_reg_no).trim() : undefined,
      photo_url: body.photo_url ? String(body.photo_url).trim() : undefined,
      father_name: String(body.father_name || "").trim(),
      father_occupation: body.father_occupation ? String(body.father_occupation).trim() : undefined,
      mother_name: String(body.mother_name || "").trim(),
      guardian_name: String(body.guardian_name || body.father_name || "").trim(),
      guardian_relation: String(body.guardian_relation || "পিতা").trim(),
      guardian_phone: rawPhone,
      guardian_nid: body.guardian_nid ? String(body.guardian_nid).trim() : undefined,
      emergency_phone: body.emergency_phone ? String(body.emergency_phone).trim() : undefined,
      email: body.email ? String(body.email).trim() : undefined,
      present_address: String(body.present_address || "").trim(),
      permanent_address: String(body.permanent_address || "").trim(),
      target_class_id: clsRow.id,
      target_class_name: clsRow.name,
      residential_status:
        body.residential_status === "অনাবাসিক" || body.residential_status === "ডে-কেয়ার"
          ? body.residential_status
          : "আবাসিক",
      previous_institution: body.previous_institution ? String(body.previous_institution).trim() : undefined,
      previous_class_or_para: body.previous_class_or_para ? String(body.previous_class_or_para).trim() : undefined,
      department_category:
        body.department_category === "hifz" ||
        body.department_category === "kitab" ||
        body.department_category === "general"
          ? body.department_category
          : undefined,
      hifz_para_memorized: body.hifz_para_memorized ? String(body.hifz_para_memorized).trim() : undefined,
      hifz_tajweed_quality: body.hifz_tajweed_quality ? String(body.hifz_tajweed_quality).trim() : undefined,
      kitab_previous_kitab: body.kitab_previous_kitab ? String(body.kitab_previous_kitab).trim() : undefined,
      kitab_previous_grade: body.kitab_previous_grade ? String(body.kitab_previous_grade).trim() : undefined,
      status: "PENDING",
      created_at: nowIso,
      updated_at: nowIso,
    };

    store.admissions = [newItem, ...items];
    (store as any).admission_seq_counter = nextSeq;

    const saved = await writeJsonStore(auth.ctx.madrasaId, "meta", store);
    if (!saved) {
      return mobileError("ভর্তি আবেদন সংরক্ষণ করতে ব্যর্থ হয়েছে।", 500, "STORE_WRITE_FAILED");
    }

    return mobileSuccess(newItem, "Created successfully", undefined, 201, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
