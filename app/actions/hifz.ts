"use server";
import { revalidatePath } from "next/cache";
import { writeGuard } from "@/lib/action-authorization";
import {
  canPerformHifzOperation,
  staffScope,
  webScope,
} from "@/lib/hifz/access";
import { monthlySabina, readHifz, summarizeHifz } from "@/lib/hifz/read";
import { EntryError } from "@/lib/hifz/entries";
import {
  assertHifzDateAllowed,
  findDaily,
  removeDaily,
  removeStoredHifz,
  writeHifz,
} from "@/lib/hifz/write";
import { schemaMissing, type Kind } from "@/lib/hifz/storage";
import { toDhakaDateString } from "@/lib/date-utils";
import {
  buildStudentHifzReportFromLogs,
  calculateHifzPages,
  getHifzLogPagesCount,
  parseHifzLogNotes,
} from "@/lib/hifz-utils";
import { hasRole, linkedStudents, webIdentity } from "@/lib/portal/identity";
import { studentRoles, teacherRoles, validDate } from "@/lib/portal/rules";

export type { HifzLogMeta } from "@/lib/hifz-utils";

export async function parseHifzLogNotesAction(rawNotes?: string | null) {
  return parseHifzLogNotes(rawNotes);
}
export async function calculateHifzPagesAction(
  start?: number | string | null,
  end?: number | string | null,
) {
  return calculateHifzPages(start, end);
}
export async function getHifzLogPagesCountAction(
  start?: number | string | null,
  end?: number | string | null,
) {
  return getHifzLogPagesCount(start, end);
}
const HIFZ_CLASS_REGEX =
  /হিফ[জয]|হেফ[জয]|হাফে[জয]|তাহফি[জয]|hifz|tahfiz/i;

function isHifzRelevantStudent(
  s: any,
  profile: any,
  hasLogs: boolean,
  explicitClassSelected: boolean,
) {
  if (explicitClassSelected) return true;
  if (hasLogs || profile?.tracked) return true;
  const className = String((s.classes as any)?.name || s.class_name || "").trim();
  return HIFZ_CLASS_REGEX.test(className);
}

