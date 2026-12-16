"use server";

import { writeGuard } from "@/lib/action-authorization";
import { createClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "@/app/actions/students";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import {
  ALUMNI_BULK_UPDATE_ALLOWED_FIELDS,
  AlumniMember,
  isValidAlumniGraduationType,
  isValidAlumniOccupationType,
  isValidAlumniPhone,
  readMergedAlumniRecords,
} from "@/lib/alumni";
import { revalidatePath } from "next/cache";

const INVALID_TENANT_ERROR = "প্রতিষ্ঠানের তথ্য যাচাই করা যায়নি।";
const ALLOWED_BULK_FIELD_SET = new Set<string>(ALUMNI_BULK_UPDATE_ALLOWED_FIELDS);

async function resolveVerifiedTenantId(authz: {
  madrasaId?: string | null;
}): Promise<string | null> {
  let tenantId = typeof authz.madrasaId === "string" ? authz.madrasaId.trim() : "";
  if (!tenantId) {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return null;
    tenantId = ((await getAuthMadrasaId(supabase, user)) || "").trim();
  }
  if (!tenantId || tenantId === "default_madrasa_id") {
    return null;
  }
  return tenantId;
}

function readAlumniList(
  meta: Record<string, any> | null | undefined,
  tenantId = ""
): { records: AlumniMember[]; hadLegacyRecords: boolean } {
  return readMergedAlumniRecords(meta, tenantId);
}

export async function getAlumniMembers(filters?: {
  graduation_type?: string;
  occupation_type?: string;
  search?: string;
  mahfil_invite_only?: boolean;
}): Promise<AlumniMember[]> {
  const __authz = await writeGuard("students");
  if (!__authz.allowed) return [];

  try {
    const tenantId = await resolveVerifiedTenantId(__authz);
    if (!tenantId) return [];

    const meta = await getMadrasaMetadata(tenantId);
    let list: AlumniMember[] = readAlumniList(meta, tenantId).records;

    if (filters?.graduation_type && filters.graduation_type !== "ALL") {
      list = list.filter((m) => m.graduation_type === filters.graduation_type);
    }

    if (filters?.occupation_type && filters.occupation_type !== "ALL") {
      list = list.filter((m) => m.current_occupation_type === filters.occupation_type);
    }

    if (filters?.mahfil_invite_only) {
      list = list.filter((m) => m.mahfil_invite_preferred);
    }

    if (filters?.search && filters.search.trim()) {
      const q = filters.search.toLowerCase().trim();
      list = list.filter(
        (m) =>
          (m.name_bn || "").toLowerCase().includes(q) ||
          (m.name_en && m.name_en.toLowerCase().includes(q)) ||
          (m.phone || "").includes(q) ||
          (m.email && m.email.toLowerCase().includes(q)) ||
          (m.designation_title || "").toLowerCase().includes(q) ||
          (m.institution_or_org || "").toLowerCase().includes(q) ||
          (m.district && m.district.toLowerCase().includes(q))
      );
    }

    return list.sort(
      (a, b) =>
        new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
    );
  } catch (err) {
    console.error("Error in getAlumniMembers:", err);
    return [];
  }
}

export async function getAlumniMemberById(id: string): Promise<AlumniMember | null> {
  const __authz = await writeGuard("students");
  if (!__authz.allowed) return null;

  try {
    const tenantId = await resolveVerifiedTenantId(__authz);
    if (!tenantId) return null;

    const cleanId = String(id || "").trim();
    if (!cleanId) return null;

    const meta = await getMadrasaMetadata(tenantId);
    const list: AlumniMember[] = readAlumniList(meta, tenantId).records;

    const found = list.find(
      (m) => m.id === cleanId && (!m.madrasa_id || m.madrasa_id === tenantId)
    );
    return found || null;
  } catch (err) {
    console.error("Error in getAlumniMemberById:", err);
    return null;
  }
}

export async function saveAlumniMember(
  data: Partial<AlumniMember> & {
    name_bn: string;
    phone: string;
    graduation_type: AlumniMember["graduation_type"];
  }
): Promise<{ success?: boolean; error?: string; id?: string; member?: AlumniMember }> {
  const __authz = await writeGuard("students");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const tenantId = await resolveVerifiedTenantId(__authz);
    if (!tenantId) return { error: INVALID_TENANT_ERROR };

    const cleanNameBn = String(data.name_bn || "").trim();
    const cleanPhone = String(data.phone || "").trim();
    if (!cleanNameBn || !cleanPhone) {
      return { error: "শিক্ষার্থীর পূর্ণ নাম (বাংলা) এবং মোবাইল নম্বর আবশ্যক।" };
    }
    if (!isValidAlumniPhone(cleanPhone)) {
      return { error: "সঠিক মোবাইল নম্বর প্রদান করুন।" };
    }

    const cleanAltPhone = String(data.alternative_phone || "").trim();
    if (cleanAltPhone && !isValidAlumniPhone(cleanAltPhone)) {
      return { error: "বিকল্প মোবাইল নম্বরটি সঠিক নয়।" };
    }

    if (!isValidAlumniGraduationType(data.graduation_type)) {
      return { error: "অবৈধ ফারেগীন বিভাগ নির্বাচন করা হয়েছে।" };
    }

    if (
      data.current_occupation_type !== undefined &&
      String(data.current_occupation_type).trim() !== "" &&
      !isValidAlumniOccupationType(data.current_occupation_type)
    ) {
      return { error: "অবৈধ পেশা/খেদমত নির্বাচন করা হয়েছে।" };
    }

    const meta = await getMadrasaMetadata(tenantId);
    const merged = readAlumniList(meta, tenantId);
    let list: AlumniMember[] = merged.records;

    const now = new Date().toISOString();
    let savedMember: AlumniMember;

    if (data.id) {
      // Update existing
      const index = list.findIndex((m) => m.id === data.id);
      if (index === -1) return { error: "ফারিগীন সদস্য পাওয়া যায়নি।" };

      const existing = list[index];
      savedMember = {
        ...existing,
        ...data,
        id: existing.id,
        madrasa_id: tenantId,
        name_bn: cleanNameBn,
        name_en: (data.name_en ?? existing.name_en ?? "").trim(),
        graduation_type: data.graduation_type,
        graduation_year_hijri: (
          data.graduation_year_hijri ??
          existing.graduation_year_hijri ??
          ""
        ).trim(),
        graduation_year_ce: (
          data.graduation_year_ce ??
          existing.graduation_year_ce ??
          ""
        ).trim(),
        phone: cleanPhone,
        alternative_phone: (
          data.alternative_phone ??
          existing.alternative_phone ??
          ""
        ).trim(),
        email: (data.email ?? existing.email ?? "").trim(),
        blood_group: (data.blood_group ?? existing.blood_group ?? "").trim(),
        present_address: (
          data.present_address ??
          existing.present_address ??
          ""
        ).trim(),
        permanent_address: (
          data.permanent_address ??
          existing.permanent_address ??
          ""
        ).trim(),
        district: (data.district ?? existing.district ?? "").trim(),
        current_occupation_type:
          data.current_occupation_type || existing.current_occupation_type || "OTHER",
        designation_title: (
          data.designation_title ??
          existing.designation_title ??
          ""
        ).trim(),
        institution_or_org: (
          data.institution_or_org ??
          existing.institution_or_org ??
          ""
        ).trim(),
        workplace_address: (
          data.workplace_address ??
          existing.workplace_address ??
          ""
        ).trim(),
        is_active_donor: Boolean(
          data.is_active_donor ?? existing.is_active_donor
        ),
        mahfil_invite_preferred: Boolean(
          data.mahfil_invite_preferred ?? existing.mahfil_invite_preferred
        ),
        willing_to_mentor: Boolean(
          data.willing_to_mentor ?? existing.willing_to_mentor
        ),
        notes_or_achievements: (
          data.notes_or_achievements ??
          existing.notes_or_achievements ??
          ""
        ).trim(),
        created_at: existing.created_at,
        updated_at: now,
      };
      list[index] = savedMember;
    } else {
      // Create new — no fabricated defaults for blood group, graduation years, designation, or opt-ins
      savedMember = {
        id: `alm_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        madrasa_id: tenantId,
        name_bn: cleanNameBn,
        name_en: (data.name_en || "").trim(),
        graduation_type: data.graduation_type,
        graduation_year_hijri: (data.graduation_year_hijri || "").trim(),
        graduation_year_ce: (data.graduation_year_ce || "").trim(),
        phone: cleanPhone,
        alternative_phone: cleanAltPhone,
        email: (data.email || "").trim(),
        blood_group: (data.blood_group || "").trim(),
        present_address: (data.present_address || "").trim(),
        permanent_address: (data.permanent_address || "").trim(),
        district: (data.district || "").trim(),
        current_occupation_type: data.current_occupation_type || "OTHER",
        designation_title: (data.designation_title || "").trim(),
        institution_or_org: (data.institution_or_org || "").trim(),
        workplace_address: (data.workplace_address || "").trim(),
        is_active_donor: Boolean(data.is_active_donor),
        mahfil_invite_preferred: Boolean(data.mahfil_invite_preferred),
        willing_to_mentor: Boolean(data.willing_to_mentor),
        notes_or_achievements: (data.notes_or_achievements || "").trim(),
        created_at: now,
        updated_at: now,
      };
      list = [savedMember, ...list];
    }

    meta.alumni = list;
    if (merged.hadLegacyRecords) {
      delete meta.alumni_records;
    }
    const saved = await saveMadrasaMetadata(
      tenantId,
      meta,
      merged.hadLegacyRecords ? { deleteKeys: ["alumni_records"] } : undefined
    );
    if (!saved) return { error: "তথ্য সংরক্ষণ করা যায়নি।" };

    revalidatePath("/dashboard/alumni");
    return { success: true, id: savedMember.id, member: savedMember };
  } catch (err: any) {
    console.error("Error saving alumni member:", err);
    return { error: err?.message || "সার্ভার এরর।" };
  }
}

export async function deleteAlumniMember(
  id: string
): Promise<{ success?: boolean; error?: string }> {
  const __authz = await writeGuard("students");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const tenantId = await resolveVerifiedTenantId(__authz);
    if (!tenantId) return { error: INVALID_TENANT_ERROR };

    const meta = await getMadrasaMetadata(tenantId);
    const merged = readAlumniList(meta, tenantId);
    const list: AlumniMember[] = merged.records;
    const nextList = list.filter((m) => m.id !== id);
    if (nextList.length === list.length) {
      return { error: "ফারিগীন সদস্য পাওয়া যায়নি।" };
    }

    meta.alumni = nextList;
    if (merged.hadLegacyRecords) {
      delete meta.alumni_records;
    }
    const saved = await saveMadrasaMetadata(
      tenantId,
      meta,
      merged.hadLegacyRecords ? { deleteKeys: ["alumni_records"] } : undefined
    );
    if (!saved) return { error: "মুছে ফেলা সম্ভব হয়নি।" };

    revalidatePath("/dashboard/alumni");
    return { success: true };
  } catch (err: any) {
    return { error: err?.message || "মুছে ফেলা সম্ভব হয়নি।" };
  }
}

export async function toggleArchiveAlumniMember(
  id: string,
  isArchived: boolean
): Promise<{ success?: boolean; error?: string }> {
  const __authz = await writeGuard("students");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const tenantId = await resolveVerifiedTenantId(__authz);
    if (!tenantId) return { error: INVALID_TENANT_ERROR };

    const meta = await getMadrasaMetadata(tenantId);
    const merged = readAlumniList(meta, tenantId);
    const list: AlumniMember[] = merged.records;

    const index = list.findIndex((m) => m.id === id);
    if (index === -1) return { error: "সদস্য পাওয়া যায়নি।" };

    list[index] = {
      ...list[index],
      is_archived: Boolean(isArchived),
      updated_at: new Date().toISOString(),
    };

    meta.alumni = list;
    if (merged.hadLegacyRecords) {
      delete meta.alumni_records;
    }
    const saved = await saveMadrasaMetadata(
      tenantId,
      meta,
      merged.hadLegacyRecords ? { deleteKeys: ["alumni_records"] } : undefined
    );
    if (!saved) return { error: "আর্কাইভ স্ট্যাটাস পরিবর্তন ব্যর্থ হয়েছে।" };

    revalidatePath("/dashboard/alumni");
    return { success: true };
  } catch (err: any) {
    return { error: err?.message || "আর্কাইভ স্ট্যাটাস পরিবর্তন ব্যর্থ হয়েছে।" };
  }
}

export async function bulkUpdateAlumni(
  ids: string[],
  updates: Partial<AlumniMember>
): Promise<{ success?: boolean; count?: number; failedCount?: number; error?: string }> {
  const __authz = await writeGuard("students");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const tenantId = await resolveVerifiedTenantId(__authz);
    if (!tenantId) return { error: INVALID_TENANT_ERROR };

    const uniqueIds = Array.from(new Set((ids || []).filter(Boolean)));
    if (uniqueIds.length === 0) {
      return { error: "কোনো সদস্য নির্বাচন করা হয়নি।" };
    }

    if (!updates || typeof updates !== "object") {
      return { error: "বাল্ক আপডেটের তথ্য সঠিক নয়।" };
    }

    const inputEntries = Object.entries(updates).filter(([, value]) => value !== undefined);
    const disallowedKeys = inputEntries
      .map(([key]) => key)
      .filter((key) => !ALLOWED_BULK_FIELD_SET.has(key));
    if (disallowedKeys.length > 0) {
      return {
        error: `বাল্ক আপডেটে এই ফিল্ড পরিবর্তন অনুমোদিত নয়: ${disallowedKeys.join(", ")}`,
      };
    }

    const safeUpdates: Partial<
      Pick<
        AlumniMember,
        "is_archived" | "mahfil_invite_preferred" | "is_active_donor" | "willing_to_mentor"
      >
    > = {};
    for (const [key, value] of inputEntries) {
      if (key === "is_archived") safeUpdates.is_archived = Boolean(value);
      else if (key === "mahfil_invite_preferred") safeUpdates.mahfil_invite_preferred = Boolean(value);
      else if (key === "is_active_donor") safeUpdates.is_active_donor = Boolean(value);
      else if (key === "willing_to_mentor") safeUpdates.willing_to_mentor = Boolean(value);
    }

    if (Object.keys(safeUpdates).length === 0) {
      return { error: "বাল্ক আপডেটের জন্য অন্তত একটি অনুমোদিত ফিল্ড দিন।" };
    }

    const meta = await getMadrasaMetadata(tenantId);
    const merged = readAlumniList(meta, tenantId);
    const list: AlumniMember[] = merged.records;
    const idSet = new Set(uniqueIds);

    const now = new Date().toISOString();
    let updatedCount = 0;

    const nextList = list.map((m) => {
      if (idSet.has(m.id)) {
        updatedCount++;
        return {
          ...m,
          ...safeUpdates,
          madrasa_id: tenantId,
          updated_at: now,
        };
      }
      return m;
    });

    const failedCount = uniqueIds.length - updatedCount;
    if (updatedCount === 0) {
      return {
        error: "নির্বাচিত কোনো সদস্য পাওয়া যায়নি।",
        count: 0,
        failedCount,
      };
    }

    meta.alumni = nextList;
    if (merged.hadLegacyRecords) {
      delete meta.alumni_records;
    }
    const saved = await saveMadrasaMetadata(
      tenantId,
      meta,
      merged.hadLegacyRecords ? { deleteKeys: ["alumni_records"] } : undefined
    );
    if (!saved) {
      return {
        error: "বাল্ক আপডেট সংরক্ষণ করা যায়নি।",
        count: 0,
        failedCount: uniqueIds.length,
      };
    }

    revalidatePath("/dashboard/alumni");
    return { success: true, count: updatedCount, failedCount };
  } catch (err: any) {
    return { error: err?.message || "বাল্ক আপডেট ব্যর্থ হয়েছে।" };
  }
}
