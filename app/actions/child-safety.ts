"use server";

import { revalidatePath } from "next/cache";
import { createClient, getAuthUser } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAuthMadrasaId } from "./students";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { toDhakaDateString } from "@/lib/date-utils";
import { logAuditEvent } from "@/lib/audit-log";
import { dispatchNotification } from "@/lib/notifications/orchestrator";
import { webTeacher } from "@/lib/portal/identity";
import {
  appendVisitorWithRetention,
  AuthorizedPickupPerson,
  buildGatePassPickedUpNotificationPayload,
  filterVisitorEntries,
  findActiveGatePass,
  GATEPASS_PICKED_UP_EVENT,
  KidsHealthProfile,
  markVisitorCheckedOut,
  pruneExpiredGatePasses,
  resolveGatePassForCheckout,
  StudentGatePassRecord,
  VISITOR_RETENTION_LIMIT,
  type VisitorEntry,
} from "@/lib/child-safety-utils";

export async function getStudentSafetyAndHealth(studentId: string): Promise<{
  authorizedPickups: AuthorizedPickupPerson[];
  healthProfile: KidsHealthProfile;
}> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  const madrasaId = user ? await getAuthMadrasaId(supabase, user) : null;

  const defaultHealth: KidsHealthProfile = {
    foodAllergies: [],
    chronicConditions: [],
    regularMedications: "",
    emergencyDoctorPhone: "",
    dietaryRestrictions: "",
  };

  if (!madrasaId) {
    return { authorizedPickups: [], healthProfile: defaultHealth };
  }

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const pickups: AuthorizedPickupPerson[] =
      (meta as any)?.authorized_pickups?.[studentId] || [];
    const health: KidsHealthProfile =
      (meta as any)?.kids_health_profiles?.[studentId] || defaultHealth;

    return {
      authorizedPickups: pickups,
      healthProfile: health,
    };
  } catch (err) {
    console.error("getStudentSafetyAndHealth error:", err);
    return { authorizedPickups: [], healthProfile: defaultHealth };
  }
}

export async function saveStudentHealthProfile(
  studentId: string,
  health: KidsHealthProfile
): Promise<{ success: boolean; data?: KidsHealthProfile; error?: string }> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { success: false, error: "অননুমোদিত অ্যাক্সেস" };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { success: false, error: "মাদ্রাসা পাওয়া যায়নি" };

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    if (!(meta as any).kids_health_profiles) {
      (meta as any).kids_health_profiles = {};
    }

    const payload: KidsHealthProfile = {
      ...health,
      lastUpdated: new Date().toISOString(),
    };

    (meta as any).kids_health_profiles[studentId] = payload;

    // Also update student medical_notes in metadata if present
    if (health.foodAllergies?.length > 0 || health.chronicConditions?.length > 0) {
      const summary = `অ্যালার্জি: ${health.foodAllergies.join(", ")} | সতর্কতা: ${health.chronicConditions.join(", ")}`;
      if ((meta as any).student_profiles?.[studentId]) {
        (meta as any).student_profiles[studentId].medical_notes = summary;
      }
    }

    await saveMadrasaMetadata(madrasaId, meta);
    revalidatePath(`/dashboard/students/${studentId}`);
    return { success: true, data: payload };
  } catch (err: any) {
    console.error("saveStudentHealthProfile error:", err);
    return { success: false, error: err?.message || "সংরক্ষণ করা যায়নি" };
  }
}

export async function saveAuthorizedPickups(
  studentId: string,
  pickups: AuthorizedPickupPerson[]
): Promise<{ success: boolean; data?: AuthorizedPickupPerson[]; error?: string }> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { success: false, error: "অননুমোদিত অ্যাক্সেস" };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { success: false, error: "মাদ্রাসা পাওয়া যায়নি" };

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    if (!(meta as any).authorized_pickups) {
      (meta as any).authorized_pickups = {};
    }

    (meta as any).authorized_pickups[studentId] = pickups;
    await saveMadrasaMetadata(madrasaId, meta);
    revalidatePath(`/dashboard/students/${studentId}`);
    return { success: true, data: pickups };
  } catch (err: any) {
    console.error("saveAuthorizedPickups error:", err);
    return { success: false, error: err?.message || "সংরক্ষণ করা যায়নি" };
  }
}

