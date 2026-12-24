"use server";

import { revalidatePath } from "next/cache";
import { writeGuard } from "@/lib/action-authorization";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { toDhakaDateString } from "@/lib/date-utils";
import { logAuditEvent } from "@/lib/audit-log";
import { webTeacher } from "@/lib/portal/identity";
import { maskPhoneNumber } from "@/lib/pii-masking";
import {
  appendVisitorWithRetention,
  AuthorizedPickupPerson,
  filterVisitorEntries,
  KidsHealthProfile,
  markVisitorCheckedOut,
  sanitizeKidsHealthProfile,
  StudentGatePassRecord,
  VISITOR_RETENTION_LIMIT,
  type VisitorEntry,
} from "@/lib/child-safety-utils";
import {
  DEFAULT_KIDS_HEALTH_PROFILE,
  executeGatePassCheckoutCore,
  GATE_OVERRIDE_ADMIN_ROLES,
  generateDailyGatePassCore,
  getStudentSafetyAndHealthCore,
  isReadOnlySafetyTeacher,
  isRestrictedTeacherActor,
  listTodayGatePassesCore,
  normalizeLowerList,
  saveAuthorizedPickupsCore,
  verifyStudentInTenantWithProfile,
} from "@/lib/gate-pass-service";

async function resolveRestrictedTeacherClassIds(
  auth: { actorRole?: string; roles?: string[]; permissions?: string[]; deniedPermissions?: string[] },
): Promise<Set<string> | null> {
  const roles = normalizeLowerList([
    ...(Array.isArray(auth.roles) ? auth.roles : []),
    auth.actorRole,
  ]);
  const permissions = normalizeLowerList(auth.permissions);
  const deniedPermissions = normalizeLowerList(auth.deniedPermissions);
  if (!isRestrictedTeacherActor(roles, permissions, deniedPermissions)) {
    return null;
  }
  const t = await webTeacher(false);
  return new Set(
    (Array.isArray(t?.scope?.classes) ? t.scope.classes : [])
      .map((c: any) => String(c?.id || "").trim())
      .filter(Boolean),
  );
}

