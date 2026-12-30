import { NextResponse } from "next/server";
import { mobileError, mobileSuccess, type MobileWriteCheck } from "@/lib/mobile-api";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import {
  findRollConflict,
  generateNextUniqueStudentId,
  normalizeRollForComparison,
} from "@/lib/student-utils";
import { getMadrasaPrefixById } from "@/lib/madrasa-prefix-server";
import { toDhakaDateString } from "@/lib/date-utils";
import { fromIncludingDeleted } from "@/lib/soft-delete";

export const MOBILE_STUDENT_BULK_MAX_ROWS = 200;

export const MOBILE_STUDENT_FORBIDDEN_FIELDS = new Set([
  "status",
  "student_id",
  "student_id_formatted",
  "student_code",
  "student_id_code",
  "confirmed_student_id",
  "confirmed_at",
  "assigned_permanent_roll",
  "assigned_class_id",
]);

export const MOBILE_STUDENT_SQL_ALLOWLIST = new Set([
  "first_name",
  "last_name",
  "roll_number",
  "class_id",
  "section_id",
  "section",
  "father_name",
  "parent_phone",
  "address",
  "photo_url",
  "gender",
  "class_name",
]);

export const MOBILE_STUDENT_FEE_FIELDS = [
  "monthly_fee",
  "admission_fee",
  "khoraki_fee",
  "accommodation_fee",
  "transport_fee",
  "other_fee",
  "fee_discount",
] as const;

export const MOBILE_STUDENT_META_ALLOWLIST = new Set<string>([
  ...MOBILE_STUDENT_FEE_FIELDS,
  "student_status",
  "blood_group",
  "date_of_birth",
  "mother_name",
  "guardian_name",
  "guardian_phone",
  "residential_status",
  "admission_date",
  "email",
  "birth_reg_no",
  "notes",
  "is_orphan",
  "is_zakat_eligible",
]);

export const ALLOWED_MOBILE_STUDENT_STATUSES = new Set([
  "ACTIVE",
  "INACTIVE",
  "GRADUATED",
  "DROPOUT",
  "TC",
  "SUSPENDED",
  "TRANSFERRED",
  "ARCHIVED",
]);

export const MOBILE_ENROLLMENT_ALLOWLIST = new Set([
  "student_id",
  "class_id",
  "session_id",
  "roll_number",
  "status",
  "section",
  "section_id",
  "madrasa_id",
]);

export const ALLOWED_ENROLLMENT_STATUSES = new Set([
  "ACTIVE",
  "PROMOTED",
  "REPEATED",
  "GRADUATED",
  "DROPOUT",
  "TC",
  "TRANSFERRED",
  "INACTIVE",
]);

export function parseMobileNonNegativeFee(
  raw: unknown,
  fieldLabel: string
): { ok: true; value?: number } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, value: undefined };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    return {
      ok: false,
      error: `${fieldLabel} অবশ্যই একটি অ-ঋণাত্মক সঠিক সংখ্যা হতে হবে।`,
    };
  }
  return { ok: true, value: num };
}

