import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
} from "@/lib/mobile-api";
import { getMadrasaMetadata, patchMadrasaMetadata } from "@/lib/sessions";
import {
  AlumniMember,
  isValidAlumniGraduationType,
  isValidAlumniOccupationType,
  isValidAlumniPhone,
  readMergedAlumniRecords,
} from "@/lib/alumni";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateMobileRequest(req, {
    module: "students",
    requireWrite: false,
  });
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    const meta = await getMadrasaMetadata(auth.ctx.madrasaId);
    const { records } = readMergedAlumniRecords(meta, auth.ctx.madrasaId);
    const found = records.find((i) => String(i.id) === String(id));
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
    module: "students",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    const body = await req.json();
    if (!body || typeof body !== "object") {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }

    const meta = await getMadrasaMetadata(auth.ctx.madrasaId);
    const { records, hadLegacyRecords } = readMergedAlumniRecords(meta, auth.ctx.madrasaId);
    const idx = records.findIndex((i) => String(i.id) === String(id));
    if (idx === -1) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");

    const existing = records[idx];
    const nextNameBn =
      body.name_bn !== undefined || body.full_name !== undefined
        ? String(body.name_bn ?? body.full_name ?? "").trim()
        : existing.name_bn;
    if (!nextNameBn) {
      return mobileError("শিক্ষার্থীর পূর্ণ নাম (বাংলা) আবশ্যক।", 400, "VALIDATION_ERROR");
    }

    const nextPhone =
      body.phone !== undefined ? String(body.phone ?? "").trim() : existing.phone;
    if (!nextPhone || !isValidAlumniPhone(nextPhone)) {
      return mobileError("সঠিক মোবাইল নম্বর প্রদান করুন।", 400, "VALIDATION_ERROR");
    }

    const nextAltPhone =
      body.alternative_phone !== undefined
        ? String(body.alternative_phone ?? "").trim()
        : existing.alternative_phone || "";
    if (nextAltPhone && !isValidAlumniPhone(nextAltPhone)) {
      return mobileError("বিকল্প মোবাইল নম্বরটি সঠিক নয়।", 400, "VALIDATION_ERROR");
    }

    const nextGrad =
      body.graduation_type !== undefined
        ? String(body.graduation_type).trim()
        : existing.graduation_type;
    if (!isValidAlumniGraduationType(nextGrad)) {
      return mobileError("অবৈধ ফারেগীন বিভাগ নির্বাচন করা হয়েছে।", 400, "VALIDATION_ERROR");
    }

    const nextOcc =
      body.current_occupation_type !== undefined
        ? String(body.current_occupation_type).trim()
        : existing.current_occupation_type;
    if (!isValidAlumniOccupationType(nextOcc)) {
      return mobileError("অবৈধ পেশা/খেদমত নির্বাচন করা হয়েছে।", 400, "VALIDATION_ERROR");
    }

    const updated: AlumniMember = {
      ...existing,
      id: existing.id,
      madrasa_id: auth.ctx.madrasaId,
      name_bn: nextNameBn,
      name_en:
        body.name_en !== undefined ? String(body.name_en || "").trim() : existing.name_en || "",
      graduation_type: nextGrad,
      graduation_year_hijri:
        body.graduation_year_hijri !== undefined
          ? String(body.graduation_year_hijri || "").trim()
          : existing.graduation_year_hijri || "",
      graduation_year_ce:
        body.graduation_year_ce !== undefined || body.batch !== undefined
          ? String(body.graduation_year_ce ?? body.batch ?? "").trim()
          : existing.graduation_year_ce || "",
      phone: nextPhone,
      alternative_phone: nextAltPhone,
      email: body.email !== undefined ? String(body.email || "").trim() : existing.email || "",
      blood_group:
        body.blood_group !== undefined
          ? String(body.blood_group || "").trim()
          : existing.blood_group || "",
      present_address:
        body.present_address !== undefined || body.address !== undefined
          ? String(body.present_address ?? body.address ?? "").trim()
          : existing.present_address || "",
      permanent_address:
        body.permanent_address !== undefined
          ? String(body.permanent_address || "").trim()
          : existing.permanent_address || "",
      district:
        body.district !== undefined ? String(body.district || "").trim() : existing.district || "",
      current_occupation_type: nextOcc,
      designation_title:
        body.designation_title !== undefined || body.occupation !== undefined
          ? String(body.designation_title ?? body.occupation ?? "").trim()
          : existing.designation_title || "",
      institution_or_org:
        body.institution_or_org !== undefined || body.workplace !== undefined
          ? String(body.institution_or_org ?? body.workplace ?? "").trim()
          : existing.institution_or_org || "",
      workplace_address:
        body.workplace_address !== undefined
          ? String(body.workplace_address || "").trim()
          : existing.workplace_address || "",
      is_active_donor:
        body.is_active_donor !== undefined
          ? Boolean(body.is_active_donor)
          : existing.is_active_donor,
      mahfil_invite_preferred:
        body.mahfil_invite_preferred !== undefined
          ? Boolean(body.mahfil_invite_preferred)
          : existing.mahfil_invite_preferred,
      willing_to_mentor:
        body.willing_to_mentor !== undefined
          ? Boolean(body.willing_to_mentor)
          : existing.willing_to_mentor,
      notes_or_achievements:
        body.notes_or_achievements !== undefined || body.notes !== undefined
          ? String(body.notes_or_achievements ?? body.notes ?? "").trim()
          : existing.notes_or_achievements || "",
      ...(body.is_archived !== undefined
        ? { is_archived: Boolean(body.is_archived) }
        : existing.is_archived !== undefined
          ? { is_archived: existing.is_archived }
          : {}),
      created_at: existing.created_at,
      updated_at: new Date().toISOString(),
    };

    records[idx] = updated;
    const saved = await patchMadrasaMetadata(
      auth.ctx.madrasaId,
      { alumni: records },
      hadLegacyRecords ? { deleteKeys: ["alumni_records"] } : undefined
    );
    if (!saved) {
      return mobileError("তথ্য হালনাগাদ করা যায়নি।", 500, "SAVE_FAILED");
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
    module: "students",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    const meta = await getMadrasaMetadata(auth.ctx.madrasaId);
    const { records, hadLegacyRecords } = readMergedAlumniRecords(meta, auth.ctx.madrasaId);
    const idx = records.findIndex((i) => String(i.id) === String(id));
    if (idx === -1) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");

    records.splice(idx, 1);
    const saved = await patchMadrasaMetadata(
      auth.ctx.madrasaId,
      { alumni: records },
      hadLegacyRecords ? { deleteKeys: ["alumni_records"] } : undefined
    );
    if (!saved) {
      return mobileError("মুছে ফেলা সম্ভব হয়নি।", 500, "DELETE_FAILED");
    }

    return mobileSuccess({ id, deleted: true }, "Deleted successfully");
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

export { updateHandler as PATCH, updateHandler as PUT };
