/**
 * Server-side Google Sheets REST API v4 helper (zero external dependencies).
 *
 * Uses Node built-ins (`node:crypto` + `fetch`) to authenticate with a Google
 * service account via RS256 JWT and sync madrasa signup applications to the
 * "Signups" tab of a configured spreadsheet.
 *
 * IMPORTANT:
 * - Server-side ONLY. Never import this module from a client component.
 * - Never log private keys, raw service-account JSON, JWTs, or OAuth tokens.
 * - Best-effort only: Supabase `public.madrasa_signup_applications` remains the
 *   source of truth; any Sheets error is caught, logged with applicationId, and
 *   never blocks a signup or admin approval/rejection.
 */

import crypto from "node:crypto";
import { getDhakaTimeParts, toDhakaDateString } from "@/lib/date-utils";
import type { SignupApplicationStatus } from "@/lib/signup-applications";

export const SIGNUPS_SHEET_TITLE = "Signups";

export const DEMO_REQUESTS_SHEET_TITLE = "DemoRequests";

export const DEMO_REQUESTS_SHEET_HEADERS = [
  "জমার সময়",
  "মাদ্রাসার নাম",
  "যোগাযোগের ব্যক্তি",
  "মোবাইল",
  "ইমেইল",
  "ছাত্রসংখ্যা",
  "বার্তা",
  "উৎস",
] as const;

export const SIGNUPS_SHEET_HEADERS = [
  "জমার সময়",
  "মাদ্রাসার নাম",
  "স্ট্যাটাস",
  "স্লাগ",
  "অ্যাডমিনের নাম",
  "ইমেইল",
  "ফোন",
  "ঠিকানা",
] as const;

const GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_SHEETS_API_BASE = "https://sheets.googleapis.com/v4/spreadsheets";
const GOOGLE_SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const DEFAULT_FETCH_TIMEOUT_MS = 8000;

/** Sensible pixel widths for the 8 columns (A..H). */
const COLUMN_WIDTHS_PX = [165, 220, 105, 150, 175, 220, 140, 280] as const;

interface RgbColor {
  red: number;
  green: number;
  blue: number;
}

const HEADER_BG_COLOR: RgbColor = { red: 0.945, green: 0.961, blue: 0.976 }; // #F1F5F9
const HEADER_TEXT_COLOR: RgbColor = { red: 0.118, green: 0.161, blue: 0.231 }; // #1E293B
const HEADER_BORDER_COLOR: RgbColor = { red: 0.796, green: 0.835, blue: 0.882 }; // #CBD5E1

const STATUS_STYLES: Record<
  SignupApplicationStatus,
  { backgroundColor: RgbColor; textColor: RgbColor }
> = {
  pending: {
    backgroundColor: { red: 0.996, green: 0.976, blue: 0.765 }, // light yellow #FEF9C3
    textColor: { red: 0.522, green: 0.302, blue: 0.055 }, // #854D0E
  },
  approved: {
    backgroundColor: { red: 0.863, green: 0.988, blue: 0.906 }, // light green #DCFCE7
    textColor: { red: 0.086, green: 0.396, blue: 0.204 }, // #166534
  },
  rejected: {
    backgroundColor: { red: 0.996, green: 0.886, blue: 0.886 }, // light red #FEE2E2
    textColor: { red: 0.6, green: 0.106, blue: 0.106 }, // #991B1B
  },
};

export interface ServiceAccountCredentials {
  client_email: string;
  private_key: string;
}

export interface SignupSheetRowInput {
  submittedAt?: Date | string | number;
  madrasaName: string;
  status?: SignupApplicationStatus;
  proposedSlug: string;
  adminName: string;
  adminEmail: string;
  contactPhone?: string;
  address?: string;
}

export interface GoogleSheetsSyncResult {
  ok: boolean;
  skipped?: boolean;
  rowNumber?: number;
  reason?: string;
}

export interface DemoRequestSheetRowInput {
  submittedAt?: Date | string | number;
  madrasaName: string;
  contactPerson: string;
  phone: string;
  email: string;
  studentCount?: string;
  message?: string;
  source?: string;
}

