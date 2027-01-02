import {parseRoutineItem} from "@/lib/routine-helper";
import { SessionUnavailableError } from "../current-app-session";
import {
  canViewUnmaskedField,
  maskStudentSensitiveFields,
} from "../pii-masking";
import {
  normalizeBengaliTeacherName,
  resolveTeacherIdentity,
  teacherDisplay,
} from "../teacher-identity";
import { cache } from "react";
import { getWebAppSession, createAdminClient } from "@/lib/supabase/server";
import {
  loadServerPermissions,
  type ServerPermissionContext,
} from "@/lib/permissions-server";
import { getMadrasaMetadata, hydrateStudentWithMetadata } from "@/lib/sessions";
import { checkMadrasaPlatformAccess } from "@/lib/platform-admin-server";
import { getEffectiveSubscriptionForMadrasa } from "@/lib/subscription-server";
import { linkedIds, selected, studentRoles, teacherRoles } from "./rules";
import { rows, routines } from "./queries";
import { routineTeacherName } from "./snapshot-contract";
import { logAuditEvent } from "@/lib/audit-log";

const STUDENT_PORTAL_EXCLUDED_FIELDS = [
  "nid_or_birth_cert",
  "birth_certificate_no",
  "nid_number",
  "national_id",
  "medical_notes",
  "emergency_medical_notes",
  "remarks",
  "staff_remarks",
  "admin_notes",
  "internal_notes",
  "fee_discount_reason",
  "discount_approval_note",
  "audit_log",
  "portal_password",
  "raw_password",
  "default_password",
  "password_hash",
] as const;

export function studentFullName(s: Record<string, any>): string {
  return (
    String(s?.full_name || "").trim() ||
    [s?.first_name, s?.last_name].filter(Boolean).join(" ").trim()
  );
}

export function sanitizeStudentPortalChild<T extends Record<string, any>>(
  student: T,
): T {
  if (!student || typeof student !== "object") return student;
  const clone: Record<string, any> = { ...student };
  for (const key of STUDENT_PORTAL_EXCLUDED_FIELDS) {
    delete clone[key];
  }
  // Mobile contract aliases: clients read full_name / student_id_code,
  // the row itself carries first/last name + student_id_formatted.
  clone.full_name = studentFullName(clone);
  clone.student_id_code =
    clone.student_id_formatted ?? clone.student_id_code ?? clone.student_id ?? null;
  return clone as T;
}

export function projectStudentPortalSibling(s: Record<string, any>) {
  const resolvedClassName =
    (Array.isArray(s?.classes) ? s.classes[0]?.name : s?.classes?.name) ||
    s?.class_name ||
    "";
  return {
    id: s.id,
    madrasa_id: s.madrasa_id,
    first_name: s.first_name ?? null,
    last_name: s.last_name ?? null,
    full_name: studentFullName(s),
    roll_number: s.roll_number ?? null,
    student_id_formatted: s.student_id_formatted ?? s.student_id ?? null,
    student_id_code:
      s.student_id_formatted ?? s.student_id_code ?? s.student_id ?? null,
    class_id: s.class_id ?? null,
    class_name: resolvedClassName,
    classes: s.classes
      ? {
          id: s.classes.id ?? s.class_id ?? null,
          name: s.classes.name ?? resolvedClassName,
        }
      : { id: s.class_id ?? null, name: resolvedClassName },
    photo_url: s.photo_url ?? null,
  };
}

