"use server";

import { toDhakaDateString, getDhakaYear } from "@/lib/date-utils";
import { writeGuard } from "@/lib/action-authorization";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "@/app/actions/students";
import { getMadrasaMetadata, saveMadrasaMetadata, AcademicSession } from "@/lib/sessions";
import {
  StudentIDCard,
  IDCardStatus,
  IDCardTemplateConfig,
  IDCardAuditLog,
  IDCardBuilderConfig,
  DEFAULT_IDCARD_TEMPLATES,
  DEFAULT_BUILDER_CONFIG,
  generateVerificationToken,
  formatCardNumber,
} from "@/lib/id-card-management";
import { getStudentIdNumber } from "@/lib/student-utils";
import { getMadrasaPrefixById } from "@/lib/madrasa-prefix-server";
import { revalidatePath } from "next/cache";

const VALID_ID_CARD_STATUSES = new Set<IDCardStatus>([
  "ACTIVE",
  "EXPIRED",
  "LOST",
  "DAMAGED",
  "BLOCKED",
  "REVOKED",
  "REISSUED",
]);

const ALLOWED_ID_CARD_TRANSITIONS: Record<IDCardStatus, ReadonlySet<IDCardStatus>> = {
  ACTIVE: new Set<IDCardStatus>(["LOST", "DAMAGED", "EXPIRED", "BLOCKED", "REVOKED", "REISSUED"]),
  BLOCKED: new Set<IDCardStatus>(["ACTIVE", "LOST", "DAMAGED", "REVOKED", "REISSUED"]),
  LOST: new Set<IDCardStatus>(["REISSUED", "BLOCKED", "REVOKED"]),
  DAMAGED: new Set<IDCardStatus>(["REISSUED", "BLOCKED", "REVOKED"]),
  EXPIRED: new Set<IDCardStatus>(["REISSUED", "REVOKED"]),
  REVOKED: new Set<IDCardStatus>([]),
  REISSUED: new Set<IDCardStatus>([]),
};

/**
 * Fetch all ID card data and metadata for a madrasa (pure read-only, scoped via id_cardsRead)
 */
