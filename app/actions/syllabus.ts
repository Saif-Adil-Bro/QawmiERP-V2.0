"use server";
import {webIdentity,hasRole,webTeacher,teacherSchedule,teacherStudents} from '@/lib/portal/identity';
import {rows,childLogs} from '@/lib/portal/queries';
import {studentRoles,teacherRoles,portalHolidays,validDate} from '@/lib/portal/rules';
import {toDhakaDateString} from '@/lib/date-utils';

import { writeGuard } from "@/lib/action-authorization";
import { revalidatePath } from "next/cache";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "./students";
import {
  getMadrasaMetadata,
  getMadrasaMetadataWithRevision,
  saveMadrasaMetadata,
} from "@/lib/sessions";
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
  getMadrasaSyllabusesWithRevision,
  saveMadrasaSyllabuses,
  getMadrasaDailyClasses,
  getMadrasaDailyClassesWithRevision,
  saveMadrasaDailyClasses,
} from "@/lib/syllabus-server";

const VALID_CLASS_TYPES = new Set<ClassType>([
  "NEW_LESSON",
  "REVISION",
  "NEW_AND_REVISION",
  "PRACTICE",
  "ASSESSMENT",
  "NO_ACADEMIC_CLASS",
]);

/**
 * Resolves the authenticated user and target madrasa ID with operation-scoped permission guards.
 */