export type Identity = {
  db: any;
  user: any;
  userRow: any;
  tenant: string;
  perms: ServerPermissionContext;
};
export function hasRole(identity: Identity, roles: string[]) {
  return [
    identity.userRow.role,
    identity.perms.profile.primaryRole,
    ...identity.perms.roles,
  ].some((r) => roles.includes(String(r).toLowerCase()));
}
const resolveWebIdentity = cache(async (): Promise<Identity | null> => {
  const verified = await getWebAppSession();
  if (!verified) return null;
  const { user, session } = verified;
  const db = await createAdminClient();
  const sessionTenant = session.madrasa_id;
  const [userRes, prefetchedPerms, prefetchedAccess, prefetchedSubEff] = await Promise.all([
    db
      .from("users")
      .select("*")
      .eq("id", user.id)
      .eq("madrasa_id", sessionTenant)
      .maybeSingle(),
    sessionTenant
      ? loadServerPermissions(user.id, sessionTenant)
      : Promise.resolve(null),
    sessionTenant
      ? checkMadrasaPlatformAccess(sessionTenant)
      : Promise.resolve(null),
    sessionTenant
      ? getEffectiveSubscriptionForMadrasa(sessionTenant).catch(() => null)
      : Promise.resolve(null),
  ]);
  const { data: userRow, error } = userRes;
  if (error) throw new SessionUnavailableError();
  const tenant = userRow?.madrasa_id;
  const perms =
    tenant && tenant === sessionTenant
      ? prefetchedPerms
      : tenant
        ? await loadServerPermissions(user.id, tenant)
        : null;
  if (tenant && !perms) throw new SessionUnavailableError();
  if (!perms || perms.status !== "ACTIVE") return null;
  if (userRow?.is_platform_admin !== true && tenant) {
    const access =
      tenant === sessionTenant && prefetchedAccess
        ? prefetchedAccess
        : await checkMadrasaPlatformAccess(tenant);
    if (!access.allowed) return null;

    // Batch 29B: `read_only` keeps web sessions active so users can view/print;
    // ONLY `blocked` (billing-suspended or expiry_behavior='blocked') terminates access.
    try {
      const subEff =
        tenant === sessionTenant && prefetchedSubEff
          ? prefetchedSubEff
          : await getEffectiveSubscriptionForMadrasa(tenant);
      if (subEff.access === "blocked") return null;
    } catch {
      // Fail-open: never terminate an active session on transient subscription error
    }
  }
  return { db, user, userRow, tenant, perms };
});
// Snapshots distinguish a temporary lookup failure from revocation: do not clear
// an owner's last good offline copy on a 5xx. Other callers simply get no identity.
export async function webIdentity(
  reportUnavailable = false,
): Promise<Identity | null> {
  try {
    return await resolveWebIdentity();
  } catch (error) {
    if (reportUnavailable) throw error;
    return null;
  }
}
export async function linkedStudents(i: Identity, requested?: string | null) {
  // Trust only server-owned links (users.student_id, security profile linkedStudentIds,
  // or verified email-identifier lookup with unique single match within this tenant).
  // Never trust user-editable auth user_metadata.student_id or mutate DB on read path.
  let ids = hasRole(i, studentRoles)
    ? linkedIds(i.userRow, i.perms.profile)
    : [];
  if (!ids.length && hasRole(i, studentRoles)) {
    try {
      const verifiedEmail = i.user?.email_confirmed_at
        ? String(i.userRow?.email || i.user?.email || "").trim()
        : "";
      if (verifiedEmail) {
        const { findStudentByIdentifier } = await import("@/lib/student-auth");
        const resolved = await findStudentByIdentifier(verifiedEmail, {
          subdomainMadrasaId: i.tenant,
          isTenantSubdomain: true,
          requireUniqueMatch: true,
        });
        if (resolved?.student?.id && resolved.madrasaId === i.tenant) {
          ids = [resolved.student.id];
          await Promise.resolve(
            logAuditEvent({
              madrasaId: i.tenant,
              actorId: i.user?.id || null,
              actorEmail: verifiedEmail,
              module: "portal",
              action: "PORTAL_EMAIL_FALLBACK_LINK_USED",
              entityType: "student",
              entityId: resolved.student.id,
              summary: "ভেরিফায়েড ইমেইলের একক মিলের মাধ্যমে পোর্টাল শিক্ষার্থী নির্ধারিত হয়েছে",
            }),
          ).catch(() => {});
        }
      }
    } catch {
      // non-fatal fallback
    }
  }
  const hasOwnStudentLinks = ids.length > 0;
  let isAdminPreview = false;
  if (!ids.length && hasRole(i, ["super_admin", "admin", "muhtamim"])) {
    isAdminPreview = true;
    const previewRows = await rows(() =>
      i.db
        .from("students")
        .select("id")
        .eq("madrasa_id", i.tenant)
        .order("roll_number")
        .limit(25),
    );
    ids = previewRows.map((r: any) => r.id).filter(Boolean);
  }
  const meta = await getMadrasaMetadata(i.tenant, true);
  const { getDisplayMadrasaPrefixById, getMadrasaShowStudentIdPrefixById } = await import("@/lib/madrasa-prefix-server");
  const { getStudentIdNumber } = await import("@/lib/student-utils");
  const [prefix, showPrefix, allTenantStudents, rawLinkedStudents] = await Promise.all([
    getDisplayMadrasaPrefixById(i.tenant, meta, i.db),
    getMadrasaShowStudentIdPrefixById(i.tenant, meta, i.db),
    ids.length
      ? rows(() =>
          i.db
            .from("students")
            .select("id, created_at")
            .eq("madrasa_id", i.tenant)
            .order("created_at", { ascending: true }),
        )
      : Promise.resolve([]),
    ids.length
      ? rows(() =>
          i.db
            .from("students")
            .select("*, classes(*)")
            .eq("madrasa_id", i.tenant)
            .in("id", ids)
            .order("roll_number"),
        )
      : Promise.resolve([]),
  ]);
  const sanitizedFullStudents = !ids.length
    ? []
    : rawLinkedStudents
        .map((s) => hydrateStudentWithMetadata(s, meta))
        .map((s) => {
          const computedId = getStudentIdNumber(
            s,
            allTenantStudents.length ? allTenantStudents : [s],
            prefix,
            { showPrefix },
          );
          return sanitizeStudentPortalChild({
            ...s,
            show_student_id_prefix: showPrefix,
            madrasa_prefix: prefix,
            prefix,
            student_id: computedId,
            student_id_formatted: computedId,
          });
        });
  const child = selected(sanitizedFullStudents, requested);
  const students = sanitizedFullStudents.map((s) =>
    child && s.id === child.id ? s : projectStudentPortalSibling(s),
  );
  return {
    students,
    child,
    meta,
    madrasaPrefix: prefix,
    showStudentIdPrefix: showPrefix,
    isAdminPreview: isAdminPreview && !hasOwnStudentLinks,
  };
}