export async function getIdCardsData(filters?: {
  class_id?: string;
  session_id?: string;
  status?: string;
  search?: string;
}) {
  const __authz = await writeGuard("id_cardsRead");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) {
      return {
        cards: [],
        templates: DEFAULT_IDCARD_TEMPLATES,
        auditLogs: [],
        stats: { total: 0, active: 0, expired: 0, lost: 0, blocked: 0, reissued: 0 },
        builderConfig: DEFAULT_BUILDER_CONFIG,
      };
    }

    const meta = await getMadrasaMetadata(madrasaId);
    let cards: StudentIDCard[] = Array.isArray(meta.id_cards) ? [...meta.id_cards] : [];
    const templates: IDCardTemplateConfig[] = meta.id_card_templates || DEFAULT_IDCARD_TEMPLATES;
    const auditLogs: IDCardAuditLog[] = meta.id_card_audit_logs || [];

    // Compute live view (expired status + synced photo/details) purely in memory — never mutate metadata on read
    const todayStr = toDhakaDateString();

    const adminClient = await createAdminClient();
    const { data: allMadrasaStudents } = await adminClient
      .from("students")
      .select("id, photo_url, first_name, last_name, roll_number, blood_group, parent_phone, classes(name)")
      .eq("madrasa_id", madrasaId);
    const studentMap = new Map((allMadrasaStudents || []).map((s: any) => [s.id, s]));

    const madrasaPrefix = await getMadrasaPrefixById(madrasaId, meta, adminClient);

    cards = cards.map((card) => {
      let updatedCard = { ...card, snapshot: { ...card.snapshot } };
      const std = studentMap.get(card.student_id);

      if (std) {
        const stdPhoto = std.photo_url || std.avatar_url || undefined;
        if (stdPhoto) {
          updatedCard.photo_url = stdPhoto;
          updatedCard.snapshot.photo_url = stdPhoto;
        }
        const stdFullName = `${std.first_name || ""} ${std.last_name || ""}`.trim();
        if (stdFullName) updatedCard.snapshot.student_name = stdFullName;
        const clsName = Array.isArray(std.classes) ? std.classes[0]?.name : std.classes?.name;
        if (clsName) updatedCard.snapshot.class_name = clsName;
        if (std.roll_number) updatedCard.snapshot.roll_number = std.roll_number;
        if (std.blood_group) updatedCard.snapshot.blood_group = std.blood_group;
      }

      const stdCode = getStudentIdNumber(
        std || {
          ...updatedCard.snapshot,
          id: updatedCard.student_id,
          created_at: updatedCard.created_at,
          roll_number: updatedCard.snapshot?.roll_number,
        },
        allMadrasaStudents || [],
        madrasaPrefix
      );
      let updatedStatus = updatedCard.status;
      if (updatedCard.status === "ACTIVE" && updatedCard.expiry_date && updatedCard.expiry_date < todayStr) {
        updatedStatus = "EXPIRED";
      }
      return {
        ...updatedCard,
        card_number: stdCode,
        student_number: stdCode,
        status: updatedStatus,
        snapshot: {
          ...updatedCard.snapshot,
          student_id_code: stdCode,
        },
      };
    });

    const stats = {
      total: cards.length,
      active: cards.filter((c) => c.status === "ACTIVE").length,
      expired: cards.filter((c) => c.status === "EXPIRED").length,
      lost: cards.filter((c) => c.status === "LOST").length,
      blocked: cards.filter((c) => c.status === "BLOCKED" || c.status === "REVOKED").length,
      reissued: cards.filter((c) => c.status === "REISSUED").length,
    };

    if (filters) {
      if (filters.session_id) {
        cards = cards.filter((c) => c.session_id === filters.session_id);
      }
      if (filters.status && filters.status !== "ALL") {
        cards = cards.filter((c) => c.status === filters.status);
      }
      if (filters.class_id) {
        cards = cards.filter((c) => c.snapshot?.class_name?.includes(filters.class_id!) || c.student_id === filters.class_id);
      }
      if (filters.search) {
        const q = filters.search.toLowerCase();
        cards = cards.filter(
          (c) =>
            c.card_number.toLowerCase().includes(q) ||
            c.snapshot.student_name.toLowerCase().includes(q) ||
            c.snapshot.student_id_code?.toLowerCase().includes(q) ||
            c.snapshot.roll_number?.toLowerCase().includes(q)
        );
      }
    }

    return {
      cards,
      templates,
      auditLogs,
      stats,
      builderConfig: meta.id_card_builder_config || DEFAULT_BUILDER_CONFIG,
    };
  } catch (err) {
    console.error("Error in getIdCardsData:", err);
    return {
      cards: [],
      templates: DEFAULT_IDCARD_TEMPLATES,
      auditLogs: [],
      stats: { total: 0, active: 0, expired: 0, lost: 0, blocked: 0, reissued: 0 },
      builderConfig: DEFAULT_BUILDER_CONFIG,
    };
  }
}

/**
 * Issue a new Student ID Card for a student (strictly scoped to caller's madrasa)
 */
