import type { SupabaseClient } from "@supabase/supabase-js";

export class SessionUnavailableError extends Error {
  constructor() {
    super("Session verification unavailable");
  }
}

export function authUnavailable(error: { status?: number } | null) {
  return (
    !!error && (!error.status || error.status === 429 || error.status >= 500)
  );
}

export interface AppSession {
  id: string;
  user_id: string;
  madrasa_id: string;
}

// Call with the user's SSR or Bearer client, NEVER with a service-role client.
// PostgREST authenticates the JWT. The no-argument RPC reads the verified subject
// and provider session_id and compares the live registry row to the user's tenant.
export async function currentAppSession(
  client: SupabaseClient,
): Promise<AppSession | null> {
  const { data, error, status } = await client.rpc("current_app_session");
  if (status === 401) return null;
  if (error) throw new SessionUnavailableError();
  if (data === null) return null;
  if (
    ![data?.id, data?.user_id, data?.madrasa_id].every(
      (v) => typeof v === "string" && v.length > 0,
    )
  )
    throw new SessionUnavailableError();
  return { id: data.id, user_id: data.user_id, madrasa_id: data.madrasa_id };
}

export interface MiddlewareAuthUser {
  id: string;
  email?: string | null;
  user_metadata?: any;
}

/**
 * Checks whether the request carries any non-empty Supabase SSR auth cookie
 * (`sb-*-auth-token*` / `sb-*`). Anonymous public requests without these
 * cookies cannot have a Supabase session, so middleware can skip auth calls.
 */
export function hasSupabaseSessionCookie(
  cookies: ReadonlyArray<{ name: string; value?: string | null }>,
): boolean {
  return cookies.some(
    (c) =>
      typeof c?.name === "string" &&
      c.name.startsWith("sb-") &&
      typeof c.value === "string" &&
      c.value.length > 0,
  );
}

/**
 * Resolves the authenticated user in middleware by verifying JWT claims locally
 * via `getClaims()` first (on both soft and hard navigations) and falling back
 * to `getUser()` only when `getClaims()` fails or returns no subject claim.
 */
export async function resolveMiddlewareAuthUser(authClient: {
  getClaims?: () => Promise<{ data?: { claims?: any } | null; error?: any }>;
  getUser: () => Promise<{ data?: { user?: any } | null; error?: any }>;
}): Promise<MiddlewareAuthUser | null> {
  if (typeof authClient.getClaims === "function") {
    try {
      const { data: claimsData, error: claimsError } = await authClient.getClaims();
      const claims: any = claimsData?.claims;
      if (!claimsError && claims?.sub) {
        return {
          id: String(claims.sub),
          email: (claims.email as string) ?? null,
          user_metadata: claims.user_metadata ?? {},
        };
      }
    } catch {
      // Fall through to server-side getUser() verification
    }
  }

  const { data, error } = await authClient.getUser();
  return error ? null : (data?.user as MiddlewareAuthUser | null) || null;
}