export function validateMobileStudentPayload(
  raw: Record<string, unknown>,
  operation: "create" | "update"
):
  | {
      ok: true;
      sqlPayload: Record<string, unknown>;
      metaPatch: Record<string, unknown>;
    }
  | { ok: false; response: NextResponse } {
  const sqlPayload: Record<string, unknown> = {};
  const metaPatch: Record<string, unknown> = {};

  for (const [key, val] of Object.entries(raw)) {
    if (key === "madrasa_id" && operation === "create") {
      continue;
    }
    if (MOBILE_STUDENT_FORBIDDEN_FIELDS.has(key)) {
      return {
        ok: false,
        response: mobileError(
          `অননুমোদিত ফিল্ড পরিবর্তন নিষিদ্ধ: ${key}`,
          400,
          "FORBIDDEN_FIELD"
        ),
      };
    }
    if (MOBILE_STUDENT_SQL_ALLOWLIST.has(key)) {
      sqlPayload[key] = val;
      continue;
    }
    if (MOBILE_STUDENT_META_ALLOWLIST.has(key)) {
      metaPatch[key] = val;
      continue;
    }
    return {
      ok: false,
      response: mobileError(
        `অননুমোদিত বা অজানা ফিল্ড: ${key}`,
        400,
        "FORBIDDEN_FIELD"
      ),
    };
  }

  // Validate fee fields (finite >= 0)
  for (const feeKey of MOBILE_STUDENT_FEE_FIELDS) {
    if (feeKey in metaPatch) {
      const parsed = parseMobileNonNegativeFee(metaPatch[feeKey], feeKey);
      if (!parsed.ok) {
        return {
          ok: false,
          response: mobileError(parsed.error, 400, "VALIDATION_ERROR"),
        };
      }
      if (parsed.value !== undefined) {
        metaPatch[feeKey] = parsed.value;
      } else {
        delete metaPatch[feeKey];
      }
    }
  }

  // Validate student_status enum
  if ("student_status" in metaPatch && metaPatch.student_status !== undefined && metaPatch.student_status !== "") {
    const normalized = String(metaPatch.student_status).trim().toUpperCase();
    if (!ALLOWED_MOBILE_STUDENT_STATUSES.has(normalized)) {
      return {
        ok: false,
        response: mobileError(
          `অবৈধ শিক্ষার্থী স্ট্যাটাস: ${metaPatch.student_status}`,
          400,
          "VALIDATION_ERROR"
        ),
      };
    }
    metaPatch.student_status = normalized;
  }

  // Validate date_of_birth if provided
  if (metaPatch.date_of_birth !== undefined && metaPatch.date_of_birth !== null && metaPatch.date_of_birth !== "") {
    const dob = String(metaPatch.date_of_birth).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || Number.isNaN(new Date(`${dob}T00:00:00Z`).getTime())) {
      return {
        ok: false,
        response: mobileError("অবৈধ জন্ম তারিখ (YYYY-MM-DD আবশ্যক)।", 400, "VALIDATION_ERROR"),
      };
    }
    metaPatch.date_of_birth = dob;
  }

  return { ok: true, sqlPayload, metaPatch };
}

// Per-request metadata side-channel keyed by tenant+key (consumed immediately in afterCreate/afterUpdate)
const pendingMetaPatches = new Map<string, Record<string, unknown>>();

export function takePendingStudentMetaPatch(key: string): Record<string, unknown> {
  const patch = pendingMetaPatches.get(key) || {};
  pendingMetaPatches.delete(key);
  return patch;
}

/**
 * Shared `beforeWrite` guard for `/api/mobile/students` and `/api/mobile/students/[id]`.
 */
