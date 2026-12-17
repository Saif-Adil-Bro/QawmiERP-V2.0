import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
} from "@/lib/mobile-api";
import { readJsonStore, writeJsonStore } from "@/lib/madrasa-store";
import { toDhakaDateString } from "@/lib/date-utils";

export const dynamic = "force-dynamic";

const ADMISSION_PATCH_FORBIDDEN = new Set([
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
]);

const ADMISSION_PATCH_ALLOWLIST = new Set([
  "applicant_name_bn",
  "applicant_name_en",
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
  "guardian_nid",
  "emergency_phone",
  "email",
  "present_address",
  "permanent_address",
  "target_class_id",
  "residential_status",
  "previous_institution",
  "previous_class_or_para",
  "department_category",
  "hifz_para_memorized",
  "hifz_tajweed_quality",
  "kitab_previous_kitab",
  "kitab_previous_grade",
]);

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateMobileRequest(req, {
    module: "admissions",
    requireWrite: false,
  });
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    const store = await readJsonStore(auth.ctx.madrasaId, "meta");
    const items: any[] = Array.isArray(store.admissions) ? store.admissions : [];
    const found = items.find((i) => String(i?.id) === String(id));
    if (!found) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    return mobileSuccess(found, "Success", undefined, 200, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

async function updateHandler(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateMobileRequest(req, {
    module: "admissions",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    const body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }

    for (const key of Object.keys(body)) {
      if (ADMISSION_PATCH_FORBIDDEN.has(key) || !ADMISSION_PATCH_ALLOWLIST.has(key)) {
        return mobileError(
          `অননুমোদিত ভর্তি আবেদন ফিল্ড পরিবর্তন নিষিদ্ধ: ${key}`,
          400,
          "FORBIDDEN_FIELD"
        );
      }
    }

    const store = await readJsonStore(auth.ctx.madrasaId, "meta");
    const items: any[] = Array.isArray(store.admissions) ? store.admissions : [];
    const idx = items.findIndex((i) => String(i?.id) === String(id));
    if (idx === -1) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");

    const patch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(body)) {
      if (ADMISSION_PATCH_ALLOWLIST.has(k)) {
        patch[k] = v;
      }
    }

    if (patch.date_of_birth !== undefined && patch.date_of_birth !== "") {
      const dob = String(patch.date_of_birth).trim();
      const parsed = new Date(`${dob}T00:00:00Z`);
      const todayStr = toDhakaDateString();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || Number.isNaN(parsed.getTime()) || dob > todayStr) {
        return mobileError("অবৈধ জন্ম তারিখ।", 400, "VALIDATION_ERROR");
      }
      patch.date_of_birth = dob;
    }

    if (patch.target_class_id !== undefined) {
      const classId = String(patch.target_class_id || "").trim();
      if (!classId) {
        return mobileError("জামাত আইডি খালি হতে পারবে না।", 400, "VALIDATION_ERROR");
      }
      const { data: clsRow, error: clsErr } = await auth.adminClient
        .from("classes")
        .select("id, name")
        .eq("id", classId)
        .eq("madrasa_id", auth.ctx.madrasaId)
        .maybeSingle();

      if (clsErr) return mobileError("জামাত যাচাই করা যায়নি।", 500, "DB_QUERY_ERROR");
      if (!clsRow) {
        return mobileError("নির্বাচিত জামাত এই প্রতিষ্ঠানের অন্তর্গত নয়।", 400, "INVALID_CLASS");
      }
      patch.target_class_id = clsRow.id;
      patch.target_class_name = clsRow.name;
    }

    const updated = {
      ...items[idx],
      ...patch,
      id: items[idx].id,
      madrasa_id: auth.ctx.madrasaId,
      updated_at: new Date().toISOString(),
    };
    items[idx] = updated;
    store.admissions = items;

    const saved = await writeJsonStore(auth.ctx.madrasaId, "meta", store);
    if (!saved) {
      return mobileError("ভর্তি আবেদন হালনাগাদ সংরক্ষণ করতে ব্যর্থ হয়েছে।", 500, "STORE_WRITE_FAILED");
    }

    return mobileSuccess(updated, "Updated successfully", undefined, 200, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateMobileRequest(req, {
    module: "admissions",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    const store = await readJsonStore(auth.ctx.madrasaId, "meta");
    const items: any[] = Array.isArray(store.admissions) ? store.admissions : [];
    const idx = items.findIndex((i) => String(i?.id) === String(id));
    if (idx === -1) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");

    if (String(items[idx]?.status || "").toUpperCase() === "CONFIRMED") {
      return mobileError(
        "ভর্তি নিশ্চিতকৃত (CONFIRMED) আবেদন মুছে ফেলা যাবে না।",
        409,
        "ADMISSION_CONFIRMED"
      );
    }

    items.splice(idx, 1);
    store.admissions = items;
    const saved = await writeJsonStore(auth.ctx.madrasaId, "meta", store);
    if (!saved) {
      return mobileError("মুছে ফেলার পরিবর্তন সংরক্ষণ করতে ব্যর্থ হয়েছে।", 500, "STORE_WRITE_FAILED");
    }

    return mobileSuccess({ id, deleted: true }, "Deleted successfully");
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

export { updateHandler as PATCH, updateHandler as PUT };
