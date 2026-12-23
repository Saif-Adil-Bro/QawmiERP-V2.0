import { NextRequest } from "next/server";
import { authenticateMobileRequest, mobileError, mobileSuccess } from "@/lib/mobile-api";
import { readJsonStore, writeJsonStore } from "@/lib/madrasa-store";
import { NOORANI_TAKHTIS, MAKHRAJ_LIST } from "@/lib/noorani-utils";
import {
  getModuleClassScope,
  isClassInModuleScope,
  NOORANI_OUT_OF_SCOPE_ERROR_BN,
} from "@/lib/module-scope";
import { resolveMobileTeacherScope } from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const VALID_EVALUATION_STATUSES = new Set([
  "BEGINNER",
  "IN_PROGRESS",
  "READY_FOR_NAZERA",
  "COMPLETED",
]);

const NOORANI_ALLOWED_KEYS = new Set([
  "student_id",
  "currentTakhtiId",
  "completedTakhtis",
  "makhrajWeaknesses",
  "evaluationStatus",
  "teacherNotes",
]);

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "hifzRead",
    requireWrite: false,
    allowPortalRoles: true,
  });
  if (!auth.ok) return auth.response;

  const tenant = auth.ctx.madrasaId;
  const db = auth.adminClient;
  const { searchParams } = new URL(req.url);
  const studentId = (searchParams.get("student_id") || "").trim();

  const teacherScope = await resolveMobileTeacherScope(db, tenant, auth.ctx, {
    includePortalScope: true,
  });
  if (
    auth.ctx.isPortalUser &&
    (!auth.ctx.permCtx ||
      auth.ctx.permCtx.status !== "ACTIVE" ||
      auth.ctx.userRow?.madrasa_id !== tenant ||
      !teacherScope.isTeacherScoped)
  ) {
    return mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");
  }

  const store = await readJsonStore(tenant, "meta");
  const progressMap = (store.noorani_progress || {}) as Record<string, any>;
  const curriculum = { takhtis: NOORANI_TAKHTIS, makharij: MAKHRAJ_LIST };

  if (studentId) {
    const { data: stRow, error: stErr } = await db
      .from("students")
      .select("id, class_id")
      .eq("madrasa_id", tenant)
      .eq("id", studentId)
      .maybeSingle();
    if (stErr) return mobileError("শিক্ষার্থী যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");
    if (!stRow) return mobileError("শিক্ষার্থী এই মাদ্রাসায় পাওয়া যায়নি।", 404, "NOT_FOUND");
    if (
      teacherScope.isTeacherScoped &&
      (!stRow.class_id || !teacherScope.allowedClassIds.has(String(stRow.class_id)))
    ) {
      return mobileError("এই শিক্ষার্থীর নূরানী তথ্য দেখার অনুমতি আপনার নেই।", 403, "CLASS_SCOPE_DENIED");
    }

    return mobileSuccess(
      {
        curriculum,
        progress: progressMap[studentId] || null,
      },
      "Success",
      undefined,
      200,
      req
    );
  }

  // Scope progress_map strictly to tenant students (and teacher's assigned classes if teacher-scoped)
  let stQuery = db.from("students").select("id, class_id").eq("madrasa_id", tenant);
  if (teacherScope.isTeacherScoped) {
    const allowedIds = Array.from(teacherScope.allowedClassIds);
    if (allowedIds.length === 0) {
      return mobileSuccess({ curriculum, progress_map: {} }, "Success", undefined, 200, req);
    }
    stQuery = stQuery.in("class_id", allowedIds);
  }
  const { data: tenantStudents, error: listErr } = await stQuery;
  if (listErr) return mobileError("শিক্ষার্থী তালিকা যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");

  const visibleIds = new Set((tenantStudents || []).map((s: any) => String(s.id)));
  const scopedMap: Record<string, any> = {};
  for (const [sid, val] of Object.entries(progressMap)) {
    if (visibleIds.has(sid)) scopedMap[sid] = val;
  }

  return mobileSuccess(
    {
      curriculum,
      progress_map: scopedMap,
    },
    "Success",
    undefined,
    200,
    req
  );
}

