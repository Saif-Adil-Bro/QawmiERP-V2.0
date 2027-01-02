import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
} from "@/lib/mobile-api";
import { parseFaceScanStudentId } from "@/lib/portal/teacher-home";
import { resolvePortalTeacherStudentIds } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

/**
 * Face embedding sync (FOLLOWUP177): numeric on-device face vectors only —
 * never raw photos — so camera-enrolled faces sync across all teachers'
 * phones in the same madrasa and survive logout/reinstall.
 *
 * Scope: portal teachers may only read/write embeddings for students of
 * their own classes (same roster resolver as scan attendance); non-portal
 * staff stay tenant-scoped. Delta sync via `updated_since` also returns
 * soft-delete tombstones (`deleted_at` set) so other phones drop them.
 *
 * Fail-soft: before the FOLLOWUP177 migration is applied the table does
 * not exist (PostgreSQL 42P01) — GET returns empty `items` instead of
 * crashing the portal, DELETE is a no-op success, POST reports 503 so
 * the app can retry later.
 */

const TABLE = "student_face_embeddings";
const SELECT_COLUMNS =
  "student_id, engine_version, source, sample_index, vector_json, updated_at, deleted_at";
const MAX_ENGINE_VERSION_LENGTH = 40;
const MAX_VECTOR_JSON_LENGTH = 16384;
const MIN_VECTOR_DIMENSIONS = 64;
const MAX_VECTOR_DIMENSIONS = 512;

type AuthOk = {
  ok: true;
  ctx: { isPortalUser: boolean; madrasaId: string; userId: string };
  adminClient: any;
};

/**
 * Own-class student ids for portal teachers; null means tenant scope
 * (non-portal staff). Returns "forbidden" when a portal user is not an
 * active teacher of this tenant.
 */
async function resolveScope(
  auth: AuthOk,
): Promise<Set<string> | null | "forbidden"> {
  if (!auth.ctx.isPortalUser) return null;
  const scope = await resolvePortalTeacherStudentIds(auth as any).catch(
    () => null,
  );
  return scope ?? "forbidden";
}

function scopeRequiredError() {
  return mobileError(
    "পোর্টালের নির্দিষ্ট API ব্যবহার করুন।",
    403,
    "PORTAL_SCOPE_REQUIRED",
  );
}

function classScopeError() {
  return mobileError(
    "নির্ধারিত জামাতের বাইরের শিক্ষার্থীর ফেস তথ্য ব্যবহার করা যাবে না।",
    403,
    "CLASS_SCOPE_FORBIDDEN",
  );
}

function parseEngineVersion(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return v.length >= 1 && v.length <= MAX_ENGINE_VERSION_LENGTH ? v : null;
}

/** Comma-separated float vector: 64..512 finite numbers, nothing else. */
function isValidVectorJson(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > MAX_VECTOR_JSON_LENGTH) return false;
  const parts = value.split(",");
  if (
    parts.length < MIN_VECTOR_DIMENSIONS ||
    parts.length > MAX_VECTOR_DIMENSIONS
  ) {
    return false;
  }
  return parts.every((part) => {
    const token = part.trim();
    return token.length > 0 && Number.isFinite(Number(token));
  });
}

function isMissingTableError(error: any): boolean {
  return error?.code === "42P01";
}

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "attendance",
    requireWrite: false,
    allowPortalRoles: true,
  });
  if (!auth.ok) return auth.response;

  const teacherScopeIds = await resolveScope(auth as AuthOk);
  if (teacherScopeIds === "forbidden") return scopeRequiredError();

  const params = req.nextUrl.searchParams;
  const engineVersion = parseEngineVersion(params.get("engine_version"));
  if (!engineVersion) {
    return mobileError(
      "ফেস ইঞ্জিনের সংস্করণ সঠিক নয়।",
      400,
      "INVALID_ENGINE_VERSION",
    );
  }

  const empty = () =>
    mobileSuccess(
      { server_time: new Date().toISOString(), items: [] },
      "Success",
      undefined,
      200,
      req,
    );
  if (teacherScopeIds && teacherScopeIds.size === 0) return empty();

  try {
    let query = auth.adminClient
      .from(TABLE)
      .select(SELECT_COLUMNS)
      .eq("madrasa_id", auth.ctx.madrasaId)
      .eq("engine_version", engineVersion);
    if (teacherScopeIds) {
      query = query.in("student_id", Array.from(teacherScopeIds));
    }
    const updatedSinceRaw = params.get("updated_since");
    const updatedSince =
      updatedSinceRaw && !Number.isNaN(Date.parse(updatedSinceRaw))
        ? new Date(updatedSinceRaw).toISOString()
        : null;
    // Delta sync returns tombstones too; full sync only live rows.
    query = updatedSince
      ? query.gt("updated_at", updatedSince)
      : query.is("deleted_at", null);

    const { data, error } = await query;
    if (error) {
      if (isMissingTableError(error)) return empty();
      return mobileError("ফেস তথ্য লোড করা যায়নি।", 500, "DB_QUERY_ERROR");
    }
    return mobileSuccess(
      { server_time: new Date().toISOString(), items: data ?? [] },
      "Success",
      undefined,
      200,
      req,
    );
  } catch {
    return mobileError("সার্ভার ত্রুটি হয়েছে।", 500, "INTERNAL_ERROR");
  }
}

