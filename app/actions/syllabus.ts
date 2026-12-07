"use server";
import {webIdentity,hasRole,webTeacher,teacherSchedule,teacherStudents} from '@/lib/portal/identity';
import {rows,childLogs} from '@/lib/portal/queries';
import {studentRoles,portalHolidays,validDate} from '@/lib/portal/rules';
import {toDhakaDateString} from '@/lib/date-utils';

import { writeGuard } from "@/lib/action-authorization";
import { revalidatePath } from "next/cache";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "./students";
import { getMadrasaMetadata } from "@/lib/sessions";
import {
  Syllabus,
  DailyClassRecord,
  DailyClassRecordSource,
  SyllabusProgressEngine,
  getDefaultSyllabuses,
  SyllabusTopic,
  ClassType,
  CancellationReason,
  StudentEvaluation,
  AcademicWorkingDayCalculator,
  computeTodayActivitySummary,
  selectHeadlineRemainingWorkingDays,
  KITAB_SYLLABUS_ALREADY_RECORDED_NOTICE_BN,
  KITAB_NO_ACTIVE_SYLLABUS_NOTICE_BN,
  buildKitabSyllabusSessionKey,
  findActiveSyllabusForKitab,
  findMatchingDailyRecordForKitabSession,
  doesDailyRecordMatchSyllabus,
  deriveCommonSessionPageRange,
  deriveCommonSessionNote,
  parseKitabPageRange,
  resolveTopicsCoveredByPageRange,
  reconcileSyllabusProgressAfterRecordChange,
  normalizeKitabBookTitle,
} from "@/lib/syllabus";
import {
  getMadrasaSyllabuses,
  saveMadrasaSyllabuses,
  getMadrasaDailyClasses,
  saveMadrasaDailyClasses,
} from "@/lib/syllabus-server";

/**
 * Resolves the authenticated user and target madrasa ID
 */
async function resolveContext(allowTeacher=false) {
  const guard=await writeGuard('syllabus');
  const i=await webIdentity();
  if (!guard.allowed || !i || hasRole(i,studentRoles)) throw new Error('অনুমতি নেই।');
  const t=await webTeacher();
  if (t && !allowTeacher) throw new Error('এই পরিবর্তন প্রশাসনের জন্য সংরক্ষিত।');
  return {user:i.user,madrasaId:i.tenant,t};
}
function ownsLesson(t:NonNullable<Awaited<ReturnType<typeof webTeacher>>>,lesson:any) {
  return t.scope.classes.some(c=>c.id===lesson.class_id) && (lesson.teacher_id ? t.scope.keys.includes(lesson.teacher_id) || lesson.teacher_id===t.i.user.id : t.scope.assignments.some(a=>a.class_id===lesson.class_id && a.subject_id===lesson.subject_id));
}
async function resolveActiveSessionDefaults(admin: any, madrasaId: string, meta: any) {
  const metaSessions = Array.isArray(meta?.sessions) ? meta.sessions : [];
  let activeSession =
    metaSessions.find((s: any) => s?.is_current) ||
    metaSessions.find((s: any) => s?.status === "ACTIVE") ||
    null;

  if (!activeSession) {
    try {
      const { data: dbSessions } = await admin
        .from("academic_sessions")
        .select("id, name, academic_year, hijri_year, start_date, end_date, is_current, status")
        .eq("madrasa_id", madrasaId)
        .order("is_current", { ascending: false })
        .limit(5);
      if (Array.isArray(dbSessions) && dbSessions.length > 0) {
        activeSession =
          dbSessions.find((s: any) => s.is_current) ||
          dbSessions.find((s: any) => s.status === "ACTIVE") ||
          dbSessions[0];
      }
    } catch {
      // Ignore if academic_sessions table is absent
    }
  }

  return {
    sessionId: activeSession?.id ? String(activeSession.id) : "",
    academicYear: activeSession
      ? String(activeSession.name || activeSession.academic_year || activeSession.hijri_year || "")
      : "",
    startDate: activeSession?.start_date ? String(activeSession.start_date).slice(0, 10) : "",
    endDate: activeSession?.end_date ? String(activeSession.end_date).slice(0, 10) : "",
  };
}

/**
 * Fetches all necessary intelligence and operational data for Syllabus Intelligence
 */