export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "hifz",
    requireWrite: true,
    allowPortalRoles: true,
  });
  if (!auth.ok) return auth.response;

  const tenant = auth.ctx.madrasaId;
  const db = auth.adminClient;
  const teacherScope = await resolveMobileTeacherScope(db, tenant, auth.ctx, {
    includePortalScope: true,
  });
  if (
    auth.ctx.isPortalUser &&
    (!auth.ctx.permCtx ||
      auth.ctx.permCtx.status !== "ACTIVE" ||
      auth.ctx.userRow?.madrasa_id !== tenant ||
      !teacherScope.isTeacherScoped)
  ) {
    return mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");
  }

  try {
    const body = await req.json();
    if (!body || typeof body !== "object") {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }

    const forbidden = Object.keys(body).find((k) => !NOORANI_ALLOWED_KEYS.has(k));
    if (forbidden) {
      return mobileError(`অননুমোদিত ফিল্ড গ্রহণযোগ্য নয়: ${forbidden}`, 400, "FORBIDDEN_FIELD");
    }

    const studentId = String(body.student_id || "").trim();
    if (!studentId) {
      return mobileError("student_id আবশ্যক।", 400, "VALIDATION_ERROR");
    }

    const [{ data: stRow, error: stErr }, nooraniScope, store] = await Promise.all([
      db
        .from("students")
        .select("id, class_id")
        .eq("madrasa_id", tenant)
        .eq("id", studentId)
        .maybeSingle(),
      getModuleClassScope(tenant, "noorani"),
      readJsonStore(tenant, "meta"),
    ]);

    if (stErr) return mobileError("শিক্ষার্থী যাচাই করা যায়নি।", 503, "LOOKUP_FAILED");
    if (!stRow) {
      return mobileError("শিক্ষার্থী এই মাদ্রাসায় পাওয়া যায়নি।", 404, "INVALID_STUDENT");
    }
    if (
      teacherScope.isTeacherScoped &&
      (!stRow.class_id || !teacherScope.allowedClassIds.has(String(stRow.class_id)))
    ) {
      return mobileError(
        "এই জামাতের শিক্ষার্থীর নূরানী অগ্রগতি পরিবর্তনের অনুমতি আপনার নেই।",
        403,
        "CLASS_SCOPE_DENIED"
      );
    }
    if (nooraniScope !== null && !isClassInModuleScope(stRow.class_id, nooraniScope)) {
      return mobileError(NOORANI_OUT_OF_SCOPE_ERROR_BN, 403, "MODULE_SCOPE_DENIED");
    }

    const sanitized: Record<string, any> = {};
    if (body.currentTakhtiId !== undefined) {
      const tid = Number(body.currentTakhtiId);
      if (!Number.isInteger(tid) || tid < 1 || tid > NOORANI_TAKHTIS.length) {
        return mobileError("তখতি নম্বর সঠিক নয়।", 400, "VALIDATION_ERROR");
      }
      sanitized.currentTakhtiId = tid;
    }
    if (body.completedTakhtis !== undefined) {
      if (!Array.isArray(body.completedTakhtis)) {
        return mobileError("সম্পন্ন তখতির তালিকা সঠিক নয়।", 400, "VALIDATION_ERROR");
      }
      sanitized.completedTakhtis = Array.from(
        new Set(
          body.completedTakhtis
            .map((n: any) => Number(n))
            .filter((n: number) => Number.isInteger(n) && n >= 1 && n <= NOORANI_TAKHTIS.length)
        )
      );
    }
    if (body.makhrajWeaknesses !== undefined) {
      if (!Array.isArray(body.makhrajWeaknesses)) {
        return mobileError("মাখরাজ দুর্বলতার তালিকা সঠিক নয়।", 400, "VALIDATION_ERROR");
      }
      sanitized.makhrajWeaknesses = Array.from(
        new Set(
          body.makhrajWeaknesses
            .map((m: any) => Number(m))
            .filter((n: number) => Number.isInteger(n) && n >= 1 && n <= MAKHRAJ_LIST.length)
        )
      );
    }
    if (body.evaluationStatus !== undefined) {
      const st = String(body.evaluationStatus).trim();
      if (!VALID_EVALUATION_STATUSES.has(st)) {
        return mobileError("মূল্যায়ন স্ট্যাটাস সঠিক নয়।", 400, "VALIDATION_ERROR");
      }
      sanitized.evaluationStatus = st;
    }
    if (body.teacherNotes !== undefined) {
      sanitized.teacherNotes = String(body.teacherNotes || "").slice(0, 2000);
    }

    const progressMap = { ...(store.noorani_progress || {}) };
    progressMap[studentId] = {
      ...(progressMap[studentId] || {}),
      ...sanitized,
      studentId,
      student_id: studentId,
      updatedAt: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    store.noorani_progress = progressMap;
    const saved = await writeJsonStore(tenant, "meta", store);
    if (!saved) {
      return mobileError("নূরানী অগ্রগতি সংরক্ষণ করতে ব্যর্থ হয়েছে।", 500, "STORE_WRITE_FAILED");
    }

    return mobileSuccess(
      progressMap[studentId],
      "নূরানী অগ্রগতি সংরক্ষিত হয়েছে।",
      undefined,
      200,
      req
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
