"use server";

import { resolveTeacherUuid } from "@/lib/teacher-profile-write";
import { writeGuard } from "@/lib/action-authorization";
import {
  hasRole,
  linkedStudents,
  teacherScope,
  webIdentity,
  webTeacher,
} from "@/lib/portal/identity";
import { studentRoles, teacherRoles } from "@/lib/portal/rules";
import { restoreSoftDeletedRows, softDeleteRows } from "@/lib/soft-delete";
import { revalidatePath } from "next/cache";
import { createClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "./students";
import { decodeRoutineMeta, encodeRoutineMeta, RoutineItemType } from "@/lib/routine-helper";

const VALID_DAYS = new Set([
  "saturday",
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "শনিবার",
  "রবিবার",
  "সোমবার",
  "মঙ্গলবার",
  "বুধবার",
  "বৃহস্পতিবার",
  "শুক্রবার",
]);

function normalizeRoutineTime(val: string | null | undefined): string | null {
  const s = String(val || "").trim();
  const m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = m[3] ? Number(m[3]) : 0;
  if (h < 0 || h > 23 || min < 0 || min > 59 || sec < 0 || sec > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function isValidRoutineDay(day: string | null | undefined): boolean {
  const d = String(day || "").trim();
  return Boolean(d) && VALID_DAYS.has(d.toLowerCase());
}

function timesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart < bEnd && bStart < aEnd;
}

async function validReferences(db: any, tenant: string, refs: Record<string, string | null>) {
  return (
    await Promise.all(
      Object.entries(refs)
        .filter(([, id]) => id)
        .map(([table, id]) =>
          db.from(table).select("id").eq("madrasa_id", tenant).eq("id", id).maybeSingle()
        )
    )
  ).every((r) => r.data);
}

async function checkTeacherRoutineClassScope(classId: string): Promise<string | null> {
  const teacher = await webTeacher();
  if (!teacher) return null;
  const allowed = teacher.scope.classes.some((c: any) => String(c.id) === String(classId));
  if (!allowed) {
    return "এই জামাতের রুটিন পরিবর্তনের অনুমতি আপনার নেই।";
  }
  return null;
}

async function detectRoutineConflict(
  db: any,
  madrasaId: string,
  params: {
    day_of_week: string;
    routine_type: string;
    start_time: string;
    end_time: string;
    class_id: string;
    teacher_id: string | null;
    room: string;
    excludeId?: string;
    ignoreClassId?: string;
  }
): Promise<string | null> {
  if (params.routine_type === "OffDay") return null;

  const { data: sameDayRows, error } = await db
    .from("routines")
    .select("id, class_id, teacher_id, start_time, end_time, room_number")
    .eq("madrasa_id", madrasaId)
    .eq("day_of_week", params.day_of_week)
    .eq("routine_type", params.routine_type);

  if (error || !Array.isArray(sameDayRows)) return null;

  const normalizedRoom = params.room.trim().toLowerCase();

  for (const row of sameDayRows) {
    if (params.excludeId && String(row.id) === String(params.excludeId)) continue;
    if (params.ignoreClassId && String(row.class_id) === String(params.ignoreClassId)) continue;

    const rowStart = normalizeRoutineTime(row.start_time);
    const rowEnd = normalizeRoutineTime(row.end_time);
    if (!rowStart || !rowEnd) continue;

    if (!timesOverlap(params.start_time, params.end_time, rowStart, rowEnd)) continue;

    if (String(row.class_id) === String(params.class_id)) {
      return "একই জামাতে এই সময়ে অন্য একটি রুটিন ইতিমধ্যে রয়েছে।";
    }
    if (params.teacher_id && row.teacher_id && String(row.teacher_id) === String(params.teacher_id)) {
      return "নির্বাচিত শিক্ষকের এই সময়ে অন্য জামাতে ক্লাস রয়েছে।";
    }
    if (normalizedRoom) {
      const existingRoom = decodeRoutineMeta(row.room_number).room.trim().toLowerCase();
      if (existingRoom && existingRoom === normalizedRoom) {
        return "নির্বাচিত কক্ষে এই সময়ে অন্য ক্লাস রয়েছে।";
      }
    }
  }

  return null;
}

export async function getRoutinesAction(
  classId: string,
  routineType: string = "Class"
): Promise<{ routines: any[]; error?: string }> {
  try {
    if (!classId) {
      return { routines: [] };
    }

    const identity = await webIdentity();
    if (!identity || !identity.tenant) {
      return { routines: [], error: "অনুগ্রহ করে লগইন করুন।" };
    }

    const staffRoles = [
      "super_admin",
      "admin",
      "muhtamim",
      "naib_muhtamim",
      "exam_manager",
      "attendance_manager",
      "office_staff",
    ];
    const isPortalOnly =
      hasRole(identity, studentRoles) &&
      !hasRole(identity, [...staffRoles, ...teacherRoles]);
    const isTeacherOnly =
      !isPortalOnly &&
      hasRole(identity, teacherRoles) &&
      !hasRole(identity, staffRoles);

    let includeTeacherDetails = true;

    if (isPortalOnly) {
      const linked = await linkedStudents(identity);
      const allowedClassIds = new Set(
        (linked.students || [])
          .map((s: any) => String(s?.class_id || "").trim())
          .filter(Boolean)
      );
      if (!allowedClassIds.has(String(classId))) {
        return { routines: [], error: "এই জামাতের রুটিন দেখার অনুমতি আপনার নেই।" };
      }
      includeTeacherDetails = false;
    } else if (isTeacherOnly) {
      const scope = await teacherScope(identity);
      const allowedClassIds = new Set(
        (scope.classes || []).map((c: any) => String(c?.id || "").trim()).filter(Boolean)
      );
      if (!allowedClassIds.has(String(classId))) {
        return { routines: [], error: "এই জামাতের রুটিন দেখার অনুমতি আপনার নেই।" };
      }
    } else {
      const guard = await writeGuard("routineRead");
      if (!guard.allowed) {
        return {
          routines: [],
          error: guard.error || "রুটিন দেখার অনুমতি আপনার নেই।",
        };
      }
    }

    const supabase = await createClient();
    const madrasaId = identity.tenant;
    const selectClause = includeTeacherDetails
      ? "*, classes(name), subjects(name), teachers(first_name, last_name)"
      : "id, madrasa_id, class_id, subject_id, day_of_week, start_time, end_time, room_number, routine_type, classes(name), subjects(name)";

    let q = supabase
      .from("routines")
      .select(selectClause)
      .eq("madrasa_id", madrasaId)
      .eq("class_id", classId);

    if (routineType === "Class") {
      q = q.in("routine_type", ["Class", "OffDay"]);
    } else {
      q = q.eq("routine_type", routineType);
    }

    const { data, error } = await q.order("start_time", { ascending: true });
    if (error) {
      return { routines: [], error: error.message || "রুটিন লোড করতে সমস্যা হয়েছে।" };
    }

    return { routines: data || [] };
  } catch (err: any) {
    return { routines: [], error: err?.message || "রুটিন লোড করতে সমস্যা হয়েছে।" };
  }
}

export async function addRoutine(formData: FormData) {
  const guard = await writeGuard("routine");
  if (!guard.allowed || !guard.madrasaId) return { error: "অনুমতি নেই।" };

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুগ্রহ করে লগইন করুন।" };

    const finalMadrasaId = guard.madrasaId;

    const class_id = String(formData.get("class_id") || "").trim();
    const routine_type = String(formData.get("routine_type") || "Class").trim() || "Class";
    const day_of_week = String(formData.get("day_of_week") || "").trim();
    const start_time = String(formData.get("start_time") || "").trim();
    const end_time = String(formData.get("end_time") || "").trim();
    const item_type = ((formData.get("item_type") as RoutineItemType) || "SUBJECT");
    const subject_id = (String(formData.get("subject_id") || "").trim()) || null;
    const teacher_id = (String(formData.get("teacher_id") || "").trim()) || null;
    const custom_title = String(formData.get("custom_title") || "");
    const raw_room = String(formData.get("room_number") || "").trim();

    if (!class_id) {
      return { error: "জামাত নির্বাচন করুন।" };
    }
    if (!isValidRoutineDay(day_of_week)) {
      return { error: "সঠিক বার নির্বাচন করুন।" };
    }

    let normStart = "00:00:00";
    let normEnd = "23:59:59";
    if (item_type !== "OFFDAY") {
      if (!start_time || !end_time) {
        return { error: "শুরুর সময় এবং শেষের সময় দেওয়া আবশ্যক।" };
      }
      const parsedStart = normalizeRoutineTime(start_time);
      const parsedEnd = normalizeRoutineTime(end_time);
      if (!parsedStart || !parsedEnd) {
        return { error: "শুরুর সময় ও শেষের সময়ের ফরম্যাট সঠিক নয় (HH:MM)।" };
      }
      if (parsedStart >= parsedEnd) {
        return { error: "শেষের সময় শুরুর সময়ের পরে হতে হবে।" };
      }
      normStart = parsedStart;
      normEnd = parsedEnd;
    }

    const scopeErr = await checkTeacherRoutineClassScope(class_id);
    if (scopeErr) return { error: scopeErr };

    if (!(await validReferences(supabase, finalMadrasaId, { classes: class_id, subjects: subject_id }))) {
      return { error: "রুটিনের বরাদ্দ সঠিক নয়।" };
    }

    const selectedTeacher = item_type === "SUBJECT" && teacher_id;
    const resolvedTeacherId = selectedTeacher
      ? await resolveTeacherUuid(selectedTeacher, finalMadrasaId)
      : null;
    if (selectedTeacher && !resolvedTeacherId) {
      return { error: "শিক্ষক এই প্রতিষ্ঠানে যুক্ত নেই।" };
    }

    const effectiveRoutineType = item_type === "OFFDAY" ? "OffDay" : routine_type;
    const conflictErr = await detectRoutineConflict(supabase, finalMadrasaId, {
      day_of_week,
      routine_type: effectiveRoutineType,
      start_time: normStart,
      end_time: normEnd,
      class_id,
      teacher_id: resolvedTeacherId,
      room: raw_room,
    });
    if (conflictErr) return { error: conflictErr };

    const encodedRoom = encodeRoutineMeta(item_type, custom_title, raw_room);

    const insertPayload = {
      madrasa_id: finalMadrasaId,
      class_id,
      subject_id: item_type === "SUBJECT" ? subject_id || null : null,
      teacher_id: resolvedTeacherId,
      day_of_week,
      start_time: normStart,
      end_time: normEnd,
      room_number: encodedRoom,
      routine_type: effectiveRoutineType,
    };

    const { error } = await supabase.from("routines").insert(insertPayload);

    if (error) {
      console.error("Error inserting routine:", error);
      return { error: error.message || "রুটিন সংরক্ষণ করতে সমস্যা হয়েছে।" };
    }

    revalidatePath("/dashboard/academic/routine");
    revalidatePath("/dashboard/academic/routine/builder");
    revalidatePath("/portal");
    revalidatePath("/teacher-portal");
    revalidatePath("/portal/routine");
    revalidatePath("/teacher-portal/routine");
    return { success: true };
  } catch (err: any) {
    console.error("Exception in addRoutine:", err);
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

export async function updateRoutine(formData: FormData) {
  const guard = await writeGuard("routine");
  if (!guard.allowed || !guard.madrasaId) return { error: "অনুমতি নেই।" };

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুগ্রহ করে লগইন করুন।" };

    const routine_id = String(formData.get("id") || "").trim();
    if (!routine_id) return { error: "রুটিন আইডি পাওয়া যায়নি।" };

    const { data: existingRoutine, error: existingErr } = await supabase
      .from("routines")
      .select("id, class_id, routine_type, day_of_week")
      .eq("madrasa_id", guard.madrasaId)
      .eq("id", routine_id)
      .maybeSingle();

    if (existingErr) {
      return { error: existingErr.message || "রুটিন যাচাই করতে সমস্যা হয়েছে।" };
    }
    if (!existingRoutine) {
      return { error: "রুটিনটি পাওয়া যায়নি।" };
    }

    const scopeErr = await checkTeacherRoutineClassScope(existingRoutine.class_id);
    if (scopeErr) return { error: scopeErr };

    const routine_type = String(formData.get("routine_type") || existingRoutine.routine_type || "Class").trim();
    const day_of_week = String(formData.get("day_of_week") || "").trim();
    const start_time = String(formData.get("start_time") || "").trim();
    const end_time = String(formData.get("end_time") || "").trim();
    const item_type = (formData.get("item_type") as RoutineItemType) || "SUBJECT";
    const subject_id = (String(formData.get("subject_id") || "").trim()) || null;
    const teacher_id = (String(formData.get("teacher_id") || "").trim()) || null;
    const custom_title = String(formData.get("custom_title") || "");
    const raw_room = String(formData.get("room_number") || "").trim();

    if (!isValidRoutineDay(day_of_week)) {
      return { error: "সঠিক বার নির্বাচন করুন।" };
    }

    let normStart = "00:00:00";
    let normEnd = "23:59:59";
    if (item_type !== "OFFDAY") {
      if (!start_time || !end_time) {
        return { error: "শুরুর সময় এবং শেষের সময় দেওয়া আবশ্যক।" };
      }
      const parsedStart = normalizeRoutineTime(start_time);
      const parsedEnd = normalizeRoutineTime(end_time);
      if (!parsedStart || !parsedEnd) {
        return { error: "শুরুর সময় ও শেষের সময়ের ফরম্যাট সঠিক নয় (HH:MM)।" };
      }
      if (parsedStart >= parsedEnd) {
        return { error: "শেষের সময় শুরুর সময়ের পরে হতে হবে।" };
      }
      normStart = parsedStart;
      normEnd = parsedEnd;
    }

    if (!(await validReferences(supabase, guard.madrasaId, { subjects: subject_id }))) {
      return { error: "রুটিনের বরাদ্দ সঠিক নয়।" };
    }

    const selectedTeacher = item_type === "SUBJECT" && teacher_id;
    const resolvedTeacherId = selectedTeacher
      ? await resolveTeacherUuid(selectedTeacher, guard.madrasaId)
      : null;
    if (selectedTeacher && !resolvedTeacherId) {
      return { error: "শিক্ষক এই প্রতিষ্ঠানে যুক্ত নেই।" };
    }

    const effectiveRoutineType = item_type === "OFFDAY" ? "OffDay" : routine_type;
    const conflictErr = await detectRoutineConflict(supabase, guard.madrasaId, {
      day_of_week,
      routine_type: effectiveRoutineType,
      start_time: normStart,
      end_time: normEnd,
      class_id: existingRoutine.class_id,
      teacher_id: resolvedTeacherId,
      room: raw_room,
      excludeId: routine_id,
    });
    if (conflictErr) return { error: conflictErr };

    const encodedRoom = encodeRoutineMeta(item_type, custom_title, raw_room);

    const updatePayload = {
      subject_id: item_type === "SUBJECT" ? subject_id || null : null,
      teacher_id: resolvedTeacherId,
      day_of_week,
      start_time: normStart,
      end_time: normEnd,
      room_number: encodedRoom,
      routine_type: effectiveRoutineType,
    };

    const { data: updated, error } = await supabase
      .from("routines")
      .update(updatePayload)
      .eq("madrasa_id", guard.madrasaId)
      .eq("id", routine_id)
      .select("id")
      .maybeSingle();

    if (error) {
      console.error("Error updating routine:", error);
      return { error: error.message || "রুটিন আপডেট করতে সমস্যা হয়েছে।" };
    }
    if (!updated) {
      return { error: "রুটিনটি আপডেট করা যায়নি (রেকর্ড পাওয়া যায়নি)।" };
    }

    revalidatePath("/dashboard/academic/routine");
    revalidatePath("/dashboard/academic/routine/builder");
    revalidatePath("/portal");
    revalidatePath("/teacher-portal");
    revalidatePath("/portal/routine");
    revalidatePath("/teacher-portal/routine");
    return { success: true };
  } catch (err: any) {
    console.error("Exception in updateRoutine:", err);
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

export async function deleteRoutine(id: string) {
  const guard = await writeGuard("routineDelete");
  if (!guard.allowed || !guard.madrasaId) return { error: "রুটিন মুছে ফেলার অনুমতি নেই।" };

  try {
    const routineId = String(id || "").trim();
    if (!routineId) return { error: "রুটিন আইডি পাওয়া যায়নি।" };

    const supabase = await createClient();
    const { data: existingRoutine, error: fetchErr } = await supabase
      .from("routines")
      .select("id, class_id")
      .eq("madrasa_id", guard.madrasaId)
      .eq("id", routineId)
      .maybeSingle();

    if (fetchErr) {
      return { error: fetchErr.message || "রুটিন যাচাই করতে সমস্যা হয়েছে।" };
    }
    if (!existingRoutine) {
      return { error: "রুটিনটি পাওয়া যায়নি।" };
    }

    const scopeErr = await checkTeacherRoutineClassScope(existingRoutine.class_id);
    if (scopeErr) return { error: scopeErr };

    const { data: deleted, error } = await softDeleteRows(
      supabase,
      "routines",
      (q) => q.eq("madrasa_id", guard.madrasaId).eq("id", routineId),
      { select: "id", maybeSingle: true },
    );

    if (error) {
      console.error("Error deleting routine:", error);
      return { error: error.message || "রুটিন মুছতে সমস্যা হয়েছে।" };
    }
    if (!deleted) {
      return { error: "রুটিনটি মুছে ফেলা যায়নি (রেকর্ড পাওয়া যায়নি)।" };
    }

    revalidatePath("/dashboard/academic/routine");
    revalidatePath("/dashboard/academic/routine/builder");
    revalidatePath("/portal");
    revalidatePath("/teacher-portal");
    revalidatePath("/portal/routine");
    revalidatePath("/teacher-portal/routine");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

export async function deleteRoutineAction(formData: FormData) {
  const id = formData.get("id") as string;
  if (id) {
    await deleteRoutine(id);
  }
}

export async function copyDayRoutine(params: {
  class_id: string;
  routine_type: string;
  from_day: string;
  to_days: string[];
  overwrite?: boolean;
}) {
  const guard = await writeGuard("routineDelete");
  if (!guard.allowed || !guard.madrasaId) return { error: "রুটিন কপি করার অনুমতি নেই।" };

  try {
    const { class_id, routine_type, from_day, to_days, overwrite = true } = params;
    if (!class_id || !isValidRoutineDay(from_day) || !Array.isArray(to_days) || to_days.length === 0) {
      return { error: "সঠিক দিন ও জামাত নির্বাচন করুন।" };
    }
    const targetDays = Array.from(
      new Set(to_days.map((d) => String(d || "").trim()).filter((d) => d && d !== from_day))
    );
    if (targetDays.some((d) => !isValidRoutineDay(d))) {
      return { error: "টার্গেট দিনগুলো সঠিক নয়।" };
    }
    if (targetDays.length === 0) {
      return { error: "কপি করার জন্য ভিন্ন একটি দিন নির্বাচন করুন।" };
    }

    const scopeErr = await checkTeacherRoutineClassScope(class_id);
    if (scopeErr) return { error: scopeErr };

    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const finalMadrasaId = guard.madrasaId;
    if (!(await validReferences(supabase, finalMadrasaId, { classes: class_id }))) {
      return { error: "নির্বাচিত জামাতটি পাওয়া যায়নি।" };
    }

    // 1. Fetch source day routines
    const { data: sourceRoutines, error: srcErr } = await supabase
      .from("routines")
      .select("*")
      .eq("madrasa_id", finalMadrasaId)
      .eq("class_id", class_id)
      .eq("routine_type", routine_type)
      .eq("day_of_week", from_day)
      .order("start_time", { ascending: true });

    if (srcErr || !sourceRoutines || sourceRoutines.length === 0) {
      return { error: `"${from_day}" বারে কপি করার মতো কোনো রুটিন পাওয়া যায়নি।` };
    }

    // 2. Validate overlaps for ALL target days BEFORE mutating anything
    for (const targetDay of targetDays) {
      for (const item of sourceRoutines) {
        const itemStart = normalizeRoutineTime(item.start_time);
        const itemEnd = normalizeRoutineTime(item.end_time);
        if (!itemStart || !itemEnd) continue;
        const decoded = decodeRoutineMeta(item.room_number);
        const conflictErr = await detectRoutineConflict(supabase, finalMadrasaId, {
          day_of_week: targetDay,
          routine_type: item.routine_type || routine_type,
          start_time: itemStart,
          end_time: itemEnd,
          class_id: item.class_id,
          teacher_id: item.teacher_id || null,
          room: decoded.room,
          ignoreClassId: overwrite ? class_id : undefined,
        });
        if (conflictErr) {
          return { error: `${targetDay}: ${conflictErr}` };
        }
      }
    }

    // 3. Snapshot target day rows before soft-delete so we can restore if bulk insert fails
    const backupRows: any[] = [];
    const softDeletedTargetIds: string[] = [];
    let overwriteDeleteMode: "soft" | "hard_fallback" = "soft";
    if (overwrite) {
      for (const targetDay of targetDays) {
        const { data: existingTarget } = await supabase
          .from("routines")
          .select("id, madrasa_id, class_id, subject_id, teacher_id, day_of_week, start_time, end_time, room_number, routine_type")
          .eq("madrasa_id", finalMadrasaId)
          .eq("class_id", class_id)
          .eq("routine_type", routine_type)
          .eq("day_of_week", targetDay);
        if (Array.isArray(existingTarget) && existingTarget.length > 0) {
          for (const row of existingTarget) {
            const { id: rowId, ...rest } = row;
            backupRows.push(rest);
            if (rowId) softDeletedTargetIds.push(String(rowId));
          }
        }
      }

      for (const targetDay of targetDays) {
        const { error, mode } = await softDeleteRows(supabase, "routines", (q) =>
          q
            .eq("madrasa_id", finalMadrasaId)
            .eq("class_id", class_id)
            .eq("routine_type", routine_type)
            .eq("day_of_week", targetDay),
        );
        if (mode === "hard_fallback") overwriteDeleteMode = "hard_fallback";
        if (error) {
          return { error: error.message || "আগের রুটিন সরাতে সমস্যা হয়েছে।" };
        }
      }
    }

    // 4. Prepare bulk insert list
    const newItems: any[] = [];
    for (const targetDay of targetDays) {
      for (const item of sourceRoutines) {
        newItems.push({
          madrasa_id: finalMadrasaId,
          class_id: item.class_id,
          subject_id: item.subject_id,
          teacher_id: item.teacher_id,
          day_of_week: targetDay,
          start_time: item.start_time,
          end_time: item.end_time,
          room_number: item.room_number,
          routine_type: item.routine_type,
        });
      }
    }

    if (newItems.length > 0) {
      const { error: insErr } = await supabase.from("routines").insert(newItems);
      if (insErr) {
        console.error("Error bulk inserting routines:", insErr);
        // Compensate: restore deleted target-day routines so we never leave data wiped
        if (overwrite) {
          try {
            if (overwriteDeleteMode === "soft" && softDeletedTargetIds.length > 0) {
              await restoreSoftDeletedRows(supabase, "routines", (q) =>
                q.eq("madrasa_id", finalMadrasaId).in("id", softDeletedTargetIds),
              );
            } else if (backupRows.length > 0) {
              await supabase.from("routines").insert(backupRows);
            }
          } catch {
            // Best-effort restore
          }
        }
        return { error: insErr.message || "রুটিন কপি করতে সমস্যা হয়েছে।" };
      }
    }

    revalidatePath("/dashboard/academic/routine");
    revalidatePath("/dashboard/academic/routine/builder");
    revalidatePath("/portal");
    revalidatePath("/teacher-portal");
    revalidatePath("/portal/routine");
    revalidatePath("/teacher-portal/routine");
    return { success: true, count: newItems.length };
  } catch (err: any) {
    console.error("Exception in copyDayRoutine:", err);
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

export async function clearDayRoutines(params: {
  class_id: string;
  routine_type: string;
  day_of_week: string;
}) {
  const guard = await writeGuard("routineDelete");
  if (!guard.allowed || !guard.madrasaId) return { error: "রুটিন মুছে ফেলার অনুমতি নেই।" };

  try {
    if (!params.class_id || !isValidRoutineDay(params.day_of_week)) {
      return { error: "সঠিক জামাত ও বার নির্বাচন করুন।" };
    }

    const scopeErr = await checkTeacherRoutineClassScope(params.class_id);
    if (scopeErr) return { error: scopeErr };

    const supabase = await createClient();
    if (!(await validReferences(supabase, guard.madrasaId, { classes: params.class_id }))) {
      return { error: "নির্বাচিত জামাতটি পাওয়া যায়নি।" };
    }

    const { error } = await softDeleteRows(supabase, "routines", (q) =>
      q
        .eq("madrasa_id", guard.madrasaId)
        .eq("class_id", params.class_id)
        .eq("routine_type", params.routine_type)
        .eq("day_of_week", params.day_of_week),
    );

    if (error) {
      return { error: error.message || "দিনের রুটিন ক্লিয়ার করতে সমস্যা হয়েছে।" };
    }

    revalidatePath("/dashboard/academic/routine");
    revalidatePath("/dashboard/academic/routine/builder");
    revalidatePath("/portal");
    revalidatePath("/teacher-portal");
    revalidatePath("/portal/routine");
    revalidatePath("/teacher-portal/routine");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "সার্ভার এরর।" };
  }
}
