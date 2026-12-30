"use server";
import {rows} from '@/lib/portal/queries';
import {getPortalStudentData} from '@/lib/portal-data';
import { portalHolidays, holidayApplies, validDate } from '@/lib/portal/rules';

import { toDhakaDateString, getDhakaYear } from "@/lib/date-utils";
import { writeGuard } from "@/lib/action-authorization";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { getAuthMadrasaId } from "./students";
import { getMadrasaMetadata, saveMadrasaMetadata, AcademicHoliday } from "@/lib/sessions";
import { ensureAutoHolidayAttendanceForRange } from "@/lib/automation/attendance-cron-service";
import { softDeleteRows } from "@/lib/soft-delete";

/**
 * Safely resolves the current authenticated user and their madrasaId,
 * with fallback to the primary/active madrasa if auth session is ambiguous.
 */
async function resolveCurrentMadrasaId(): Promise<{ madrasaId: string | null; user: any | null }> {
  let madrasaId: string | null = null;
  let user: any = null;

  try {
    const supabase = await createClient();
    user = await getAuthUser(supabase);
    if (user) {
      madrasaId = await getAuthMadrasaId(supabase, user);
    }
  } catch (err) {
    console.warn("Auth check in resolveCurrentMadrasaId:", err);
  }

  // P2-Fix: first-madrasa fallback সরানো — প্রতিটি caller-এ !madrasaId fail-closed আছে
  return { madrasaId, user };
}

/**
 * Automatically syncs a holiday notice with the public.notices table
 * so that guardians and teachers see it instantly in their portals.
 */
async function syncHolidayNotice(holiday: AcademicHoliday, madrasaId: string) {
  try {
    const admin = await createAdminClient();
    const noticeTag = `[HOLIDAY_REF:${holiday.id}]`;

    if (!holiday.publish_to_portal || holiday.is_archived) {
      // If holiday is archived or unpublished, deactivate the notice
      await admin
        .from("notices")
        .update({ is_active: false })
        .eq("madrasa_id", madrasaId)
        .ilike("content", `%${noticeTag}%`);
      return;
    }

    const noticeTitle = `ছুটির বিজ্ঞপ্তি: ${holiday.title}`;
    const reopenTimeStr = holiday.reopen_time ? ` (${holiday.reopen_time})` : "";
    const reopenNotice = holiday.reopen_date
      ? `\n\nছুটি শেষে মাদরাসা পুনরায় খোলার তারিখ: ${holiday.reopen_date} খ্রিষ্টাব্দ${reopenTimeStr}`
      : "";
    const noticeContent = `এতদ্বারা সম্মানিত অভিভাবক, শিক্ষক ও শিক্ষার্থীদের অবগতির জন্য জানানো যাচ্ছে যে, "${holiday.title}" উপলক্ষে আগামী ${holiday.start_date} হতে ${holiday.end_date} পর্যন্ত মোট ${holiday.total_days || 1} দিন মাদরাসার যাবতীয় পাঠদান কার্যক্রম বন্ধ থাকবে।${reopenNotice}${holiday.description ? `\n\nবিশেষ নির্দেশনাবলী: ${holiday.description}` : ""}\n\nছুটিকালীন সময়ে শিক্ষার্থীদের নিয়মিত পাঁচ ওয়াক্ত নামায আদায়, কুরআন তিলাওয়াত ও পড়াশোনা বজায় রাখার জন্য অভিভাবকদের বিশেষভাবে অনুরোধ করা হলো।\n\n${noticeTag}`;

    const { data: existingNotices } = await admin
      .from("notices")
      .select("id")
      .eq("madrasa_id", madrasaId)
      .ilike("content", `%${noticeTag}%`)
      .limit(1);

    if (existingNotices && existingNotices.length > 0) {
      await admin
        .from("notices")
        .update({
          title: noticeTitle,
          content: noticeContent,
          target_audience: "All",
          is_active: true,
        })
        .eq("id", existingNotices[0].id);
    } else {
      await admin
        .from("notices")
        .insert({
          madrasa_id: madrasaId,
          title: noticeTitle,
          content: noticeContent,
          target_audience: "All",
          is_active: true,
        });
    }
  } catch (syncErr) {
    console.warn("syncHolidayNotice warning:", syncErr);
  }
}

/**
 * Permanently removes synced holiday notice from the public.notices table
 */
