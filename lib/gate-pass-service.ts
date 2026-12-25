import { createAdminClient } from "@/lib/supabase/admin";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { toDhakaDateString } from "@/lib/date-utils";
import { logAuditEvent } from "@/lib/audit-log";
import { dispatchNotification } from "@/lib/notifications/orchestrator";
import { isMaskedValue, maskNidNumber, maskPhoneNumber } from "@/lib/pii-masking";
import {
  allocateUniqueDailyGatePassCode,
  type AuthorizedPickupPerson,
  buildGatePassPickedUpNotificationPayload,
  checkGatePassCheckoutLockout,
  clearGatePassCheckoutFailures,
  findActiveGatePass,
  GATEPASS_PICKED_UP_EVENT,
  isAuthorizedPickupPerson,
  type KidsHealthProfile,
  normalizeGatePassCodeInput,
  pruneExpiredGatePasses,
  recordGatePassCheckoutFailure,
  resolveGatePassForCheckout,
  sanitizeAuthorizedPickups,
  type StudentGatePassRecord,
} from "@/lib/child-safety-utils";

export const GATE_OVERRIDE_ADMIN_ROLES = new Set([
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
]);

export const RESTRICTED_TEACHER_ROLES = new Set([
  "teacher",
  "ustad",
  "hifz_teacher",
  "hifz_supervisor",
]);

export const NON_RESTRICTED_GATE_ROLES = new Set([
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
  "office_staff",
  "attendance_manager",
]);

export const GATE_DUTY_PERMISSIONS = new Set([
  "attendance.approve",
  "gate.duty",
  "gate.checkout",
]);

export const SAFETY_MANAGE_PERMISSIONS = new Set([
  "attendance.approve",
  "student.profile.approve",
  "academic.manage",
]);

export const DEFAULT_KIDS_HEALTH_PROFILE: KidsHealthProfile = {
  foodAllergies: [],
  chronicConditions: [],
  regularMedications: "",
  emergencyDoctorPhone: "",
  dietaryRestrictions: "",
};

const SAFE_PHOTO_URL_RE = /^(https?:\/\/|\/(?!\/))/i;

