"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeGuard } from "@/lib/action-authorization";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { toDhakaDateString } from "@/lib/date-utils";
import { logAuditEvent } from "@/lib/audit-log";
import { dispatchNotification } from "@/lib/notifications/orchestrator";
import { webTeacher } from "@/lib/portal/identity";
import { maskPhoneNumber } from "@/lib/pii-masking";
import {
  allocateUniqueDailyGatePassCode,
  appendVisitorWithRetention,
  AuthorizedPickupPerson,
  buildGatePassPickedUpNotificationPayload,
  checkGatePassCheckoutLockout,
  clearGatePassCheckoutFailures,
  filterVisitorEntries,
  findActiveGatePass,
  GATEPASS_PICKED_UP_EVENT,
  isAuthorizedPickupPerson,
  KidsHealthProfile,
  markVisitorCheckedOut,
  pruneExpiredGatePasses,
  recordGatePassCheckoutFailure,
  resolveGatePassForCheckout,
  sanitizeAuthorizedPickups,
  sanitizeKidsHealthProfile,
  StudentGatePassRecord,
  VISITOR_RETENTION_LIMIT,
  type VisitorEntry,
} from "@/lib/child-safety-utils";

const GATE_OVERRIDE_ADMIN_ROLES = new Set([
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
]);

const RESTRICTED_TEACHER_ROLES = new Set([
  "teacher",
  "ustad",
  "hifz_teacher",
  "hifz_supervisor",
]);

const NON_RESTRICTED_GATE_ROLES = new Set([
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
  "office_staff",
  "attendance_manager",
]);

const GATE_DUTY_PERMISSIONS = new Set([
  "attendance.approve",
  "gate.duty",
  "gate.checkout",
]);

const SAFETY_MANAGE_PERMISSIONS = new Set([
  "attendance.approve",
  "student.profile.approve",
  "academic.manage",
]);

function normalizeLowerList(values?: Array<string | null | undefined>): string[] {
  if (!Array.isArray(values)) return [];
  return values
    .map((v) => String(v || "").trim().toLowerCase())
    .filter(Boolean);
}

function isRestrictedTeacherActor(
  roles: string[],
  permissions: string[],
): boolean {
  if (roles.length === 0) return false;
  const hasRestrictedRole = roles.some((r) => RESTRICTED_TEACHER_ROLES.has(r));
  if (!hasRestrictedRole) return false;
  const hasGateDutyRole = roles.some((r) => NON_RESTRICTED_GATE_ROLES.has(r));
  const hasGateDutyPerm = permissions.some((p) => GATE_DUTY_PERMISSIONS.has(p));
  return !hasGateDutyRole && !hasGateDutyPerm;
}

async function resolveRestrictedTeacherClassIds(
  auth: { actorRole?: string; roles?: string[]; permissions?: string[] },
): Promise<Set<string> | null> {
  const roles = normalizeLowerList([
    ...(Array.isArray(auth.roles) ? auth.roles : []),
    auth.actorRole,
  ]);
  const permissions = normalizeLowerList(auth.permissions);
  if (!isRestrictedTeacherActor(roles, permissions)) {
    return null;
  }
  const t = await webTeacher(false);
  return new Set(
    (Array.isArray(t?.scope?.classes) ? t.scope.classes : [])
      .map((c: any) => String(c?.id || "").trim())
      .filter(Boolean),
  );
}

async function filterTodayGatePassesByClassScope(
  madrasaId: string,
  todayPasses: StudentGatePassRecord[],
  allowedClassIds: Set<string>,
): Promise<StudentGatePassRecord[]> {
  if (allowedClassIds.size === 0 || todayPasses.length === 0) return [];
  const studentIds = Array.from(
    new Set(todayPasses.map((p) => String(p.studentId || "").trim()).filter(Boolean)),
  );
  if (studentIds.length === 0) return [];

  const admin = await createAdminClient();
  const { data: studentRows, error } = await admin
    .from("students")
    .select("id, class_id")
    .eq("madrasa_id", madrasaId)
    .in("id", studentIds);

  if (error || !Array.isArray(studentRows)) {
    return [];
  }

  const allowedStudentIds = new Set(
    studentRows
      .filter((s: any) => s?.class_id && allowedClassIds.has(String(s.class_id)))
      .map((s: any) => String(s.id)),
  );
  return todayPasses.filter((p) => allowedStudentIds.has(String(p.studentId)));
}

