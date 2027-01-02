import { createSign } from "node:crypto";

/**
 * Firebase Cloud Messaging HTTP v1 sender (Batch B).
 *
 * The legacy endpoint (fcm.googleapis.com/fcm/send + FCM_SERVER_KEY) was shut
 * down by Google in 2024, so push now goes through the HTTP v1 API with a
 * service-account OAuth2 access token. No extra dependency: the JWT is signed
 * with node:crypto (RS256) and exchanged at oauth2.googleapis.com/token.
 *
 * Configuration (server env only — values are set by the operator, never in code):
 *   FCM_SERVICE_ACCOUNT_JSON  whole service-account JSON in one env var
 *                             (raw JSON or base64 of the JSON both accepted)
 *   — or the split form —
 *   FCM_PROJECT_ID / FCM_CLIENT_EMAIL / FCM_PRIVATE_KEY
 *                             (private key may contain literal "\n" escapes)
 *
 * Fail-soft contract: when no service account is configured every function
 * here returns null / { ok: false } instead of throwing, so the orchestrator
 * simply moves on to telegram → whatsapp → sms → email → in_app.
 */

export interface FcmServiceAccount {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

type EnvLike = Record<string, string | undefined>;
type FetchFn = typeof fetch;

const OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const TOKEN_REFRESH_MARGIN_MS = 60_000;

function normalizePrivateKey(raw: string): string {
  let key = String(raw || "").trim();
  if (
    (key.startsWith('"') && key.endsWith('"')) ||
    (key.startsWith("'") && key.endsWith("'"))
  ) {
    key = key.slice(1, -1).trim();
  }
  // Env panels often store the PEM with literal "\n" instead of real newlines.
  key = key.replace(/\\n/g, "\n").trim();
  return key;
}

function toServiceAccount(obj: any): FcmServiceAccount | null {
  if (!obj || typeof obj !== "object") return null;
  const projectId = String(obj.project_id || obj.projectId || "").trim();
  const clientEmail = String(obj.client_email || obj.clientEmail || "").trim();
  const privateKey = normalizePrivateKey(
    String(obj.private_key || obj.privateKey || ""),
  );
  if (!projectId || !clientEmail || !privateKey.includes("PRIVATE KEY")) {
    return null;
  }
  return { projectId, clientEmail, privateKey };
}

/**
 * Reads the Firebase service account from env. Returns null (fail-soft) when
 * nothing usable is configured — callers must treat null as "push disabled".
 */
export function parseFcmServiceAccount(
  env: EnvLike = process.env,
): FcmServiceAccount | null {
  const combined = String(env.FCM_SERVICE_ACCOUNT_JSON || "").trim();
  if (combined) {
    try {
      const parsed = JSON.parse(combined);
      const sa = toServiceAccount(parsed);
      if (sa) return sa;
    } catch {
      // Not raw JSON — try base64 below.
    }
    try {
      const decoded = Buffer.from(combined, "base64").toString("utf8");
      const sa = toServiceAccount(JSON.parse(decoded));
      if (sa) return sa;
    } catch {
      // fall through to split env vars
    }
  }

  const split = toServiceAccount({
    project_id: env.FCM_PROJECT_ID,
    client_email: env.FCM_CLIENT_EMAIL,
    private_key: env.FCM_PRIVATE_KEY,
  });
  return split;
}

export function isFcmConfigured(env: EnvLike = process.env): boolean {
  return parseFcmServiceAccount(env) !== null;
}

function base64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/** Builds the RS256 service-account JWT used for the OAuth2 token exchange. */
export function buildFcmServiceAccountJwt(
  sa: FcmServiceAccount,
  nowSec: number = Math.floor(Date.now() / 1000),
): string {
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64Url(
    JSON.stringify({
      iss: sa.clientEmail,
      sub: sa.clientEmail,
      aud: OAUTH_TOKEN_URL,
      scope: FCM_SCOPE,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const signingInput = `${header}.${claims}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = base64Url(signer.sign(sa.privateKey));
  return `${signingInput}.${signature}`;
}

interface CachedToken {
  cacheKey: string;
  accessToken: string;
  expiresAtMs: number;
}

let cachedToken: CachedToken | null = null;
let inFlight: Promise<FcmTokenExchangeResult> | null = null;

interface FcmTokenExchangeResult {
  accessToken: string | null;
  /** Sanitized machine code only — never a secret, token, or raw message. */
  errorCode?: string;
}

/**
 * Diagnostic result for the service-account OAuth2 exchange. Deliberately
 * carries no access token, private key, or raw Google error message — only
 * whether it worked and a short sanitized error code (e.g. "invalid_grant",
 * "OAUTH_HTTP_400", "JWT_SIGNING_FAILED") that is safe to return to clients.
 */
export interface FcmOAuthVerifyResult {
  configured: boolean;
  ok: boolean;
  errorCode?: string;
}

const SAFE_ERROR_CODE_RE = /^[A-Za-z0-9_.-]{1,64}$/;

function sanitizeErrorCode(raw: unknown, fallback: string): string {
  const code = String(raw || "").trim();
  return SAFE_ERROR_CODE_RE.test(code) ? code : fallback;
}

/**
 * Performs one real OAuth2 token exchange with the service account and
 * caches the token on success. The token itself stays inside this module;
 * callers of the diagnostic path only ever see ok / errorCode.
 */
async function exchangeFcmAccessToken(
  sa: FcmServiceAccount,
  fetchFn: FetchFn,
  nowMs: number,
): Promise<FcmTokenExchangeResult> {
  const cacheKey = `${sa.projectId}:${sa.clientEmail}`;
  let assertion: string;
  try {
    assertion = buildFcmServiceAccountJwt(sa, Math.floor(nowMs / 1000));
  } catch {
    // Malformed / mismatched private key — signing never reached Google.
    return { accessToken: null, errorCode: "JWT_SIGNING_FAILED" };
  }
  try {
    const res = await fetchFn(OAUTH_TOKEN_URL, {
      method: "POST",
      signal: AbortSignal.timeout(12000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }).toString(),
    });
    const parsed: any = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        accessToken: null,
        errorCode: sanitizeErrorCode(
          parsed?.error,
          `OAUTH_HTTP_${res.status}`,
        ),
      };
    }
    const accessToken = String(parsed?.access_token || "").trim();
    if (!accessToken) {
      return { accessToken: null, errorCode: "OAUTH_NO_ACCESS_TOKEN" };
    }
    const expiresInSec = Number(parsed?.expires_in || 3600);
    cachedToken = {
      cacheKey,
      accessToken,
      expiresAtMs: nowMs + Math.max(60, expiresInSec) * 1000,
    };
    return { accessToken };
  } catch (err: any) {
    const name = String(err?.name || "");
    return {
      accessToken: null,
      errorCode:
        name === "TimeoutError" || name === "AbortError"
          ? "OAUTH_TIMEOUT"
          : "OAUTH_NETWORK_ERROR",
    };
  }
}

/** Test/ops helper: drop the cached OAuth2 access token. */
export function resetFcmAccessTokenCache(): void {
  cachedToken = null;
  inFlight = null;
}

/**
 * Returns a cached OAuth2 access token, refreshing only when it is missing or
 * within 60s of expiry. Never throws — returns null on any failure so push
 * fails soft and the orchestrator falls through to the next channel.
 */
export async function getFcmAccessToken(opts?: {
  env?: EnvLike;
  fetchFn?: FetchFn;
  nowMs?: number;
}): Promise<string | null> {
  const sa = parseFcmServiceAccount(opts?.env ?? process.env);
  if (!sa) return null;
  const nowMs = opts?.nowMs ?? Date.now();
  const cacheKey = `${sa.projectId}:${sa.clientEmail}`;

  if (
    cachedToken &&
    cachedToken.cacheKey === cacheKey &&
    cachedToken.expiresAtMs - TOKEN_REFRESH_MARGIN_MS > nowMs
  ) {
    return cachedToken.accessToken;
  }
  if (inFlight) return (await inFlight).accessToken;

  const fetchFn = opts?.fetchFn ?? fetch;
  inFlight = exchangeFcmAccessToken(sa, fetchFn, nowMs).finally(() => {
    inFlight = null;
  });
  return (await inFlight).accessToken;
}

/**
 * Diagnostic: proves the configured service account can actually obtain an
 * OAuth2 access token from Google right now. Always performs a fresh
 * exchange (the cached token is not trusted as proof, though a successful
 * exchange refreshes the cache). Returns only ok / a sanitized error code —
 * the access token and key material never leave this module. Never throws.
 */
export async function verifyFcmOAuthAccess(opts?: {
  env?: EnvLike;
  fetchFn?: FetchFn;
  nowMs?: number;
}): Promise<FcmOAuthVerifyResult> {
  const sa = parseFcmServiceAccount(opts?.env ?? process.env);
  if (!sa) {
    return { configured: false, ok: false, errorCode: "FCM_NOT_CONFIGURED" };
  }
  const nowMs = opts?.nowMs ?? Date.now();
  const fetchFn = opts?.fetchFn ?? fetch;
  if (!inFlight) {
    inFlight = exchangeFcmAccessToken(sa, fetchFn, nowMs).finally(() => {
      inFlight = null;
    });
  }
  const result = await inFlight;
  return result.accessToken
    ? { configured: true, ok: true }
    : {
        configured: true,
        ok: false,
        errorCode: result.errorCode || "OAUTH_FAILED",
      };
}

const SENSITIVE_DATA_KEY_RE =
  /(otp|password|passwd|secret|token|confidential|pin|credential|api[_-]?key)/i;

/**
 * FCM v1 `data` values must all be strings. Scalars are stringified, nested
 * objects/arrays dropped, and sensitive keys (otp/password/secret/token/…)
 * never leave the server in a push payload. Existing non-sensitive metadata
 * (e.g. the fee-due event's fields) is preserved as before.
 */
export function sanitizeFcmData(
  event: string | undefined,
  metadata?: Record<string, unknown> | null,
): Record<string, string> {
  const data: Record<string, string> = { event: event || "notification" };
  if (!metadata || typeof metadata !== "object") return data;
  for (const [key, value] of Object.entries(metadata)) {
    if (!key || key === "event") continue;
    if (SENSITIVE_DATA_KEY_RE.test(key)) continue;
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      data[key] = String(value);
    }
  }
  return data;
}

/**
 * True when FCM says this registration token is dead (app uninstalled, token
 * rotated, or token minted for another Firebase project) and the stored token
 * should be deleted. Payload/ quota / transient errors are NOT token death.
 */
export function isInvalidFcmTokenError(status: number, parsed: any): boolean {
  const err = parsed?.error;
  const details: any[] = Array.isArray(err?.details) ? err.details : [];
  const fcmErrorCode = details
    .map((d) => String(d?.errorCode || ""))
    .find(Boolean);
  if (fcmErrorCode === "UNREGISTERED" || fcmErrorCode === "SENDER_ID_MISMATCH") {
    return true;
  }
  if (status === 404 && String(err?.status || "") === "NOT_FOUND") return true;
  if (fcmErrorCode === "INVALID_ARGUMENT") {
    const message = String(err?.message || "").toLowerCase();
    return (
      message.includes("registration token") ||
      message.includes("not a valid fcm") ||
      message.includes("invalid token")
    );
  }
  return false;
}

export interface FcmSendResult {
  ok: boolean;
  messageId?: string;
  /** Token is dead — caller should delete it from storage. */
  invalidToken?: boolean;
  error?: string;
  /** Sanitized machine code (e.g. UNREGISTERED) safe to surface to clients. */
  errorCode?: string;
  response?: unknown;
}

/** Extracts a sanitized FCM error code from an HTTP v1 error payload. */
export function fcmSendErrorCode(status: number, parsed: any): string {
  const err = parsed?.error;
  const details: any[] = Array.isArray(err?.details) ? err.details : [];
  const detailCode = details
    .map((d) => String(d?.errorCode || ""))
    .find(Boolean);
  return sanitizeErrorCode(
    detailCode || err?.status,
    `FCM_HTTP_${status}`,
  );
}

/** Sends one FCM HTTP v1 message to one device token. Never throws. */
export async function sendFcmV1ToToken(
  input: {
    token: string;
    title: string;
    body: string;
    data?: Record<string, string>;
  },
  opts?: { env?: EnvLike; fetchFn?: FetchFn; nowMs?: number },
): Promise<FcmSendResult> {
  const sa = parseFcmServiceAccount(opts?.env ?? process.env);
  if (!sa) {
    return {
      ok: false,
      error: "FCM service account is not configured",
      errorCode: "FCM_NOT_CONFIGURED",
    };
  }
  const fetchFn = opts?.fetchFn ?? fetch;
  try {
    const accessToken = await getFcmAccessToken({
      env: opts?.env,
      fetchFn,
      nowMs: opts?.nowMs,
    });
    if (!accessToken) {
      return {
        ok: false,
        error: "FCM OAuth2 access token request failed",
        errorCode: "OAUTH_FAILED",
      };
    }
    const res = await fetchFn(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.projectId)}/messages:send`,
      {
        method: "POST",
        signal: AbortSignal.timeout(12000),
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          message: {
            token: input.token,
            notification: { title: input.title, body: input.body },
            data: input.data || {},
            android: { priority: "high" },
          },
        }),
      },
    );
    const text = await res.text();
    let parsed: any = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // keep raw text
    }
    if (!res.ok) {
      // A 401 means the cached token was rejected — drop it so the next
      // attempt mints a fresh one instead of reusing a dead token.
      if (res.status === 401) resetFcmAccessTokenCache();
      return {
        ok: false,
        invalidToken: isInvalidFcmTokenError(res.status, parsed),
        error: `FCM HTTP ${res.status}`,
        errorCode: fcmSendErrorCode(res.status, parsed),
        response: parsed,
      };
    }
    return {
      ok: true,
      messageId: parsed?.name ? String(parsed.name) : undefined,
      response: parsed,
    };
  } catch (err: any) {
    const name = String(err?.name || "");
    return {
      ok: false,
      error: err?.message || "FCM request failed",
      errorCode:
        name === "TimeoutError" || name === "AbortError"
          ? "FCM_TIMEOUT"
          : "FCM_NETWORK_ERROR",
    };
  }
}
