"use server";
import {activatePlacements,schedulePlacement} from '@/lib/portal/promotion';
import {hasRole,webIdentity,linkedStudents,webTeacher,teacherStudents} from '@/lib/portal/identity';
import {studentRoles} from '@/lib/portal/rules';
import {hydrateStudentWithMetadata} from '@/lib/sessions';
import {rows} from '@/lib/portal/queries';

import { toDhakaDateStringFrom } from "@/lib/date-utils";
import { writeGuard } from "@/lib/action-authorization";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { getAuthMadrasaId } from "./students";
import {
  AcademicSession,
  StudentEnrollment,
  deduplicateSessions,
  getMadrasaMetadata,
  saveMadrasaMetadata,
} from "@/lib/sessions";
import { normalizeRollForComparison } from "@/lib/student-utils";

async function persistSessionActivation(tenant:string,before:any,meta:any,session:string|null) {
  if (!session) return saveMadrasaMetadata(tenant,meta);
  const changes=activatePlacements(meta,session);
  const {error}=await (await createAdminClient()).rpc('apply_portal_promotion',{p_tenant:tenant,p_before:before,p_after:meta,p_changes:changes});
  if(!error){revalidatePath('/portal','layout');revalidatePath('/teacher-portal','layout');}
  return !error;
}

const COOKIE_NAME = "qawmi_selected_session_id";

/**
 * Get the currently selected session ID from cookie
 */
export async function getSelectedSessionId(): Promise<string | null> {
  try {
    const cookieStore = await cookies();
    const cookie = cookieStore.get(COOKIE_NAME);
    return cookie?.value || null;
  } catch {
    return null;
  }
}

/**
 * Set the selected session ID in cookie (tenant-verified & HttpOnly)
 */
export async function setSelectedSessionCookie(sessionId: string) {
  try {
    const identity = await webIdentity();
    if (!identity) {
      return { error: "অননুমোদিত অ্যাক্সেস।" };
    }
    const cleanId = String(sessionId || "").trim();
    if (!cleanId || cleanId.length > 120 || !/^[a-zA-Z0-9_-]+$/.test(cleanId)) {
      return { error: "অবৈধ সেশন আইডি।" };
    }
    const meta = await getMadrasaMetadata(identity.tenant, true);
    const sessions = meta.sessions || [];
    if (!sessions.some((s) => s.id === cleanId)) {
      return { error: "নির্বাচিত শিক্ষাবর্ষটি এই মাদরাসায় পাওয়া যায়নি।" };
    }

    const cookieStore = await cookies();
    cookieStore.set(COOKIE_NAME, cleanId, {
      path: "/",
      httpOnly: true,
      maxAge: 60 * 60 * 24 * 365, // 1 year
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    });
    return { success: true };
  } catch (err: any) {
    return { error: err.message };
  }
}

/**
 * Get all academic sessions for current madrasa
 */
export async function getAcademicSessions(targetMadrasaId?: string): Promise<AcademicSession[]> {
  try {
    const madrasaId = await getAuthMadrasaId();
    if (!madrasaId || (targetMadrasaId && targetMadrasaId!==madrasaId)) return [];
    const meta = await getMadrasaMetadata(madrasaId);
    const deduplicated = deduplicateSessions(meta.sessions || []);
    // Sort: is_current first, then active, then by start_date descending
    return deduplicated.sort((a, b) => {
      if (a.is_current) return -1;
      if (b.is_current) return 1;
      if (a.status === "ACTIVE" && b.status === "ARCHIVED") return -1;
      if (a.status === "ARCHIVED" && b.status === "ACTIVE") return 1;
      return (b.start_date || "").localeCompare(a.start_date || "");
    });
  } catch (err) {
    console.error("Error fetching academic sessions:", err);
    return [];
  }
}

/**
 * Get the current active session for the madrasa
 */
export async function getCurrentSession(targetMadrasaId?: string): Promise<AcademicSession | null> {
  try {
    const sessions = await getAcademicSessions(targetMadrasaId);
    if (!sessions || sessions.length === 0) return null;

    const current = sessions.find((s) => s.is_current);
    if (current) return current;

    const active = sessions.find((s) => s.status === "ACTIVE");
    return active || sessions[0];
  } catch (err) {
    console.error("Error fetching current session:", err);
    return null;
  }
}

/**
 * Get a specific session by ID
 */
export async function getSessionById(sessionId: string, targetMadrasaId?: string): Promise<AcademicSession | null> {
  try {
    const sessions = await getAcademicSessions(targetMadrasaId);
    return sessions.find((s) => s.id === sessionId) || null;
  } catch (err) {
    console.error("Error fetching session by id:", err);
    return null;
  }
}

/**
 * Create a new academic session
 */