async function directory(classId?: string, child?: string) {
  const c = await webScope(classId, child, "read");
  const rawBundle = await readHifz(c.db, c.tenant, c.roster, c.legacy, !!child);
  const explicitClassSelected = Boolean(classId && classId !== "All" && classId !== "all");
  if (child || explicitClassSelected) {
    return { c, bundle: rawBundle };
  }
  const logStudents = new Set(rawBundle.hifz_logs.map((l) => l.student_id));
  const profileMap = new Map(rawBundle.hifz_profiles.map((p) => [p.student_id, p]));
  const filteredRoster = c.roster.filter((s) =>
    isHifzRelevantStudent(s, profileMap.get(s.id), logStudents.has(s.id), false)
  );
  const finalRoster = filteredRoster;
  const allowedIds = new Set(finalRoster.map((s) => s.id));
  return {
    c: { ...c, roster: finalRoster },
    bundle: {
      ...rawBundle,
      hifz_profiles: rawBundle.hifz_profiles.filter((p) => allowedIds.has(p.student_id)),
      hifz_logs: rawBundle.hifz_logs.filter((l) => allowedIds.has(l.student_id)),
      hifz_weekly_sabina: rawBundle.hifz_weekly_sabina.filter((w) => allowedIds.has(w.student_id)),
    },
  };
}
export async function getHifzDirectory(classId?: string) {
  const { c, bundle } = await directory(classId);
  const profiles = new Map(bundle.hifz_profiles.map((p) => [p.student_id, p]));
  return {
    students: c.roster
      .map((s) => ({
        ...s,
        hifz_category: profiles.get(s.id)?.tracked
          ? profiles.get(s.id)?.hifz_category
          : null,
      }))
      .sort(
        (a, b) =>
          (Number(a.roll_number) || Infinity) -
          (Number(b.roll_number) || Infinity),
      ),
    summary: summarizeHifz(bundle),
  };
}
export async function getHifzStudents(classId?: string) {
  return (await getHifzDirectory(classId)).students;
}
export async function getHifzChild(id: string) {
  const { c, bundle } = await directory(undefined, id);
  return c.roster[0] ? { student: c.roster[0], bundle, madrasaId: c.tenant } : null;
}
function report(s: any, p: any, logs: any[], month?: string, year?: string) {
  return buildStudentHifzReportFromLogs({
    student: s,
    studentProfile: p,
    allStudentLogs: logs,
    targetMonth: month,
    targetYear: year,
  });
}
export async function getHifzLogs(id: string, limit = 20) {
  const safeLimit = Math.min(200, Math.max(1, Math.floor(Number(limit) || 20)));
  const child = await getHifzChild(id);
  return (child?.bundle.hifz_logs || []).slice(0, safeLimit).map((log) => {
    const { meta, cleanNotes, tilawatText } = parseHifzLogNotes(log.notes);
    return {
      ...log,
      ...meta,
      clean_notes: cleanNotes,
      daily_tilawat: tilawatText,
      meta,
      hifz_stage: meta.stage || "HIFZ",
      sabak_page_from: meta.sabak_page_from ?? log.sabak_page,
      sabak_page_to: meta.sabak_page_to ?? log.sabak_page,
    };
  });
}
export async function getStudentHifzReport(
  id: string,
  month?: string,
  year?: string,
) {
  const { c, bundle } = await directory(undefined, id);
  const matchedProfile = bundle.hifz_profiles.find((p) => p.student_id === id);
  return c.roster[0]
    ? report(
        c.roster[0],
        { ...c.legacy?.[id], ...(matchedProfile || {}) },
        bundle.hifz_logs,
        month,
        year,
      )
    : null;
}
export async function getMonthlyHifzSummary(
  classId?: string,
  month?: string,
  year?: string,
) {
  const today = toDhakaDateString(),
    m = month?.padStart(2, "0") || today.slice(5, 7),
    y = year || today.slice(0, 4);
  if (!/^\d{4}$/.test(y) || !/^0[1-9]$|^1[0-2]$/.test(m))
    throw new Error("সঠিক মাস নির্বাচন করুন।");
  const { c, bundle } = await directory(classId);
  const grouped = new Map<string, any[]>();
  for (const l of bundle.hifz_logs) {
    const a = grouped.get(l.student_id) || [];
    a.push(l);
    grouped.set(l.student_id, a);
  }
  const profileByStudent = new Map(bundle.hifz_profiles.map((p) => [p.student_id, p]));
  const period = `${y}-${m}`;
  const last = new Date(Date.UTC(+y, +m, 0)).toISOString().slice(0, 10);
  return {
    month: m,
    year: y,
    sabina: monthlySabina(bundle, period),
    summary: summarizeHifz(bundle, last < today ? last : today, period),
    events: bundle.hifz_special_sabina.filter((e) => e.status === "ongoing"),
    reports: c.roster.map((s) => {
      const p = profileByStudent.get(s.id);
      return {
        ...report(
          s,
          { ...c.legacy?.[s.id], ...(p || {}) },
          grouped.get(s.id) || [],
          m,
          y,
        ),
        category: p?.hifz_category || "sabqi",
        khatams: (p?.khatam_completion_dates || []).filter((d) => d.startsWith(period))
          .length,
        weekly: bundle.hifz_weekly_sabina.filter(
          (w) => w.student_id === s.id && w.sabina_date.startsWith(period),
        ),
      };
    }),
  };
}
function refresh() {
  for (const path of [
    "/dashboard/hifz",
    "/teacher-portal/hifz",
    "/portal/academic",
    "/portal",
    "/teacher-portal",
  ])
    revalidatePath(path);
}
const failure = (e: unknown) => ({
  error:
    e instanceof EntryError
      ? e.message
      : "সংরক্ষণ হয়নি। তথ্য যাচাই করে আবার চেষ্টা করুন।",
});
// writeHifz / removeDaily bind tenant + actor and await logAuditEvent for each successful change.
type FormResult = { success?: boolean; error?: string };
export async function createHifzLog(
  _: unknown,
  formData: FormData,
): Promise<FormResult> {
  const guard = await writeGuard("hifz");
  if (!guard.allowed) return guard.fallback;
  try {
    const input = Object.fromEntries(formData),
      c = await webScope(undefined, String(input.student_id), "create");
    await writeHifz(
      c,
      { current_date: input.log_date, records: [input] },
      { insertOnly: true },
    );
    refresh();
    return { success: true };
  } catch (e) {
    return failure(e);
  }
}
export async function updateHifzLog(
  id: string,
  _: unknown,
  formData: FormData,
): Promise<FormResult> {
  const guard = await writeGuard("hifz");
  if (!guard.allowed) return guard.fallback;
  try {
    const c = await webScope(undefined, undefined, "edit"),
      old = await findDaily(c, id),
      input = Object.fromEntries(formData);
    await writeHifz(
      c,
      {
        current_date: input.log_date,
        records: [
          {
            ...input,
            is_sabak_paused: formData.has("is_sabak_paused"),
            student_id: old.student_id,
          },
        ],
      },
      { editId: id },
    );
    refresh();
    return { success: true };
  } catch (e) {
    return failure(e);
  }
}
export async function deleteHifzLog(
  id: string,
  studentId: string,
): Promise<FormResult> {
  const guard = await writeGuard("hifzDelete");
  if (!guard.allowed) return guard.fallback;
  try {
    await removeDaily(await webScope(undefined, studentId, "delete"), id);
    refresh();
    return { success: true };
  } catch (e) {
    return failure(e);
  }
}