export function normalizeLowerList(values?: Array<string | null | undefined>): string[] {
  if (!Array.isArray(values)) return [];
  return values
    .map((v) => String(v || "").trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Restricted teachers (teacher/ustad/hifz_teacher/hifz_supervisor) are limited to
 * their own class scope unless they also hold a non-restricted gate role or a
 * non-denied gate-duty permission. Explicit denial always wins.
 */
export function isRestrictedTeacherActor(
  roles: string[],
  permissions: string[],
  deniedPermissions: string[] = [],
): boolean {
  if (roles.length === 0) return false;
  const hasRestrictedRole = roles.some((r) => RESTRICTED_TEACHER_ROLES.has(r));
  if (!hasRestrictedRole) return false;
  const hasGateDutyRole = roles.some((r) => NON_RESTRICTED_GATE_ROLES.has(r));
  const deniedSet = new Set(normalizeLowerList(deniedPermissions));
  const hasGateDutyPerm = permissions.some(
    (p) => !deniedSet.has(p) && GATE_DUTY_PERMISSIONS.has(p),
  );
  return !hasGateDutyRole && !hasGateDutyPerm;
}

/**
 * Checks whether an actor is blocked as a read-only restricted teacher from mutating
 * authorized pickups / health profiles (matches web saveAuthorizedPickups rule).
 */
export function isReadOnlySafetyTeacher(
  roles: string[],
  permissions: string[],
  deniedPermissions: string[] = [],
): boolean {
  if (roles.length === 0) return false;
  const deniedSet = new Set(normalizeLowerList(deniedPermissions));
  return (
    roles.some((r) => RESTRICTED_TEACHER_ROLES.has(r)) &&
    !roles.some((r) => GATE_OVERRIDE_ADMIN_ROLES.has(r) || r === "attendance_manager") &&
    !permissions.some((p) => !deniedSet.has(p) && SAFETY_MANAGE_PERMISSIONS.has(p))
  );
}

export function maskGatePassForViewer(
  pass: StudentGatePassRecord,
  allowUnmasked: boolean,
): StudentGatePassRecord {
  if (allowUnmasked) return { ...pass };
  return {
    ...pass,
    pickupPersonPhone: maskPhoneNumber(pass.pickupPersonPhone),
  };
}

export function maskAuthorizedPickupForViewer(
  pickup: AuthorizedPickupPerson,
  allowUnmasked: boolean,
): AuthorizedPickupPerson {
  if (allowUnmasked) return { ...pickup };
  return {
    ...pickup,
    phone: maskPhoneNumber(pickup.phone),
    ...(pickup.nidOrId ? { nidOrId: maskNidNumber(pickup.nidOrId) } : {}),
  };
}

export interface VerifiedTenantStudent {
  exists: boolean;
  studentId: string;
  parentPhone: string | null;
  classId: string | null;
  studentName: string | null;
  studentRoll: string | null;
  className: string | null;
}

export async function verifyStudentInTenantWithProfile(
  madrasaId: string,
  studentId: string,
  db?: any,
): Promise<VerifiedTenantStudent> {
  const cleanStudentId = String(studentId || "").trim();
  if (!madrasaId || !cleanStudentId) {
    return {
      exists: false,
      studentId: cleanStudentId,
      parentPhone: null,
      classId: null,
      studentName: null,
      studentRoll: null,
      className: null,
    };
  }

  const admin = db || (await createAdminClient());
  const { data: studentRow, error } = await admin
    .from("students")
    .select("id, parent_phone, class_id, first_name, last_name, roll_number, classes(name)")
    .eq("id", cleanStudentId)
    .eq("madrasa_id", madrasaId)
    .maybeSingle();

  if (error || !studentRow) {
    return {
      exists: false,
      studentId: cleanStudentId,
      parentPhone: null,
      classId: null,
      studentName: null,
      studentRoll: null,
      className: null,
    };
  }

  const classId = studentRow.class_id ? String(studentRow.class_id).trim() : null;
  const studentName =
    `${studentRow.first_name || ""} ${studentRow.last_name || ""}`.trim() || null;
  const studentRoll =
    studentRow.roll_number !== undefined &&
    studentRow.roll_number !== null &&
    String(studentRow.roll_number).trim() !== ""
      ? String(studentRow.roll_number).trim()
      : null;

  const joinedClass = Array.isArray(studentRow.classes)
    ? studentRow.classes[0]
    : studentRow.classes;
  let className =
    String(joinedClass?.name || studentRow.class_name || "").trim() || null;

  if (!className && classId) {
    try {
      const { data: clsRow } = await admin
        .from("classes")
        .select("id, name")
        .eq("id", classId)
        .eq("madrasa_id", madrasaId)
        .maybeSingle();
      if (clsRow?.name) {
        className = String(clsRow.name).trim() || null;
      }
    } catch {
      // Non-fatal fallback for minimal test mocks
    }
  }

  return {
    exists: true,
    studentId: cleanStudentId,
    parentPhone: studentRow.parent_phone ? String(studentRow.parent_phone).trim() : null,
    classId,
    studentName,
    studentRoll,
    className,
  };
}

export async function filterTodayGatePassesByClassScope(
  madrasaId: string,
  todayPasses: StudentGatePassRecord[],
  allowedClassIds: Set<string>,
  db?: any,
): Promise<StudentGatePassRecord[]> {
  if (allowedClassIds.size === 0 || todayPasses.length === 0) return [];
  const studentIds = Array.from(
    new Set(todayPasses.map((p) => String(p.studentId || "").trim()).filter(Boolean)),
  );
  if (studentIds.length === 0) return [];

  const admin = db || (await createAdminClient());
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

export async function listTodayGatePassesCore(params: {
  madrasaId: string;
  restrictedTeacherClassIds: Set<string> | null;
  db?: any;
}): Promise<{ date: string; passes: StudentGatePassRecord[] }> {
  const today = toDhakaDateString();
  const meta = await getMadrasaMetadata(params.madrasaId);
  const passes: StudentGatePassRecord[] = Array.isArray((meta as any)?.gate_passes)
    ? (meta as any).gate_passes
    : [];
  const todayPasses = passes.filter((p) => p.date === today);

  if (params.restrictedTeacherClassIds !== null) {
    const scoped = await filterTodayGatePassesByClassScope(
      params.madrasaId,
      todayPasses,
      params.restrictedTeacherClassIds,
      params.db,
    );
    return { date: today, passes: scoped };
  }

  return { date: today, passes: todayPasses };
}

export async function getStudentSafetyAndHealthCore(params: {
  madrasaId: string;
  studentId: string;
  restrictedTeacherClassIds: Set<string> | null;
  db?: any;
}): Promise<
  | {
      ok: true;
      student: VerifiedTenantStudent;
      authorizedPickups: AuthorizedPickupPerson[];
      healthProfile: KidsHealthProfile;
    }
  | { ok: false; status: 403 | 404; code: "NOT_FOUND" | "CLASS_SCOPE_DENIED"; error: string }
> {
  const cleanStudentId = String(params.studentId || "").trim();
  const studentCheck = await verifyStudentInTenantWithProfile(
    params.madrasaId,
    cleanStudentId,
    params.db,
  );
  if (!studentCheck.exists) {
    return {
      ok: false,
      status: 404,
      code: "NOT_FOUND",
      error: "শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।",
    };
  }
  if (
    params.restrictedTeacherClassIds !== null &&
    (!studentCheck.classId || !params.restrictedTeacherClassIds.has(studentCheck.classId))
  ) {
    return {
      ok: false,
      status: 403,
      code: "CLASS_SCOPE_DENIED",
      error: "নির্ধারিত জামাতের বাইরের শিক্ষার্থীর পিক-আপ তথ্য দেখার অনুমতি আপনার নেই।",
    };
  }

  const meta = await getMadrasaMetadata(params.madrasaId);
  const pickups: AuthorizedPickupPerson[] = Array.isArray(
    (meta as any)?.authorized_pickups?.[cleanStudentId],
  )
    ? (meta as any).authorized_pickups[cleanStudentId]
    : [];
  const health: KidsHealthProfile =
    (meta as any)?.kids_health_profiles?.[cleanStudentId] || {
      ...DEFAULT_KIDS_HEALTH_PROFILE,
      foodAllergies: [],
      chronicConditions: [],
    };

  return {
    ok: true,
    student: studentCheck,
    authorizedPickups: pickups,
    healthProfile: health,
  };
}

export interface GatePassActorInfo {
  userId?: string | null;
  email?: string | null;
  name?: string | null;
  role?: string | null;
  roles: string[];
  permissions: string[];
  deniedPermissions?: string[];
}

export async function saveAuthorizedPickupsCore(params: {
  madrasaId: string;
  studentId: string;
  pickups: unknown;
  actor: GatePassActorInfo;
  db?: any;
}): Promise<
  | { success: true; data: AuthorizedPickupPerson[] }
  | {
      success: false;
      status: 400 | 403 | 404 | 500;
      code: "PERMISSION_DENIED" | "VALIDATION_ERROR" | "NOT_FOUND" | "SAVE_FAILED";
      error: string;
    }
> {
  const { madrasaId, actor } = params;
  const cleanStudentId = String(params.studentId || "").trim();
  const actorRoles = normalizeLowerList([...actor.roles, actor.role]);
  const actorPermissions = normalizeLowerList(actor.permissions);
  const actorDenied = normalizeLowerList(actor.deniedPermissions);

  if (actorDenied.includes("attendance.approve")) {
    return {
      success: false,
      status: 403,
      code: "PERMISSION_DENIED",
      error: "অনুমোদিত পিক-আপ তালিকা পরিবর্তনের অনুমতি বাতিল করা হয়েছে।",
    };
  }

  if (isReadOnlySafetyTeacher(actorRoles, actorPermissions, actorDenied)) {
    return {
      success: false,
      status: 403,
      code: "PERMISSION_DENIED",
      error: "শিক্ষক অনুমোদিত পিক-আপ তালিকা পরিবর্তন করতে পারবেন না — কেবল পঠনযোগ্য।",
    };
  }

  if (!cleanStudentId) {
    return {
      success: false,
      status: 400,
      code: "VALIDATION_ERROR",
      error: "student_id আবশ্যক।",
    };
  }

  const sanitized = sanitizeAuthorizedPickups(params.pickups);
  if (!sanitized.valid) {
    return {
      success: false,
      status: 400,
      code: "VALIDATION_ERROR",
      error: sanitized.error,
    };
  }

  const studentCheck = await verifyStudentInTenantWithProfile(
    madrasaId,
    cleanStudentId,
    params.db,
  );
  if (!studentCheck.exists) {
    return {
      success: false,
      status: 404,
      code: "NOT_FOUND",
      error: "শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।",
    };
  }

  const meta = await getMadrasaMetadata(madrasaId);
  if (!(meta as any).authorized_pickups) {
    (meta as any).authorized_pickups = {};
  }

  const cleanPickups = sanitized.pickups;
  (meta as any).authorized_pickups[cleanStudentId] = cleanPickups;
  const saved = await saveMadrasaMetadata(madrasaId, meta);
  if (!saved) {
    return {
      success: false,
      status: 500,
      code: "SAVE_FAILED",
      error: "অনুমোদিত পিক-আপ তালিকা সংরক্ষণ করা যায়নি।",
    };
  }

  await logAuditEvent({
    madrasaId,
    actorId: actor.userId || null,
    actorEmail: actor.email || null,
    actorName: actor.name || null,
    actorRole: actor.role || null,
    module: "attendance",
    action: "AUTHORIZED_PICKUPS_UPDATED",
    entityType: "authorized_pickups",
    entityId: cleanStudentId,
    summary: `শিক্ষার্থীর অনুমোদিত পিক-আপ তালিকা হালনাগাদ করা হয়েছে (${cleanPickups.length} জন)।`,
    newValue: {
      studentId: cleanStudentId,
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

  return { success: true, data: cleanPickups };
}

export type GatePassOverrideVerificationResult =
  | { allowed: true }
  | {
      allowed: false;
      status: 403;
      error: string;
      errorCode: "STEP_UP_REQUIRED" | "PERMISSION_DENIED";
      stepUpRequired?: boolean;
      actionScope?: string;
    };

export async function generateDailyGatePassCore(params: {
  madrasaId: string;
  studentId: string;
  /** Optional fallback labels for web callers whose unit-test mocks omit student columns. Mobile never passes client labels. */
  fallbackStudentMeta?: {
    studentName?: string;
    studentRoll?: string;
    className?: string;
  };
  authorizedPickupId?: string;
  pickupPerson?: {
    name?: string;
    relation?: string;
    phone?: string;
    photoUrl?: string;
  };
  notes?: string;
  override?: {
    allowUnauthorized?: boolean;
    reason?: string;
  };
  restrictedTeacherClassIds: Set<string> | null;
  actor: GatePassActorInfo;
  verifyOverrideAuth: () => Promise<GatePassOverrideVerificationResult>;
  db?: any;
}): Promise<
  | { success: true; data: StudentGatePassRecord; idempotent: boolean }
  | {
      success: false;
      status: 400 | 403 | 404 | 500 | 503;
      code:
        | "VALIDATION_ERROR"
        | "NOT_FOUND"
        | "CLASS_SCOPE_DENIED"
        | "UNAUTHORIZED_PICKUP"
        | "PERMISSION_DENIED"
        | "STEP_UP_REQUIRED"
        | "CODE_EXHAUSTED"
        | "SAVE_FAILED";
      error: string;
      stepUpRequired?: boolean;
      errorCode?: string;
      actionScope?: string;
    }
> {
  const cleanStudentId = String(params.studentId || "").trim();
  if (!cleanStudentId) {
    return {
      success: false,
      status: 400,
      code: "VALIDATION_ERROR",
      error: "student_id আবশ্যক।",
    };
  }

  const studentCheck = await verifyStudentInTenantWithProfile(
    params.madrasaId,
    cleanStudentId,
    params.db,
  );
  if (!studentCheck.exists) {
    return {
      success: false,
      status: 404,
      code: "NOT_FOUND",
      error: "শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।",
    };
  }
  if (
    params.restrictedTeacherClassIds !== null &&
    (!studentCheck.classId || !params.restrictedTeacherClassIds.has(studentCheck.classId))
  ) {
    return {
      success: false,
      status: 403,
      code: "CLASS_SCOPE_DENIED",
      error: "নির্ধারিত জামাতের বাইরের শিক্ষার্থীর জন্য গেট পাস তৈরি করা যাবে না।",
    };
  }

  const rawMeta = await getMadrasaMetadata(params.madrasaId);
  const meta: Record<string, any> =
    rawMeta && typeof rawMeta === "object" && !Array.isArray(rawMeta) ? rawMeta : {};
  if (!Array.isArray(meta.gate_passes)) {
    meta.gate_passes = [];
  }

  const authorizedList: AuthorizedPickupPerson[] = Array.isArray(
    meta?.authorized_pickups?.[cleanStudentId],
  )
    ? meta.authorized_pickups[cleanStudentId]
    : [];

  let resolvedPickup: {
    name: string;
    relation: string;
    phone: string;
    photoUrl?: string;
  } | null = null;
  let isAuthorized = false;

  const cleanAuthPickupId =
    typeof params.authorizedPickupId === "string" ? params.authorizedPickupId.trim() : "";
  if (cleanAuthPickupId) {
    const byId = authorizedList.find((e) => String(e?.id || "").trim() === cleanAuthPickupId);
    if (byId) {
      resolvedPickup = {
        name: String(byId.name || "").trim(),
        relation: String(byId.relation || "").trim(),
        phone: String(byId.phone || "").trim(),
        ...(byId.photoUrl ? { photoUrl: String(byId.photoUrl).trim() } : {}),
      };
      isAuthorized = true;
    }
  }

  if (!resolvedPickup) {
    const rawP: any = params.pickupPerson;
    if (rawP !== undefined && rawP !== null) {
      if (typeof rawP !== "object" || Array.isArray(rawP)) {
        return {
          success: false,
          status: 400,
          code: "VALIDATION_ERROR",
          error: "pickup_person সঠিক অবজেক্ট ফরম্যাটে হতে হবে।",
        };
      }
      for (const fieldVal of [rawP.name, rawP.relation, rawP.phone, rawP.photoUrl]) {
        if (fieldVal !== undefined && fieldVal !== null && typeof fieldVal !== "string") {
          return {
            success: false,
            status: 400,
            code: "VALIDATION_ERROR",
            error: "গ্রহণকারীর নাম, সম্পর্ক, মোবাইল নম্বর ও ছবির লিংক টেক্সট ফরম্যাটে হতে হবে।",
          };
        }
      }
    }

    const rawName = typeof rawP?.name === "string" ? rawP.name.trim() : "";
    const rawRelation = typeof rawP?.relation === "string" ? rawP.relation.trim() : "";
    const rawPhone = typeof rawP?.phone === "string" ? rawP.phone.trim() : "";
    const rawPhoto = typeof rawP?.photoUrl === "string" ? rawP.photoUrl.trim() : "";

    if (!rawName || !rawRelation || !rawPhone) {
      if (cleanAuthPickupId) {
        return {
          success: false,
          status: 403,
          code: "UNAUTHORIZED_PICKUP",
          error:
            "এই গ্রহণকারী শিক্ষার্থীর অনুমোদিত পিক-আপ তালিকায় নেই। অনুমোদিত তালিকায় যুক্ত করুন অথবা কারণসহ ওভাররাইড দিন।",
        };
      }
      return {
        success: false,
        status: 400,
        code: "VALIDATION_ERROR",
        error: "গ্রহণকারীর নাম, সম্পর্ক ও মোবাইল নম্বর আবশ্যক।",
      };
    }
    if (rawName.length > 100 || rawRelation.length > 50 || rawPhone.length > 30) {
      return {
        success: false,
        status: 400,
        code: "VALIDATION_ERROR",
        error: "গ্রহণকারীর তথ্যের দৈর্ঘ্য সীমা অতিক্রম করেছে।",
      };
    }
    if (rawPhoto && (rawPhoto.length > 500 || !SAFE_PHOTO_URL_RE.test(rawPhoto))) {
      return {
        success: false,
        status: 400,
        code: "VALIDATION_ERROR",
        error: "গ্রহণকারীর ছবির লিংক নিরাপদ নয়।",
      };
    }

    isAuthorized = isAuthorizedPickupPerson(authorizedList, {
      name: rawName,
      relation: rawRelation,
      phone: rawPhone,
    });

    // If a restricted teacher submitted a masked phone copied from their read-only view
    // and the pickup matched the authorized list by name+relation, hydrate canonical phone
    // from the stored authorized pickup entry so idempotency and records stay intact.
    let canonicalPhone = rawPhone;
    let canonicalPhoto = rawPhoto || undefined;
    if (isAuthorized && isMaskedValue(rawPhone)) {
      const matched = authorizedList.find(
        (e) =>
          String(e?.name || "").trim().toLowerCase() === rawName.toLowerCase() &&
          (!rawRelation ||
            !e?.relation ||
            String(e.relation).trim().toLowerCase() === rawRelation.toLowerCase()),
      );
      if (matched?.phone) {
        canonicalPhone = String(matched.phone).trim();
        if (!canonicalPhoto && matched.photoUrl) {
          canonicalPhoto = String(matched.photoUrl).trim();
        }
      }
    }

    resolvedPickup = {
      name: rawName,
      relation: rawRelation,
      phone: canonicalPhone,
      ...(canonicalPhoto ? { photoUrl: canonicalPhoto } : {}),
    };
  }

  if (
    params.override?.reason !== undefined &&
    params.override?.reason !== null &&
    typeof params.override.reason !== "string"
  ) {
    return {
      success: false,
      status: 400,
      code: "VALIDATION_ERROR",
      error: "ওভাররাইডের কারণ টেক্সট ফরম্যাটে হতে হবে।",
    };
  }
  const overrideReason =
    typeof params.override?.reason === "string" ? params.override.reason.trim().slice(0, 300) : "";
  const isExplicitOverride = Boolean(params.override?.allowUnauthorized && overrideReason);

  if (!isAuthorized) {
    if (!isExplicitOverride) {
      return {
        success: false,
        status: 403,
        code: "UNAUTHORIZED_PICKUP",
        error:
          "এই গ্রহণকারী শিক্ষার্থীর অনুমোদিত পিক-আপ তালিকায় নেই। অনুমোদিত তালিকায় যুক্ত করুন অথবা কারণসহ ওভাররাইড দিন।",
      };
    }

    const overrideCheck = await params.verifyOverrideAuth();
    if (!overrideCheck.allowed) {
      return {
        success: false,
        status: 403,
        code: overrideCheck.errorCode,
        error: overrideCheck.error,
        ...(overrideCheck.stepUpRequired
          ? {
              stepUpRequired: true,
              errorCode: overrideCheck.errorCode,
              actionScope: overrideCheck.actionScope,
            }
          : {}),
      };
    }
  }

  const today = toDhakaDateString();
  const existingPasses: StudentGatePassRecord[] = Array.isArray((meta as any).gate_passes)
    ? (meta as any).gate_passes
    : [];
  const existingWaiting = findActiveGatePass(existingPasses, {
    studentId: cleanStudentId,
    date: today,
    pickupPhone: resolvedPickup.phone,
  });
  if (existingWaiting) {
    return { success: true, data: existingWaiting, idempotent: true };
  }

  const passCode = allocateUniqueDailyGatePassCode(existingPasses, today);
  if (!passCode) {
    return {
      success: false,
      status: 503,
      code: "CODE_EXHAUSTED",
      error: "আজকের জন্য নতুন ইউনিক গেট পাস কোড তৈরি করা যায়নি।",
    };
  }

  const cleanNotes = params.notes ? String(params.notes).trim().slice(0, 400) : undefined;
  const combinedNotes = isExplicitOverride
    ? [cleanNotes, `[ওভাররাইড: ${overrideReason}]`].filter(Boolean).join(" ")
    : cleanNotes;

  const studentName =
    studentCheck.studentName ||
    String(params.fallbackStudentMeta?.studentName || "").trim() ||
    "শিক্ষার্থী";
  const studentRoll =
    studentCheck.studentRoll ??
    (params.fallbackStudentMeta?.studentRoll
      ? String(params.fallbackStudentMeta.studentRoll).trim()
      : undefined);
  const className =
    studentCheck.className ||
    String(params.fallbackStudentMeta?.className || "").trim() ||
    "";

  const newPass: StudentGatePassRecord = {
    id: `pass-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    studentId: cleanStudentId,
    studentName,
    ...(studentRoll ? { studentRoll } : {}),
    className,
    date: today,
    passCode,
    pickupPersonName: resolvedPickup.name,
    pickupPersonRelation: resolvedPickup.relation,
    pickupPersonPhone: resolvedPickup.phone,
    ...(resolvedPickup.photoUrl ? { pickupPersonPhoto: resolvedPickup.photoUrl } : {}),
    status: "WAITING",
    ...(combinedNotes ? { notes: combinedNotes } : {}),
  };

  (meta as any).gate_passes = pruneExpiredGatePasses([newPass, ...existingPasses], today);
  const saved = await saveMadrasaMetadata(params.madrasaId, meta);
  if (!saved) {
    return {
      success: false,
      status: 500,
      code: "SAVE_FAILED",
      error: "গেট পাস সংরক্ষণ করা যায়নি।",
    };
  }

  if (isExplicitOverride) {
    await logAuditEvent({
      madrasaId: params.madrasaId,
      actorId: params.actor.userId || null,
      actorEmail: params.actor.email || null,
      actorName: params.actor.name || null,
      actorRole: params.actor.role || null,
      module: "attendance",
      action: "GATE_PASS_PICKUP_OVERRIDE",
      entityType: "gate_pass",
      entityId: newPass.id,
      entityLabel: `${studentName} (${passCode})`,
      summary: `অনুমোদিত তালিকার বাইরের গ্রহণকারী "${resolvedPickup.name}"-এর জন্য ওভাররাইড গেট পাস তৈরি (কারণ: ${overrideReason})`,
      newValue: {
        studentId: cleanStudentId,
        passCode,
        pickupPersonName: resolvedPickup.name,
        pickupPersonRelation: resolvedPickup.relation,
        pickupPersonPhone: maskPhoneNumber(resolvedPickup.phone),
        overrideReason,
      },
      severity: "WARNING",
    }).catch(() => {});
  }

  return { success: true, data: newPass, idempotent: false };
}

export async function executeGatePassCheckoutCore(params: {
  madrasaId: string;
  passCode: string;
  teacherName: string;
  actorId?: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  restrictedTeacherClassIds?: Set<string> | null;
  db?: any;
}): Promise<
  | { success: true; pass: StudentGatePassRecord }
  | {
      success: false;
      status: 400 | 403 | 404 | 409 | 429 | 500;
      code:
        | "CHECKOUT_LOCKED"
        | "NOT_FOUND"
        | "ALREADY_USED"
        | "EXPIRED"
        | "AMBIGUOUS_CODE"
        | "CLASS_SCOPE_DENIED"
        | "SAVE_FAILED";
      error: string;
      retryAfterSec?: number;
    }
> {
  const {
    madrasaId,
    passCode,
    teacherName,
    actorId,
    actorEmail,
    actorRole,
    restrictedTeacherClassIds,
    db,
  } = params;
  const rateKey = `${madrasaId}:${actorId || "anon"}`;

  const lockState = checkGatePassCheckoutLockout(rateKey);
  if (lockState.locked) {
    return {
      success: false,
      status: 429,
      code: "CHECKOUT_LOCKED",
      retryAfterSec: lockState.retryAfterSec,
      error: `অতিরিক্ত ভুল গেট-পাস কোড চেষ্টার কারণে সাময়িকভাবে লক করা হয়েছে। ${Math.ceil(lockState.retryAfterSec / 60)} মিনিট পর আবার চেষ্টা করুন।`,
    };
  }

  const normalizedPassCode = normalizeGatePassCodeInput(passCode);
  const meta = await getMadrasaMetadata(madrasaId);
  const passes: StudentGatePassRecord[] = Array.isArray((meta as any)?.gate_passes)
    ? [...(meta as any).gate_passes]
    : [];

  const today = toDhakaDateString();
  const resolution = resolveGatePassForCheckout(passes, normalizedPassCode, today);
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

    const statusByRes: Record<
      Exclude<typeof resolution.status, "matched">,
      { status: 400 | 404 | 409; code: "NOT_FOUND" | "ALREADY_USED" | "EXPIRED" | "AMBIGUOUS_CODE" }
    > = {
      not_found: { status: 404, code: "NOT_FOUND" },
      already_used: { status: 409, code: "ALREADY_USED" },
      expired: { status: 400, code: "EXPIRED" },
      ambiguous: { status: 409, code: "AMBIGUOUS_CODE" },
    };
    const mapped = statusByRes[resolution.status];
    return {
      success: false,
      status: mapped.status,
      code: mapped.code,
      error: resolution.error,
    };
  }

  // Class-scope enforcement for restricted teachers without gate-duty tier
  if (restrictedTeacherClassIds) {
    const studentCheck = await verifyStudentInTenantWithProfile(
      madrasaId,
      resolution.pass.studentId,
      db,
    );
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
          metadata: { failedCount: failState.failedCount, retryAfterSec: failState.retryAfterSec },
          severity: "WARNING",
        }).catch(() => {});
      }
      return {
        success: false,
        status: 403,
        code: "CLASS_SCOPE_DENIED",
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
    return {
      success: false,
      status: 500,
      code: "SAVE_FAILED",
      error: "গেট পাস চেক-আউট সংরক্ষণ করা যায়নি।",
    };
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

  // Best-effort guardian notification via orchestrator (never fails or rolls back checkout)
  try {
    let guardianPhone: string | null = null;
    if (pass.studentId) {
      const admin = db || (await createAdminClient());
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
}