export async function getSyllabusDashboardData(overrideTeacherId?: string) {
  try {
    const { user, madrasaId, t } = await resolveContext(true);
    const admin = await createAdminClient();

    // 1. Fetch metadata and auxiliary tables concurrently
    const [meta, classes, subjects, teachers, routines, { data: madrasa }] = await Promise.all([
      t?.scope.meta || getMadrasaMetadata(madrasaId),
      t?.scope.classes || rows(() => admin.from("classes").select("*").eq("madrasa_id", madrasaId).order("name")),
      t
        ? t.scope.assignments.map((a) => a.subjects).filter(Boolean)
        : rows(() => admin.from("subjects").select("id,name,code").eq("madrasa_id", madrasaId).order("name")),
      t
        ? [t.scope.teacher].filter(Boolean)
        : rows(() => admin.from("teachers").select("id,first_name,last_name,phone").eq("madrasa_id", madrasaId)),
      t
        ? teacherSchedule(t.i, t.scope).then((s) => s.routines)
        : rows(() =>
            admin
              .from("routines")
              .select("*, classes(name), subjects(name), teachers(first_name,last_name)")
              .eq("madrasa_id", madrasaId)
          ),
      admin.from("madrasas").select("*").eq("id", madrasaId).maybeSingle(),
    ]);
    const madrasaName = madrasa?.name || "",
      madrasaAddress = madrasa?.address || "";
    const activeHolidays = t
      ? portalHolidays(meta.academic_holidays, t.scope.classes)
      : (meta.academic_holidays || []).filter((h) => !h.is_archived);
    const defaultSession = await resolveActiveSessionDefaults(admin, madrasaId, meta);

    // B9: strictly use real stored syllabuses — never fabricate fake auto_syl_* records
    const filteredSyllabuses: Syllabus[] = ((meta as any).syllabuses || []).filter((s: any) =>
      t ? ownsLesson(t, s) : !overrideTeacherId || s.teacher_id === overrideTeacherId
    );
    const dailyClasses: DailyClassRecord[] = ((meta as any).daily_classes || []).filter(
      (s: any) => !t || ownsLesson(t, s)
    );
    const todayStr = toDhakaDateString();
    const allMetrics = filteredSyllabuses.map((s) =>
      SyllabusProgressEngine.calculateMetrics(s, dailyClasses, activeHolidays, routines, todayStr)
    );
    // 5. Aggregate KPIs
    const totalSyllabuses = allMetrics.length;
    let totalTopics = 0;
    let completedTopics = 0;
    let remainingTopics = 0;
    let onTrackCount = 0;
    let atRiskCount = 0;
    let behindCount = 0;
    let completedCount = 0;
    let notStartedCount = 0;
    let totalProgressSum = 0;

    allMetrics.forEach((m) => {
      totalTopics += m.total_topics;
      completedTopics += m.completed_topics;
      remainingTopics += m.remaining_topics;
      totalProgressSum += m.actual_progress_percentage;

      if (m.status === "COMPLETED") completedCount++;
      else if (m.status === "ON_TRACK") onTrackCount++;
      else if (m.status === "AT_RISK") atRiskCount++;
      else if (m.status === "BEHIND") behindCount++;
      else if (m.status === "NOT_STARTED") notStartedCount++;
    });

    // B6: Topic-weighted overallProgress matching the adjacent topic KPI strip
    const overallProgress =
      totalTopics > 0
        ? Math.round((completedTopics / totalTopics) * 100)
        : totalSyllabuses > 0
        ? Math.round(totalProgressSum / totalSyllabuses)
        : 0;

    // 6. Today's Academic Activity Breakdown (B2: teaching routines only, session-deduped)
    const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const todayDayName = dayNames[new Date(todayStr + "T00:00:00Z").getUTCDay()];
    const todayActivity = computeTodayActivitySummary({
      routines: routines || [],
      dailyRecords: dailyClasses,
      todayStr,
      todayDayName,
    });

    // B1: Headline remainingWorkingDays from the active syllabus with the nearest upcoming end_date
    const remainingWorkingDays = selectHeadlineRemainingWorkingDays(
      allMetrics,
      filteredSyllabuses,
      todayStr
    );

    return {
      success: true,
      data: {
        overallProgress,
        onTrackCount,
        atRiskCount,
        behindCount,
        completedCount,
        notStartedCount,
        totalTopics,
        completedTopics,
        remainingTopics,
        remainingWorkingDays,
        defaultSession,
        allMetrics,
        syllabuses: filteredSyllabuses,
        allSyllabuses: filteredSyllabuses,
        dailyClasses,
        todayActivity,
        classes: classes || [],
        subjects: subjects || [],
        teachers: teachers || [],
        routines: routines || [],
        holidays: activeHolidays,
        currentUser: user,
        madrasaName: madrasaName,
        madrasaAddress: madrasaAddress,
        madrasa: { id: madrasaId, name: madrasaName, address: madrasaAddress },
      },
    };
  } catch (err: any) {
    console.error("Error in getSyllabusDashboardData:", err);
    return { success: false, error: err.message || "Failed to load syllabus dashboard data" };
  }
}

/**
 * Fetches all syllabuses or filtered by class for auto-sync dropdowns
 */
export async function getSyllabusesForClassAction(classId?: string) {
  try {
    const { madrasaId,t } = await resolveContext(true);
    const filtered = (await getMadrasaSyllabuses(madrasaId)).filter(s=>(!classId || classId===s.class_id) && (!t || ownsLesson(t,s)));
    return { success: true, syllabuses: filtered };
  } catch (err: any) {
    console.error("Error in getSyllabusesForClassAction:", err);
    return { success: false, error: err.message || "Failed to fetch syllabuses", syllabuses: [] };
  }
}

/**
 * Saves a new Syllabus or updates an existing one (Full CRUD)
 */
