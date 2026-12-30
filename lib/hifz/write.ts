import { createHash, randomUUID } from "node:crypto";
import {
  dailyDefaults,
  dailyFields,
  emptyProfile,
  memorizedParas,
  participantIds,
  parseHifzLogNotes,
  type SpecialSabina,
  type Sitting,
} from "../hifz-utils";
import { childLogs, rows } from "../portal/queries";
import { validDate } from "../portal/rules";
import { toDhakaDateString } from "../date-utils";
import { logAuditEvent } from "../audit-log";
import { softDeleteRows } from "../soft-delete";
import { canPerformHifzOperation } from "./access";
import {
  dailyRecord,
  deriveWeeklyPeriod,
  EntryError,
  finishInput,
  parseInput,
  profileInput,
  results,
  sittingInput,
  specialInput,
  weeklyInput,
} from "./entries";
import {
  deleteRow,
  putRow,
  schemaMissing,
  storedRows,
  stores,
  weeklyRevisionToken,
  type Kind,
  type WriteScope,
} from "./storage";
export { weeklyRevisionToken };

export const fullName = (s: any) =>
  [s.first_name, s.last_name].filter(Boolean).join(" ");
const denied = () => new EntryError("এই শিক্ষার্থী বা সবিনার অনুমতি নেই।", 403);
const HIFZ_BACKDATE_WINDOW_DAYS = 7;

function member(c: WriteScope, id: string) {
  const s = c.roster.find((r) => r.id === id);
  if (!s) throw denied();
  return s;
}
function partner(c: WriteScope, id: string | null, child: string) {
  if (!id) return "";
  if (id === child) throw new EntryError("শ্রোতা ও পাঠকারী আলাদা হতে হবে।");
  return fullName(member(c, id));
}

function requireHifzOp(
  c: WriteScope,
  op: "create" | "edit" | "delete" | "approve",
  message: string,
) {
  if (!canPerformHifzOperation(c, op)) {
    throw new EntryError(message, 403);
  }
}