export async function generateDailyGatePass(data: {
  studentId: string;
  studentName: string;
  studentRoll?: string;
  className: string;
  pickupPerson: {
    name: string;
    relation: string;
    phone: string;
    photoUrl?: string;
  };
  notes?: string;
}): Promise<{ success: boolean; data?: StudentGatePassRecord; error?: string }> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { success: false, error: "অননুমোদিত অ্যাক্সেস" };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { success: false, error: "মাদ্রাসা পাওয়া যায়নি" };

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    if (!(meta as any).gate_passes) {
      (meta as any).gate_passes = [];
    }

    const today = toDhakaDateString();
    const existingPasses: StudentGatePassRecord[] = Array.isArray((meta as any).gate_passes)
      ? (meta as any).gate_passes
      : [];
    const existingWaiting = findActiveGatePass(existingPasses, {
      studentId: data.studentId,
      date: today,
      pickupPhone: data.pickupPerson.phone,
    });
    if (existingWaiting) {
      return { success: true, data: existingWaiting };
    }

    const randomCode = Math.floor(1000 + Math.random() * 9000);
    const passCode = `GP-${randomCode}`;

    const newPass: StudentGatePassRecord = {
      id: `pass-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      studentId: data.studentId,
      studentName: data.studentName,
      studentRoll: data.studentRoll,
      className: data.className,
      date: today,
      passCode,
      pickupPersonName: data.pickupPerson.name,
      pickupPersonRelation: data.pickupPerson.relation,
      pickupPersonPhone: data.pickupPerson.phone,
      pickupPersonPhoto: data.pickupPerson.photoUrl,
      status: "WAITING",
      notes: data.notes,
    };

    (meta as any).gate_passes = pruneExpiredGatePasses([newPass, ...existingPasses], today);
    await saveMadrasaMetadata(madrasaId, meta);

    revalidatePath(`/dashboard/students/${data.studentId}`);
    revalidatePath("/dashboard/students");
    return { success: true, data: newPass };
  } catch (err: any) {
    console.error("generateDailyGatePass error:", err);
    return { success: false, error: err?.message || "গেট পাস তৈরি করা যায়নি" };
  }
}

async function executeGatePassCheckout(params: {
  madrasaId: string;
  passCode: string;
  teacherName: string;
  actorId?: string | null;
}): Promise<{ success: boolean; pass?: StudentGatePassRecord; error?: string }> {
  const { madrasaId, passCode, teacherName, actorId } = params;
  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const passes: StudentGatePassRecord[] = Array.isArray((meta as any).gate_passes)
      ? [...(meta as any).gate_passes]
      : [];

    const today = toDhakaDateString();
    const resolution = resolveGatePassForCheckout(passes, passCode, today);
    if (resolution.status !== "matched") {
      return { success: false, error: resolution.error };
    }

    const nowTime = new Date().toLocaleTimeString("bn-BD", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Asia/Dhaka",
    });

    const pass: StudentGatePassRecord = {
      ...resolution.pass,
      status: "PICKED_UP",
      pickedUpAt: nowTime,
      verifiedByTeacher: teacherName,
    };

    passes[resolution.index] = pass;
    (meta as any).gate_passes = pruneExpiredGatePasses(passes, today);

    await saveMadrasaMetadata(madrasaId, meta);
    revalidatePath("/dashboard/attendance/gate");
    revalidatePath("/teacher-portal/gate");
    revalidatePath("/portal");

    // Best-effort guardian notification via orchestrator (never fails or rolls back checkout)
    try {
      let guardianPhone: string | null = null;
      if (pass.studentId) {
        const admin = await createAdminClient();
        const { data: studentRow } = await admin
          .from("students")
          .select("parent_phone")
          .eq("id", pass.studentId)
          .eq("madrasa_id", madrasaId)
          .maybeSingle();
        guardianPhone = studentRow?.parent_phone ? String(studentRow.parent_phone).trim() : null;
      }

      const payload = buildGatePassPickedUpNotificationPayload({
        madrasaId,
        pass,
        guardianPhone,
        pickedUpAtDhaka: nowTime,
      });

      await dispatchNotification(GATEPASS_PICKED_UP_EVENT, {
        madrasaId: payload.madrasaId,
        recipientStudentId: payload.recipientStudentId,
        recipientPhone: payload.recipientPhone,
        subject: payload.subject,
        body: payload.body,
        variables: payload.variables,
        actorId: actorId || null,
      });
    } catch (notifyErr) {
      console.error("Gate pass guardian pickup notification failed (checkout preserved):", notifyErr);
    }

    return { success: true, pass };
  } catch (err: any) {
    console.error("executeGatePassCheckout error:", err);
    return { success: false, error: err?.message || "যাচাই সম্পন্ন করা যায়নি" };
  }
}

export async function verifyAndCheckoutGatePass(
  passCode: string,
  teacherName: string = "গেটে কর্তব্যরত উস্তাদ"
): Promise<{ success: boolean; pass?: StudentGatePassRecord; error?: string }> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { success: false, error: "অননুমোদিত অ্যাক্সেস" };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { success: false, error: "মাদ্রাসা পাওয়া যায়নি" };

  return executeGatePassCheckout({
    madrasaId,
    passCode,
    teacherName,
    actorId: user.id,
  });
}

export async function verifyAndCheckoutGatePassAsTeacher(
  passCode: string,
): Promise<{ success: boolean; pass?: StudentGatePassRecord; error?: string }> {
  const t = await webTeacher(true);
  if (!t || !t.i?.tenant) {
    return { success: false, error: "অননুমোদিত অ্যাক্সেস" };
  }

  const teacherFullName =
    (t.scope.teacher
      ? `${t.scope.teacher.first_name || ""} ${t.scope.teacher.last_name || ""}`.trim()
      : "") ||
    String(t.i.userRow?.full_name || "").trim() ||
    String(t.i.perms?.profile?.fullName || "").trim() ||
    "গেটে কর্তব্যরত উস্তাদ";

  return executeGatePassCheckout({
    madrasaId: t.i.tenant,
    passCode,
    teacherName: teacherFullName,
    actorId: t.i.user?.id || null,
  });
}

export async function getTeacherTodayGatePasses(): Promise<StudentGatePassRecord[]> {
  const t = await webTeacher(true);
  if (!t || !t.i?.tenant) return [];

  try {
    const meta = await getMadrasaMetadata(t.i.tenant);
    const passes: StudentGatePassRecord[] = (meta as any).gate_passes || [];
    const today = toDhakaDateString();
    return passes.filter((p) => p.date === today);
  } catch (err) {
    console.error("getTeacherTodayGatePasses error:", err);
    return [];
  }
}

export async function getTodayGatePasses(): Promise<StudentGatePassRecord[]> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  const madrasaId = user ? await getAuthMadrasaId(supabase, user) : null;
  if (!madrasaId) return [];

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const passes: StudentGatePassRecord[] = (meta as any).gate_passes || [];
    const today = toDhakaDateString();
    return passes.filter((p) => p.date === today);
  } catch (err) {
    console.error("getTodayGatePasses error:", err);
    return [];
  }
}

export async function registerVisitorCheckIn(input: {
  name: string;
  phone?: string;
  purpose: string;
  meetWith?: string;
  studentId?: string;
  notes?: string;
}): Promise<{ success: boolean; data?: VisitorEntry; error?: string }> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { success: false, error: "অননুমোদিত অ্যাক্সেস" };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { success: false, error: "মাদ্রাসা পাওয়া যায়নি" };

  const name = String(input?.name || "").trim();
  const phone = String(input?.phone || "").trim().slice(0, 40);
  const purpose = String(input?.purpose || "").trim().slice(0, 200);
  const meetWith = String(input?.meetWith || "").trim().slice(0, 150);
  const studentId = input?.studentId ? String(input.studentId).trim() : undefined;
  const notes = input?.notes ? String(input.notes).trim().slice(0, 400) : undefined;

  if (!name) {
    return { success: false, error: "ভিজিটরের নাম আবশ্যক।" };
  }
  if (!purpose) {
    return { success: false, error: "আগমনের উদ্দেশ্য আবশ্যক।" };
  }

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const existing: VisitorEntry[] = Array.isArray((meta as any).visitor_entries)
      ? (meta as any).visitor_entries
      : [];

    const nowIso = new Date().toISOString();
    const todayDhaka = toDhakaDateString();
    const recordedBy = String(user.id);

    const entry: VisitorEntry = {
      id: `vis-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      date: todayDhaka,
      name,
      phone,
      purpose,
      meetWith,
      ...(studentId ? { studentId } : {}),
      entryTime: nowIso,
      exitTime: null,
      status: "IN",
      ...(notes ? { notes } : {}),
      recordedBy,
    };

    (meta as any).visitor_entries = appendVisitorWithRetention(
      existing,
      entry,
      VISITOR_RETENTION_LIMIT,
    );

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { success: false, error: "ভিজিটর এন্ট্রি সংরক্ষণ করা যায়নি।" };
    }

    await logAuditEvent({
      madrasaId,
      actorId: recordedBy,
      actorEmail: user.email || null,
      module: "attendance",
      action: "VISITOR_CHECKED_IN",
      entityType: "visitor_entry",
      entityId: entry.id,
      entityLabel: entry.name,
      summary: `ভিজিটর "${entry.name}" প্রবেশ করেছেন (উদ্দেশ্য: ${entry.purpose}${entry.meetWith ? `, সাক্ষাৎ: ${entry.meetWith}` : ""})`,
      newValue: {
        id: entry.id,
        date: entry.date,
        name: entry.name,
        purpose: entry.purpose,
        meetWith: entry.meetWith,
        status: "IN",
        entryTime: entry.entryTime,
      },
    });

    revalidatePath("/dashboard/attendance/gate");
    return { success: true, data: entry };
  } catch (err: any) {
    console.error("registerVisitorCheckIn error:", err);
    return { success: false, error: "ভিজিটর এন্ট্রি সংরক্ষণ করা যায়নি।" };
  }
}