export async function saveSyllabusAction(syllabusData: Partial<Syllabus>) {
  try {
    const { madrasaId } = await resolveContext();
    const syllabuses = await getMadrasaSyllabuses(madrasaId);

    const now = new Date().toISOString();

    if (syllabusData.id) {
      // Update existing
      const index = syllabuses.findIndex((s) => s.id === syllabusData.id);
      if (index === -1) {
        return { success: false, error: "সিলেবাস খুঁজে পাওয়া যায়নি।" };
      }

      syllabuses[index] = {
        ...syllabuses[index],
        ...syllabusData,
        updated_at: now,
      } as Syllabus;
    } else {
      // Create new
      const admin = await createAdminClient();
      const meta = await getMadrasaMetadata(madrasaId);
      const sessionDefaults = await resolveActiveSessionDefaults(admin, madrasaId, meta);
      const resolvedStartDate = syllabusData.start_date || sessionDefaults.startDate;
      const resolvedEndDate = syllabusData.end_date || sessionDefaults.endDate;
      if (!resolvedStartDate || !resolvedEndDate) {
        return { success: false, error: "সিলেবাস শুরু ও সমাপ্তির তারিখ আবশ্যক।" };
      }
      const newSyllabus: Syllabus = {
        id: `syl_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        madrasa_id: madrasaId,
        class_id: syllabusData.class_id || "",
        class_name: syllabusData.class_name || "",
        subject_id: syllabusData.subject_id || "",
        subject_name: syllabusData.subject_name || "",
        book_name: syllabusData.book_name || syllabusData.subject_name || "",
        total_pages: Number(syllabusData.total_pages) || 0,
        start_page: Number(syllabusData.start_page) || 1,
        end_page: Number(syllabusData.end_page) || Number(syllabusData.total_pages) || 0,
        current_page: Number(syllabusData.current_page) || Number(syllabusData.start_page) || 1,
        planned_daily_pages: Number(syllabusData.planned_daily_pages) || 0,
        planned_daily_topics: Number(syllabusData.planned_daily_topics) || 0,
        teacher_id: syllabusData.teacher_id,
        teacher_name: syllabusData.teacher_name,
        session_id: syllabusData.session_id || sessionDefaults.sessionId || undefined,
        academic_year: syllabusData.academic_year || sessionDefaults.academicYear || "",
        start_date: resolvedStartDate,
        end_date: resolvedEndDate,
        chapters: syllabusData.chapters || [],
        revision_interval_days: syllabusData.revision_interval_days || 7,
        status: "ACTIVE",
        created_at: now,
        updated_at: now,
      };
      syllabuses.unshift(newSyllabus);
    }

    if (!await saveMadrasaSyllabuses(madrasaId, syllabuses)) throw new Error('সিলেবাস সংরক্ষিত হয়নি।');

    revalidatePath("/dashboard/academic/syllabus");
    revalidatePath("/teacher-portal/syllabus");

    return { success: true, message: "সিলেবাস সফলভাবে সংরক্ষিত হয়েছে।" };
  } catch (err: any) {
    console.error("Error in saveSyllabusAction:", err);
    return { success: false, error: err.message || "সিলেবাস সংরক্ষণ ব্যর্থ হয়েছে।" };
  }
}

/**
 * Deletes a syllabus by ID
 */
export async function deleteSyllabusAction(syllabusId: string) {
  try {
    const { madrasaId } = await resolveContext();
    const syllabuses = await getMadrasaSyllabuses(madrasaId);

    const filtered = syllabuses.filter((s) => s.id !== syllabusId);
    await saveMadrasaSyllabuses(madrasaId, filtered);

    revalidatePath("/dashboard/academic/syllabus");
    revalidatePath("/teacher-portal/syllabus");

    return { success: true, message: "সিলেবাস মুছে ফেলা হয়েছে।" };
  } catch (err: any) {
    console.error("Error in deleteSyllabusAction:", err);
    return { success: false, error: err.message || "সিলেবাস মোছা ব্যর্থ হয়েছে।" };
  }
}

/**
 * -------------------------------------------------------------
 * DAILY CLASS RECORDING & AUTOMATIC SYLLABUS LINKING
 * -------------------------------------------------------------
 * 1. Links Daily Class with Syllabus Topics.
 * 2. If New Lesson: updates topic progress up to 100%, marks Completed.
 * 3. If Revision: DOES NOT double count or increase %; increments revisionCount and appends to revisionHistory.
 * 4. Links with existing Attendance/Hajira to track present vs absent student learning.
 * 5. Updates existing kitab_logs for full continuity across the platform.
 */
export interface RecordDailyClassPayload {
  record_id?: string;
  syllabus_id?: string;
  date: string; // YYYY-MM-DD
  class_id: string;
  class_name: string;
  subject_id: string;
  subject_name: string;
  teacher_id?: string;
  teacher_name?: string;
  class_type: ClassType;
  cancellation_reason?: CancellationReason;
  cancellation_notes?: string;
  chapter_id?: string;
  chapter_name?: string;
  new_topic_ids?: string[];
  new_topic_names?: string[];
  new_topic_progress?: Record<string, number>; // topicId -> new % (e.g. 50, 100)
  revision_topic_ids?: string[];
  revision_topic_names?: string[];
  page_from?: string;
  page_to?: string;
  notes?: string;
  student_evaluations?: StudentEvaluation[];
  source?: DailyClassRecordSource;
  kitab_session_key?: string;
  kitab_log_ids?: string[];
  skip_kitab_mirror?: boolean;
}

export interface KitabSyllabusSyncResult {
  synced: boolean;
  status:
    | "created"
    | "updated"
    | "deleted"
    | "already_recorded_in_syllabus"
    | "no_active_syllabus"
    | "noop"
    | "unauthorized"
    | "error";
  syllabusId?: string;
  recordId?: string;
  existingRecordId?: string;
  coveredTopicIds?: string[];
  notice?: string;
  error?: string;
}

async function resolveKitabBridgeContext() {
  const guard = await writeGuard("kitab");
  if (!guard.allowed) return null;
  const i = await webIdentity();
  if (i && !hasRole(i, studentRoles)) {
    const t = await webTeacher();
    return { madrasaId: i.tenant, user: i.user, userRow: i.userRow, t };
  }
  if (guard.madrasaId) {
    const t = await webTeacher();
    return {
      madrasaId: guard.madrasaId,
      user: { id: guard.userId },
      userRow: { full_name: guard.actorName },
      t,
    };
  }
  return null;
}

async function executeRecordDailyClass(
  ctx: {
    madrasaId: string;
    t: Awaited<ReturnType<typeof webTeacher>>;
    allowClassScopedKitabMatch?: boolean;
  },
  payload: RecordDailyClassPayload
) {
  const { madrasaId, t, allowClassScopedKitabMatch } = ctx;
  const admin = await createAdminClient();

  const now = new Date().toISOString();
  const syllabuses = await getMadrasaSyllabuses(madrasaId);
  const dailyClasses = await getMadrasaDailyClasses(madrasaId);

  if (!validDate(payload.date)) throw new Error("তারিখ সঠিক নয়।");
  const available = syllabuses.filter(
    (s) =>
      s.class_id === payload.class_id &&
      (!t ||
        ownsLesson(t, s) ||
        (allowClassScopedKitabMatch && t.scope.classes.some((c) => c.id === s.class_id)))
  );
  const targetSyllabus = payload.syllabus_id
    ? available.find((s) => s.id === payload.syllabus_id)
    : available.find((s) =>
        payload.subject_id
          ? s.subject_id === payload.subject_id
          : s.subject_name === payload.subject_name
      );
  if (payload.syllabus_id && !targetSyllabus) throw new Error("জামাত বা সিলেবাস বরাদ্দ করা নেই।");
  const existingRecord = payload.record_id
    ? dailyClasses.find((d) => d.id === payload.record_id)
    : undefined;
  if (t) {
    if (
      !t.scope.classes.some((c) => c.id === payload.class_id) ||
      (payload.record_id &&
        (!existingRecord ||
          existingRecord.class_id !== payload.class_id ||
          (!ownsLesson(t, existingRecord) && !allowClassScopedKitabMatch)))
    ) {
      throw new Error("জামাত বরাদ্দ করা নেই।");
    }
    if (
      !targetSyllabus &&
      !t.scope.assignments.some(
        (a) => a.class_id === payload.class_id && a.subject_id === payload.subject_id
      )
    ) {
      throw new Error("বিষয়টি আপনাকে বরাদ্দ করা নেই।");
    }
    if (targetSyllabus) {
      payload.subject_id = targetSyllabus.subject_id;
      payload.subject_name = targetSyllabus.book_name || targetSyllabus.subject_name;
    }
    payload.teacher_id = t.scope.teacher?.id || "";
    payload.teacher_name = t.i.userRow.full_name;
  }
  const classStudents = t
    ? await teacherStudents(t.i, t.scope, [payload.class_id])
    : await rows(() =>
        admin
          .from("students")
          .select("id,first_name,last_name,roll_number")
          .eq("madrasa_id", madrasaId)
          .eq("class_id", payload.class_id)
      );
  const roster = new Set(classStudents.map((s) => s.id));
  const sanitizedEvaluations =
    payload.source === "kitab" ? undefined : payload.student_evaluations;
  if (sanitizedEvaluations?.some((e) => !roster.has(e.student_id))) {
    throw new Error("মূল্যায়নের শিক্ষার্থী এই জামাতের নয়।");
  }
  const attendanceRows = await childLogs(
    admin,
    madrasaId,
    "attendance",
    Array.from(roster),
    payload.date
  );
  const totalStudentsCount = classStudents?.length || 0;
  const presentStudents: any[] = [];
  const absentStudents: any[] = [];
  let leaveCount = 0;

  (classStudents || []).forEach((st) => {
    const att = attendanceRows?.find((a) => a.student_id === st.id);
    if (att?.status === "Present") {
      presentStudents.push(st);
    } else if (att?.status === "Leave") {
      leaveCount++;
    } else if (att?.status === "Absent") {
      absentStudents.push({
        id: st.id,
        name: `${st.first_name || ""} ${st.last_name || ""}`.trim() || `রোল ${st.roll_number}`,
        roll: st.roll_number,
      });
    }
  });

  const markedCount = presentStudents.length + absentStudents.length + leaveCount;
  const unmarkedCount = Math.max(0, totalStudentsCount - markedCount);
  const attendanceSummary = {
    total: totalStudentsCount,
    present: presentStudents.length,
    absent: absentStudents.length,
    leave: leaveCount,
    marked: markedCount,
    unmarked: unmarkedCount,
    attendance_taken: totalStudentsCount > 0 ? markedCount > 0 : false,
    absent_students: absentStudents,
  };

  // 3. Update Syllabus Topics if academic teaching occurred
  if (targetSyllabus && payload.class_type !== "NO_ACADEMIC_CLASS") {
    // (A) NEW LESSON TOPICS: Update progress percentage & completion
    const newTopicIds = payload.new_topic_ids || [];
    const newProgressMap = payload.new_topic_progress || {};

    for (const ch of targetSyllabus.chapters || []) {
      for (const topic of ch.topics || []) {
        // Check if this topic was taught as a new lesson
        if (newTopicIds.includes(topic.id)) {
          const requestedProgress =
            newProgressMap[topic.id] !== undefined ? newProgressMap[topic.id] : 100;
          topic.progress_percentage = Math.max(topic.progress_percentage || 0, requestedProgress);

          if (topic.progress_percentage >= 100) {
            topic.status = "COMPLETED";
            if (!topic.initial_completed_date) {
              topic.initial_completed_date = payload.date;
              topic.initial_completed_by_teacher_id = payload.teacher_id;
              topic.initial_completed_by_teacher_name = payload.teacher_name;
            }
          } else if (topic.progress_percentage > 0) {
            topic.status = "IN_PROGRESS";
          }

          // Track absent students who missed this new lesson
          if (absentStudents.length > 0) {
            if (!topic.absent_followup) topic.absent_followup = [];
            absentStudents.forEach((abs) => {
              const alreadyRecorded = topic.absent_followup?.some(
                (f) => f.student_id === abs.id && f.missed_date === payload.date
              );
              if (!alreadyRecorded) {
                topic.absent_followup?.push({
                  student_id: abs.id,
                  student_name: abs.name,
                  roll_number: abs.roll,
                  missed_date: payload.date,
                  is_makeup_done: false,
                });
              }
            });
          }
        }

        // (B) REVISION TOPICS: DO NOT increase completion percentage!
        // Increment revision_count & add to revision_history
        const revisionTopicIds = payload.revision_topic_ids || [];
        if (revisionTopicIds.includes(topic.id)) {
          topic.revision_count = (topic.revision_count || 0) + 1;
          topic.last_revised_date = payload.date;

          if (!topic.revision_history) topic.revision_history = [];
          topic.revision_history.unshift({
            id: `rev_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
            date: payload.date,
            teacher_id: payload.teacher_id,
            teacher_name: payload.teacher_name,
            class_type: payload.class_type,
            notes: payload.notes || "দৈনিক দরস রিভিশন",
            student_evaluations: sanitizedEvaluations,
          });
        }
      }
    }

    // Update current_page pointer if page range is provided in lesson entry (B12)
    const parsedPages = parseKitabPageRange(payload.page_from, payload.page_to);
    if (parsedPages && parsedPages.to > 0) {
      const maxPagePointer =
        (targetSyllabus.end_page || targetSyllabus.total_pages || parsedPages.to) + 1;
      targetSyllabus.current_page = Math.min(
        maxPagePointer,
        Math.max(targetSyllabus.current_page || 0, parsedPages.to + 1)
      );
    }

    targetSyllabus.updated_at = now;
    if (!(await saveMadrasaSyllabuses(madrasaId, syllabuses))) {
      throw new Error("সিলেবাস সংরক্ষিত হয়নি।");
    }
  }

  // 4. Save DailyClassRecord
  const resolvedSource: DailyClassRecordSource =
    payload.source || existingRecord?.source || "syllabus";
  const newRecord: DailyClassRecord = {
    id: payload.record_id || `dc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    madrasa_id: madrasaId,
    syllabus_id: targetSyllabus?.id || payload.syllabus_id,
    source: resolvedSource,
    kitab_session_key: payload.kitab_session_key ?? existingRecord?.kitab_session_key,
    kitab_log_ids: payload.kitab_log_ids ?? existingRecord?.kitab_log_ids,
    date: payload.date,
    class_id: payload.class_id,
    class_name: payload.class_name,
    subject_id: payload.subject_id,
    subject_name: payload.subject_name,
    teacher_id: payload.teacher_id,
    teacher_name: payload.teacher_name,
    class_type: payload.class_type,
    cancellation_reason: payload.cancellation_reason,
    cancellation_notes: payload.cancellation_notes,
    chapter_id: payload.chapter_id,
    chapter_name: payload.chapter_name,
    new_topic_ids: payload.new_topic_ids || [],
    new_topic_names: payload.new_topic_names || [],
    new_topic_progress: payload.new_topic_progress,
    revision_topic_ids: payload.revision_topic_ids || [],
    revision_topic_names: payload.revision_topic_names || [],
    page_from: payload.page_from,
    page_to: payload.page_to,
    notes: payload.notes,
    student_attendance_summary: attendanceSummary,
    student_evaluations: sanitizedEvaluations,
    created_at: existingRecord?.created_at || now,
    updated_at: now,
  };

  if (payload.record_id) {
    const idx = dailyClasses.findIndex((d) => d.id === payload.record_id);
    if (idx !== -1) dailyClasses[idx] = newRecord;
    else dailyClasses.unshift(newRecord);
  } else {
    dailyClasses.unshift(newRecord);
  }

  if (!(await saveMadrasaDailyClasses(madrasaId, dailyClasses))) {
    throw new Error("ক্লাস রেকর্ড সংরক্ষিত হয়নি।");
  }

  // 5. Direct Link with existing kitab_logs for continuous backward compatibility
  // Skip mirroring when this record originated from Kitab diary to prevent circular loops
  // and preserve per-student kitab_logs (ratings & per-student page differences).
  if (
    !payload.skip_kitab_mirror &&
    resolvedSource !== "kitab" &&
    classStudents &&
    classStudents.length > 0 &&
    payload.class_type !== "NO_ACADEMIC_CLASS"
  ) {
    const topicsText = [
      ...(payload.new_topic_names || []).map((t) => `নতুন: ${t}`),
      ...(payload.revision_topic_names || []).map((t) => `রিভিশন: ${t}`),
    ].join(", ");

    const kitabName = payload.subject_name || "কিতাবাত ও দরস";

    for (const student of classStudents) {
      const studentEval = sanitizedEvaluations?.find((e) => e.student_id === student.id);
      if (!studentEval && !presentStudents.some((s) => s.id === student.id)) continue;
      const rating = studentEval?.rating || null;

      const logRecord = {
        madrasa_id: madrasaId,
        student_id: student.id,
        teacher_id: payload.teacher_id || null,
        log_date: payload.date,
        kitab_name: kitabName,
        page_from: payload.page_from || null,
        page_to: payload.page_to || null,
        performance_rating: rating,
        notes: topicsText || payload.notes || "দৈনিক পাঠ সম্পন্ন",
      };

      const { data: existing, error: lookupError } = await admin
        .from("kitab_logs")
        .select("id")
        .eq("madrasa_id", madrasaId)
        .eq("student_id", student.id)
        .eq("log_date", payload.date)
        .eq("kitab_name", kitabName)
        .maybeSingle();

      if (lookupError) throw lookupError;
      const write = existing?.id
        ? await admin
            .from("kitab_logs")
            .update(logRecord)
            .eq("id", existing.id)
            .eq("madrasa_id", madrasaId)
        : await admin.from("kitab_logs").insert(logRecord);
      if (write.error) throw write.error;
    }
  }

  revalidatePath("/dashboard/academic/syllabus");
  revalidatePath("/teacher-portal/syllabus");
  revalidatePath("/dashboard/kitab");
  revalidatePath("/teacher-portal/kitab");

  return {
    success: true as const,
    message: "দৈনিক ক্লাস ও সিলেবাস অগ্রগতি সফলভাবে সংরক্ষিত হয়েছে!",
    record: newRecord,
  };
}

export async function recordDailyClassAction(payload: RecordDailyClassPayload) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("syllabus");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const { madrasaId, t } = await resolveContext(true);
    return await executeRecordDailyClass({ madrasaId, t }, payload);
  } catch (err: any) {
    console.error("Error in recordDailyClassAction:", err);
    return { success: false, error: err.message || "দৈনিক ক্লাস রেকর্ড ব্যর্থ হয়েছে।" };
  }
}

/**
 * Kitab -> Syllabus class-session bridge (FOLLOWUP112).
 * Invoked from both Kitab entry paths (teacher-portal save-kitab API and
 * dashboard kitab create/update actions). Routes directly through the existing
 * recordDailyClassAction path (no duplicate calculation engine, no fabricated syllabus,
 * per-student ratings/page differences strictly isolated in kitab_logs).
 */
export async function syncKitabSessionToSyllabusAction(params: {
  class_id: string;
  class_name?: string;
  kitab_name: string;
  date: string;
  page_from?: string | null;
  page_to?: string | null;
  notes?: string | null;
  teacher_id?: string | null;
  teacher_name?: string | null;
  kitab_log_ids?: string[];
}): Promise<KitabSyllabusSyncResult> {
  try {
    const ctx = await resolveKitabBridgeContext();
    if (!ctx) {
      return { synced: false, status: "unauthorized", error: "অনুমতি নেই।" };
    }
    const { madrasaId, t, userRow } = ctx;

    if (!params.class_id || !params.kitab_name?.trim() || !validDate(params.date)) {
      return { synced: false, status: "noop" };
    }

    if (t && !t.scope.classes.some((c) => c.id === params.class_id)) {
      return { synced: false, status: "unauthorized", error: "জামাত বরাদ্দ করা নেই।" };
    }

    const [syllabuses, dailyClasses] = await Promise.all([
      getMadrasaSyllabuses(madrasaId),
      getMadrasaDailyClasses(madrasaId),
    ]);

    const targetSyllabus = findActiveSyllabusForKitab(
      syllabuses,
      params.class_id,
      params.kitab_name
    );

    if (!targetSyllabus) {
      return {
        synced: false,
        status: "no_active_syllabus",
        notice: KITAB_NO_ACTIVE_SYLLABUS_NOTICE_BN,
      };
    }

    const { existingManualRecord, existingKitabRecord } =
      findMatchingDailyRecordForKitabSession(dailyClasses, {
        madrasaId,
        classId: params.class_id,
        syllabus: targetSyllabus,
        date: params.date,
      });

    if (existingManualRecord) {
      return {
        synced: false,
        status: "already_recorded_in_syllabus",
        syllabusId: targetSyllabus.id,
        existingRecordId: existingManualRecord.id,
        notice: KITAB_SYLLABUS_ALREADY_RECORDED_NOTICE_BN,
      };
    }

    const covered = resolveTopicsCoveredByPageRange(
      targetSyllabus,
      params.page_from,
      params.page_to
    );

    const sessionKey = buildKitabSyllabusSessionKey(
      madrasaId,
      params.class_id,
      targetSyllabus.id,
      params.date
    );

    const prevTopicIds = existingKitabRecord?.new_topic_ids || [];
    const prevPageRange = existingKitabRecord
      ? parseKitabPageRange(existingKitabRecord.page_from, existingKitabRecord.page_to)
      : null;

    const normalizedPageFrom = covered.parsedRange
      ? String(covered.parsedRange.from)
      : params.page_from?.trim() || undefined;
    const normalizedPageTo = covered.parsedRange
      ? String(covered.parsedRange.to)
      : params.page_to?.trim() || undefined;

    const newTopicProgress: Record<string, number> = {};
    for (const id of covered.topicIds) {
      newTopicProgress[id] = 100;
    }

    const recordPayload: RecordDailyClassPayload = {
      record_id: existingKitabRecord?.id,
      syllabus_id: targetSyllabus.id,
      date: params.date,
      class_id: params.class_id,
      class_name: params.class_name || targetSyllabus.class_name || "",
      subject_id: targetSyllabus.subject_id || "",
      subject_name:
        targetSyllabus.book_name || targetSyllabus.subject_name || params.kitab_name.trim(),
      teacher_id:
        params.teacher_id || t?.scope.teacher?.id || targetSyllabus.teacher_id || "",
      teacher_name:
        params.teacher_name ||
        t?.i.userRow.full_name ||
        userRow?.full_name ||
        targetSyllabus.teacher_name ||
        "",
      class_type: "NEW_LESSON",
      new_topic_ids: covered.topicIds,
      new_topic_names: covered.topicNames,
      new_topic_progress: covered.topicIds.length > 0 ? newTopicProgress : undefined,
      page_from: normalizedPageFrom,
      page_to: normalizedPageTo,
      notes: params.notes?.trim() || undefined,
      source: "kitab",
      kitab_session_key: sessionKey,
      kitab_log_ids: Array.from(new Set((params.kitab_log_ids || []).filter(Boolean))),
      skip_kitab_mirror: true,
    };

    let res: any = await recordDailyClassAction({ ...recordPayload });
    if (!res?.success) {
      // Fallback for kitab-authorized roles (e.g. librarian or class-scoped substitute teacher)
      // through the exact same private daily-class engine after kitab auth + class check passed.
      try {
        res = await executeRecordDailyClass(
          { madrasaId, t, allowClassScopedKitabMatch: true },
          { ...recordPayload }
        );
      } catch (innerErr: any) {
        return {
          synced: false,
          status: "error",
          syllabusId: targetSyllabus.id,
          error: innerErr?.message || res?.error || "সিলেবাস সিঙ্ক ব্যর্থ হয়েছে।",
        };
      }
    }

    if (!res?.success) {
      return {
        synced: false,
        status: "error",
        syllabusId: targetSyllabus.id,
        error: res?.error || "সিলেবাস সিঙ্ক ব্যর্থ হয়েছে।",
      };
    }

    // Reconcile if an idempotent edit reduced the page range or dropped previously covered topics
    if (existingKitabRecord) {
      const nextTopicSet = new Set(covered.topicIds);
      const removedTopicIds = prevTopicIds.filter((id) => !nextTopicSet.has(id));
      const nextPageTo = covered.parsedRange?.to ?? null;
      const pageShrank =
        prevPageRange !== null && (nextPageTo === null || nextPageTo < prevPageRange.to);

      if (removedTopicIds.length > 0 || pageShrank) {
        const [freshSyllabuses, freshDailyClasses] = await Promise.all([
          getMadrasaSyllabuses(madrasaId),
          getMadrasaDailyClasses(madrasaId),
        ]);
        const freshTarget = freshSyllabuses.find((s) => s.id === targetSyllabus.id);
        if (freshTarget) {
          const syllabusRecords = freshDailyClasses.filter((d) =>
            doesDailyRecordMatchSyllabus(d, freshTarget, madrasaId)
          );
          reconcileSyllabusProgressAfterRecordChange(
            freshTarget,
            syllabusRecords,
            removedTopicIds,
            { recomputeCurrentPage: pageShrank }
          );
          freshTarget.updated_at = new Date().toISOString();
          await saveMadrasaSyllabuses(madrasaId, freshSyllabuses);
        }
      }
    }

    return {
      synced: true,
      status: existingKitabRecord ? "updated" : "created",
      syllabusId: targetSyllabus.id,
      recordId: res.record?.id || existingKitabRecord?.id,
      coveredTopicIds: covered.topicIds,
    };
  } catch (err: any) {
    console.error("Error in syncKitabSessionToSyllabusAction:", err);
    return {
      synced: false,
      status: "error",
      error: err?.message || "সিলেবাস সিঙ্ক ব্যর্থ হয়েছে।",
    };
  }
}

/**
 * Reconciles a linked Kitab daily class record when a kitab_logs row is deleted
 * or moved to another date/kitab.
 * - If remaining kitab logs still exist for the same (class, kitab, date),
 *   recomputes the session common page range and updates the linked daily record.
 * - If zero logs remain, deletes ONLY the linked source="kitab" daily record
 *   and reverts topics/current_page covered solely by it.
 * - Never touches non-kitab daily records.
 */
export async function reconcileDeletedKitabSessionAction(params: {
  class_id: string;
  class_name?: string;
  kitab_name: string;
  date: string;
  remaining_logs: Array<{
    id?: string;
    page_from?: string | null;
    page_to?: string | null;
    notes?: string | null;
  }>;
  teacher_id?: string | null;
  teacher_name?: string | null;
}): Promise<KitabSyllabusSyncResult> {
  try {
    const ctx = await resolveKitabBridgeContext();
    if (!ctx) {
      return { synced: false, status: "unauthorized", error: "অনুমতি নেই।" };
    }
    const { madrasaId, t } = ctx;

    if (!params.class_id || !params.kitab_name?.trim() || !validDate(params.date)) {
      return { synced: false, status: "noop" };
    }

    if (t && !t.scope.classes.some((c) => c.id === params.class_id)) {
      return { synced: false, status: "unauthorized", error: "জামাত বরাদ্দ করা নেই।" };
    }

    const [syllabuses, dailyClasses] = await Promise.all([
      getMadrasaSyllabuses(madrasaId),
      getMadrasaDailyClasses(madrasaId),
    ]);

    const activeSyllabus = findActiveSyllabusForKitab(
      syllabuses,
      params.class_id,
      params.kitab_name
    );

    let linkedRecord: DailyClassRecord | null = null;
    let targetSyllabus: Syllabus | null = activeSyllabus;

    if (activeSyllabus) {
      const matched = findMatchingDailyRecordForKitabSession(dailyClasses, {
        madrasaId,
        classId: params.class_id,
        syllabus: activeSyllabus,
        date: params.date,
      });
      linkedRecord = matched.existingKitabRecord;
    } else {
      const targetBookNorm = normalizeKitabBookTitle(params.kitab_name);
      linkedRecord =
        dailyClasses.find(
          (d) =>
            d.source === "kitab" &&
            d.date === params.date &&
            d.class_id === params.class_id &&
            normalizeKitabBookTitle(d.subject_name) === targetBookNorm
        ) || null;
      if (linkedRecord?.syllabus_id) {
        targetSyllabus = syllabuses.find((s) => s.id === linkedRecord!.syllabus_id) || null;
      }
    }

    if (!linkedRecord) {
      return { synced: false, status: "noop" };
    }

    if (params.remaining_logs && params.remaining_logs.length > 0) {
      const commonRange = deriveCommonSessionPageRange(params.remaining_logs);
      const commonNote = deriveCommonSessionNote(params.remaining_logs);
      return await syncKitabSessionToSyllabusAction({
        class_id: params.class_id,
        class_name: params.class_name,
        kitab_name: params.kitab_name,
        date: params.date,
        page_from: commonRange.page_from,
        page_to: commonRange.page_to,
        notes: commonNote,
        teacher_id: params.teacher_id,
        teacher_name: params.teacher_name,
        kitab_log_ids: params.remaining_logs.map((l) => l.id || "").filter(Boolean),
      });
    }

    // Zero logs remain for this (class, kitab, date) -> remove ONLY the linked kitab daily record
    const filteredDailyClasses = dailyClasses.filter((d) => d.id !== linkedRecord!.id);
    if (!(await saveMadrasaDailyClasses(madrasaId, filteredDailyClasses))) {
      return { synced: false, status: "error", error: "ক্লাস রেকর্ড মুছতে ব্যর্থ হয়েছে।" };
    }

    if (targetSyllabus) {
      const remainingForSyllabus = filteredDailyClasses.filter((d) =>
        doesDailyRecordMatchSyllabus(d, targetSyllabus!, madrasaId)
      );
      reconcileSyllabusProgressAfterRecordChange(
        targetSyllabus,
        remainingForSyllabus,
        linkedRecord.new_topic_ids || [],
        { recomputeCurrentPage: true }
      );
      targetSyllabus.updated_at = new Date().toISOString();
      await saveMadrasaSyllabuses(madrasaId, syllabuses);
    }

    revalidatePath("/dashboard/academic/syllabus");
    revalidatePath("/teacher-portal/syllabus");
    revalidatePath("/dashboard/kitab");
    revalidatePath("/teacher-portal/kitab");

    return {
      synced: true,
      status: "deleted",
      syllabusId: targetSyllabus?.id,
      recordId: linkedRecord.id,
    };
  } catch (err: any) {
    console.error("Error in reconcileDeletedKitabSessionAction:", err);
    return {
      synced: false,
      status: "error",
      error: err?.message || "সিলেবাস রেকর্ড রিকনসাইল ব্যর্থ হয়েছে।",
    };
  }
}

/**
 * Marks absent student makeup done
 */
export async function markStudentMakeupDoneAction(
  syllabusId: string,
  topicId: string,
  studentId: string
) {
  try {
    const { madrasaId,t } = await resolveContext(true);
    const syllabuses = await getMadrasaSyllabuses(madrasaId);

    const sIndex = syllabuses.findIndex((s) => s.id === syllabusId);
    if (sIndex === -1) return { success: false, error: "সিলেবাস পাওয়া যায়নি" };

    const targetSyllabus = syllabuses[sIndex];
    if (t && !ownsLesson(t,targetSyllabus)) throw new Error('সিলেবাস বরাদ্দ করা নেই।');
    let found = false;

    for (const ch of targetSyllabus.chapters || []) {
      for (const t of ch.topics || []) {
        if (t.id === topicId && t.absent_followup) {
          const fIndex = t.absent_followup.findIndex((f) => f.student_id === studentId);
          if (fIndex !== -1) {
            t.absent_followup[fIndex].is_makeup_done = true;
            t.absent_followup[fIndex].makeup_date = AcademicWorkingDayCalculator.formatDate(new Date());
            found = true;
          }
        }
      }
    }

    if (!found) return { success: false, error: "রেকর্ড পাওয়া যায়নি" };

    targetSyllabus.updated_at = new Date().toISOString();
    if (!await saveMadrasaSyllabuses(madrasaId, syllabuses)) throw new Error('সিলেবাস সংরক্ষিত হয়নি।');

    revalidatePath("/dashboard/academic/syllabus");
    revalidatePath("/teacher-portal/syllabus");

    return { success: true, message: "মেকআপ পাঠ সফলভাবে সম্পন্ন হিসেবে চিহ্নিত করা হয়েছে।" };
  } catch (err: any) {
    return { success: false, error: err.message || "ব্যর্থ হয়েছে" };
  }
}

/**
 * Updates syllabus revision interval setting
 */
export async function updateSyllabusSettingsAction(
  syllabusId: string,
  revisionIntervalDays: number
) {
  try {
    const { madrasaId } = await resolveContext();
    const syllabuses = await getMadrasaSyllabuses(madrasaId);

    const target = syllabuses.find((s) => s.id === syllabusId);
    if (!target) return { success: false, error: "সিলেবাস পাওয়া যায়নি" };

    target.revision_interval_days = revisionIntervalDays;
    target.updated_at = new Date().toISOString();

    if (!await saveMadrasaSyllabuses(madrasaId, syllabuses)) throw new Error('সিলেবাস সংরক্ষিত হয়নি।');

    revalidatePath("/dashboard/academic/syllabus");
    revalidatePath("/teacher-portal/syllabus");

    return { success: true, message: "রিভিশন ইন্টারভাল সফলভাবে আপডেট হয়েছে।" };
  } catch (err: any) {
    return { success: false, error: err.message || "আপডেট ব্যর্থ হয়েছে" };
  }
}

/**
 * Deletes a daily class record
 */
export async function deleteDailyClassRecordAction(recordId: string) {
  try {
    const { madrasaId } = await resolveContext();
    const dailyClasses = await getMadrasaDailyClasses(madrasaId);

    const filtered = dailyClasses.filter((d) => d.id !== recordId);
    await saveMadrasaDailyClasses(madrasaId, filtered);

    revalidatePath("/dashboard/academic/syllabus");
    revalidatePath("/teacher-portal/syllabus");

    return { success: true, message: "ক্লাস রেকর্ড মুছে ফেলা হয়েছে।" };
  } catch (err: any) {
    return { success: false, error: err.message || "রেকর্ড মোছা ব্যর্থ হয়েছে" };
  }
}

/**
 * Initializes standard Qawmi syllabus templates on explicit user request with 0% progress
 */
export async function initializeQawmiTemplatesAction() {
  try {
    const { madrasaId } = await resolveContext();
    const admin = await createAdminClient();

    const [
      { data: classes },
      { data: subjects },
      { data: teachers },
    ] = await Promise.all([
      admin.from("classes").select("id, name").eq("madrasa_id", madrasaId).order("name"),
      admin.from("subjects").select("id, name, code").eq("madrasa_id", madrasaId).order("name"),
      admin.from("teachers").select("id, first_name, last_name, phone").eq("madrasa_id", madrasaId),
    ]);

    const templates = getDefaultSyllabuses(
      madrasaId,
      classes || [],
      subjects || [],
      teachers || []
    );

    await saveMadrasaSyllabuses(madrasaId, templates);

    revalidatePath("/dashboard/academic/syllabus");
    revalidatePath("/teacher-portal/syllabus");

    return { success: true, message: "কওমি স্ট্যান্ডার্ড সিলেবাস টেমপ্লেট সফলভাবে যুক্ত করা হয়েছে।" };
  } catch (err: any) {
    console.error("Error in initializeQawmiTemplatesAction:", err);
    return { success: false, error: err.message || "টেমপ্লেট লোড ব্যর্থ হয়েছে।" };
  }
}

/**
 * Clears all syllabuses for the current madrasa
 */
export async function clearAllSyllabusesAction() {
  try {
    const { madrasaId } = await resolveContext();
    await saveMadrasaSyllabuses(madrasaId, []);

    revalidatePath("/dashboard/academic/syllabus");
    revalidatePath("/teacher-portal/syllabus");

    return { success: true, message: "সকল সিলেবাস ডাটা সফলভাবে রিসেট করা হয়েছে।" };
  } catch (err: any) {
    return { success: false, error: err.message || "সিলেবাস রিসেট ব্যর্থ হয়েছে।" };
  }
}