export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "attendance",
    requireWrite: true,
    allowPortalRoles: true,
    requiredPermissions: ["attendance.create"],
  });
  if (!auth.ok) return auth.response;

  const teacherScopeIds = await resolveScope(auth as AuthOk);
  if (teacherScopeIds === "forbidden") return scopeRequiredError();

  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }

    const studentId = parseFaceScanStudentId(body.student_id);
    if (!studentId) {
      return mobileError("শিক্ষার্থী শনাক্ত করা যায়নি।", 400, "INVALID_STUDENT_ID");
    }
    if (teacherScopeIds && !teacherScopeIds.has(studentId)) {
      return classScopeError();
    }

    const engineVersion = parseEngineVersion(body.engine_version);
    if (!engineVersion) {
      return mobileError(
        "ফেস ইঞ্জিনের সংস্করণ সঠিক নয়।",
        400,
        "INVALID_ENGINE_VERSION",
      );
    }
    const source = body.source;
    if (source !== "camera" && source !== "profile_photo") {
      return mobileError("ফেস তথ্যের উৎস সঠিক নয়।", 400, "INVALID_SOURCE");
    }
    const sampleIndex = body.sample_index;
    if (
      typeof sampleIndex !== "number" ||
      !Number.isInteger(sampleIndex) ||
      sampleIndex < 1 ||
      sampleIndex > 3
    ) {
      return mobileError("নমুনার নম্বর সঠিক নয়।", 400, "INVALID_SAMPLE_INDEX");
    }
    if (!isValidVectorJson(body.vector_json)) {
      return mobileError("ফেস তথ্য সঠিক নয়।", 400, "INVALID_VECTOR");
    }

    const { data: student, error: stuErr } = await auth.adminClient
      .from("students")
      .select("id")
      .eq("id", studentId)
      .eq("madrasa_id", auth.ctx.madrasaId)
      .maybeSingle();
    if (stuErr) {
      return mobileError("শিক্ষার্থী যাচাই করা যায়নি।", 500, "DB_QUERY_ERROR");
    }
    if (!student) {
      return mobileError(
        "শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।",
        404,
        "STUDENT_NOT_FOUND",
      );
    }

    const updatedAt = new Date().toISOString();
    const { error } = await auth.adminClient.from(TABLE).upsert(
      {
        madrasa_id: auth.ctx.madrasaId,
        student_id: studentId,
        engine_version: engineVersion,
        source,
        sample_index: sampleIndex,
        vector_json: body.vector_json,
        created_by: auth.ctx.userId || null,
        deleted_at: null,
        updated_at: updatedAt,
      },
      {
        onConflict:
          "madrasa_id,student_id,engine_version,source,sample_index",
      },
    );
    if (error) {
      if (isMissingTableError(error)) {
        return mobileError(
          "ফেস সিঙ্ক এখনো চালু হয়নি। পরে আবার চেষ্টা করুন।",
          503,
          "FACE_EMBEDDINGS_UNAVAILABLE",
        );
      }
      return mobileError("ফেস তথ্য সংরক্ষণ হয়নি।", 500, "DB_QUERY_ERROR");
    }
    return mobileSuccess(
      { student_id: studentId, sample_index: sampleIndex, updated_at: updatedAt },
      "সংরক্ষিত",
      undefined,
      200,
      req,
    );
  } catch {
    return mobileError("সার্ভার ত্রুটি হয়েছে।", 500, "INTERNAL_ERROR");
  }
}

export async function DELETE(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "attendance",
    requireWrite: true,
    allowPortalRoles: true,
    requiredPermissions: ["attendance.create"],
  });
  if (!auth.ok) return auth.response;

  const teacherScopeIds = await resolveScope(auth as AuthOk);
  if (teacherScopeIds === "forbidden") return scopeRequiredError();

  const params = req.nextUrl.searchParams;
  const studentId = parseFaceScanStudentId(params.get("student_id"));
  if (!studentId) {
    return mobileError("শিক্ষার্থী শনাক্ত করা যায়নি।", 400, "INVALID_STUDENT_ID");
  }
  if (teacherScopeIds && !teacherScopeIds.has(studentId)) {
    return classScopeError();
  }
  const engineVersionRaw = params.get("engine_version");
  const engineVersion =
    engineVersionRaw === null ? null : parseEngineVersion(engineVersionRaw);
  if (engineVersionRaw !== null && !engineVersion) {
    return mobileError(
      "ফেস ইঞ্জিনের সংস্করণ সঠিক নয়।",
      400,
      "INVALID_ENGINE_VERSION",
    );
  }

  try {
    const now = new Date().toISOString();
    let query = auth.adminClient
      .from(TABLE)
      .update({ deleted_at: now, updated_at: now })
      .eq("madrasa_id", auth.ctx.madrasaId)
      .eq("student_id", studentId);
    if (engineVersion) query = query.eq("engine_version", engineVersion);

    const { error } = await query;
    if (error && !isMissingTableError(error)) {
      return mobileError("ফেস তথ্য মুছে ফেলা যায়নি।", 500, "DB_QUERY_ERROR");
    }
    return mobileSuccess(
      { student_id: studentId, deleted: true },
      "মুছে ফেলা হয়েছে",
      undefined,
      200,
      req,
    );
  } catch {
    return mobileError("সার্ভার ত্রুটি হয়েছে।", 500, "INTERNAL_ERROR");
  }
}
