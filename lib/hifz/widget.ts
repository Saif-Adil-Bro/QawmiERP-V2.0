import { type Identity, hasRole } from "../portal/identity";
import { studentRoles, teacherRoles } from "../portal/rules";
import { MODULE_POLICIES } from "../action-authorization";
import { rows } from "../portal/queries";
import { getMadrasaMetadata } from "../sessions";
import { toDhakaDateString } from "../date-utils";
import { emptyProfile, khatamCycles, participantIds } from "../hifz-utils";
import { schemaMissing, storedRows } from "./storage";
import { isHifzStudent, summarizeHifz } from "./read";
import {
  filterStudentsByModuleScope,
  getModuleClassScope,
} from "../module-scope";
import { getEffectiveBlockedModulesForUser } from "../module-access-server";
import { isActionModuleKeyBlocked } from "../module-access";

/** Dashboard already has a verified staff identity. Start independent reads at once;
 * don't fetch per-student reports, lesson notes or teacher joins for a KPI card. */
export async function dashboardHifzSummary(i: Identity) {
  const policy = MODULE_POLICIES.hifzRead;
  const isSuperAdmin = hasRole(i, ["super_admin"]);
  const denied = new Set(i.perms?.summary?.deniedPermissions || []);
  const effectivePerms = i.perms?.summary?.effectivePermissions || [];

  if (
    hasRole(i, [...studentRoles, ...teacherRoles]) ||
    (!isSuperAdmin && denied.has("hifz.view")) ||
    !(
      isSuperAdmin ||
      hasRole(i, policy.roles || []) ||
      policy.permissions?.some((p) => effectivePerms.includes(p) && !denied.has(p))
    )
  ) {
    return null;
  }

  const { db, tenant } = i,
    today = toDhakaDateString();

  // Respect module blocks and fail-closed on module-class-scope errors
  let hifzScope: string[] | null;
  try {
    const [moduleAccess, scope] = await Promise.all([
      getEffectiveBlockedModulesForUser(tenant, i.user.id),
      getModuleClassScope(tenant, "hifz", true),
    ]);
    if (isActionModuleKeyBlocked("hifzRead", moduleAccess.effectiveBlocked)) {
      return null;
    }
    hifzScope = scope;
  } catch {
    return null;
  }

  async function facts() {
    const list: any[] = [];
    let legacy = false;
    for (let n = 0; ; n += 500) {
      const q = legacy
        ? db
            .from("hifz_logs")
            .select("student_id,log_date,notes")
            .eq("madrasa_id", tenant)
            .order("id")
        : db
            .rpc("hifz_log_activity", { p_tenant: tenant, p_date: today })
            .order("student_id");
      const { data, error } = await q.range(n, n + 499);
      if (
        !n &&
        !legacy &&
        (schemaMissing(error) || ["PGRST202", "42883"].includes(error?.code))
      ) {
        legacy = true;
        n = -500;
        continue;
      }
      if (error) throw error;
      list.push(
        ...(legacy
          ? data
          : data.map((r: any) => ({
              student_id: r.student_id,
              log_date: r.entered_today ? today : null,
            }))),
      );
      if (data.length < 500) return { list, legacy };
    }
  }

  const [rawStudents, rawProfiles, rawWeekly, rawSpecial, meta, { list: rawList, legacy }] =
    await Promise.all([
      rows(() =>
        db
          .from("students")
          .select("id,class_id,class_name,classes(id,name)")
          .eq("madrasa_id", tenant),
      ),
      storedRows(db, tenant, "profile"),
      storedRows(
        db,
        tenant,
        "weekly",
        undefined,
        "id,student_id,sabina_date,para_breakdown,status",
      ),
      storedRows(
        db,
        tenant,
        "special",
        undefined,
        "id,title,status,participants",
      ),
      getMadrasaMetadata(tenant, true),
      facts(),
    ]);

  const students = filterStudentsByModuleScope(rawStudents, hifzScope);
  const allowedIds = new Set(students.map((s: any) => s.id));
  const list = rawList.filter((l: any) => allowedIds.has(l.student_id));
  const profiles = rawProfiles.filter((p: any) => allowedIds.has(p.student_id));
  const weekly = rawWeekly.filter((w: any) => allowedIds.has(w.student_id));
  const special = rawSpecial.filter((e: any) => {
    const members = participantIds(e.participants);
    return members.length > 0 && members.every((id) => allowedIds.has(id));
  });

  const enrolled = new Set([
    ...list.map((l) => l.student_id),
    ...weekly.map((w) => w.student_id),
    ...special.flatMap((e) => participantIds(e.participants)),
  ]);
  const byId = new Map(profiles.map((p) => [p.student_id, p]));
  const fallback = new Map<string, any[]>();
  if (legacy)
    for (const l of list) {
      const a = fallback.get(l.student_id) || [];
      a.push(l);
      fallback.set(l.student_id, a);
    }
  return summarizeHifz(
    {
      hifz_logs: list,
      hifz_profiles: students.map((s) => ({
        ...emptyProfile(s.id, tenant),
        ...byId.get(s.id),
        tracked:
          byId.has(s.id) ||
          enrolled.has(s.id) ||
          isHifzStudent(s, meta.student_profiles?.[s.id]),
        ...(legacy ? khatamCycles(fallback.get(s.id) || []) : {}),
      })),
      hifz_weekly_sabina: weekly,
      hifz_special_sabina: special,
    },
    today,
  );
}
