import { validDate } from "@/lib/portal/rules";
import { matchesSyncOwner } from "@/lib/portal/teacher-entry";
import { webTeacher } from "@/lib/portal/identity";
import { verifyRoster } from "@/lib/portal/teacher-entry";
import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { authorizeApi } from "@/lib/api-auth";
import {
  deriveCommonSessionNote,
  deriveCommonSessionPageRange,
  normalizeKitabBookTitle,
} from "@/lib/syllabus";
import {
  syncKitabSessionToSyllabusAction,
  reconcileDeletedKitabSessionAction,
  type KitabSyllabusSyncResult,
} from "@/app/actions/syllabus";

/**
 * কিতাব লগ সংরক্ষণ।
 *
 * ⛔ আগের সমস্যা: `madrasa_id` ক্লায়েন্টের বডি থেকে, student/teacher/existing_id
 * মালিকানা যাচাই নেই — টেন্যান্ট বদলে অন্য মাদ্রাসার `kitab_logs` লেখা/ওভাররাইট সম্ভব।
 *
 * এখন: writeGuard("kitab") → সার্ভার madrasaId → শিক্ষার্থী ও শিক্ষক মালিকানা যাচাই →
 * সব update/lookup মাদ্রাসা-স্কোপড → জামাত-সেশন স্তরে সিলেবাস অগ্রগতি ব্রিজ (FOLLOWUP112)।
 */