async function deleteHolidayNotice(holidayId: string, madrasaId: string) {
  try {
    const admin = await createAdminClient();
    const noticeTag = `[HOLIDAY_REF:${holidayId}]`;
    const { data: candidates } = await admin
      .from("notices")
      .select("id, content")
      .eq("madrasa_id", madrasaId)
      .ilike("content", `%${noticeTag}%`);
    const matchedIds = (candidates || [])
      .filter((row: any) => String(row?.content || "").includes(noticeTag))
      .map((row: any) => row.id)
      .filter(Boolean);
    if (matchedIds.length > 0) {
      await softDeleteRows(admin, "notices", (q) =>
        q.eq("madrasa_id", madrasaId).in("id", matchedIds),
      );
    }
  } catch (err) {
    console.warn("deleteHolidayNotice warning:", err);
  }
}

/**
 * Safely generates all dates between startDate and endDate (inclusive, YYYY-MM-DD)
 */
function getDatesInRange(startDate: string, endDate: string): string[] {
  try {
    const dates: string[] = [];
    const [sy, sm, sd] = startDate.split("-").map(Number);
    const [ey, em, ed] = endDate.split("-").map(Number);
    const curr = new Date(sy, sm - 1, sd);
    const end = new Date(ey, em - 1, ed);

    let guard = 0;
    while (curr <= end && guard < 75) {
      const y = curr.getFullYear();
      const m = String(curr.getMonth() + 1).padStart(2, "0");
      const d = String(curr.getDate()).padStart(2, "0");
      dates.push(`${y}-${m}-${d}`);
      curr.setDate(curr.getDate() + 1);
      guard++;
    }
    return dates;
  } catch {
    return [startDate];
  }
}

/**
 * Automatically records and persists attendance as "Leave" (ছুটি)
 * for students and staff for all dates within an academic holiday.
 */
export async function syncHolidayAttendanceRecords({
  madrasaId,
  startDate,
  endDate,
  applicableTo = "all",
  applicableClasses = [],
}: {
  madrasaId: string;
  startDate: string;
  endDate: string;
  applicableTo?: string;
  applicableClasses?: string[];
}) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("holidays");
    if (!__authz.allowed) return __authz.fallback;
    if (__authz.madrasaId!==madrasaId) return {error:'অনুমতি নেই।'};
  }

  try {
    const admin = await createAdminClient();
    const dates = getDatesInRange(startDate, endDate);
    if (dates.length === 0) return { success: true, count: 0 };

    // CRITICAL: Attendance records can only be recorded for dates that have already arrived or occurred.
    // Future dates cannot have attendance records, otherwise future holiday leaves will corrupt
    // all live attendance rate calculations, pie charts, and monthly reports.
    const today = toDhakaDateString();
    const eligibleDates = dates.filter((d) => d <= today);
    if (eligibleDates.length === 0) return { success: true, count: 0 };

    // 1. Auto-mark student attendance via the unified idempotent, session-scoped routine
    //    (preserves existing human marks, adds holiday notes, and writes audit logs).
    const meta = await getMadrasaMetadata(madrasaId, true);
    await ensureAutoHolidayAttendanceForRange({
      madrasaId,
      startDate,
      endDate,
      today,
      meta,
      trigger: "holiday_sync",
    });

    // A class/department closure is not staff-wide leave.
    const teachers = applicableTo==='all' ? await rows(()=>admin.from('teachers').select('id').eq('madrasa_id',madrasaId)) : [];

    // 4. Upsert teacher attendance as Leave
    if (teachers && teachers.length > 0) {
      const teacherRecords: {
        madrasa_id: string;
        teacher_id: string;
        date: string;
        status: string;
      }[] = [];

      for (const d of eligibleDates) {
        for (const t of teachers) {
          teacherRecords.push({
            madrasa_id: madrasaId,
            teacher_id: t.id,
            date: d,
            status: "Leave",
          });
        }
      }

      for (let i = 0; i < teacherRecords.length; i += 250) {
        const chunk = teacherRecords.slice(i, i + 250);
        const {error} = await admin
          .from("teacher_attendance")
          .upsert(chunk, { onConflict: "teacher_id, date", ignoreDuplicates:true });
        if (error) throw error;
      }
    }

    return { success: true, count: eligibleDates.length };
  } catch (err) {
    console.error("syncHolidayAttendanceRecords error:", err);
    return { error: "স্বয়ংক্রিয় ছুটির হাজিরা সংরক্ষণে সমস্যা হয়েছে।" };
  }
}

/**
 * Clean up auto-generated leave attendance records when a holiday is deleted
 */