export function assertHifzDateAllowed(
  c: WriteScope,
  dateStr: string,
  label = "তারিখ",
) {
  if (!validDate(dateStr)) {
    throw new EntryError(`${label} সঠিক নয়।`, 400);
  }
  const today = toDhakaDateString();
  if (dateStr > today) {
    throw new EntryError(`${label} ভবিষ্যতের হতে পারবে না।`, 400);
  }
  const diffDays = Math.floor(
    (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dateStr}T00:00:00Z`)) /
      86_400_000,
  );
  if (diffDays > HIFZ_BACKDATE_WINDOW_DAYS && !canPerformHifzOperation(c, "approve")) {
    throw new EntryError(
      `${HIFZ_BACKDATE_WINDOW_DAYS} দিনের বেশি পুরোনো তারিখে হিফজ এন্ট্রি বা পরিবর্তনের জন্য প্রশাসন বা হিফজ অনুমোদন প্রয়োজন।`,
      403,
    );
  }
}

function sameSortedIds(a: string[] | undefined, b: string[] | undefined): boolean {
  const sa = [...(a || [])].map(String).sort();
  const sb = [...(b || [])].map(String).sort();
  if (sa.length !== sb.length) return false;
  for (let i = 0; i < sa.length; i++) {
    if (sa[i] !== sb[i]) return false;
  }
  return true;
}

function assertSpecialSabinaOwnerOrAdmin(
  c: WriteScope,
  event: any,
  message: string,
) {
  const canOverrideOtherOwner =
    c.isAdminTier === true || canPerformHifzOperation(c, "approve");
  const isOwner = Boolean(
    event?.created_by && c.actor && event.created_by === c.actor,
  );
  if (event?.created_by && !isOwner && !canOverrideOtherOwner) {
    throw new EntryError(message, 403);
  }
}

export async function auditHifz(
  c: WriteScope,
  action: string,
  id: string,
  extra?: {
    oldValue?: unknown;
    newValue?: unknown;
    metadata?: Record<string, unknown>;
  },
) {
  const res = await logAuditEvent({
    madrasaId: c.tenant,
    actorId: c.actor,
    module: "hifz",
    action: `hifz.${action}`,
    entityType: "hifz",
    entityId: id,
    summary: `হিফজ নথি · ${action}`,
    ...(extra?.oldValue !== undefined ? { oldValue: extra.oldValue } : {}),
    ...(extra?.newValue !== undefined ? { newValue: extra.newValue } : {}),
    ...(extra?.metadata ? { metadata: extra.metadata } : {}),
  });
  if (res && res.success === false) {
    throw new EntryError("অডিট লগ সংরক্ষণ করা যায়নি।", 503);
  }
  return res;
}

function weeklyId(t: string, s: string, date: string) {
  const h = createHash("sha256").update(`${t}:${s}:${date}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export async function findDaily(c: WriteScope, id: string) {
  const r = await c.db
    .from("hifz_logs")
    .select("*")
    .eq("madrasa_id", c.tenant)
    .eq("id", id)
    .maybeSingle();
  if (r.error) throw r.error;
  if (!r.data) throw new EntryError("লগ পাওয়া যায়নি।", 404);
  member(c, r.data.student_id);
  return r.data;
}

export async function removeDaily(c: WriteScope, id: string) {
  requireHifzOp(
    c,
    "delete",
    "হিফজ রেকর্ড মুছে ফেলার অনুমতি কেবল প্রশাসনের (বা hifz.delete অনুমতির) আছে।",
  );
  const old = await findDaily(c, id);
  const res = await softDeleteRows(
    c.db,
    "hifz_logs",
    (q) =>
      q
        .eq("id", id)
        .eq("student_id", old.student_id)
        .eq("madrasa_id", c.tenant),
    { select: "id", single: true },
  );
  if (res.error) throw res.error;
  await auditHifz(c, "daily.delete", id, { oldValue: old });
}

export async function removeStoredHifz(c: WriteScope, kind: Kind, id: string) {
  requireHifzOp(
    c,
    "delete",
    "হিফজ রেকর্ড মুছে ফেলার অনুমতি কেবল প্রশাসনের (বা hifz.delete অনুমতির) আছে।",
  );
  const pk = stores[kind][1];
  const all = await storedRows(c.db, c.tenant, kind);
  const old = all.find((r) => r[pk] === id);
  if (!old) throw new EntryError("নথি পাওয়া যায়নি।", 404);

  if (kind === "special") {
    const members = participantIds(old.participants);
    if (!members.every((sid) => c.roster.some((s) => s.id === sid))) {
      throw denied();
    }
    assertSpecialSabinaOwnerOrAdmin(
      c,
      old,
      "অন্য শিক্ষকের বিশেষ সবিনা মুছে ফেলার অনুমতি নেই।",
    );
  } else {
    member(c, old.student_id);
  }

  await deleteRow(c, kind, id);
  await auditHifz(c, `${kind}.delete`, id, { oldValue: old });
  return { id, kind };
}

async function saveDaily(
  c: WriteScope,
  body: any,
  options: { editId?: string; insertOnly?: boolean },
) {
  const records = body.records;
  if (
    !validDate(body.current_date) ||
    !Array.isArray(records) ||
    !records.length ||
    records.length > 500
  )
    throw new EntryError("তারিখ ও শিক্ষার্থী দিন।");
  const date = body.current_date;
  assertHifzDateAllowed(c, date, "দৈনিক হিফজের তারিখ");

  const students = new Set<string>();
  for (const r of records) {
    if (!r || students.has(r.student_id))
      throw new EntryError("একই শিক্ষার্থীর একাধিক এন্ট্রি।");
    member(c, r.student_id);
    students.add(r.student_id);
  }
  const studentList = [...students];

  // Pre-fetch profiles and existing logs for this date in parallel (1 round-trip instead of N)
  const [profiles, preloadedOldMap] = await Promise.all([
    storedRows(c.db, c.tenant, "profile", studentList),
    (async () => {
      const map = new Map<string, any>();
      if (options.editId) return map;
      for (let pos = 0; pos < studentList.length; pos += 100) {
        const chunkIds = studentList.slice(pos, pos + 100);
        const r = await c.db
          .from("hifz_logs")
          .select("*")
          .eq("madrasa_id", c.tenant)
          .eq("log_date", date)
          .in("student_id", chunkIds);
        if (r.error) throw r.error;
        for (const row of r.data || []) {
          map.set(row.student_id, row);
        }
      }
      return map;
    })(),
  ]);

  const stale = () =>
    new EntryError(
      "লগটি পরিবর্তিত হয়েছে। সর্বশেষ এন্ট্রি দেখে আবার সংরক্ষণ করুন।",
      409,
    );

  const written: any[] = [];
  const preparedWrites: Array<{
    record: any;
    old: any;
    revision: string | undefined;
    row: any;
  }> = [];

  for (const record of records) {
    let old: any;
    if (options.editId) {
      old = await findDaily(c, options.editId);
      if (old.student_id !== record.student_id) throw denied();
    } else {
      old = preloadedOldMap.get(record.student_id) ?? null;
    }
    if (
      (record.existing_id && record.existing_id !== old?.id) ||
      (old && options.insertOnly)
    )
      throw new EntryError(
        "এই তারিখের লগ পরিবর্তিত হয়েছে বা আগে থেকেই আছে।",
        409,
      );
    const revision = parseHifzLogNotes(old?.notes).meta.entry_revision;
    // Replaying an acknowledged draft is a no-op, not a second increment. A
    // much later replay cannot replace another teacher's subsequent correction.
    if (old && record.change_id && revision === record.change_id) {
      written.push(old);
      continue;
    }

    // Operation-level enforcement: create-only cannot edit; moving log_date requires edit + window check
    if (old) {
      requireHifzOp(c, "edit", "বিদ্যমান হিফজ রেকর্ড সম্পাদনার অনুমতি নেই।");
      if (old.log_date && old.log_date !== date) {
        assertHifzDateAllowed(c, old.log_date, "পূর্বের হিফজের তারিখ");
      }
    } else {
      requireHifzOp(c, "create", "নতুন হিফজ রেকর্ড তৈরির অনুমতি নেই।");
    }

    if (
      "expected_revision" in record &&
      (record.expected_revision !== (revision ?? null) ||
        (old && !revision && !record.existing_id))
    )
      throw stale();
    const level =
      profiles.find((p) => p.student_id === record.student_id)?.hifz_category ||
      "sabqi";
    const category =
      record.student_category === "khatmi" && level === "khatmi"
        ? "khatmi"
        : old
          ? dailyFields(old).student_category
          : level;
    if (record.student_category && record.student_category !== category)
      throw new EntryError("স্তর পরিবর্তিত হয়েছে। প্রোফাইল যাচাই করুন।", 409);
    const fields = dailyRecord(
      {
        ...record,
        change_id: record.change_id ?? randomUUID(),
        student_category: category,
      },
      old || {},
      old ? { userId: c.actor, teacherId: c.teacherId ?? null } : undefined,
    );
    const row: any = {
      ...fields,
      madrasa_id: c.tenant,
      student_id: record.student_id,
      log_date: date,
      // Preserve original creator teacher_id on edit; record editor separately in notes meta
      teacher_id: old ? old.teacher_id ?? null : c.teacherId || null,
    };
    preparedWrites.push({ record, old, revision, row });
  }

  const stripLegacyCols = (r: any) => {
    const legacy = { ...r };
    for (const k of Object.keys(dailyDefaults)) delete legacy[k];
    return legacy;
  };

  const newInserts = preparedWrites.filter((item) => !item.old);
  const existingUpdates = preparedWrites.filter((item) => !!item.old);
  const newlyInsertedIds: string[] = [];
  const updatedOriginals: Array<{ old: any; studentId: string }> = [];

  try {
    // Fast bulk INSERT for all brand-new daily logs (1 query instead of N)
    if (newInserts.length > 1) {
      const rowsToInsert = newInserts.map((item) => item.row);
      let bulkRes = await c.db.from("hifz_logs").insert(rowsToInsert).select("*");
      if (schemaMissing(bulkRes.error)) {
        bulkRes = await c.db
          .from("hifz_logs")
          .insert(rowsToInsert.map(stripLegacyCols))
          .select("*");
      }
      if (bulkRes.error?.code === "23505") throw stale();
      if (bulkRes.error) throw bulkRes.error;
      const insertedByStudent = new Map<string, any>(
        (bulkRes.data || []).map((r: any) => [r.student_id, r]),
      );
      for (const r of bulkRes.data || []) {
        if (r?.id) newlyInsertedIds.push(r.id);
      }
      for (const item of newInserts) {
        const data = insertedByStudent.get(item.record.student_id);
        if (!data) throw stale();
        written.push(data);
      }
    }

    // Execute single insert (if exactly 1) and CAS updates (in batches of 10 with allSettled so
    // every fulfilled sibling in a failing batch is tracked and rolled back cleanly)
    const singleWrites =
      newInserts.length === 1 ? [...newInserts, ...existingUpdates] : existingUpdates;

    for (let i = 0; i < singleWrites.length; i += 10) {
      const batch = singleWrites.slice(i, i + 10);
      const settled = await Promise.allSettled(
        batch.map(async ({ record, old, revision, row }) => {
          const write = (r: any) => {
            const q = c.db.from("hifz_logs");
            if (!old) return q.insert(r).select("*").maybeSingle();
            const update = q
              .update(r)
              .eq("id", old.id)
              .eq("madrasa_id", c.tenant)
              .eq("student_id", record.student_id);
            // Never put the plaintext comment in a query string. The version marker
            // gives us a CAS even on a pre-migration notes-only installation.
            const scoped = revision
              ? update.like("notes", `%"entry_revision":"${revision}"%`)
              : old.notes == null
                ? update.is("notes", null)
                : update.not("notes", "like", '%"entry_revision":%');
            return scoped.select("*").maybeSingle();
          };
          let result = await write(row);
          if (schemaMissing(result.error)) {
            result = await write(stripLegacyCols(row));
          }
          if (result.error?.code === "23505" || (!result.error && !result.data))
            throw stale();
          if (result.error) throw result.error;
          return { data: result.data, old, studentId: record.student_id };
        }),
      );

      let firstError: unknown = null;
      for (const outcome of settled) {
        if (outcome.status === "fulfilled") {
          const { data, old, studentId } = outcome.value;
          if (!old && data?.id) {
            newlyInsertedIds.push(data.id);
          } else if (old) {
            updatedOriginals.push({ old, studentId });
          }
          written.push(data);
        } else if (firstError === null) {
          firstError = outcome.reason;
        }
      }
      if (firstError !== null) {
        throw firstError;
      }
    }
  } catch (err) {
    // Compensating rollback for BOTH newly inserted rows AND already-updated rows
    let insertRollbackFailed = false;
    if (newlyInsertedIds.length > 0) {
      try {
        // HARD DELETE (FOLLOWUP171C): compensating rollback of brand-new unhydrated rows inserted milliseconds ago in this failed batch.
        const rb = await c.db
          .from("hifz_logs")
          .delete()
          .eq("madrasa_id", c.tenant)
          .in("id", newlyInsertedIds);
        if (rb?.error) insertRollbackFailed = true;
      } catch {
        insertRollbackFailed = true;
      }
    }

    let unrestoredUpdates = 0;
    for (const { old, studentId } of updatedOriginals) {
      try {
        const {
          id: _id,
          madrasa_id: _tenant,
          created_at: _createdAt,
          ...restorePayload
        } = old;
        const doRestore = (payload: Record<string, any>) =>
          c.db
            .from("hifz_logs")
            .update(payload)
            .eq("id", old.id)
            .eq("madrasa_id", c.tenant)
            .eq("student_id", studentId);
        let rbRes = await doRestore(restorePayload);
        if (schemaMissing(rbRes?.error)) {
          rbRes = await doRestore(stripLegacyCols(restorePayload));
        }
        if (rbRes?.error) unrestoredUpdates++;
      } catch {
        unrestoredUpdates++;
      }
    }

    if (insertRollbackFailed || unrestoredUpdates > 0) {
      const remaining =
        (insertRollbackFailed ? newlyInsertedIds.length : 0) + unrestoredUpdates;
      const baseMsg =
        err instanceof EntryError
          ? err.message
          : "বাল্ক সংরক্ষণ আংশিকভাবে ব্যর্থ হয়েছে।";
      throw new EntryError(
        `${baseMsg} (ইতিমধ্যে সংরক্ষিত সারি: ${remaining}, রোলব্যাক অসম্পূর্ণ)`,
        err instanceof EntryError ? err.status : 500,
      );
    }
    throw err;
  }

  // Single audit write per saveDaily call instead of N serial audit round-trips
  if (preparedWrites.length === 1) {
    const only = preparedWrites[0];
    const savedRow = written[written.length - 1];
    await auditHifz(
      c,
      only.old ? "daily.edit" : "daily.create",
      savedRow?.id || only.record.student_id,
      {
        oldValue: only.old || undefined,
        newValue: savedRow || only.row,
        metadata: { student_id: only.record.student_id, date },
      },
    );
  } else if (preparedWrites.length > 1) {
    await auditHifz(c, "daily.bulk_save", `${date}:${preparedWrites.length}`, {
      metadata: {
        date,
        count: preparedWrites.length,
        student_ids: preparedWrites.map((item) => item.record.student_id),
      },
    });
  }

  return written;
}

export async function writeHifz(
  c: WriteScope,
  body: any,
  options: { editId?: string; insertOnly?: boolean } = {},
) {
  const {
    filterStudentsByModuleScope,
    getModuleClassScope,
    HIFZ_OUT_OF_SCOPE_ERROR_BN,
  } = await import("../module-scope");

  // Fail-closed: if module class scope lookup errors, NEVER allow an unrestricted write
  let hifzScope: string[] | null;
  try {
    hifzScope = await getModuleClassScope(c.tenant, "hifz", true);
  } catch {
    throw new EntryError(
      "হিফজ জামাত স্কোপ যাচাই করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।",
      503,
    );
  }

  if (hifzScope !== null) {
    const scopedRoster = filterStudentsByModuleScope(c.roster, hifzScope);
    const inScopeIds = new Set(scopedRoster.map((s) => s.id));
    const targetStudentIds: string[] = [];
    if (Array.isArray(body?.records)) {
      for (const r of body.records) {
        if (r?.student_id) targetStudentIds.push(String(r.student_id));
      }
    }
    if (body?.student_id) targetStudentIds.push(String(body.student_id));
    if (targetStudentIds.some((id) => !inScopeIds.has(id))) {
      throw new EntryError(HIFZ_OUT_OF_SCOPE_ERROR_BN, 403);
    }
    c = { ...c, roster: scopedRoster };
  }

  const kind = body?.kind || "daily";
  if (kind === "daily") return saveDaily(c, body, options);

  if (kind === "profile") {
    const v = parseInput(profileInput, body);
    member(c, v.student_id);
    partner(c, v.default_sabina_partner_id, v.student_id);

    const existingProfile = (
      await storedRows(c.db, c.tenant, "profile", [v.student_id])
    ).find((p) => p.student_id === v.student_id);

    const isExistingConfiguredProfile = Boolean(
      existingProfile && existingProfile.profile_configured !== false,
    );
    if (isExistingConfiguredProfile) {
      requireHifzOp(c, "edit", "হিফজ প্রোফাইল পরিবর্তনের অনুমতি নেই।");
      if (existingProfile.updated_at) {
        const expectedUpdatedAt =
          typeof body.expected_updated_at === "string"
            ? body.expected_updated_at.trim()
            : "";
        if (!expectedUpdatedAt || expectedUpdatedAt !== existingProfile.updated_at) {
          throw new EntryError(
            "হিফজ প্রোফাইল ইতিমধ্যে পরিবর্তিত হয়েছে। সর্বশেষ তথ্য দেখে আবার চেষ্টা করুন।",
            409,
          );
        }
      }
    } else {
      requireHifzOp(c, "create", "হিফজ প্রোফাইল তৈরির অনুমতি নেই।");
    }

    if (v.hifz_category === "khatmi") {
      const logs = await childLogs(c.db, c.tenant, "hifz_logs", [v.student_id]);
      const p = {
        ...emptyProfile(v.student_id, c.tenant),
        ...v,
        completed_hifz_paras: c.legacy?.[v.student_id]?.completed_hifz_paras,
      };
      if (memorizedParas(p, logs).length < 30)
        throw new EntryError("খতমী স্তরের আগে ৩০ পারা সম্পূর্ণ হতে হবে।");
    }
    const nextRow = {
      ...v,
      madrasa_id: c.tenant,
      profile_configured: true,
      updated_at: new Date().toISOString(),
    };
    if (isExistingConfiguredProfile && existingProfile?.updated_at) {
      await putRow(c, "profile", nextRow, "update_cas", existingProfile.updated_at);
    } else {
      await putRow(c, "profile", nextRow, "upsert");
    }
    await auditHifz(c, kind, v.student_id, {
      oldValue: existingProfile || undefined,
      newValue: nextRow,
    });
    return v;
  }

  if (kind === "weekly") {
    const v = parseInput(weeklyInput, body);
    assertHifzDateAllowed(c, v.sabina_date, "সাপ্তাহিক সবিনার তারিখ");
    member(c, v.student_id);
    const name = partner(c, v.listener_student_id, v.student_id);

    const existingWeekly = (
      await storedRows(c.db, c.tenant, "weekly", [v.student_id])
    ).find((w) => w.student_id === v.student_id && w.sabina_date === v.sabina_date);

    let existingWeeklyRevision: string | undefined;
    if (existingWeekly) {
      requireHifzOp(c, "edit", "সাপ্তাহিক সবিনা সম্পাদনার অনুমতি নেই।");
      const canOverrideOtherOwner =
        c.isAdminTier || canPerformHifzOperation(c, "approve");
      const differentTeacher =
        Boolean(existingWeekly.verified_by_teacher_id) &&
        Boolean(c.teacherId) &&
        existingWeekly.verified_by_teacher_id !== c.teacherId;
      const differentCreator =
        Boolean(existingWeekly.created_by) &&
        Boolean(c.actor) &&
        existingWeekly.created_by !== c.actor;
      if (!canOverrideOtherOwner && (differentTeacher || differentCreator)) {
        throw new EntryError("অন্য শিক্ষকের সাপ্তাহিক সবিনা পরিবর্তনের অনুমতি নেই।", 403);
      }
      existingWeeklyRevision = weeklyRevisionToken(existingWeekly);
      const expectedRevision =
        typeof v.expected_revision === "string" ? v.expected_revision.trim() : "";
      if (!expectedRevision || expectedRevision !== existingWeeklyRevision) {
        throw new EntryError(
          "সাপ্তাহিক সবিনা ইতিমধ্যে পরিবর্তিত হয়েছে। সর্বশেষ তথ্য দেখে আবার চেষ্টা করুন।",
          409,
        );
      }
    } else {
      requireHifzOp(c, "create", "সাপ্তাহিক সবিনা তৈরির অনুমতি নেই।");
    }

    const { detail, total } = results(v);
    // Always derive month_key and week_number strictly from sabina_date
    const { month_key, week_number } = deriveWeeklyPeriod(v.sabina_date);
    const row = {
      id: weeklyId(c.tenant, v.student_id, v.sabina_date),
      madrasa_id: c.tenant,
      student_id: v.student_id,
      listener_student_id: v.listener_student_id,
      listener_name: name,
      verified_by_teacher_id:
        existingWeekly?.verified_by_teacher_id || c.teacherId || null,
      sabina_date: v.sabina_date,
      week_number,
      month_key,
      hijri_month_label: v.hijri_month_label || "",
      assigned_para_from: v.para_from,
      assigned_para_to: v.para_to,
      para_breakdown: v.status === "completed" ? detail : [],
      total_mistakes: v.status === "completed" ? total : 0,
      total_paras_recited: v.status === "completed" ? detail.length : 0,
      status: v.status,
      remarks: v.remarks,
    };
    if (existingWeekly && existingWeeklyRevision) {
      const casMatch: Record<string, any> = {
        ...(existingWeekly.updated_at ? { updated_at: existingWeekly.updated_at } : {}),
        status: existingWeekly.status,
        total_mistakes: existingWeekly.total_mistakes,
        assigned_para_from: existingWeekly.assigned_para_from,
        assigned_para_to: existingWeekly.assigned_para_to,
        remarks: existingWeekly.remarks ?? "",
        listener_student_id: existingWeekly.listener_student_id ?? null,
      };
      await putRow(c, kind, row, "update_cas", existingWeeklyRevision, casMatch);
    } else {
      await putRow(c, kind, row, "upsert");
    }
    await auditHifz(c, kind, row.id, {
      oldValue: existingWeekly || undefined,
      newValue: row,
    });
    return row;
  }

  if (!["special", "sitting", "finish"].includes(kind))
    throw new EntryError("অজানা এন্ট্রি।");

  if (kind === "special") {
    const v = parseInput(specialInput, body),
      p = v.participants,
      ids = participantIds(p),
      names: Record<string, string> = {};
    assertHifzDateAllowed(c, v.start_date, "বিশেষ সবিনার শুরুর তারিখ");
    for (const id of ids) names[id] = fullName(member(c, id));
    const n = p.listener_group_ids.length + p.teacher_listener_ids.length;
    if (
      !n ||
      new Set([...ids, ...p.teacher_listener_ids]).size !==
        ids.length + p.teacher_listener_ids.length ||
      (v.listening_mode === "one_to_one" &&
        (ids.length !== 2 || p.teacher_listener_ids.length || n !== 1)) ||
      (v.listening_mode === "one_to_many" &&
        (n < 2 || p.reciter_group_ids.length !== 1)) ||
      (v.listening_mode === "group_to_group" &&
        (!p.listener_group_ids.length || p.teacher_listener_ids.length))
    )
      throw new EntryError("শ্রবণ পদ্ধতি অনুযায়ী পৃথক পাঠকারী ও শ্রোতা বাছুন।");
    if (p.teacher_listener_ids.length) {
      const teachers = await rows(() =>
        c.db
          .from("teachers")
          .select("id,first_name,last_name")
          .eq("madrasa_id", c.tenant)
          .in("id", p.teacher_listener_ids),
      );
      if (teachers.length !== p.teacher_listener_ids.length) throw denied();
      for (const t of teachers) names[t.id] = fullName(t);
    }
    const existing = (await storedRows(c.db, c.tenant, "special")).find(
      (e) => e.id === v.id,
    );
    if (existing) {
      const samePayload =
        existing.created_by === c.actor &&
        existing.title === v.title &&
        existing.start_date === v.start_date &&
        Number(existing.duration_days) === Number(v.duration_days) &&
        existing.listening_mode === v.listening_mode &&
        sameSortedIds(existing.participants?.reciter_group_ids, p.reciter_group_ids) &&
        sameSortedIds(existing.participants?.listener_group_ids, p.listener_group_ids) &&
        sameSortedIds(existing.participants?.teacher_listener_ids, p.teacher_listener_ids);
      if (!samePayload) {
        throw new EntryError("আয়োজনটির পরিচয় বা তথ্য মেলেনি।", 409);
      }
      return existing;
    }
    requireHifzOp(c, "create", "বিশেষ সবিনা তৈরির অনুমতি নেই।");
    const row = {
      ...v,
      madrasa_id: c.tenant,
      participants: { ...p, names },
      revision: v.id,
      session_logs: [],
      status: "ongoing",
      created_by: c.actor,
    };
    await putRow(c, "special", row, "insert");
    await auditHifz(c, kind, v.id, { newValue: row });
    return row;
  }

  const { event_id } = parseInput(finishInput, body);
  const e: SpecialSabina | undefined = (
    await storedRows(c.db, c.tenant, "special")
  ).find((e) => e.id === event_id);
  if (
    !e ||
    !participantIds(e.participants).every((id) =>
      c.roster.some((s) => s.id === id),
    )
  )
    throw denied();
  let logs = e.session_logs;
  if (kind === "sitting") {
    if (
      !canPerformHifzOperation(c, "create") &&
      !canPerformHifzOperation(c, "edit")
    ) {
      throw new EntryError("বিশেষ সবিনার আসর যোগ করার অনুমতি নেই।", 403);
    }
    assertSpecialSabinaOwnerOrAdmin(
      c,
      e,
      "অন্য শিক্ষকের বিশেষ সবিনায় আসর যোগ করার অনুমতি নেই।",
    );
    const v = parseInput(sittingInput, body),
      p = e.participants;
    const reciters =
      e.listening_mode === "one_to_one"
        ? participantIds(p)
        : p.reciter_group_ids;
    const listeners =
      e.listening_mode === "one_to_one"
        ? participantIds(p)
        : [...p.listener_group_ids, ...p.teacher_listener_ids];
    if (
      !reciters.includes(v.reciter_id) ||
      v.listener_ids.some(
        (id) => id === v.reciter_id || !listeners.includes(id),
      )
    )
      throw denied();
    if (logs.some((s) => s.id === v.id)) return e;
    if (e.status === "completed")
      throw new EntryError("সমাপ্ত সবিনায় নতুন আসর যোগ করা যাবে না।", 409);
    const day = toDhakaDateString(new Date(v.timestamp));
    assertHifzDateAllowed(c, day, "আসরের তারিখ");
    if (day < e.start_date || day > e.end_date)
      throw new EntryError("আসরের তারিখ আয়োজনের সময়সীমার বাইরে।");
    const { detail, total } = results(v);
    const sitting: Sitting = {
      id: v.id,
      session_label: v.session_label,
      reciter_id: v.reciter_id,
      listener_ids: [...new Set(v.listener_ids)],
      para_from: v.para_from,
      para_to: v.para_to,
      para_wise_mistakes: detail,
      total_mistakes: total,
      timestamp: v.timestamp,
    };
    logs = [...logs, sitting];
  } else {
    if (
      !canPerformHifzOperation(c, "edit") &&
      !canPerformHifzOperation(c, "approve")
    ) {
      throw new EntryError("বিশেষ সবিনা সমাপ্ত করার অনুমতি নেই।", 403);
    }
    assertSpecialSabinaOwnerOrAdmin(
      c,
      e,
      "অন্য শিক্ষকের বিশেষ সবিনা সমাপ্ত করার অনুমতি নেই।",
    );
    if (e.status === "completed") return e;
  }
  const row = {
    ...e,
    session_logs: logs,
    status: kind === "finish" ? "completed" : "ongoing",
    revision: randomUUID(),
  };
  await putRow(c, "special", row, "append", e.revision);
  await auditHifz(c, kind, e.id, { oldValue: e, newValue: row });
  return row;
}
