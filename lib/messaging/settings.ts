import { getStructuredMadrasaSetting, saveStructuredMadrasaSetting } from "@/lib/structured-config";
import { readJsonStore } from "@/lib/madrasa-store";
import { teacherRoles } from "@/lib/portal/rules";
import {
  DEFAULT_MESSAGING_ACCESS_CONTROL,
  DEFAULT_MESSAGING_UI_PREFS,
  MESSAGING_ACCESS_CONTROL_KEY,
  MESSAGING_ACCESS_CONTROL_NAMESPACE,
  MESSAGING_UI_PREFS_NAMESPACE,
  normalizeMessagingAccessControl,
  normalizeMessagingUiPrefs,
  type AdminMessagingClassOption,
  type AdminMessagingControlOverview,
  type AdminTeacherAccessRow,
  type MessagingAccessControlConfig,
  type MessagingUiPreferences,
} from "./control";

export * from "./control";

const TEACHER_ROLE_SET = new Set(teacherRoles.map((r) => r.toLowerCase()));

/**
 * Loads per-madrasa messaging access control config strictly scoped to `madrasaId`.
 * Fail-soft to DEFAULT_MESSAGING_ACCESS_CONTROL when unset or table unavailable.
 */
export async function getMessagingAccessControl(
  madrasaId: string,
): Promise<{
  config: MessagingAccessControlConfig;
  found: boolean;
  source: "sql" | "fallback";
}> {
  if (!madrasaId) {
    return {
      config: normalizeMessagingAccessControl(DEFAULT_MESSAGING_ACCESS_CONTROL),
      found: false,
      source: "fallback",
    };
  }

  try {
    const res = await getStructuredMadrasaSetting<Partial<MessagingAccessControlConfig>>(
      madrasaId,
      MESSAGING_ACCESS_CONTROL_NAMESPACE,
      MESSAGING_ACCESS_CONTROL_KEY,
    );
    if (!res?.found || !res.value) {
      return {
        config: normalizeMessagingAccessControl(DEFAULT_MESSAGING_ACCESS_CONTROL),
        found: false,
        source: res?.source || "fallback",
      };
    }
    return {
      config: normalizeMessagingAccessControl(res.value),
      found: true,
      source: res.source,
    };
  } catch {
    return {
      config: normalizeMessagingAccessControl(DEFAULT_MESSAGING_ACCESS_CONTROL),
      found: false,
      source: "fallback",
    };
  }
}

/**
 * Saves per-madrasa messaging access control config after validating all
 * referenced classIds and teacher user_ids belong strictly to `madrasaId`.
 */
export async function saveMessagingAccessControl(
  db: any,
  madrasaId: string,
  input: Partial<MessagingAccessControlConfig>,
  updatedBy?: string | null,
): Promise<
  | { ok: true; config: MessagingAccessControlConfig; storage: "sql" | "fallback" }
  | { ok: false; error: string }
> {
  if (!madrasaId) {
    return { ok: false, error: "মাদরাসা পাওয়া যায়নি।" };
  }

  // Validate class IDs & teacher user IDs strictly belong to this tenant
  const [classesRes, usersRes] = await Promise.all([
    Promise.resolve(
      db
        .from("classes")
        .select("id, madrasa_id")
        .eq("madrasa_id", madrasaId),
    ).catch(() => ({ data: [] })),
    Promise.resolve(
      db
        .from("users")
        .select("id, madrasa_id")
        .eq("madrasa_id", madrasaId),
    ).catch(() => ({ data: [] })),
  ]);

  const validClassIds = new Set<string>(
    (Array.isArray(classesRes?.data) ? classesRes.data : [])
      .filter((c: any) => c?.id && String(c.madrasa_id || "") === madrasaId)
      .map((c: any) => String(c.id)),
  );
  const validUserIds = new Set<string>(
    (Array.isArray(usersRes?.data) ? usersRes.data : [])
      .filter((u: any) => u?.id && String(u.madrasa_id || "") === madrasaId)
      .map((u: any) => String(u.id)),
  );

  const normalized = normalizeMessagingAccessControl(input, validClassIds);
  // Strip any rule referencing a user outside this tenant
  const filteredRules: MessagingAccessControlConfig["teacherRules"] = {};
  for (const [uid, rule] of Object.entries(normalized.teacherRules)) {
    if (validUserIds.has(uid)) {
      filteredRules[uid] = rule;
    }
  }
  const cleanConfig: MessagingAccessControlConfig = {
    ...normalized,
    teacherRules: filteredRules,
  };

  const saved = await saveStructuredMadrasaSetting(
    madrasaId,
    MESSAGING_ACCESS_CONTROL_NAMESPACE,
    MESSAGING_ACCESS_CONTROL_KEY,
    cleanConfig,
    updatedBy || null,
  );

  if (!saved.ok) {
    return { ok: false, error: "মেসেজিং অ্যাক্সেস কন্ট্রোল সংরক্ষণ করা যায়নি।" };
  }

  return { ok: true, config: cleanConfig, storage: saved.storage };
}