export async function deleteStoredHifzAction(
  kind: Kind,
  id: string,
): Promise<FormResult> {
  const guard = await writeGuard("hifzDelete");
  if (!guard.allowed) return guard.fallback;
  try {
    if (!["weekly", "special", "profile"].includes(kind) || !id) {
      throw new EntryError("অজানা নথি।");
    }
    const c = await webScope(undefined, undefined, "delete");
    await removeStoredHifz(c, kind, id);
    refresh();
    return { success: true };
  } catch (e) {
    return failure(e);
  }
}

/** In-place daily/profile edits on a staff student's page; shared writer validates
 * all ids against the verified student and records logAuditEvent after success. */
export async function saveStudentHifzEntry(
  studentId: string,
  body: Record<string, unknown>,
): Promise<FormResult> {
  const guard = await writeGuard("hifz");
  if (!guard.allowed) return guard.fallback;
  try {
    if (body.kind !== "daily" && body.kind !== "profile")
      throw new EntryError("অজানা এন্ট্রি।");
    const c = await webScope(undefined, undefined, "write");
    if (!c.roster.some((s) => s.id === studentId)) {
      const { getModuleClassScope, HIFZ_OUT_OF_SCOPE_ERROR_BN } = await import(
        "@/lib/module-scope"
      );
      let hifzScope: string[] | null;
      try {
        hifzScope = await getModuleClassScope(c.tenant, "hifz", true);
      } catch {
        throw new EntryError("হিফজ জামাত স্কোপ যাচাই করা যায়নি।", 503);
      }
      throw new EntryError(
        hifzScope !== null ? HIFZ_OUT_OF_SCOPE_ERROR_BN : "অনুমতি নেই।",
        403,
      );
    }
    if (
      body.kind === "profile"
        ? body.student_id !== studentId
        : !Array.isArray(body.records) ||
          body.records.length !== 1 ||
          body.records[0]?.student_id !== studentId
    )
      throw new EntryError("শিক্ষার্থী মেলেনি।");
    await writeHifz(c, body);
    refresh();
    return { success: true };
  } catch (e) {
    return failure(e);
  }
}

/** Full 4-tab Admin/Staff Hifz Workspace writer (daily, weekly Sabina, special Sabina, 30-Para profile). */
export async function saveAdminHifzWorkspaceAction(
  body: Record<string, unknown>,
): Promise<FormResult> {
  const guard = await writeGuard("hifz");
  if (!guard.allowed) return guard.fallback;
  try {
    const classId =
      typeof body.current_class_id === "string" && body.current_class_id
        ? body.current_class_id
        : undefined;
    const c = await webScope(classId, undefined, "write");
    await writeHifz(c, body);
    refresh();
    return { success: true };
  } catch (e) {
    return failure(e);
  }
}

const PARA_REVISIONS_KEY = "hifz_para_revisions_v1";
const ALLOWED_PARA_RATINGS = new Set(["perfect", "good", "needs_repeat"]);

function paraRevisionStudentKey(studentId: string): string {
  return `${PARA_REVISIONS_KEY}:${studentId}`;
}

