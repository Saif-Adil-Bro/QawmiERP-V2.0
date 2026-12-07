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

  const [classes, teachers, bundle, hifzScope, editPerm] = await Promise.all([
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
        .select("id,first_name,last_name")
        .eq("madrasa_id", scope.tenant),
    ),
    readHifz(scope.db, scope.tenant, scope.roster, scope.legacy),
    getModuleClassScope(scope.tenant, "hifz").catch(() => null),
    requirePermission({
      userId: scope.actor,
      madrasaId: scope.tenant,
      permissions: ["settings.edit", "settings.manage", "academic.manage"],
      roles: ["super_admin", "admin", "muhtamim"],
      denyRoles: ["parent", "student", "guardian"],
    }).catch(() => ({ allowed: false })),
  ]);

  const inScopeClasses = filterClassesByModuleScope(classes, hifzScope);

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
        allClasses={classes}
        initialScopeClassIds={hifzScope}
        canEditScope={Boolean(editPerm?.allowed)}
      />
    </>
  );
}
