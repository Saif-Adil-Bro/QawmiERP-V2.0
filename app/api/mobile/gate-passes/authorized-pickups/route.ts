import { NextRequest } from "next/server";
import { mobileError, mobileSuccess } from "@/lib/mobile-api";
import { authenticateMobileGatePass } from "@/lib/mobile-gate-pass-auth";
import {
  getStudentSafetyAndHealthCore,
  maskAuthorizedPickupForViewer,
  saveAuthorizedPickupsCore,
} from "@/lib/gate-pass-service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileGatePass(req, "read");
  if (!auth.ok) return auth.response;

  try {
    const { searchParams } = new URL(req.url);
    const studentId = (
      searchParams.get("student_id") ||
      searchParams.get("studentId") ||
      ""
    ).trim();
    if (!studentId) {
      return mobileError("student_id আবশ্যক।", 400, "VALIDATION_ERROR");
    }

    const res = await getStudentSafetyAndHealthCore({
      madrasaId: auth.madrasaId,
      studentId,
      restrictedTeacherClassIds: auth.restrictedTeacherClassIds,
      db: auth.db,
    });
    if (!res.ok) {
      return mobileError(res.error, res.status, res.code);
    }

    const maskedPickups = res.authorizedPickups.map((p) =>
      maskAuthorizedPickupForViewer(p, auth.allowUnmaskedPii),
    );

    return mobileSuccess(
      {
        student_id: res.student.studentId,
        student_name: res.student.studentName || "",
        student_roll: res.student.studentRoll || null,
        class_name: res.student.className || "",
        authorized_pickups: maskedPickups,
      },
      "Success",
      { total: maskedPickups.length },
      200,
      req,
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

async function writeAuthorizedPickups(req: NextRequest) {
  const auth = await authenticateMobileGatePass(req, "approve");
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

    const studentId = String(body.student_id ?? body.studentId ?? "").trim();
    const pickups = body.pickups ?? body.authorized_pickups;

    const result = await saveAuthorizedPickupsCore({
      madrasaId: auth.madrasaId,
      studentId,
      pickups,
      actor: auth.actor,
      db: auth.db,
    });
    if (!result.success) {
      return mobileError(result.error, result.status, result.code);
    }

    const maskedPickups = result.data.map((p) =>
      maskAuthorizedPickupForViewer(p, auth.allowUnmaskedPii),
    );

    return mobileSuccess(
      {
        student_id: studentId,
        authorized_pickups: maskedPickups,
      },
      "অনুমোদিত পিক-আপ তালিকা সংরক্ষিত হয়েছে।",
      { total: maskedPickups.length },
      200,
      req,
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

export const PUT = writeAuthorizedPickups;
export const POST = writeAuthorizedPickups;
