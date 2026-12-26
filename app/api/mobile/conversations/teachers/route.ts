import { NextRequest } from "next/server";
import { mobileError, mobileSuccess } from "@/lib/mobile-api";
import {
  authenticateMobileMessaging,
  listEligibleTeachersForStudent,
} from "@/lib/messaging";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileMessaging(req, "read");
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

    const res = await listEligibleTeachersForStudent(auth.db, auth.actor, studentId);
    if (!res.ok) {
      return mobileError(res.error, res.status, res.code);
    }

    return mobileSuccess(
      res.data,
      "Success",
      { total: res.data.length },
      200,
      req,
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