export const guardMobileStudentWrite: MobileWriteCheck = async ({
  db,
  tenant,
  actor,
  ctx,
  id,
  operation,
  payload,
}) => {
  if (operation === "delete") {
    const cleanId = String(id || "").trim();
    if (!cleanId) {
      return mobileError("শিক্ষার্থীর আইডি আবশ্যক।", 400, "VALIDATION_ERROR");
    }

    // 1. Check attendance history
    const { data: attRows, error: attErr } = await db
      .from("attendance")
      .select("id")
      .eq("madrasa_id", tenant)
      .eq("student_id", cleanId)
      .limit(1);

    if (attErr) {
      return mobileError(
        "উপস্থিতির ইতিহাস যাচাই করা যায়নি, মুছে ফেলা বাতিল করা হয়েছে।",
        500,
        "HISTORY_CHECK_FAILED"
      );
    }
    if (Array.isArray(attRows) && attRows.length > 0) {
      return mobileError(
        "এই শিক্ষার্থীর উপস্থিতির রেকর্ড রয়েছে; সরাসরি মুছে ফেলা যাবে না (স্ট্যাটাস DROPOUT/TC করুন)।",
        409,
        "STUDENT_HAS_HISTORY"
      );
    }

    // 2. Check fee invoices / payments history
    try {
      const { getFeeMetadata } = await import("@/lib/fee-store");
      const feeData = await getFeeMetadata(tenant, {
        slices: ["student_fees", "payments"],
        studentId: cleanId,
      });
      const hasInvoices = (feeData.student_fees || []).some(
        (sf: any) => String(sf?.student_id || "") === cleanId
      );
      const hasPayments = (feeData.payments || []).some(
        (p: any) =>
          String(p?.student_id || "") === cleanId &&
          !["VOIDED", "CANCELLED"].includes(String(p?.status || "").toUpperCase())
      );
      if (hasInvoices || hasPayments) {
        return mobileError(
          "এই শিক্ষার্থীর ফি বিল বা পেমেন্ট ইতিহাস রয়েছে; সরাসরি মুছে ফেলা যাবে না (স্ট্যাটাস DROPOUT/TC করুন)।",
          409,
          "STUDENT_HAS_HISTORY"
        );
      }
    } catch {
      return mobileError(
        "ফি ইতিহাস যাচাই করা যায়নি, মুছে ফেলা বাতিল করা হয়েছে।",
        500,
        "HISTORY_CHECK_FAILED"
      );
    }

    return undefined;
  }

  const op: "create" | "update" = operation === "create" ? "create" : "update";
  const validated = validateMobileStudentPayload(payload, op);
  if (!validated.ok) return validated.response;

  if (op === "create") {
    const { checkMadrasaStudentLimit } = await import("@/lib/subscription-server");
    const limitCheck = await checkMadrasaStudentLimit(tenant, 1, {
      dbClient: db,
      actorUserId: ctx?.userId || actor,
    });
    if (!limitCheck.allowed) {
      return mobileError(
        limitCheck.error || "আপনার প্যাকেজে ছাত্র সীমা পূর্ণ হয়ে গেছে।",
        403,
        limitCheck.errorCode || "SUBSCRIPTION_STUDENT_LIMIT_REACHED"
      );
    }
  }

  const { sqlPayload, metaPatch } = validated;

  // Verify class ownership when class_id is provided (required on create)
  let effectiveClassId = String(sqlPayload.class_id || "").trim();
  if (op === "create" && !effectiveClassId) {
    return mobileError("প্রয়োজনীয় ফিল্ড অনুপস্থিত: class_id", 400, "VALIDATION_ERROR");
  }

  if (effectiveClassId) {
    const { data: clsRow, error: clsErr } = await db
      .from("classes")
      .select("id, name, madrasa_id")
      .eq("id", effectiveClassId)
      .eq("madrasa_id", tenant)
      .maybeSingle();

    if (clsErr) {
      return mobileError("জামাত যাচাই করা যায়নি।", 500, "DB_QUERY_ERROR");
    }
    if (!clsRow) {
      return mobileError(
        "নির্বাচিত জামাত/শ্রেণি এই প্রতিষ্ঠানের অন্তর্গত নয়।",
        400,
        "INVALID_CLASS"
      );
    }
    sqlPayload.class_name = clsRow.name;
  } else if (op === "update" && id) {
    const { data: existingStudent, error: existErr } = await db
      .from("students")
      .select("id, class_id, roll_number")
      .eq("id", id)
      .eq("madrasa_id", tenant)
      .maybeSingle();

    if (existErr) {
      return mobileError("শিক্ষার্থী যাচাই করা যায়নি।", 500, "DB_QUERY_ERROR");
    }
    if (!existingStudent) {
      return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    }
    effectiveClassId = String(existingStudent.class_id || "").trim();
  }

  // Enforce roll uniqueness within (tenant, class_id) — issued rolls are never reused even after soft delete (FOLLOWUP171C)
  const incomingRoll = sqlPayload.roll_number;
  if (
    effectiveClassId &&
    incomingRoll !== undefined &&
    incomingRoll !== null &&
    String(incomingRoll).trim() !== ""
  ) {
    const { data: siblings, error: sibErr } = await fromIncludingDeleted(db, "students")
      .select("id, class_id, first_name, last_name, roll_number")
      .eq("madrasa_id", tenant)
      .eq("class_id", effectiveClassId);

    if (sibErr) {
      return mobileError("রোল নম্বর যাচাই করা যায়নি।", 500, "DB_QUERY_ERROR");
    }

    const meta = await getMadrasaMetadata(tenant, true).catch(() => ({} as any));
    const mergedMetaProfiles = {
      ...(((meta as any)?.deleted_student_profiles || {}) as Record<string, any>),
      ...(meta?.student_profiles || {}),
    };
    const conflict = findRollConflict({
      classId: effectiveClassId,
      rollNumber: String(incomingRoll),
      sqlStudents: siblings || [],
      metaProfiles: mergedMetaProfiles,
      excludeStudentId: op === "update" ? id : null,
    });
    if (!conflict.available) {
      return mobileError(
        `এই জামাতে রোল নম্বর "${incomingRoll}" ইতিমধ্যে ব্যবহৃত হয়েছে।`,
        409,
        "DUPLICATE_ROLL"
      );
    }
  }

  if (op === "update" && Object.keys(sqlPayload).length === 0) {
    if (Object.keys(metaPatch).length === 0) {
      return mobileError("হালনাগাদ করার জন্য কোনো বৈধ ফিল্ড পাওয়া যায়নি।", 400, "VALIDATION_ERROR");
    }
    if (!id) {
      return mobileError("শিক্ষার্থীর আইডি আবশ্যক।", 400, "VALIDATION_ERROR");
    }
    const synced = await syncMobileStudentAfterUpdate({ id, class_id: effectiveClassId || undefined }, tenant, metaPatch);
    if (!synced) {
      return mobileError("শিক্ষার্থীর প্রোফাইল মেটাডেটা সংরক্ষণ করতে ব্যর্থ হয়েছে।", 500, "STORE_WRITE_FAILED");
    }
    return mobileSuccess({ id, ...metaPatch }, "Updated successfully");
  }

  // Replace payload in-place with strictly allowlisted SQL columns
  for (const k of Object.keys(payload)) {
    delete payload[k];
  }
  Object.assign(payload, sqlPayload);
  if (op === "create") {
    payload.madrasa_id = tenant;
  }

  if (Object.keys(metaPatch).length > 0) {
    const patchKey =
      op === "update" && id
        ? `upd:${tenant}:${id}`
        : `cre:${tenant}:${String(sqlPayload.first_name || "")}:${String(sqlPayload.class_id || "")}:${String(sqlPayload.roll_number || "")}`;
    pendingMetaPatches.set(patchKey, metaPatch);
  }

  return undefined;
};