export async function cleanupHolidayAttendanceRecords({
  madrasaId,
  startDate,
  endDate,
}: {
  madrasaId: string;
  startDate: string;
  endDate: string;
}) {
  {
    const __authz = await writeGuard("holidays");
    if (!__authz.allowed) return __authz.fallback;
    if (!madrasaId || __authz.madrasaId !== madrasaId) {
      return { error: "অন্য প্রতিষ্ঠানের ছুটির হাজিরা পরিষ্কার করার অনুমতি নেই।" };
    }
  }

  try {
    const admin = await createAdminClient();
    const dates = getDatesInRange(startDate, endDate);
    if (dates.length === 0) return { success: true };

    const { error: stuErr } = await softDeleteRows(admin, "attendance", (q) =>
      q
        .eq("madrasa_id", madrasaId)
        .eq("status", "Leave")
        .is("leave_request_id", null)
        .ilike("notes", "স্বয়ংক্রিয় ছুটি%")
        .in("date", dates),
    );
    if (stuErr) {
      console.error("cleanupHolidayAttendanceRecords student error:", stuErr);
      return { error: "ছুটির হাজিরা পরিষ্কার করতে সমস্যা হয়েছে।" };
    }

    const { error: tchErr } = await admin
      .from("teacher_attendance")
      .delete()
      .eq("madrasa_id", madrasaId)
      .eq("status", "Leave")
      .is("leave_request_id", null)
      .in("date", dates);
    if (tchErr) {
      console.error("cleanupHolidayAttendanceRecords teacher error:", tchErr);
      return { error: "শিক্ষক ছুটির হাজিরা পরিষ্কার করতে সমস্যা হয়েছে।" };
    }
    return { success: true };
  } catch (err) {
    console.warn("cleanupHolidayAttendanceRecords warning:", err);
    return { error: "ছুটির হাজিরা পরিষ্কার করতে সমস্যা হয়েছে।" };
  }
}

/**
 * Bulk sync all active academic holidays to the attendance tables
 */
export async function syncAllAcademicHolidaysAttendance() {
  {
    const __authz = await writeGuard("holidays");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const { madrasaId, user } = await resolveCurrentMadrasaId();
    if (!user) return { error: "অননুমোদিত" };
    if (!madrasaId) return { error: "মাদরাসা তথ্য পাওয়া যায়নি" };

    const meta = await getMadrasaMetadata(madrasaId);
    const holidays = (meta.academic_holidays || []).filter((h) => !h.is_archived);

    let totalSyncedDays = 0;
    for (const h of holidays) {
      const res = await syncHolidayAttendanceRecords({
        madrasaId,
        startDate: h.start_date,
        endDate: h.end_date,
        applicableTo: h.applicable_to,
        applicableClasses: h.applicable_classes,
      });
      if (res?.count) totalSyncedDays += res.count;
    }

    revalidatePath("/dashboard/attendance");
    revalidatePath("/dashboard/attendance/students");
    revalidatePath("/dashboard/attendance/teachers");
    revalidatePath("/dashboard/attendance/holidays");
    revalidatePath("/dashboard/attendance/reports");
    revalidatePath("/portal/attendance");

    return {
      success: true,
      message: `${holidays.length}টি একাডেমিক ছুটির মোট ${totalSyncedDays} দিনের হাজিরা স্বয়ংক্রিয়ভাবে "ছুটি (Leave)" হিসেবে সেভ করা হয়েছে!`,
    };
  } catch (err: any) {
    console.error("syncAllAcademicHolidaysAttendance error:", err);
    return { error: err.message || "হাজিরা সিঙ্ক ব্যর্থ হয়েছে।" };
  }
}

/**
 * Calculates total inclusive days between start and end date
 */
function calculateDays(start: string, end: string): number {
  try {
    const s = new Date(start);
    const e = new Date(end);
    const diffTime = Math.abs(e.getTime() - s.getTime());
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
    return diffDays > 0 ? diffDays : 1;
  } catch {
    return 1;
  }
}

/**
 * Computes status of a holiday based on current date
 */
function computeHolidayStatus(startDate: string, endDate: string): "upcoming" | "ongoing" | "completed" {
  const today = toDhakaDateString();
  if (today < startDate) return "upcoming";
  if (today > endDate) return "completed";
  return "ongoing";
}

/**
 * Fetch all holidays for current madrasa
 */
export async function getAcademicHolidays(includeArchived = false) {
  {
    const __authz = await writeGuard("holidaysRead");
    if (!__authz.allowed) return [];
  }

  try {
    const { madrasaId } = await resolveCurrentMadrasaId();
    if (!madrasaId) return [];

    const meta = await getMadrasaMetadata(madrasaId);
    let holidays = meta.academic_holidays || [];

    if (!includeArchived) {
      holidays = holidays.filter((h) => !h.is_archived);
    }

    // Sort by start_date descending (newest first)
    return holidays
      .map((h) => ({
        ...h,
        total_days: h.total_days || calculateDays(h.start_date, h.end_date),
        status: computeHolidayStatus(h.start_date, h.end_date),
      }))
      .sort((a, b) => new Date(b.start_date).getTime() - new Date(a.start_date).getTime());
  } catch (err) {
    console.error("getAcademicHolidays error:", err);
    return [];
  }
}