export async function getStudentParaRevisions(
  _clientMadrasaId: string,
  studentId: string,
): Promise<Record<number, import("@/lib/hifz-mushaf").ParaRevisionRecord>> {
  const cleanStudentId = String(studentId || "").trim();
  if (!cleanStudentId) return {};

  // Always derive tenant strictly from authenticated session, never trust client madrasaId
  const identity = await webIdentity();
  if (!identity || !identity.tenant) return {};
  const tenant = identity.tenant;

  let authorized = false;
  if (hasRole(identity, studentRoles)) {
    const linked = await linkedStudents(identity, cleanStudentId);
    if (linked.students.some((s: any) => s.id === cleanStudentId)) {
      authorized = true;
    }
  }
  if (!authorized && (!hasRole(identity, studentRoles) || hasRole(identity, [...teacherRoles, "super_admin", "admin", "muhtamim", "naib_muhtamim", "office_staff"]))) {
    try {
      const c = await staffScope(identity, undefined, cleanStudentId, "read");
      if (c.roster.some((s: any) => s.id === cleanStudentId)) {
        authorized = true;
      }
    } catch {
      authorized = false;
    }
  }
  if (!authorized) {
    return {};
  }

  const { getStructuredMadrasaSetting } = await import("@/lib/structured-config");
  const [perStudent, legacyAll] = await Promise.all([
    getStructuredMadrasaSetting<
      Record<number, import("@/lib/hifz-mushaf").ParaRevisionRecord>
    >(tenant, "hifz", paraRevisionStudentKey(cleanStudentId)),
    getStructuredMadrasaSetting<
      Record<string, Record<number, import("@/lib/hifz-mushaf").ParaRevisionRecord>>
    >(tenant, "hifz", PARA_REVISIONS_KEY),
  ]);

  return {
    ...(legacyAll?.value?.[cleanStudentId] || {}),
    ...(perStudent?.value || {}),
  };
}

