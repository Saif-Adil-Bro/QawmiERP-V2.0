import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
} from "@/lib/mobile-api";
import {
  isFcmConfigured,
  sendFcmV1ToToken,
  verifyFcmOAuthAccess,
} from "@/lib/notifications/fcm";
import { deleteInvalidDeviceTokens } from "@/lib/notifications/channels";
import {
  checkPushTestRateLimit,
  loadOwnActiveDeviceTokens,
} from "@/lib/notifications/push-diagnostics";

/**
 * POST /api/mobile/push-tokens/test — push diagnostic for the signed-in user.
 *
 * Auth: x-api-key + Authorization: Bearer <jwt> (portal roles allowed).
 * Sends a test push to the caller's OWN active device tokens only and
 * reports exactly where the chain breaks:
 *
 *   data: {
 *     fcmConfigured: boolean,   // service account env parses
 *     oauthOk: boolean,         // fresh OAuth2 exchange with Google worked
 *     oauthErrorCode?: string,  // sanitized code when oauthOk is false
 *     tokenCount: number,       // caller's own active tokens (0 = none registered)
 *     sent: number,             // tokens FCM accepted
 *     failed: number,           // tokenCount - sent
 *     errors: string[],         // distinct sanitized error codes, never messages
 *   }
 *
 * Token values, the OAuth access token, and key material are never
 * returned or logged. Rate limited per user (see push-diagnostics).
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    requireWrite: false,
    allowPortalRoles: true,
  });
  if (!auth.ok) return auth.response;
  const { userId, madrasaId } = auth.ctx;

  const rate = checkPushTestRateLimit(`${madrasaId}:${userId}`);
  if (!rate.allowed) {
    return mobileError(
      "অনেকবার পরীক্ষা করা হয়েছে। একটু পরে আবার চেষ্টা করুন।",
      429,
      "PUSH_TEST_RATE_LIMITED",
      { retryAfterSec: rate.retryAfterSec },
    );
  }

  const tokens = await loadOwnActiveDeviceTokens(
    auth.adminClient,
    madrasaId,
    userId,
  );
  const fcmConfigured = isFcmConfigured();

  // Fresh OAuth exchange even when tokenCount is 0 — proving the service
  // account itself works is the point of this diagnostic.
  const oauth = await verifyFcmOAuthAccess();

  let sent = 0;
  const errors: string[] = [];
  const addError = (code: string | undefined) => {
    if (code && !errors.includes(code)) errors.push(code);
  };

  if (!oauth.ok) {
    addError(oauth.errorCode || "OAUTH_FAILED");
  } else if (tokens.length > 0) {
    const deadTokens: string[] = [];
    const results = await Promise.all(
      tokens.map((t) =>
        sendFcmV1ToToken({
          token: t.token,
          title: "পরীক্ষামূলক নোটিফিকেশন",
          body: "Push notification কাজ করছে",
          data: { event: "push.test" },
        }),
      ),
    );
    results.forEach((result, i) => {
      if (result.ok) {
        sent += 1;
      } else {
        addError(result.errorCode || "FCM_SEND_FAILED");
        if (result.invalidToken) deadTokens.push(tokens[i].token);
      }
    });
    // Same dead-token cleanup as the real send path (fail-soft inside).
    if (deadTokens.length > 0) {
      await deleteInvalidDeviceTokens(madrasaId, deadTokens).catch(
        () => undefined,
      );
    }
  }

  const data: Record<string, unknown> = {
    fcmConfigured,
    oauthOk: oauth.ok,
    ...(oauth.ok
      ? {}
      : { oauthErrorCode: oauth.errorCode || "OAUTH_FAILED" }),
    tokenCount: tokens.length,
    sent,
    failed: tokens.length - sent,
    errors,
  };

  return mobileSuccess(
    data,
    tokens.length === 0
      ? "আপনার কোনো ডিভাইস টোকেন নিবন্ধিত নেই।"
      : sent > 0
        ? "পরীক্ষামূলক নোটিফিকেশন পাঠানো হয়েছে।"
        : "পরীক্ষামূলক নোটিফিকেশন পাঠানো যায়নি।",
    undefined,
    200,
    req,
  );
}