/**
 * Loads the admin control matrix: all tenant classes, all teachers with tenant
 * user accounts (name + default class assignments only — NEVER phone/email),
 * and the current access control config.
 */
export async function loadAdminMessagingControlOverview(
  db: any,
  madrasaId: string,
): Promise<AdminMessagingControlOverview> {
  const [{ config }, classesRes, teachersRes, usersRes, tsRes, meta] = await Promise.all([
    getMessagingAccessControl(madrasaId),
    Promise.resolve(
      db
        .from("classes")
        .select("*")
        .eq("madrasa_id", madrasaId)
        .order("name", { ascending: true }),
    ).catch(() => ({ data: [] })),
    Promise.resolve(
      db
        .from("teachers")
        .select("*")
        .eq("madrasa_id", madrasaId),
    ).catch(() => ({ data: [] })),
    Promise.resolve(
      db
        .from("users")
        .select("id, madrasa_id, full_name, role, teacher_id")
        .eq("madrasa_id", madrasaId),
    ).catch(() => ({ data: [] })),
    Promise.resolve(
      db
        .from("teacher_subjects")
        .select("teacher_id, class_id, madrasa_id")
        .eq("madrasa_id", madrasaId),
    ).catch(() => ({ data: [] })),
    Promise.resolve(readJsonStore(madrasaId, "meta")).catch(() => ({})),
  ]);

  const classRows = (Array.isArray(classesRes?.data) ? classesRes.data : []).filter(
    (c: any) => c?.id && String(c.madrasa_id || "") === madrasaId,
  );
  const teacherRows = (Array.isArray(teachersRes?.data) ? teachersRes.data : []).filter(
    (t: any) => t?.id && String(t.madrasa_id || "") === madrasaId,
  );
  const userRows = (Array.isArray(usersRes?.data) ? usersRes.data : []).filter(
    (u: any) => u?.id && String(u.madrasa_id || "") === madrasaId,
  );
  const tsRows = (Array.isArray(tsRes?.data) ? tsRes.data : []).filter(
    (r: any) => r && String(r.madrasa_id || "") === madrasaId,
  );

  const classes: AdminMessagingClassOption[] = classRows.map((c: any) => ({
    id: String(c.id),
    name: String(c.name || "জামাত").trim(),
  }));
  const classNameMap = new Map<string, string>(classes.map((c) => [c.id, c.name]));

  const teacherById = new Map<string, any>();
  const teacherByUserId = new Map<string, any>();
  for (const t of teacherRows) {
    teacherById.set(String(t.id), t);
    if (t.user_id) teacherByUserId.set(String(t.user_id), t);
    if (t.auth_user_id) teacherByUserId.set(String(t.auth_user_id), t);
  }

  // Build map of teacher/user keys -> default class IDs
  const classIdsByKey = new Map<string, Set<string>>();
  const addKeyClass = (key: unknown, cid: string) => {
    const clean = String(key || "").trim();
    if (!clean || !classNameMap.has(cid)) return;
    if (!classIdsByKey.has(clean)) classIdsByKey.set(clean, new Set());
    classIdsByKey.get(clean)!.add(cid);
  };

  for (const c of classRows) {
    const cid = String(c.id);
    if (c.class_teacher_id) addKeyClass(c.class_teacher_id, cid);
    if (c.in_charge_teacher_id) addKeyClass(c.in_charge_teacher_id, cid);
    const metaCt = (meta as any)?.class_teachers?.[cid];
    if (typeof metaCt === "string") addKeyClass(metaCt, cid);
    else if (metaCt && typeof metaCt === "object" && metaCt.teacher_id) {
      addKeyClass(metaCt.teacher_id, cid);
    }
  }
  for (const ts of tsRows) {
    if (ts.teacher_id && ts.class_id) {
      addKeyClass(ts.teacher_id, String(ts.class_id));
    }
  }

  const teachers: AdminTeacherAccessRow[] = [];
  for (const u of userRows) {
    const uid = String(u.id);
    const roleLower = String(u.role || "").toLowerCase();
    const linkedTeacher =
      teacherByUserId.get(uid) ||
      (u.teacher_id ? teacherById.get(String(u.teacher_id)) : null) ||
      null;
    const isTeacherAccount = TEACHER_ROLE_SET.has(roleLower) || Boolean(linkedTeacher);
    if (!isTeacherAccount) continue;

    const assignedSet = new Set<string>();
    for (const k of [uid, u.teacher_id, linkedTeacher?.id].filter(Boolean)) {
      const set = classIdsByKey.get(String(k));
      if (set) {
        for (const cid of set) assignedSet.add(cid);
      }
    }

    const defaultClassIds = Array.from(assignedSet);
    const teacherName = linkedTeacher
      ? [linkedTeacher.first_name, linkedTeacher.last_name].filter(Boolean).join(" ").trim()
      : "";
    const safeName = String(u.full_name || "").trim() || teacherName || "উস্তাদ";

    teachers.push({
      user_id: uid,
      name: safeName,
      defaultClassIds,
      defaultClassNames: defaultClassIds
        .map((cid) => classNameMap.get(cid) || "")
        .filter(Boolean),
    });
  }

  teachers.sort((a, b) => a.name.localeCompare(b.name, "bn"));

  return { config, teachers, classes };
}