export async function saveParaRevisionAction(
  studentId: string,
  input: {
    para: number;
    revised: boolean;
    revision_date?: string;
    mistakes?: number;
    rating?: "perfect" | "good" | "needs_repeat";
    notes?: string;
  },
): Promise<FormResult & { revision?: import("@/lib/hifz-mushaf").ParaRevisionRecord }> {
  const guard = await writeGuard("hifz");
  if (!guard.allowed) return guard.fallback;

  try {
    const para = Number(input.para);
    if (!Number.isInteger(para) || para < 1 || para > 30) {
      throw new EntryError("সঠিক পারা নম্বর (১–৩০) নির্বাচন করুন।");
    }

    const rawRating = input.rating === undefined ? "good" : input.rating;
    if (typeof rawRating !== "string" || !ALLOWED_PARA_RATINGS.has(rawRating)) {
      throw new EntryError("সঠিক রিভিশন রেটিং নির্বাচন করুন।");
    }

    const rawMistakes = input.mistakes === undefined ? 0 : Number(input.mistakes);
    if (
      !Number.isFinite(rawMistakes) ||
      !Number.isInteger(rawMistakes) ||
      rawMistakes < 0 ||
      rawMistakes > 9999
    ) {
      throw new EntryError("ভুলের সংখ্যা ০ থেকে ৯৯৯৯-এর মধ্যে পূর্ণসংখ্যা হতে হবে।");
    }

    const revisionDate =
      input.revision_date !== undefined && input.revision_date !== ""
        ? String(input.revision_date).trim()
        : toDhakaDateString();
    if (!validDate(revisionDate)) {
      throw new EntryError("রিভিশনের তারিখ সঠিক নয়।");
    }

    const c = await webScope(undefined, studentId, "write");
    assertHifzDateAllowed(c, revisionDate, "রিভিশনের তারিখ");

    if (!c.roster.some((s) => s.id === studentId)) {
      const { getModuleClassScope, HIFZ_OUT_OF_SCOPE_ERROR_BN } = await import(
        "@/lib/module-scope"
      );
      let hifzScope: string[] | null;
      try {
        hifzScope = await getModuleClassScope(c.tenant, "hifz", true);
      } catch {
        throw new EntryError("হিফজ জামাত স্কোপ যাচাই করা যায়নি।", 503);
      }
      throw new EntryError(
        hifzScope !== null
          ? HIFZ_OUT_OF_SCOPE_ERROR_BN
          : "এই শিক্ষার্থীর অনুমতি নেই।",
        403,
      );
    }

    const { getStructuredMadrasaSetting, saveStructuredMadrasaSetting } = await import(
      "@/lib/structured-config"
    );
    const { logAuditEvent } = await import("@/lib/audit-log");

    const perStudentKey = paraRevisionStudentKey(studentId);
    const [existingRowRes, legacyAll] = await Promise.all([
      c.db
        .from("madrasa_settings")
        .select("setting_value, updated_at")
        .eq("madrasa_id", c.tenant)
        .eq("namespace", "hifz")
        .eq("setting_key", perStudentKey)
        .maybeSingle(),
      getStructuredMadrasaSetting<
        Record<string, Record<number, import("@/lib/hifz-mushaf").ParaRevisionRecord>>
      >(c.tenant, "hifz", PARA_REVISIONS_KEY),
    ]);

    if (existingRowRes?.error && !schemaMissing(existingRowRes.error)) {
      throw new EntryError("পারা রিভিশন পড়া যায়নি।", 503);
    }

    const existingPerStudent: Record<
      number,
      import("@/lib/hifz-mushaf").ParaRevisionRecord
    > =
      existingRowRes?.data?.setting_value &&
      typeof existingRowRes.data.setting_value === "object"
        ? existingRowRes.data.setting_value
        : {};
    const existingMerged = {
      ...(legacyAll?.value?.[studentId] || {}),
      ...existingPerStudent,
    };

    const isUpdate = Boolean(existingMerged[para]);
    if (isUpdate) {
      if (!canPerformHifzOperation(c, "edit")) {
        throw new EntryError("বিদ্যমান পারা রিভিশন সম্পাদনার অনুমতি নেই।", 403);
      }
    } else {
      if (!canPerformHifzOperation(c, "create")) {
        throw new EntryError("নতুন পারা রিভিশন তৈরির অনুমতি নেই।", 403);
      }
    }

    const nowIso = new Date().toISOString();
    const revision: import("@/lib/hifz-mushaf").ParaRevisionRecord = {
      para,
      revised: Boolean(input.revised),
      revision_date: revisionDate,
      mistakes: rawMistakes,
      rating: rawRating as "perfect" | "good" | "needs_repeat",
      notes: String(input.notes || "").trim().slice(0, 500),
      updated_at: nowIso,
    };

    const studentMap = {
      ...existingMerged,
      [para]: revision,
    };

    if (existingRowRes?.data && existingRowRes.data.updated_at) {
      // Optimistic CAS update on per-student key
      const casRes = await c.db
        .from("madrasa_settings")
        .update({
          setting_value: studentMap,
          updated_by: c.actor,
          updated_at: nowIso,
        })
        .eq("madrasa_id", c.tenant)
        .eq("namespace", "hifz")
        .eq("setting_key", perStudentKey)
        .eq("updated_at", existingRowRes.data.updated_at)
        .select("setting_key")
        .maybeSingle();
      if (casRes.error) {
        throw new EntryError("পারা রিভিশন সংরক্ষণ করা যায়নি।", 503);
      }
      if (!casRes.data) {
        throw new EntryError(
          "পারা রিভিশন ইতিমধ্যে পরিবর্তিত হয়েছে। আবার চেষ্টা করুন।",
          409,
        );
      }
    } else {
      const saved = await saveStructuredMadrasaSetting(
        c.tenant,
        "hifz",
        perStudentKey,
        studentMap,
        c.actor,
        true,
      );
      if (!saved.ok) {
        throw new EntryError(
          saved.conflict
            ? "পারা রিভিশন ইতিমধ্যে পরিবর্তিত হয়েছে। আবার চেষ্টা করুন।"
            : "পারা রিভিশন সংরক্ষণ করা যায়নি।",
          saved.conflict ? 409 : 503,
        );
      }
    }

    // Sync to SQL column if migrated; ignore ONLY missing table/column schema errors
    const sqlSync = await c.db
      .from("hifz_student_profiles")
      .update({ para_revisions: studentMap, updated_at: nowIso })
      .eq("student_id", studentId)
      .eq("madrasa_id", c.tenant);
    if (sqlSync?.error && !schemaMissing(sqlSync.error)) {
      throw new EntryError("হিফজ প্রোফাইল সিঙ্ক করতে সমস্যা হয়েছে।", 500);
    }

    const auditRes = await logAuditEvent({
      madrasaId: c.tenant,
      actorId: c.actor,
      module: "hifz",
      action: "hifz.para_revision.save",
      entityType: "hifz_student_profile",
      entityId: studentId,
      summary: `পারা ${para}-এর রিভিশন আপডেট করা হয়েছে (${revision.revised ? "সম্পন্ন" : "বাকি"}, ভুল: ${revision.mistakes})।`,
      oldValue: existingMerged[para] || undefined,
      newValue: revision,
      severity: "INFO",
    });
    if (auditRes && auditRes.success === false) {
      throw new EntryError("অডিট লগ সংরক্ষণ করা যায়নি।", 503);
    }

    refresh();
    return { success: true, revision };
  } catch (e) {
    return failure(e);
  }
}