export function buildDemoRequestSheetRow(
  input: DemoRequestSheetRowInput
): [string, string, string, string, string, string, string, string] {
  return [
    formatDhakaDateTime(input.submittedAt ?? new Date()),
    String(input.madrasaName ?? ""),
    String(input.contactPerson ?? ""),
    String(input.phone ?? ""),
    String(input.email ?? ""),
    String(input.studentCount ?? ""),
    String(input.message ?? ""),
    String(input.source ?? "qawmierp.shop demo form"),
  ];
}

export interface GoogleSheetsRuntimeDeps {
  fetchFn?: typeof fetch;
  env?: Record<string, string | undefined>;
  nowMs?: () => number;
}

// Module-memory caches (token until near expiry; confirmed sheetId per spreadsheet)
let cachedToken: { clientEmail: string; accessToken: string; expiresAtMs: number } | null = null;
const cachedSheetIds = new Map<string, number>();

/** Resets in-memory token and sheet-id caches (for unit tests). */
export function resetGoogleSheetsCacheForTesting(): void {
  cachedToken = null;
  cachedSheetIds.clear();
}

/**
 * Formats a timestamp in Asia/Dhaka local time as `YYYY-MM-DD HH:mm:ss`.
 */
export function formatDhakaDateTime(
  input: Date | string | number = new Date()
): string {
  const d = input instanceof Date ? input : new Date(input);
  if (isNaN(d.getTime())) return "";
  const datePart = toDhakaDateString(d);
  const { hours, minutes, seconds } = getDhakaTimeParts(d);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${datePart} ${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Maps a signup submission into the exact 8-column row order for the "Signups" tab:
 * জমার সময় | মাদ্রাসার নাম | স্ট্যাটাস | স্লাগ | অ্যাডমিনের নাম | ইমেইল | ফোন | ঠিকানা
 */
export function buildSignupSheetRow(
  input: SignupSheetRowInput
): [string, string, string, string, string, string, string, string] {
  return [
    formatDhakaDateTime(input.submittedAt ?? new Date()),
    String(input.madrasaName ?? ""),
    String(input.status ?? "pending"),
    String(input.proposedSlug ?? ""),
    String(input.adminName ?? ""),
    String(input.adminEmail ?? ""),
    String(input.contactPhone ?? ""),
    String(input.address ?? ""),
  ];
}

/**
 * Parses `GOOGLE_SHEETS_SPREADSHEET_ID` and `GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON`.
 * Returns `null` if either env var is absent or empty (silent no-op mode).
 */
function readSheetsConfig(
  env: Record<string, string | undefined> = process.env
): { spreadsheetId: string; credentials: ServiceAccountCredentials } | null {
  const spreadsheetId = String(env.GOOGLE_SHEETS_SPREADSHEET_ID || "").trim();
  const rawJson = String(env.GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON || "").trim();
  if (!spreadsheetId || !rawJson) {
    return null;
  }

  let parsed: any;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("Invalid GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON format");
  }

  const clientEmail = String(parsed?.client_email || "").trim();
  const privateKey = String(parsed?.private_key || "")
    .replace(/\\n/g, "\n")
    .trim();

  if (!clientEmail || !privateKey) {
    throw new Error(
      "GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON missing client_email or private_key"
    );
  }

  return {
    spreadsheetId,
    credentials: { client_email: clientEmail, private_key: privateKey },
  };
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

/**
 * Builds an RS256-signed JWT assertion for Google OAuth2 service-account token exchange.
 */
export function createServiceAccountJwt(
  credentials: ServiceAccountCredentials,
  nowSec: number = Math.floor(Date.now() / 1000)
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: credentials.client_email,
      scope: GOOGLE_SHEETS_SCOPE,
      aud: GOOGLE_OAUTH_TOKEN_URL,
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );

  const signingInput = `${header}.${payload}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(credentials.private_key, "base64url");
  return `${signingInput}.${signature}`;
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number = DEFAULT_FETCH_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function getAccessToken(
  credentials: ServiceAccountCredentials,
  deps?: GoogleSheetsRuntimeDeps
): Promise<string> {
  const nowMs = deps?.nowMs ? deps.nowMs() : Date.now();
  if (
    cachedToken &&
    cachedToken.clientEmail === credentials.client_email &&
    cachedToken.expiresAtMs > nowMs
  ) {
    return cachedToken.accessToken;
  }

  const fetchFn = deps?.fetchFn || fetch;
  const assertion = createServiceAccountJwt(
    credentials,
    Math.floor(nowMs / 1000)
  );
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  }).toString();

  const res = await fetchWithTimeout(fetchFn, GOOGLE_OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });

  if (!res.ok) {
    throw new Error(`OAuth token exchange failed (HTTP ${res.status})`);
  }

  const json = (await res.json()) as {
    access_token?: string;
    expires_in?: number;
  };
  if (!json?.access_token) {
    throw new Error("OAuth token response missing access_token");
  }

  const expiresInSec = Number(json.expires_in) || 3600;
  // Refresh 2 minutes early to avoid near-expiry race conditions
  const ttlMs = Math.max(60, expiresInSec - 120) * 1000;
  cachedToken = {
    clientEmail: credentials.client_email,
    accessToken: json.access_token,
    expiresAtMs: nowMs + ttlMs,
  };
  return json.access_token;
}

async function sheetsRequest(
  fetchFn: typeof fetch,
  accessToken: string,
  url: string,
  init: RequestInit = {}
): Promise<any> {
  const res = await fetchWithTimeout(fetchFn, url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(
      `Sheets API HTTP ${res.status}${errText ? `: ${errText.slice(0, 200)}` : ""}`
    );
  }

  return res.json().catch(() => ({}));
}

function buildStatusCellFormatRequest(
  sheetId: number,
  rowIndex0: number,
  status: SignupApplicationStatus
) {
  const style = STATUS_STYLES[status] || STATUS_STYLES.pending;
  return {
    repeatCell: {
      range: {
        sheetId,
        startRowIndex: rowIndex0,
        endRowIndex: rowIndex0 + 1,
        startColumnIndex: 2,
        endColumnIndex: 3,
      },
      cell: {
        userEnteredFormat: {
          backgroundColor: style.backgroundColor,
          horizontalAlignment: "CENTER",
          verticalAlignment: "MIDDLE",
          wrapStrategy: "CLIP",
          textFormat: {
            bold: true,
            foregroundColor: style.textColor,
          },
        },
      },
      fields:
        "userEnteredFormat(backgroundColor,horizontalAlignment,verticalAlignment,wrapStrategy,textFormat)",
    },
  };
}

function buildSheetSetupRequests(sheetId: number, headerCount: number = SIGNUPS_SHEET_HEADERS.length): any[] {
  const requests: any[] = [
    // Freeze header row
    {
      updateSheetProperties: {
        properties: {
          sheetId,
          gridProperties: {
            frozenRowCount: 1,
          },
        },
        fields: "gridProperties.frozenRowCount",
      },
    },
    // Style header row: bold + light neutral background + subtle bottom border
    {
      repeatCell: {
        range: {
          sheetId,
          startRowIndex: 0,
          endRowIndex: 1,
          startColumnIndex: 0,
          endColumnIndex: headerCount,
        },
        cell: {
          userEnteredFormat: {
            backgroundColor: HEADER_BG_COLOR,
            verticalAlignment: "MIDDLE",
            wrapStrategy: "CLIP",
            textFormat: {
              bold: true,
              foregroundColor: HEADER_TEXT_COLOR,
            },
            borders: {
              bottom: {
                style: "SOLID",
                width: 1,
                color: HEADER_BORDER_COLOR,
              },
            },
          },
        },
        fields:
          "userEnteredFormat(backgroundColor,verticalAlignment,wrapStrategy,textFormat,borders.bottom)",
      },
    },
    // Single-line (CLIP) on cols A..G for data rows
    {
      repeatCell: {
        range: {
          sheetId,
          startRowIndex: 1,
          startColumnIndex: 0,
          endColumnIndex: 7,
        },
        cell: {
          userEnteredFormat: {
            verticalAlignment: "MIDDLE",
            wrapStrategy: "CLIP",
          },
        },
        fields: "userEnteredFormat(verticalAlignment,wrapStrategy)",
      },
    },
    // Wrap text on ঠিকানা (col H / index 7) for data rows
    {
      repeatCell: {
        range: {
          sheetId,
          startRowIndex: 1,
          startColumnIndex: 7,
          endColumnIndex: 8,
        },
        cell: {
          userEnteredFormat: {
            verticalAlignment: "MIDDLE",
            wrapStrategy: "WRAP",
          },
        },
        fields: "userEnteredFormat(verticalAlignment,wrapStrategy)",
      },
    },
    // Auto-filter on the header row across all 8 columns
    {
      setBasicFilter: {
        filter: {
          range: {
            sheetId,
            startRowIndex: 0,
            startColumnIndex: 0,
            endColumnIndex: headerCount,
          },
        },
      },
    },
  ];

  // Sensible column widths for A..H
  COLUMN_WIDTHS_PX.forEach((pixelSize, colIdx) => {
    requests.push({
      updateDimensionProperties: {
        range: {
          sheetId,
          dimension: "COLUMNS",
          startIndex: colIdx,
          endIndex: colIdx + 1,
        },
        properties: { pixelSize },
        fields: "pixelSize",
      },
    });
  });

  return requests;
}

/**
 * Ensures the "Signups" tab exists (creating it with the 8-column header row and
 * clean formatting if absent). When `createIfMissing` is false, returns `null` if
 * the tab does not exist yet.
 */
async function resolveSheetId(
  spreadsheetId: string,
  accessToken: string,
  fetchFn: typeof fetch,
  createIfMissing: boolean,
  title: string = SIGNUPS_SHEET_TITLE,
  headers: readonly string[] = SIGNUPS_SHEET_HEADERS
): Promise<number | null> {
  const cacheKey = `${spreadsheetId}:${title}`;
  const cached = cachedSheetIds.get(cacheKey);
  if (typeof cached === "number") {
    return cached;
  }

  const metaUrl = `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(
    spreadsheetId
  )}?fields=sheets(properties(sheetId,title))`;
  const meta = await sheetsRequest(fetchFn, accessToken, metaUrl, {
    method: "GET",
  });

  const sheets: Array<{ properties?: { sheetId?: number; title?: string } }> =
    Array.isArray(meta?.sheets) ? meta.sheets : [];
  const existing = sheets.find(
    (s) => s?.properties?.title === title
  );

  let sheetId: number | null =
    typeof existing?.properties?.sheetId === "number"
      ? existing.properties.sheetId
      : null;

  let needsHeaderAndFormatting = false;

  if (sheetId === null) {
    if (!createIfMissing) return null;

    const addRes = await sheetsRequest(
      fetchFn,
      accessToken,
      `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      {
        method: "POST",
        body: JSON.stringify({
          requests: [
            {
              addSheet: {
                properties: {
                  title,
                  gridProperties: {
                    rowCount: 1000,
                    columnCount: headers.length,
                    frozenRowCount: 1,
                  },
                },
              },
            },
          ],
        }),
      }
    );

    const createdId = addRes?.replies?.[0]?.addSheet?.properties?.sheetId;
    if (typeof createdId !== "number") {
      throw new Error(`Failed to determine sheetId after creating ${title} tab`);
    }
    sheetId = createdId;
    needsHeaderAndFormatting = true;
  } else if (createIfMissing) {
    // Check whether header row is already populated
    const headerRange = encodeURIComponent(`${title}!A1:H1`);
    const headerRes = await sheetsRequest(
      fetchFn,
      accessToken,
      `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(
        spreadsheetId
      )}/values/${headerRange}`,
      { method: "GET" }
    );
    const existingHeader = Array.isArray(headerRes?.values?.[0])
      ? headerRes.values[0]
      : [];
    if (existingHeader.length === 0) {
      needsHeaderAndFormatting = true;
    }
  }

  if (needsHeaderAndFormatting && sheetId !== null) {
    const headerRange = encodeURIComponent(`${title}!A1:H1`);
    await sheetsRequest(
      fetchFn,
      accessToken,
      `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(
        spreadsheetId
      )}/values/${headerRange}?valueInputOption=RAW`,
      {
        method: "PUT",
        body: JSON.stringify({
          values: [[...headers]],
        }),
      }
    );

    await sheetsRequest(
      fetchFn,
      accessToken,
      `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
      {
        method: "POST",
        body: JSON.stringify({
          requests: buildSheetSetupRequests(sheetId, headers.length),
        }),
      }
    );
  }

  if (sheetId !== null) {
    cachedSheetIds.set(cacheKey, sheetId);
  }
  return sheetId;
}

/**
 * Extracts the 1-based row number from a Sheets API updatedRange string such as
 * `'Signups'!A2:H2` or `Signups!A15:H15`.
 */
export function parseRowNumberFromRange(range?: string | null): number | null {
  if (!range) return null;
  const match = String(range).match(/![A-Z]+(\d+)(?::[A-Z]+\d+)?$/i);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

/**
 * Locates the 1-based sheet row number for a signup application inside `A2:H` rows
 * by matching normalized `admin_email` (Col F, index 5) AND `proposed_slug` (Col D, index 3).
 *
 * Scans from bottom to top and prefers a `pending` row if duplicates ever exist,
 * ensuring one application maps to one row without creating duplicates.
 */
export function findSignupRowNumber(
  dataRows: string[][],
  criteria: { adminEmail: string; proposedSlug: string }
): { rowNumber: number; currentSlug: string } | null {
  const targetEmail = String(criteria.adminEmail || "").trim().toLowerCase();
  const targetSlug = String(criteria.proposedSlug || "").trim().toLowerCase();
  if (!targetEmail || !targetSlug) return null;

  let fallbackMatch: { rowNumber: number; currentSlug: string } | null = null;

  for (let i = dataRows.length - 1; i >= 0; i--) {
    const row = dataRows[i];
    if (!Array.isArray(row)) continue;
    const rowEmail = String(row[5] || "").trim().toLowerCase();
    const rowSlug = String(row[3] || "").trim().toLowerCase();
    if (rowEmail !== targetEmail || rowSlug !== targetSlug) continue;

    const rowNumber = i + 2; // dataRows starts at sheet row 2 (row 1 is header)
    const rowStatus = String(row[2] || "").trim().toLowerCase();
    if (rowStatus === "pending") {
      return { rowNumber, currentSlug: String(row[3] || "") };
    }
    if (!fallbackMatch) {
      fallbackMatch = { rowNumber, currentSlug: String(row[3] || "") };
    }
  }

  return fallbackMatch;
}

/**
 * Part A — Appends one row to the "Signups" tab after a signup application is saved.
 * Never throws; any error is logged with `applicationId` (never credentials) and swallowed.
 */
export async function appendSignupToGoogleSheet(
  params: SignupSheetRowInput & { applicationId: string },
  deps?: GoogleSheetsRuntimeDeps
): Promise<GoogleSheetsSyncResult> {
  if (typeof window !== "undefined") {
    return { ok: false, skipped: true, reason: "browser_context" };
  }

  try {
    const config = readSheetsConfig(deps?.env);
    if (!config) {
      return { ok: false, skipped: true, reason: "not_configured" };
    }

    const fetchFn = deps?.fetchFn || fetch;
    const accessToken = await getAccessToken(config.credentials, deps);
    const sheetId = await resolveSheetId(
      config.spreadsheetId,
      accessToken,
      fetchFn,
      true
    );
    if (sheetId === null) {
      return { ok: false, reason: "sheet_unavailable" };
    }

    const row = buildSignupSheetRow({
      submittedAt: params.submittedAt,
      madrasaName: params.madrasaName,
      status: params.status ?? "pending",
      proposedSlug: params.proposedSlug,
      adminName: params.adminName,
      adminEmail: params.adminEmail,
      contactPhone: params.contactPhone,
      address: params.address,
    });

    const appendRange = encodeURIComponent(`${SIGNUPS_SHEET_TITLE}!A:H`);
    const appendRes = await sheetsRequest(
      fetchFn,
      accessToken,
      `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(
        config.spreadsheetId
      )}/values/${appendRange}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      {
        method: "POST",
        body: JSON.stringify({ values: [row] }),
      }
    );

    const rowNumber = parseRowNumberFromRange(appendRes?.updates?.updatedRange);
    if (rowNumber && rowNumber >= 2) {
      const rowIndex0 = rowNumber - 1;
      await sheetsRequest(
        fetchFn,
        accessToken,
        `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(
          config.spreadsheetId
        )}:batchUpdate`,
        {
          method: "POST",
          body: JSON.stringify({
            requests: [
              // Keep cols A..G single-line & vertically centered
              {
                repeatCell: {
                  range: {
                    sheetId,
                    startRowIndex: rowIndex0,
                    endRowIndex: rowIndex0 + 1,
                    startColumnIndex: 0,
                    endColumnIndex: 7,
                  },
                  cell: {
                    userEnteredFormat: {
                      verticalAlignment: "MIDDLE",
                      wrapStrategy: "CLIP",
                    },
                  },
                  fields: "userEnteredFormat(verticalAlignment,wrapStrategy)",
                },
              },
              // Wrap ঠিকানা (col H)
              {
                repeatCell: {
                  range: {
                    sheetId,
                    startRowIndex: rowIndex0,
                    endRowIndex: rowIndex0 + 1,
                    startColumnIndex: 7,
                    endColumnIndex: 8,
                  },
                  cell: {
                    userEnteredFormat: {
                      verticalAlignment: "MIDDLE",
                      wrapStrategy: "WRAP",
                    },
                  },
                  fields: "userEnteredFormat(verticalAlignment,wrapStrategy)",
                },
              },
              // Status cell colour-coding
              buildStatusCellFormatRequest(
                sheetId,
                rowIndex0,
                params.status ?? "pending"
              ),
            ],
          }),
        }
      );
    }

    return { ok: true, rowNumber: rowNumber ?? undefined };
  } catch (err: any) {
    // Invalidate sheetId cache on error in case the tab was deleted/recreated
    const sid = String(
      (deps?.env || process.env).GOOGLE_SHEETS_SPREADSHEET_ID || ""
    ).trim();
    if (sid) for (const k of [...cachedSheetIds.keys()]) if (k.startsWith(`${sid}:`)) cachedSheetIds.delete(k);

    console.error("[google-sheets] Failed to append signup application row", {
      applicationId: params.applicationId,
      error: err?.message || "Unknown error",
    });
    return { ok: false, reason: err?.message || "append_failed" };
  }
}