export async function issueStudentIdCard(payload: {
  student_id: string;
  session_id?: string;
  template_id?: string;
  issue_date?: string;
  expiry_date?: string;
}) {
  const __authz = await writeGuard("id_cards");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const cleanStudentId = String(payload?.student_id || "").trim();
    if (!cleanStudentId) {
      return { error: "শিক্ষার্থীর আইডি আবশ্যক।" };
    }

    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত ব্যবহারকারী" };

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা সনাক্ত করা যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);

    // Strictly verify student belongs to caller's madrasa
    const adminClient = await createAdminClient();
    const { data: student, error: studentErr } = await adminClient
      .from("students")
      .select("*, classes(id, name, madrasa_id)")
      .eq("id", cleanStudentId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (studentErr || !student) {
      return { error: "শিক্ষার্থীর তথ্য এই মাদরাসায় পাওয়া যায়নি বা অ্যাক্সেস নেই।" };
    }

    if (!student.first_name || !student.class_id) {
      return {
        error: "ID Card তৈরি করার আগে Student Profile সম্পূর্ণ করুন। (নাম এবং জামাত বাধ্যতামূলক)",
        incomplete: true,
      };
    }

    // Verify student's class also belongs to caller's madrasa
    const { data: classRow, error: classErr } = await adminClient
      .from("classes")
      .select("id, name")
      .eq("id", student.class_id)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (classErr || !classRow) {
      return { error: "শিক্ষার্থীর জামাত/শ্রেণি এই মাদরাসায় পাওয়া যায়নি।" };
    }

    // Session resolution
    const sessions: AcademicSession[] = meta.sessions || [];
    let targetSession = sessions.find((s) => s.id === payload.session_id);
    if (!targetSession) {
      targetSession = sessions.find((s) => s.is_current) || sessions[0];
    }

    const cards: StudentIDCard[] = Array.isArray(meta.id_cards) ? [...meta.id_cards] : [];
    let counter = meta.id_card_counter || cards.length + 100;
    counter += 1;
    meta.id_card_counter = counter;

    const madrasaPrefix = await getMadrasaPrefixById(madrasaId, meta);

    const studentIdCode = getStudentIdNumber(student, undefined, madrasaPrefix);
    const cardNumber = studentIdCode;
    const verificationId = generateVerificationToken();

    const today = payload.issue_date || toDhakaDateString();
    const dhakaToday = toDhakaDateString();
    const expiry = payload.expiry_date || `${Number(dhakaToday.slice(0, 4)) + 1}${dhakaToday.slice(4)}`;

    // Deactivate previous ACTIVE card for same student and session
    cards.forEach((c) => {
      if (c.student_id === cleanStudentId && c.session_id === targetSession?.id && c.status === "ACTIVE") {
        c.status = "REISSUED";
        c.status_reason = "নতুন কার্ড ইস্যু করা হয়েছে";
        c.updated_at = new Date().toISOString();
      }
    });

    const newCard: StudentIDCard = {
      id: `idcard_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      madrasa_id: madrasaId,
      student_id: student.id,
      session_id: targetSession?.id || "default_session",
      card_number: cardNumber,
      student_number: studentIdCode,
      issue_date: today,
      expiry_date: expiry,
      status: "ACTIVE",
      photo_url: student.photo_url || undefined,
      verification_id: verificationId,
      template_id: payload.template_id || "modern",
      issued_by: user.email?.split("@")[0] || "Admin",
      snapshot: {
        student_name: `${student.first_name} ${student.last_name || ""}`.trim(),
        student_id_code: studentIdCode,
        roll_number: student.roll_number || "-",
        class_name: classRow.name || student.class_name || "অনির্ধারিত",
        session_name: targetSession?.name || "১৪৪৭-৪৮ হিজরি",
        father_name: student.father_name || "তথ্য নেই",
        parent_phone: student.parent_phone || "-",
        blood_group: student.blood_group || "-",
        date_of_birth: student.date_of_birth || "-",
        address: student.address || "-",
        photo_url: student.photo_url || undefined,
      },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    cards.unshift(newCard);
    meta.id_cards = cards;

    const auditLogs: IDCardAuditLog[] = meta.id_card_audit_logs || [];
    auditLogs.unshift({
      id: `log_${Date.now()}`,
      madrasa_id: madrasaId,
      action: "CREATED",
      user_name: user.email?.split("@")[0] || "Admin",
      student_id: student.id,
      card_number: cardNumber,
      details: `শিক্ষার্থী ${newCard.snapshot.student_name}-এর আইডি কার্ড তৈরিকৃত (সেশন: ${targetSession?.name})`,
      created_at: new Date().toISOString(),
    });
    meta.id_card_audit_logs = auditLogs;

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "আইডি কার্ড মেটাডেটা সংরক্ষণ করা যায়নি। পুনরায় চেষ্টা করুন।" };
    }

    revalidatePath("/dashboard/academic/id-cards");
    revalidatePath(`/dashboard/students/${student.id}`);
    return { success: true, card: newCard };
  } catch (err: any) {
    console.error("Error issuing ID card:", err);
    return { error: err.message || "আইডি কার্ড তৈরি করতে ব্যর্থ হয়েছে।" };
  }
}

/**
 * Bulk generate ID cards for a class/session (skips non-ACTIVE students)
 */
export async function bulkGenerateIdCards(payload: {
  class_id?: string;
  session_id?: string;
  template_id?: string;
  issue_date?: string;
  expiry_date?: string;
}) {
  const __authz = await writeGuard("id_cards");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত ব্যবহারকারী" };

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা সনাক্ত করা যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    const adminClient = await createAdminClient();

    if (payload.class_id && payload.class_id !== "ALL") {
      const { data: clsRow } = await adminClient
        .from("classes")
        .select("id")
        .eq("id", payload.class_id)
        .eq("madrasa_id", madrasaId)
        .maybeSingle();
      if (!clsRow) {
        return { error: "নির্বাচিত জামাত/শ্রেণি এই মাদরাসায় পাওয়া যায়নি।" };
      }
    }

    let query = adminClient.from("students").select("*, classes(name)").eq("madrasa_id", madrasaId);
    if (payload.class_id && payload.class_id !== "ALL") {
      query = query.eq("class_id", payload.class_id);
    }
    const { data: students, error: studErr } = await query;

    if (studErr || !students || students.length === 0) {
      return { error: "বাছাইকৃত জামাতে কোনো শিক্ষার্থী পাওয়া যায়নি।" };
    }

    const sessions: AcademicSession[] = meta.sessions || [];
    let targetSession = sessions.find((s) => s.id === payload.session_id);
    if (!targetSession) {
      targetSession = sessions.find((s) => s.is_current) || sessions[0];
    }

    const cards: StudentIDCard[] = Array.isArray(meta.id_cards) ? [...meta.id_cards] : [];
    let counter = meta.id_card_counter || cards.length + 100;
    const today = payload.issue_date || toDhakaDateString();
    const dhakaToday = toDhakaDateString();
    const expiry = payload.expiry_date || `${Number(dhakaToday.slice(0, 4)) + 1}${dhakaToday.slice(4)}`;

    const madrasaPrefix = await getMadrasaPrefixById(madrasaId, meta);

    let createdCount = 0;
    let skippedInactiveCount = 0;
    const createdCards: StudentIDCard[] = [];

    for (const student of students) {
      const profile = meta.student_profiles?.[student.id];
      const studentStatus = String(
        profile?.student_status || student.student_status || "ACTIVE",
      ).toUpperCase();
      if (studentStatus !== "ACTIVE") {
        skippedInactiveCount += 1;
        continue;
      }

      const existing = cards.find(
        (c) => c.student_id === student.id && c.session_id === targetSession?.id && c.status === "ACTIVE",
      );
      if (existing) continue;

      counter += 1;
      const studentIdCode = getStudentIdNumber(student, students, madrasaPrefix);
      const cardNumber = studentIdCode;
      const verificationId = generateVerificationToken();

      const newCard: StudentIDCard = {
        id: `idcard_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        madrasa_id: madrasaId,
        student_id: student.id,
        session_id: targetSession?.id || "default_session",
        card_number: cardNumber,
        student_number: studentIdCode,
        issue_date: today,
        expiry_date: expiry,
        status: "ACTIVE",
        photo_url: student.photo_url || undefined,
        verification_id: verificationId,
        template_id: payload.template_id || "modern",
        issued_by: user.email?.split("@")[0] || "Admin",
        snapshot: {
          student_name: `${student.first_name} ${student.last_name || ""}`.trim(),
          student_id_code: studentIdCode,
          roll_number: student.roll_number || "-",
          class_name: student.classes?.name || student.class_name || "অনির্ধারিত",
          session_name: targetSession?.name || "১৪৪৭-৪৮ হিজরি",
          father_name: student.father_name || "তথ্য নেই",
          parent_phone: student.parent_phone || "-",
          blood_group: student.blood_group || "-",
          date_of_birth: student.date_of_birth || "-",
          address: student.address || "-",
          photo_url: student.photo_url || undefined,
        },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      cards.unshift(newCard);
      createdCards.push(newCard);
      createdCount += 1;
    }

    meta.id_card_counter = counter;
    meta.id_cards = cards;

    const auditLogs: IDCardAuditLog[] = meta.id_card_audit_logs || [];
    auditLogs.unshift({
      id: `log_${Date.now()}`,
      madrasa_id: madrasaId,
      action: "BULK_CREATED",
      user_name: user.email?.split("@")[0] || "Admin",
      student_id: "BULK",
      card_number: `BULK-${createdCount}`,
      details: `${createdCount} জন সক্রিয় শিক্ষার্থীর জন্য আইডি কার্ড তৈরি করা হয়েছে (নিষ্ক্রিয় বাদ: ${skippedInactiveCount})।`,
      created_at: new Date().toISOString(),
    });
    meta.id_card_audit_logs = auditLogs;

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "বাল্ক আইডি কার্ড মেটাডেটা সংরক্ষণ করা যায়নি। পুনরায় চেষ্টা করুন।" };
    }

    revalidatePath("/dashboard/academic/id-cards");
    return {
      success: true,
      count: createdCount,
      skippedInactive: skippedInactiveCount,
      cards: createdCards,
    };
  } catch (err: any) {
    console.error("Error bulk generating ID cards:", err);
    return { error: err.message || "বাল্ক আইডি কার্ড তৈরি করতে ব্যর্থ হয়েছে।" };
  }
}

