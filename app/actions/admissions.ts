"use server";

import { headers } from "next/headers";
import { toDhakaDateString } from "@/lib/date-utils";
import { writeGuard } from "@/lib/action-authorization";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { fromIncludingDeleted } from "@/lib/soft-delete";
import {
  getAuthMadrasaId,
  getNextClassRoll,
  checkRollAvailability,
} from "@/app/actions/students";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import {
  AdmissionApplication,
  PublicAdmissionStatus,
  generateApplicationNumber,
  generateExamRollNumber,
  DEFAULT_EXAM_INSTRUCTIONS,
  normalizePhoneNumber,
} from "@/lib/admissions";
import { resolveMadrasaForAdmission } from "@/lib/madrasa-resolver";
import { resolveSubdomainTenantPrecedence } from "@/lib/subdomain";
import { getRequestSubdomainContext } from "@/lib/subdomain-server";
import { generateNextUniqueStudentId, isUuid } from "@/lib/student-utils";
import { getMadrasaPrefixById } from "@/lib/madrasa-prefix-server";
import { revalidatePath } from "next/cache";

const ADMISSION_RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const ADMISSION_MAX_PER_PHONE = 5;
const ADMISSION_MAX_PER_IP = 15;
const admissionPhoneHits = new Map<string, number[]>();
const admissionIpHits = new Map<string, number[]>();

function recordAndCheckRateLimit(
  bucket: Map<string, number[]>,
  key: string,
  limit: number,
  nowMs: number,
): boolean {
  if (bucket.size > 5000) {
    for (const [k, ts] of bucket.entries()) {
      const fresh = ts.filter((t) => nowMs - t < ADMISSION_RATE_WINDOW_MS);
      if (fresh.length === 0) bucket.delete(k);
      else bucket.set(k, fresh);
    }
  }
  const existing = (bucket.get(key) || []).filter(
    (t) => nowMs - t < ADMISSION_RATE_WINDOW_MS,
  );
  if (existing.length >= limit) {
    bucket.set(key, existing);
    return false;
  }
  existing.push(nowMs);
  bucket.set(key, existing);
  return true;
}

async function resolveClientIp(): Promise<string> {
  try {
    const hdrs = await headers();
    const xff = hdrs.get("x-forwarded-for");
    if (xff) {
      const first = xff.split(",")[0]?.trim();
      if (first) return first;
    }
    const realIp = hdrs.get("x-real-ip")?.trim();
    if (realIp) return realIp;
  } catch {
    // Non-request context (e.g., unit tests)
  }
  return "";
}