async function isRestrictedTeacherBlockedForClass(
  auth: { actorRole?: string; roles?: string[]; permissions?: string[] },
  classId: string | null | undefined,
): Promise<boolean> {
  const allowedClassIds = await resolveRestrictedTeacherClassIds(auth);
  if (!allowedClassIds) return false;
  return !classId || !allowedClassIds.has(String(classId));
}

async function verifyStudentInTenant(
  madrasaId: string,
  studentId: string
): Promise<{ exists: boolean; parentPhone: string | null; classId: string | null }> {
  const cleanStudentId = String(studentId || "").trim();
  if (!madrasaId || !cleanStudentId) {
    return { exists: false, parentPhone: null, classId: null };
  }
  const admin = await createAdminClient();
  const { data: studentRow, error } = await admin
    .from("students")
    .select("id, parent_phone, class_id")
    .eq("id", cleanStudentId)
    .eq("madrasa_id", madrasaId)
    .maybeSingle();

  if (error || !studentRow) {
    return { exists: false, parentPhone: null, classId: null };
  }
  return {
    exists: true,
    parentPhone: studentRow.parent_phone ? String(studentRow.parent_phone).trim() : null,
    classId: studentRow.class_id ? String(studentRow.class_id) : null,
  };
}

export async function getStudentSafetyAndHealth(studentId: string): Promise<{
  authorizedPickups: AuthorizedPickupPerson[];
  healthProfile: KidsHealthProfile;
}> {
  const defaultHealth: KidsHealthProfile = {
    foodAllergies: [],
    chronicConditions: [],
    regularMedications: "",
    emergencyDoctorPhone: "",
    dietaryRestrictions: "",
  };

  const auth = await writeGuard("attendanceRead");
  if (!auth.allowed || !auth.madrasaId) {
    return { authorizedPickups: [], healthProfile: defaultHealth };
  }
  const madrasaId = auth.madrasaId;

  try {
    const studentCheck = await verifyStudentInTenant(madrasaId, studentId);
    if (!studentCheck.exists) {
      return { authorizedPickups: [], healthProfile: defaultHealth };
    }
    if (await isRestrictedTeacherBlockedForClass(auth, studentCheck.classId)) {
      return { authorizedPickups: [], healthProfile: defaultHealth };
    }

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
  if (
    actorRoles.length > 0 &&
    actorRoles.some((r) => RESTRICTED_TEACHER_ROLES.has(r)) &&
    !actorRoles.some((r) => GATE_OVERRIDE_ADMIN_ROLES.has(r) || r === "attendance_manager") &&
    !actorPermissions.some((p) => SAFETY_MANAGE_PERMISSIONS.has(p))
  ) {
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
    const studentCheck = await verifyStudentInTenant(madrasaId, studentId);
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

  const actorRoles = normalizeLowerList([
    ...(Array.isArray(auth.roles) ? auth.roles : []),
    auth.actorRole,
  ]);
  const actorPermissions = normalizeLowerList(auth.permissions);
  if (
    actorRoles.length > 0 &&
    actorRoles.some((r) => RESTRICTED_TEACHER_ROLES.has(r)) &&
    !actorRoles.some((r) => GATE_OVERRIDE_ADMIN_ROLES.has(r) || r === "attendance_manager") &&
    !actorPermissions.some((p) => SAFETY_MANAGE_PERMISSIONS.has(p))
  ) {
    return {
      success: false,
      error: "শিক্ষক অনুমোদিত পিক-আপ তালিকা পরিবর্তন করতে পারবেন না — কেবল পঠনযোগ্য।",
    };
  }

  const sanitized = sanitizeAuthorizedPickups(pickups);
  if (!sanitized.valid) {
    return { success: false, error: sanitized.error };
  }

  try {
    const studentCheck = await verifyStudentInTenant(madrasaId, studentId);
    if (!studentCheck.exists) {
      return { success: false, error: "শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।" };
    }

    const meta = await getMadrasaMetadata(madrasaId);
    if (!(meta as any).authorized_pickups) {
      (meta as any).authorized_pickups = {};
    }

    const cleanPickups = sanitized.pickups;
    (meta as any).authorized_pickups[studentId] = cleanPickups;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { success: false, error: "অনুমোদিত পিক-আপ তালিকা সংরক্ষণ করা যায়নি।" };
    }

    await logAuditEvent({
      madrasaId,
      actorId: auth.userId || null,
      actorEmail: auth.actorEmail || null,
      actorName: auth.actorName || null,
      actorRole: auth.actorRole || null,
      module: "attendance",
      action: "AUTHORIZED_PICKUPS_UPDATED",
      entityType: "authorized_pickups",
      entityId: studentId,
      summary: `শিক্ষার্থীর অনুমোদিত পিক-আপ তালিকা হালনাগাদ করা হয়েছে (${cleanPickups.length} জন)।`,
      newValue: {
        studentId,
        count: cleanPickups.length,
        pickups: cleanPickups.map((p) => ({
          id: p.id,
          name: p.name,
          relation: p.relation,
          phone: maskPhoneNumber(p.phone),
          isPrimaryEmergency: Boolean(p.isPrimaryEmergency),
        })),
      },
      severity: "WARNING",
    }).catch(() => {});

    revalidatePath(`/dashboard/students/${studentId}`);
    return { success: true, data: cleanPickups };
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
    const studentCheck = await verifyStudentInTenant(madrasaId, data.studentId);
    if (!studentCheck.exists) {
      return { success: false, error: "শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।" };
    }
    if (await isRestrictedTeacherBlockedForClass(auth, studentCheck.classId)) {
      return {
        success: false,
        error: "নির্ধারিত জামাতের বাইরের শিক্ষার্থীর জন্য গেট পাস তৈরি করা যাবে না।",
      };
    }

    const meta = await getMadrasaMetadata(madrasaId);
    if (!(meta as any).gate_passes) {
      (meta as any).gate_passes = [];
    }

    const authorizedList: AuthorizedPickupPerson[] = Array.isArray(
      (meta as any)?.authorized_pickups?.[data.studentId]
    )
      ? (meta as any).authorized_pickups[data.studentId]
      : [];

    const isAuthorized = isAuthorizedPickupPerson(authorizedList, data.pickupPerson);
    const overrideReason = String(data.override?.reason || "").trim();
    const isExplicitOverride = Boolean(data.override?.allowUnauthorized && overrideReason);

    if (!isAuthorized) {
      if (!isExplicitOverride) {
        return {
          success: false,
          error:
            "এই গ্রহণকারী শিক্ষার্থীর অনুমোদিত পিক-আপ তালিকায় নেই। অনুমোদিত তালিকায় যুক্ত করুন অথবা কারণসহ ওভাররাইড দিন।",
        };
      }

      const overrideAuth = await writeGuard("attendanceApprove", undefined, {
        requireStepUp: true,
        riskLevel: "CRITICAL",
        actionScope: "gate_pass.override",
        stepUpToken: data.stepUpToken,
      });
      if (!overrideAuth.allowed) {
        return {
          success: false,
          error:
            overrideAuth.error ||
            "অনুমোদিত তালিকার বাইরের গ্রহণকারীর জন্য ওভাররাইড দিতে প্রশাসন ও Step-Up যাচাইকরণ প্রয়োজন।",
          ...(overrideAuth.stepUpRequired
            ? {
                stepUpRequired: true,
                errorCode: overrideAuth.errorCode,
                actionScope: overrideAuth.actionScope,
              }
            : {}),
        };
      }

      const overrideRoles = [
        ...(Array.isArray(overrideAuth.roles) ? overrideAuth.roles : []),
        ...(overrideAuth.actorRole ? [overrideAuth.actorRole] : []),
      ]
        .map((r) => String(r || "").toLowerCase())
        .filter(Boolean);
      if (
        overrideRoles.length > 0 &&
        !overrideRoles.some((r) => GATE_OVERRIDE_ADMIN_ROLES.has(r))
      ) {
        return {
          success: false,
          error: "অনুমোদিত তালিকার বাইরে গেট-পাস ওভাররাইডের অনুমতি কেবল প্রশাসনের আছে।",
        };
      }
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

    const passCode = allocateUniqueDailyGatePassCode(existingPasses, today);
    if (!passCode) {
      return {
        success: false,
        error: "আজকের জন্য নতুন ইউনিক গেট পাস কোড তৈরি করা যায়নি।",
      };
    }

    const combinedNotes = isExplicitOverride
      ? [data.notes?.trim(), `[ওভাররাইড: ${overrideReason}]`].filter(Boolean).join(" ")
      : data.notes;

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
      notes: combinedNotes,
    };

    (meta as any).gate_passes = pruneExpiredGatePasses([newPass, ...existingPasses], today);
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { success: false, error: "গেট পাস সংরক্ষণ করা যায়নি।" };
    }

    if (isExplicitOverride) {
      await logAuditEvent({
        madrasaId,
        actorId: auth.userId || null,
        actorEmail: auth.actorEmail || null,
        module: "attendance",
        action: "GATE_PASS_PICKUP_OVERRIDE",
        entityType: "gate_pass",
        entityId: newPass.id,
        entityLabel: `${data.studentName} (${passCode})`,
        summary: `অনুমোদিত তালিকার বাইরের গ্রহণকারী "${data.pickupPerson.name}"-এর জন্য ওভাররাইড গেট পাস তৈরি (কারণ: ${overrideReason})`,
        newValue: {
          studentId: data.studentId,
          passCode,
          pickupPersonName: data.pickupPerson.name,
          pickupPersonRelation: data.pickupPerson.relation,
          pickupPersonPhone: maskPhoneNumber(data.pickupPerson.phone),
          overrideReason,
        },
        severity: "WARNING",
      });
    }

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
  actorEmail?: string | null;
  actorRole?: string | null;
  restrictedTeacherClassIds?: Set<string> | null;
}): Promise<{ success: boolean; pass?: StudentGatePassRecord; error?: string }> {
  const {
    madrasaId,
    passCode,
    teacherName,
    actorId,
    actorEmail,
    actorRole,
    restrictedTeacherClassIds,
  } = params;
  const rateKey = `${madrasaId}:${actorId || "anon"}`;

  const lockState = checkGatePassCheckoutLockout(rateKey);
  if (lockState.locked) {
    return {
      success: false,
      error: `অতিরিক্ত ভুল গেট-পাস কোড চেষ্টার কারণে সাময়িকভাবে লক করা হয়েছে। ${Math.ceil(lockState.retryAfterSec / 60)} মিনিট পর আবার চেষ্টা করুন।`,
    };
  }

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const passes: StudentGatePassRecord[] = Array.isArray((meta as any).gate_passes)
      ? [...(meta as any).gate_passes]
      : [];

    const today = toDhakaDateString();
    const resolution = resolveGatePassForCheckout(passes, passCode, today);
    if (resolution.status !== "matched") {
      const failState = recordGatePassCheckoutFailure(rateKey);
      if (failState.lockedNow) {
        await logAuditEvent({
          madrasaId,
          actorId: actorId || null,
          actorEmail: actorEmail || null,
          actorName: teacherName,
          actorRole: actorRole || null,
          module: "security",
          action: "GATE_PASS_CHECKOUT_LOCKED",
          entityType: "gate_pass",
          summary: `একাধিক ভুল গেট-পাস চেক-আউট চেষ্টার কারণে অ্যাকাউন্টটি সাময়িকভাবে লক করা হয়েছে।`,
          metadata: { failedCount: failState.failedCount, retryAfterSec: failState.retryAfterSec },
          severity: "WARNING",
        }).catch(() => {});
      }
      return { success: false, error: resolution.error };
    }

    // Class-scope enforcement for restricted teachers without gate-duty tier
    if (restrictedTeacherClassIds) {
      const studentCheck = await verifyStudentInTenant(madrasaId, resolution.pass.studentId);
      if (
        !studentCheck.exists ||
        !studentCheck.classId ||
        !restrictedTeacherClassIds.has(studentCheck.classId)
      ) {
        const failState = recordGatePassCheckoutFailure(rateKey);
        if (failState.lockedNow) {
          await logAuditEvent({
            madrasaId,
            actorId: actorId || null,
            actorEmail: actorEmail || null,
            actorName: teacherName,
            actorRole: actorRole || null,
            module: "security",
            action: "GATE_PASS_CHECKOUT_LOCKED",
            entityType: "gate_pass",
            summary: `অনুমতির বাইরের গেট-পাস চেক-আউট চেষ্টার কারণে অ্যাকাউন্টটি সাময়িকভাবে লক করা হয়েছে।`,
            metadata: { failedCount: failState.failedCount },
            severity: "WARNING",
          }).catch(() => {});
        }
        return {
          success: false,
          error: "নির্ধারিত জামাতের বাইরের শিক্ষার্থীর গেট পাস চেক-আউট করার অনুমতি নেই।",
        };
      }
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

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { success: false, error: "গেট পাস চেক-আউট সংরক্ষণ করা যায়নি।" };
    }

    clearGatePassCheckoutFailures(rateKey);

    await logAuditEvent({
      madrasaId,
      actorId: actorId || null,
      actorEmail: actorEmail || null,
      actorName: teacherName,
      actorRole: actorRole || null,
      module: "attendance",
      action: "GATE_PASS_CHECKED_OUT",
      entityType: "gate_pass",
      entityId: pass.id,
      entityLabel: `${pass.studentName} (${pass.passCode})`,
      summary: `গেট পাস "${pass.passCode}" যাচাই করে শিক্ষার্থী "${pass.studentName}"-কে চেক-আউট করা হয়েছে।`,
      newValue: {
        passId: pass.id,
        studentId: pass.studentId,
        passCode: pass.passCode,
        pickupPersonName: pass.pickupPersonName,
        pickupPersonRelation: pass.pickupPersonRelation,
        pickupPersonPhone: maskPhoneNumber(pass.pickupPersonPhone),
        pickedUpAt: nowTime,
        verifiedByTeacher: teacherName,
      },
      severity: "INFO",
    }).catch(() => {});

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
  const auth = await writeGuard("attendance");
  if (!auth.allowed) {
    return { success: false, error: auth.error || "অননুমোদিত অ্যাক্সেস" };
  }
  const madrasaId = auth.madrasaId;
  if (!madrasaId) return { success: false, error: "মাদ্রাসা পাওয়া যায়নি" };

  const restrictedClassIds = await resolveRestrictedTeacherClassIds(auth);
  const resolvedName = String(auth.actorName || teacherName || "গেটে কর্তব্যরত উস্তাদ").trim();

  return executeGatePassCheckout({
    madrasaId,
    passCode,
    teacherName: resolvedName,
    actorId: auth.userId || null,
    actorEmail: auth.actorEmail || null,
    actorRole: auth.actorRole || null,
    restrictedTeacherClassIds: restrictedClassIds,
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

  const roles = normalizeLowerList([
    t.i.userRow?.role,
    t.i.perms?.profile?.primaryRole,
    ...(Array.isArray(t.i.perms?.roles) ? t.i.perms.roles : []),
  ]);
  const permissions = normalizeLowerList(t.i.perms?.summary?.effectivePermissions);
  const restrictedClassIds: Set<string> | null = isRestrictedTeacherActor(roles, permissions)
    ? new Set<string>(
        (Array.isArray((t.scope as any)?.classes) ? (t.scope as any).classes : [])
          .map((c: any) => String(c?.id || "").trim())
          .filter((id: string): id is string => Boolean(id)),
      )
    : null;

  return executeGatePassCheckout({
    madrasaId: t.i.tenant,
    passCode,
    teacherName: teacherFullName,
    actorId: t.i.user?.id || null,
    actorEmail: t.i.user?.email || null,
    actorRole: roles[0] || "teacher",
    restrictedTeacherClassIds: restrictedClassIds,
  });
}

export async function getTeacherTodayGatePasses(): Promise<StudentGatePassRecord[]> {
  const t = await webTeacher(true);
  if (!t || !t.i?.tenant) return [];

  try {
    const meta = await getMadrasaMetadata(t.i.tenant);
    const passes: StudentGatePassRecord[] = (meta as any).gate_passes || [];
    const today = toDhakaDateString();
    const todayPasses = passes.filter((p) => p.date === today);

    const roles = normalizeLowerList([
      t.i.userRow?.role,
      t.i.perms?.profile?.primaryRole,
      ...(Array.isArray(t.i.perms?.roles) ? t.i.perms.roles : []),
    ]);
    const permissions = normalizeLowerList(t.i.perms?.summary?.effectivePermissions);

    if (isRestrictedTeacherActor(roles, permissions)) {
      const allowedClassIds = new Set<string>(
        (Array.isArray((t.scope as any)?.classes) ? (t.scope as any).classes : [])
          .map((c: any) => String(c?.id || "").trim())
          .filter((id: string): id is string => Boolean(id)),
      );
      return filterTodayGatePassesByClassScope(t.i.tenant, todayPasses, allowedClassIds);
    }

    return todayPasses;
  } catch (err) {
    console.error("getTeacherTodayGatePasses error:", err);
    return [];
  }
}

export async function getTodayGatePasses(): Promise<StudentGatePassRecord[]> {
  const auth = await writeGuard("attendanceRead");
  if (!auth.allowed || !auth.madrasaId) return [];
  const madrasaId = auth.madrasaId;

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const passes: StudentGatePassRecord[] = (meta as any).gate_passes || [];
    const today = toDhakaDateString();
    const todayPasses = passes.filter((p) => p.date === today);

    const restrictedClassIds = await resolveRestrictedTeacherClassIds(auth);
    if (restrictedClassIds) {
      return filterTodayGatePassesByClassScope(madrasaId, todayPasses, restrictedClassIds);
    }

    return todayPasses;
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
      const studentCheck = await verifyStudentInTenant(madrasaId, studentId);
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
