"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { writeGuard } from "@/lib/action-authorization";
import { hasRole, linkedStudents, webIdentity, webTeacher } from "@/lib/portal/identity";
import { studentRoles } from "@/lib/portal/rules";
import { toDhakaDateString } from "@/lib/date-utils";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { createAdminClient } from "@/lib/supabase/server";
import { logAuditEvent } from "@/lib/audit-log";
import {
  MAX_LIVE_SESSIONS,
  enforceLiveSessionCap,
  filterLiveSessionsForJamaat,
  normalizeLiveSessions,
  parseTimeToMinutes,
  validateAndClassifyLiveUrl,
  type LiveSessionRecord,
} from "@/lib/live-sessions";

export interface LiveSessionClassOption {
  id: string;
  name: string;
}

export interface LiveSessionTeacherOption {
  id: string;
  name: string;
}

export interface AdminLiveSessionsWorkspaceData {
  sessions: LiveSessionRecord[];
  classes: LiveSessionClassOption[];
  teachers: LiveSessionTeacherOption[];
  todayDate: string;
}

type LiveSessionActor =
  | {
      mode: "admin";
      madrasaId: string;
      userId: string;
      actorEmail: string | null;
      actorName: string;
      teacherId: null;
      allowedClassIds: null;
    }
  | {
      mode: "teacher";
      madrasaId: string;
      userId: string;
      actorEmail: string | null;
      actorName: string;
      teacherId: string | null;
      allowedClassIds: string[];
    };

const LIVE_REVALIDATE_PATHS = [
  "/dashboard/academic/routine/live",
  "/dashboard/academic/routine",
  "/portal",
  "/portal/routine",
  "/teacher-portal/routine",
  "/teacher-portal",
];

function isValidIsoCalendarDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

