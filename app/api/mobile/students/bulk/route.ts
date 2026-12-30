import { NextRequest } from "next/server";
import { authenticateMobileRequest, mobileError, mobileSuccess } from "@/lib/mobile-api";
import {
  MOBILE_STUDENT_BULK_MAX_ROWS,
  validateMobileStudentPayload,
} from "@/lib/mobile-student-guard";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import {
  findRollConflict,
  generateNextUniqueStudentId,
  normalizeRollForComparison,
} from "@/lib/student-utils";
import { getMadrasaPrefixById } from "@/lib/madrasa-prefix-server";
import { toDhakaDateString } from "@/lib/date-utils";
import { fromIncludingDeleted } from "@/lib/soft-delete";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "students",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();
    const list: any[] = Array.isArray(body?.students)
      ? body.students
      : Array.isArray(body)
        ? body
        : [];
    if (list.length === 0) {
      return mobileError("students অ্যারে খালি।", 400, "VALIDATION_ERROR");
    }
    if (list.length > MOBILE_STUDENT_BULK_MAX_ROWS) {
      return mobileError(
        `একবারে সর্বোচ্চ ${MOBILE_STUDENT_BULK_MAX_ROWS} জন শিক্ষার্থী যোগ করা যাবে।`,
        400,
        "BULK_LIMIT_EXCEEDED"
      );
    }

    const tenant = auth.ctx.madrasaId;

    // Batch 29B (Spec §4.4): Enforce subscription student limit on mobile bulk creation
    const { checkMadrasaStudentLimit } = await import("@/lib/subscription-server");
    const limitCheck = await checkMadrasaStudentLimit(tenant, list.length, {
      dbClient: auth.adminClient,
      actorUserId: auth.ctx.userId,
    });
    if (!limitCheck.allowed) {
      return mobileError(
        limitCheck.error || "আপনার প্যাকেজে ছাত্র সীমা পূর্ণ হয়ে গেছে।",
        403,
        limitCheck.errorCode || "SUBSCRIPTION_STUDENT_LIMIT_REACHED"
      );
    }

    // Fetch tenant's classes and existing students (including soft-deleted so issued rolls/IDs are never reused)
    const [{ data: tenantClasses, error: clsErr }, { data: existingStudents, error: stuErr }, meta, prefix] =
      await Promise.all([
        auth.adminClient
          .from("classes")
          .select("id, name")
          .eq("madrasa_id", tenant),
        fromIncludingDeleted(auth.adminClient, "students")
          .select("id, class_id, first_name, last_name, roll_number, created_at")
          .eq("madrasa_id", tenant),
        getMadrasaMetadata(tenant, true),
        getMadrasaPrefixById(tenant).catch(() => ""),
      ]);

    if (clsErr) return mobileError("জামাত তালিকা যাচাই করা যায়নি।", 500, "DB_QUERY_ERROR");
    if (stuErr) return mobileError("বিদ্যমান শিক্ষার্থী যাচাই করা যায়নি।", 500, "DB_QUERY_ERROR");

    const classMap = new Map<string, string>();
    for (const c of tenantClasses || []) {
      if (c?.id) classMap.set(String(c.id), String(c.name || ""));
    }

    const sanitizedRows: Array<{
      sqlRow: Record<string, unknown>;
      metaPatch: Record<string, unknown>;
    }> = [];
    const batchRollSeen = new Set<string>();
    const mergedMetaProfiles = {
      ...(((meta as any)?.deleted_student_profiles || {}) as Record<string, any>),
      ...(meta?.student_profiles || {}),
    };

    for (let i = 0; i < list.length; i++) {
      const raw = list[i];
      if (!raw || typeof raw !== "object") {
        return mobileError(`সারি ${i + 1}: অবৈধ শিক্ষার্থী তথ্য।`, 400, "VALIDATION_ERROR");
      }

      const validated = validateMobileStudentPayload(raw as Record<string, unknown>, "create");
      if (!validated.ok) return validated.response;

      const { sqlPayload, metaPatch } = validated;
      const firstName = String(sqlPayload.first_name || "").trim();
      const classId = String(sqlPayload.class_id || "").trim();

      if (!firstName) {
        return mobileError(`সারি ${i + 1}: first_name আবশ্যক।`, 400, "VALIDATION_ERROR");
      }
      if (!classId || !classMap.has(classId)) {
        return mobileError(
          `সারি ${i + 1}: নির্বাচিত জামাত (class_id) এই প্রতিষ্ঠানের অন্তর্গত নয়।`,
          400,
          "INVALID_CLASS"
        );
      }

      sqlPayload.first_name = firstName;
      sqlPayload.class_id = classId;
      sqlPayload.class_name = classMap.get(classId) || "";
      sqlPayload.madrasa_id = tenant;

      const rawRoll = sqlPayload.roll_number;
      if (rawRoll !== undefined && rawRoll !== null && String(rawRoll).trim() !== "") {
        const normRoll = normalizeRollForComparison(String(rawRoll));
        const batchKey = `${classId}::${normRoll}`;
        if (batchRollSeen.has(batchKey)) {
          return mobileError(
            `সারি ${i + 1}: একই ব্যাচে জামাতে ডুপ্লিকেট রোল নম্বর "${rawRoll}" পাওয়া গেছে।`,
            409,
            "DUPLICATE_ROLL"
          );
        }
        batchRollSeen.add(batchKey);

        const conflict = findRollConflict({
          classId,
          rollNumber: String(rawRoll),
          sqlStudents: existingStudents || [],
          metaProfiles: mergedMetaProfiles,
        });
        if (!conflict.available) {
          return mobileError(
            `সারি ${i + 1}: এই জামাতে রোল নম্বর "${rawRoll}" ইতিমধ্যে ব্যবহৃত হয়েছে।`,
            409,
            "DUPLICATE_ROLL"
          );
        }
      }

      sanitizedRows.push({ sqlRow: sqlPayload, metaPatch });
    }

    const { data, error } = await auth.adminClient
      .from("students")
      .insert(sanitizedRows.map((r) => r.sqlRow))
      .select("*, classes(id, name)");

    if (error) return mobileError(error.message, 400, "BULK_INSERT_ERROR");

    const inserted: any[] = Array.isArray(data) ? data : [];

    // Hydrate metadata profiles (with sequential official IDs) and current-session enrollments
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

    const allKnown = [...(existingStudents || []), ...inserted];
    const currentSession = Array.isArray(meta.sessions)
      ? meta.sessions.find((s: any) => s?.is_current)
      : null;
    const enrollments: any[] = Array.isArray(meta.enrollments) ? [...meta.enrollments] : [];
    const nowIso = new Date().toISOString();
    const today = toDhakaDateString();

    for (let i = 0; i < inserted.length; i++) {
      const row = inserted[i];
      const patch = sanitizedRows[i]?.metaPatch || {};
      const studentId = String(row.id);
      const officialId = generateNextUniqueStudentId(allKnown, row, prefix || "", usedIds, {
        idYearFormat: (meta as any)?.id_year_format,
      });

      profiles[studentId] = {
        ...(profiles[studentId] || {}),
        ...patch,
        student_id: officialId,
        student_id_code: officialId,
        class_id: row.class_id || undefined,
        class_name: row.class_name || row.classes?.name || undefined,
        roll_number: row.roll_number || undefined,
        student_status: String(patch.student_status || "ACTIVE"),
        admission_date: String(patch.admission_date || today),
        updated_at: nowIso,
      };

      if (currentSession && row.class_id) {
        enrollments.push({
          id: `enr_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
          madrasa_id: tenant,
          student_id: studentId,
          session_id: currentSession.id,
          class_id: row.class_id,
          roll_number: row.roll_number || "",
          status: "ACTIVE",
          created_at: nowIso,
        });
      }
    }

    meta.student_profiles = profiles;
    if (currentSession) {
      meta.enrollments = enrollments;
    }

    const saved = await saveMadrasaMetadata(tenant, meta);
    if (!saved) {
      // HARD DELETE (FOLLOWUP171C): compensating rollback of newly bulk-inserted rows when metadata save fails.
      const insertedIds = inserted.map((r) => r.id).filter(Boolean);
      if (insertedIds.length > 0) {
        await auth.adminClient
          .from("students")
          .delete()
          .eq("madrasa_id", tenant)
          .in("id", insertedIds);
      }
      return mobileError(
        "শিক্ষার্থীদের প্রোফাইল মেটাডেটা সংরক্ষণ করা যায়নি; বাল্ক সংযোজন রোলব্যাক করা হয়েছে।",
        500,
        "STORE_WRITE_FAILED"
      );
    }

    return mobileSuccess(
      { insertedCount: inserted.length, students: inserted },
      `${inserted.length} জন শিক্ষার্থী সফলভাবে যোগ করা হয়েছে।`,
      undefined,
      201,
      req
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
