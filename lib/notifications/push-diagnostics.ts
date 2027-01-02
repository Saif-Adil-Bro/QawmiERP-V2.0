import { getStructuredMadrasaSetting } from "@/lib/structured-config";

/**
 * Helpers for the mobile push diagnostic endpoints
 * (GET /api/mobile/push-tokens, POST /api/mobile/push-tokens/test).
 *
 * Everything here is scoped to ONE user inside ONE madrasa: a caller can
 * only ever see / test their own registered device tokens, never another
 * user's. Token values are used server-side only and must never be
 * returned in an API response.
 */

export interface OwnDeviceToken {
  token: string;
  studentId: string | null;
}

const MAX_OWN_TOKENS = 50;

/**
 * Loads the caller's own active device tokens. Mirrors the send path in
 * channels.ts resolveDeviceTokens: the notification_device_tokens table
 * first, and only when it yields nothing, the structured-setting fallback
 * store where tokens landed while the table was missing. So the diagnostic
 * counts exactly the tokens a real push would use.
 */
export async function loadOwnActiveDeviceTokens(
  adminClient: any,
  madrasaId: string,
  userId: string,
): Promise<OwnDeviceToken[]> {
  if (!adminClient || !madrasaId || !userId) return [];

  try {
    const { data, error } = await adminClient
      .from("notification_device_tokens")
      .select("token, student_id")
      .eq("madrasa_id", madrasaId)
      .eq("user_id", userId)
      .eq("is_active", true)
      .limit(MAX_OWN_TOKENS);
    if (!error && Array.isArray(data) && data.length > 0) {
      return dedupeTokens(
        data.map((r: any) => ({
          token: String(r.token || r.device_token || "").trim(),
          studentId: r.student_id ? String(r.student_id) : null,
        })),
      );
    }
  } catch {
    // Missing table / lookup failure — fallback store below.
  }

  try {
    const fb = await getStructuredMadrasaSetting<any[]>(
      madrasaId,
      "notifications",
      "notification_device_tokens",
    );
    const list = Array.isArray(fb.value) ? fb.value : [];
    return dedupeTokens(
      list
        .filter(
          (t: any) =>
            t &&
            t.is_active !== false &&
            String(t.user_id || "") === userId,
        )
        .map((t: any) => ({
          token: String(t.token || t.device_token || "").trim(),
          studentId: t.student_id ? String(t.student_id) : null,
        })),
    );
  } catch {
    return [];
  }
}

function dedupeTokens(tokens: OwnDeviceToken[]): OwnDeviceToken[] {
  const byToken = new Map<string, OwnDeviceToken>();
  for (const t of tokens) {
    if (!t.token || byToken.has(t.token)) continue;
    byToken.set(t.token, t);
    if (byToken.size >= MAX_OWN_TOKENS) break;
  }
  return [...byToken.values()];
}

/**
 * Simple in-memory rate limit for the test-push endpoint: at most
 * PUSH_TEST_MAX_PER_WINDOW test pushes per user per window, so the
 * diagnostic cannot be used to spam a device. In-memory is deliberately
 * enough here — it is per server instance and resets on deploy, which is
 * acceptable for a diagnostic endpoint (not a security boundary; auth and
 * own-token scoping are).
 */
export const PUSH_TEST_RATE_WINDOW_MS = 60_000;
export const PUSH_TEST_MAX_PER_WINDOW = 3;

const testPushHits = new Map<string, number[]>();

export function checkPushTestRateLimit(
  key: string,
  nowMs: number = Date.now(),
): { allowed: boolean; retryAfterSec: number } {
  const cutoff = nowMs - PUSH_TEST_RATE_WINDOW_MS;
  const hits = (testPushHits.get(key) || []).filter((t) => t > cutoff);
  if (hits.length >= PUSH_TEST_MAX_PER_WINDOW) {
    testPushHits.set(key, hits);
    return {
      allowed: false,
      retryAfterSec: Math.max(
        1,
        Math.ceil((hits[0] + PUSH_TEST_RATE_WINDOW_MS - nowMs) / 1000),
      ),
    };
  }
  hits.push(nowMs);
  testPushHits.set(key, hits);
  // Opportunistic prune so the map cannot grow without bound.
  if (testPushHits.size > 1000) {
    for (const [k, v] of testPushHits) {
      if (v.every((t) => t <= cutoff)) testPushHits.delete(k);
    }
  }
  return { allowed: true, retryAfterSec: 0 };
}

/** Test helper: clear all recorded test-push hits. */
export function resetPushTestRateLimit(): void {
  testPushHits.clear();
}
