import { NextRequest } from "next/server";
import { mobileError, mobileSuccess } from "@/lib/mobile-api";
import {
  authenticateMobileMessaging,
  markConversationRead,
} from "@/lib/messaging";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateMobileMessaging(req, "read");
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    let body: Record<string, any> = {};
    const rawText = await req.text();
    if (rawText.trim()) {
      try {
        const parsed = JSON.parse(rawText);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
        }
        body = parsed;
      } catch {
        return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
      }
    }

    const res = await markConversationRead(auth.db, auth.actor, {
      conversationId: id,
      lastReadMessageId: body.last_read_message_id ?? body.lastReadMessageId,
    });

    if (!res.ok) {
      return mobileError(res.error, res.status, res.code);
    }

    return mobileSuccess(
      res.data,
      "পঠিত হিসেবে চিহ্নিত করা হয়েছে।",
      undefined,
      200,
      req,
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