export async function createAcademicSession(prevState: any, formData: FormData) {
  const stepUpToken = (formData.get("step_up_token") as string | null) || undefined;
  const __authz = await writeGuard("sessions", undefined, {
    riskLevel: "CRITICAL",
    actionScope: "session.create",
    stepUpToken,
  });
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত অ্যাক্সেস। অনুগ্রহ করে লগইন করুন।" };

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা খুঁজে পাওয়া যায়নি।" };

    const name = (formData.get("name") as string)?.trim();
    const academicYear = (formData.get("academic_year") as string)?.trim();
    const hijriYear = (formData.get("hijri_year") as string)?.trim();
    const startDate = (formData.get("start_date") as string)?.trim();
    const endDate = (formData.get("end_date") as string)?.trim();
    const isCurrent = formData.get("is_current") === "true" || formData.get("is_current") === "on";
    const description = (formData.get("description") as string)?.trim() || "";

    if (!name) return { error: "শিক্ষাবর্ষের নাম আবশ্যক।" };
    if (!academicYear) return { error: "ইংরেজি শিক্ষাবর্ষ (Academic Year) আবশ্যক।" };
    if (name.length > 120 || academicYear.length > 60 || (hijriYear && hijriYear.length > 60) || description.length > 1000) {
      return { error: "শিক্ষাবর্ষের তথ্যের দৈর্ঘ্য নির্ধারিত সীমা অতিক্রম করেছে।" };
    }
    if (!startDate) return { error: "শুরুর তারিখ আবশ্যক।" };
    if (!endDate) return { error: "শেষের তারিখ আবশ্যক।" };

    const startMs = Date.parse(startDate);
    const endMs = Date.parse(endDate);
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) {
      return { error: "শেষের তারিখ শুরুর তারিখের আগের হতে পারে না।" };
    }

    const meta = await getMadrasaMetadata(madrasaId, true);
    let sessions = meta.sessions || [];

    // Prevent duplicate session name or academic_year
    const normName = name.toLowerCase();
    const normYear = academicYear.toLowerCase();
    const existingName = sessions.find((s) => String(s.name || "").trim().toLowerCase() === normName);
    if (existingName) {
      return { error: `"${name}" নামে একটি শিক্ষাবর্ষ ইতিমধ্যেই বিদ্যমান রয়েছে।` };
    }
    const existingYear = sessions.find(
      (s) => String(s.academic_year || "").trim().toLowerCase() === normYear
    );
    if (existingYear) {
      return { error: `"${academicYear}" ইংরেজি শিক্ষাবর্ষটি ইতিমধ্যেই বিদ্যমান রয়েছে।` };
    }

    const newId = `session_${madrasaId.substring(0, 8)}_${Date.now()}`;
    const now = new Date().toISOString();
    const makeCurrent = isCurrent || sessions.length === 0;

    // Enforce single is_current invariant
    if (makeCurrent) {
      sessions = sessions.map((s) => ({ ...s, is_current: false }));
    }

    const newSession: AcademicSession = {
      id: newId,
      madrasa_id: madrasaId,
      name,
      academic_year: academicYear,
      hijri_year: hijriYear || name,
      start_date: startDate,
      end_date: endDate,
      status: "ACTIVE",
      is_current: makeCurrent,
      description,
      created_at: now,
      updated_at: now,
    };

    sessions.push(newSession);
    meta.sessions = sessions;

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) return { error: "ডাটাবেসে সংরক্ষণ ব্যর্থ হয়েছে।" };

    // Auto set cookie if marked as current
    if (newSession.is_current) {
      await setSelectedSessionCookie(newSession.id);
    }

    await __authz.logAudit({
      module: "sessions",
      action: "SESSION_CREATED",
      entityType: "academic_session",
      entityId: newSession.id,
      entityLabel: newSession.name,
      summary: `নতুন শিক্ষাবর্ষ তৈরি করা হয়েছে: ${newSession.name} (${newSession.academic_year})`,
      newValue: newSession,
    });

    revalidatePath("/dashboard/academic/sessions");
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/students");

    return { success: true, session: newSession };
  } catch (err: any) {
    console.error("Exception in createAcademicSession:", err);
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

/**
 * Update an existing academic session
 */
export async function updateAcademicSession(prevState: any, formData: FormData) {
  const __authz = await writeGuard("sessions");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত অ্যাক্সেস।" };

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা খুঁজে পাওয়া যায়নি।" };

    const sessionId = (formData.get("id") as string)?.trim();
    const name = (formData.get("name") as string)?.trim();
    const academicYear = (formData.get("academic_year") as string)?.trim();
    const hijriYear = (formData.get("hijri_year") as string)?.trim();
    const startDate = (formData.get("start_date") as string)?.trim();
    const endDate = (formData.get("end_date") as string)?.trim();
    const rawStatus = ((formData.get("status") as string) || "ACTIVE").trim().toUpperCase();
    const isCurrent = formData.get("is_current") === "true" || formData.get("is_current") === "on";
    const description = (formData.get("description") as string)?.trim() || "";

    if (!sessionId) return { error: "সেশন আইডি পাওয়া যায়নি।" };
    if (!name) return { error: "শিক্ষাবর্ষের নাম আবশ্যক।" };
    if (!academicYear) return { error: "ইংরেজি শিক্ষাবর্ষ আবশ্যক।" };
    if (name.length > 120 || academicYear.length > 60 || (hijriYear && hijriYear.length > 60) || description.length > 1000) {
      return { error: "শিক্ষাবর্ষের তথ্যের দৈর্ঘ্য নির্ধারিত সীমা অতিক্রম করেছে।" };
    }
    if (!startDate || !endDate) return { error: "শুরু এবং শেষের তারিখ আবশ্যক।" };
    if (rawStatus !== "ACTIVE" && rawStatus !== "ARCHIVED") {
      return { error: "শিক্ষাবর্ষের স্ট্যাটাস কেবল ACTIVE বা ARCHIVED হতে পারে।" };
    }
    const status = rawStatus as "ACTIVE" | "ARCHIVED";

    const startMs = Date.parse(startDate);
    const endMs = Date.parse(endDate);
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) {
      return { error: "শেষের তারিখ শুরুর তারিখের আগের হতে পারে না।" };
    }

    const meta = await getMadrasaMetadata(madrasaId, true);
    const before = structuredClone(meta);
    let sessions = meta.sessions || [];

    const index = sessions.findIndex((s) => s.id === sessionId);
    if (index === -1) return { error: "শিক্ষাবর্ষটি খুঁজে পাওয়া যায়নি।" };

    // Check duplicate name and academic_year on other sessions
    const dupName = sessions.find(
      (s) => s.id !== sessionId && String(s.name || "").trim().toLowerCase() === name.toLowerCase()
    );
    if (dupName) return { error: `"${name}" নামের অন্য একটি শিক্ষাবর্ষ রয়েছে।` };

    const dupYear = sessions.find(
      (s) =>
        s.id !== sessionId &&
        String(s.academic_year || "").trim().toLowerCase() === academicYear.toLowerCase()
    );
    if (dupYear) return { error: `"${academicYear}" ইংরেজি শিক্ষাবর্ষের অন্য একটি সেশন রয়েছে।` };

    // Do not allow unsetting current or archiving the sole current session without another current session
    const wasCurrent = Boolean(sessions[index].is_current);
    if (wasCurrent && (!isCurrent || status === "ARCHIVED")) {
      const otherCurrent = sessions.find((s) => s.id !== sessionId && s.is_current);
      if (!otherCurrent) {
        return {
          error: "বর্তমান সক্রিয় শিক্ষাবর্ষটি বন্ধ বা আর্কাইভ করার আগে অন্য একটি শিক্ষাবর্ষকে বর্তমান হিসেবে নির্ধারণ করুন।",
        };
      }
    }

    const now = new Date().toISOString();

    if (isCurrent) {
      sessions = sessions.map((s) => ({ ...s, is_current: false }));
    }

    sessions[index] = {
      ...sessions[index],
      name,
      academic_year: academicYear,
      hijri_year: hijriYear || name,
      start_date: startDate,
      end_date: endDate,
      status: isCurrent ? "ACTIVE" : status,
      is_current: isCurrent,
      description,
      updated_at: now,
    };

    meta.sessions = sessions;
    const saved = await persistSessionActivation(madrasaId, before, meta, isCurrent ? sessionId : null);
    if (!saved) return { error: "ডাটাবেসে আপডেট ব্যর্থ হয়েছে।" };

    const prevSessionSnapshot = structuredClone(before.sessions?.find((s: AcademicSession) => s.id === sessionId) || null);
    if (isCurrent) {
      await setSelectedSessionCookie(sessionId);
    }

    await __authz.logAudit({
      module: "sessions",
      action: "SESSION_UPDATED",
      entityType: "academic_session",
      entityId: sessionId,
      entityLabel: name,
      summary: `শিক্ষাবর্ষ '${name}' আপডেট করা হয়েছে`,
      oldValue: prevSessionSnapshot,
      newValue: sessions.find((s) => s.id === sessionId) || null,
    });

    revalidatePath("/dashboard/academic/sessions");
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/students");

    return { success: true };
  } catch (err: any) {
    console.error("Exception in updateAcademicSession:", err);
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

/**
 * Set a specific session as the Current Active Session
 */
export async function setCurrentAcademicSession(sessionId: string, stepUpToken?: string) {
  const __authz = await writeGuard("sessions", undefined, {
    riskLevel: "CRITICAL",
    actionScope: "session.set_current",
    stepUpToken,
  });
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত অ্যাক্সেস।" };

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা খুঁজে পাওয়া যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId, true);
    const before = structuredClone(meta);
    let sessions = meta.sessions || [];

    const target = sessions.find((s) => s.id === sessionId);
    if (!target) return { error: "শিক্ষাবর্ষটি খুঁজে পাওয়া যায়নি।" };

    sessions = sessions.map((s) => {
      if (s.id === sessionId) {
        return { ...s, is_current: true, status: "ACTIVE", updated_at: new Date().toISOString() };
      }
      return { ...s, is_current: false };
    });

    meta.sessions = sessions;
    const saved = await persistSessionActivation(madrasaId, before, meta, sessionId);
    if (!saved) return { error: "ডাটাবেসে সংরক্ষণ ব্যর্থ হয়েছে।" };

    await setSelectedSessionCookie(sessionId);

    await __authz.logAudit({
      module: "sessions",
      action: "SESSION_SET_CURRENT",
      entityType: "academic_session",
      entityId: sessionId,
      entityLabel: target.name,
      summary: `'${target.name}'-কে বর্তমান সক্রিয় শিক্ষাবর্ষ হিসেবে নির্ধারণ করা হয়েছে`,
      oldValue: { is_current: Boolean(target.is_current) },
      newValue: { is_current: true },
      severity: "WARNING",
    });

    revalidatePath("/dashboard/academic/sessions");
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/students");
    revalidatePath("/dashboard/classes");

    return { success: true, message: `"${target.name}" বর্তমান শিক্ষাবর্ষ হিসেবে নির্ধারণ করা হয়েছে।` };
  } catch (err: any) {
    console.error("Exception in setCurrentAcademicSession:", err);
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

/**
 * Archive a session (safely sets status to ARCHIVED, removes is_current if set)
 */
export async function archiveAcademicSession(sessionId: string, stepUpToken?: string) {
  const __authz = await writeGuard("sessions", undefined, {
    riskLevel: "CRITICAL",
    actionScope: "session.archive",
    stepUpToken,
  });
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত অ্যাক্সেস।" };

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা খুঁজে পাওয়া যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId, true);
    let sessions = meta.sessions || [];

    const target = sessions.find((s) => s.id === sessionId);
    if (!target) return { error: "শিক্ষাবর্ষটি খুঁজে পাওয়া যায়নি।" };

    let nextCurrentId: string | null = null;
    if (target.is_current) {
      const another = sessions.find((s) => s.id !== sessionId && s.status === "ACTIVE");
      if (!another) {
        return { error: "একমাত্র সক্রিয় শিক্ষাবর্ষটি আর্কাইভ করা যাবে না। প্রথমে অন্য একটি শিক্ষাবর্ষ তৈরি বা সক্রিয় করুন।" };
      }
      nextCurrentId = another.id;
    }

    const now = new Date().toISOString();
    sessions = sessions.map((s) => {
      if (s.id === sessionId) {
        return { ...s, status: "ARCHIVED", is_current: false, updated_at: now };
      }
      if (nextCurrentId) {
        return { ...s, is_current: s.id === nextCurrentId };
      }
      return s;
    });

    meta.sessions = sessions;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) return { error: "আর্কাইভ ব্যর্থ হয়েছে।" };

    await __authz.logAudit({
      module: "sessions",
      action: "SESSION_ARCHIVED",
      entityType: "academic_session",
      entityId: sessionId,
      entityLabel: target.name,
      summary: `শিক্ষাবর্ষ '${target.name}' আর্কাইভ করা হয়েছে`,
      oldValue: { status: target.status, is_current: target.is_current },
      newValue: { status: "ARCHIVED", is_current: false, next_current_id: nextCurrentId },
      severity: "WARNING",
    });

    revalidatePath("/dashboard/academic/sessions");
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/students");

    return { success: true, message: `"${target.name}" শিক্ষাবর্ষটি সফলভাবে আর্কাইভ করা হয়েছে। এর সকল তথ্য সংরক্ষিত আছে।` };
  } catch (err: any) {
    console.error("Exception in archiveAcademicSession:", err);
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

/**
 * Unarchive a session (re-activates it)
 */
export async function unarchiveAcademicSession(sessionId: string) {
  const __authz = await writeGuard("sessions");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত অ্যাক্সেস।" };

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা খুঁজে পাওয়া যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId, true);
    let sessions = meta.sessions || [];

    const target = sessions.find((s) => s.id === sessionId);
    if (!target) return { error: "শিক্ষাবর্ষটি খুঁজে পাওয়া যায়নি।" };

    sessions = sessions.map((s) => {
      if (s.id === sessionId) {
        return { ...s, status: "ACTIVE", updated_at: new Date().toISOString() };
      }
      return s;
    });

    meta.sessions = sessions;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "শিক্ষাবর্ষ পুনরায় সক্রিয় করার তথ্য ডেটাবেজে সংরক্ষণ করা সম্ভব হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    await __authz.logAudit({
      module: "sessions",
      action: "SESSION_UNARCHIVED",
      entityType: "academic_session",
      entityId: sessionId,
      entityLabel: target.name,
      summary: `শিক্ষাবর্ষ '${target.name}' পুনরায় সক্রিয় করা হয়েছে`,
      oldValue: { status: target.status },
      newValue: { status: "ACTIVE" },
    });

    revalidatePath("/dashboard/academic/sessions");
    return { success: true, message: `"${target.name}" পুনরায় সক্রিয় করা হয়েছে।` };
  } catch (err: any) {
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

/**
 * Delete a session (Strict validation: never allow deleting current session or session with linked records)
 */
export async function deleteAcademicSession(sessionId: string, stepUpToken?: string) {
  const __authz = await writeGuard("sessions", undefined, {
    riskLevel: "CRITICAL",
    actionScope: "session.delete",
    stepUpToken,
  });
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত অ্যাক্সেস।" };

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা খুঁজে পাওয়া যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId, true);
    let sessions = meta.sessions || [];

    const target = sessions.find((s) => s.id === sessionId);
    if (!target) return { error: "শিক্ষাবর্ষটি খুঁজে পাওয়া যায়নি।" };

    if (target.is_current) {
      return { error: "বর্তমান রানিং শিক্ষাবর্ষ ডিলিট করা সম্ভব নয়। অন্য সেশন সক্রিয় করে আর্কাইভ করুন।" };
    }

    if (sessions.length <= 1) {
      return { error: "সিস্টেমে অন্তত একটি শিক্ষাবর্ষ থাকতে হবে।" };
    }

    // Check linked enrollments, pending promotions, and syllabuses
    const enrollments = meta.enrollments || [];
    const hasEnrollments = enrollments.some((e) => e.session_id === sessionId);
    const hasPendingPromotions = Object.keys(meta.pending_portal_promotions?.[sessionId] || {}).length > 0;
    const syllabuses = Array.isArray((meta as any).syllabuses) ? (meta as any).syllabuses : [];
    const hasSyllabuses = syllabuses.some(
      (s: any) =>
        s?.session_id === sessionId ||
        (target.academic_year && s?.academic_year === target.academic_year)
    );

    if (hasEnrollments || hasPendingPromotions || hasSyllabuses) {
      return {
        error: "এই শিক্ষাবর্ষে শিক্ষার্থীদের এনরোলমেন্ট বা সিলেবাস ডাটা রয়েছে। ডাটা হারানোর ঝুঁকি এড়াতে এটি ডিলিট না করে 'Archive' করুন।",
      };
    }

    sessions = sessions.filter((s) => s.id !== sessionId);
    meta.sessions = sessions;

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "শিক্ষাবর্ষ ডিলিট করার তথ্য ডেটাবেজে সংরক্ষণ করা সম্ভব হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    await __authz.logAudit({
      module: "sessions",
      action: "SESSION_DELETED",
      entityType: "academic_session",
      entityId: sessionId,
      entityLabel: target.name,
      summary: `শিক্ষাবর্ষ '${target.name}' (${target.academic_year}) মুছে ফেলা হয়েছে`,
      oldValue: target,
      severity: "CRITICAL",
    });

    revalidatePath("/dashboard/academic/sessions");
    return { success: true, message: "শিক্ষাবর্ষটি ডিলিট করা হয়েছে।" };
  } catch (err: any) {
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

/**
 * ==========================================
 * STUDENT ENROLLMENT & ACADEMIC HISTORY
 * ==========================================
 */

/**
 * Get all student enrollments for a session (or filtered by class)
 */
export async function getStudentEnrollments(
  sessionId?: string,
  classId?: string,
  targetMadrasaId?: string
): Promise<StudentEnrollment[]> {
  const __authz = await writeGuard("sessionsRead");
  if (!__authz.allowed) return [];

  try {
    const supabase = await createClient();
    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId());
    if (!madrasaId || (targetMadrasaId && targetMadrasaId !== madrasaId)) return [];
    // Fetch scoped students (minimal projection — no parent_phone PII) and classes from Supabase
    const [students, classes, meta] = await Promise.all([
      rows(() =>
        supabase
          .from("students")
          // NOTE: students table-এ student_id column নেই (আইডি metadata profile-এ);
          // select-এ রাখলে PostgREST error → পুরো enrollment তালিকা খালি (count ০)।
          .select("id, first_name, last_name, roll_number, father_name, photo_url, class_id, class_name, created_at, classes(id, name)")
          .eq("madrasa_id", madrasaId)
          .order("created_at", { ascending: false })
      ),
      rows(() => supabase.from("classes").select("id, name").eq("madrasa_id", madrasaId).order("name")),
      getMadrasaMetadata(madrasaId),
    ]);

    const sessions = meta.sessions || [];
    const currentSession = sessions.find((s) => s.is_current) || sessions[0];
    const targetSessionId = sessionId || currentSession?.id;

    let storedEnrollments: StudentEnrollment[] = meta.enrollments || [];

    // Auto-sync / migration (in-memory, data লেখা হয় না): বর্তমান session-এ
    // enrollment নেই এমন বিদ্যমান ছাত্রদের baseline ধরা হয়, যাতে পুরনো/নতুন
    // ছাত্র session-এ বাঁধা না থাকলেও count ০ না দেখায়। অন্য session-এ
    // GRADUATED/WITHDRAWN/TRANSFERRED হলে বাদ — তারা আর বর্তমান ছাত্র নয়।
    if (students && students.length > 0 && currentSession) {
      const inCurrent = new Set(
        storedEnrollments
          .filter((e) => e.session_id === currentSession.id)
          .map((e) => e.student_id)
      );
      const terminal = new Set(
        storedEnrollments
          .filter((e) =>
            ["GRADUATED", "WITHDRAWN", "TRANSFERRED"].includes(e.status)
          )
          .map((e) => e.student_id)
      );
      const baseline: StudentEnrollment[] = students
        .filter((std) => !inCurrent.has(std.id) && !terminal.has(std.id))
        .map((std) => ({
          id: `enr_${std.id}_${currentSession.id}`,
          madrasa_id: madrasaId!,
          student_id: std.id,
          session_id: currentSession.id,
          class_id: std.class_id || undefined,
          class_name: std.classes?.name || std.class_name || undefined,
          roll_number: std.roll_number || undefined,
          status: "ACTIVE" as const,
          enrollment_date: std.created_at || new Date().toISOString(),
          created_at: std.created_at || new Date().toISOString(),
        }));
      if (baseline.length > 0) {
        storedEnrollments = [...storedEnrollments, ...baseline];
      }
    }

    // Filter by session
    let filtered = storedEnrollments;
    if (targetSessionId && targetSessionId !== "ALL") {
      filtered = filtered.filter((e) => e.session_id === targetSessionId);
    }

    // Filter by class
    if (classId && classId !== "ALL") {
      filtered = filtered.filter((e) => e.class_id === classId);
    }

    // Hydrate with minimal student details (no parent_phone PII), class details, and session details
    const studentMap = new Map((students || []).map((s) => [s.id, s]));
    const classMap = new Map((classes || []).map((c) => [c.id, c]));
    const sessionMap = new Map(sessions.map((s) => [s.id, s]));

    const hydrated: StudentEnrollment[] = filtered
      .map((enr) => {
        const student = studentMap.get(enr.student_id);
        const cls = enr.class_id ? classMap.get(enr.class_id) : undefined;
        const sess = sessionMap.get(enr.session_id);

        if (!student) return null;

        return {
          ...enr,
          student: {
            id: student.id,
            first_name: student.first_name,
            last_name: student.last_name,
            roll_number: enr.roll_number || student.roll_number,
            father_name: student.father_name,
            photo_url: student.photo_url,
            student_id: student.id,
          },
          classes: cls ? { id: cls.id, name: cls.name } : undefined,
          class_name: cls?.name || enr.class_name || "অনির্ধারিত",
          session: sess,
        };
      })
      .filter(Boolean) as StudentEnrollment[];

    // Sort by roll number numerically or name
    hydrated.sort((a, b) => {
      const rollA = parseInt(a.roll_number || "9999", 10);
      const rollB = parseInt(b.roll_number || "9999", 10);
      if (!isNaN(rollA) && !isNaN(rollB) && rollA !== rollB) {
        return rollA - rollB;
      }
      const nameA = `${a.student?.first_name || ""} ${a.student?.last_name || ""}`;
      const nameB = `${b.student?.first_name || ""} ${b.student?.last_name || ""}`;
      return nameA.localeCompare(nameB);
    });

    return hydrated;
  } catch (err) {
    console.error("Error in getStudentEnrollments:", err);
    return [];
  }
}

