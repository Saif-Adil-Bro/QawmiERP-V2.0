import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
} from "@/lib/mobile-api";
import { getMadrasaMetadata } from "@/lib/sessions";
import { toDhakaDateString } from "@/lib/date-utils";
import { parseFaceScanStudentId, parseIdCardQrToken } from "@/lib/portal/teacher-home";
import { resolvePortalTeacherStudentIds } from "@/lib/mobile-hr-guard";
import type { StudentIDCard } from "@/lib/id-card-management";

export const dynamic = "force-dynamic";

/**
 * Scan hajira: student ID-card QR (or on-device face match, `mode: "face"`
 * + `student_id`) -> today's attendance (Present).
 *
 * Web ID cards encode `{origin}/verify/{verification_id}`; the app sends
 * the raw scanned payload as `qr_payload` (a bare verification token is
 * also accepted for typed fallback). Card numbers are never accepted —
 * they are guessable serials, same rule as the public verify page.
 *
 * Scope: portal teachers may only mark students of their own classes
 * (same roster resolver as bulk attendance); non-portal staff stay
 * tenant-scoped. A student already marked today is reported with
 * `already_marked: true` and the existing status — scan never
 * overwrites an earlier mark (e.g. an approved Leave).
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "attendance",
    requireWrite: true,
    allowPortalRoles: true,
    requiredPermissions: ["attendance.create"],
  });
  if (!auth.ok) return auth.response;

  let teacherScopeIds: Set<string> | null = null;
  if (auth.ctx.isPortalUser) {
    teacherScopeIds = await resolvePortalTeacherStudentIds(auth).catch(
      () => null,
    );
    if (!teacherScopeIds) {
      return mobileError(
        "পোর্টালের নির্দিষ্ট API ব্যবহার করুন।",
        403,
        "PORTAL_SCOPE_REQUIRED",
      );
    }
  }

  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }
    const mode = String(body.mode ?? "qr").trim().toLowerCase();
    const tenant = auth.ctx.madrasaId;
    const today = toDhakaDateString();
    let targetStudentId: string;
    let studentIdCode: string | null = null;
    let scanNote = "QR scan";

    if (mode === "face") {
      // Face scan: the phone matched the face ON DEVICE against the
      // teacher's own roster; the server never trusts that match for
      // scope — it re-checks own-class + tenant + active status below.
      const faceStudentId = parseFaceScanStudentId(
        body.student_id ?? body.studentId,
      );
      if (!faceStudentId) {
        return mobileError(
          "শিক্ষার্থী শনাক্ত করা যায়নি।",
          400,
          "INVALID_STUDENT_ID",
        );
      }
      if (teacherScopeIds && !teacherScopeIds.has(faceStudentId)) {
        return mobileError(
          "নির্ধারিত জামাতের বাইরের শিক্ষার্থীর হাজিরা দেওয়া যাবে না।",
          403,
          "CLASS_SCOPE_FORBIDDEN",
        );
      }
      targetStudentId = faceStudentId;
      scanNote = "Face scan";
    } else if (mode === "qr") {
      const token = parseIdCardQrToken(
        body.qr_payload ?? body.qrPayload ?? body.verification_id ?? body.token,
      );
      if (!token) {
        return mobileError(
          "QR কোডটি শিক্ষার্থীর আইডি কার্ডের নয়। আবার স্ক্যান করুন।",
          400,
          "INVALID_QR_PAYLOAD",
        );
      }
      // ID cards live in merged madrasa metadata (same store the web ID
      // card page and /verify read); never a dedicated column alone.
      const store = await getMadrasaMetadata(tenant);
      const cards: StudentIDCard[] = Array.isArray(store.id_cards)
        ? store.id_cards
        : [];
      const card = cards.find(
        (c) =>
          typeof c?.verification_id === "string" &&
          c.verification_id === token &&
          (!c.madrasa_id || c.madrasa_id === tenant),
      );
      if (!card) {
        return mobileError(
          "এই QR কোডের শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।",
          404,
          "CARD_NOT_FOUND",
        );
      }
      const cardStatus =
        String(card.status || "").toUpperCase() === "ACTIVE" &&
        card.expiry_date &&
        card.expiry_date < today
          ? "EXPIRED"
          : String(card.status || "").toUpperCase();
      if (cardStatus !== "ACTIVE") {
        return mobileError(
          "আইডি কার্ডটি সচল নয়। অফিসে যোগাযোগ করুন।",
          409,
          "CARD_NOT_ACTIVE",
        );
      }
      targetStudentId = String(card.student_id);
      studentIdCode = card.snapshot?.student_id_code ?? null;
    } else {
      return mobileError("অবৈধ স্ক্যান মোড।", 400, "INVALID_SCAN_MODE");
    }

    const { data: student, error: stuErr } = await auth.adminClient
      .from("students")
      // NOTE: students has no student_status column (status lives in
      // madrasa metadata student_profiles); selecting it made every
      // scan fail with DB_QUERY_ERROR. deleted_at is the column.
      .select("id, first_name, last_name, roll_number, class_id, photo_url, deleted_at, classes(id, name)")
      .eq("id", targetStudentId)
      .eq("madrasa_id", tenant)
      .maybeSingle();
    if (stuErr) {
      return mobileError("শিক্ষার্থী যাচাই করা যায়নি।", 500, "DB_QUERY_ERROR");
    }
    if (!student) {
      return mobileError(
        mode === "face"
          ? "শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।"
          : "এই QR কোডের শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।",
        404,
        mode === "face" ? "STUDENT_NOT_FOUND" : "CARD_NOT_FOUND",
      );
    }
    const metaStore = await getMadrasaMetadata(tenant).catch(() => null);
    const profileStatus =
      metaStore?.student_profiles?.[String(student.id)]?.student_status;
    if (
      student.deleted_at ||
      (profileStatus &&
        !["ACTIVE", "IRREGULAR"].includes(String(profileStatus).toUpperCase()))
    ) {
      return mobileError(
        "শিক্ষার্থীটি বর্তমানে সক্রিয় নয়।",
        409,
        "STUDENT_NOT_ACTIVE",
      );
    }
    if (teacherScopeIds && !teacherScopeIds.has(String(student.id))) {
      return mobileError(
        "নির্ধারিত জামাতের বাইরের শিক্ষার্থীর হাজিরা দেওয়া যাবে না।",
        403,
        "CLASS_SCOPE_FORBIDDEN",
      );
    }

    const classRow = Array.isArray(student.classes)
      ? student.classes[0]
      : student.classes;
    const studentDto = {
      id: student.id,
      full_name: [student.first_name, student.last_name]
        .filter(Boolean)
        .join(" ")
        .trim(),
      roll_number: student.roll_number ?? null,
      class_id: student.class_id ?? null,
      class_name: classRow?.name ?? null,
      photo_url: student.photo_url ?? null,
      student_id_code: studentIdCode,
    };

    const { data: existing, error: exErr } = await auth.adminClient
      .from("attendance")
      .select("id, status, date, notes")
      .eq("madrasa_id", tenant)
      .eq("student_id", student.id)
      .eq("date", today)
      .maybeSingle();
    if (exErr) {
      return mobileError("হাজিরা যাচাই করা যায়নি।", 500, "DB_QUERY_ERROR");
    }
    if (existing) {
      return mobileSuccess(
        {
          already_marked: true,
          date: today,
          status: existing.status,
          student: studentDto,
          attendance: existing,
        },
        "আজকের হাজিরা আগেই দেওয়া হয়েছে।",
        undefined,
        200,
        req,
      );
    }

    const { data: inserted, error: insErr } = await auth.adminClient
      .from("attendance")
      .insert({
        madrasa_id: tenant,
        student_id: student.id,
        date: today,
        status: "Present",
        notes: scanNote,
      })
      .select("id, status, date, notes")
      .single();
    if (insErr || !inserted) {
      // A concurrent scan may have won the insert; report it as already
      // marked instead of a raw DB error.
      const { data: raced } = await auth.adminClient
        .from("attendance")
        .select("id, status, date, notes")
        .eq("madrasa_id", tenant)
        .eq("student_id", student.id)
        .eq("date", today)
        .maybeSingle();
      if (raced) {
        return mobileSuccess(
          {
            already_marked: true,
            date: today,
            status: raced.status,
            student: studentDto,
            attendance: raced,
          },
          "আজকের হাজিরা আগেই দেওয়া হয়েছে।",
          undefined,
          200,
          req,
        );
      }
      return mobileError("হাজিরা সংরক্ষণ হয়নি।", 500, "ATTENDANCE_SAVE_ERROR");
    }

    // Guardian push, same as bulk attendance — fail-soft.
    try {
      const { notifyAttendanceGuardians } = await import(
        "@/lib/notifications/attendance-push"
      );
      await notifyAttendanceGuardians({
        madrasaId: tenant,
        date: today,
        actorId: auth.ctx.userId || null,
        entries: [
          {
            studentId: student.id,
            status: "Present",
            previousStatus: null,
          },
        ],
      });
    } catch {
      // push is best-effort; attendance is already saved
    }

    return mobileSuccess(
      {
        already_marked: false,
        date: today,
        status: "Present",
        student: studentDto,
        attendance: inserted,
      },
      "হাজিরা দেওয়া হয়েছে।",
      undefined,
      201,
      req,
    );
  } catch {
    return mobileError("সার্ভার ত্রুটি হয়েছে।", 500, "INTERNAL_ERROR");
  }
}