/**
 * Get a single holiday by ID
 */
export async function getAcademicHolidayById(id: string) {
  if (!id || typeof id !== "string") return null;
  try {
    const holidays = await getAcademicHolidays(true);
    return holidays.find((h) => h.id === id) || null;
  } catch (err) {
    console.error("getAcademicHolidayById error:", err);
    return null;
  }
}

/**
 * Create a new academic holiday / vacation
 */
export async function createAcademicHoliday(payload: Omit<AcademicHoliday, "id" | "created_at" | "total_days">) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("holidays");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const { madrasaId, user } = await resolveCurrentMadrasaId();
    if (!madrasaId) return { error: "মাদরাসা খুঁজে পাওয়া যায়নি।" };

    if (!payload.title?.trim()) {
      return { error: "ছুটির শিরোনাম অবশ্যই প্রদান করতে হবে।" };
    }
    if (!payload.start_date || !payload.end_date) {
      return { error: "শুরু ও শেষ তারিখ সঠিকভাবে নির্ধারণ করুন।" };
    }
    if (payload.start_date > payload.end_date) {
      return { error: "শেষ তারিখ অবশ্যই শুরু তারিখের সমান বা পরবর্তী হতে হবে।" };
    }

    const meta = await getMadrasaMetadata(madrasaId);
    if (!meta.academic_holidays) {
      meta.academic_holidays = [];
    }

    let creatorName = "কর্তৃপক্ষ";
    if (user?.id) {
      try {
        const supabase = await createClient();
        const { data: userData } = await supabase
          .from("users")
          .select("full_name, email")
          .eq("id", user.id)
          .single();
        if (userData?.full_name || userData?.email) {
          creatorName = userData.full_name || userData.email;
        }
      } catch (uErr) {
        console.warn("Could not fetch user name for creator:", uErr);
      }
    }

    const totalDays = calculateDays(payload.start_date, payload.end_date);

    const newHoliday: AcademicHoliday = {
      id: `hol_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      title: payload.title.trim(),
      category: payload.category || "general",
      start_date: payload.start_date,
      end_date: payload.end_date,
      total_days: totalDays,
      reopen_date: payload.reopen_date || undefined,
      reopen_time: payload.reopen_time?.trim() || undefined,
      applicable_to: payload.applicable_to || "all",
      applicable_classes: payload.applicable_classes || [],
      description: payload.description?.trim() || "",
      notice_number: payload.notice_number?.trim() || "",
      publish_to_portal: payload.publish_to_portal !== false,
      created_at: new Date().toISOString(),
      created_by: creatorName,
      is_archived: false,
    };

    meta.academic_holidays.push(newHoliday);

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "ছুটির তথ্য সংরক্ষণ করা সম্ভব হয়নি।" };
    }

    // Auto-sync notice with public.notices table for Guardian & Student Portal safely
    try {
      await syncHolidayNotice(newHoliday, madrasaId);
    } catch (nErr) {
      console.warn("syncHolidayNotice in create warning:", nErr);
    }

    // Automatically save holiday attendance as "Leave" for students & staff safely
    try {
      await syncHolidayAttendanceRecords({
        madrasaId,
        startDate: newHoliday.start_date,
        endDate: newHoliday.end_date,
        applicableTo: newHoliday.applicable_to,
        applicableClasses: newHoliday.applicable_classes,
      });
    } catch (aErr) {
      console.warn("syncHolidayAttendanceRecords in create warning:", aErr);
    }

    try {
      revalidatePath("/dashboard/attendance");
      revalidatePath("/dashboard/attendance/students");
      revalidatePath("/dashboard/attendance/teachers");
      revalidatePath("/dashboard/attendance/holidays");
      revalidatePath("/dashboard/academic/routine");
      revalidatePath("/dashboard/communication/notices");
      revalidatePath("/portal/holidays");
      revalidatePath("/portal/notices");
      revalidatePath("/portal/leave");
      revalidatePath("/portal");
    } catch (rErr) {
      console.warn("revalidatePath error:", rErr);
    }

    return { success: true, holiday: newHoliday };
  } catch (err: any) {
    console.error("createAcademicHoliday error:", err);
    return { error: err.message || "ছুটি তৈরিতে ত্রুটি হয়েছে।" };
  }
}

/**
 * Update an existing academic holiday
 */
export async function updateAcademicHoliday(id: string, payload: Partial<AcademicHoliday>) {
  {
    const __authz = await writeGuard("holidays");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const { madrasaId } = await resolveCurrentMadrasaId();
    if (!madrasaId) return { error: "মাদরাসা খুঁজে পাওয়া যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    if (!meta.academic_holidays || !Array.isArray(meta.academic_holidays)) {
      return { error: "ছুটির তালিকা পাওয়া যায়নি।" };
    }

    const index = meta.academic_holidays.findIndex((h) => h.id === id);
    if (index === -1) {
      return { error: "ছুটির রেকর্ডটি খুঁজে পাওয়া যায়নি।" };
    }

    const existing = meta.academic_holidays[index];
    const startDate =
      payload.start_date !== undefined ? String(payload.start_date) : existing.start_date;
    const endDate =
      payload.end_date !== undefined ? String(payload.end_date) : existing.end_date;

    if (!validDate(startDate) || !validDate(endDate)) {
      return { error: "শুরু ও শেষ তারিখ সঠিকভাবে নির্ধারণ করুন (YYYY-MM-DD)।" };
    }
    if (startDate > endDate) {
      return { error: "শেষ তারিখ অবশ্যই শুরু তারিখের সমান বা পরবর্তী হতে হবে।" };
    }
    if (payload.reopen_date !== undefined && payload.reopen_date !== "" && !validDate(String(payload.reopen_date))) {
      return { error: "পুনরায় খোলার তারিখ সঠিক ফরম্যাটে হতে হবে (YYYY-MM-DD)।" };
    }
    if (payload.title !== undefined && !String(payload.title).trim()) {
      return { error: "ছুটির শিরোনাম অবশ্যই প্রদান করতে হবে।" };
    }

    const totalDays = calculateDays(startDate, endDate);

    meta.academic_holidays[index] = {
      ...existing,
      ...(payload.title !== undefined ? { title: String(payload.title).trim() } : {}),
      ...(payload.category !== undefined ? { category: payload.category } : {}),
      start_date: startDate,
      end_date: endDate,
      total_days: totalDays,
      ...(payload.reopen_date !== undefined
        ? { reopen_date: payload.reopen_date ? String(payload.reopen_date) : undefined }
        : {}),
      ...(payload.reopen_time !== undefined
        ? { reopen_time: payload.reopen_time ? String(payload.reopen_time).trim() : undefined }
        : {}),
      ...(payload.applicable_to !== undefined ? { applicable_to: payload.applicable_to } : {}),
      ...(payload.applicable_classes !== undefined
        ? {
            applicable_classes: Array.isArray(payload.applicable_classes)
              ? payload.applicable_classes.map(String)
              : existing.applicable_classes,
          }
        : {}),
      ...(payload.description !== undefined
        ? { description: String(payload.description || "").trim() }
        : {}),
      ...(payload.notice_number !== undefined
        ? { notice_number: String(payload.notice_number || "").trim() }
        : {}),
      ...(typeof payload.publish_to_portal === "boolean"
        ? { publish_to_portal: payload.publish_to_portal }
        : {}),
      ...(typeof payload.is_archived === "boolean"
        ? { is_archived: payload.is_archived }
        : {}),
      updated_at: new Date().toISOString(),
    };

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "আপডেট সংরক্ষণ করা সম্ভব হয়নি।" };
    }

    // Auto-sync notice update with public.notices table safely
    try {
      await syncHolidayNotice(meta.academic_holidays[index], madrasaId);
    } catch (nErr) {
      console.warn("syncHolidayNotice in update warning:", nErr);
    }

    // Auto-sync attendance as Leave only for active (non-archived) holidays.
    // Archiving a holiday never writes or deletes already-recorded attendance history.
    if (!meta.academic_holidays[index].is_archived) {
      try {
        await syncHolidayAttendanceRecords({
          madrasaId,
          startDate: meta.academic_holidays[index].start_date,
          endDate: meta.academic_holidays[index].end_date,
          applicableTo: meta.academic_holidays[index].applicable_to,
          applicableClasses: meta.academic_holidays[index].applicable_classes,
        });
      } catch (aErr) {
        console.warn("syncHolidayAttendanceRecords in update warning:", aErr);
      }
    }

    try {
      revalidatePath("/dashboard/attendance");
      revalidatePath("/dashboard/attendance/students");
      revalidatePath("/dashboard/attendance/teachers");
      revalidatePath("/dashboard/attendance/holidays");
      revalidatePath("/dashboard/academic/routine");
      revalidatePath("/dashboard/communication/notices");
      revalidatePath("/portal/holidays");
      revalidatePath("/portal/notices");
      revalidatePath("/portal/leave");
      revalidatePath("/portal");
    } catch (rErr) {
      console.warn("revalidatePath error:", rErr);
    }

    return { success: true, holiday: meta.academic_holidays[index] };
  } catch (err: any) {
    console.error("updateAcademicHoliday error:", err);
    return { error: err.message || "আপডেটে ত্রুটি হয়েছে।" };
  }
}

/**
 * Delete a holiday permanently
 */
export async function deleteAcademicHoliday(id: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("holidays");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const { madrasaId } = await resolveCurrentMadrasaId();
    if (!madrasaId) return { error: "মাদরাসা খুঁজে পাওয়া যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    if (!meta.academic_holidays) return { error: "ছুটির রেকর্ডটি খুঁজে পাওয়া যায়নি।" };

    const targetHoliday = meta.academic_holidays.find((h) => h.id === id);
    if (!targetHoliday) {
      return { error: "ছুটির রেকর্ডটি খুঁজে পাওয়া যায়নি।" };
    }
    meta.academic_holidays = meta.academic_holidays.filter((h) => h.id !== id);

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "মুছে ফেলা সম্ভব হয়নি।" };
    }

    // Remove notice from public.notices table safely
    try {
      await deleteHolidayNotice(id, madrasaId);
    } catch (nErr) {
      console.warn("deleteHolidayNotice warning:", nErr);
    }

    // FOLLOWUP73: Deleting a holiday must NOT delete already-written attendance rows
    // so attendance history is never silently erased.
    void targetHoliday;

    try {
      revalidatePath("/dashboard/attendance");
      revalidatePath("/dashboard/attendance/students");
      revalidatePath("/dashboard/attendance/teachers");
      revalidatePath("/dashboard/attendance/holidays");
      revalidatePath("/dashboard/communication/notices");
      revalidatePath("/portal/holidays");
      revalidatePath("/portal/notices");
      revalidatePath("/portal");
    } catch (rErr) {
      console.warn("revalidatePath error:", rErr);
    }

    return { success: true };
  } catch (err: any) {
    console.error("deleteAcademicHoliday error:", err);
    return { error: err.message || "মুছে ফেলতে ব্যর্থ হয়েছে।" };
  }
}

/**
 * Archive a holiday
 */
export async function archiveAcademicHoliday(id: string) {
  return updateAcademicHoliday(id, { is_archived: true });
}

/**
 * Restore an archived holiday
 */
export async function restoreAcademicHoliday(id: string) {
  return updateAcademicHoliday(id, { is_archived: false });
}

/**
 * Seed Default Common Qawmi Holidays for the Current Year
 */
export async function seedDefaultQawmiHolidays(year?: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("holidays");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const { madrasaId } = await resolveCurrentMadrasaId();
    if (!madrasaId) return { error: "মাদরাসা খুঁজে পাওয়া যায়নি।" };

    const currentYear = year || String(getDhakaYear());
    const meta = await getMadrasaMetadata(madrasaId);
    if (!meta.academic_holidays) {
      meta.academic_holidays = [];
    }

    const defaultList: Omit<AcademicHoliday, "id" | "created_at" | "total_days">[] = [
      {
        title: "পবিত্র ঈদুল ফিতর ও রমজানুল মুবারকের অবকাশ",
        category: "ramadan",
        start_date: `${currentYear}-03-15`,
        end_date: `${currentYear}-04-10`,
        reopen_date: `${currentYear}-04-11`,
        applicable_to: "all",
        description: "পবিত্র মাহে রমজান ও ঈদুল ফিতর উপলক্ষে মাদরাসার সকল বিভাগের শিক্ষা কার্যক্রম বন্ধ থাকবে।",
        notice_number: `মাদ/ছুটি/${currentYear}/০১`,
        publish_to_portal: true,
        created_by: "স্বয়ংক্রিয় প্রিসেট",
        is_archived: false,
      },
      {
        title: "প্রথম সাময়িক পরীক্ষা সমাপ্তি পরবর্তী অবকাশ",
        category: "exam_vacation",
        start_date: `${currentYear}-05-10`,
        end_date: `${currentYear}-05-16`,
        reopen_date: `${currentYear}-05-17`,
        applicable_to: "all",
        description: "প্রথম সাময়িক পরীক্ষা সুষ্ঠুভাবে সমাপ্ত হওয়ায় সকল জামাতের শিক্ষার্থীদের ছুটি ঘোষণা করা হলো।",
        notice_number: `মাদ/ছুটি/${currentYear}/০২`,
        publish_to_portal: true,
        created_by: "স্বয়ংক্রিয় প্রিসেট",
        is_archived: false,
      },
      {
        title: "পবিত্র ঈদুল আযহা ও কুরবানির দীর্ঘ ছুটি",
        category: "eid_vacation",
        start_date: `${currentYear}-06-05`,
        end_date: `${currentYear}-06-18`,
        reopen_date: `${currentYear}-06-19`,
        applicable_to: "all",
        description: "পবিত্র ঈদুল আযহা ও কুরবানি উপলক্ষে মাদরাসা বন্ধ থাকবে। নির্ধারিত তারিখে উপস্থিত হওয়া বাধ্যতামূলক।",
        notice_number: `মাদ/ছুটি/${currentYear}/০৩`,
        publish_to_portal: true,
        created_by: "স্বয়ংক্রিয় প্রিসেট",
        is_archived: false,
      },
      {
        title: "পবিত্র আশুরা ও মহররম ছুটি",
        category: "religious",
        start_date: `${currentYear}-07-06`,
        end_date: `${currentYear}-07-07`,
        reopen_date: `${currentYear}-07-08`,
        applicable_to: "all",
        description: "পবিত্র আশুরা উপলক্ষে মাদরাসা বন্ধ থাকবে।",
        notice_number: `মাদ/ছুটি/${currentYear}/০৪`,
        publish_to_portal: true,
        created_by: "স্বয়ংক্রিয় প্রিসেট",
        is_archived: false,
      },
      {
        title: "দ্বিতীয় সাময়িক / ষান্মাসিক পরীক্ষা পরবর্তী ছুটি",
        category: "exam_vacation",
        start_date: `${currentYear}-09-12`,
        end_date: `${currentYear}-09-18`,
        reopen_date: `${currentYear}-09-19`,
        applicable_to: "all",
        description: "দ্বিতীয় সাময়িক পরীক্ষা সমাপনের পর শিক্ষার্থীদের ছুটি প্রদান করা হলো।",
        notice_number: `মাদ/ছুটি/${currentYear}/০৫`,
        publish_to_portal: true,
        created_by: "স্বয়ংক্রিয় প্রিসেট",
        is_archived: false,
      },
      {
        title: "জাতীয় বিজয় দিবস ছুটি",
        category: "national",
        start_date: `${currentYear}-12-16`,
        end_date: `${currentYear}-12-16`,
        reopen_date: `${currentYear}-12-17`,
        applicable_to: "all",
        description: "১৬ই ডিসেম্বর মহান বিজয় দিবস উপলক্ষে মাদরাসার সাধারণ ছুটি থাকবে।",
        notice_number: `মাদ/ছুটি/${currentYear}/০৬`,
        publish_to_portal: true,
        created_by: "স্বয়ংক্রিয় প্রিসেট",
        is_archived: false,
      },
      {
        title: "বার্ষিক পরীক্ষা সমাপ্তি ও শিক্ষাবর্ষ সমাপনী ছুটি",
        category: "exam_vacation",
        start_date: `${currentYear}-12-20`,
        end_date: `${currentYear}-12-31`,
        reopen_date: `${Number(currentYear) + 1}-01-01`,
        applicable_to: "all",
        description: "বার্ষিক পরীক্ষা ও ফলাফল ঘোষণার পর শিক্ষাবর্ষের সমাপনী অবকাশ।",
        notice_number: `মাদ/ছুটি/${currentYear}/০৭`,
        publish_to_portal: true,
        created_by: "স্বয়ংক্রিয় প্রিসেট",
        is_archived: false,
      },
    ];

    const addedHolidays: AcademicHoliday[] = [];
    for (const item of defaultList) {
      const totalDays = calculateDays(item.start_date, item.end_date);
      const hol: AcademicHoliday = {
        ...item,
        id: `hol_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        total_days: totalDays,
        created_at: new Date().toISOString(),
      };
      meta.academic_holidays.push(hol);
      addedHolidays.push(hol);
    }

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) return { error: "ডিফল্ট ছুটি যুক্ত করা সম্ভব হয়নি।" };

    // Sync all seeded holidays with notices table & auto-save attendance as Leave
    for (const hol of addedHolidays) {
      await syncHolidayNotice(hol, madrasaId);
      await syncHolidayAttendanceRecords({
        madrasaId,
        startDate: hol.start_date,
        endDate: hol.end_date,
        applicableTo: hol.applicable_to,
        applicableClasses: hol.applicable_classes,
      });
    }

    revalidatePath("/dashboard/attendance/holidays");
    revalidatePath("/dashboard/attendance");
    revalidatePath("/dashboard/attendance/students");
    revalidatePath("/dashboard/attendance/teachers");
    revalidatePath("/dashboard/communication/notices");
    revalidatePath("/portal/holidays");
    revalidatePath("/portal/notices");
    revalidatePath("/portal/leave");
    revalidatePath("/portal");

    return {
      success: true,
      message: `${defaultList.length}টি কওমি মাদরাসার প্রচলিত ছুটির তালিকা সফলভাবে যুক্ত, নোটিশে প্রকাশ ও হাজিরায় "ছুটি" হিসেবে সেভ করা হয়েছে!`,
    };
  } catch (err: any) {
    console.error("seedDefaultQawmiHolidays error:", err);
    return { error: err.message || "ডিফল্ট ছুটি তৈরিতে ত্রুটি।" };
  }
}