function isValidIsoDateString(raw: string): boolean {
  const trimmed = String(raw || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split("-").map((n) => parseInt(n, 10));
  if (!y || !m || !d || y < 1950 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() + 1 !== m ||
    dt.getUTCDate() !== d
  ) {
    return false;
  }
  const todayStr = toDhakaDateString();
  return trimmed <= todayStr;
}

function resolveAdmissionYearFromMeta(meta: any): number {
  const sessions = Array.isArray(meta?.sessions) ? meta.sessions : [];
  const current = sessions.find((s: any) => s?.is_current) || sessions[0];
  const candidateStr = String(
    current?.academic_year || current?.start_date || current?.name || "",
  )
    .replace(/[০-৯]/g, (d) => String("০১২৩৪৫৬৭৮৯".indexOf(d)));
  const yearMatch = candidateStr.match(/\b(20\d{2})\b/);
  if (yearMatch) {
    const parsed = parseInt(yearMatch[1], 10);
    if (Number.isFinite(parsed) && parsed >= 2000 && parsed <= 2100) {
      return parsed;
    }
  }
  const dhakaYear = parseInt(toDhakaDateString().slice(0, 4), 10);
  return Number.isFinite(dhakaYear) ? dhakaYear : new Date().getFullYear();
}

function computeNextAdmissionSequence(
  currentList: AdmissionApplication[],
  persistedCounter: unknown,
): number {
  let maxSeq =
    typeof persistedCounter === "number" &&
    Number.isFinite(persistedCounter) &&
    persistedCounter >= 0
      ? Math.trunc(persistedCounter)
      : 0;

  for (const item of currentList) {
    const appNo = String(item?.application_no || "");
    const appMatch = appNo.match(/(\d+)$/);
    if (appMatch) {
      const n = parseInt(appMatch[1], 10);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
    const rollNo = String(item?.roll_number || "");
    const rollMatch = rollNo.match(/^ET-(\d+)$/i);
    if (rollMatch) {
      const n = parseInt(rollMatch[1], 10) - 1000;
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }

  return maxSeq + 1;
}

function toPublicAdmissionStatus(
  item: AdmissionApplication,
): PublicAdmissionStatus {
  return {
    id: item.id,
    madrasa_id: item.madrasa_id,
    application_no: item.application_no,
    roll_number: item.roll_number,
    session_name: item.session_name,
    applicant_name_bn: item.applicant_name_bn,
    target_class_name: item.target_class_name,
    assigned_class_name: item.assigned_class_name,
    assigned_permanent_roll: item.assigned_permanent_roll,
    status: item.status,
    exam_schedule: item.exam_schedule,
    test_evaluation: item.test_evaluation
      ? {
          total_marks: item.test_evaluation.total_marks,
          total_max_marks: item.test_evaluation.total_max_marks,
          merit_position: item.test_evaluation.merit_position,
          is_passed: item.test_evaluation.is_passed,
        }
      : undefined,
  };
}

/**
 * Public action: Resolve madrasa profile for admission page (?madrasa=xxx).
 * Uses `allowFallback: false` so generic public visits never preselect a default/logged-in tenant.
 */
export async function getMadrasaAdmissionProfile(identifier?: string | null) {
  return await resolveMadrasaForAdmission(identifier, { allowFallback: false });
}

/**
 * Fetch all admission applications with optional filters (authenticated staff only, strictly own tenant)
 */
export async function getAdmissionApplications(filters?: {
  class_id?: string;
  status?: string;
  search?: string;
  session?: string;
  includeArchived?: boolean;
}) {
  try {
    const __authz = await writeGuard("admissions");
    if (!__authz.allowed) return [];

    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return [];

    const meta = await getMadrasaMetadata(madrasaId);
    let list: AdmissionApplication[] = Array.isArray(meta.admissions)
      ? [...meta.admissions]
      : [];

    list = list.map((item) => ({
      ...item,
      photo_url:
        item.photo_url &&
        (item.photo_url.includes("photo-1544717305-2782549b5136") ||
          item.photo_url.includes("photo-1534528741775-53994a69daeb") ||
          item.photo_url.includes("images.unsplash.com"))
          ? ""
          : item.photo_url,
    }));

    if (!filters?.includeArchived) {
      list = list.filter((item) => !item.is_archived);
    }

    if (filters?.class_id && filters.class_id !== "all") {
      list = list.filter((item) => item.target_class_id === filters.class_id);
    }

    if (filters?.status && filters.status !== "all") {
      list = list.filter((item) => item.status === filters.status);
    }

    if (filters?.search && filters.search.trim()) {
      const q = filters.search.toLowerCase().trim();
      list = list.filter(
        (item) =>
          item.applicant_name_bn.toLowerCase().includes(q) ||
          item.applicant_name_en.toLowerCase().includes(q) ||
          item.application_no.toLowerCase().includes(q) ||
          item.roll_number.toLowerCase().includes(q) ||
          item.guardian_phone.includes(q) ||
          item.father_name.toLowerCase().includes(q)
      );
    }

    return list.sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
  } catch (err) {
    console.error("Error in getAdmissionApplications:", err);
    return [];
  }
}

/**
 * Get single admission by ID or Application Number (authenticated admissions staff, own tenant only).
 * Never falls back to default madrasa, never scans other madrasas, never matches by roll number.
 */
export async function getAdmissionById(identifier: string) {
  try {
    const cleanId = String(identifier || "").trim();
    if (!cleanId) return null;

    const __authz = await writeGuard("admissions");
    if (!__authz.allowed) return null;

    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return null;

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return null;

    const meta = await getMadrasaMetadata(madrasaId);
    const list: AdmissionApplication[] = Array.isArray(meta.admissions)
      ? meta.admissions
      : [];

    const found = list.find(
      (item) => item.id === cleanId || item.application_no === cleanId
    );

    return found || null;
  } catch (err) {
    console.error("Error fetching admission by ID:", err);
    return null;
  }
}

export interface AdmissionSearchResult {
  applications: PublicAdmissionStatus[];
  foundInOtherMadrasa?: boolean;
  otherMadrasaName?: string;
  searchedMadrasaName?: string;
}

/**
 * Public search for applicant status: requires BOTH exact application_no AND normalized guardian_phone
 * within the selected madrasa, and returns minimal status fields only (no full PII, no cross-tenant scan).
 */
export async function searchAdmissionPublic(
  applicationNo: string,
  targetMadrasaId?: string,
  guardianPhone?: string,
): Promise<AdmissionSearchResult> {
  try {
    const subdomainCtx = await getRequestSubdomainContext();
    const precedence = resolveSubdomainTenantPrecedence(
      subdomainCtx.tenant?.madrasaId ?? null,
      targetMadrasaId ?? null
    );
    const madrasaId = precedence.effectiveIdentifier || undefined;

    if (!madrasaId) {
      return { applications: [] };
    }

    const normalizedAppNo = String(applicationNo || "").trim().toLowerCase();
    const normalizedPhone = normalizePhoneNumber(String(guardianPhone || "").trim());
    if (!normalizedAppNo || normalizedPhone.length < 6) {
      return { applications: [] };
    }

    const meta = await getMadrasaMetadata(madrasaId);
    const list: AdmissionApplication[] = Array.isArray(meta.admissions)
      ? meta.admissions
      : [];

    const matches = list
      .filter((item) => {
        if (!item || item.is_archived) return false;
        const itemAppNo = String(item.application_no || "").trim().toLowerCase();
        const itemPhone = normalizePhoneNumber(String(item.guardian_phone || ""));
        return itemAppNo === normalizedAppNo && itemPhone === normalizedPhone;
      })
      .map(toPublicAdmissionStatus);

    return {
      applications: matches,
      searchedMadrasaName: meta.name || "",
    };
  } catch (err) {
    console.error("Error in searchAdmissionPublic:", err);
    return { applications: [] };
  }
}

/**
 * Submit online admission (Public & Dashboard)
 */
export async function submitAdmissionApplication(formData: {
  applicant_name_bn: string;
  applicant_name_en?: string;
  date_of_birth: string;
  gender: "MALE" | "FEMALE";
  blood_group?: string;
  birth_reg_no?: string;
  photo_url?: string;
  father_name: string;
  father_occupation?: string;
  mother_name?: string;
  guardian_name: string;
  guardian_relation: string;
  guardian_phone: string;
  emergency_phone?: string;
  email?: string;
  present_address: string;
  permanent_address?: string;
  target_class_id: string;
  target_class_name: string;
  residential_status: "আবাসিক" | "অনাবাসিক" | "ডে-কেয়ার";
  previous_institution?: string;
  previous_class_or_para?: string;
  department_category?: "hifz" | "kitab" | "general";
  hifz_para_memorized?: string;
  hifz_tajweed_quality?: string;
  kitab_previous_kitab?: string;
  kitab_previous_grade?: string;
  session_name?: string;
  academic_year?: string;
  status?: "PENDING" | "ADMIT_ISSUED";
  exam_date?: string;
  exam_time?: string;
  venue?: string;
  room_no?: string;
  madrasa_id?: string;
}) {
  try {
    const [supabase, adminClient, subdomainCtx, clientIp] = await Promise.all([
      createClient(),
      createAdminClient(),
      getRequestSubdomainContext(),
      resolveClientIp(),
    ]);
    const user = await getAuthUser(supabase);

    const precedence = resolveSubdomainTenantPrecedence(
      subdomainCtx.tenant?.madrasaId ?? null,
      formData.madrasa_id || null
    );
    let safeMadrasaId: string | null = precedence.effectiveIdentifier;

    if (!safeMadrasaId && user) {
      safeMadrasaId = await getAuthMadrasaId(supabase, user);
    }

    if (!safeMadrasaId) {
      return { error: "অনুগ্রহ করে প্রথমে মাদরাসা নির্বাচন করুন।" };
    }

    const finalMadrasaId = safeMadrasaId;

    // Batch 29B (Spec §4.3): Online admission submission is closed while madrasa is
    // read_only or blocked/suspended (public site stays visible; donations stay open).
    // Strictly fail-open on transient lookup failures.
    try {
      const [{ checkMadrasaPlatformAccess }, { getEffectiveSubscriptionForMadrasa }, subLib] =
        await Promise.all([
          import("@/lib/platform-admin-server"),
          import("@/lib/subscription-server"),
          import("@/lib/subscription"),
        ]);
      const [platAccess, subEff] = await Promise.all([
        checkMadrasaPlatformAccess(finalMadrasaId, adminClient),
        getEffectiveSubscriptionForMadrasa(finalMadrasaId, adminClient),
      ]);
      if (!platAccess.allowed || subEff.access === "read_only" || subEff.access === "blocked") {
        return { error: subLib.formatPublicAdmissionClosedMessageBn() };
      }
    } catch {
      // Fail-open
    }

    // 1. Server-side required field validation
    const applicantNameBn = String(formData.applicant_name_bn || "").trim();
    if (applicantNameBn.length < 2) {
      return { error: "শিক্ষার্থীর সঠিক নাম (ন্যূনতম ২ অক্ষর) আবশ্যক।" };
    }
    const guardianPhoneRaw = String(formData.guardian_phone || "").trim();
    const normalizedPhone = normalizePhoneNumber(guardianPhoneRaw);
    if (!/^\d{8,15}$/.test(normalizedPhone)) {
      return { error: "অভিভাবকের বৈধ মোবাইল নম্বর (৮-১৫ অঙ্ক) আবশ্যক।" };
    }
    const dob = String(formData.date_of_birth || "").trim();
    if (!isValidIsoDateString(dob)) {
      return { error: "সঠিক জন্ম তারিখ (YYYY-MM-DD ফরম্যাটে) প্রদান করুন।" };
    }
    const targetClassId = String(formData.target_class_id || "").trim();
    if (!targetClassId) {
      return { error: "আবেদনকৃত জামাত/শ্রেণি নির্বাচন আবশ্যক।" };
    }

    // 2. Verify target class exists in this tenant's classes table
    const { data: targetClassRow, error: classErr } = await adminClient
      .from("classes")
      .select("id, name")
      .eq("id", targetClassId)
      .eq("madrasa_id", finalMadrasaId)
      .maybeSingle();

    if (classErr || !targetClassRow) {
      return { error: "নির্বাচিত জামাত/শ্রেণি এই মাদরাসায় খুঁজে পাওয়া যায়নি।" };
    }

    // 3. Rate limiting (per IP + per normalized phone within 15-minute window)
    const nowMs = Date.now();
    if (
      clientIp &&
      !recordAndCheckRateLimit(
        admissionIpHits,
        `${finalMadrasaId}:${clientIp}`,
        ADMISSION_MAX_PER_IP,
        nowMs,
      )
    ) {
      return {
        error:
          "অতিরিক্ত আবেদন প্রচেষ্টা শনাক্ত হয়েছে। অনুগ্রহ করে ১৫ মিনিট পর আবার চেষ্টা করুন।",
      };
    }

    const meta = await getMadrasaMetadata(finalMadrasaId);
    const currentList: AdmissionApplication[] = Array.isArray(meta.admissions)
      ? [...meta.admissions]
      : [];

    // Persisted cross-instance phone rate limit + in-memory phone rate limit
    const recentPersistedByPhone = currentList.filter((item) => {
      if (!item || normalizePhoneNumber(item.guardian_phone || "") !== normalizedPhone) {
        return false;
      }
      const createdMs = Date.parse(item.created_at || "");
      return Number.isFinite(createdMs) && nowMs - createdMs < ADMISSION_RATE_WINDOW_MS;
    }).length;

    const withinMemPhoneLimit = recordAndCheckRateLimit(
      admissionPhoneHits,
      `${finalMadrasaId}:${normalizedPhone}`,
      ADMISSION_MAX_PER_PHONE,
      nowMs,
    );
    if (!withinMemPhoneLimit || recentPersistedByPhone >= ADMISSION_MAX_PER_PHONE) {
      return {
        error:
          "এই মোবাইল নম্বর থেকে স্বল্প সময়ে অনেকগুলো আবেদন জমা পড়েছে। অনুগ্রহ করে ১৫ মিনিট পর চেষ্টা করুন।",
      };
    }

    // 4. Duplicate check: same normalized phone + applicant name + target class with active/non-rejected app
    const normApplicantName = applicantNameBn.replace(/\s+/g, " ").toLowerCase();
    const duplicate = currentList.find((item) => {
      if (!item || item.is_archived || item.status === "REJECTED") return false;
      const samePhone = normalizePhoneNumber(item.guardian_phone || "") === normalizedPhone;
      const sameName =
        String(item.applicant_name_bn || "")
          .trim()
          .replace(/\s+/g, " ")
          .toLowerCase() === normApplicantName;
      const sameClass = String(item.target_class_id || "").trim() === targetClassId;
      return samePhone && sameName && sameClass;
    });

    if (duplicate) {
      return {
        error: `এই শিক্ষার্থী ও অভিভাবকের মোবাইল নম্বর দিয়ে এই জামাতে ইতিমধ্যে একটি সক্রিয় আবেদন (${duplicate.application_no}) রয়েছে।`,
      };
    }

    // 5. Persisted monotonic sequence & session/Dhaka year (never length + 1)
    const seq = computeNextAdmissionSequence(
      currentList,
      (meta as any).admission_seq_counter,
    );
    const year = resolveAdmissionYearFromMeta(meta);
    const application_no = generateApplicationNumber(seq, year);
    const roll_number = generateExamRollNumber(seq);
    const now = new Date().toISOString();

    const currentSession = (Array.isArray(meta.sessions) ? meta.sessions : []).find(
      (s: any) => s?.is_current,
    );
    const resolvedSessionName =
      String(formData.session_name || "").trim() ||
      currentSession?.name ||
      `${year}`;
    const resolvedAcademicYear =
      String(formData.academic_year || "").trim() ||
      currentSession?.academic_year ||
      `${year}`;

    // 6. Server-authoritative status & stripped untrusted fields
    // ALWAYS force PENDING; never honor client-supplied status/exam_schedule/confirmed/marks fields
    const newApplication: AdmissionApplication = {
      id: `adm_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      madrasa_id: finalMadrasaId,
      application_no,
      roll_number,
      session_name: resolvedSessionName,
      academic_year: resolvedAcademicYear,
      applicant_name_bn: applicantNameBn,
      applicant_name_en: formData.applicant_name_en?.trim() || applicantNameBn,
      date_of_birth: dob,
      gender: formData.gender === "FEMALE" ? "FEMALE" : "MALE",
      blood_group: String(formData.blood_group || "").trim(),
      birth_reg_no: String(formData.birth_reg_no || "").trim(),
      photo_url: String(formData.photo_url || "").trim(),
      father_name: String(formData.father_name || "").trim(),
      father_occupation: String(formData.father_occupation || "").trim(),
      mother_name: String(formData.mother_name || "").trim(),
      guardian_name:
        String(formData.guardian_name || "").trim() ||
        String(formData.father_name || "").trim(),
      guardian_relation: String(formData.guardian_relation || "").trim() || "পিতা",
      guardian_phone: guardianPhoneRaw,
      emergency_phone: String(formData.emergency_phone || "").trim(),
      email: String(formData.email || "").trim(),
      present_address: String(formData.present_address || "").trim(),
      permanent_address:
        String(formData.permanent_address || "").trim() ||
        String(formData.present_address || "").trim(),
      target_class_id: targetClassRow.id,
      target_class_name: targetClassRow.name,
      residential_status:
        formData.residential_status === "অনাবাসিক" ||
        formData.residential_status === "ডে-কেয়ার"
          ? formData.residential_status
          : "আবাসিক",
      previous_institution: String(formData.previous_institution || "").trim(),
      previous_class_or_para: String(formData.previous_class_or_para || "").trim(),
      department_category:
        formData.department_category === "hifz" ||
        formData.department_category === "kitab"
          ? formData.department_category
          : "general",
      hifz_para_memorized: String(formData.hifz_para_memorized || "").trim(),
      hifz_tajweed_quality: String(formData.hifz_tajweed_quality || "").trim(),
      kitab_previous_kitab: String(formData.kitab_previous_kitab || "").trim(),
      kitab_previous_grade: String(formData.kitab_previous_grade || "").trim(),
      status: "PENDING",
      created_at: now,
      updated_at: now,
    };

    meta.admissions = [newApplication, ...currentList];
    (meta as any).admission_seq_counter = seq;
    const saved = await saveMadrasaMetadata(finalMadrasaId, meta);

    if (!saved) {
      return { error: "তথ্য সংরক্ষণ করা যায়নি, পুনরায় চেষ্টা করুন।" };
    }

    revalidatePath("/dashboard/admissions");
    revalidatePath("/admission");

    return {
      success: true,
      application: newApplication,
      application_no,
      roll_number,
    };
  } catch (err: any) {
    console.error("Error creating admission:", err);
    return { error: err.message || "ভর্তি ফরম প্রক্রিয়াকরণে সমস্যা হয়েছে।" };
  }
}

/**
 * Approve application and issue Admit Card with customized exam schedule
 */
export async function approveAdmissionSchedule(
  id: string,
  schedule: {
    exam_date: string;
    exam_time: string;
    venue: string;
    room_no: string;
    instructions?: string[];
  }
) {
  const __authz = await writeGuard("admissions");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const cleanId = String(id || "").trim();
    if (!cleanId) return { error: "আবেদনের আইডি আবশ্যক।" };

    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা সনাক্ত করা যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    const list: AdmissionApplication[] = Array.isArray(meta.admissions)
      ? [...meta.admissions]
      : [];

    const idx = list.findIndex((x) => x.id === cleanId);
    if (idx === -1) {
      return { error: "আবেদন খুঁজে পাওয়া যায়নি।" };
    }
    if (list[idx].status === "CONFIRMED" || list[idx].status === "REJECTED") {
      return { error: "নিশ্চিতকৃত বা বাতিল আবেদনের প্রবেশপত্র পরিবর্তন করা যাবে না।" };
    }

    list[idx] = {
      ...list[idx],
      status: "ADMIT_ISSUED",
      exam_schedule: {
        exam_date: String(schedule?.exam_date || "").trim() || toDhakaDateString(),
        exam_time: String(schedule?.exam_time || "").trim() || "সকাল ০৯:৩০ ঘটিকা",
        venue: String(schedule?.venue || "").trim() || "মাদরাসা কেন্দ্রীয় ক্যাম্পাস ও অডিটোরিয়াম",
        room_no: String(schedule?.room_no || "").trim() || "১০১ (একাডেমিক ভবন)",
        reporting_time: "পরীক্ষা শুরুর ৩০ মিনিট পূর্বে",
        instructions:
          Array.isArray(schedule?.instructions) && schedule.instructions.length > 0
            ? schedule.instructions
            : DEFAULT_EXAM_INSTRUCTIONS,
      },
      updated_at: new Date().toISOString(),
    };

    meta.admissions = list;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "প্রবেশপত্রের তথ্য সংরক্ষণ করা যায়নি। পুনরায় চেষ্টা করুন।" };
    }

    revalidatePath("/dashboard/admissions");
    revalidatePath("/admission");
    revalidatePath(`/admission/card/${cleanId}`);

    return { success: true, application: list[idx] };
  } catch (err: any) {
    return { error: err.message || "প্রবেশপত্র অনুমোদনে ত্রুটি হয়েছে।" };
  }
}

const ADMISSION_UPDATE_ALLOWLIST = new Set<keyof AdmissionApplication>([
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
  "target_class_name",
  "residential_status",
  "previous_institution",
  "previous_class_or_para",
  "department_category",
  "hifz_para_memorized",
  "hifz_tajweed_quality",
  "kitab_previous_kitab",
  "kitab_previous_grade",
  "session_name",
  "academic_year",
]);

/**
 * Update application info (strict allowlist; never modifies id, madrasa_id, application_no, status, confirmed_student_id, etc.)
 */
export async function updateAdmissionApplication(
  id: string,
  updates: Partial<AdmissionApplication>,
) {
  const __authz = await writeGuard("admissions");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const cleanId = String(id || "").trim();
    if (!cleanId) return { error: "আবেদনের আইডি আবশ্যক।" };

    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা সনাক্ত করা যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    const list: AdmissionApplication[] = Array.isArray(meta.admissions)
      ? [...meta.admissions]
      : [];

    const idx = list.findIndex((item) => item.id === cleanId);
    if (idx === -1) {
      return { error: "আবেদন খুঁজে পাওয়া যায়নি।" };
    }

    const sanitizedPatch: Partial<AdmissionApplication> = {};
    for (const [key, value] of Object.entries(updates || {})) {
      if (ADMISSION_UPDATE_ALLOWLIST.has(key as keyof AdmissionApplication) && value !== undefined) {
        (sanitizedPatch as any)[key] = value;
      }
    }

    if (sanitizedPatch.target_class_id) {
      const adminClient = await createAdminClient();
      const { data: clsRow } = await adminClient
        .from("classes")
        .select("id, name")
        .eq("id", String(sanitizedPatch.target_class_id).trim())
        .eq("madrasa_id", madrasaId)
        .maybeSingle();
      if (!clsRow) {
        return { error: "নির্বাচিত জামাত/শ্রেণি এই মাদরাসায় খুঁজে পাওয়া যায়নি।" };
      }
      sanitizedPatch.target_class_id = clsRow.id;
      sanitizedPatch.target_class_name = clsRow.name;
    }

    if (sanitizedPatch.date_of_birth && !isValidIsoDateString(String(sanitizedPatch.date_of_birth))) {
      return { error: "সঠিক জন্ম তারিখ (YYYY-MM-DD ফরম্যাটে) প্রদান করুন।" };
    }

    list[idx] = {
      ...list[idx],
      ...sanitizedPatch,
      updated_at: new Date().toISOString(),
    };

    meta.admissions = list;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "আবেদনের তথ্য সংরক্ষণ করা যায়নি। পুনরায় চেষ্টা করুন।" };
    }

    revalidatePath("/dashboard/admissions");
    revalidatePath("/admission");
    return { success: true, application: list[idx] };
  } catch (err: any) {
    return { error: err.message };
  }
}

/**
 * Submit / Update Entry Test Evaluation
 * Validates finite bounds (0 <= obtained <= max), server-side pass cutoff, and blocks mutating CONFIRMED records.
 */
export async function evaluateAdmissionTest(
  id: string,
  evaluation: {
    subjects?: Array<{
      id: string;
      name: string;
      max_marks: number;
      obtained_marks: number;
    }>;
    written_marks?: number;
    oral_marks?: number;
    quran_tilawat_marks?: number;
    total_marks?: number;
    total_max_marks?: number;
    pass_cutoff?: number;
    evaluated_by?: string;
    evaluator_designation?: string;
    remarks?: string;
  }
) {
  const __authz = await writeGuard("admissions");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const cleanId = String(id || "").trim();
    if (!cleanId) return { error: "আবেদনের আইডি আবশ্যক।" };

    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা সনাক্ত করা যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    const list: AdmissionApplication[] = Array.isArray(meta.admissions)
      ? [...meta.admissions]
      : [];

    const idx = list.findIndex((item) => item.id === cleanId);
    if (idx === -1) {
      return { error: "আবেদন খুঁজে পাওয়া যায়নি।" };
    }
    if (list[idx].status === "CONFIRMED") {
      return { error: "ভর্তি নিশ্চিতকৃত (CONFIRMED) আবেদনের পরীক্ষার নম্বর পরিবর্তন করা যাবে না।" };
    }

    let total = 0;
    let totalMax = 100;
    let written = 0;
    let oral = 0;
    let quran = 0;

    if (Array.isArray(evaluation.subjects) && evaluation.subjects.length > 0) {
      for (const s of evaluation.subjects) {
        const maxM = Number(s?.max_marks);
        const obtM = Number(s?.obtained_marks);
        if (!Number.isFinite(maxM) || maxM <= 0) {
          return { error: `"${s?.name || "বিষয়"}"-এর পূর্ণমান শূন্যের বেশি বৈধ সংখ্যা হতে হবে।` };
        }
        if (!Number.isFinite(obtM) || obtM < 0 || obtM > maxM) {
          return {
            error: `"${s?.name || "বিষয়"}"-এর প্রাপ্ত নম্বর ০ থেকে ${maxM}-এর মধ্যে হতে হবে।`,
          };
        }
        total += obtM;
        totalMax += maxM;
      }
      totalMax = evaluation.subjects.reduce((sum, s) => sum + Number(s.max_marks), 0);

      const wSub = evaluation.subjects.find((s) => s.name.includes("লিখিত"));
      const oSub = evaluation.subjects.find((s) => s.name.includes("মৌখিক"));
      const qSub = evaluation.subjects.find(
        (s) =>
          s.name.includes("তিলাওয়াত") ||
          s.name.includes("হিফজ") ||
          s.name.includes("কুরআন"),
      );
      if (wSub) written = Number(wSub.obtained_marks);
      if (oSub) oral = Number(oSub.obtained_marks);
      if (qSub) quran = Number(qSub.obtained_marks);
    } else {
      written = Number(evaluation.written_marks ?? 0);
      oral = Number(evaluation.oral_marks ?? 0);
      quran = Number(evaluation.quran_tilawat_marks ?? 0);
      totalMax =
        evaluation.total_max_marks !== undefined
          ? Number(evaluation.total_max_marks)
          : 100;

      if (
        !Number.isFinite(written) ||
        written < 0 ||
        !Number.isFinite(oral) ||
        oral < 0 ||
        !Number.isFinite(quran) ||
        quran < 0 ||
        !Number.isFinite(totalMax) ||
        totalMax <= 0
      ) {
        return { error: "পরীক্ষার নম্বর ০ বা ধনাত্মক বৈধ সংখ্যা হতে হবে।" };
      }
      total = written + oral + quran;
      if (total > totalMax) {
        return {
          error: `মোট প্রাপ্ত নম্বর (${total}) পূর্ণমান (${totalMax})-এর বেশি হতে পারবে না।`,
        };
      }
    }

    const percentage = totalMax > 0 ? Math.round((total / totalMax) * 100) : 0;
    // Server-side pass cutoff: use tenant configured percentage (default 40%), ignore arbitrary client pass_cutoff
    const tenantPassPercentRaw = Number((meta as any)?.admission_pass_cutoff_percent);
    const passPercent =
      Number.isFinite(tenantPassPercentRaw) &&
      tenantPassPercentRaw >= 1 &&
      tenantPassPercentRaw <= 100
        ? tenantPassPercentRaw
        : 40;
    const cutoff = Math.round((totalMax * passPercent) / 100);
    const is_passed = total >= cutoff;

    const testEval = {
      subjects: evaluation.subjects,
      written_marks: written,
      oral_marks: oral,
      quran_tilawat_marks: quran,
      total_marks: total,
      total_max_marks: totalMax,
      pass_marks: cutoff,
      percentage,
      is_passed,
      evaluated_by: evaluation.evaluated_by || "পরীক্ষক প্যানেল",
      evaluator_designation: evaluation.evaluator_designation || "নাজেমে তা'লীমাত / পরীক্ষক",
      evaluated_at: toDhakaDateString(),
      remarks: evaluation.remarks || (is_passed ? "উত্তীর্ণ" : "অনুপযুক্ত"),
      merit_position: list[idx].test_evaluation?.merit_position,
    };

    const newStatus = is_passed ? "MERIT_SELECTED" : "REJECTED";

    list[idx] = {
      ...list[idx],
      test_evaluation: testEval,
      status: newStatus,
      updated_at: new Date().toISOString(),
    };

    meta.admissions = list;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "মূল্যায়ন নম্বর সংরক্ষণ করা যায়নি। পুনরায় চেষ্টা করুন।" };
    }

    revalidatePath("/dashboard/admissions");
    revalidatePath("/admission");
    return { success: true, application: list[idx] };
  } catch (err: any) {
    return { error: err.message };
  }
}

/**
 * Auto rank students on merit list based on test scores
 */
export async function autoRankMeritList(classId?: string, passCutoff = 50) {
  const __authz = await writeGuard("admissions");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const cutoffNum = Number(passCutoff);
    if (!Number.isFinite(cutoffNum) || cutoffNum < 0) {
      return { error: "বৈধ পাস নম্বর (cutoff) প্রদান করুন।" };
    }

    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা সনাক্ত করা যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    const list: AdmissionApplication[] = Array.isArray(meta.admissions)
      ? [...meta.admissions]
      : [];

    const targetGroup = list.filter((item) => {
      if (item.is_archived) return false;
      if (classId && classId !== "all" && item.target_class_id !== classId) return false;
      return item.test_evaluation && item.test_evaluation.total_marks !== undefined;
    });

    targetGroup.sort((a, b) => {
      const markA = a.test_evaluation?.total_marks || 0;
      const markB = b.test_evaluation?.total_marks || 0;
      return markB - markA;
    });

    let rank = 1;
    for (const cand of targetGroup) {
      const idx = list.findIndex((x) => x.id === cand.id);
      if (idx !== -1 && list[idx].test_evaluation) {
        const isPassed = (list[idx].test_evaluation!.total_marks || 0) >= cutoffNum;
        list[idx].test_evaluation!.merit_position = isPassed ? rank++ : undefined;
        list[idx].test_evaluation!.is_passed = isPassed;
        if (list[idx].status !== "CONFIRMED") {
          list[idx].status = isPassed ? "MERIT_SELECTED" : "WAITING_LIST";
        }
      }
    }

    meta.admissions = list;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "মেধাতালিকা সংরক্ষণ করা যায়নি। পুনরায় চেষ্টা করুন।" };
    }

    revalidatePath("/dashboard/admissions");
    return { success: true, count: targetGroup.length };
  } catch (err: any) {
    return { error: err.message };
  }
}

/**
 * Confirm Admission: Converts merit-selected / waiting-list candidate into a full permanent student
 * with tenant-scoped class verification, roll conflict check, official student_id, and SQL rollback on metadata failure.
 */
export async function confirmAdmissionToStudent(params: {
  admissionId: string;
  assignedClassId: string;
  assignedRoll?: string;
  remarks?: string;
}) {
  const __authz = await writeGuard("admissions");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const admissionId = String(params?.admissionId || "").trim();
    if (!admissionId) {
      return { error: "ভর্তি আবেদনের আইডি আবশ্যক।" };
    }

    const adminClient = await createAdminClient();
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) {
      return { error: "মাদরাসা সনাক্ত করা যায়নি।" };
    }

    // Batch 29B (Spec §4.4): Enforce subscription student limit before converting admission to student
    const { checkMadrasaStudentLimit } = await import("@/lib/subscription-server");
    const limitCheck = await checkMadrasaStudentLimit(madrasaId, 1, {
      dbClient: adminClient,
      actorUserId: __authz.userId || user?.id,
    });
    if (!limitCheck.allowed) {
      return { error: limitCheck.error };
    }

    const meta = await getMadrasaMetadata(madrasaId);
    const list: AdmissionApplication[] = Array.isArray(meta.admissions)
      ? [...meta.admissions]
      : [];

    const adm = list.find((x) => x.id === admissionId);
    if (!adm) {
      return { error: "ভর্তি আবেদন রেকর্ড পাওয়া যায়নি।" };
    }

    if (adm.status === "CONFIRMED" && adm.confirmed_student_id) {
      return { error: "এই শিক্ষার্থীর ভর্তি ইতিমধ্যে নিশ্চিত করা হয়েছে।" };
    }

    // Only MERIT_SELECTED or WAITING_LIST candidates may be confirmed
    if (adm.status !== "MERIT_SELECTED" && adm.status !== "WAITING_LIST") {
      return {
        error:
          "শুধুমাত্র মেধাতালিকায় নির্বাচিত (MERIT_SELECTED) বা অপেক্ষমাণ (WAITING_LIST) আবেদনকারীদের ভর্তি নিশ্চিত করা যাবে।",
      };
    }

    // 1. Verify target class strictly belongs to caller's madrasa
    const targetClassId = String(params.assignedClassId || adm.target_class_id || "").trim();
    if (!targetClassId) {
      return { error: "জামাত/শ্রেণি নির্বাচন আবশ্যক।" };
    }

    const { data: clsData, error: clsErr } = await adminClient
      .from("classes")
      .select("id, name, department_id")
      .eq("id", targetClassId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (clsErr || !clsData) {
      return { error: "নির্বাচিত জামাত/শ্রেণি এই মাদরাসায় খুঁজে পাওয়া যায়নি।" };
    }

    // 2. Resolve and verify non-conflicting roll in target class
    let finalRoll = (params.assignedRoll || "").trim().replace(/\s+/g, "");
    if (!finalRoll) {
      const { nextRoll } = await getNextClassRoll(targetClassId);
      finalRoll = (nextRoll || "1").trim().replace(/\s+/g, "");
    }

    const rollCheck = await checkRollAvailability(targetClassId, finalRoll);
    if (!rollCheck.available) {
      return {
        error: `এই জামাতে '${finalRoll}' রোল নম্বরটি ইতিমধ্যে অন্য একজন শিক্ষার্থীর (${rollCheck.conflictStudentName}) জন্য নির্ধারিত আছে। অনুগ্রহ করে ভিন্ন রোল নম্বর দিন।`,
      };
    }

    const className = clsData.name || adm.target_class_name;
    const departmentId = clsData.department_id || (adm as any).department_id || null;

    // 3. Prepare names
    const names = adm.applicant_name_bn.trim().split(/\s+/);
    const firstName = names[0] || adm.applicant_name_bn.trim();
    const lastName = names.slice(1).join(" ") || "";

    // 4. Insert student record into students table
    const studentPayload: any = {
      madrasa_id: madrasaId,
      first_name: firstName,
      last_name: lastName,
      roll_number: finalRoll,
      class_id: targetClassId,
      class_name: className,
      father_name: adm.father_name || "",
      parent_phone: adm.guardian_phone || "",
      address: adm.present_address || "",
      photo_url: adm.photo_url || null,
    };

    if (departmentId) studentPayload.department_id = departmentId;
    if (adm.date_of_birth) studentPayload.date_of_birth = adm.date_of_birth;
    if (adm.blood_group) studentPayload.blood_group = adm.blood_group;
    if (adm.gender) studentPayload.gender = adm.gender;

    let { data: newStudent, error: insertError } = await adminClient
      .from("students")
      .insert(studentPayload)
      .select()
      .single();

    if (
      insertError &&
      (insertError.message?.includes("blood_group") ||
        insertError.message?.includes("date_of_birth") ||
        insertError.message?.includes("gender") ||
        insertError.message?.includes("department_id") ||
        insertError.message?.includes("schema cache") ||
        insertError.code === "PGRST204")
    ) {
      delete studentPayload.blood_group;
      delete studentPayload.date_of_birth;
      delete studentPayload.gender;
      delete studentPayload.department_id;
      const retryResult = await adminClient
        .from("students")
        .insert(studentPayload)
        .select()
        .single();
      newStudent = retryResult.data;
      insertError = retryResult.error;
    }

    if (insertError || !newStudent) {
      console.error("Error creating permanent student from admission:", insertError);
      return {
        error: `শিক্ষার্থী প্রোফাইল তৈরিতে ত্রুটি: ${insertError?.message || "অজানা ত্রুটি"}`,
      };
    }

    // 5. Assign official sequential student_id + populate extended student profile in metadata
    if (!meta.student_profiles) {
      meta.student_profiles = {};
    }

    // Issued student_id serials are never reused even after soft delete (FOLLOWUP171C)
    const { data: allMadrasaStudents } = await fromIncludingDeleted(adminClient, "students")
      .select("id, created_at")
      .eq("madrasa_id", madrasaId);
    const prefix = await getMadrasaPrefixById(madrasaId, meta, adminClient);
    const usedIds = new Set<string>();
    const collectUsedId = (p: any) => {
      const existingCode = p?.student_id_formatted || p?.student_id;
      if (existingCode && typeof existingCode === "string" && !isUuid(existingCode)) {
        usedIds.add(existingCode.trim().toUpperCase());
      }
    };
    Object.values(meta.student_profiles).forEach(collectUsedId);
    Object.values(((meta as any).deleted_student_profiles || {}) as Record<string, any>).forEach(
      collectUsedId,
    );
    const officialStudentId = generateNextUniqueStudentId(
      allMadrasaStudents || [{ id: newStudent.id, created_at: new Date().toISOString() }],
      { id: newStudent.id, created_at: newStudent.created_at || new Date().toISOString() },
      prefix,
      usedIds,
    );

    const isBoarding = adm.residential_status === "আবাসিক";
    const configuredDefaultMonthly =
      meta.default_monthly_fee !== undefined &&
      meta.default_monthly_fee !== null &&
      !isNaN(Number(meta.default_monthly_fee))
        ? Number(meta.default_monthly_fee)
        : 1000;
    const configuredDefaultKhoraki =
      isBoarding &&
      meta.default_khoraki_fee !== undefined &&
      meta.default_khoraki_fee !== null &&
      !isNaN(Number(meta.default_khoraki_fee))
        ? Number(meta.default_khoraki_fee)
        : 0;
    const initialMonthlyFee = configuredDefaultMonthly;
    const initialKhorakiFee = configuredDefaultKhoraki;
    const initialTotalMonthly = initialMonthlyFee + initialKhorakiFee;

    meta.student_profiles[newStudent.id] = {
      student_id: officialStudentId,
      student_id_formatted: officialStudentId,
      first_name: firstName,
      last_name: lastName,
      roll_number: finalRoll,
      class_id: targetClassId,
      class_name: className,
      department_id: departmentId,
      gender: adm.gender || "MALE",
      father_name: adm.father_name || "",
      father_occupation: adm.father_occupation || "",
      mother_name: adm.mother_name || "",
      guardian_name: adm.guardian_name || adm.father_name || "",
      guardian_relation: adm.guardian_relation || "পিতা",
      parent_phone: adm.guardian_phone || "",
      emergency_contact: adm.emergency_phone || adm.guardian_phone || "",
      address: adm.present_address || "",
      photo_url: adm.photo_url || "",
      residential_status: adm.residential_status || "আবাসিক",
      is_boarding: isBoarding,
      boarding_type: isBoarding ? "সাধারণ পেইং" : "অনাবাসিক",
      monthly_fee: initialMonthlyFee,
      khoraki_fee: initialKhorakiFee,
      accommodation_fee: 0,
      transport_fee: 0,
      admission_fee: 0,
      other_fee: 0,
      fee_discount: 0,
      total_monthly_fee: initialTotalMonthly,
      nid_or_birth_cert: adm.birth_reg_no || "",
      previous_madrasa: adm.previous_institution || "",
      student_status: "ACTIVE",
      date_of_birth: adm.date_of_birth || "",
      blood_group: adm.blood_group || "",
      updated_at: new Date().toISOString(),
    };

    // 6. Auto enroll student into current active academic session
    const sessions = meta.sessions || [];
    const currentSession = sessions.find((s: any) => s.is_current) || sessions[0];
    if (currentSession) {
      const enrollments = meta.enrollments || [];
      const existingIdx = enrollments.findIndex(
        (e: any) => e.student_id === newStudent.id && e.session_id === currentSession.id
      );
      const newEnrollment = {
        id: `enr_${newStudent.id}_${currentSession.id}`,
        madrasa_id: madrasaId,
        student_id: newStudent.id,
        session_id: currentSession.id,
        class_id: targetClassId,
        class_name: className,
        roll_number: finalRoll,
        status: "ACTIVE" as const,
        enrollment_date: toDhakaDateString(),
        created_at: new Date().toISOString(),
      };
      if (existingIdx >= 0) {
        enrollments[existingIdx] = newEnrollment;
      } else {
        enrollments.push(newEnrollment);
      }
      meta.enrollments = enrollments;
    }

    // 7. Update admission record & save metadata with SQL rollback on failure
    const idx = list.findIndex((x) => x.id === admissionId);
    list[idx] = {
      ...list[idx],
      status: "CONFIRMED",
      confirmed_student_id: newStudent.id,
      assigned_permanent_roll: finalRoll,
      assigned_class_id: targetClassId,
      assigned_class_name: className,
      updated_at: new Date().toISOString(),
    };

    meta.admissions = list;
    const metaSaved = await saveMadrasaMetadata(madrasaId, meta);
    if (!metaSaved) {
      // HARD DELETE (FOLLOWUP171C): compensating rollback of a brand-new student row after admission metadata save failed.
      const { error: rollbackErr } = await adminClient
        .from("students")
        .delete()
        .eq("id", newStudent.id)
        .eq("madrasa_id", madrasaId);
      if (rollbackErr) {
        console.error("Failed to compensate student row after admission confirm metadata failure:", rollbackErr);
        return {
          error:
            "ভর্তি নিশ্চিতকরণের মেটাডেটা সংরক্ষণ ব্যর্থ হয়েছে এবং অটো-রোলব্যাকও ব্যর্থ হয়েছে। অনুগ্রহ করে অ্যাডমিনকে জানান।",
        };
      }
      return {
        error:
          "ভর্তি নিশ্চিতকরণের মেটাডেটা সংরক্ষণ ব্যর্থ হয়েছে, তাই শিক্ষার্থী এন্ট্রি বাতিল করা হয়েছে। অনুগ্রহ করে পুনরায় চেষ্টা করুন।",
      };
    }

    revalidatePath("/dashboard/admissions");
    revalidatePath("/dashboard/students");
    revalidatePath("/dashboard/academic/sessions");

    try {
      const { dispatchWebhookEvent } = await import("@/lib/webhooks/dispatcher");
      await dispatchWebhookEvent(madrasaId, "student.admitted", {
        student_id: newStudent.id,
        admission_id: admissionId,
        student_name: adm.applicant_name_bn,
        roll_number: finalRoll,
        class_id: targetClassId,
        class_name: className,
        guardian_phone: adm.guardian_phone || null,
      });
    } catch {
      // non-blocking webhook dispatch
    }

    return {
      success: true,
      student: newStudent,
      student_id: officialStudentId,
      message: `${adm.applicant_name_bn}-এর ভর্তি সফলভাবে নিশ্চিত হয়েছে এবং রোল নং ${finalRoll} নির্ধারিত হয়েছে।`,
    };
  } catch (err: any) {
    console.error("Exception in confirmAdmissionToStudent:", err);
    return { error: err.message || "ভর্তি নিশ্চিতকরণে ব্যর্থ হয়েছে।" };
  }
}

/**
 * Bulk Confirm Admissions for merit-selected / waiting-list candidates with sequential class rolls
 * Enforces its own writeGuard("admissions") and returns honest per-item succeeded/failed lists.
 */
export async function bulkConfirmAdmissions(admissionIds: string[]) {
  const __authz = await writeGuard("admissions");
  if (!__authz.allowed) return __authz.fallback as { error: string };

  try {
    const cleanIds = Array.from(
      new Set((admissionIds || []).map((id) => String(id || "").trim()).filter(Boolean)),
    );
    if (cleanIds.length === 0) {
      return { error: "কোনো আবেদন নির্বাচন করা হয়নি।" };
    }

    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা সনাক্ত করা যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    const list: AdmissionApplication[] = Array.isArray(meta.admissions)
      ? meta.admissions
      : [];
    const byId = new Map<string, AdmissionApplication>(list.map((a) => [a.id, a]));

    const succeeded: Array<{ id: string; studentId?: string; roll?: string }> = [];
    const failed: Array<{ id: string; error: string }> = [];
    const applicationsToConfirm: AdmissionApplication[] = [];

    for (const id of cleanIds) {
      const adm = byId.get(id);
      if (!adm) {
        failed.push({ id, error: "ভর্তি আবেদন রেকর্ড পাওয়া যায়নি।" });
        continue;
      }
      if (adm.status === "CONFIRMED") {
        failed.push({ id, error: "ইতিমধ্যে নিশ্চিত করা হয়েছে।" });
        continue;
      }
      if (adm.status !== "MERIT_SELECTED" && adm.status !== "WAITING_LIST") {
        failed.push({
          id,
          error: "শুধুমাত্র MERIT_SELECTED বা WAITING_LIST আবেদন নিশ্চিত করা যাবে।",
        });
        continue;
      }
      applicationsToConfirm.push(adm);
    }

    const classGroups: Record<string, AdmissionApplication[]> = {};
    for (const app of applicationsToConfirm) {
      const clsId = app.target_class_id || "";
      if (!classGroups[clsId]) classGroups[clsId] = [];
      classGroups[clsId].push(app);
    }

    for (const clsId of Object.keys(classGroups)) {
      const group = classGroups[clsId];
      const { nextRoll } = await getNextClassRoll(clsId);
      let currentRollNum = parseInt(nextRoll || "1", 10);
      if (isNaN(currentRollNum) || currentRollNum <= 0) currentRollNum = 1;

      for (const adm of group) {
        const assignedRoll = String(currentRollNum++);
        const res: any = await confirmAdmissionToStudent({
          admissionId: adm.id,
          assignedClassId: adm.target_class_id,
          assignedRoll,
        });
        if (res?.success) {
          succeeded.push({
            id: adm.id,
            studentId: res.student?.id,
            roll: assignedRoll,
          });
        } else {
          failed.push({
            id: adm.id,
            error: res?.error || "নিশ্চিতকরণ ব্যর্থ হয়েছে।",
          });
        }
      }
    }

    revalidatePath("/dashboard/admissions");
    revalidatePath("/dashboard/students");
    return {
      success: succeeded.length > 0 && failed.length === 0,
      confirmedCount: succeeded.length,
      succeeded,
      failed,
    };
  } catch (err: any) {
    return { error: err.message };
  }
}

/**
 * Delete application (strictly rejects missing ID, CONFIRMED applications, and unchecked metadata save)
 */
export async function deleteAdmissionApplication(id: string) {
  const __authz = await writeGuard("admissions");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const cleanId = String(id || "").trim();
    if (!cleanId) return { error: "আবেদনের আইডি আবশ্যক।" };

    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা সনাক্ত করা যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    const list: AdmissionApplication[] = Array.isArray(meta.admissions)
      ? [...meta.admissions]
      : [];

    const existing = list.find((item) => item.id === cleanId);
    if (!existing) {
      return { error: "আবেদন খুঁজে পাওয়া যায়নি।" };
    }
    if (existing.status === "CONFIRMED") {
      return { error: "ভর্তি নিশ্চিতকৃত (CONFIRMED) আবেদন মুছে ফেলা যাবে না; অনুগ্রহ করে আর্কাইভ করুন।" };
    }

    meta.admissions = list.filter((item) => item.id !== cleanId);
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "আবেদন মুছে ফেলা সংরক্ষণ করা যায়নি। পুনরায় চেষ্টা করুন।" };
    }

    revalidatePath("/dashboard/admissions");
    return { success: true };
  } catch (err: any) {
    return { error: err.message };
  }
}

export async function archiveAdmissionApplication(id: string, isArchived = true) {
  const __authz = await writeGuard("admissions");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const cleanId = String(id || "").trim();
    if (!cleanId) return { error: "আবেদনের আইডি আবশ্যক।" };

    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা সনাক্ত করা যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    const list: AdmissionApplication[] = Array.isArray(meta.admissions)
      ? [...meta.admissions]
      : [];

    const idx = list.findIndex((item) => item.id === cleanId);
    if (idx === -1) {
      return { error: "আবেদন খুঁজে পাওয়া যায়নি।" };
    }

    list[idx] = {
      ...list[idx],
      is_archived: isArchived,
      updated_at: new Date().toISOString(),
    };
    meta.admissions = list;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "আবেদন আর্কাইভ সংরক্ষণ করা যায়নি। পুনরায় চেষ্টা করুন।" };
    }

    revalidatePath("/dashboard/admissions");
    return { success: true };
  } catch (err: any) {
    return { error: err.message };
  }
}
