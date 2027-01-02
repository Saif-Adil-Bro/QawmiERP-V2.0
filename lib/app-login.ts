import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "./supabase/admin";
import { loadServerPermissions } from "./permissions-server";
import { registerUserSession, type SessionChannel } from "./session-manager";
import { checkMadrasaPlatformAccess } from "./platform-admin-server";
import { enrichMadrasaLogo } from "./madrasa-logo";

/** Call at password-grant issuance only. Refresh never creates or extends an app session. */
export async function completeAppLogin(
  client: SupabaseClient,
  session: Session,
  channel: SessionChannel,
  remember: boolean,
  headers?: Headers,
) {
  const inactive = {
    ok: false,
    status: 403,
    code: "ACCOUNT_INACTIVE",
    message: "সক্রিয় অ্যাকাউন্ট সংযুক্ত নেই। প্রশাসনের সাথে যোগাযোগ করুন।",
  } as const;
  const unavailable = {
    ok: false,
    status: 503,
    code: "SESSION_REGISTRATION_FAILED",
    message: "সেশন সংরক্ষণ করা যায়নি। কিছুক্ষণ পরে আবার লগইন করুন।",
  } as const;
  try {
    const db = await createAdminClient();
    const { data: row, error } = await db
      .from("users")
      .select("*,madrasas!madrasa_id(id,name,contact_email,logo_url)")
      .eq("id", session.user.id)
      .maybeSingle();
    if (error) throw new Error("Profile unavailable");
    const perms = row?.madrasa_id
      ? await loadServerPermissions(session.user.id, row.madrasa_id)
      : null;
    if (row?.madrasa_id && !perms) throw new Error("Permissions unavailable");
    if (perms?.status === "ACTIVE") {
      // Platform admins are never blocked by their own tenant's platform status.
      const isPlatformAdmin = (row as any)?.is_platform_admin === true;
      if (!isPlatformAdmin && row?.madrasa_id) {
        const access = await checkMadrasaPlatformAccess(row.madrasa_id, db);
        if (!access.allowed) {
          await client.auth.signOut({ scope: "local" });
          return {
            ok: false,
            status: 403,
            code: access.code || "MADRASA_SUSPENDED",
            message: access.message || "এই প্রতিষ্ঠানের অ্যাকাউন্ট সক্রিয় নয়।",
          } as const;
        }

        // Batch 29B (Spec §6.5): `read_only` / `unpaid` still allows login so users can view/print;
        // ONLY billing-suspended (`suspended`) or `expiry_behavior = 'blocked'` denies login.
        // Fail-open on subscription lookup failure so transient DB issues never lock out logins.
        try {
          const [{ getMadrasaSubscriptionBundle }, subLib] = await Promise.all([
            import("./subscription-server"),
            import("./subscription"),
          ]);
          const subBundle = await getMadrasaSubscriptionBundle(row.madrasa_id, db);
          if (subBundle.effective.access === "blocked") {
            const isSuspended = subBundle.effective.phase === "suspended";
            await client.auth.signOut({ scope: "local" });
            return {
              ok: false,
              status: 403,
              code: isSuspended
                ? subLib.SUBSCRIPTION_SUSPENDED_CODE
                : subLib.SUBSCRIPTION_BLOCKED_CODE,
              message: isSuspended
                ? subLib.formatSuspendedErrorMessageBn(subBundle.settings.whatsappNumber)
                : subLib.formatBlockedErrorMessageBn(subBundle.settings.whatsappNumber),
            } as const;
          }
        } catch (subErr) {
          console.warn("[app-login] Subscription lookup failed (fail-open):", subErr);
        }
      }
      await registerUserSession({
        userId: session.user.id,
        madrasaId: perms.madrasaId,
        accessToken: session.access_token,
        channel,
        remember,
        ipAddress:
          headers?.get("x-forwarded-for")?.split(",")[0].trim() ||
          headers?.get("x-real-ip"),
        userAgent:
          headers?.get("user-agent") ||
          (channel === "mobile" ? "QawmiERP Mobile App" : null),
      });
      // Resolve the madrasa logo through column -> meta -> website config:
      // the join above reads only the column, but web settings store the
      // logo in metadata, so login responses carried no logo at all.
      // Fail-soft — a logo lookup hiccup must never block a valid login.
      try {
        const joined = Array.isArray((row as any)?.madrasas)
          ? (row as any).madrasas[0]
          : (row as any)?.madrasas;
        if (joined && row?.madrasa_id) {
          (row as any).madrasas = await enrichMadrasaLogo(db, row.madrasa_id, joined);
        }
      } catch {
        // keep the column value from the join
      }
      return { ok: true, perms, row } as const;
    }
    await client.auth.signOut({ scope: "local" });
    return inactive;
  } catch {
    // SSR password sign-in may already have queued cookies. Drop this login only;
    // without the committed binding even a provider JWT cannot authorize app access.
    await client.auth.signOut({ scope: "local" }).catch(() => {});
    return unavailable;
  }
}

const PASSWORD_CHANGE_WINDOW_MS = 15 * 60 * 1000;
const PASSWORD_CHANGE_MAX_ATTEMPTS = 5;
const passwordChangeAttempts = new Map<string, number[]>();

export function checkPasswordChangeRateLimit(
  userId: string,
  now = Date.now(),
): { allowed: boolean; retryAfterSeconds?: number } {
  const key = String(userId || "").trim();
  if (!key) return { allowed: false, retryAfterSeconds: 900 };
  const cutoff = now - PASSWORD_CHANGE_WINDOW_MS;
  const recent = (passwordChangeAttempts.get(key) || []).filter((ts) => ts > cutoff);
  if (recent.length >= PASSWORD_CHANGE_MAX_ATTEMPTS) {
    const oldest = recent[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + PASSWORD_CHANGE_WINDOW_MS - now) / 1000));
    passwordChangeAttempts.set(key, recent);
    return { allowed: false, retryAfterSeconds };
  }
  recent.push(now);
  passwordChangeAttempts.set(key, recent);
  if (passwordChangeAttempts.size > 2000) {
    for (const [k, list] of passwordChangeAttempts.entries()) {
      const kept = list.filter((ts) => ts > cutoff);
      if (kept.length === 0) passwordChangeAttempts.delete(k);
      else passwordChangeAttempts.set(k, kept);
    }
  }
  return { allowed: true };
}

export function resetPasswordChangeRateLimitStore(): void {
  passwordChangeAttempts.clear();
}

