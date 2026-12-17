import { webScope } from "@/lib/hifz/access";
import { readHifz, summarizeHifz } from "@/lib/hifz/read";
import { pickDefaultHifzClassId } from "@/lib/hifz-utils";
import { rows } from "@/lib/portal/queries";
import { validDate } from "@/lib/portal/rules";
import { toDhakaDateString } from "@/lib/date-utils";
import {
  filterClassesByModuleScope,
  getModuleClassScope,
} from "@/lib/module-scope";
import { requirePermission } from "@/lib/permissions-server";
import { getMadrasaMetadata } from "@/lib/sessions";
import AdminHifzWorkspaceClient from "./AdminHifzWorkspaceClient";
import ModuleIntro from "@/components/common/ModuleIntro";

export const dynamic = "force-dynamic";

export default async function HifzPage({
  searchParams,
}: {
  searchParams?: Promise<{ class_id?: string; date?: string }>;
}) {
  const params = searchParams ? (await searchParams) || {} : {};
  const scope = await webScope();

  let hifzScope: string[] | null = [];
  try {
    hifzScope = await getModuleClassScope(scope.tenant, "hifz", true);
  } catch {
    hifzScope = [];
  }

  const [classes, allTeachers, teacherSubjects, classRoutines, meta, bundle, editPerm] = await Promise.all([
    rows(() =>
      scope.db
        .from("classes")
        .select("id,name")
        .eq("madrasa_id", scope.tenant)
        .order("name"),
    ),
    rows(() =>
      scope.db
        .from("teachers")
        .select("id,first_name,last_name,designation")
        .eq("madrasa_id", scope.tenant),
    ),
    rows(() =>
      scope.db
        .from("teacher_subjects")
        .select("teacher_id,class_id")
        .eq("madrasa_id", scope.tenant),
    ),
    rows(() =>
      scope.db
        .from("routines")
        .select("teacher_id,class_id")
        .eq("madrasa_id", scope.tenant),
    ),
    getMadrasaMetadata(scope.tenant).catch(() => ({} as Record<string, any>)),
    readHifz(scope.db, scope.tenant, scope.roster, scope.legacy),
    requirePermission({
      userId: scope.actor,
      madrasaId: scope.tenant,
      permissions: ["settings.edit", "settings.manage", "academic.manage"],
      roles: ["super_admin", "admin", "muhtamim"],
      denyRoles: ["parent", "student", "guardian", "guardian_student"],
    }).catch(() => ({ allowed: false })),
  ]);

  const inScopeClasses = filterClassesByModuleScope(classes, hifzScope);
  const inScopeClassIds = new Set(inScopeClasses.map((c: any) => String(c.id)));
  const assignedTeacherIds = new Set<string>();
  if (scope.teacherId) assignedTeacherIds.add(String(scope.teacherId));

  // Read class-teacher assignments fail-soft from madrasa metadata `class_teachers` map
  const classTeachersMap: Record<string, any> =
    meta && typeof (meta as any).class_teachers === "object" && (meta as any).class_teachers !== null
      ? (meta as any).class_teachers
      : {};
  const staffMembers: any[] = Array.isArray((meta as any)?.staff_members)
    ? (meta as any).staff_members
    : [];
  const staffLegacyMap = new Map<string, string>();
  for (const s of staffMembers) {
    if (s?.id && s?.legacy_id) {
      staffLegacyMap.set(String(s.id), String(s.legacy_id));
    }
  }
  for (const c of inScopeClasses as any[]) {
    const entry = classTeachersMap[String(c.id)];
    const assignedId =
      typeof entry === "string"
        ? entry.trim()
        : String(entry?.teacher_id || "").trim();
    if (assignedId) {
      assignedTeacherIds.add(assignedId);
      const legacyId = staffLegacyMap.get(assignedId);
      if (legacyId) assignedTeacherIds.add(legacyId);
    }
  }

  for (const ts of teacherSubjects as any[]) {
    if (ts.teacher_id && ts.class_id && inScopeClassIds.has(String(ts.class_id))) {
      assignedTeacherIds.add(String(ts.teacher_id));
    }
  }
  for (const rt of classRoutines as any[]) {
    if (rt.teacher_id && rt.class_id && inScopeClassIds.has(String(rt.class_id))) {
      assignedTeacherIds.add(String(rt.teacher_id));
    }
  }
  const HIFZ_TEACHER_RE = /হিফ[জয]|হেফ[জয]|হাফে[জয]|তাহফি[জয]|hifz|tahfiz|নূরানী|noorani/i;
  const teachers = allTeachers
    .filter(
      (t: any) =>
        assignedTeacherIds.has(String(t.id)) ||
        HIFZ_TEACHER_RE.test(String(t.designation || "")),
    )
    .map((t: any) => ({
      id: t.id,
      first_name: t.first_name,
      last_name: t.last_name,
    }));

  const sortedStudents = [...scope.roster].sort(
    (a: any, b: any) =>
      (parseInt(a.roll_number) || 999999) - (parseInt(b.roll_number) || 999999),
  );

  const currentClassId = pickDefaultHifzClassId(inScopeClasses, params.class_id);
  const currentDate = validDate(params.date) ? params.date! : toDhakaDateString();
  const summary = summarizeHifz(bundle, toDhakaDateString());

  return (
    <>
      <ModuleIntro />
      <AdminHifzWorkspaceClient
        seed={{
          owner: `${scope.tenant}:${scope.actor}:admin`,
          asOf: Date.now(),
          classes: inScopeClasses,
          students: sortedStudents,
          teachers,
          bundle,
        }}
        summary={summary}
        currentClassId={currentClassId}
        currentDate={currentDate}
        allClasses={classes.map((c: any) => ({ id: c.id, name: c.name }))}
        initialScopeClassIds={hifzScope}
        canEditScope={Boolean(editPerm?.allowed)}
      />
    </>
  );
}
