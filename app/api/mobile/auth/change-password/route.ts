import { NextRequest } from "next/server";
import { z } from "zod";
import {
  authenticateMobileRequest,
  createStatelessSupabaseClient,
  mobileError,
  mobileSuccess,
} from "@/lib/mobile-api";
import { recordFailedLogin } from "@/lib/failed-login-audit";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  current_password: z.string().min(1).max(200),
  new_password: z.string().min(8).max(200),
});

// Simple in-route guard (no shared lockout helper exists: failed-login-audit
// only records audit events). Per-user, per-instance; best effort.
const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60 * 1000;
const failures = new Map<string, { count: number; first: number }>();

function isLocked(userId: string): boolean {
  const e = failures.get(userId);
  if (!e) return false;
  if (Date.now() - e.first > WINDOW_MS) {
    failures.delete(userId);
    return false;
  }
  return e.count >= MAX_FAILURES;
}

function noteFailure(userId: string) {
  const e = failures.get(userId);
  if (!e || Date.now() - e.first > WINDOW_MS) {
    failures.set(userId, { count: 1, first: Date.now() });
  } else {
    e.count += 1;
  }
}

export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    requireWrite: false,
    allowPortalRoles: true,
  });
  if (!auth.ok) return auth.response;

  try {
    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      return mobileError("অবৈধ অনুরোধ।", 400, "VALIDATION_ERROR");
    }
    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) {
      return mobileError(
        "নতুন পাসওয়ার্ড কমপক্ষে ৮ অক্ষরের হতে হবে।",
        400,
        "VALIDATION_ERROR"
      );
    }
    const { current_password, new_password } = parsed.data;
    if (current_password === new_password) {
      return mobileError(
        "নতুন পাসওয়ার্ড বর্তমান পাসওয়ার্ড থেকে আলাদা হতে হবে।",
        400,
        "VALIDATION_ERROR"
      );
    }

    const userId = auth.ctx.userId;
    if (isLocked(userId)) {
      return mobileError(
        "অনেকবার ব্যর্থ চেষ্টা হয়েছে। কিছুক্ষণ পরে আবার চেষ্টা করুন।",
        429,
        "TOO_MANY_ATTEMPTS"
      );
    }

    const email = String(auth.ctx.user?.email || auth.ctx.email || "");
    const verifier = createStatelessSupabaseClient();
    const { data: check, error: checkError } =
      await verifier.auth.signInWithPassword({
        email,
        password: current_password,
      });
    if (checkError || !check?.user || check.user.id !== userId) {
      noteFailure(userId);
      await recordFailedLogin(email, "mobile-change-password", auth.ctx.madrasaId);
      return mobileError("বর্তমান পাসওয়ার্ড সঠিক নয়।", 401, "INVALID_CREDENTIALS");
    }
    failures.delete(userId);

    const admin = auth.adminClient;
    let existing: Record<string, unknown> =
      (check.user.user_metadata as Record<string, unknown>) ||
      (auth.ctx.user?.user_metadata as Record<string, unknown>) ||
      {};
    try {
      const fresh = await admin.auth.admin.getUserById(userId);
      if (fresh?.data?.user?.user_metadata) {
        existing = fresh.data.user.user_metadata;
      }
    } catch {
      // fall back to metadata from the verified sign-in
    }

    const { error: updateError } = await admin.auth.admin.updateUserById(userId, {
      password: new_password,
      user_metadata: { ...existing, is_default_password: false },
    });
    if (updateError) {
      return mobileError("পাসওয়ার্ড পরিবর্তন করা যায়নি।", 400, "PASSWORD_UPDATE_FAILED");
    }

    return mobileSuccess(
      { changed: true },
      "পাসওয়ার্ড পরিবর্তন হয়েছে।",
      undefined,
      200,
      req
    );
  } catch {
    return mobileError("সার্ভার ত্রুটি হয়েছে।", 500, "INTERNAL_ERROR");
  }
}
