"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient, getWebAppSession } from "@/lib/supabase/server";
import { completeAppLogin } from "@/lib/app-login";
import { checkPlatformAdminForUser } from "@/lib/platform-admin-server";
import { recordFailedLogin } from "@/lib/failed-login-audit";
import { logAuditEvent } from "@/lib/audit-log";
import { getRequestHostRole } from "@/lib/subdomain-server";

async function clearAuthCookiesSafe() {
  try {
    const cookieStore = await cookies();
    for (const cookie of cookieStore.getAll()) {
      if (
        cookie.name.startsWith("sb-") ||
        cookie.name === "qawmi_remember_me" ||
        cookie.name === "qawmi_session_id" ||
        cookie.name === "qawmi_step_up_token"
      ) {
        try {
          cookieStore.delete(cookie.name);
        } catch {
          // non-fatal
        }
      }
    }
  } catch {
    // non-fatal
  }
}

export interface PlatformLoginActionResult {
  success?: boolean;
  redirectUrl?: string;
  error?: string;
}

/**
 * Standalone platform-admin sign-in used on `platform.<baseDomain>`.
 * Authenticates email + password via Supabase Auth, enforces
 * `users.is_platform_admin === true` server-side BEFORE completing session
 * registration, and NEVER redirects a user to a tenant dashboard.
 */
export async function platformAdminLoginAction(input: {
  email: string;
  password: string;
  remember?: boolean;
}): Promise<PlatformLoginActionResult> {
  const email = String(input.email || "").trim().toLowerCase();
  const password = String(input.password || "").trim();
  const remember = input.remember !== false;

  if (!email || !email.includes("@") || !password) {
    return { error: "প্ল্যাটফর্ম অ্যাডমিন ইমেইল ও পাসওয়ার্ড আবশ্যক।" };
  }

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error || !data?.user || !data?.session) {
      await recordFailedLogin(email, "web_action");
      return {
        error: "ইমেইল অথবা পাসওয়ার্ড সঠিক নয়। অনুগ্রহ করে আবার চেষ্টা করুন।",
      };
    }

    // Strict server-side is_platform_admin gate BEFORE registering any app session
    const platformCheck = await checkPlatformAdminForUser(
      data.user.id,
      data.user.email
    );

    if (!platformCheck.schemaReady) {
      await supabase.auth.signOut({ scope: "local" }).catch(() => {});
      await clearAuthCookiesSafe();
      return {
        error:
          "প্ল্যাটফর্ম অ্যাডমিন ডেটাবেস সেটআপ সম্পন্ন হয়নি (supabase_round12_platform_admin_migration.sql)।",
      };
    }

    if (!platformCheck.authorized || !platformCheck.actor) {
      await supabase.auth.signOut({ scope: "local" }).catch(() => {});
      await clearAuthCookiesSafe();
      await recordFailedLogin(data.user.email || email, "web_action");
      return {
        error:
          "এই প্যানেলটি শুধুমাত্র প্ল্যাটফর্ম অ্যাডমিনের জন্য সংরক্ষিত। আপনার অ্যাকাউন্টে প্ল্যাটফর্ম অ্যাডমিন অনুমতি নেই।",
      };
    }

    const login = await completeAppLogin(
      supabase,
      data.session,
      "web",
      remember,
      await headers()
    );

    if (!login.ok) {
      await clearAuthCookiesSafe();
      await recordFailedLogin(data.user.email || email, "web_action");
      return { error: login.message || "সেশন তৈরি করা যায়নি।" };
    }

    try {
      const cookieStore = await cookies();
      cookieStore.set("qawmi_remember_me", remember ? "1" : "0", {
        path: "/",
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        maxAge: remember ? 60 * 60 * 24 * 365 : 60 * 60 * 24 * 1,
      });
    } catch {
      // non-fatal
    }

    if (login.perms.madrasaId) {
      await logAuditEvent({
        madrasaId: login.perms.madrasaId,
        actorId: data.user.id,
        actorEmail: data.user.email || email,
        actorRole: "platform_admin",
        module: "platform",
        action: "PLATFORM_LOGIN",
        entityType: "auth_session",
        entityId: data.user.id,
        entityLabel: data.user.email || email,
        summary: `প্ল্যাটফর্ম অ্যাডমিন (${data.user.email || email}) প্ল্যাটফর্ম প্যানেলে লগইন করেছেন।`,
        severity: "INFO",
      });
    }

    return { success: true, redirectUrl: "/platform" };
  } catch (err: any) {
    console.error("[platform-auth] Login error:", err);
    return {
      error: "লগইন সম্পন্ন করা যায়নি। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।",
    };
  }
}

/**
 * Signs out the current platform session and returns to the platform login
 * on `platform.<baseDomain>` (or `/login` on the main domain).
 */
export async function platformAdminLogoutAction() {
  try {
    const supabase = await createClient();
    try {
      const verified = await getWebAppSession(supabase);
      if (verified) {
        const { revokeUserSession } = await import("@/lib/session-manager");
        await revokeUserSession({
          sessionId: verified.session.id,
          madrasaId: verified.session.madrasa_id,
          ownerUserId: verified.user.id,
          revokedBy: verified.user.id,
          reason: "USER_LOGOUT",
          skipAudit: true,
        });
      }
    } catch {
      // continue sign-out
    }
    await supabase.auth.signOut({ scope: "local" }).catch(() => {});
  } catch {
    // continue cookie cleanup
  }

  await clearAuthCookiesSafe();
  try {
    revalidatePath("/", "layout");
  } catch {
    // non-fatal
  }

  const hostRole = await getRequestHostRole();
  redirect(hostRole === "platform" ? "/" : "/login");
}
