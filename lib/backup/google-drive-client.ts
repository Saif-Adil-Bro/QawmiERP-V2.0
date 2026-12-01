import { createSign } from "node:crypto";

/**
 * Zero-dependency Google Drive REST API v3 client supporting two auth modes:
 *
 * 1. User OAuth2 refresh-token mode (preferred for personal Gmail Drive accounts,
 *    where files are owned by the user and count against their personal Drive quota):
 *      - GOOGLE_OAUTH_CLIENT_ID
 *      - GOOGLE_OAUTH_CLIENT_SECRET
 *      - GOOGLE_DRIVE_REFRESH_TOKEN  (minted with scope https://www.googleapis.com/auth/drive.file)
 *
 * 2. Service Account JWT mode (fallback when OAuth vars are absent; requires Shared Drive):
 *    Option A (two separate vars):
 *      - GOOGLE_DRIVE_SERVICE_ACCOUNT_EMAIL
 *      - GOOGLE_DRIVE_PRIVATE_KEY
 *    Option B (single JSON var):
 *      - GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON  (contains client_email + private_key)
 *
 * When neither mode is configured, the client remains safely inert.
 */

export const OAUTH_DRIVE_ENV_VARS = [
  "GOOGLE_OAUTH_CLIENT_ID",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "GOOGLE_DRIVE_REFRESH_TOKEN",
] as const;

export const REQUIRED_DRIVE_ENV_VARS = [
  "GOOGLE_DRIVE_SERVICE_ACCOUNT_EMAIL",
  "GOOGLE_DRIVE_PRIVATE_KEY",
] as const;

export const OPTIONAL_DRIVE_JSON_ENV_VAR = "GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON" as const;

export type DriveAuthMode = "oauth" | "service_account" | "none";

export interface DriveOAuthCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export interface DriveServiceAccountCredentials {
  clientEmail: string;
  privateKey: string;
}

export interface DriveConnectedIdentity {
  mode: DriveAuthMode;
  email: string | null;
}

export interface DriveFileMeta {
  id: string;
  name: string;
  size: number;
  webViewLink: string;
  createdTime: string;
}

export interface DriveClientAdapter {
  isConfigured: () => boolean;
  getServiceAccountEmail: () => string | null;
  uploadJsonFile: (params: {
    folderId: string;
    filename: string;
    content: string;
  }) => Promise<DriveFileMeta>;
  listBackupFiles: (folderId: string) => Promise<DriveFileMeta[]>;
  downloadFileContent: (fileId: string) => Promise<string>;
  deleteFile: (fileId: string) => Promise<void>;
}

const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE_ABOUT_API = "https://www.googleapis.com/drive/v3/about";
const DRIVE_FILES_API = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3/files";

const TOKEN_EXPIRY_SKEW_MS = 60_000;
const OAUTH_EMAIL_CACHE_TTL_MS = 10 * 60_000;

let cachedOAuthToken: {
  cacheKey: string;
  accessToken: string;
  expiresAtMs: number;
} | null = null;

let cachedOAuthEmail: {
  cacheKey: string;
  email: string | null;
  expiresAtMs: number;
} | null = null;

export function clearGoogleDriveTokenCache(): void {
  cachedOAuthToken = null;
  cachedOAuthEmail = null;
}

function normalizePemKey(raw: string): string {
  return raw.replace(/\\n/g, "\n").trim();
}