/**
 * Loads personal messaging UI preferences strictly scoped to `(madrasaId, userId)`.
 */
export async function getUserMessagingUiPrefs(
  madrasaId: string,
  userId: string,
): Promise<{
  prefs: MessagingUiPreferences;
  found: boolean;
  source: "sql" | "fallback";
}> {
  if (!madrasaId || !userId) {
    return {
      prefs: { ...DEFAULT_MESSAGING_UI_PREFS },
      found: false,
      source: "fallback",
    };
  }

  try {
    const res = await getStructuredMadrasaSetting<Partial<MessagingUiPreferences>>(
      madrasaId,
      MESSAGING_UI_PREFS_NAMESPACE,
      `user:${userId}`,
    );
    if (!res?.found || !res.value) {
      return {
        prefs: { ...DEFAULT_MESSAGING_UI_PREFS },
        found: false,
        source: res?.source || "fallback",
      };
    }
    return {
      prefs: normalizeMessagingUiPrefs(res.value),
      found: true,
      source: res.source,
    };
  } catch {
    return {
      prefs: { ...DEFAULT_MESSAGING_UI_PREFS },
      found: false,
      source: "fallback",
    };
  }
}

/**
 * Saves personal messaging UI preferences strictly under `user:<userId>` in `madrasaId`.
 */
export async function saveUserMessagingUiPrefs(
  madrasaId: string,
  userId: string,
  input: Partial<MessagingUiPreferences>,
): Promise<
  | { ok: true; prefs: MessagingUiPreferences; storage: "sql" | "fallback" }
  | { ok: false; error: string }
> {
  if (!madrasaId || !userId) {
    return { ok: false, error: "ব্যবহারকারী বা মাদরাসা শনাক্ত করা যায়নি।" };
  }

  const normalized = normalizeMessagingUiPrefs(input);
  const saved = await saveStructuredMadrasaSetting(
    madrasaId,
    MESSAGING_UI_PREFS_NAMESPACE,
    `user:${userId}`,
    normalized,
    userId,
  );

  if (!saved.ok) {
    return { ok: false, error: "ডিসপ্লে সেটিংস সংরক্ষণ করা যায়নি।" };
  }

  return { ok: true, prefs: normalized, storage: saved.storage };
}
