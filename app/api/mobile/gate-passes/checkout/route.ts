import { NextRequest } from "next/server";
import { mobileError, mobileSuccess } from "@/lib/mobile-api";
import { authenticateMobileGatePass } from "@/lib/mobile-gate-pass-auth";
import {
  executeGatePassCheckoutCore,
  maskGatePassForViewer,
} from "@/lib/gate-pass-service";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = await authenticateMobileGatePass(req, "write");
  if (!auth.ok) return auth.response;

  try {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }

    const passCode = String(body.pass_code ?? body.passCode ?? "").trim();
    if (!passCode) {
      return mobileError("গেট পাস কোড আবশ্যক।", 400, "VALIDATION_ERROR");
    }

    // Actor name is strictly server-derived; client-supplied teacherName/verifiedByTeacher ignored.
    const result = await executeGatePassCheckoutCore({
      madrasaId: auth.madrasaId,
      passCode,
      teacherName: auth.actorName,
      actorId: auth.actor.userId || null,
      actorEmail: auth.actor.email || null,
      actorRole: auth.actor.role || null,
      restrictedTeacherClassIds: auth.restrictedTeacherClassIds,
      db: auth.db,
    });

    if (!result.success) {
      return mobileError(
        result.error,
        result.status,
        result.code,
        result.retryAfterSec !== undefined
          ? { retryAfterSec: result.retryAfterSec }
          : undefined,
      );
    }

    const masked = maskGatePassForViewer(result.pass, auth.allowUnmaskedPii);
    return mobileSuccess(
      masked,
      "গেট পাস চেক-আউট সম্পন্ন হয়েছে।",
      undefined,
      200,
      req,
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