export function getGoogleDriveOAuthCredentials(): DriveOAuthCredentials | null {
  const clientId = (process.env.GOOGLE_OAUTH_CLIENT_ID || "").trim();
  const clientSecret = (process.env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim();
  const refreshToken = (process.env.GOOGLE_DRIVE_REFRESH_TOKEN || "").trim();
  if (clientId && clientSecret && refreshToken) {
    return { clientId, clientSecret, refreshToken };
  }
  return null;
}

export function getGoogleDriveCredentials(): DriveServiceAccountCredentials | null {
  const jsonRaw = (process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON || "").trim();
  if (jsonRaw) {
    try {
      const parsed = JSON.parse(jsonRaw);
      const email = String(parsed?.client_email || "").trim();
      const key = normalizePemKey(String(parsed?.private_key || ""));
      if (email && key) {
        return { clientEmail: email, privateKey: key };
      }
    } catch {
      // Fall through to individual env vars
    }
  }

  const email = (process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_EMAIL || "").trim();
  const key = normalizePemKey(process.env.GOOGLE_DRIVE_PRIVATE_KEY || "");
  if (email && key) {
    return { clientEmail: email, privateKey: key };
  }

  return null;
}

/**
 * Auth mode priority:
 * 1. User OAuth2 refresh-token mode if all 3 OAuth env vars are set.
 * 2. Service Account JWT mode if Service Account env vars are set.
 * 3. "none" (safely inert).
 */
export function getGoogleDriveAuthMode(): DriveAuthMode {
  if (getGoogleDriveOAuthCredentials()) return "oauth";
  if (getGoogleDriveCredentials()) return "service_account";
  return "none";
}

export function isGoogleDriveConfigured(): boolean {
  return getGoogleDriveAuthMode() !== "none";
}

export function getGoogleDriveServiceAccountEmail(): string | null {
  return getGoogleDriveCredentials()?.clientEmail || null;
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function createServiceAccountJwt(creds: DriveServiceAccountCredentials): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: creds.clientEmail,
      scope: DRIVE_SCOPE,
      aud: GOOGLE_TOKEN_URL,
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );
  const unsigned = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  const signature = base64UrlEncode(signer.sign(creds.privateKey));
  return `${unsigned}.${signature}`;
}

async function fetchServiceAccountAccessToken(
  creds: DriveServiceAccountCredentials
): Promise<string> {
  const assertion = createServiceAccountJwt(creds);
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });

  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data?.access_token) {
    throw new Error(
      `Google OAuth token exchange failed (${res.status}): ${data?.error_description || data?.error || "Unknown error"}`
    );
  }
  return String(data.access_token);
}

export async function fetchOAuthAccessToken(
  creds: DriveOAuthCredentials
): Promise<string> {
  const cacheKey = `${creds.clientId}:${creds.refreshToken}`;
  const nowMs = Date.now();
  if (
    cachedOAuthToken &&
    cachedOAuthToken.cacheKey === cacheKey &&
    cachedOAuthToken.expiresAtMs > nowMs + TOKEN_EXPIRY_SKEW_MS
  ) {
    return cachedOAuthToken.accessToken;
  }

  const body = new URLSearchParams({
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    refresh_token: creds.refreshToken,
    grant_type: "refresh_token",
  });

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });

  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data?.access_token) {
    throw new Error(
      `Google OAuth refresh-token exchange failed (${res.status}): ${data?.error_description || data?.error || "Unknown error"}`
    );
  }

  const accessToken = String(data.access_token);
  const expiresInSec = Math.max(60, Number(data.expires_in) || 3600);
  cachedOAuthToken = {
    cacheKey,
    accessToken,
    expiresAtMs: nowMs + expiresInSec * 1000,
  };
  return accessToken;
}

async function acquireAccessToken(): Promise<string> {
  const oauthCreds = getGoogleDriveOAuthCredentials();
  if (oauthCreds) {
    return fetchOAuthAccessToken(oauthCreds);
  }

  const saCreds = getGoogleDriveCredentials();
  if (saCreds) {
    return fetchServiceAccountAccessToken(saCreds);
  }

  throw new Error(
    "Google Drive credentials are not configured (set GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET / GOOGLE_DRIVE_REFRESH_TOKEN, or GOOGLE_DRIVE_SERVICE_ACCOUNT_EMAIL / GOOGLE_DRIVE_PRIVATE_KEY)."
  );
}

/**
 * Resolves the active auth mode and connected Google identity email.
 * In OAuth mode, calls GET /drive/v3/about?fields=user (cached briefly, non-fatal on transient errors).
 */
