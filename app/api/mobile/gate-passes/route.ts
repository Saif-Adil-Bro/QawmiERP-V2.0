import { NextRequest } from "next/server";
import { mobileError, mobileSuccess } from "@/lib/mobile-api";
import {
  authenticateMobileGatePass,
  verifyMobileGatePassOverride,
} from "@/lib/mobile-gate-pass-auth";
import {
  filterTodayGatePassesByClassScope,
  generateDailyGatePassCore,
  listTodayGatePassesCore,
  maskGatePassForViewer,
  verifyStudentInTenantWithProfile,
} from "@/lib/gate-pass-service";

export const dynamic = "force-dynamic";

const VALID_GATE_PASS_STATUSES = new Set(["WAITING", "PICKED_UP", "CANCELLED"]);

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
    const classId = (
      searchParams.get("class_id") ||
      searchParams.get("classId") ||
      ""
    ).trim();
    const statusFilter = (searchParams.get("status") || "").trim().toUpperCase();

    if (statusFilter && !VALID_GATE_PASS_STATUSES.has(statusFilter)) {
      return mobileError("অবৈধ গেট-পাস স্ট্যাটাস ফিল্টার।", 400, "VALIDATION_ERROR");
    }

    if (classId) {
      if (
        auth.restrictedTeacherClassIds !== null &&
        !auth.restrictedTeacherClassIds.has(classId)
      ) {
        return mobileError(
          "নির্ধারিত জামাতের বাইরের গেট পাস তালিকা দেখার অনুমতি আপনার নেই।",
          403,
          "CLASS_SCOPE_DENIED",
        );
      }
      const { data: clsRow } = await auth.db
        .from("classes")
        .select("id")
        .eq("id", classId)
        .eq("madrasa_id", auth.madrasaId)
        .maybeSingle();
      if (!clsRow) {
        return mobileError("জামাত এই মাদরাসায় পাওয়া যায়নি।", 404, "NOT_FOUND");
      }
    }

    if (studentId) {
      const studentCheck = await verifyStudentInTenantWithProfile(
        auth.madrasaId,
        studentId,
        auth.db,
      );
      if (!studentCheck.exists) {
        return mobileError("শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।", 404, "NOT_FOUND");
      }
      if (
        auth.restrictedTeacherClassIds !== null &&
        (!studentCheck.classId || !auth.restrictedTeacherClassIds.has(studentCheck.classId))
      ) {
        return mobileError(
          "নির্ধারিত জামাতের বাইরের শিক্ষার্থীর গেট পাস দেখার অনুমতি আপনার নেই।",
          403,
          "CLASS_SCOPE_DENIED",
        );
      }
    }

    const { date, passes: rawPasses } = await listTodayGatePassesCore({
      madrasaId: auth.madrasaId,
      restrictedTeacherClassIds: auth.restrictedTeacherClassIds,
      db: auth.db,
    });

    let passes = rawPasses;
    if (classId) {
      passes = await filterTodayGatePassesByClassScope(
        auth.madrasaId,
        passes,
        new Set([classId]),
        auth.db,
      );
    }
    if (studentId) {
      passes = passes.filter((p) => String(p.studentId || "").trim() === studentId);
    }
    if (statusFilter) {
      passes = passes.filter((p) => p.status === statusFilter);
    }

    const masked = passes.map((p) => maskGatePassForViewer(p, auth.allowUnmaskedPii));

    return mobileSuccess(
      masked,
      "Success",
      { date, total: masked.length },
      200,
      req,
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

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

    const studentId = String(body.student_id ?? body.studentId ?? "").trim();
    const authorizedPickupId = String(
      body.authorized_pickup_id ?? body.authorizedPickupId ?? "",
    ).trim();

    const rawPickup = body.pickup_person ?? body.pickupPerson;
    const pickupPerson =
      rawPickup && typeof rawPickup === "object" && !Array.isArray(rawPickup)
        ? {
            name: rawPickup.name,
            relation: rawPickup.relation,
            phone: rawPickup.phone,
            photoUrl: rawPickup.photoUrl ?? rawPickup.photo_url,
          }
        : undefined;

    const rawOverride = body.override;
    const override =
      rawOverride && typeof rawOverride === "object" && !Array.isArray(rawOverride)
        ? {
            allowUnauthorized: Boolean(
              rawOverride.allowUnauthorized ?? rawOverride.allow_unauthorized,
            ),
            reason: String(rawOverride.reason ?? "").trim(),
          }
        : undefined;

    const notes = typeof body.notes === "string" ? body.notes : undefined;
    const bodyStepUpToken = body.stepUpToken ?? body.step_up_token;

    // Client-supplied studentName/studentRoll/className/actorName are intentionally ignored.
    const result = await generateDailyGatePassCore({
      madrasaId: auth.madrasaId,
      studentId,
      authorizedPickupId: authorizedPickupId || undefined,
      pickupPerson,
      notes,
      override,
      restrictedTeacherClassIds: auth.restrictedTeacherClassIds,
      actor: auth.actor,
      db: auth.db,
      verifyOverrideAuth: () =>
        verifyMobileGatePassOverride({
          req,
          ctx: auth.ctx,
          roles: auth.actor.roles,
          deniedPermissions: auth.actor.deniedPermissions || [],
          bodyStepUpToken,
        }),
    });

    if (!result.success) {
      return mobileError(
        result.error,
        result.status,
        result.code,
        result.stepUpRequired
          ? {
              stepUpRequired: true,
              actionScope: result.actionScope || "gate_pass.override",
            }
          : undefined,
      );
    }

    const masked = maskGatePassForViewer(result.data, auth.allowUnmaskedPii);
    return mobileSuccess(
      masked,
      result.idempotent
        ? "আজকের সক্রিয় গেট পাস বিদ্যমান রয়েছে।"
        : "গেট পাস তৈরি হয়েছে।",
      { idempotent: result.idempotent },
      result.idempotent ? 200 : 201,
      req,
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