export async function POST(req: NextRequest) {
  if (!(await matchesSyncOwner(req)))
    return NextResponse.json(
      { error: "সিঙ্ক মুলতবি: অ্যাকাউন্ট বদলেছে।" },
      { status: 409 },
    );
  try {
    const auth = await authorizeApi("kitab");
    if (!auth.ok) return auth.response;

    const { madrasaId } = auth.ctx;
    const body = await req.json();
    const { current_date, current_class_id, records } = body;

    if (!Array.isArray(records) || records.length === 0) {
      return NextResponse.json(
        { error: "কোন রেকর্ড পাওয়া যায়নি।" },
        { status: 400 },
      );
    }
    if (!validDate(current_date) || !current_class_id) {
      return NextResponse.json(
        { error: "তারিখ আবশ্যক (current_date missing)।" },
        { status: 400 },
      );
    }

    const admin = await createAdminClient();

    const teacher = await webTeacher();
    if (!teacher || !(await verifyRoster(madrasaId, records, current_class_id)))
      return NextResponse.json({ error: "অনুমতি নেই।" }, { status: 403 });
    if (records.some((r) => !r.kitab_name?.trim()))
      return NextResponse.json(
        { error: "কিতাবের নাম আবশ্যক।" },
        { status: 400 },
      );

    let saved = 0;
    const savedRows: Array<{
      id?: string;
      kitab_name: string;
      page_from: string | null;
      page_to: string | null;
      notes: string | null;
    }> = [];
    const renamedOldKitabNames = new Map<string, string>();

    for (const rec of records) {
      const dbRecord = {
        madrasa_id: madrasaId,
        student_id: rec.student_id,
        teacher_id: teacher.scope.teacher?.id || null,
        log_date: current_date,
        kitab_name: rec.kitab_name.trim(),
        page_from: rec.page_from || null,
        page_to: rec.page_to || null,
        performance_rating: rec.performance_rating || null,
        notes: rec.notes || null,
      };

      const scoped = () =>
        admin
          .from("kitab_logs")
          .select("id, kitab_name")
          .eq("madrasa_id", madrasaId)
          .eq("student_id", rec.student_id)
          .eq("log_date", current_date);
      const lookup = await (
        rec.existing_id
          ? scoped().eq("id", rec.existing_id)
          : scoped().eq("kitab_name", dbRecord.kitab_name)
      ).maybeSingle();
      if (lookup.error) throw lookup.error;
      if (rec.existing_id && !lookup.data)
        return NextResponse.json(
          { error: "রেকর্ডটি পরিবর্তিত হয়েছে। রিফ্রেশ করুন।" },
          { status: 409 },
        );

      if (
        lookup.data?.kitab_name &&
        normalizeKitabBookTitle(lookup.data.kitab_name) !==
          normalizeKitabBookTitle(dbRecord.kitab_name)
      ) {
        renamedOldKitabNames.set(
          normalizeKitabBookTitle(lookup.data.kitab_name),
          lookup.data.kitab_name
        );
      }

      const write = lookup.data
        ? await admin
            .from("kitab_logs")
            .update(dbRecord)
            .eq("id", lookup.data.id)
            .eq("madrasa_id", madrasaId)
            .eq("student_id", rec.student_id)
            .select("id")
            .single()
        : await admin.from("kitab_logs").insert(dbRecord).select("id").single();
      if (write.error) throw write.error;

      // Per-student performance_rating stays strictly in kitab_logs and is excluded here
      savedRows.push({
        id: write.data?.id || lookup.data?.id,
        kitab_name: dbRecord.kitab_name,
        page_from: dbRecord.page_from,
        page_to: dbRecord.page_to,
        notes: dbRecord.notes,
      });
      saved++;
    }

    // Two-way Kitab -> Syllabus class-session sync (never breaks already-saved kitab_logs)
    const syncResults: KitabSyllabusSyncResult[] = [];
    try {
      const className =
        teacher.scope.classes.find((c: any) => c.id === current_class_id)?.name || "";

      // Load full class kitab_logs for this date so partial-class saves still compute
      // the true class-session common page range across all students of the class.
      let allClassDateLogs: Array<{
        id?: string;
        kitab_name: string;
        page_from: string | null;
        page_to: string | null;
        notes: string | null;
      }> = savedRows;

      try {
        const { data: classStudents } = await admin
          .from("students")
          .select("id")
          .eq("madrasa_id", madrasaId)
          .eq("class_id", current_class_id);
        const classStudentIds = (classStudents || []).map((s: any) => s.id).filter(Boolean);
        if (classStudentIds.length > 0) {
          const { data: dateLogs } = await admin
            .from("kitab_logs")
            .select("id, kitab_name, page_from, page_to, notes")
            .eq("madrasa_id", madrasaId)
            .eq("log_date", current_date)
            .in("student_id", classStudentIds);
          if (Array.isArray(dateLogs) && dateLogs.length > 0) {
            allClassDateLogs = dateLogs;
          }
        }
      } catch {
        // Fallback to savedRows from this request
      }

      const savedBookGroups = new Map<string, string>();
      for (const row of savedRows) {
        const norm = normalizeKitabBookTitle(row.kitab_name);
        if (norm && !savedBookGroups.has(norm)) {
          savedBookGroups.set(norm, row.kitab_name);
        }
      }

      for (const [normBook, displayKitabName] of savedBookGroups.entries()) {
        const matchingRows = allClassDateLogs.filter(
          (l) => normalizeKitabBookTitle(l.kitab_name) === normBook
        );
        const sessionRows = matchingRows.length > 0 ? matchingRows : savedRows.filter(
          (l) => normalizeKitabBookTitle(l.kitab_name) === normBook
        );
        const commonRange = deriveCommonSessionPageRange(sessionRows);
        const commonNote = deriveCommonSessionNote(sessionRows);
        const logIds = sessionRows.map((l) => l.id || "").filter(Boolean);

        const syncRes = await syncKitabSessionToSyllabusAction({
          class_id: current_class_id,
          class_name: className,
          kitab_name: displayKitabName,
          date: current_date,
          page_from: commonRange.page_from,
          page_to: commonRange.page_to,
          notes: commonNote,
          teacher_id: teacher.scope.teacher?.id || null,
          teacher_name: teacher.i.userRow?.full_name || null,
          kitab_log_ids: logIds,
        });
        syncResults.push(syncRes);
      }

      // Reconcile any old kitab session whose rows were renamed to a different book
      for (const [oldNorm, oldDisplayName] of renamedOldKitabNames.entries()) {
        if (savedBookGroups.has(oldNorm)) continue;
        const remainingOld = allClassDateLogs.filter(
          (l) => normalizeKitabBookTitle(l.kitab_name) === oldNorm
        );
        await reconcileDeletedKitabSessionAction({
          class_id: current_class_id,
          class_name: className,
          kitab_name: oldDisplayName,
          date: current_date,
          remaining_logs: remainingOld,
          teacher_id: teacher.scope.teacher?.id || null,
          teacher_name: teacher.i.userRow?.full_name || null,
        });
      }
    } catch (syncErr) {
      console.warn("Kitab -> Syllabus sync warning in save-kitab:", syncErr);
    }

    const notices = Array.from(
      new Set(syncResults.map((r) => r.notice).filter((n): n is string => Boolean(n)))
    );
    const syllabusNotice = notices.length > 0 ? notices.join(" ") : null;

    revalidatePath("/portal/academic");
    revalidatePath("/teacher-portal/kitab");
    revalidatePath("/dashboard/kitab");
    revalidatePath("/dashboard/academic/syllabus");
    revalidatePath("/teacher-portal/syllabus");
    return NextResponse.json({
      success: true,
      count: saved,
      syllabusSync: syncResults,
      syllabusNotice,
    });
  } catch (err: any) {
    console.error("Error saving kitab logs in API:", err);
    return NextResponse.json(
      { error: err?.message || "সার্ভার এরর হয়েছে। দয়া করে আবার চেষ্টা করুন।" },
      { status: 500 },
    );
  }
}