export async function getGoogleDriveConnectedIdentity(): Promise<DriveConnectedIdentity> {
  const mode = getGoogleDriveAuthMode();
  if (mode === "none") {
    return { mode: "none", email: null };
  }

  if (mode === "service_account") {
    return { mode: "service_account", email: getGoogleDriveServiceAccountEmail() };
  }

  const oauthCreds = getGoogleDriveOAuthCredentials();
  if (!oauthCreds) {
    return { mode: "none", email: null };
  }

  const cacheKey = `${oauthCreds.clientId}:${oauthCreds.refreshToken}`;
  const nowMs = Date.now();
  if (
    cachedOAuthEmail &&
    cachedOAuthEmail.cacheKey === cacheKey &&
    cachedOAuthEmail.expiresAtMs > nowMs
  ) {
    return { mode: "oauth", email: cachedOAuthEmail.email };
  }

  try {
    const token = await fetchOAuthAccessToken(oauthCreds);
    const res = await fetch(`${DRIVE_ABOUT_API}?fields=user`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    const data: any = await res.json().catch(() => ({}));
    const email = res.ok && data?.user?.emailAddress ? String(data.user.emailAddress) : null;
    if (email) {
      cachedOAuthEmail = {
        cacheKey,
        email,
        expiresAtMs: nowMs + OAUTH_EMAIL_CACHE_TTL_MS,
      };
    }
    return { mode: "oauth", email };
  } catch {
    return { mode: "oauth", email: null };
  }
}

export async function uploadJsonToGoogleDrive(params: {
  folderId: string;
  filename: string;
  content: string;
}): Promise<DriveFileMeta> {
  const folderId = params.folderId.trim();
  if (!folderId) throw new Error("Google Drive Folder ID is required.");

  const token = await acquireAccessToken();
  const boundary = `qawmi_backup_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const metadata = JSON.stringify({
    name: params.filename,
    parents: [folderId],
    mimeType: "application/json",
  });

  const multipartBody = [
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    metadata,
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    params.content,
    `--${boundary}--`,
  ].join("\r\n");

  const url = `${DRIVE_UPLOAD_API}?uploadType=multipart&supportsAllDrives=true&fields=id,name,size,webViewLink,createdTime`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": `multipart/related; boundary=${boundary}`,
    },
    body: multipartBody,
    cache: "no-store",
    signal: AbortSignal.timeout(120_000),
  });

  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data?.id) {
    throw new Error(
      `Google Drive upload failed (${res.status}): ${data?.error?.message || JSON.stringify(data).slice(0, 200)}`
    );
  }

  return {
    id: String(data.id),
    name: String(data.name || params.filename),
    size: Number(data.size || Buffer.byteLength(params.content, "utf8")),
    webViewLink: String(data.webViewLink || `https://drive.google.com/file/d/${data.id}/view`),
    createdTime: String(data.createdTime || new Date().toISOString()),
  };
}

export async function listGoogleDriveFolderBackups(folderId: string): Promise<DriveFileMeta[]> {
  const cleanFolder = folderId.trim().replace(/'/g, "");
  if (!cleanFolder) throw new Error("Google Drive Folder ID is required.");

  const token = await acquireAccessToken();
  const q = encodeURIComponent(
    `'${cleanFolder}' in parents and trashed = false and name contains 'Qawmi_' and name contains '.json'`
  );
  const fields = encodeURIComponent("files(id,name,size,webViewLink,createdTime)");
  const url = `${DRIVE_FILES_API}?q=${q}&orderBy=createdTime%20desc&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=${fields}`;

  const res = await fetch(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });

  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      `Google Drive list failed (${res.status}): ${data?.error?.message || "Unknown error"}`
    );
  }

  const files = Array.isArray(data?.files) ? data.files : [];
  return files.map((f: any) => ({
    id: String(f.id),
    name: String(f.name || ""),
    size: Number(f.size || 0),
    webViewLink: String(f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`),
    createdTime: String(f.createdTime || ""),
  }));
}

export async function downloadGoogleDriveFile(fileId: string): Promise<string> {
  const cleanId = encodeURIComponent(fileId.trim());
  if (!cleanId) throw new Error("Drive File ID is required.");

  const token = await acquireAccessToken();
  const url = `${DRIVE_FILES_API}/${cleanId}?alt=media&supportsAllDrives=true`;

  const res = await fetch(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(120_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Google Drive download failed (${res.status}): ${errText.slice(0, 200)}`);
  }

  return res.text();
}

export async function deleteGoogleDriveFile(fileId: string): Promise<void> {
  const cleanId = encodeURIComponent(fileId.trim());
  if (!cleanId) return;

  const token = await acquireAccessToken();
  const url = `${DRIVE_FILES_API}/${cleanId}?supportsAllDrives=true`;

  const res = await fetch(url, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok && res.status !== 404) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Google Drive delete failed (${res.status}): ${errText.slice(0, 200)}`);
  }
}

export const defaultDriveClient: DriveClientAdapter = {
  isConfigured: isGoogleDriveConfigured,
  getServiceAccountEmail: getGoogleDriveServiceAccountEmail,
  uploadJsonFile: uploadJsonToGoogleDrive,
  listBackupFiles: listGoogleDriveFolderBackups,
  downloadFileContent: downloadGoogleDriveFile,
  deleteFile: deleteGoogleDriveFile,
};