export async function getStudentSafetyAndHealth(studentId: string): Promise<{
  authorizedPickups: AuthorizedPickupPerson[];
  healthProfile: KidsHealthProfile;
}> {
  const defaultHealth: KidsHealthProfile = {
    ...DEFAULT_KIDS_HEALTH_PROFILE,
    foodAllergies: [],
    chronicConditions: [],
  };

  const auth = await writeGuard("attendanceRead");
  if (!auth.allowed || !auth.madrasaId) {
    return { authorizedPickups: [], healthProfile: defaultHealth };
  }

  try {
    const restrictedClassIds = await resolveRestrictedTeacherClassIds(auth);
    const res = await getStudentSafetyAndHealthCore({
      madrasaId: auth.madrasaId,
      studentId,
      restrictedTeacherClassIds: restrictedClassIds,
    });
    if (!res.ok) {
      return { authorizedPickups: [], healthProfile: defaultHealth };
    }
    return {
      authorizedPickups: res.authorizedPickups,
      healthProfile: res.healthProfile,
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
  const auth = await writeGuard("attendanceApprove");
  if (!auth.allowed) {
    return {
      success: false,
      error: auth.error || "শিক্ষার্থীর স্বাস্থ্য প্রোফাইল পরিবর্তনের অনুমতি কেবল প্রশাসন বা অনুমোদনকারীর আছে।",
    };
  }
  const madrasaId = auth.madrasaId;
  if (!madrasaId) return { success: false, error: "মাদ্রাসা পাওয়া যায়নি" };

  const actorRoles = normalizeLowerList([
    ...(Array.isArray(auth.roles) ? auth.roles : []),
    auth.actorRole,
  ]);
  const actorPermissions = normalizeLowerList(auth.permissions);
  const actorDenied = normalizeLowerList(auth.deniedPermissions);
  if (isReadOnlySafetyTeacher(actorRoles, actorPermissions, actorDenied)) {
    return {
      success: false,
      error: "শিক্ষক পোর্টাল থেকে স্বাস্থ্য প্রোফাইল পরিবর্তন করা যাবে না — কেবল পঠনযোগ্য।",
    };
  }

  const sanitized = sanitizeKidsHealthProfile(health);
  if (!sanitized.valid) {
    return { success: false, error: sanitized.error };
  }

  try {
    const studentCheck = await verifyStudentInTenantWithProfile(madrasaId, studentId);
    if (!studentCheck.exists) {
      return { success: false, error: "শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।" };
    }

    const meta = await getMadrasaMetadata(madrasaId);
    if (!(meta as any).kids_health_profiles) {
      (meta as any).kids_health_profiles = {};
    }

    const payload = sanitized.profile;
    (meta as any).kids_health_profiles[studentId] = payload;

    // Also update student medical_notes in metadata if present
    if (payload.foodAllergies.length > 0 || payload.chronicConditions.length > 0) {
      const summary = `অ্যালার্জি: ${payload.foodAllergies.join(", ")} | সতর্কতা: ${payload.chronicConditions.join(", ")}`;
      if ((meta as any).student_profiles?.[studentId]) {
        (meta as any).student_profiles[studentId].medical_notes = summary;
      }
    }

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { success: false, error: "স্বাস্থ্য তথ্য সংরক্ষণ করা যায়নি।" };
    }

    await logAuditEvent({
      madrasaId,
      actorId: auth.userId || null,
      actorEmail: auth.actorEmail || null,
      actorName: auth.actorName || null,
      actorRole: auth.actorRole || null,
      module: "student_health",
      action: "STUDENT_HEALTH_PROFILE_UPDATED",
      entityType: "student_health_profile",
      entityId: studentId,
      summary: `শিক্ষার্থীর স্বাস্থ্য প্রোফাইল হালনাগাদ করা হয়েছে।`,
      newValue: {
        studentId,
        bloodGroup: payload.bloodGroup || null,
        foodAllergiesCount: payload.foodAllergies.length,
        chronicConditionsCount: payload.chronicConditions.length,
        emergencyDoctorPhone: payload.emergencyDoctorPhone
          ? maskPhoneNumber(payload.emergencyDoctorPhone)
          : null,
      },
      severity: "INFO",
    }).catch(() => {});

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
  const auth = await writeGuard("attendanceApprove");
  if (!auth.allowed) {
    return {
      success: false,
      error: auth.error || "অনুমোদিত পিক-আপ তালিকা পরিবর্তনের অনুমতি কেবল প্রশাসন বা অনুমোদনকারীর আছে।",
    };
  }
  const madrasaId = auth.madrasaId;
  if (!madrasaId) return { success: false, error: "মাদ্রাসা পাওয়া যায়নি" };

  try {
    const result = await saveAuthorizedPickupsCore({
      madrasaId,
      studentId,
      pickups,
      actor: {
        userId: auth.userId || null,
        email: auth.actorEmail || null,
        name: auth.actorName || null,
        role: auth.actorRole || null,
        roles: Array.isArray(auth.roles) ? auth.roles : [],
        permissions: Array.isArray(auth.permissions) ? auth.permissions : [],
        deniedPermissions: Array.isArray(auth.deniedPermissions) ? auth.deniedPermissions : [],
      },
    });
    if (!result.success) {
      return { success: false, error: result.error };
    }
    revalidatePath(`/dashboard/students/${studentId}`);
    return { success: true, data: result.data };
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
  override?: {
    allowUnauthorized: boolean;
    reason: string;
  };
  stepUpToken?: string;
}): Promise<{
  success: boolean;
  data?: StudentGatePassRecord;
  error?: string;
  stepUpRequired?: boolean;
  errorCode?: string;
  actionScope?: string;
}> {
  const auth = await writeGuard("attendance");
  if (!auth.allowed) {
    return { success: false, error: auth.error || "অননুমোদিত অ্যাক্সেস" };
  }
  const madrasaId = auth.madrasaId;
  if (!madrasaId) return { success: false, error: "মাদ্রাসা পাওয়া যায়নি" };

  try {
    const restrictedClassIds = await resolveRestrictedTeacherClassIds(auth);
    const result = await generateDailyGatePassCore({
      madrasaId,
      studentId: data.studentId,
      fallbackStudentMeta: {
        studentName: data.studentName,
        studentRoll: data.studentRoll,
        className: data.className,
      },
      pickupPerson: data.pickupPerson,
      notes: data.notes,
      override: data.override,
      restrictedTeacherClassIds: restrictedClassIds,
      actor: {
        userId: auth.userId || null,
        email: auth.actorEmail || null,
        name: auth.actorName || null,
        role: auth.actorRole || null,
        roles: Array.isArray(auth.roles) ? auth.roles : [],
        permissions: Array.isArray(auth.permissions) ? auth.permissions : [],
        deniedPermissions: Array.isArray(auth.deniedPermissions) ? auth.deniedPermissions : [],
      },
      verifyOverrideAuth: async () => {
        const overrideAuth = await writeGuard("attendanceApprove", undefined, {
          requireStepUp: true,
          riskLevel: "CRITICAL",
          actionScope: "gate_pass.override",
          stepUpToken: data.stepUpToken,
        });
        if (!overrideAuth.allowed) {
          return {
            allowed: false,
            status: 403,
            error:
              overrideAuth.error ||
              "অনুমোদিত তালিকার বাইরের গ্রহণকারীর জন্য ওভাররাইড দিতে প্রশাসন ও Step-Up যাচাইকরণ প্রয়োজন।",
            errorCode: overrideAuth.stepUpRequired ? "STEP_UP_REQUIRED" : "PERMISSION_DENIED",
            ...(overrideAuth.stepUpRequired
              ? {
                  stepUpRequired: true,
                  actionScope: overrideAuth.actionScope,
                }
              : {}),
          };
        }

        const overrideRoles = normalizeLowerList([
          ...(Array.isArray(overrideAuth.roles) ? overrideAuth.roles : []),
          overrideAuth.actorRole,
        ]);
        if (
          overrideRoles.length > 0 &&
          !overrideRoles.some((r) => GATE_OVERRIDE_ADMIN_ROLES.has(r))
        ) {
          return {
            allowed: false,
            status: 403,
            errorCode: "PERMISSION_DENIED",
            error: "অনুমোদিত তালিকার বাইরে গেট-পাস ওভাররাইডের অনুমতি কেবল প্রশাসনের আছে।",
          };
        }
        return { allowed: true };
      },
    });

    if (!result.success) {
      return {
        success: false,
        error: result.error,
        ...(result.stepUpRequired
          ? {
              stepUpRequired: true,
              errorCode: result.errorCode,
              actionScope: result.actionScope,
            }
          : {}),
      };
    }

    if (!result.idempotent) {
      revalidatePath(`/dashboard/students/${data.studentId}`);
      revalidatePath("/dashboard/students");
    }
    return { success: true, data: result.data };
  } catch (err: any) {
    console.error("generateDailyGatePass error:", err);
    return { success: false, error: err?.message || "গেট পাস তৈরি করা যায়নি" };
  }
}

export async function verifyAndCheckoutGatePass(
  passCode: string,
  teacherName: string = "গেটে কর্তব্যরত উস্তাদ"
): Promise<{ success: boolean; pass?: StudentGatePassRecord; error?: string }> {
  const auth = await writeGuard("attendance");
  if (!auth.allowed) {
    return { success: false, error: auth.error || "অননুমোদিত অ্যাক্সেস" };
  }
  const madrasaId = auth.madrasaId;
  if (!madrasaId) return { success: false, error: "মাদ্রাসা পাওয়া যায়নি" };

  try {
    const restrictedClassIds = await resolveRestrictedTeacherClassIds(auth);
    const resolvedName = String(auth.actorName || teacherName || "গেটে কর্তব্যরত উস্তাদ").trim();

    const result = await executeGatePassCheckoutCore({
      madrasaId,
      passCode,
      teacherName: resolvedName,
      actorId: auth.userId || null,
      actorEmail: auth.actorEmail || null,
      actorRole: auth.actorRole || null,
      restrictedTeacherClassIds: restrictedClassIds,
    });
    if (!result.success) {
      return { success: false, error: result.error };
    }
    revalidatePath("/dashboard/attendance/gate");
    revalidatePath("/teacher-portal/gate");
    revalidatePath("/portal");
    return { success: true, pass: result.pass };
  } catch (err: any) {
    console.error("verifyAndCheckoutGatePass error:", err);
    return { success: false, error: err?.message || "যাচাই সম্পন্ন করা যায়নি" };
  }
}

export async function verifyAndCheckoutGatePassAsTeacher(
  passCode: string,
): Promise<{ success: boolean; pass?: StudentGatePassRecord; error?: string }> {
  const t = await webTeacher(true);
  if (!t || !t.i?.tenant) {
    return { success: false, error: "অননুমোদিত অ্যাক্সেস" };
  }

  try {
    const teacherFullName =
      (t.scope.teacher
        ? `${t.scope.teacher.first_name || ""} ${t.scope.teacher.last_name || ""}`.trim()
        : "") ||
      String(t.i.userRow?.full_name || "").trim() ||
      String(t.i.perms?.profile?.fullName || "").trim() ||
      "গেটে কর্তব্যরত উস্তাদ";

    const roles = normalizeLowerList([
      t.i.userRow?.role,
      t.i.perms?.profile?.primaryRole,
      ...(Array.isArray(t.i.perms?.roles) ? t.i.perms.roles : []),
    ]);
    const permissions = normalizeLowerList(t.i.perms?.summary?.effectivePermissions);
    const deniedPermissions = normalizeLowerList(t.i.perms?.summary?.deniedPermissions);
    const restrictedClassIds: Set<string> | null = isRestrictedTeacherActor(
      roles,
      permissions,
      deniedPermissions,
    )
      ? new Set<string>(
          (Array.isArray((t.scope as any)?.classes) ? (t.scope as any).classes : [])
            .map((c: any) => String(c?.id || "").trim())
            .filter((id: string): id is string => Boolean(id)),
        )
      : null;

    const result = await executeGatePassCheckoutCore({
      madrasaId: t.i.tenant,
      passCode,
      teacherName: teacherFullName,
      actorId: t.i.user?.id || null,
      actorEmail: t.i.user?.email || null,
      actorRole: roles[0] || "teacher",
      restrictedTeacherClassIds: restrictedClassIds,
    });
    if (!result.success) {
      return { success: false, error: result.error };
    }
    revalidatePath("/dashboard/attendance/gate");
    revalidatePath("/teacher-portal/gate");
    revalidatePath("/portal");
    return { success: true, pass: result.pass };
  } catch (err: any) {
    console.error("verifyAndCheckoutGatePassAsTeacher error:", err);
    return { success: false, error: err?.message || "যাচাই সম্পন্ন করা যায়নি" };
  }
}

export async function getTeacherTodayGatePasses(): Promise<StudentGatePassRecord[]> {
  const t = await webTeacher(true);
  if (!t || !t.i?.tenant) return [];

  try {
    const roles = normalizeLowerList([
      t.i.userRow?.role,
      t.i.perms?.profile?.primaryRole,
      ...(Array.isArray(t.i.perms?.roles) ? t.i.perms.roles : []),
    ]);
    const permissions = normalizeLowerList(t.i.perms?.summary?.effectivePermissions);
    const deniedPermissions = normalizeLowerList(t.i.perms?.summary?.deniedPermissions);

    const restrictedClassIds = isRestrictedTeacherActor(roles, permissions, deniedPermissions)
      ? new Set<string>(
          (Array.isArray((t.scope as any)?.classes) ? (t.scope as any).classes : [])
            .map((c: any) => String(c?.id || "").trim())
            .filter((id: string): id is string => Boolean(id)),
        )
      : null;

    const { passes } = await listTodayGatePassesCore({
      madrasaId: t.i.tenant,
      restrictedTeacherClassIds: restrictedClassIds,
    });
    return passes;
  } catch (err) {
    console.error("getTeacherTodayGatePasses error:", err);
    return [];
  }
}

export async function getTodayGatePasses(): Promise<StudentGatePassRecord[]> {
  const auth = await writeGuard("attendanceRead");
  if (!auth.allowed || !auth.madrasaId) return [];

  try {
    const restrictedClassIds = await resolveRestrictedTeacherClassIds(auth);
    const { passes } = await listTodayGatePassesCore({
      madrasaId: auth.madrasaId,
      restrictedTeacherClassIds: restrictedClassIds,
    });
    return passes;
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
  const auth = await writeGuard("attendance");
  if (!auth.allowed) {
    return { success: false, error: auth.error || "অননুমোদিত অ্যাক্সেস" };
  }
  const madrasaId = auth.madrasaId;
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
    if (studentId) {
      const studentCheck = await verifyStudentInTenantWithProfile(madrasaId, studentId);
      if (!studentCheck.exists) {
        return { success: false, error: "শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।" };
      }
    }
    const meta = await getMadrasaMetadata(madrasaId);
    const existing: VisitorEntry[] = Array.isArray((meta as any).visitor_entries)
      ? (meta as any).visitor_entries
      : [];

    const nowIso = new Date().toISOString();
    const todayDhaka = toDhakaDateString();
    const recordedBy = String(auth.userId || "");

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
      actorId: recordedBy || null,
      actorEmail: auth.actorEmail || null,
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
  const auth = await writeGuard("attendance");
  if (!auth.allowed) {
    return { success: false, error: auth.error || "অননুমোদিত অ্যাক্সেস" };
  }
  const madrasaId = auth.madrasaId;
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

    const actorId = String(auth.userId || "");
    await logAuditEvent({
      madrasaId,
      actorId: actorId || null,
      actorEmail: auth.actorEmail || null,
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
  const auth = await writeGuard("attendanceRead");
  if (!auth.allowed || !auth.madrasaId) return [];
  const madrasaId = auth.madrasaId;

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