async function resolveContext(mode: "read" | "teacherWrite" | "adminWrite" = "adminWrite") {
  const guardModule =
    mode === "read" ? "syllabusRead" : mode === "teacherWrite" ? "syllabus" : "syllabusAdmin";
  const guard = await writeGuard(guardModule);
  const i = await webIdentity();
  if (
    !guard.allowed ||
    !i ||
    (hasRole(i, studentRoles) &&
      !hasRole(i, [...teacherRoles, "super_admin", "admin", "muhtamim", "naib_muhtamim", "exam_manager", "office_staff"]))
  ) {
    throw new Error("অনুমতি নেই।");
  }
  const t = await webTeacher();
  if (t && mode === "adminWrite") throw new Error("এই পরিবর্তন প্রশাসনের জন্য সংরক্ষিত।");
  return { user: i.user, madrasaId: i.tenant, t, logAudit: guard.logAudit };
}
function ownsLesson(t: NonNullable<Awaited<ReturnType<typeof webTeacher>>>, lesson: any) {
  return (
    t.scope.classes.some((c) => c.id === lesson.class_id) &&
    (lesson.teacher_id
      ? t.scope.keys.includes(lesson.teacher_id) || lesson.teacher_id === t.i.user.id
      : t.scope.assignments.some(
          (a) => a.class_id === lesson.class_id && a.subject_id === lesson.subject_id
        ))
  );
}
function canTeacherSyncKitabLesson(
  t: NonNullable<Awaited<ReturnType<typeof webTeacher>>>,
  lesson: any
) {
  if (!t.scope.classes.some((c) => c.id === lesson.class_id)) return false;
  if (ownsLesson(t, lesson)) return true;
  if ((t.scope.inCharge || []).some((ic) => ic.id === lesson.class_id)) return true;
  return false;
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
    const { user, madrasaId, t } = await resolveContext("read");
    const admin = await createAdminClient();

    // 1. Fetch metadata and auxiliary tables concurrently
    const [meta, classes, subjects, teachers, routines, { data: madrasa }] = await Promise.all([
      t?.scope.meta || getMadrasaMetadata(madrasaId),
      t?.scope.classes || rows(() => admin.from("classes").select("id,name,description").eq("madrasa_id", madrasaId).order("name")),
      t
        ? t.scope.assignments.map((a) => a.subjects).filter(Boolean)
        : rows(() => admin.from("subjects").select("id,name,code").eq("madrasa_id", madrasaId).order("name")),
      t
        ? [t.scope.teacher ? { id: t.scope.teacher.id, first_name: t.scope.teacher.first_name, last_name: t.scope.teacher.last_name } : null].filter(Boolean)
        : rows(() => admin.from("teachers").select("id,first_name,last_name").eq("madrasa_id", madrasaId)),
      t
        ? teacherSchedule(t.i, t.scope).then((s) => s.routines)
        : rows(() =>
            admin
              .from("routines")
              .select("id,class_id,subject_id,teacher_id,day_of_week,start_time,end_time,room_number,routine_type, classes(name), subjects(name), teachers(first_name,last_name)")
              .eq("madrasa_id", madrasaId)
          ),
      admin.from("madrasas").select("id,name,address").eq("id", madrasaId).maybeSingle(),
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
        currentUser: { id: user.id },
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
    const { madrasaId, t } = await resolveContext("read");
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
    const { madrasaId, logAudit } = await resolveContext("adminWrite");
    const admin = await createAdminClient();
    const { syllabuses, revision: metaRevision } = await getMadrasaSyllabusesWithRevision(madrasaId);

    const now = new Date().toISOString();

    const targetClassId = String(syllabusData.class_id || "").trim();
    const targetSubjectId = String(syllabusData.subject_id || "").trim();
    const targetTeacherId = syllabusData.teacher_id ? String(syllabusData.teacher_id).trim() : "";

    if (targetClassId) {
      const { data: clsRow } = await admin
        .from("classes")
        .select("id")
        .eq("madrasa_id", madrasaId)
        .eq("id", targetClassId)
        .maybeSingle();
      if (!clsRow) return { success: false, error: "নির্বাচিত জামাতটি আপনার মাদরাসায় পাওয়া যায়নি।" };
    }
    if (targetSubjectId) {
      const { data: subRow } = await admin
        .from("subjects")
        .select("id")
        .eq("madrasa_id", madrasaId)
        .eq("id", targetSubjectId)
        .maybeSingle();
      if (!subRow) return { success: false, error: "নির্বাচিত বিষয়টি আপনার মাদরাসায় পাওয়া যায়নি।" };
    }
    if (targetTeacherId) {
      const { data: teacherRow } = await admin
        .from("teachers")
        .select("id")
        .eq("madrasa_id", madrasaId)
        .eq("id", targetTeacherId)
        .maybeSingle();
      if (!teacherRow) return { success: false, error: "নির্বাচিত শিক্ষক আপনার মাদরাসায় পাওয়া যায়নি।" };
    }

    if (syllabusData.id) {
      // Update existing
      const index = syllabuses.findIndex((s) => s.id === syllabusData.id);
      if (index === -1) {
        return { success: false, error: "সিলেবাস খুঁজে পাওয়া যায়নি।" };
      }

      const merged = {
        ...syllabuses[index],
        ...syllabusData,
        madrasa_id: madrasaId,
        updated_at: now,
      } as Syllabus;

      if (merged.status === "ACTIVE" && merged.class_id && merged.subject_id) {
        const dupActive = syllabuses.some(
          (s, idx) =>
            idx !== index &&
            s.status === "ACTIVE" &&
            s.class_id === merged.class_id &&
            s.subject_id === merged.subject_id &&
            String(s.session_id || s.academic_year || "") ===
              String(merged.session_id || merged.academic_year || "")
        );
        if (dupActive) {
          return {
            success: false,
            error: "এই জামাত, বিষয় ও শিক্ষাবর্ষে ইতিমধ্যে একটি সক্রিয় সিলেবাস রয়েছে।",
          };
        }
      }

      syllabuses[index] = merged;
    } else {
      // Create new
      if (!targetClassId) {
        return { success: false, error: "জামাত নির্বাচন আবশ্যক।" };
      }
      const meta = await getMadrasaMetadata(madrasaId);
      const sessionDefaults = await resolveActiveSessionDefaults(admin, madrasaId, meta);
      const resolvedStartDate = syllabusData.start_date || sessionDefaults.startDate;
      const resolvedEndDate = syllabusData.end_date || sessionDefaults.endDate;
      if (!resolvedStartDate || !resolvedEndDate) {
        return { success: false, error: "সিলেবাস শুরু ও সমাপ্তির তারিখ আবশ্যক।" };
      }
      if (resolvedEndDate < resolvedStartDate) {
        return { success: false, error: "সিলেবাসের সমাপ্তির তারিখ শুরুর তারিখের আগে হতে পারবে না।" };
      }

      const resolvedSessionId = syllabusData.session_id || sessionDefaults.sessionId || undefined;
      const resolvedYear = syllabusData.academic_year || sessionDefaults.academicYear || "";
      if (targetSubjectId) {
        const dupActive = syllabuses.some(
          (s) =>
            s.status === "ACTIVE" &&
            s.class_id === targetClassId &&
            s.subject_id === targetSubjectId &&
            String(s.session_id || s.academic_year || "") ===
              String(resolvedSessionId || resolvedYear || "")
        );
        if (dupActive) {
          return {
            success: false,
            error: "এই জামাত, বিষয় ও শিক্ষাবর্ষে ইতিমধ্যে একটি সক্রিয় সিলেবাস রয়েছে।",
          };
        }
      }

      const newSyllabus: Syllabus = {
        id: `syl_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        madrasa_id: madrasaId,
        class_id: targetClassId,
        class_name: syllabusData.class_name || "",
        subject_id: targetSubjectId,
        subject_name: syllabusData.subject_name || "",
        book_name: syllabusData.book_name || syllabusData.subject_name || "",
        total_pages: Number(syllabusData.total_pages) || 0,
        start_page: Number(syllabusData.start_page) || 1,
        end_page: Number(syllabusData.end_page) || Number(syllabusData.total_pages) || 0,
        current_page: Number(syllabusData.current_page) || Number(syllabusData.start_page) || 1,
        planned_daily_pages: Number(syllabusData.planned_daily_pages) || 0,
        planned_daily_topics: Number(syllabusData.planned_daily_topics) || 0,
        teacher_id: targetTeacherId || undefined,
        teacher_name: syllabusData.teacher_name,
        session_id: resolvedSessionId,
        academic_year: resolvedYear,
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

    if (!(await saveMadrasaSyllabuses(madrasaId, syllabuses, { expectedRevision: metaRevision }))) {
      throw new Error("অন্য কোনো পরিবর্তনের সাথে সংঘর্ষ হয়েছে বা সিলেবাস সংরক্ষিত হয়নি।");
    }

    await logAudit({
      action: syllabusData.id ? "SYLLABUS_UPDATED" : "SYLLABUS_CREATED",
      module: "syllabus",
      entityType: "syllabus",
      entityId: syllabusData.id || syllabuses[0]?.id || null,
      entityLabel: syllabusData.book_name || syllabusData.subject_name || null,
      summary: syllabusData.id
        ? "সিলেবাস কাঠামো আপডেট করা হয়েছে।"
        : "নতুন সিলেবাস তৈরি করা হয়েছে।",
      metadata: {
        class_id: targetClassId || null,
        subject_id: targetSubjectId || null,
      },
    }).catch((err) => {
      console.error("[AUDIT_FAIL][syllabus]", err);
    });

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
export async function deleteSyllabusAction(syllabusId: string, stepUpToken?: string) {
  try {
    const authz = await writeGuard("syllabusAdmin", undefined, {
      riskLevel: "CRITICAL",
      actionScope: "syllabus.delete",
      stepUpToken,
    });
    if (!authz.allowed) {
      return { success: false, error: authz.error || "সিলেবাস মুছে ফেলার অনুমতি নেই।" };
    }
    if (!authz.madrasaId) {
      return { success: false, error: "মাদরাসা আইডি পাওয়া যায়নি।" };
    }
    const madrasaId = authz.madrasaId;
    const { meta: metaSnapshot, revision: metaRevision } = await getMadrasaMetadataWithRevision(
      madrasaId,
      true
    );
    const syllabuses: Syllabus[] = Array.isArray(metaSnapshot?.syllabuses)
      ? metaSnapshot.syllabuses
      : [];
    const dailyClasses: DailyClassRecord[] = Array.isArray(metaSnapshot?.daily_classes)
      ? metaSnapshot.daily_classes
      : [];

    const exists = syllabuses.find((s) => s.id === syllabusId);
    if (!exists) {
      return { success: false, error: "সিলেবাস খুঁজে পাওয়া যায়নি।" };
    }

    const linkedRecords = dailyClasses.filter((d) => d.syllabus_id === syllabusId).length;
    if (linkedRecords > 0) {
      return {
        success: false,
        error: `এই সিলেবাসের সাথে ${linkedRecords}টি দৈনিক ক্লাস রেকর্ড যুক্ত রয়েছে। আগে সংশ্লিষ্ট রেকর্ডগুলো সরিয়ে নিন।`,
      };
    }

    const filtered = syllabuses.filter((s) => s.id !== syllabusId);
    const saved = await saveMadrasaSyllabuses(madrasaId, filtered, {
      expectedRevision: metaRevision,
    });
    if (!saved) {
      return { success: false, error: "সিলেবাস মুছে ফেলা সংরক্ষণ করা যায়নি।" };
    }

    await authz.logAudit({
      action: "SYLLABUS_DELETED",
      module: "syllabus",
      entityType: "syllabus",
      entityId: syllabusId,
      entityLabel: exists.book_name || exists.subject_name || syllabusId,
      summary: `সিলেবাস মুছে ফেলা হয়েছে (${exists.class_name || exists.class_id})।`,
      severity: "CRITICAL",
    }).catch((err) => {
      console.error("[AUDIT_FAIL][syllabus]", err);
    });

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
  if (
    i &&
    (!hasRole(i, studentRoles) ||
      hasRole(i, [...teacherRoles, "super_admin", "admin", "muhtamim", "naib_muhtamim", "office_staff"]))
  ) {
    const t = await webTeacher();
    return { madrasaId: i.tenant, user: i.user, userRow: i.userRow, t, logAudit: guard.logAudit };
  }
  if (guard.madrasaId) {
    const t = await webTeacher();
    return {
      madrasaId: guard.madrasaId,
      user: { id: guard.userId },
      userRow: { full_name: guard.actorName },
      t,
      logAudit: guard.logAudit,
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
  const { meta: metaSnapshot, revision: metaRevision } = await getMadrasaMetadataWithRevision(
    madrasaId,
    true
  );
  const syllabuses: Syllabus[] = Array.isArray(metaSnapshot?.syllabuses)
    ? metaSnapshot.syllabuses
    : [];
  const dailyClasses: DailyClassRecord[] = Array.isArray(metaSnapshot?.daily_classes)
    ? metaSnapshot.daily_classes
    : [];

  if (!validDate(payload.date)) throw new Error("তারিখ সঠিক নয়।");
  if (!VALID_CLASS_TYPES.has(payload.class_type)) {
    throw new Error("ক্লাসের ধরন সঠিক নয়।");
  }
  if (payload.date > toDhakaDateString()) {
    throw new Error("ভবিষ্যতের তারিখে দৈনিক ক্লাস রেকর্ড করা যাবে না।");
  }
  if (payload.new_topic_progress && typeof payload.new_topic_progress === "object") {
    for (const val of Object.values(payload.new_topic_progress)) {
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        throw new Error("টপিক অগ্রগতির মান ০ থেকে ১০০-এর মধ্যে হতে হবে।");
      }
    }
  }
  const available = syllabuses.filter(
    (s) =>
      s.class_id === payload.class_id &&
      (!t ||
        ownsLesson(t, s) ||
        (allowClassScopedKitabMatch && canTeacherSyncKitabLesson(t, s)))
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
  if (!payload.record_id && payload.source !== "kitab" && targetSyllabus) {
    const duplicate = dailyClasses.some(
      (d) =>
        d.date === payload.date &&
        d.class_id === payload.class_id &&
        d.syllabus_id === targetSyllabus.id &&
        d.class_type === payload.class_type &&
        d.source !== "kitab"
    );
    if (duplicate) {
      throw new Error("একই তারিখ, সিলেবাস ও ক্লাসের ধরনে দৈনিক রেকর্ড ইতিমধ্যে সংরক্ষিত আছে।");
    }
  }
  if (t) {
    if (
      !t.scope.classes.some((c) => c.id === payload.class_id) ||
      (payload.record_id &&
        (!existingRecord ||
          existingRecord.class_id !== payload.class_id ||
          (!ownsLesson(t, existingRecord) &&
            !(allowClassScopedKitabMatch && canTeacherSyncKitabLesson(t, existingRecord)))))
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
  }

  // 4. Save DailyClassRecord (atomically with updated syllabus under optimistic CAS)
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

  const atomicPayload: Record<string, unknown> = { daily_classes: dailyClasses };
  if (targetSyllabus && payload.class_type !== "NO_ACADEMIC_CLASS") {
    atomicPayload.syllabuses = syllabuses;
  }
  if (
    !(await saveMadrasaMetadata(madrasaId, atomicPayload, {
      partial: true,
      expectedRevision: metaRevision,
    }))
  ) {
    throw new Error("অন্য কোনো পরিবর্তনের সাথে সংঘর্ষ হয়েছে বা ক্লাস রেকর্ড সংরক্ষিত হয়নি।");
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
    const { madrasaId, t, logAudit } = await resolveContext("teacherWrite");
    const result = await executeRecordDailyClass({ madrasaId, t }, payload);
    if (result?.success) {
      await logAudit({
        action: payload.record_id ? "DAILY_CLASS_UPDATED" : "DAILY_CLASS_RECORDED",
        module: "syllabus",
        entityType: "daily_class_record",
        entityId: result.record?.id || payload.record_id || null,
        entityLabel: payload.subject_name || payload.class_name || null,
        summary: `দৈনিক ক্লাস রেকর্ড সংরক্ষিত হয়েছে (${payload.date}, ${payload.class_name || payload.class_id})।`,
        metadata: {
          class_id: payload.class_id,
          syllabus_id: result.record?.syllabus_id || payload.syllabus_id || null,
          class_type: payload.class_type,
          source: payload.source || "syllabus",
        },
      }).catch((err) => {
        console.error("[AUDIT_FAIL][syllabus]", err);
      });
    }
    return result;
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

    if (t && !canTeacherSyncKitabLesson(t, targetSyllabus)) {
      return { synced: false, status: "unauthorized", error: "এই সিলেবাসটি আপনাকে বরাদ্দ করা নেই।" };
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
        const { meta: freshMeta, revision: freshRev } = await getMadrasaMetadataWithRevision(
          madrasaId,
          true
        );
        const freshSyllabuses: Syllabus[] = Array.isArray(freshMeta?.syllabuses)
          ? freshMeta.syllabuses
          : [];
        const freshDailyClasses: DailyClassRecord[] = Array.isArray(freshMeta?.daily_classes)
          ? freshMeta.daily_classes
          : [];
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
          await saveMadrasaSyllabuses(madrasaId, freshSyllabuses, { expectedRevision: freshRev });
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

    const { meta: reconcileMeta, revision: reconcileRevision } =
      await getMadrasaMetadataWithRevision(madrasaId, true);
    const syllabuses: Syllabus[] = Array.isArray(reconcileMeta?.syllabuses)
      ? reconcileMeta.syllabuses
      : [];
    const dailyClasses: DailyClassRecord[] = Array.isArray(reconcileMeta?.daily_classes)
      ? reconcileMeta.daily_classes
      : [];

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

    if (
      t &&
      !canTeacherSyncKitabLesson(t, targetSyllabus || linkedRecord)
    ) {
      return { synced: false, status: "unauthorized", error: "এই সিলেবাস রেকর্ডটি আপনাকে বরাদ্দ করা নেই।" };
    }

    // Re-query kitab_logs from DB (never blindly trust caller-supplied remaining_logs)
    let authoritativeRemainingLogs: Array<{
      id?: string;
      page_from?: string | null;
      page_to?: string | null;
      notes?: string | null;
    }> = [];
    try {
      const admin = await createAdminClient();
      const { data: classStudents } = await admin
        .from("students")
        .select("id")
        .eq("madrasa_id", madrasaId)
        .eq("class_id", params.class_id);
      const studentIds = (classStudents || []).map((s: any) => s.id).filter(Boolean);
      if (studentIds.length > 0) {
        const { data: dbLogs } = await admin
          .from("kitab_logs")
          .select("id, kitab_name, page_from, page_to, notes")
          .eq("madrasa_id", madrasaId)
          .eq("log_date", params.date)
          .in("student_id", studentIds);
        const normTarget = normalizeKitabBookTitle(params.kitab_name);
        authoritativeRemainingLogs = (dbLogs || []).filter(
          (l: any) => normalizeKitabBookTitle(l?.kitab_name) === normTarget
        );
      }
    } catch {
      authoritativeRemainingLogs = [];
    }

    if (authoritativeRemainingLogs.length > 0) {
      const commonRange = deriveCommonSessionPageRange(authoritativeRemainingLogs);
      const commonNote = deriveCommonSessionNote(authoritativeRemainingLogs);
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
        kitab_log_ids: authoritativeRemainingLogs.map((l) => l.id || "").filter(Boolean),
      });
    }

    // Zero logs remain for this (class, kitab, date) -> remove ONLY the linked kitab daily record
    const filteredDailyClasses = dailyClasses.filter((d) => d.id !== linkedRecord!.id);
    const reconcilePayload: Record<string, unknown> = { daily_classes: filteredDailyClasses };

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
      reconcilePayload.syllabuses = syllabuses;
    }

    if (
      !(await saveMadrasaMetadata(madrasaId, reconcilePayload, {
        partial: true,
        expectedRevision: reconcileRevision,
      }))
    ) {
      return {
        synced: false,
        status: "error",
        error: "অন্য কোনো পরিবর্তনের সাথে সংঘর্ষ হয়েছে বা ক্লাস রেকর্ড মুছতে ব্যর্থ হয়েছে।",
      };
    }

    await ctx.logAudit({
      action: "KITAB_SYLLABUS_RECONCILED",
      module: "syllabus",
      entityType: "daily_class_record",
      entityId: linkedRecord.id,
      entityLabel: params.kitab_name,
      summary: `কিতাব সেশন মুছে ফেলায় সংশ্লিষ্ট দৈনিক সিলেবাস রেকর্ড রিকনসাইল করা হয়েছে (${params.date})।`,
      metadata: {
        class_id: params.class_id,
        syllabus_id: targetSyllabus?.id || null,
        date: params.date,
      },
      severity: "WARNING",
    }).catch((err) => {
      console.error("[AUDIT_FAIL][syllabus]", err);
    });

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
    const { madrasaId, t, logAudit } = await resolveContext("teacherWrite");
    const { syllabuses, revision: metaRevision } = await getMadrasaSyllabusesWithRevision(madrasaId);

    const sIndex = syllabuses.findIndex((s) => s.id === syllabusId);
    if (sIndex === -1) return { success: false, error: "সিলেবাস পাওয়া যায়নি" };

    const targetSyllabus = syllabuses[sIndex];
    if (t && !ownsLesson(t,targetSyllabus)) throw new Error('সিলেবাস বরাদ্দ করা নেই।');
    let found = false;

    for (const ch of targetSyllabus.chapters || []) {
      for (const topic of ch.topics || []) {
        if (topic.id === topicId && topic.absent_followup) {
          const fIndex = topic.absent_followup.findIndex((f) => f.student_id === studentId);
          if (fIndex !== -1) {
            topic.absent_followup[fIndex].is_makeup_done = true;
            topic.absent_followup[fIndex].makeup_date = AcademicWorkingDayCalculator.formatDate(new Date());
            found = true;
          }
        }
      }
    }

    if (!found) return { success: false, error: "রেকর্ড পাওয়া যায়নি" };

    targetSyllabus.updated_at = new Date().toISOString();
    if (!(await saveMadrasaSyllabuses(madrasaId, syllabuses, { expectedRevision: metaRevision }))) {
      throw new Error("অন্য কোনো পরিবর্তনের সাথে সংঘর্ষ হয়েছে বা সিলেবাস সংরক্ষিত হয়নি।");
    }

    await logAudit({
      action: "SYLLABUS_MAKEUP_COMPLETED",
      module: "syllabus",
      entityType: "syllabus",
      entityId: syllabusId,
      entityLabel: targetSyllabus.book_name || targetSyllabus.subject_name || syllabusId,
      summary: `অনুপস্থিত শিক্ষার্থীর মেকআপ পাঠ সম্পন্ন হিসেবে চিহ্নিত করা হয়েছে।`,
      metadata: { syllabus_id: syllabusId, topic_id: topicId, student_id: studentId },
    }).catch((err) => {
      console.error("[AUDIT_FAIL][syllabus]", err);
    });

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
    const { madrasaId, logAudit } = await resolveContext("adminWrite");
    if (
      !Number.isFinite(revisionIntervalDays) ||
      revisionIntervalDays < 1 ||
      revisionIntervalDays > 365
    ) {
      return { success: false, error: "রিভিশন ইন্টারভাল ১ থেকে ৩৬৫ দিনের মধ্যে হতে হবে।" };
    }
    const { syllabuses, revision: metaRevision } = await getMadrasaSyllabusesWithRevision(madrasaId);

    const target = syllabuses.find((s) => s.id === syllabusId);
    if (!target) return { success: false, error: "সিলেবাস পাওয়া যায়নি" };

    const previousInterval = target.revision_interval_days;
    target.revision_interval_days = Math.round(revisionIntervalDays);
    target.updated_at = new Date().toISOString();

    if (!(await saveMadrasaSyllabuses(madrasaId, syllabuses, { expectedRevision: metaRevision }))) {
      throw new Error("অন্য কোনো পরিবর্তনের সাথে সংঘর্ষ হয়েছে বা সিলেবাস সংরক্ষিত হয়নি।");
    }

    await logAudit({
      action: "SYLLABUS_SETTINGS_UPDATED",
      module: "syllabus",
      entityType: "syllabus",
      entityId: syllabusId,
      entityLabel: target.book_name || target.subject_name || syllabusId,
      summary: `সিলেবাস রিভিশন ইন্টারভাল ${previousInterval || 7} থেকে ${target.revision_interval_days} দিনে পরিবর্তন করা হয়েছে।`,
      metadata: {
        previous_interval: previousInterval,
        revision_interval_days: target.revision_interval_days,
      },
    }).catch((err) => {
      console.error("[AUDIT_FAIL][syllabus]", err);
    });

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
    const { madrasaId, logAudit } = await resolveContext("adminWrite");
    const { dailyClasses, revision: metaRevision } =
      await getMadrasaDailyClassesWithRevision(madrasaId);

    const existing = dailyClasses.find((d) => d.id === recordId);
    if (!existing) {
      return { success: false, error: "ক্লাস রেকর্ড পাওয়া যায়নি।" };
    }

    const filtered = dailyClasses.filter((d) => d.id !== recordId);
    const saved = await saveMadrasaDailyClasses(madrasaId, filtered, {
      expectedRevision: metaRevision,
    });
    if (!saved) {
      return {
        success: false,
        error: "অন্য কোনো পরিবর্তনের সাথে সংঘর্ষ হয়েছে বা ক্লাস রেকর্ড মুছে ফেলা সংরক্ষণ করা যায়নি।",
      };
    }

    await logAudit({
      action: "DAILY_CLASS_RECORD_DELETED",
      module: "syllabus",
      entityType: "daily_class_record",
      entityId: recordId,
      entityLabel: existing.subject_name || recordId,
      summary: `দৈনিক ক্লাস রেকর্ড মুছে ফেলা হয়েছে (${existing.date}, ${existing.class_name || existing.class_id})।`,
      metadata: {
        class_id: existing.class_id,
        syllabus_id: existing.syllabus_id || null,
        date: existing.date,
      },
      severity: "WARNING",
    }).catch((err) => {
      console.error("[AUDIT_FAIL][syllabus]", err);
    });

    revalidatePath("/dashboard/academic/syllabus");
    revalidatePath("/teacher-portal/syllabus");

    return { success: true, message: "ক্লাস রেকর্ড মুছে ফেলা হয়েছে।" };
  } catch (err: any) {
    return { success: false, error: err.message || "রেকর্ড মোছা ব্যর্থ হয়েছে" };
  }
}

/**
 * Initializes standard Qawmi syllabus templates on explicit user request with 0% progress
 * Merges only missing templates rather than overwriting existing syllabuses.
 */
export async function initializeQawmiTemplatesAction(options?: { stepUpToken?: string }) {
  try {
    const authz = await writeGuard("syllabusAdmin", undefined, {
      riskLevel: "CRITICAL",
      actionScope: "syllabus.initialize",
      stepUpToken: options?.stepUpToken,
    });
    if (!authz.allowed) {
      return { success: false, error: authz.error || "সিলেবাস টেমপ্লেট লোড করার অনুমতি নেই।" };
    }
    if (!authz.madrasaId) {
      return { success: false, error: "মাদরাসা আইডি পাওয়া যায়নি।" };
    }
    const madrasaId = authz.madrasaId;
    const admin = await createAdminClient();

    const [
      { syllabuses: existingSyllabuses, revision: metaRevision },
      { data: classes },
      { data: subjects },
      { data: teachers },
    ] = await Promise.all([
      getMadrasaSyllabusesWithRevision(madrasaId),
      admin.from("classes").select("id, name").eq("madrasa_id", madrasaId).order("name"),
      admin.from("subjects").select("id, name, code").eq("madrasa_id", madrasaId).order("name"),
      admin.from("teachers").select("id, first_name, last_name").eq("madrasa_id", madrasaId),
    ]);

    const templates = getDefaultSyllabuses(
      madrasaId,
      classes || [],
      subjects || [],
      teachers || []
    );

    const existingKeys = new Set(
      existingSyllabuses.map(
        (s) =>
          `${s.class_id}::${s.subject_id || normalizeKitabBookTitle(s.book_name || s.subject_name || "")}`
      )
    );
    const missingTemplates = templates.filter((tpl) => {
      const key = `${tpl.class_id}::${tpl.subject_id || normalizeKitabBookTitle(tpl.book_name || tpl.subject_name || "")}`;
      return !existingKeys.has(key);
    });

    if (missingTemplates.length === 0) {
      return { success: true, message: "সকল স্ট্যান্ডার্ড টেমপ্লেট ইতিমধ্যেই যুক্ত রয়েছে।" };
    }

    const merged = [...existingSyllabuses, ...missingTemplates];
    const saved = await saveMadrasaSyllabuses(madrasaId, merged, {
      expectedRevision: metaRevision,
    });
    if (!saved) {
      return { success: false, error: "সিলেবাস টেমপ্লেট সংরক্ষণ করা যায়নি।" };
    }

    await authz.logAudit({
      action: "SYLLABUS_TEMPLATES_INITIALIZED",
      module: "syllabus",
      entityType: "syllabus",
      summary: `${missingTemplates.length}টি কওমি স্ট্যান্ডার্ড সিলেবাস টেমপ্লেট যুক্ত করা হয়েছে।`,
      metadata: { added_count: missingTemplates.length },
      severity: "CRITICAL",
    }).catch((err) => {
      console.error("[AUDIT_FAIL][syllabus]", err);
    });

    revalidatePath("/dashboard/academic/syllabus");
    revalidatePath("/teacher-portal/syllabus");

    return {
      success: true,
      message: `${missingTemplates.length}টি কওমি স্ট্যান্ডার্ড সিলেবাস টেমপ্লেট যুক্ত করা হয়েছে।`,
    };
  } catch (err: any) {
    console.error("Error in initializeQawmiTemplatesAction:", err);
    return { success: false, error: err.message || "টেমপ্লেট লোড ব্যর্থ হয়েছে।" };
  }
}

/**
 * Clears all syllabuses for the current madrasa (Admin + Step-Up CRITICAL only)
 */
export async function clearAllSyllabusesAction(stepUpToken?: string) {
  try {
    const authz = await writeGuard("syllabusAdmin", undefined, {
      riskLevel: "CRITICAL",
      actionScope: "syllabus.clear",
      stepUpToken,
    });
    if (!authz.allowed) {
      return { success: false, error: authz.error || "সিলেবাস রিসেট করার অনুমতি নেই।" };
    }
    if (!authz.madrasaId) {
      return { success: false, error: "মাদরাসা আইডি পাওয়া যায়নি।" };
    }
    const { revision: metaRevision } = await getMadrasaSyllabusesWithRevision(authz.madrasaId);
    const saved = await saveMadrasaSyllabuses(authz.madrasaId, [], {
      expectedRevision: metaRevision,
    });
    if (!saved) {
      return { success: false, error: "সিলেবাস রিসেট সংরক্ষণ করা যায়নি।" };
    }

    await authz.logAudit({
      action: "SYLLABUS_ALL_CLEARED",
      module: "syllabus",
      entityType: "syllabus",
      summary: "মাদরাসার সকল সিলেবাস ডাটা রিসেট করা হয়েছে।",
      severity: "CRITICAL",
    }).catch((err) => {
      console.error("[AUDIT_FAIL][syllabus]", err);
    });

    revalidatePath("/dashboard/academic/syllabus");
    revalidatePath("/teacher-portal/syllabus");

    return { success: true, message: "সকল সিলেবাস ডাটা সফলভাবে রিসেট করা হয়েছে।" };
  } catch (err: any) {
    return { success: false, error: err.message || "সিলেবাস রিসেট ব্যর্থ হয়েছে।" };
  }
}