export async function checkoutVisitor(input: {
  entryId: string;
}): Promise<{ success: boolean; data?: VisitorEntry; alreadyOut?: boolean; error?: string }> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { success: false, error: "অননুমোদিত অ্যাক্সেস" };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { success: false, error: "মাদ্রাসা পাওয়া যায়নি" };

  const entryId = String(input?.entryId || "").trim();
  if (!entryId) {
    return { success: false, error: "ভিজিটর এন্ট্রি আইডি আবশ্যক।" };
  }

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const existing: VisitorEntry[] = Array.isArray((meta as any).visitor_entries)
      ? (meta as any).visitor_entries
      : [];

    const nowIso = new Date().toISOString();
    const result = markVisitorCheckedOut(existing, entryId, nowIso);
    if (!result.found || !result.entry) {
      return { success: false, error: "ভিজিটর এন্ট্রি পাওয়া যায়নি।" };
    }
    if (result.alreadyOut) {
      return { success: true, data: result.entry, alreadyOut: true };
    }

    (meta as any).visitor_entries = result.updatedEntries;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { success: false, error: "ভিজিটর প্রস্থান সংরক্ষণ করা যায়নি।" };
    }

    const actorId = String(user.id);
    await logAuditEvent({
      madrasaId,
      actorId,
      actorEmail: user.email || null,
      module: "attendance",
      action: "VISITOR_CHECKED_OUT",
      entityType: "visitor_entry",
      entityId: result.entry.id,
      entityLabel: result.entry.name,
      summary: `ভিজিটর "${result.entry.name}" প্রস্থান করেছেন`,
      oldValue: { status: "IN", exitTime: null },
      newValue: { status: "OUT", exitTime: result.entry.exitTime },
    });

    revalidatePath("/dashboard/attendance/gate");
    return { success: true, data: result.entry, alreadyOut: false };
  } catch (err: any) {
    console.error("checkoutVisitor error:", err);
    return { success: false, error: "ভিজিটর প্রস্থান সংরক্ষণ করা যায়নি।" };
  }
}

export async function getVisitors(filters?: {
  date?: string;
  query?: string;
}): Promise<VisitorEntry[]> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  const madrasaId = user ? await getAuthMadrasaId(supabase, user) : null;
  if (!madrasaId) return [];

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const entries: VisitorEntry[] = Array.isArray((meta as any).visitor_entries)
      ? (meta as any).visitor_entries
      : [];
    const targetDate =
      filters?.date !== undefined
        ? filters.date
        : toDhakaDateString();
    return filterVisitorEntries(entries, {
      date: targetDate,
      query: filters?.query,
    });
  } catch (err) {
    console.error("getVisitors error:", err);
    return [];
  }
}
