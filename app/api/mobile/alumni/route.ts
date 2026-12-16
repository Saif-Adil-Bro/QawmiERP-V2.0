import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
  parsePagination,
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

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "students",
    requireWrite: false,
  });
  if (!auth.ok) return auth.response;

  try {
    const { page, limit, search } = parsePagination(req);
    const meta = await getMadrasaMetadata(auth.ctx.madrasaId);
    let items = readMergedAlumniRecords(meta, auth.ctx.madrasaId).records;

    if (search) {
      const lower = search.toLowerCase();
      items = items.filter((m) =>
        [
          m.name_bn,
          m.name_en,
          m.phone,
          m.graduation_year_ce,
          m.graduation_year_hijri,
          m.designation_title,
          m.institution_or_org,
          m.district,
          m.email,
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
    module: "students",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();
    if (!body || typeof body !== "object") {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }

    const nameBn = String(body.name_bn ?? body.full_name ?? "").trim();
    if (!nameBn) {
      return mobileError("শিক্ষার্থীর পূর্ণ নাম (বাংলা) আবশ্যক।", 400, "VALIDATION_ERROR");
    }

    const cleanPhone = String(body.phone ?? "").trim();
    if (!cleanPhone || !isValidAlumniPhone(cleanPhone)) {
      return mobileError("সঠিক মোবাইল নম্বর প্রদান করুন।", 400, "VALIDATION_ERROR");
    }

    const altPhone = String(body.alternative_phone ?? "").trim();
    if (altPhone && !isValidAlumniPhone(altPhone)) {
      return mobileError("বিকল্প মোবাইল নম্বরটি সঠিক নয়।", 400, "VALIDATION_ERROR");
    }

    const rawGrad = body.graduation_type !== undefined ? String(body.graduation_type).trim() : "OTHER";
    if (!isValidAlumniGraduationType(rawGrad)) {
      return mobileError("অবৈধ ফারেগীন বিভাগ নির্বাচন করা হয়েছে।", 400, "VALIDATION_ERROR");
    }

    const rawOcc =
      body.current_occupation_type !== undefined && String(body.current_occupation_type).trim() !== ""
        ? String(body.current_occupation_type).trim()
        : "OTHER";
    if (!isValidAlumniOccupationType(rawOcc)) {
      return mobileError("অবৈধ পেশা/খেদমত নির্বাচন করা হয়েছে।", 400, "VALIDATION_ERROR");
    }

    const meta = await getMadrasaMetadata(auth.ctx.madrasaId);
    const { records, hadLegacyRecords } = readMergedAlumniRecords(meta, auth.ctx.madrasaId);

    const now = new Date().toISOString();
    const newItem: AlumniMember = {
      id: `alm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      madrasa_id: auth.ctx.madrasaId,
      name_bn: nameBn,
      name_en: String(body.name_en || "").trim(),
      graduation_type: rawGrad,
      graduation_year_hijri: String(body.graduation_year_hijri || "").trim(),
      graduation_year_ce: String(body.graduation_year_ce ?? body.batch ?? "").trim(),
      ...(body.student_id ? { student_id: String(body.student_id).trim() } : {}),
      ...(body.photo_url ? { photo_url: String(body.photo_url).trim() } : {}),
      phone: cleanPhone,
      alternative_phone: altPhone,
      email: String(body.email || "").trim(),
      blood_group: String(body.blood_group || "").trim(),
      present_address: String(body.present_address ?? body.address ?? "").trim(),
      permanent_address: String(body.permanent_address || "").trim(),
      district: String(body.district || "").trim(),
      current_occupation_type: rawOcc,
      designation_title: String(body.designation_title ?? body.occupation ?? "").trim(),
      institution_or_org: String(body.institution_or_org ?? body.workplace ?? "").trim(),
      workplace_address: String(body.workplace_address || "").trim(),
      is_active_donor: Boolean(body.is_active_donor),
      mahfil_invite_preferred: Boolean(body.mahfil_invite_preferred),
      willing_to_mentor: Boolean(body.willing_to_mentor),
      notes_or_achievements: String(body.notes_or_achievements ?? body.notes ?? "").trim(),
      created_at: now,
      updated_at: now,
    };

    const nextList = [newItem, ...records];
    const saved = await patchMadrasaMetadata(
      auth.ctx.madrasaId,
      { alumni: nextList },
      hadLegacyRecords ? { deleteKeys: ["alumni_records"] } : undefined
    );
    if (!saved) {
      return mobileError("তথ্য সংরক্ষণ করা যায়নি।", 500, "SAVE_FAILED");
    }

    return mobileSuccess(newItem, "Created successfully", undefined, 201, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