/**
 * Hydrates `student_profiles` (with sequential official `student_id`) and current-session
 * `enrollments` after mobile student creation. Compensates (deletes SQL row) if metadata save fails.
 */
export async function hydrateMobileStudentAfterCreate(
  row: any,
  tenant: string,
  db: any,
  metaPatch?: Record<string, unknown>
): Promise<void> {
  const studentId = String(row?.id || "").trim();
  if (!studentId) return;
  const resolvedPatch =
    metaPatch ??
    takePendingStudentMetaPatch(
      `cre:${tenant}:${String(row?.first_name || "")}:${String(row?.class_id || "")}:${String(row?.roll_number || "")}`
    );

  const [meta, prefix, allStudentsRes] = await Promise.all([
    getMadrasaMetadata(tenant, true),
    getMadrasaPrefixById(tenant).catch(() => ""),
    // Issued student_id serials are never reused even after soft delete (FOLLOWUP171C)
    fromIncludingDeleted(db, "students")
      .select("id, created_at")
      .eq("madrasa_id", tenant),
  ]);

  const profiles: Record<string, any> = { ...(meta.student_profiles || {}) };
  const usedIds = new Set<string>();
  const collectUsed = (p: any) => {
    const code = String((p as any)?.student_id || (p as any)?.student_id_code || "").trim();
    if (code) usedIds.add(code.toUpperCase());
  };
  for (const p of Object.values(profiles)) collectUsed(p);
  for (const p of Object.values(((meta as any)?.deleted_student_profiles || {}) as Record<string, any>)) {
    collectUsed(p);
  }

  const allStudents = Array.isArray(allStudentsRes?.data) ? allStudentsRes.data : [row];
  const officialId = generateNextUniqueStudentId(
    allStudents,
    row,
    prefix || "",
    usedIds,
    { idYearFormat: (meta as any)?.id_year_format }
  );

  const nowIso = new Date().toISOString();
  const today = toDhakaDateString();

  profiles[studentId] = {
    ...(profiles[studentId] || {}),
    ...resolvedPatch,
    student_id: officialId,
    student_id_code: officialId,
    class_id: row.class_id || undefined,
    class_name: row.class_name || row.classes?.name || undefined,
    roll_number: row.roll_number || undefined,
    student_status: String(resolvedPatch.student_status || "ACTIVE"),
    admission_date: String(resolvedPatch.admission_date || today),
    updated_at: nowIso,
  };
  meta.student_profiles = profiles;

  // Ensure current-session enrollment entry exists
  const currentSession = Array.isArray(meta.sessions)
    ? meta.sessions.find((s: any) => s?.is_current)
    : null;
  if (currentSession && row.class_id) {
    const enrollments: any[] = Array.isArray(meta.enrollments) ? [...meta.enrollments] : [];
    const already = enrollments.some(
      (e) =>
        String(e?.student_id || "") === studentId &&
        String(e?.session_id || "") === String(currentSession.id)
    );
    if (!already) {
      enrollments.push({
        id: `enr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        madrasa_id: tenant,
        student_id: studentId,
        session_id: currentSession.id,
        class_id: row.class_id,
        roll_number: row.roll_number || "",
        status: "ACTIVE",
        created_at: nowIso,
      });
      meta.enrollments = enrollments;
    }
  }

  const saved = await saveMadrasaMetadata(tenant, meta);
  if (!saved) {
    // HARD DELETE (FOLLOWUP171C): compensating rollback of newly created SQL student row when metadata save fails.
    await db.from("students").delete().eq("id", studentId).eq("madrasa_id", tenant);
    throw new Error("শিক্ষার্থীর মেটাডেটা প্রোফাইল সংরক্ষণ করা যায়নি; সংযোজন রোলব্যাক করা হয়েছে।");
  }
}

/**
 * Syncs student metadata profile after mobile student update.
 */
export async function syncMobileStudentAfterUpdate(
  row: any,
  tenant: string,
  metaPatch?: Record<string, unknown>
): Promise<boolean> {
  const studentId = String(row?.id || "").trim();
  if (!studentId) return true;
  const resolvedPatch = metaPatch ?? takePendingStudentMetaPatch(`upd:${tenant}:${studentId}`);

  const meta = await getMadrasaMetadata(tenant, true);
  const profiles: Record<string, any> = { ...(meta.student_profiles || {}) };
  profiles[studentId] = {
    ...(profiles[studentId] || {}),
    ...resolvedPatch,
    class_id: row.class_id ?? profiles[studentId]?.class_id,
    class_name: row.class_name ?? row.classes?.name ?? profiles[studentId]?.class_name,
    roll_number: row.roll_number ?? profiles[studentId]?.roll_number,
    updated_at: new Date().toISOString(),
  };
  meta.student_profiles = profiles;
  return await saveMadrasaMetadata(tenant, meta);
}

/**
 * Cleans up active metadata references after mobile student soft-delete while archiving
 * a snapshot in `deleted_student_profiles` for lossless restore & serial non-reuse.
 */
export async function cleanupMobileStudentAfterDelete(
  studentId: string,
  tenant: string
): Promise<boolean> {
  const cleanId = String(studentId || "").trim();
  if (!cleanId) return true;

  const meta = await getMadrasaMetadata(tenant, true);
  let dirty = false;

  if (meta.student_profiles && cleanId in meta.student_profiles) {
    if (!(meta as any).deleted_student_profiles) {
      (meta as any).deleted_student_profiles = {};
    }
    (meta as any).deleted_student_profiles[cleanId] = {
      ...meta.student_profiles[cleanId],
      deleted_at: new Date().toISOString(),
    };
    delete meta.student_profiles[cleanId];
    dirty = true;
  }
  if (Array.isArray(meta.enrollments)) {
    const next = meta.enrollments.filter((e: any) => String(e?.student_id || "") !== cleanId);
    if (next.length !== meta.enrollments.length) {
      meta.enrollments = next;
      dirty = true;
    }
  }
  if (Array.isArray((meta as any).id_cards)) {
    const next = (meta as any).id_cards.filter((c: any) => String(c?.student_id || "") !== cleanId);
    if (next.length !== (meta as any).id_cards.length) {
      (meta as any).id_cards = next;
      dirty = true;
    }
  }
  if (Array.isArray((meta as any).transport_assignments)) {
    const next = (meta as any).transport_assignments.filter(
      (t: any) => String(t?.student_id || "") !== cleanId
    );
    if (next.length !== (meta as any).transport_assignments.length) {
      (meta as any).transport_assignments = next;
      dirty = true;
    }
  }

  if (!dirty) return true;
  return await saveMadrasaMetadata(tenant, meta);
}

/**
 * Shared `beforeWrite` guard for `/api/mobile/enrollments`.
 * Verifies student_id, class_id, and session_id all belong to the caller's tenant,
 * rejects ARCHIVED sessions, enforces allowlist, and checks roll uniqueness.
 */
export const guardMobileEnrollmentWrite: MobileWriteCheck = async ({
  db,
  tenant,
  operation,
  payload,
}) => {
  if (operation === "delete") return undefined;

  for (const key of Object.keys(payload)) {
    if (!MOBILE_ENROLLMENT_ALLOWLIST.has(key)) {
      return mobileError(
        `অননুমোদিত এনরোলমেন্ট ফিল্ড: ${key}`,
        400,
        "FORBIDDEN_FIELD"
      );
    }
  }

  const studentId = String(payload.student_id || "").trim();
  const classId = String(payload.class_id || "").trim();
  const sessionId = String(payload.session_id || "").trim();

  if (!studentId || !classId || !sessionId) {
    return mobileError(
      "student_id, class_id এবং session_id আবশ্যক।",
      400,
      "VALIDATION_ERROR"
    );
  }

  if (payload.status !== undefined && payload.status !== null && String(payload.status).trim() !== "") {
    const normStatus = String(payload.status).trim().toUpperCase();
    if (!ALLOWED_ENROLLMENT_STATUSES.has(normStatus)) {
      return mobileError(`অবৈধ এনরোলমেন্ট স্ট্যাটাস: ${payload.status}`, 400, "VALIDATION_ERROR");
    }
    payload.status = normStatus;
  }

  // 1. Verify student belongs to tenant
  const { data: studentRow, error: stuErr } = await db
    .from("students")
    .select("id")
    .eq("id", studentId)
    .eq("madrasa_id", tenant)
    .maybeSingle();

  if (stuErr) return mobileError("শিক্ষার্থী যাচাই করা যায়নি।", 500, "DB_QUERY_ERROR");
  if (!studentRow) {
    return mobileError("শিক্ষার্থী এই প্রতিষ্ঠানের অন্তর্গত নয়।", 400, "INVALID_STUDENT");
  }

  // 2. Verify class belongs to tenant
  const { data: classRow, error: clsErr } = await db
    .from("classes")
    .select("id")
    .eq("id", classId)
    .eq("madrasa_id", tenant)
    .maybeSingle();

  if (clsErr) return mobileError("জামাত যাচাই করা যায়নি।", 500, "DB_QUERY_ERROR");
  if (!classRow) {
    return mobileError("নির্বাচিত জামাত এই প্রতিষ্ঠানের অন্তর্গত নয়।", 400, "INVALID_CLASS");
  }

  // 3. Verify session belongs to tenant (check academic_sessions and metadata sessions) and is not ARCHIVED
  const { data: sqlSession, error: sesErr } = await db
    .from("academic_sessions")
    .select("id, status")
    .eq("id", sessionId)
    .eq("madrasa_id", tenant)
    .maybeSingle();

  let sessionStatus = sqlSession?.status ? String(sqlSession.status).toUpperCase() : "";
  let sessionFound = Boolean(sqlSession);

  if (!sessionFound) {
    const meta = await getMadrasaMetadata(tenant, true).catch(() => ({} as any));
    const metaSession = Array.isArray(meta?.sessions)
      ? meta.sessions.find((s: any) => String(s?.id || "") === sessionId)
      : null;
    if (metaSession) {
      sessionFound = true;
      sessionStatus = String(metaSession.status || "").toUpperCase();
    }
  }

  if (sesErr && !sessionFound) {
    return mobileError("শিক্ষাবর্ষ যাচাই করা যায়নি।", 500, "DB_QUERY_ERROR");
  }
  if (!sessionFound) {
    return mobileError("নির্বাচিত শিক্ষাবর্ষ এই প্রতিষ্ঠানের অন্তর্গত নয়।", 400, "INVALID_SESSION");
  }
  if (sessionStatus === "ARCHIVED") {
    return mobileError(
      "আর্কাইভকৃত (ARCHIVED) শিক্ষাবর্ষে এনরোলমেন্ট যোগ করা যাবে না।",
      400,
      "ARCHIVED_SESSION"
    );
  }

  // 4. Check roll conflict in (tenant, session_id, class_id)
  const rawRoll = payload.roll_number;
  if (rawRoll !== undefined && rawRoll !== null && String(rawRoll).trim() !== "") {
    const normalizedRoll = normalizeRollForComparison(String(rawRoll));
    const { data: existingEnr, error: enrErr } = await db
      .from("student_enrollments")
      .select("id, student_id, roll_number")
      .eq("madrasa_id", tenant)
      .eq("session_id", sessionId)
      .eq("class_id", classId);

    if (enrErr) {
      return mobileError("এনরোলমেন্ট রোল যাচাই করা যায়নি।", 500, "DB_QUERY_ERROR");
    }

    const dup = (existingEnr || []).find(
      (e: any) =>
        String(e?.student_id || "") !== studentId &&
        normalizeRollForComparison(e?.roll_number) === normalizedRoll
    );
    if (dup) {
      return mobileError(
        `এই শিক্ষাবর্ষ ও জামাতে রোল নম্বর "${rawRoll}" ইতিমধ্যে ব্যবহৃত হয়েছে।`,
        409,
        "DUPLICATE_ROLL"
      );
    }
  }

  payload.madrasa_id = tenant;
  return undefined;
};