/**
 * Get the complete academic history for a specific student
 */
export async function getStudentAcademicHistory(
  studentId: string,
  targetMadrasaId?: string
): Promise<{
  student: any;
  currentEnrollment: StudentEnrollment | null;
  history: StudentEnrollment[];
}> {
  try {
    const i = await webIdentity();
    const empty = { student: null, currentEnrollment: null, history: [] };
    if (!i || (targetMadrasaId && targetMadrasaId !== i.tenant)) return empty;
    const t = await webTeacher();
    const linked = hasRole(i, studentRoles) ? await linkedStudents(i, studentId) : null;
    if (linked && !linked.child) return empty;
    if (!linked && !t) {
      const readAuthz = await writeGuard("studentsRead");
      if (!readAuthz.allowed) return empty;
    }
    const meta = linked?.meta || t?.scope.meta || (await getMadrasaMetadata(i.tenant, true));
    const student = linked
      ? linked.child
      : t
        ? (await teacherStudents(i, t.scope)).find((s) => s.id === studentId)
        : hydrateStudentWithMetadata(
            (await i.db.from("students").select("*, classes(*)").eq("madrasa_id", i.tenant).eq("id", studentId).maybeSingle()).data,
            meta
          );
    if (!student) return empty;
    const sessions=meta.sessions || []; const currentSession=sessions.find(s=>s.is_current);
    const sessionMap=new Map(sessions.map(s=>[s.id,s]));
    const sql=await rows(()=>i.db.from('student_enrollments').select('*').eq('madrasa_id',i.tenant).eq('student_id',studentId),true);
    const enrollments:StudentEnrollment[]=Array.from(new Map([...sql,...(meta.enrollments || []).filter(e=>e.student_id===studentId)].map(e=>[e.session_id,e])).values());
    const classes=await rows(()=>i.db.from('classes').select('id,name').eq('madrasa_id',i.tenant));
    const classMap=new Map(classes.map(c=>[c.id,c]));
    const hydratedHistory = enrollments.map((enr) => {
      const sess = sessionMap.get(enr.session_id);
      const cls = enr.class_id ? classMap.get(enr.class_id) : undefined;
      return {
        ...enr,
        session: sess,
        classes: cls ? { id: cls.id, name: cls.name } : undefined,
        class_name: cls?.name || enr.class_name || "অনির্ধারিত",
      };
    });

    // Sort history from latest to oldest
    hydratedHistory.sort((a, b) => {
      const dateA = a.session?.start_date || a.enrollment_date || "";
      const dateB = b.session?.start_date || b.enrollment_date || "";
      return dateB.localeCompare(dateA);
    });

    const currentEnrollment =
      hydratedHistory.find(h=>h.session_id===currentSession?.id && h.status==='ACTIVE') ||
      null;

    return {
      student,
      currentEnrollment,
      history: hydratedHistory,
    };
  } catch (err) {
    console.error("Error in getStudentAcademicHistory:", err);
    return { student: null, currentEnrollment: null, history: [] };
  }
}