/**
 * Check if a specific date is a registered holiday or weekend
 */
export async function checkHolidayForDate(dateStr: string, targetClass?: {id:string;name?:string}) {
  {
    const __authz = await writeGuard("holidaysRead");
    if (!__authz.allowed) return { isHoliday: false, isWeekend: false, holiday: null };
  }
  if (!validDate(dateStr)) {
    return { isHoliday: false, isWeekend: false, holiday: null };
  }

  try {
    const { madrasaId } = await resolveCurrentMadrasaId();
    if (!madrasaId) return { isHoliday: false, isWeekend: false, holiday: null };

    const meta = await getMadrasaMetadata(madrasaId);
    const holidays = meta.academic_holidays || [];

    // Find active holiday covering dateStr
    const matchedHoliday = holidays.find(
      (h) => !h.is_archived && holidayApplies(h,targetClass ? [targetClass] : []) && dateStr >= h.start_date && dateStr <= h.end_date
    );

    // Check weekly weekend timezone-safely
    const [y, m, d] = dateStr.split("-").map(Number);
    const dateObj = new Date(y, m - 1, d);
    const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const currentDayName = dayNames[dateObj.getDay()];
    const weekendDays = meta.weekend_days || ["Friday"];
    const isWeekend = weekendDays.includes(currentDayName);
    const isHoliday = Boolean(matchedHoliday);

    return {
      isHoliday,
      isWeekend,
      holiday: matchedHoliday || null,
      dayName: currentDayName,
      autoSavedAsLeave: false,
    };
  } catch (err) {
    console.error("checkHolidayForDate error:", err);
    return { isHoliday: false, isWeekend: false, holiday: null };
  }
}

