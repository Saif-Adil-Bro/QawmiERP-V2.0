import { NextRequest } from "next/server";
import { mobileError, mobileSuccess } from "@/lib/mobile-api";
import {
  authenticateMobileMessaging,
  findOrCreateConversation,
  listConversations,
} from "@/lib/messaging";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileMessaging(req, "read");
  if (!auth.ok) return auth.response;

  try {
    const { searchParams } = new URL(req.url);
    const cursor = searchParams.get("cursor");
    const limitParam = searchParams.get("limit");
    const studentId =
      searchParams.get("student_id") || searchParams.get("studentId") || undefined;
    const type =
      searchParams.get("type") ||
      searchParams.get("conversation_type") ||
      undefined;

    const limit = limitParam ? Number(limitParam) : 20;
    if (limitParam && (!Number.isFinite(limit) || limit < 1)) {
      return mobileError("অবৈধ limit প্যারামিটার।", 400, "VALIDATION_ERROR");
    }

    const res = await listConversations(auth.db, auth.actor, {
      cursor,
      limit,
      studentId,
      type,
    });
    if (!res.ok) {
      return mobileError(res.error, res.status, res.code);
    }

    return mobileSuccess(
      res.data.items,
      "Success",
      {
        nextCursor: res.data.nextCursor,
        hasMore: res.data.hasMore,
        totalUnread: res.data.totalUnread,
        ...(res.data.migrationPending ? { migrationPending: true } : {}),
      },
      200,
      req,
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

export async function POST(req: NextRequest) {
  const auth = await authenticateMobileMessaging(req, "write");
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

    const rawStudentId = body.student_id ?? body.studentId;
    if (typeof rawStudentId !== "string" || !rawStudentId.trim()) {
      return mobileError("student_id আবশ্যক।", 400, "VALIDATION_ERROR");
    }

    const rawTeacherUserId = body.teacher_user_id ?? body.teacherUserId;
    if (
      rawTeacherUserId !== undefined &&
      rawTeacherUserId !== null &&
      typeof rawTeacherUserId !== "string"
    ) {
      return mobileError("teacher_user_id টেক্সট ফরম্যাটে হতে হবে।", 400, "VALIDATION_ERROR");
    }

    // Client-supplied sender_id / user_id / madrasa_id / role are intentionally ignored.
    const res = await findOrCreateConversation(auth.db, auth.actor, {
      studentId: rawStudentId.trim(),
      // `conversation_type` accepted as an alias key; a missing type is
      // inferred server-side from teacher_user_id presence.
      type: body.type ?? body.conversation_type ?? body.conversationType,
      teacherUserId: rawTeacherUserId,
      subject: body.subject,
    });

    if (!res.ok) {
      return mobileError(res.error, res.status, res.code);
    }

    return mobileSuccess(
      res.data.conversation,
      res.data.created ? "কথোপকথন তৈরি হয়েছে।" : "বিদ্যমান কথোপকথন পাওয়া গেছে।",
      { created: res.data.created },
      res.data.created ? 201 : 200,
      req,
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