// Authenticated identity and administrator-maintained links only. A name, partial phone, or
// user_editable_metadata value is not a teacher assignment. Validate class IDs against the tenant.
export async function teacherScope(
  i: Identity,
  staffId?: string,
  profile = false,
) {
  const { tenant, db } = i;
  const meta = await getMadrasaMetadata(tenant, true);
  const [teachers, tenantUsers] = await Promise.all([
    rows(() => db.from("teachers").select("*").eq("madrasa_id", tenant)),
    staffId ? rows(() =>
      db
        .from("users")
        .select("id,email,full_name,teacher_id")
        .eq("madrasa_id", tenant),
    ) : [],
  ]);
  const staffMembers = Array.isArray(meta.staff_members) ? meta.staff_members.filter((s:any)=>!s.madrasa_id || s.madrasa_id===tenant) : [];
  let { teacher, staff, keys } = resolveTeacherIdentity(
    teachers,
    staffMembers,
    staffId
      ? { linkedId: staffId }
      : {
          linkedId: i.userRow.teacher_id,
          authUserId: i.user.id,
          verifiedEmail: i.user.email_confirmed_at ? i.user.email : null,
        },
  );

  // Administrative directory ids may refer to a staff record, its previous id,
  // a tenant user, or the SQL teacher. Only trust server-owned rows for aliases;
  // display hints from the browser must not grant another teacher's timetable.
  const matchedUserNames: string[] = [];
  const targetKeys = new Set(keys);
  if (staffId) {
    const email = String(staff?.contact?.email || teacher?.email || "").trim().toLowerCase();
    const authId = teacher?.auth_user_id || staff?.auth_user_id;
    const users = tenantUsers.filter(u => u.id === staffId || u.id === authId || targetKeys.has(u.teacher_id) ||
      (!authId && email && String(u.email || "").toLowerCase() === email));
    for (const u of users) {
      if (authId && u.id !== authId) continue;
      targetKeys.add(u.id);
      if (!u.teacher_id) continue;
      const linked = resolveTeacherIdentity(teachers, staffMembers, {linkedId:u.teacher_id});
      if (linked.teacher?.auth_user_id && linked.teacher.auth_user_id !== u.id) continue;
      for (const id of linked.keys) targetKeys.add(id);
      teacher ??= linked.teacher;
      staff ??= linked.staff;
      if (u.full_name) matchedUserNames.push(u.full_name);
    }
  }
  keys = [...targetKeys];
  // Never pass a metadata alias to a UUID column. The directory/assignment
  // source of truth is membership in this tenant's SQL teachers, not ID syntax.
  const teacherUuidKeys = teachers.filter(t=>targetKeys.has(t.id)).map(t=>t.id);
  // Legacy split identity: class-teacher/subject assignments were sometimes
  // written with the verified staff record's UUID instead of the SQL teacher
  // UUID (same person, two ids). Keys here only come from a staff/teacher
  // record already matched by linked id, auth id, or verified email — never
  // by name — so also look assignments up by those UUID-shaped keys.
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const assignmentKeys = [...new Set(keys.filter((k) => uuidRe.test(k)))];
  // Hardened tenant isolation: require strict tenant match on classes/teacher_subjects without global null fallback.
  const [allClasses, rawAssignments, direct] = await Promise.all([
    rows(() => db.from("classes").select("*").eq("madrasa_id", tenant).order("name")),
    assignmentKeys.length > 0
      ? rows(() =>
          db
            .from("teacher_subjects")
            .select("*, subjects(id,name,code), classes(id,name)")
            .eq("madrasa_id", tenant)
            .in("teacher_id", assignmentKeys),
        )
      : [],
    !profile && assignmentKeys.length > 0
      ? rows(() =>
          db
            .from("routines")
            .select("id,class_id")
            .eq("madrasa_id", tenant)
            .in("teacher_id", assignmentKeys),
        )
      : [],
  ]);

  // Hydrate missing class/subject joins on teacher_subjects and deduplicate by class+subject
  const classLookup = new Map(allClasses.map((c: any) => [String(c.id), c]));
  let subjectLookup = new Map<string, any>();
  const missingSubjectIds = Array.from(
    new Set(
      rawAssignments
        .filter((a: any) => !a.subjects?.name && a.subject_id)
        .map((a: any) => String(a.subject_id)),
    ),
  );
  if (missingSubjectIds.length > 0) {
    try {
      const { data: subRows } = await db
        .from("subjects")
        .select("id, name, code")
        .eq("madrasa_id", tenant)
        .in("id", missingSubjectIds);
      subjectLookup = new Map(
        (subRows || []).map((s: any) => [String(s.id), s]),
      );
    } catch {
      // non-fatal hydration fallback
    }
  }

  const seenAssignmentPairs = new Set<string>();
  const assignments = rawAssignments
    .filter(a=>classLookup.has(String(a.class_id)))
    .map((a: any) => {
      const cls =
        (Array.isArray(a.classes) ? a.classes[0] : a.classes) ||
        classLookup.get(String(a.class_id)) ||
        null;
      const sub =
        (Array.isArray(a.subjects) ? a.subjects[0] : a.subjects) ||
        subjectLookup.get(String(a.subject_id)) ||
        null;
      return {
        ...a,
        classes: cls,
        subjects: sub,
      };
    })
    .filter((a: any) => {
      const pairKey = `${a.class_id || ""}:${a.subject_id || ""}`;
      if (seenAssignmentPairs.has(pairKey)) return false;
      seenAssignmentPairs.add(pairKey);
      return true;
    });

  const display = teacherDisplay(teacher, staff, staffId ? "" : i.userRow.full_name);
  const targetNames = new Set(
    [
      display.name,
      staff?.personal?.full_name_bn,
      [staff?.personal?.first_name, staff?.personal?.last_name]
        .filter(Boolean)
        .join(" "),
      [teacher?.first_name, teacher?.last_name].filter(Boolean).join(" "),
      ...matchedUserNames,
      !staffId ? i.userRow?.full_name : "",
    ]
      .flatMap((n) => {
        if (typeof n !== "string" || !n.trim()) return [];
        const trimmed = n.trim();
        const normalized = normalizeBengaliTeacherName(trimmed);
        return normalized ? [trimmed, normalized] : [trimmed];
      })
      .filter(Boolean),
  );
  const inCharge = allClasses.filter((c) => {
    const byKey = [
      c.class_teacher_id,
      c.in_charge_teacher_id,
      meta.class_teachers?.[c.id]?.teacher_id,
    ].some((v) => v && keys.includes(v));
    if (byKey) return true;
    // A stored id wins over a namesake. Name-only links are historical display
    // metadata, usable only in a permission-checked staff preview.
    if (!staffId || meta.class_teachers?.[c.id]?.teacher_id || c.class_teacher_id || c.in_charge_teacher_id) return false;
    const assignedName = String(
      meta.class_teachers?.[c.id]?.teacher_name || "",
    ).trim();
    const assignedNorm = normalizeBengaliTeacherName(assignedName);
    return Boolean(
      (assignedName && targetNames.has(assignedName)) ||
        (assignedNorm && targetNames.has(assignedNorm)),
    );
  });
  const isAdminPreview =
    !staffId && hasRole(i, ["super_admin", "admin", "muhtamim"]);
  const classIds = new Set([
    ...(!staffId ? i.perms.profile.assignedClassIds || [] : []),
    ...inCharge.map((c) => c.id),
    ...assignments.map((a) => a.class_id),
    ...direct.map((r) => r.class_id),
  ]);
  const classes =
    classIds.size > 0
      ? allClasses.filter((c) => classIds.has(c.id))
      : isAdminPreview
        ? allClasses
        : [];
  return {
    teacher,
    staff,
    display,
    meta,
    classes,
    assignments,
    inCharge,
    keys,
    teacherUuidKeys,
    assignmentKeys,
    isAdminPreview: isAdminPreview && classIds.size === 0,
  };
}
const cachedTeacherScope = cache(async () => {
  const i = await webIdentity();
  if (!i) return null;
  return { i, scope: await teacherScope(i) };
});
export const webTeacher = async (allowAdmin = false) => {
  const i = await webIdentity();
  if (!i) return null;
  if (
    !hasRole(i, teacherRoles) &&
    !(allowAdmin && hasRole(i, ["super_admin", "admin", "muhtamim"]))
  ) {
    return null;
  }
  return cachedTeacherScope();
};
export type TeacherScope = Awaited<ReturnType<typeof teacherScope>>;
export async function teacherSchedule(i: Identity, s: TeacherScope, profile = false) {
  // A class/subject assignment grants roster access, not every slot on its timetable.
  // assignmentKeys also covers legacy staff-UUID assignment rows (see teacherScope).
  const teacherUuidKeys = s.assignmentKeys?.length ? s.assignmentKeys : s.teacherUuidKeys;
  let routineUnavailable = false;
  const visible =
    profile && teacherUuidKeys.length ? await rows(()=>i.db.from("routines").select("*, classes(id,name), subjects(id,name), teachers(id,first_name,last_name,madrasa_id)").eq("madrasa_id",i.tenant).in("teacher_id",teacherUuidKeys).order("start_time"))
        .then(rs=>rs.map(r=>{const teacherName=routineTeacherName(r,i.tenant);return {...parseRoutineItem(r),teacher_name:teacherName,display_subtitle:teacherName??"",class_name:r.classes?.name,subject_name:r.subjects?.name};}))
        .catch(()=>{routineUnavailable=true;return [];}) : teacherUuidKeys.length > 0 && s.classes.length > 0
      ? await routines(
          i.db,
          i.tenant,
          s.classes.map((c) => c.id),
          teacherUuidKeys,
        )
      : [];
  return {
    teacherId: s.teacher?.id || s.staff?.id || "",
    isTeachingStaff: !!(s.classes.length || s.teacher || s.staff),
    assignedSubjects: s.assignments.map((a) => ({
      ...a,
      class_name: a.classes?.name || "নির্ধারিত জামাত",
      subject_name: a.subjects?.name || "নির্ধারিত কিতাব",
      subject_code: a.subjects?.code || null,
    })),
    inChargeClasses: s.inCharge.map((c) => ({
      class_id: c.id,
      class_name: c.name,
    })),
    routines: visible, routineUnavailable,
  };
}
export async function teacherStudents(
  i: Identity,
  scope: TeacherScope,
  classIds = scope.classes.map((c) => c.id),
) {
  const ids = classIds.filter((id) => scope.classes.some((c) => c.id === id));
  if (!ids.length) return [];
  const { buildStudentIdContext, getStudentIdNumber } = await import("@/lib/student-utils");
  const { getDisplayMadrasaPrefixById, getMadrasaShowStudentIdPrefixById } = await import("@/lib/madrasa-prefix-server");
  const { isAdminBranchRole } = await import("@/lib/branches");
  const [allTenantStudents, prefix, showPrefix, rawClassStudents] = await Promise.all([
    rows(() =>
      i.db
        .from("students")
        .select("id, created_at")
        .eq("madrasa_id", i.tenant)
        .order("created_at", { ascending: true }),
    ),
    getDisplayMadrasaPrefixById(i.tenant, scope.meta, i.db),
    getMadrasaShowStudentIdPrefixById(i.tenant, scope.meta, i.db),
    rows(() =>
      i.db
        .from("students")
        .select("*, classes(*)")
        .eq("madrasa_id", i.tenant)
        .in("class_id", ids)
        .order("roll_number"),
    ),
  ]);
  const classMap = new Map<string, string>(
    scope.classes.map((c: any) => [String(c.id), String(c.name || "")])
  );
  const isAdmin = isAdminBranchRole([
    i.userRow?.role,
    i.perms.profile.primaryRole,
    ...i.perms.roles,
  ]);
  const lockedTeacherBranchId =
    !isAdmin && !i.userRow?.multi_branch_access && i.userRow?.branch_id
      ? String(i.userRow.branch_id).trim()
      : null;

  const admissionByStudentId = new Map<string, any>();
  for (const a of (scope.meta as any)?.admissions || []) {
    if (a?.confirmed_student_id && !admissionByStudentId.has(a.confirmed_student_id)) {
      admissionByStudentId.set(a.confirmed_student_id, a);
    }
  }
  const tenantIdCtx = allTenantStudents.length
    ? buildStudentIdContext(allTenantStudents, prefix, { showPrefix })
    : undefined;

  return rawClassStudents
    .map((s) => hydrateStudentWithMetadata(s, scope.meta, admissionByStudentId))
    .filter((s) => ["ACTIVE", "IRREGULAR"].includes(s.student_status))
    .filter((s) => {
      if (!lockedTeacherBranchId) return true;
      return !s.branch_id || String(s.branch_id) === lockedTeacherBranchId;
    })
    .map((s) => {
      // School directory fields only. Do not serialize financial, medical or ID-document metadata to Teacher clients.
      const computedId = getStudentIdNumber(
        s,
        allTenantStudents.length ? allTenantStudents : [s],
        prefix,
        { showPrefix, ...(tenantIdCtx ? { precomputed: tenantIdCtx } : {}) },
      );
      const resolvedClassName =
        (Array.isArray(s.classes) ? s.classes[0]?.name : s.classes?.name) ||
        s.class_name ||
        (s.class_id ? classMap.get(String(s.class_id)) : "") ||
        "নির্ধারিত জামাত";
      const {
        id,
        madrasa_id,
        branch_id,
        first_name,
        last_name,
        class_id,
        classes,
        section,
        roll_number,
        student_status,
        photo_url,
        guardian_name,
        father_name,
        guardian_relation,
        parent_phone,
        blood_group,
      } = s;
      return maskStudentSensitiveFields(
        {
          id,
          madrasa_id,
          branch_id: branch_id ?? null,
          first_name,
          last_name,
          full_name: [first_name, last_name].filter(Boolean).join(" ").trim(),
          class_id,
          class_name: resolvedClassName,
          classes: classes || { id: class_id, name: resolvedClassName },
          section,
          roll_number,
          student_id: computedId,
          student_id_formatted: computedId,
          student_id_code: computedId,
          student_status,
          photo_url,
          guardian_name,
          father_name,
          guardian_relation,
          parent_phone,
          blood_group,
        },
        canViewUnmaskedField(i.perms.summary, "students", "phone"),
      );
    });
}