/**
 * Part B — Syncs status ("approved" | "rejected") and optional approved slug onto the
 * existing row in the "Signups" tab, located by `admin_email` + `proposed_slug`.
 * Never throws; never blocks admin approve/reject actions.
 */
export async function syncSignupStatusToGoogleSheet(
  params: {
    applicationId: string;
    adminEmail: string;
    proposedSlug: string;
    status: "approved" | "rejected";
    approvedSlug?: string;
  },
  deps?: GoogleSheetsRuntimeDeps
): Promise<GoogleSheetsSyncResult> {
  if (typeof window !== "undefined") {
    return { ok: false, skipped: true, reason: "browser_context" };
  }

  try {
    const config = readSheetsConfig(deps?.env);
    if (!config) {
      return { ok: false, skipped: true, reason: "not_configured" };
    }

    const fetchFn = deps?.fetchFn || fetch;
    const accessToken = await getAccessToken(config.credentials, deps);
    const sheetId = await resolveSheetId(
      config.spreadsheetId,
      accessToken,
      fetchFn,
      false
    );
    if (sheetId === null) {
      console.warn("[google-sheets] Signups tab not found for status sync", {
        applicationId: params.applicationId,
      });
      return { ok: false, reason: "sheet_not_found" };
    }

    const readRange = encodeURIComponent(`${SIGNUPS_SHEET_TITLE}!A2:H`);
    const readRes = await sheetsRequest(
      fetchFn,
      accessToken,
      `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(
        config.spreadsheetId
      )}/values/${readRange}`,
      { method: "GET" }
    );

    const dataRows: string[][] = Array.isArray(readRes?.values)
      ? readRes.values
      : [];
    const match = findSignupRowNumber(dataRows, {
      adminEmail: params.adminEmail,
      proposedSlug: params.proposedSlug,
    });

    if (!match) {
      console.warn("[google-sheets] Matching signup row not found for status sync", {
        applicationId: params.applicationId,
      });
      return { ok: false, reason: "row_not_found" };
    }

    const { rowNumber, currentSlug } = match;
    const normalizedApprovedSlug = String(params.approvedSlug || "").trim();
    const shouldUpdateSlug =
      params.status === "approved" &&
      Boolean(normalizedApprovedSlug) &&
      normalizedApprovedSlug.toLowerCase() !== currentSlug.trim().toLowerCase();

    if (shouldUpdateSlug) {
      const updateRange = encodeURIComponent(
        `${SIGNUPS_SHEET_TITLE}!C${rowNumber}:D${rowNumber}`
      );
      await sheetsRequest(
        fetchFn,
        accessToken,
        `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(
          config.spreadsheetId
        )}/values/${updateRange}?valueInputOption=RAW`,
        {
          method: "PUT",
          body: JSON.stringify({
            values: [[params.status, normalizedApprovedSlug]],
          }),
        }
      );
    } else {
      const updateRange = encodeURIComponent(
        `${SIGNUPS_SHEET_TITLE}!C${rowNumber}`
      );
      await sheetsRequest(
        fetchFn,
        accessToken,
        `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(
          config.spreadsheetId
        )}/values/${updateRange}?valueInputOption=RAW`,
        {
          method: "PUT",
          body: JSON.stringify({
            values: [[params.status]],
          }),
        }
      );
    }

    await sheetsRequest(
      fetchFn,
      accessToken,
      `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(
        config.spreadsheetId
      )}:batchUpdate`,
      {
        method: "POST",
        body: JSON.stringify({
          requests: [
            buildStatusCellFormatRequest(sheetId, rowNumber - 1, params.status),
          ],
        }),
      }
    );

    return { ok: true, rowNumber };
  } catch (err: any) {
    const sid = String(
      (deps?.env || process.env).GOOGLE_SHEETS_SPREADSHEET_ID || ""
    ).trim();
    if (sid) for (const k of [...cachedSheetIds.keys()]) if (k.startsWith(`${sid}:`)) cachedSheetIds.delete(k);

    console.error("[google-sheets] Failed to sync signup status", {
      applicationId: params.applicationId,
      status: params.status,
      error: err?.message || "Unknown error",
    });
    return { ok: false, reason: err?.message || "status_sync_failed" };
  }
}