async function verifyJamaatAndTeacherInTenant(params: {
  madrasaId: string;
  jamaatId: string;
  teacherId?: string | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const adminClient = await createAdminClient();

  const { data: classRow, error: classErr } = await adminClient
    .from("classes")
    .select("id")
    .eq("id", params.jamaatId)
    .eq("madrasa_id", params.madrasaId)
    .maybeSingle();

  if (classErr || !classRow) {
    return { ok: false, error: "নির্বাচিত জামাতটি এই মাদরাসায় পাওয়া যায়নি।" };
  }

  if (params.teacherId) {
    const { data: teacherRow, error: teacherErr } = await adminClient
      .from("teachers")
      .select("id")
      .eq("id", params.teacherId)
      .eq("madrasa_id", params.madrasaId)
      .maybeSingle();

    if (teacherErr || !teacherRow) {
      return { ok: false, error: "নির্বাচিত শিক্ষক এই মাদরাসায় পাওয়া যায়নি।" };
    }
  }

  return { ok: true };
}

function revalidateLivePaths() {
  for (const path of LIVE_REVALIDATE_PATHS) {
    revalidatePath(path);
  }
}

async function resolveLiveSessionActor(): Promise<
  { ok: true; actor: LiveSessionActor } | { ok: false; error: string }
> {
  // 1. Admin / Staff with routine module access
  const guard = await writeGuard("routine");
  if (guard.allowed && guard.madrasaId && guard.userId) {
    return {
      ok: true,
      actor: {
        mode: "admin",
        madrasaId: String(guard.madrasaId),
        userId: String(guard.userId),
        actorEmail: guard.actorEmail || null,
        actorName: guard.actorName || guard.actorEmail || "প্রশাসক",
        teacherId: null,
        allowedClassIds: null,
      },
    };
  }

  // 2. Teacher Portal fallback (follow teacher-portal routine guard pattern)
  try {
    const teacherCtx = await webTeacher(false);
    if (teacherCtx?.i?.tenant && teacherCtx?.i?.user?.id) {
      const userId = String(teacherCtx.i.user.id);
      const allowedClassIds = Array.isArray(teacherCtx.scope?.classes)
        ? teacherCtx.scope.classes.map((c: any) => String(c?.id || "")).filter(Boolean)
        : [];
      return {
        ok: true,
        actor: {
          mode: "teacher",
          madrasaId: String(teacherCtx.i.tenant),
          userId,
          actorEmail: teacherCtx.i.user.email ? String(teacherCtx.i.user.email) : null,
          actorName: teacherCtx.scope?.display?.name || "উস্তাদ",
          teacherId: teacherCtx.scope?.teacher?.id
            ? String(teacherCtx.scope.teacher.id)
            : null,
          allowedClassIds,
        },
      };
    }
  } catch {
    // Fall through to unauthorized
  }

  return {
    ok: false,
    error: "লাইভ ক্লাস পরিচালনার অনুমতি আপনার নেই।",
  };
}

/**
 * Enforces teacher ownership on edit/delete:
 * A teacher can only mutate a session where `session.created_by === actor.userId`
 * OR (`actor.teacherId && session.teacher_id === actor.teacherId`).
 */
function canActorMutateSession(
  actor: LiveSessionActor,
  session: LiveSessionRecord
): boolean {
  if (actor.mode === "admin") return true;
  if (session.created_by && session.created_by === actor.userId) return true;
  if (actor.teacherId && session.teacher_id && session.teacher_id === actor.teacherId) {
    return true;
  }
  return false;
}

/**
 * Loads all live sessions, classes, and teachers for the admin management UI.
 */
export async function getAdminLiveSessionsData(): Promise<AdminLiveSessionsWorkspaceData> {
  const todayDate = toDhakaDateString();
  const guard = await writeGuard("routine");
  if (!guard.allowed || !guard.madrasaId) {
    return { sessions: [], classes: [], teachers: [], todayDate };
  }

  try {
    const adminClient = await createAdminClient();
    const [meta, classesRes, teachersRes] = await Promise.all([
      getMadrasaMetadata(guard.madrasaId),
      adminClient
        .from("classes")
        .select("id, name")
        .eq("madrasa_id", guard.madrasaId)
        .order("name", { ascending: true }),
      adminClient
        .from("teachers")
        .select("id, first_name, last_name")
        .eq("madrasa_id", guard.madrasaId)
        .order("first_name", { ascending: true }),
    ]);

    const sessions = normalizeLiveSessions(meta.live_sessions);
    const classes: LiveSessionClassOption[] = (classesRes.data || []).map((c: any) => ({
      id: String(c.id),
      name: String(c.name || c.id),
    }));
    const teachers: LiveSessionTeacherOption[] = (teachersRes.data || [])
      .map((t: any) => ({
        id: String(t.id),
        name: `${t.first_name || ""} ${t.last_name || ""}`.trim(),
      }))
      .filter((t) => t.id && t.name);

    return { sessions, classes, teachers, todayDate };
  } catch (error) {
    console.error("Error loading admin live sessions:", error);
    return { sessions: [], classes: [], teachers: [], todayDate };
  }
}

/**
 * Authenticated server-side portal loader for a student's own jamaat ONLY.
 * Verifies authenticated caller identity, tenant match, and student/teacher/staff
 * jamaat access so arbitrary callers cannot read another tenant's or jamaat's links.
 */
export async function getPortalLiveSessionsForJamaat(
  madrasaId: string,
  jamaatId: string | null | undefined
): Promise<LiveSessionRecord[]> {
  if (!madrasaId || !jamaatId) return [];
  try {
    const cleanMadrasaId = String(madrasaId).trim();
    const cleanJamaatId = String(jamaatId).trim();
    if (!cleanMadrasaId || !cleanJamaatId) return [];

    const identity = await webIdentity();
    if (!identity || String(identity.tenant || "") !== cleanMadrasaId) {
      return [];
    }

    if (hasRole(identity, studentRoles)) {
      const linked = await linkedStudents(identity);
      const allowedJamaats = new Set(
        (linked?.students || []).map((s: any) => String(s?.class_id || "")).filter(Boolean)
      );
      if (!allowedJamaats.has(cleanJamaatId)) {
        return [];
      }
    } else {
      const actorAuth = await resolveLiveSessionActor();
      if (!actorAuth.ok || actorAuth.actor.madrasaId !== cleanMadrasaId) {
        return [];
      }
      if (
        actorAuth.actor.mode === "teacher" &&
        !actorAuth.actor.allowedClassIds.includes(cleanJamaatId)
      ) {
        return [];
      }
    }

    const meta = await getMadrasaMetadata(cleanMadrasaId);
    const all = normalizeLiveSessions(meta.live_sessions);
    return filterLiveSessionsForJamaat(all, cleanJamaatId);
  } catch {
    return [];
  }
}

/**
 * Creates a new live class session under `meta.live_sessions`.
 */
export async function createLiveSession(input: {
  title: string;
  jamaat_id: string;
  jamaat_name: string;
  subject?: string;
  teacher_name?: string;
  teacher_id?: string | null;
  date?: string;
  start_time: string;
  end_time: string;
  url: string;
}): Promise<{ success?: boolean; session?: LiveSessionRecord; error?: string }> {
  const auth = await resolveLiveSessionActor();
  if (!auth.ok) return { error: auth.error };
  const actor = auth.actor;

  const title = String(input?.title || "").trim();
  const jamaatId = String(input?.jamaat_id || "").trim();
  const jamaatName = String(input?.jamaat_name || "").trim() || "নির্ধারিত জামাত";
  const subject = String(input?.subject || "").trim();
  const date = String(input?.date || toDhakaDateString()).trim() || toDhakaDateString();
  const startTime = String(input?.start_time || "").trim();
  const endTime = String(input?.end_time || "").trim();

  if (!title) return { error: "ক্লাসের শিরোনাম আবশ্যক।" };
  if (!jamaatId) return { error: "জামাত নির্বাচন করুন।" };
  if (!isValidIsoCalendarDate(date)) {
    return { error: "সঠিক তারিখ (YYYY-MM-DD) প্রদান করুন।" };
  }

  // Strict fail-closed teacher class scope check: unassigned teachers cannot create sessions
  if (
    actor.mode === "teacher" &&
    (actor.allowedClassIds.length === 0 || !actor.allowedClassIds.includes(jamaatId))
  ) {
    return {
      error: "আপনি কেবল আপনার নির্ধারিত জামাতের জন্য লাইভ ক্লাস তৈরি করতে পারবেন।",
    };
  }

  const startMin = parseTimeToMinutes(startTime);
  const endMin = parseTimeToMinutes(endTime);
  if (startMin === null || endMin === null) {
    return { error: "সঠিক শুরুর ও শেষের সময় (HH:MM) প্রদান করুন।" };
  }
  if (endMin <= startMin) {
    return { error: "শেষের সময় অবশ্যই শুরুর সময়ের পরে হতে হবে।" };
  }

  const urlCheck = validateAndClassifyLiveUrl(input?.url || "");
  if (!urlCheck.ok) {
    return { error: urlCheck.error };
  }

  const teacherName =
    actor.mode === "teacher"
      ? actor.actorName
      : String(input?.teacher_name || "").trim() || actor.actorName;
  const teacherId =
    actor.mode === "teacher"
      ? actor.teacherId
      : input?.teacher_id
        ? String(input.teacher_id).trim()
        : null;

  try {
    const refCheck = await verifyJamaatAndTeacherInTenant({
      madrasaId: actor.madrasaId,
      jamaatId,
      teacherId,
    });
    if (!refCheck.ok) {
      return { error: refCheck.error };
    }

    const meta = await getMadrasaMetadata(actor.madrasaId);
    const existing = normalizeLiveSessions(meta.live_sessions);
    const nowIso = new Date().toISOString();

    const session: LiveSessionRecord = {
      id: `live_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
      title,
      jamaat_id: jamaatId,
      jamaat_name: jamaatName,
      subject,
      teacher_name: teacherName,
      teacher_id: teacherId,
      date,
      start_time: startTime,
      end_time: endTime,
      url: urlCheck.url,
      provider: urlCheck.provider,
      created_by: actor.userId,
      is_active: true,
      created_at: nowIso,
      updated_at: nowIso,
    };

    meta.live_sessions = enforceLiveSessionCap(
      [session, ...existing],
      MAX_LIVE_SESSIONS
    );
    const saved = await saveMadrasaMetadata(actor.madrasaId, meta);
    if (!saved) {
      return { error: "লাইভ ক্লাস সংরক্ষণ করা যায়নি।" };
    }

    await logAuditEvent({
      madrasaId: actor.madrasaId,
      actorId: actor.userId,
      actorEmail: actor.actorEmail,
      module: "routine",
      action: "LIVE_SESSION_CREATED",
      entityType: "live_session",
      entityId: session.id,
      entityLabel: `${session.title} (${session.jamaat_name})`,
      summary: `লাইভ ক্লাস যুক্ত: ${session.title} — ${session.jamaat_name} (${session.date} ${session.start_time}–${session.end_time}, ${session.provider})`,
      newValue: {
        id: session.id,
        title: session.title,
        jamaat_id: session.jamaat_id,
        date: session.date,
        start_time: session.start_time,
        end_time: session.end_time,
        provider: session.provider,
      },
    });

    revalidateLivePaths();
    return { success: true, session };
  } catch (error: any) {
    return { error: error?.message || "লাইভ ক্লাস সংরক্ষণ ব্যর্থ হয়েছে।" };
  }
}

/**
 * Updates an existing live class session.
 * Enforces teacher ownership rule: teachers can only edit their own sessions.
 */
export async function updateLiveSession(
  sessionId: string,
  input: {
    title?: string;
    jamaat_id?: string;
    jamaat_name?: string;
    subject?: string;
    teacher_name?: string;
    teacher_id?: string | null;
    date?: string;
    start_time?: string;
    end_time?: string;
    url?: string;
    is_active?: boolean;
  }
): Promise<{ success?: boolean; session?: LiveSessionRecord; error?: string }> {
  const auth = await resolveLiveSessionActor();
  if (!auth.ok) return { error: auth.error };
  const actor = auth.actor;

  const id = String(sessionId || "").trim();
  if (!id) return { error: "সেশন আইডি আবশ্যক।" };

  try {
    const meta = await getMadrasaMetadata(actor.madrasaId);
    const sessions = normalizeLiveSessions(meta.live_sessions);
    const idx = sessions.findIndex((s) => s.id === id);
    if (idx === -1) return { error: "লাইভ ক্লাস সেশন খুঁজে পাওয়া যায়নি।" };

    const prev = sessions[idx];
    if (!canActorMutateSession(actor, prev)) {
      return {
        error: "আপনি কেবল নিজের তৈরি লাইভ ক্লাস সেশন সম্পাদনা করতে পারবেন।",
      };
    }

    const nextTitle =
      input.title !== undefined ? String(input.title).trim() : prev.title;
    const nextJamaatId =
      input.jamaat_id !== undefined ? String(input.jamaat_id).trim() : prev.jamaat_id;
    const nextJamaatName =
      input.jamaat_name !== undefined
        ? String(input.jamaat_name).trim() || prev.jamaat_name
        : prev.jamaat_name;
    const nextDate =
      input.date !== undefined ? String(input.date).trim() : prev.date;
    const nextStart =
      input.start_time !== undefined ? String(input.start_time).trim() : prev.start_time;
    const nextEnd =
      input.end_time !== undefined ? String(input.end_time).trim() : prev.end_time;

    if (!nextTitle) return { error: "ক্লাসের শিরোনাম খালি রাখা যাবে না।" };
    if (!nextJamaatId) return { error: "জামাত নির্বাচন করুন।" };
    if (!isValidIsoCalendarDate(nextDate)) {
      return { error: "সঠিক তারিখ (YYYY-MM-DD) প্রদান করুন।" };
    }

    // Strict fail-closed teacher class scope check
    if (
      actor.mode === "teacher" &&
      (actor.allowedClassIds.length === 0 || !actor.allowedClassIds.includes(nextJamaatId))
    ) {
      return {
        error: "আপনি কেবল আপনার নির্ধারিত জামাতের জন্য লাইভ ক্লাস নির্ধারণ করতে পারবেন।",
      };
    }

    const startMin = parseTimeToMinutes(nextStart);
    const endMin = parseTimeToMinutes(nextEnd);
    if (startMin === null || endMin === null || endMin <= startMin) {
      return { error: "সঠিক শুরুর ও শেষের সময় (HH:MM) প্রদান করুন।" };
    }

    const nextTeacherId =
      actor.mode === "teacher"
        ? prev.teacher_id
        : input.teacher_id !== undefined
          ? input.teacher_id
            ? String(input.teacher_id).trim()
            : null
          : prev.teacher_id;

    const refCheck = await verifyJamaatAndTeacherInTenant({
      madrasaId: actor.madrasaId,
      jamaatId: nextJamaatId,
      teacherId: nextTeacherId,
    });
    if (!refCheck.ok) {
      return { error: refCheck.error };
    }

    let nextUrl = prev.url;
    let nextProvider = prev.provider;
    if (input.url !== undefined) {
      const urlCheck = validateAndClassifyLiveUrl(input.url);
      if (!urlCheck.ok) return { error: urlCheck.error };
      nextUrl = urlCheck.url;
      nextProvider = urlCheck.provider;
    }

    const updated: LiveSessionRecord = {
      ...prev,
      title: nextTitle,
      jamaat_id: nextJamaatId,
      jamaat_name: nextJamaatName,
      subject:
        input.subject !== undefined ? String(input.subject).trim() : prev.subject,
      teacher_name:
        actor.mode === "teacher"
          ? prev.teacher_name
          : input.teacher_name !== undefined
            ? String(input.teacher_name).trim() || prev.teacher_name
            : prev.teacher_name,
      teacher_id: nextTeacherId,
      date: nextDate,
      start_time: nextStart,
      end_time: nextEnd,
      url: nextUrl,
      provider: nextProvider,
      is_active:
        input.is_active !== undefined ? Boolean(input.is_active) : prev.is_active,
      updated_at: new Date().toISOString(),
    };

    sessions[idx] = updated;
    meta.live_sessions = enforceLiveSessionCap(sessions, MAX_LIVE_SESSIONS);
    const saved = await saveMadrasaMetadata(actor.madrasaId, meta);
    if (!saved) {
      return { error: "লাইভ ক্লাস আপডেট সংরক্ষণ করা যায়নি।" };
    }

    await logAuditEvent({
      madrasaId: actor.madrasaId,
      actorId: actor.userId,
      actorEmail: actor.actorEmail,
      module: "routine",
      action: "LIVE_SESSION_UPDATED",
      entityType: "live_session",
      entityId: updated.id,
      entityLabel: `${updated.title} (${updated.jamaat_name})`,
      summary: `লাইভ ক্লাস আপডেট: ${updated.title} (${updated.date} ${updated.start_time}–${updated.end_time})`,
      oldValue: { title: prev.title, date: prev.date, start_time: prev.start_time, url: prev.url },
      newValue: { title: updated.title, date: updated.date, start_time: updated.start_time, url: updated.url },
    });

    revalidateLivePaths();
    return { success: true, session: updated };
  } catch (error: any) {
    return { error: error?.message || "লাইভ ক্লাস আপডেট ব্যর্থ হয়েছে।" };
  }
}

/**
 * Deletes a live class session.
 * Enforces teacher ownership rule: teachers can only delete their own sessions.
 */
export async function deleteLiveSession(
  sessionId: string
): Promise<{ success?: boolean; error?: string }> {
  const auth = await resolveLiveSessionActor();
  if (!auth.ok) return { error: auth.error };
  const actor = auth.actor;

  const id = String(sessionId || "").trim();
  if (!id) return { error: "সেশন আইডি আবশ্যক।" };

  try {
    const meta = await getMadrasaMetadata(actor.madrasaId);
    const sessions = normalizeLiveSessions(meta.live_sessions);
    const target = sessions.find((s) => s.id === id);
    if (!target) return { error: "লাইভ ক্লাস সেশন খুঁজে পাওয়া যায়নি।" };

    if (!canActorMutateSession(actor, target)) {
      return {
        error: "আপনি কেবল নিজের তৈরি লাইভ ক্লাস সেশন মুছতে পারবেন।",
      };
    }

    meta.live_sessions = sessions.filter((s) => s.id !== id);
    const saved = await saveMadrasaMetadata(actor.madrasaId, meta);
    if (!saved) {
      return { error: "লাইভ ক্লাস মুছে ফেলা সংরক্ষণ করা যায়নি।" };
    }

    await logAuditEvent({
      madrasaId: actor.madrasaId,
      actorId: actor.userId,
      actorEmail: actor.actorEmail,
      module: "routine",
      action: "LIVE_SESSION_DELETED",
      entityType: "live_session",
      entityId: target.id,
      entityLabel: `${target.title} (${target.jamaat_name})`,
      summary: `লাইভ ক্লাস মুছে ফেলা হয়েছে: ${target.title} (${target.date} ${target.start_time})`,
      oldValue: { title: target.title, jamaat_id: target.jamaat_id, date: target.date },
    });

    revalidateLivePaths();
    return { success: true };
  } catch (error: any) {
    return { error: error?.message || "লাইভ ক্লাস মুছে ফেলা ব্যর্থ হয়েছে।" };
  }
}
