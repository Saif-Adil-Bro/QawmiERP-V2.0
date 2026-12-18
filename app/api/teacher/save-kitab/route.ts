import { validDate } from "@/lib/portal/rules";
import { matchesSyncOwner } from "@/lib/portal/teacher-entry";
import { webTeacher } from "@/lib/portal/identity";
import { verifyRoster } from "@/lib/portal/teacher-entry";
import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { authorizeApi } from "@/lib/api-auth";
import { toDhakaDateString } from "@/lib/date-utils";
import { logAuditEvent } from "@/lib/audit-log";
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

const MAX_KITAB_BATCH = 200;
const MAX_KITAB_NAME_LEN = 120;
const MAX_KITAB_PAGE_LEN = 40;
const MAX_KITAB_NOTES_LEN = 1000;
const MAX_KITAB_RATING_LEN = 120;

/**
 * কিতাব লগ সংরক্ষণ।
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
    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { error: "অবৈধ JSON রিকোয়েস্ট।" },
        { status: 400 },
      );
    }

    const { current_date, current_class_id, records } = body || {};

    if (!Array.isArray(records) || records.length === 0) {
      return NextResponse.json(
        { error: "কোন রেকর্ড পাওয়া যায়নি।" },
        { status: 400 },
      );
    }
    if (records.length > MAX_KITAB_BATCH) {
      return NextResponse.json(
        { error: `একবারে সর্বোচ্চ ${MAX_KITAB_BATCH}টি কিতাব রেকর্ড সংরক্ষণ করা যাবে।` },
        { status: 400 },
      );
    }
    if (!validDate(current_date) || !current_class_id) {
      return NextResponse.json(
        { error: "তারিখ আবশ্যক (current_date missing)।" },
        { status: 400 },
      );
    }
    if (current_date > toDhakaDateString()) {
      return NextResponse.json(
        { error: "ভবিষ্যতের তারিখে কিতাব লগ সংরক্ষণ করা যাবে না।" },
        { status: 400 },
      );
    }

    const admin = await createAdminClient();

    const teacher = await webTeacher();
    if (!teacher || !(await verifyRoster(madrasaId, records, current_class_id)))
      return NextResponse.json({ error: "অনুমতি নেই।" }, { status: 403 });

    for (const r of records) {
      const kName = String(r?.kitab_name || "").trim();
      const pFrom = r?.page_from !== null && r?.page_from !== undefined ? String(r.page_from).trim() : "";
      const pTo = r?.page_to !== null && r?.page_to !== undefined ? String(r.page_to).trim() : "";
      const notes = r?.notes !== null && r?.notes !== undefined ? String(r.notes).trim() : "";
      const rating =
        r?.performance_rating !== null && r?.performance_rating !== undefined
          ? String(r.performance_rating).trim()
          : "";

      if (!kName || kName.length > MAX_KITAB_NAME_LEN) {
        return NextResponse.json(
          { error: `কিতাবের নাম ১ থেকে ${MAX_KITAB_NAME_LEN} অক্ষরের মধ্যে হতে হবে।` },
          { status: 400 },
        );
      }
      if (pFrom.length > MAX_KITAB_PAGE_LEN || pTo.length > MAX_KITAB_PAGE_LEN) {
        return NextResponse.json(
          { error: `পৃষ্ঠা নম্বর সর্বোচ্চ ${MAX_KITAB_PAGE_LEN} অক্ষরের মধ্যে হতে হবে।` },
          { status: 400 },
        );
      }
      if (pFrom && pTo && /^-?\d+$/.test(pFrom) && /^-?\d+$/.test(pTo)) {
        const fn = Number(pFrom);
        const tn = Number(pTo);
        if (fn < 0 || tn < 0 || fn > tn) {
          return NextResponse.json(
            { error: "পৃষ্ঠা নম্বর সীমা সঠিক নয়।" },
            { status: 400 },
          );
        }
      }
      if (notes.length > MAX_KITAB_NOTES_LEN) {
        return NextResponse.json(
          { error: `মন্তব্য সর্বোচ্চ ${MAX_KITAB_NOTES_LEN} অক্ষরের মধ্যে হতে হবে।` },
          { status: 400 },
        );
      }
      if (rating.length > MAX_KITAB_RATING_LEN) {
        return NextResponse.json(
          { error: `মূল্যায়ন মন্তব্য সর্বোচ্চ ${MAX_KITAB_RATING_LEN} অক্ষরের মধ্যে হতে হবে।` },
          { status: 400 },
        );
      }
    }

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
        kitab_name: String(rec.kitab_name).trim(),
        page_from: rec.page_from ? String(rec.page_from).trim() : null,
        page_to: rec.page_to ? String(rec.page_to).trim() : null,
        performance_rating: rec.performance_rating ? String(rec.performance_rating).trim() : null,
        notes: rec.notes ? String(rec.notes).trim() : null,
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

    await Promise.resolve(
      logAuditEvent({
        madrasaId,
        actorId: teacher.i.user?.id || null,
        actorEmail: teacher.i.user?.email || null,
        module: "academic",
        action: "KITAB_LOGS_BATCH_SAVED",
        entityType: "kitab_log",
        entityId: `${current_class_id}:${current_date}`,
        entityLabel: `কিতাব লগ (${current_date})`,
        summary: `${current_date} তারিখে ${saved} জন শিক্ষার্থীর কিতাব লগ সংরক্ষিত হয়েছে`,
        newValue: { class_id: current_class_id, date: current_date, count: saved },
        severity: "INFO",
      })
    ).catch(() => {});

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