/**
 * Appends one demo-request row to the "DemoRequests" tab of the same
 * spreadsheet as signups (created with headers if absent; Signups tab is
 * never touched). Never throws.
 */
export async function appendDemoRequestToGoogleSheet(
  params: DemoRequestSheetRowInput,
  deps?: GoogleSheetsRuntimeDeps
): Promise<GoogleSheetsSyncResult> {
  if (typeof window !== "undefined") {
    return { ok: false, skipped: true, reason: "browser_context" };
  }
  try {
    const config = readSheetsConfig(deps?.env);
    if (!config) return { ok: false, skipped: true, reason: "not_configured" };
    const fetchFn = deps?.fetchFn || fetch;
    const accessToken = await getAccessToken(config.credentials, deps);
    const sheetId = await resolveSheetId(
      config.spreadsheetId,
      accessToken,
      fetchFn,
      true,
      DEMO_REQUESTS_SHEET_TITLE,
      DEMO_REQUESTS_SHEET_HEADERS
    );
    if (sheetId === null) return { ok: false, reason: "sheet_unavailable" };
    const row = buildDemoRequestSheetRow(params);
    const appendRange = encodeURIComponent(`${DEMO_REQUESTS_SHEET_TITLE}!A:H`);
    const appendRes = await sheetsRequest(
      fetchFn,
      accessToken,
      `${GOOGLE_SHEETS_API_BASE}/${encodeURIComponent(
        config.spreadsheetId
      )}/values/${appendRange}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      { method: "POST", body: JSON.stringify({ values: [row] }) }
    );
    const rowNumber = parseRowNumberFromRange(appendRes?.updates?.updatedRange);
    return { ok: true, rowNumber: rowNumber ?? undefined };
  } catch (err: any) {
    console.error("[google-sheets] Failed to append demo request row", {
      error: err?.message || "Unknown error",
    });
    return { ok: false, reason: err?.message || "append_failed" };
  }
}