/**
 * Reissue Student ID Card (Marks old as REISSUED and generates new active card)
 */
export async function reissueStudentIdCard(cardId: string, reason?: string) {
  const __authz = await writeGuard("id_cards");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const cleanCardId = String(cardId || "").trim();
    if (!cleanCardId) return { error: "আইডি কার্ডের আইডি আবশ্যক।" };

    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত ব্যবহারকারী" };

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা সনাক্ত করা যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    const cards: StudentIDCard[] = Array.isArray(meta.id_cards) ? [...meta.id_cards] : [];

    const oldCardIndex = cards.findIndex((c) => c.id === cleanCardId);
    if (oldCardIndex === -1) {
      return { error: "পুরানো আইডি কার্ড রেকর্ড পাওয়া যায়নি।" };
    }

    const oldCard = cards[oldCardIndex];
    if (oldCard.status === "REISSUED" || oldCard.status === "REVOKED") {
      return { error: `এই কার্ডটি ইতিমধ্যে ${oldCard.status} অবস্থায় রয়েছে; পুনরায় রি-ইস্যু করা যাবে না।` };
    }

    oldCard.status = "REISSUED";
    oldCard.status_reason = reason || "নতুন কার্ড রি-ইস্যু করা হয়েছে";
    oldCard.updated_at = new Date().toISOString();

    let counter = meta.id_card_counter || cards.length + 100;
    counter += 1;
    meta.id_card_counter = counter;

    const yearShort = String(getDhakaYear()).slice(-2);
    const madrasaPrefix = await getMadrasaPrefixById(madrasaId, meta);
    const cardNumber = formatCardNumber(
      yearShort,
      counter,
      oldCard.snapshot?.student_id_code || oldCard.card_number,
      madrasaPrefix
    );
    const verificationId = generateVerificationToken();

    const today = toDhakaDateString();
    const dhakaToday = toDhakaDateString();
    const expiry = `${Number(dhakaToday.slice(0, 4)) + 1}${dhakaToday.slice(4)}`;

    const newCard: StudentIDCard = {
      ...oldCard,
      id: `idcard_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      card_number: cardNumber,
      issue_date: today,
      expiry_date: expiry,
      status: "ACTIVE",
      verification_id: verificationId,
      status_reason: undefined,
      issued_by: user.email?.split("@")[0] || "Admin",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    cards.unshift(newCard);
    meta.id_cards = cards;

    const auditLogs: IDCardAuditLog[] = meta.id_card_audit_logs || [];
    auditLogs.unshift({
      id: `log_${Date.now()}`,
      madrasa_id: madrasaId,
      action: "REISSUED",
      user_name: user.email?.split("@")[0] || "Admin",
      student_id: oldCard.student_id,
      card_number: cardNumber,
      details: `আইডি কার্ড ${oldCard.card_number} বাতিল করে নতুন রি-ইস্যুকৃত আইডি ${cardNumber} তৈরি করা হয়েছে। কারণ: ${reason || "রি-ইস্যু"}`,
      created_at: new Date().toISOString(),
    });
    meta.id_card_audit_logs = auditLogs;

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "রি-ইস্যুকৃত আইডি কার্ড সংরক্ষণ করা যায়নি। পুনরায় চেষ্টা করুন।" };
    }

    revalidatePath("/dashboard/academic/id-cards");
    revalidatePath(`/dashboard/students/${oldCard.student_id}`);
    return { success: true, newCard };
  } catch (err: any) {
    console.error("Error reissuing ID card:", err);
    return { error: err.message || "কার্ড রি-ইস্যু করতে সমস্যা হয়েছে।" };
  }
}

/**
 * Update ID Card Status with strict lifecycle transition whitelist
 */
export async function updateIdCardStatus(cardId: string, newStatus: IDCardStatus, reason?: string) {
  const __authz = await writeGuard("id_cards");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const cleanCardId = String(cardId || "").trim();
    if (!cleanCardId) return { error: "আইডি কার্ডের আইডি আবশ্যক।" };
    if (!VALID_ID_CARD_STATUSES.has(newStatus)) {
      return { error: `অবৈধ আইডি কার্ড স্ট্যাটাস: ${String(newStatus)}` };
    }

    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত ব্যবহারকারী" };

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা সনাক্ত করা যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    const cards: StudentIDCard[] = Array.isArray(meta.id_cards) ? [...meta.id_cards] : [];

    const card = cards.find((c) => c.id === cleanCardId);
    if (!card) return { error: "আইডি কার্ডটি পাওয়া যায়নি।" };

    const oldStatus = card.status;
    if (oldStatus === newStatus) {
      return { success: true };
    }
    const allowedNext = ALLOWED_ID_CARD_TRANSITIONS[oldStatus];
    if (!allowedNext || !allowedNext.has(newStatus)) {
      return {
        error: `আইডি কার্ডের স্ট্যাটাস ${oldStatus} থেকে ${newStatus}-এ পরিবর্তন অনুমোদিত নয়।`,
      };
    }

    card.status = newStatus;
    card.status_reason = reason;
    card.updated_at = new Date().toISOString();

    const auditLogs: IDCardAuditLog[] = meta.id_card_audit_logs || [];
    const actionType =
      newStatus === "LOST"
        ? "MARKED_LOST"
        : newStatus === "BLOCKED" || newStatus === "REVOKED"
        ? "BLOCKED"
        : "UNBLOCKED";
    auditLogs.unshift({
      id: `log_${Date.now()}`,
      madrasa_id: madrasaId,
      action: actionType,
      user_name: user.email?.split("@")[0] || "Admin",
      student_id: card.student_id,
      card_number: card.card_number,
      details: `আইডি কার্ডের স্ট্যাটাস ${oldStatus} থেকে ${newStatus}-এ পরিবর্তন করা হয়েছে। কারণ: ${reason || "প্রযোজ্য নয়"}`,
      created_at: new Date().toISOString(),
    });
    meta.id_card_audit_logs = auditLogs;
    meta.id_cards = cards;

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "আইডি কার্ডের স্ট্যাটাস সংরক্ষণ করা যায়নি। পুনরায় চেষ্টা করুন।" };
    }

    revalidatePath("/dashboard/academic/id-cards");
    return { success: true };
  } catch (err: any) {
    console.error("Error updating ID card status:", err);
    return { error: err.message || "স্ট্যাটাস পরিবর্তন করতে ব্যর্থ হয়েছে।" };
  }
}

/**
 * Get active Digital ID card for student (strictly read-only)
 */
export async function getStudentDigitalId(studentId: string) {
  try {
    const { getUserDataAccessScope } = await import("@/lib/data-access-guards");
    const scope = await getUserDataAccessScope();
    if (!scope.madrasaId || (!scope.isUnrestricted && !scope.allowedStudentIds.includes(studentId))) return null;
    const adminClient = await createAdminClient();
    const { data: student } = await adminClient
      .from("students")
      .select("*, classes(name)")
      .eq("madrasa_id", scope.madrasaId)
      .eq("id", studentId)
      .single();

    if (!student) return null;

    const madrasaId = student.madrasa_id;
    const meta = await getMadrasaMetadata(madrasaId);
    const cards: StudentIDCard[] = meta.id_cards || [];

    const today = toDhakaDateString();
    const activeCard = cards.find(
      (c) => c.student_id === studentId && c.status === "ACTIVE" && (!c.expiry_date || c.expiry_date >= today)
    );

    const { data: madrasa } = await adminClient
      .from("madrasas")
      .select("name, address, contact_phone")
      .eq("id", madrasaId)
      .single();

    return {
      card: activeCard || null,
      student,
      madrasaInfo: {
        name: madrasa?.name || "",
        address: madrasa?.address || "",
        phone: madrasa?.contact_phone || "",
      },
      builderConfig: meta.id_card_builder_config || DEFAULT_BUILDER_CONFIG,
    };
  } catch (err) {
    console.error("Error fetching student digital ID:", err);
    return null;
  }
}

/**
 * Persist ID Card Builder and Template Customization Settings
 */
export async function saveIdCardBuilderConfig(config: Partial<IDCardBuilderConfig>) {
  const __authz = await writeGuard("id_cards");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত ব্যবহারকারী" };

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা সনাক্ত করা যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    const existingConfig: IDCardBuilderConfig = meta.id_card_builder_config || DEFAULT_BUILDER_CONFIG;

    const mergedConfig: IDCardBuilderConfig = {
      ...existingConfig,
      ...config,
      fieldVisibility: {
        ...existingConfig.fieldVisibility,
        ...(config.fieldVisibility || {}),
      },
      editableMadrasaInfo: {
        ...(existingConfig.editableMadrasaInfo || {}),
        ...(config.editableMadrasaInfo || {}),
      },
      updated_at: new Date().toISOString(),
    };

    meta.id_card_builder_config = mergedConfig;

    const templates: IDCardTemplateConfig[] = meta.id_card_templates || DEFAULT_IDCARD_TEMPLATES;
    const currentTplIdx = templates.findIndex((t) => t.id === mergedConfig.template);
    if (currentTplIdx >= 0) {
      templates[currentTplIdx] = {
        ...templates[currentTplIdx],
        theme_color: mergedConfig.themeColor,
        field_visibility: mergedConfig.fieldVisibility,
        custom_instructions: mergedConfig.customInstructions || templates[currentTplIdx].custom_instructions,
        terms_and_conditions: mergedConfig.termsAndConditions || templates[currentTplIdx].terms_and_conditions,
      };
      meta.id_card_templates = templates;
    }

    const auditLogs: IDCardAuditLog[] = meta.id_card_audit_logs || [];
    auditLogs.unshift({
      id: `log_${Date.now()}`,
      madrasa_id: madrasaId,
      action: "CREATED",
      user_name: user.email?.split("@")[0] || "Admin",
      student_id: "SETTINGS",
      card_number: "BUILDER-CONFIG",
      details: `আইডি কার্ডের টেমপ্লেট (${mergedConfig.template}) ও ফিল্ড প্রদর্শন সেটিংস সফলভাবে আপডেট ও সংরক্ষণ করা হয়েছে।`,
      created_at: new Date().toISOString(),
    });
    meta.id_card_audit_logs = auditLogs;

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "মেটাডাটা ডাটাবেজে সংরক্ষণ করতে ব্যর্থ হয়েছে।" };
    }

    revalidatePath("/dashboard/academic/id-cards");
    revalidatePath("/dashboard/students");

    return {
      success: true,
      builderConfig: mergedConfig,
    };
  } catch (err: any) {
    console.error("Error saving ID card builder config:", err);
    return { error: err.message || "আইডি কার্ড সেটিংস সংরক্ষণ করতে ব্যর্থ হয়েছে।" };
  }
}

/**
 * Reset ID Card Builder Configuration to Default
 */
export async function resetIdCardBuilderConfig() {
  const __authz = await writeGuard("id_cards");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত ব্যবহারকারী" };

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা সনাক্ত করা যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);

    meta.id_card_builder_config = {
      ...DEFAULT_BUILDER_CONFIG,
      updated_at: new Date().toISOString(),
    };

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "রিসেট ডাটাবেজে সংরক্ষণ করতে ব্যর্থ হয়েছে।" };
    }

    revalidatePath("/dashboard/academic/id-cards");
    return {
      success: true,
      builderConfig: meta.id_card_builder_config,
    };
  } catch (err: any) {
    console.error("Error resetting ID card builder config:", err);
    return { error: err.message || "রিসেট করতে ব্যর্থ হয়েছে।" };
  }
}

/**
 * Public QR Code Student Verification Action
 * - Accepts ONLY the unguessable crypto verification_id token (NEVER predictable card_number)
 * - Strictly read-only: performs NO synchronous metadata write per public request
 * - Exposes ONLY safe minimal public verification data (no private guardian phone/address)
 */
export async function verifyStudentIdCard(verificationToken: string) {
  try {
    const cleanToken = String(verificationToken || "").trim();
    if (cleanToken.length < 16) {
      return {
        isValid: false,
        status: "INVALID",
        reason: "ভুল বা অকার্যকর কিউআর যাচাইকরণ টোকেন।",
      };
    }

    const adminClient = await createAdminClient();
    const { data: madrasas } = await adminClient
      .from("madrasas")
      .select("id, name, address, registration_no, metadata");

    if (!madrasas) {
      return {
        isValid: false,
        status: "INVALID",
        reason: "ভুল বা অকার্যকর কিউআর তথ্য।",
      };
    }

    let foundCard: StudentIDCard | null = null;
    let foundMadrasaName = "QawmiERP Madrasa";
    let foundMadrasaAddress = "";

    for (const m of madrasas as any[]) {
      const candidateLists: StudentIDCard[][] = [];
      if (m?.metadata && typeof m.metadata === "object" && Array.isArray(m.metadata.id_cards)) {
        candidateLists.push(m.metadata.id_cards);
      }
      if (typeof m?.registration_no === "string" && m.registration_no.trimStart().startsWith("{")) {
        try {
          const parsed = JSON.parse(m.registration_no);
          if (Array.isArray(parsed?.id_cards)) {
            candidateLists.push(parsed.id_cards);
          }
        } catch {}
      }

      for (const cards of candidateLists) {
        // STRICTLY match ONLY verification_id token (NEVER card_number!)
        const matched = cards.find(
          (c) => typeof c?.verification_id === "string" && c.verification_id === cleanToken,
        );
        if (matched) {
          foundCard = { ...matched };
          foundMadrasaName = m.name || "মাদরাসা";
          foundMadrasaAddress = m.address || "";
          break;
        }
      }
      if (foundCard) break;
    }

    if (!foundCard) {
      return {
        isValid: false,
        status: "INVALID",
        reason: "এই কিউআর কোডের বিপরীতে কোনো ভ্যালিড শিক্ষার্থী আইডি কার্ড পাওয়া যায়নি।",
      };
    }

    const nowIso = new Date().toISOString();
    const today = toDhakaDateString();
    let effectiveStatus = foundCard.status;
    if (effectiveStatus === "ACTIVE" && foundCard.expiry_date && foundCard.expiry_date < today) {
      effectiveStatus = "EXPIRED";
    }

    if (effectiveStatus !== "ACTIVE") {
      const statusMap: Record<string, string> = {
        EXPIRED: "কার্ডটির মেয়াদ শেষ হয়ে গেছে। (EXPIRED)",
        LOST: "কার্ডটি হারিয়ে যাওয়া হিসেবে রিপোর্টকৃত। (LOST)",
        DAMAGED: "কার্ডটি ক্ষতিগ্রস্ত হিসেবে চিহ্নিত। (DAMAGED)",
        BLOCKED: "আইডি কার্ডটি ব্লকড করা হয়েছে। (BLOCKED)",
        REVOKED: "আইডি কার্ডটি বাতিল করা হয়েছে। (REVOKED)",
        REISSUED: "কার্ডটি পূর্বে বাতিল করে নতুন আইডি রি-ইস্যু করা হয়েছে। (REISSUED)",
      };
      return {
        isValid: false,
        status: effectiveStatus,
        reason: statusMap[effectiveStatus] || foundCard.status_reason || "কার্ডটি সচল নয়।",
        cardNumber: foundCard.card_number,
        studentName: foundCard.snapshot.student_name,
        madrasaName: foundMadrasaName,
        verificationCount: foundCard.verification_count || 0,
        lastVerifiedAt: foundCard.last_verified_at,
      };
    }

    let verifiedPhotoUrl = foundCard.snapshot.photo_url || foundCard.photo_url;
    if (!verifiedPhotoUrl && foundCard.student_id) {
      try {
        const { data: stdRecord } = await adminClient
          .from("students")
          .select("photo_url")
          .eq("id", foundCard.student_id)
          .eq("madrasa_id", foundCard.madrasa_id)
          .maybeSingle();
        if (stdRecord?.photo_url) {
          verifiedPhotoUrl = stdRecord.photo_url;
        }
      } catch {}
    }

    return {
      isValid: true,
      status: "ACTIVE",
      student: {
        name: foundCard.snapshot.student_name,
        studentIdCode: foundCard.card_number,
        rollNumber: foundCard.snapshot.roll_number,
        className: foundCard.snapshot.class_name,
        sessionName: foundCard.snapshot.session_name,
        photoUrl: verifiedPhotoUrl,
        issueDate: foundCard.issue_date,
        expiryDate: foundCard.expiry_date,
        madrasaName: foundMadrasaName,
        madrasaAddress: foundMadrasaAddress,
      },
      verificationCount: foundCard.verification_count || 0,
      lastVerifiedAt: foundCard.last_verified_at,
      verifiedAt: nowIso,
    };
  } catch (err: any) {
    console.error("Error verifying QR card:", err);
    return {
      isValid: false,
      status: "ERROR",
      reason: "সার্ভার যাচাইকরণ ত্রুটি ঘটেছে।",
    };
  }
}
