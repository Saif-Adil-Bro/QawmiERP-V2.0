import { NextRequest } from "next/server";
import { mobileError, mobileSuccess } from "@/lib/mobile-api";
import {
  authenticateMobileMessaging,
  listMessages,
  sendMessage,
} from "@/lib/messaging";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateMobileMessaging(req, "read");
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    const { searchParams } = new URL(req.url);
    const cursor = searchParams.get("cursor");
    const limitParam = searchParams.get("limit");

    const limit = limitParam ? Number(limitParam) : 30;
    if (limitParam && (!Number.isFinite(limit) || limit < 1)) {
      return mobileError("অবৈধ limit প্যারামিটার।", 400, "VALIDATION_ERROR");
    }

    const res = await listMessages(auth.db, auth.actor, id, { cursor, limit });
    if (!res.ok) {
      return mobileError(res.error, res.status, res.code);
    }

    return mobileSuccess(
      res.data.items,
      "Success",
      {
        nextCursor: res.data.nextCursor,
        hasMore: res.data.hasMore,
        ...(res.data.migrationPending ? { migrationPending: true } : {}),
      },
      200,
      req,
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateMobileMessaging(req, "write");
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    let body: any;
    try {
      body = await req.json();
    } catch {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }

    // Server strictly derives sender_id & madrasa_id; client values ignored.
    const res = await sendMessage(auth.db, auth.actor, {
      conversationId: id,
      body: body.body ?? body.text ?? body.message,
      attachmentUrl: body.attachment_url ?? body.attachmentUrl,
      clientMessageId: body.client_message_id ?? body.clientMessageId,
    });

    if (!res.ok) {
      return mobileError(res.error, res.status, res.code);
    }

    return mobileSuccess(
      res.data.message,
      res.data.idempotent ? "বার্তা ইতিপূর্বে প্রেরিত হয়েছে।" : "বার্তা পাঠানো হয়েছে।",
      { idempotent: res.data.idempotent },
      res.data.idempotent ? 200 : 201,
      req,
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