/**
 * ==========================================
 * STUDENT PROMOTION WORKFLOW
 * ==========================================
 */

export interface StudentPromotionItem {
  studentId: string;
  targetClassId: string | null;
  targetRoll: string;
  actionStatus: "PROMOTE" | "REPEAT" | "TRANSFER" | "GRADUATE" | "WITHDRAW";
  remarks?: string;
}

export interface PromotionRequest {
  fromSessionId: string;
  toSessionId: string;
  fromClassId: string;
  items: StudentPromotionItem[];
}

/**
 * Execute promotion workflow:
 * 1. Preserves old enrollments with updated historical status (e.g. PROMOTED, REPEAT, etc.)
 * 2. Creates brand new enrollment records for the new session
 * 3. Updates student's latest active class & roll in main student profile if targeting active session
 */
export async function executeStudentPromotion(request: PromotionRequest, stepUpToken?: string) {
  const __authz = await writeGuard("sessions", undefined, {
    riskLevel: "CRITICAL",
    actionScope: "session.promotion",
    stepUpToken,
  });
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত অ্যাক্সেস।" };

    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
    if (!madrasaId) return { error: "মাদরাসা খুঁজে পাওয়া যায়নি।" };

    const { fromSessionId, toSessionId, fromClassId, items } = request;

    if (!fromSessionId || !toSessionId) {
      return { error: "উৎস ও গন্তব্য শিক্ষাবর্ষ উভয়ই নির্বাচন করতে হবে।" };
    }

    if (fromSessionId === toSessionId) {
      return { error: "উৎস ও গন্তব্য একই শিক্ষাবর্ষ হতে পারে না।" };
    }

    if (!Array.isArray(items) || !items.length || new Set(items.map((item) => item.studentId)).size !== items.length) {
      return { error: "প্রমোশনের জন্য কোনো শিক্ষার্থী নির্বাচন করা হয়নি।" };
    }

    const MAX_PROMOTION_BATCH = 500;
    if (items.length > MAX_PROMOTION_BATCH) {
      return { error: `একবারে সর্বোচ্চ ${MAX_PROMOTION_BATCH} জন শিক্ষার্থীর প্রমোশন করা যাবে।` };
    }

    const meta = await getMadrasaMetadata(madrasaId, true);
    const before = structuredClone(meta);
    const sessions = meta.sessions || [];
    const toSession = sessions.find((s) => s.id === toSessionId);
    const fromSession = sessions.find((s) => s.id === fromSessionId);

    if (!toSession) return { error: "টার্গেট শিক্ষাবর্ষ পাওয়া যায়নি।" };
    if (!fromSession) return { error: "উৎস শিক্ষাবর্ষ পাওয়া যায়নি।" };
    if (String(fromSession.status || "").toUpperCase() === "ARCHIVED") {
      return { error: "আর্কাইভকৃত (ARCHIVED) উৎস শিক্ষাবর্ষ থেকে শিক্ষার্থী প্রমোশন করা যাবে না।" };
    }
    if (String(toSession.status || "").toUpperCase() === "ARCHIVED") {
      return { error: "আর্কাইভকৃত (ARCHIVED) শিক্ষাবর্ষে শিক্ষার্থী প্রমোশন করা যাবে না।" };
    }

    let enrollments = meta.enrollments || [];
    const now = new Date().toISOString();

    const adminClient = await createAdminClient();
    const { data: classes } = await adminClient.from("classes").select("*").eq("madrasa_id", madrasaId);
    const classMap = new Map((classes || []).map((c) => [c.id, c]));

    if (
      items.some((x) => !["PROMOTE", "REPEAT", "GRADUATE", "TRANSFER", "WITHDRAW"].includes(x.actionStatus)) ||
      !classMap.has(fromClassId) ||
      items.some((x) => x.actionStatus === "PROMOTE" && !classMap.has(x.targetClassId))
    ) {
      return { error: "উৎস বা গন্তব্য জামাত/শিক্ষাবর্ষ সঠিক নয়।" };
    }
    const owned: any[] = [];
    for (let j = 0; j < items.length; j += 80) {
      owned.push(
        ...(await rows(() =>
          adminClient
            .from("students")
            .select("*")
            .eq("madrasa_id", madrasaId)
            .in("id", items.slice(j, j + 80).map((x) => x.studentId))
        ))
      );
    }
    const oldRows = new Map(owned.map((s) => [s.id, s]));
    if (
      items.some(
        (x) =>
          !oldRows.has(x.studentId) ||
          (enrollments.find((e) => e.student_id === x.studentId && e.session_id === fromSessionId)?.class_id ??
            oldRows.get(x.studentId)?.class_id) !== fromClassId
      )
    ) {
      return { error: "শিক্ষার্থী উৎস জামাতের নয়।" };
    }

    // Block promoting/repeating students who are already GRADUATED or WITHDRAWN/DROPOUT/TC
    const terminalStudentStatuses = new Set(["GRADUATED", "WITHDRAWN", "DROPOUT", "TC", "ALUMNI"]);
    for (const item of items) {
      if (item.actionStatus === "PROMOTE" || item.actionStatus === "REPEAT") {
        const profileStatus = String(
          meta.student_profiles?.[item.studentId]?.student_status ||
            oldRows.get(item.studentId)?.student_status ||
            ""
        ).toUpperCase();
        const priorEnrollmentStatus = String(
          enrollments.find((e) => e.student_id === item.studentId && e.session_id === fromSessionId)?.status || ""
        ).toUpperCase();
        if (terminalStudentStatuses.has(profileStatus) || terminalStudentStatuses.has(priorEnrollmentStatus)) {
          return {
            error: "ইতিমধ্যে উত্তীর্ণ/প্রাক্তন (GRADUATED) বা বাতিলকৃত (WITHDRAWN) শিক্ষার্থীকে প্রমোশন করা যাবে না।",
          };
        }
      }
    }

    // FOLLOWUP147: Validate targetRoll required, unique within batch, and non-conflicting with destination roster
    const batchStudentIds = new Set(items.map((x) => x.studentId));
    const batchRollTracker = new Map<string, Set<string>>();
    const destClassIdsToCheck = new Set<string>();

    for (const item of items) {
      if (item.actionStatus === "PROMOTE" || item.actionStatus === "REPEAT") {
        const destClassId = item.actionStatus === "PROMOTE" ? item.targetClassId : fromClassId;
        const cleanRoll = String(item.targetRoll || "").trim();
        if (!cleanRoll) {
          return {
            error: "প্রমোশন বা পুনরাবৃত্তির জন্য প্রতিটি শিক্ষার্থীর নতুন রোল নম্বর নির্ধারণ আবশ্যক।",
          };
        }
        const normRoll = normalizeRollForComparison(cleanRoll);
        if (!normRoll) {
          return { error: `অবৈধ রোল নম্বর: "${cleanRoll}"।` };
        }
        const clsKey = String(destClassId || "");
        if (!batchRollTracker.has(clsKey)) batchRollTracker.set(clsKey, new Set());
        const usedInBatch = batchRollTracker.get(clsKey)!;
        if (usedInBatch.has(normRoll)) {
          return {
            error: `গন্তব্য জামাতে রোল নম্বর '${cleanRoll}' একাধিক শিক্ষার্থীর জন্য নির্ধারিত হয়েছে। প্রতিটি শিক্ষার্থীর ভিন্ন রোল দিন।`,
          };
        }
        usedInBatch.add(normRoll);
        if (clsKey) destClassIdsToCheck.add(clsKey);
      }
    }

    if (destClassIdsToCheck.size > 0) {
      // Check against existing destination session enrollments (excluding students in this batch)
      for (const enr of enrollments) {
        if (
          enr.session_id !== toSessionId ||
          !enr.class_id ||
          !destClassIdsToCheck.has(enr.class_id) ||
          batchStudentIds.has(enr.student_id) ||
          String(enr.status || "").toUpperCase() === "WITHDRAWN"
        ) {
          continue;
        }
        const existingNorm = normalizeRollForComparison(String(enr.roll_number || "").trim());
        if (existingNorm && batchRollTracker.get(enr.class_id)?.has(existingNorm)) {
          return {
            error: `গন্তব্য জামাতে রোল নম্বর '${enr.roll_number}' ইতিমধ্যে অন্য একজন শিক্ষার্থীর জন্য নির্ধারিত আছে।`,
          };
        }
      }

      // If targeting current active session, also check live students table roster
      if (toSession.is_current) {
        const destClassArray = Array.from(destClassIdsToCheck);
        const { data: liveRoster } = await adminClient
          .from("students")
          .select("id, class_id, roll_number")
          .eq("madrasa_id", madrasaId)
          .in("class_id", destClassArray);
        for (const st of liveRoster || []) {
          if (!st.class_id || batchStudentIds.has(st.id)) continue;
          const existingNorm = normalizeRollForComparison(String(st.roll_number || "").trim());
          if (existingNorm && batchRollTracker.get(st.class_id)?.has(existingNorm)) {
            return {
              error: `গন্তব্য জামাতে রোল নম্বর '${st.roll_number}' ইতিমধ্যে বর্তমান তালিকায় অন্য শিক্ষার্থীর জন্য নির্ধারিত আছে।`,
            };
          }
        }
      }
    }

    let promotedCount = 0;
    let repeatedCount = 0;
    let otherCount = 0;

    for (const item of items) {
      const { studentId, targetClassId, targetRoll, actionStatus, remarks } = item;

      // 1. Update old enrollment record status in the previous session
      const oldIndex = enrollments.findIndex(
        (e) => e.student_id === studentId && e.session_id === fromSessionId
      );

      const oldStatusMap: Record<string, StudentEnrollment["status"]> = {
        PROMOTE: "PROMOTED",
        REPEAT: "REPEAT",
        TRANSFER: "TRANSFERRED",
        GRADUATE: "GRADUATED",
        WITHDRAW: "WITHDRAWN",
      };

      const oldStatus = oldStatusMap[actionStatus];

      if (oldIndex !== -1) {
        enrollments[oldIndex] = {
          ...enrollments[oldIndex],
          status: oldStatus,
          promotion_status: `${oldStatus}: ${toSession.name}`,
          leaving_date: toDhakaDateStringFrom(now),
          remarks: remarks || enrollments[oldIndex].remarks,
        };
      } else {
        // Synthesize old record if not present
        enrollments.push({
          id: `enr_${studentId}_${fromSessionId}`,
          madrasa_id: madrasaId,
          student_id: studentId,
          session_id: fromSessionId,
          class_id: fromClassId,
          roll_number: oldRows.get(studentId)?.roll_number,
          section:oldRows.get(studentId)?.section || meta.student_profiles?.[studentId]?.section,
          status: oldStatus,
          enrollment_date: fromSession?.start_date || toDhakaDateStringFrom(now),
          leaving_date: toDhakaDateStringFrom(now),
          promotion_status: `${oldStatus}: ${toSession.name}`,
          remarks: remarks,
          created_at: now,
        });
      }

      // 2. Create NEW enrollment in the destination session (unless withdrawn or transferred without continuing)
      if (actionStatus === "PROMOTE" || actionStatus === "REPEAT") {
        const destinationClassId = actionStatus === "PROMOTE" ? targetClassId : fromClassId;
        const clsObj = destinationClassId ? classMap.get(destinationClassId) : null;

        // Check if an enrollment in destination session already exists
        const existingDestIndex = enrollments.findIndex(
          (e) => e.student_id === studentId && e.session_id === toSessionId
        );

        const trimmedRoll = String(targetRoll || "").trim();
        const newEnrollmentRecord: StudentEnrollment = {
          id: `enr_${studentId}_${toSessionId}`,
          madrasa_id: madrasaId,
          student_id: studentId,
          session_id: toSessionId,
          class_id: destinationClassId || undefined,
          class_name: clsObj?.name || undefined,
          roll_number: trimmedRoll || undefined,
          status: "ACTIVE",
          enrollment_date: toSession.start_date || toDhakaDateStringFrom(now),
          remarks: remarks || (actionStatus === "PROMOTE" ? "উত্তীর্ণ হয়ে প্রমোশন প্রাপ্ত" : "একই জামাতে পুনরাবৃত্তি"),
          created_at: now,
        };

        if (existingDestIndex !== -1) {
          enrollments[existingDestIndex] = newEnrollmentRecord;
        } else {
          enrollments.push(newEnrollmentRecord);
        }

        schedulePlacement(meta, toSessionId, {
          id: studentId,
          previous_class: oldRows.get(studentId).class_id,
          previous_roll: oldRows.get(studentId).roll_number,
          class_id: destinationClassId || null,
          roll_number: trimmedRoll || null,
          class_name: clsObj?.name || null,
          student_status: "ACTIVE",
        });
        if (actionStatus === "PROMOTE") promotedCount++;
        else repeatedCount++;
      } else {
        // Correcting a prior promotion to an exit must remove its destination enrollment.
        enrollments=enrollments.filter(e=>!(e.student_id===studentId && e.session_id===toSessionId));
        otherCount++;
        schedulePlacement(meta,toSessionId,{id:studentId,previous_class:oldRows.get(studentId).class_id,previous_roll:oldRows.get(studentId).roll_number,class_id:null,roll_number:null,class_name:null,student_status:actionStatus==='TRANSFER'?'TC':actionStatus==='WITHDRAW'?'DROPOUT':'GRADUATED'});
      }
    }

    meta.enrollments = enrollments;
    const changes=toSession.is_current ? activatePlacements(meta,toSessionId) : [];
    const {error}=await adminClient.rpc('apply_portal_promotion',{p_tenant:madrasaId,p_before:before,p_after:meta,p_changes:changes});
    if (error) return {error:`প্রমোশন সংরক্ষিত হয়নি: ${error.message}`};

    // Audit log entry for promotion
    try {
      const { logAuditEvent } = await import("@/lib/audit-log");
      await logAuditEvent({
        madrasaId,
        actorId: user.id,
        actorEmail: user.email || null,
        module: "sessions",
        action: "STUDENTS_PROMOTED",
        entityType: "session",
        entityId: toSessionId,
        entityLabel: toSession.name,
        summary: `শিক্ষার্থী প্রমোশন সম্পন্ন (${fromSession.name} → ${toSession.name}): মোট ${items.length} জন (উত্তীর্ণ: ${promotedCount}, পুনরাবৃত্তি: ${repeatedCount}, অন্যান্য: ${otherCount})।`,
        newValue: {
          fromSessionId,
          toSessionId,
          fromClassId,
          total: items.length,
          promotedCount,
          repeatedCount,
          otherCount,
        },
        severity: "INFO",
      });
    } catch (auditErr) {
      console.warn("Promotion audit log warning:", auditErr);
    }

    revalidatePath("/dashboard/students");
    revalidatePath("/portal", "layout");
    revalidatePath("/teacher-portal", "layout");
    revalidatePath("/dashboard/students/promotion");
    revalidatePath("/dashboard/academic/promotion");
    revalidatePath("/dashboard/classes");
    revalidatePath("/dashboard");

    return {
      success: true,
      message: `মোট ${items.length} জন শিক্ষার্থীর প্রমোশন সফলভাবে সম্পন্ন হয়েছে! (উত্তীর্ণ: ${promotedCount}, পুনরাবৃত্তি: ${repeatedCount}, অন্যান্য: ${otherCount})`,
      promotedCount,
      repeatedCount,
      otherCount,
    };
  } catch (err: any) {
    console.error("Exception in executeStudentPromotion:", err);
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

/**
 * Sync / Initialize all unlinked students to the current session
 */
export async function syncExistingStudentsWithCurrentSession() {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("sessions");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "Unauthorized" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "Madrasa not found" };

    const meta = await getMadrasaMetadata(madrasaId, true);
    const sessions = meta.sessions || [];
    const currentSession = sessions.find((s) => s.is_current) || sessions[0];
    if (!currentSession) {
      return { error: "কোনো সক্রিয় শিক্ষাবর্ষ পাওয়া যায়নি।" };
    }

    const { data: students } = await supabase
      .from("students")
      .select("*, classes(*)")
      .eq("madrasa_id", madrasaId);

    if (!students || students.length === 0) {
      return { success: true, count: 0, message: "কোনো শিক্ষার্থী পাওয়া যায়নি।" };
    }

    let enrollments = meta.enrollments || [];
    let addedCount = 0;
    const now = new Date().toISOString();

    for (const std of students) {
      const exists = enrollments.some(
        (e) => e.student_id === std.id && e.session_id === currentSession.id
      );

      if (!exists) {
        enrollments.push({
          id: `enr_${std.id}_${currentSession.id}`,
          madrasa_id: madrasaId,
          student_id: std.id,
          session_id: currentSession.id,
          class_id: std.class_id || undefined,
          class_name: std.classes?.name || std.class_name,
          roll_number: std.roll_number,
          status: "ACTIVE",
          enrollment_date: std.created_at || now,
          created_at: now,
        });
        addedCount++;
      }
    }

    meta.enrollments = enrollments;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "এনরোলমেন্ট ডেটাবেজে সংরক্ষণ করা সম্ভব হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    revalidatePath("/dashboard/academic/sessions");
    revalidatePath("/dashboard/students");

    return {
      success: true,
      count: addedCount,
      message: `${addedCount} জন শিক্ষার্থী বর্তমান শিক্ষাবর্ষ (${currentSession.name})-এ সংযুক্ত হয়েছে।`,
    };
  } catch (err: any) {
    return { error: err.message };
  }
}
