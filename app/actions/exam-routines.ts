"use server";

import { writeGuard } from "@/lib/action-authorization";
import { assertExamUnlocked } from "@/lib/lock-guards";
import { hasRole, webIdentity } from "@/lib/portal/identity";
import { studentRoles } from "@/lib/portal/rules";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { promoteLegacyExamRoutines } from "@/lib/mobile-exam-guard";
import { revalidatePath } from "next/cache";
import { getAuthMadrasaId } from "./students";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidIsoDate(val: string): boolean {
  if (!ISO_DATE_RE.test(val)) return false;
  const d = new Date(`${val}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(val);
}

function normalizeComparableTime(val: string): string | null {
  const m = val.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = m[3] ? Number(m[3]) : 0;
  if (h < 0 || h > 23 || min < 0 || min > 59 || sec < 0 || sec > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export async function getExamRoutines(examId: string, classId?: string) {
  const identity = await webIdentity();
  if (!identity || hasRole(identity, studentRoles)) return [];

  const supabase = await createClient();
  let promotionRemaining: any[] = [];
  try {
    const adminClient = await createAdminClient();
    const promoted = await promoteLegacyExamRoutines(identity.tenant, adminClient);
    promotionRemaining = promoted.remaining;
  } catch {
    // Non-blocking fallback
  }

  let query = supabase
    .from("exam_routines")
    .select(`
      *,
      subject:subjects(name),
      class:classes(name)
    `)
    .eq("madrasa_id", identity.tenant)
    .eq("exam_id", examId);

  if (classId) {
    query = query.eq("class_id", classId);
  }

  const { data, error } = await query
    .order("exam_date", { ascending: true })
    .order("start_time", { ascending: true });

  const sqlRows = !error && Array.isArray(data) ? data : [];
  if (error) {
    console.error("Error fetching exam routines:", error);
  }

  // Surface any legacy routines that could not yet be promoted to SQL so they are never silently lost
  let legacyRows: any[] = [];
  try {
    const rawLegacy =
      promotionRemaining.length > 0
        ? promotionRemaining
        : (await getMadrasaMetadata(identity.tenant))?.exam_routines;
    if (Array.isArray(rawLegacy) && rawLegacy.length > 0) {
      const seenKeys = new Set(
        sqlRows.map(
          (r: any) =>
            `${r.exam_id}:${r.class_id}:${r.subject_id || ""}:${r.exam_date}`
        )
      );
      legacyRows = rawLegacy
        .filter((r: any) => {
          if (!r || typeof r !== "object") return false;
          if (String(r.exam_id || "") !== String(examId)) return false;
          if (classId && String(r.class_id || "") !== String(classId)) return false;
          const key = `${r.exam_id}:${r.class_id}:${r.subject_id || ""}:${r.exam_date}`;
          return !seenKeys.has(key);
        })
        .map((r: any) => ({ ...r, _legacy_metadata: true }));
    }
  } catch {
    // Non-blocking fallback
  }

  const combined = [...sqlRows, ...legacyRows];
  combined.sort((a: any, b: any) => {
    const dc = String(a.exam_date || "").localeCompare(String(b.exam_date || ""));
    if (dc !== 0) return dc;
    return String(a.start_time || "").localeCompare(String(b.start_time || ""));
  });
  return combined;
}

export async function saveExamRoutine(data: {
  exam_id: string;
  class_id: string;
  subject_id?: string;
  subject_name?: string;
  exam_date: string;
  start_time: string;
  end_time: string;
  room_number: string;
}) {
  const __authz = await writeGuard("examsAdmin");
  if (!__authz.allowed) return __authz.fallback;

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "Unauthorized" };
  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { error: "মাদরাসার তথ্য পাওয়া যায়নি।" };

  const examId = String(data.exam_id || "").trim();
  const classId = String(data.class_id || "").trim();
  const examDate = String(data.exam_date || "").trim();
  const startTime = String(data.start_time || "").trim();
  const endTime = String(data.end_time || "").trim();
  const roomNumber = String(data.room_number || "").trim();

  if (!examId || !classId) {
    return { error: "পরীক্ষা এবং জামাত নির্বাচন আবশ্যক।" };
  }
  if (!isValidIsoDate(examDate)) {
    return { error: "পরীক্ষার তারিখ সঠিক নয় (YYYY-MM-DD)।" };
  }
  if (!startTime || !endTime) {
    return { error: "শুরুর সময় এবং শেষের সময় আবশ্যক।" };
  }
  const normStart = normalizeComparableTime(startTime);
  const normEnd = normalizeComparableTime(endTime);
  if (!normStart || !normEnd) {
    return { error: "শুরুর সময় ও শেষের সময়ের ফরম্যাট সঠিক নয় (HH:MM)।" };
  }
  if (normStart >= normEnd) {
    return { error: "শেষের সময় শুরুর সময়ের পরে হতে হবে।" };
  }

  const lockCheck = await assertExamUnlocked(madrasaId, examId, "পরীক্ষার রুটিন সংরক্ষণ");
  if (lockCheck.locked) return { error: lockCheck.error, code: lockCheck.code };

  const [{ data: examRow }, { data: classRow }] = await Promise.all([
    supabase.from("exams").select("id").eq("madrasa_id", madrasaId).eq("id", examId).maybeSingle(),
    supabase.from("classes").select("id").eq("madrasa_id", madrasaId).eq("id", classId).maybeSingle(),
  ]);
  if (!examRow || !classRow) {
    return { error: "পরীক্ষা বা জামাত আপনার মাদ্রাসায় পাওয়া যায়নি।" };
  }

  let finalSubjectId = data.subject_id?.trim();
  const isUUID = !!finalSubjectId && UUID_RE.test(finalSubjectId);

  if (isUUID && finalSubjectId) {
    const { data: existingSub } = await supabase
      .from("subjects")
      .select("id")
      .eq("madrasa_id", madrasaId)
      .eq("id", finalSubjectId)
      .maybeSingle();
    if (!existingSub) {
      return { error: "নির্বাচিত বিষয়টি আপনার মাদ্রাসায় পাওয়া যায়নি।" };
    }
  } else {
    const searchName = (data.subject_name || finalSubjectId || "").trim();
    if (!searchName) {
      return { error: "বিষয় নির্বাচন আবশ্যক" };
    }

    const { data: existingSub } = await supabase
      .from("subjects")
      .select("id")
      .eq("madrasa_id", madrasaId)
      .ilike("name", searchName)
      .limit(1)
      .maybeSingle();

    if (existingSub?.id) {
      finalSubjectId = existingSub.id;
    } else {
      const adminClient = await createAdminClient();
      const { data: newSub, error: subErr } = await adminClient
        .from("subjects")
        .insert({
          madrasa_id: madrasaId,
          name: searchName,
        })
        .select("id")
        .single();

      if (subErr || !newSub?.id) {
        return { error: subErr?.message || "বিষয় তৈরি করা যায়নি।" };
      }
      finalSubjectId = newSub.id;
    }
  }

  // Promote any legacy metadata routines into SQL before duplicate/overlap checks
  let remainingLegacy: any[] = [];
  try {
    const adminClient = await createAdminClient();
    const promoted = await promoteLegacyExamRoutines(madrasaId, adminClient);
    remainingLegacy = promoted.remaining;
  } catch {
    // Non-blocking
  }

  let dupQuery = supabase
    .from("exam_routines")
    .select("id")
    .eq("madrasa_id", madrasaId)
    .eq("exam_id", examId)
    .eq("class_id", classId)
    .eq("exam_date", examDate);
  if (finalSubjectId) {
    dupQuery = dupQuery.eq("subject_id", finalSubjectId);
  }
  const { data: dupRows, error: dupErr } = await dupQuery;
  if (dupErr) return { error: dupErr.message };
  const legacyDup = remainingLegacy.some(
    (r: any) =>
      String(r?.exam_id || "") === examId &&
      String(r?.class_id || "") === classId &&
      String(r?.exam_date || "") === examDate &&
      (!finalSubjectId || String(r?.subject_id || "") === finalSubjectId)
  );
  if ((dupRows && dupRows.length > 0) || legacyDup) {
    return { error: "একই পরীক্ষা, জামাত, বিষয় ও তারিখে রুটিন ইতিমধ্যে সংরক্ষিত আছে।" };
  }

  // Overlap check: prevent double-booking same class or same physical room on the same exam_date
  const { data: sameDateRows, error: sameDateErr } = await supabase
    .from("exam_routines")
    .select("id, class_id, start_time, end_time, room_number")
    .eq("madrasa_id", madrasaId)
    .eq("exam_date", examDate);
  if (sameDateErr) return { error: sameDateErr.message };

  const allSameDateRows = [
    ...(sameDateRows || []),
    ...remainingLegacy.filter((r: any) => String(r?.exam_date || "") === examDate),
  ];

  const normRoom = roomNumber.toLowerCase();
  for (const row of allSameDateRows) {
    const otherStart = normalizeComparableTime(String(row.start_time || ""));
    const otherEnd = normalizeComparableTime(String(row.end_time || ""));
    if (!otherStart || !otherEnd) continue;
    if (!(normStart < otherEnd && otherStart < normEnd)) continue;

    if (String(row.class_id) === classId) {
      return { error: "একই তারিখে ও সময়ে এই জামাতের অন্য একটি পরীক্ষা ইতিমধ্যে নির্ধারিত আছে।" };
    }
    if (normRoom && String(row.room_number || "").trim().toLowerCase() === normRoom) {
      return { error: "একই তারিখে ও সময়ে এই কক্ষে অন্য একটি পরীক্ষা ইতিমধ্যে নির্ধারিত আছে।" };
    }
  }

  const { data: inserted, error } = await supabase
    .from("exam_routines")
    .insert({
      exam_id: examId,
      class_id: classId,
      subject_id: finalSubjectId,
      exam_date: examDate,
      start_time: startTime,
      end_time: endTime,
      room_number: roomNumber,
      madrasa_id: madrasaId,
    })
    .select("id")
    .single();

  if (error) {
    console.error("Error saving exam routine:", error);
    return { error: error.message };
  }

  await __authz.logAudit({
    action: "EXAM_ROUTINE_CREATED",
    entityType: "exam_routine",
    entityId: inserted?.id || examId,
    entityLabel: `${examDate} (${startTime} - ${endTime})`,
    summary: `পরীক্ষার রুটিন যুক্ত করা হয়েছে (${examDate}, ${startTime}-${endTime})।`,
    newValue: {
      exam_id: examId,
      class_id: classId,
      subject_id: finalSubjectId,
      exam_date: examDate,
      start_time: startTime,
      end_time: endTime,
      room_number: roomNumber,
    },
    severity: "INFO",
  });

  revalidatePath("/dashboard/exams");
  revalidatePath(`/dashboard/exams/${examId}`);
  revalidatePath(`/dashboard/exams/${examId}/routine`);
  return { success: true };
}

export async function deleteExamRoutine(id: string, examId: string) {
  const __authz = await writeGuard("examsAdmin");
  if (!__authz.allowed) return __authz.fallback;

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "Unauthorized" };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { error: "Madrasa not found" };

  try {
    const adminClient = await createAdminClient();
    await promoteLegacyExamRoutines(madrasaId, adminClient);
  } catch {
    // Non-blocking
  }

  const { data: existing, error: fetchErr } = await supabase
    .from("exam_routines")
    .select("id, exam_id, exam_date, start_time, end_time")
    .eq("id", id)
    .eq("madrasa_id", madrasaId)
    .maybeSingle();

  if (fetchErr) return { error: fetchErr.message };
  if (!existing) {
    // Fallback: delete unpromoted legacy metadata routine if present
    const meta = await getMadrasaMetadata(madrasaId, true);
    const legacyList = Array.isArray((meta as any)?.exam_routines)
      ? (meta as any).exam_routines
      : [];
    const legacyTarget = legacyList.find((r: any) => String(r?.id || "") === String(id));
    if (!legacyTarget) return { error: "রুটিনটি খুঁজে পাওয়া যায়নি।" };

    const legacyExamId = String(legacyTarget.exam_id || examId);
    const legacyLock = await assertExamUnlocked(
      madrasaId,
      legacyExamId,
      "পরীক্ষার রুটিন মুছে ফেলা"
    );
    if (legacyLock.locked) return { error: legacyLock.error, code: legacyLock.code };

    const nextLegacy = legacyList.filter((r: any) => String(r?.id || "") !== String(id));
    const saved =
      nextLegacy.length === 0
        ? (delete (meta as any).exam_routines,
          await saveMadrasaMetadata(madrasaId, meta, { deleteKeys: ["exam_routines"] }))
        : ((meta as any).exam_routines = nextLegacy,
          await saveMadrasaMetadata(madrasaId, meta));
    if (!saved) return { error: "রুটিনটি মুছে ফেলা যায়নি।" };

    await __authz.logAudit({
      action: "EXAM_ROUTINE_DELETED",
      entityType: "exam_routine",
      entityId: id,
      entityLabel: legacyTarget.exam_date || id,
      summary: `পরীক্ষার রুটিন (${legacyTarget.exam_date || id}) মুছে ফেলা হয়েছে।`,
      oldValue: legacyTarget,
      severity: "WARNING",
    });

    revalidatePath("/dashboard/exams");
    revalidatePath(`/dashboard/exams/${legacyExamId}`);
    revalidatePath(`/dashboard/exams/${legacyExamId}/routine`);
    return { success: true };
  }

  const targetExamId = existing.exam_id || examId;
  const lockCheck = await assertExamUnlocked(madrasaId, targetExamId, "পরীক্ষার রুটিন মুছে ফেলা");
  if (lockCheck.locked) return { error: lockCheck.error, code: lockCheck.code };

  const { data: deletedRows, error } = await supabase
    .from("exam_routines")
    .delete()
    .eq("id", id)
    .eq("madrasa_id", madrasaId)
    .select("id");

  if (error) {
    console.error("Error deleting exam routine:", error);
    return { error: error.message };
  }
  if (!deletedRows || deletedRows.length === 0) {
    return { error: "রুটিনটি মুছে ফেলা যায়নি (রেকর্ড পাওয়া যায়নি)।" };
  }

  await __authz.logAudit({
    action: "EXAM_ROUTINE_DELETED",
    entityType: "exam_routine",
    entityId: id,
    entityLabel: existing.exam_date || id,
    summary: `পরীক্ষার রুটিন (${existing.exam_date || id}) মুছে ফেলা হয়েছে।`,
    oldValue: existing,
    severity: "WARNING",
  });

  revalidatePath("/dashboard/exams");
  revalidatePath(`/dashboard/exams/${targetExamId}`);
  revalidatePath(`/dashboard/exams/${targetExamId}/routine`);
  return { success: true };
}

export async function publishExamRoutineNotice(
  examId: string,
  options?: { target_audience?: string; custom_note?: string; custom_title?: string }
) {
  const __authz = await writeGuard("examsAdmin");
  if (!__authz.allowed) return __authz.fallback;

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "অননুমোদিত অ্যাক্সেস (Unauthorized)" };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি" };

  // Fetch exam info scoped to tenant
  const { data: exam, error: examError } = await supabase
    .from("exams")
    .select("title, year")
    .eq("id", examId)
    .eq("madrasa_id", madrasaId)
    .single();

  if (examError || !exam) {
    return { error: "পরীক্ষার তথ্য পাওয়া যায়নি" };
  }

  // Fetch routines
  const routines = await getExamRoutines(examId);
  if (!routines || routines.length === 0) {
    return { error: "রুটিনে কোনো বিষয় এন্ট্রি করা হয়নি। অনুগ্রহ করে আগে অন্তত একটি রুটিন যুক্ত করুন।" };
  }

  const daysBangla = ["রবিবার", "সোমবার", "মঙ্গলবার", "বুধবার", "বৃহস্পতিবার", "শুক্রবার", "শনিবার"];
  const title = options?.custom_title || `${exam.title} (${exam.year}) - পরীক্ষার রুটিন ও সময়সূচি`;

  let scheduleText = `আসসালামু আলাইকুম,\n\nসম্মানিত শিক্ষক, অভিভাবক ও ছাত্রবৃন্দ,\n'${exam.title} (${exam.year})'-এর পরীক্ষার সময়সূচি ও কক্ষ বণ্টন প্রকাশ করা হলো:\n\n`;
  scheduleText += `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
  scheduleText += `📅 পরীক্ষার সময়সূচি তালিকা:\n`;
  scheduleText += `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;

  routines.forEach((r, idx) => {
    let dayName = "";
    if (r.exam_date) {
      const d = new Date(r.exam_date + "T00:00:00");
      if (!isNaN(d.getTime())) {
        dayName = daysBangla[d.getDay()] || "";
      }
    }
    const dateFormatted = dayName ? `${r.exam_date} (${dayName})` : r.exam_date;
    const timeFormatted = `${r.start_time || ""} - ${r.end_time || ""}`;
    const className = (r.class as any)?.name || "সকল জামাত";
    const subjectName = (r.subject as any)?.name || "বিষয়";
    const room = r.room_number ? ` | কক্ষ নং: ${r.room_number}` : "";

    scheduleText += `${idx + 1}. তারিখ: ${dateFormatted}\n   সময়: ${timeFormatted}\n   জামাত: ${className} | বিষয়: ${subjectName}${room}\n\n`;
  });

  if (options?.custom_note) {
    scheduleText += `\n📌 বিশেষ দ্রষ্টব্য:\n${options.custom_note}\n\n`;
  } else {
    scheduleText += `\n📌 বিশেষ নির্দেশনাবলী:\n- সকল পরীক্ষার্থীকে পরীক্ষা শুরুর ১৫ মিনিট পূর্বে স্ব-স্ব পরীক্ষা কক্ষে উপস্থিত থাকার জন্য নির্দেশ দেওয়া হচ্ছে।\n- প্রবেশপত্র সাথে আনা বাধ্যতামূলক।\n\n`;
  }

  scheduleText += `ধন্যবাদ,\nমাদরাসা কর্তৃপক্ষ`;

  const ALLOWED_AUDIENCES = new Set(["All", "Students", "Teachers", "Parents", "Staff"]);
  const rawAudience = String(options?.target_audience || "All").trim();
  const targetAudience = ALLOWED_AUDIENCES.has(rawAudience) ? rawAudience : "All";

  // Duplicate notice guard: prevent publishing an identical routine notice repeatedly
  const { data: existingNotices } = await supabase
    .from("notices")
    .select("id, content")
    .eq("madrasa_id", madrasaId)
    .eq("title", title)
    .eq("target_audience", targetAudience)
    .limit(5);
  if (
    Array.isArray(existingNotices) &&
    existingNotices.some((n: any) => String(n.content || "").trim() === scheduleText.trim())
  ) {
    return { error: "এই পরীক্ষার রুটিন নোটিশটি ইতিমধ্যেই প্রকাশ করা হয়েছে।" };
  }

  const { error: insertError } = await supabase.from("notices").insert({
    madrasa_id: madrasaId,
    title,
    content: scheduleText,
    target_audience: targetAudience,
  });

  if (insertError) {
    console.error("Error publishing notice:", insertError);
    return { error: insertError.message };
  }

  await __authz.logAudit({
    action: "EXAM_ROUTINE_NOTICE_PUBLISHED",
    entityType: "exam_routine",
    entityId: examId,
    entityLabel: title,
    summary: `পরীক্ষার রুটিন নোটিশ বোর্ডে প্রকাশ করা হয়েছে: "${title}"।`,
    metadata: { target_audience: targetAudience, routine_count: routines.length },
    severity: "INFO",
  });

  revalidatePath("/dashboard/communication/notices");
  revalidatePath("/portal/notices");
  revalidatePath("/teacher-portal/notices");
  revalidatePath(`/dashboard/exams/${examId}/routine`);

  return { success: true, message: "পরীক্ষার রুটিন সফলভাবে নোটিশ বোর্ডে প্রকাশ করা হয়েছে!" };
}