/**
 * Public/Portal fetch holidays for parents and students
 */
export async function getPublicHolidaysForPortal(studentId?: string) {
  try {
    const data = await getPortalStudentData(studentId);
    if (!data) return [];
    const holidays = portalHolidays(data.meta.academic_holidays, data.child?.classes ? [data.child.classes] : [])
      .map((h) => ({
        ...h,
        total_days: h.total_days || calculateDays(h.start_date, h.end_date),
        status: computeHolidayStatus(h.start_date, h.end_date),
      }))
      .sort((a, b) => new Date(a.start_date).getTime() - new Date(b.start_date).getTime());

    return holidays;
  } catch (err) {
    console.error("getPublicHolidaysForPortal error:", err);
    return [];
  }
}

/**
 * Update Madrasa Weekly Holidays (weekend days e.g. Friday, Thursday)
 */
export async function updateWeeklyHolidays(weekendDays: string[]) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("holidays");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const validDays = ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
    if (!Array.isArray(weekendDays) || weekendDays.some((d) => !validDays.includes(String(d)))) {
      return { error: "সাপ্তাহিক ছুটির দিনের নাম সঠিক নয়।" };
    }
    const cleanDays = Array.from(new Set(weekendDays.map(String)));

    const { madrasaId } = await resolveCurrentMadrasaId();
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

    // 1. Update metadata
    const meta = await getMadrasaMetadata(madrasaId);
    meta.weekend_days = cleanDays;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) return { error: "সাপ্তাহিক ছুটি সংরক্ষণ ব্যর্থ হয়েছে।" };

    // 2. Also update database column if present
    try {
      const admin = await createAdminClient();
      await admin
        .from("madrasas")
        .update({ weekend_days: cleanDays })
        .eq("id", madrasaId);
    } catch (colErr) {
      console.warn("Could not update madrasas table column weekend_days:", colErr);
    }

    // 3. Invalidate caches
    revalidatePath("/dashboard/attendance");
    revalidatePath("/dashboard/attendance/holidays");
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/academic/routine");

    return { success: true, weekend_days: cleanDays };
  } catch (err: any) {
    console.error("updateWeeklyHolidays error:", err);
    return { error: err?.message || "সাপ্তাহিক ছুটি সংরক্ষণ ব্যর্থ হয়েছে।" };
  }
}

