import crypto from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SIGNUPS_SHEET_HEADERS,
  SIGNUPS_SHEET_TITLE,
  appendSignupToGoogleSheet,
  buildSignupSheetRow,
  createServiceAccountJwt,
  findSignupRowNumber,
  formatDhakaDateTime,
  parseRowNumberFromRange,
  resetGoogleSheetsCacheForTesting,
  syncSignupStatusToGoogleSheet,
} from "@/lib/google-sheets";
import {
  approveSignupApplication,
  rejectSignupApplication,
  submitMadrasaSignupApplication,
} from "@/lib/signup-applications-server";
import type { PlatformAdminActor } from "@/lib/platform-admin";

let testPublicKeyPem = "";
let testPrivateKeyPem = "";
const TEST_CLIENT_EMAIL = "test-sheets-sync@example-project.iam.gserviceaccount.com";
const TEST_SPREADSHEET_ID = "test-spreadsheet-id-12345";

function makeTestEnv(): Record<string, string> {
  return {
    GOOGLE_SHEETS_SPREADSHEET_ID: TEST_SPREADSHEET_ID,
    GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: TEST_CLIENT_EMAIL,
      private_key: testPrivateKeyPem,
    }),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeFakeSupabaseForSignup(options?: {
  existingApps?: any[];
  appById?: Record<string, any>;
}) {
  const insertedApps: any[] = [];
  const updatedApps: any[] = [];

  const db = {
    from(table: string) {
      if (table === "madrasa_settings") {
        return {
          select() {
            return {
              eq() {
                return {
                  eq: async () => ({ data: [], error: null }),
                };
              },
            };
          },
        };
      }
      if (table === "madrasas") {
        return {
          select() {
            return Promise.resolve({ data: [], error: null });
          },
          update() {
            return {
              eq: async () => ({ data: null, error: null }),
            };
          },
        };
      }
      if (table === "madrasa_signup_applications") {
        return {
          select() {
            return {
              order() {
                return {
                  limit: async () => ({
                    data: options?.existingApps || [],
                    error: null,
                  }),
                };
              },
              eq(_col: string, id: string) {
                return {
                  maybeSingle: async () => ({
                    data: options?.appById?.[id] || null,
                    error: null,
                  }),
                };
              },
            };
          },
          insert(payload: any) {
            insertedApps.push(payload);
            return {
              select() {
                return {
                  single: async () => ({
                    data: { id: "app-uuid-94" },
                    error: null,
                  }),
                };
              },
            };
          },
          update(payload: any) {
            updatedApps.push(payload);
            return {
              eq: async () => ({ data: null, error: null }),
            };
          },
        };
      }
      throw new Error(`Unexpected table in test mock: ${table}`);
    },
  };

  return { db, insertedApps, updatedApps };
}

beforeAll(() => {
  // Generate an ephemeral RSA keypair at test runtime (no static credentials in repo)
  const pair = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  testPublicKeyPem = pair.publicKey;
  testPrivateKeyPem = pair.privateKey;
});

beforeEach(() => {
  resetGoogleSheetsCacheForTesting();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("FOLLOWUP94 — Google Sheets signup row mapping & formatting helpers", () => {
  it("uses the exact 8 Bengali column headers in order", () => {
    expect(SIGNUPS_SHEET_TITLE).toBe("Signups");
    expect(SIGNUPS_SHEET_HEADERS).toEqual([
      "জমার সময়",
      "মাদ্রাসার নাম",
      "স্ট্যাটাস",
      "স্লাগ",
      "অ্যাডমিনের নাম",
      "ইমেইল",
      "ফোন",
      "ঠিকানা",
    ]);
    expect(SIGNUPS_SHEET_HEADERS).toHaveLength(8);
  });

  it("formats timestamps in Asia/Dhaka local time (YYYY-MM-DD HH:mm:ss) including date rollover", () => {
    // 2026-12-06T18:30:05Z is 2026-12-07 00:30:05 in Asia/Dhaka (UTC+6)
    expect(formatDhakaDateTime("2026-12-06T18:30:05.000Z")).toBe(
      "2026-12-07 00:30:05"
    );
    // 2026-05-10T04:05:09Z is 2026-05-10 10:05:09 in Asia/Dhaka
    expect(formatDhakaDateTime("2026-05-10T04:05:09.000Z")).toBe(
      "2026-05-10 10:05:09"
    );
  });

  it("maps signup input into the exact 8-column row with pending default", () => {
    const row = buildSignupSheetRow({
      submittedAt: "2026-12-06T12:15:30.000Z",
      madrasaName: "জামিয়া ইসলামিয়া দারুল উলূম",
      proposedSlug: "darul-ulum",
      adminName: "মাওলানা আবদুল্লাহ",
      adminEmail: "admin@darululum.org",
      contactPhone: "01711000000",
      address: "উত্তরা, ঢাকা-১২৩০",
    });

    expect(row).toEqual([
      "2026-12-06 18:15:30",
      "জামিয়া ইসলামিয়া দারুল উলূম",
      "pending",
      "darul-ulum",
      "মাওলানা আবদুল্লাহ",
      "admin@darululum.org",
      "01711000000",
      "উত্তরা, ঢাকা-১২৩০",
    ]);
    expect(row).toHaveLength(8);
  });

  it("creates a verifiable RS256 JWT assertion with the spreadsheets scope", () => {
    const jwt = createServiceAccountJwt(
      { client_email: TEST_CLIENT_EMAIL, private_key: testPrivateKeyPem },
      1_700_000_000
    );
    const parts = jwt.split(".");
    expect(parts).toHaveLength(3);

    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    expect(header).toEqual({ alg: "RS256", typ: "JWT" });
    expect(payload).toEqual({
      iss: TEST_CLIENT_EMAIL,
      scope: "https://www.googleapis.com/auth/spreadsheets",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_700_000_000,
      exp: 1_700_003_600,
    });

    const verifier = crypto.createVerify("RSA-SHA256");
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    expect(verifier.verify(testPublicKeyPem, parts[2], "base64url")).toBe(true);
  });

  it("parses 1-based row numbers from Sheets updatedRange strings", () => {
    expect(parseRowNumberFromRange("'Signups'!A2:H2")).toBe(2);
    expect(parseRowNumberFromRange("Signups!A42:H42")).toBe(42);
    expect(parseRowNumberFromRange("invalid")).toBeNull();
  });

  it("locates the matching row by admin_email + proposed_slug, preferring pending from bottom", () => {
    const rows = [
      [
        "2026-12-01 10:00:00",
        "মাদ্রাসা ১",
        "rejected",
        "jamia-one",
        "আহমদ",
        "Admin@Jamia.org",
        "01700000001",
        "ঢাকা",
      ],
      [
        "2026-12-02 11:00:00",
        "মাদ্রাসা ২",
        "pending",
        "jamia-two",
        "মাহমুদ",
        "other@jamia.org",
        "01700000002",
        "চট্টগ্রাম",
      ],
      [
        "2026-12-05 12:00:00",
        "মাদ্রাসা ১ (পুনরায়)",
        "pending",
        "jamia-one",
        "আহমদ",
        "admin@jamia.org",
        "01700000001",
        "ঢাকা",
      ],
    ];

    // Row 0 is sheet row 2 (rejected), row 2 is sheet row 4 (pending) -> prefers row 4
    expect(
      findSignupRowNumber(rows, {
        adminEmail: "ADMIN@JAMIA.ORG",
        proposedSlug: "jamia-one",
      })
    ).toEqual({ rowNumber: 4, currentSlug: "jamia-one" });

    expect(
      findSignupRowNumber(rows, {
        adminEmail: "missing@jamia.org",
        proposedSlug: "jamia-one",
      })
    ).toBeNull();
  });
});

describe("FOLLOWUP94 — Google Sheets HTTP integration (mocked fetch)", () => {
  it("is a silent no-op with zero network calls when env vars are absent", async () => {
    const fetchSpy = vi.fn();
    const res = await appendSignupToGoogleSheet(
      {
        applicationId: "app-1",
        madrasaName: "টেস্ট মাদরাসা",
        proposedSlug: "test-madrasa",
        adminName: "আবদুল্লাহ",
        adminEmail: "a@test.org",
      },
      { fetchFn: fetchSpy as unknown as typeof fetch, env: {} }
    );

    expect(res).toEqual({ ok: false, skipped: true, reason: "not_configured" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("creates Signups tab + header + formatting on first run, appends row, and caches OAuth token", async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = [];
    let oauthCallCount = 0;

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();
      const body = init?.body ? String(init.body) : undefined;
      calls.push({ url, method, body });

      if (url === "https://oauth2.googleapis.com/token") {
        oauthCallCount += 1;
        return jsonResponse({ access_token: "mock-access-token", expires_in: 3600 });
      }
      if (url.includes("?fields=sheets")) {
        // Tab does not exist yet
        return jsonResponse({ sheets: [{ properties: { sheetId: 0, title: "Sheet1" } }] });
      }
      if (url.endsWith(":batchUpdate")) {
        const parsed = body ? JSON.parse(body) : {};
        if (parsed.requests?.[0]?.addSheet) {
          return jsonResponse({
            replies: [{ addSheet: { properties: { sheetId: 777, title: "Signups" } } }],
          });
        }
        return jsonResponse({ replies: [] });
      }
      if (url.includes("/values/") && method === "PUT") {
        return jsonResponse({ updatedCells: 8 });
      }
      if (url.includes(":append")) {
        return jsonResponse({
          updates: { updatedRange: "'Signups'!A2:H2" },
        });
      }
      return jsonResponse({}, 404);
    });

    const env = makeTestEnv();
    const first = await appendSignupToGoogleSheet(
      {
        applicationId: "app-101",
        submittedAt: "2026-12-06T06:00:00.000Z",
        madrasaName: "মাদরাসা আল-হুদা",
        proposedSlug: "al-huda",
        adminName: "হাফেজ করিম",
        adminEmail: "karim@alhuda.org",
        contactPhone: "01812345678",
        address: "মিরপুর, ঢাকা",
      },
      { fetchFn: mockFetch as unknown as typeof fetch, env }
    );

    expect(first).toEqual({ ok: true, rowNumber: 2 });
    expect(oauthCallCount).toBe(1);

    // Verify header row write with exact 8 columns
    const headerPut = calls.find(
      (c) => c.method === "PUT" && c.url.includes("Signups!A1%3AH1")
    );
    expect(headerPut).toBeDefined();
    expect(JSON.parse(headerPut!.body).values).toEqual([[...SIGNUPS_SHEET_HEADERS]]);

    // Verify setup batchUpdate includes freeze, auto-filter, column widths, wrap on col 7
    const setupBatch = calls.find(
      (c) =>
        c.url.endsWith(":batchUpdate") &&
        c.body &&
        c.body.includes("setBasicFilter")
    );
    expect(setupBatch).toBeDefined();
    const setupBody = JSON.parse(setupBatch!.body);
    expect(
      setupBody.requests.some((r: any) => r.updateSheetProperties?.properties?.gridProperties?.frozenRowCount === 1)
    ).toBe(true);
    expect(
      setupBody.requests.some((r: any) => r.setBasicFilter?.filter?.range?.sheetId === 777)
    ).toBe(true);

    // Verify append payload
    const appendCall = calls.find((c) => c.url.includes(":append"));
    expect(appendCall).toBeDefined();
    expect(appendCall!.url).toContain("valueInputOption=RAW");
    expect(JSON.parse(appendCall!.body).values).toEqual([
      [
        "2026-12-06 12:00:00",
        "মাদরাসা আল-হুদা",
        "pending",
        "al-huda",
        "হাফেজ করিম",
        "karim@alhuda.org",
        "01812345678",
        "মিরপুর, ঢাকা",
      ],
    ]);

    // Second append reuses cached token & cached sheetId (no second OAuth call)
    const second = await appendSignupToGoogleSheet(
      {
        applicationId: "app-102",
        submittedAt: "2026-12-06T07:00:00.000Z",
        madrasaName: "মাদরাসা নূর",
        proposedSlug: "madrasa-noor",
        adminName: "মাওলানা সাঈদ",
        adminEmail: "saeed@noor.org",
      },
      { fetchFn: mockFetch as unknown as typeof fetch, env }
    );
    expect(second).toEqual({ ok: true, rowNumber: 2 });
    expect(oauthCallCount).toBe(1);
  });

  it("syncs approved status + overridden final slug and updates status colour to light green", async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();
      const body = init?.body ? String(init.body) : undefined;
      calls.push({ url, method, body });

      if (url === "https://oauth2.googleapis.com/token") {
        return jsonResponse({ access_token: "mock-token", expires_in: 3600 });
      }
      if (url.includes("?fields=sheets")) {
        return jsonResponse({
          sheets: [{ properties: { sheetId: 55, title: "Signups" } }],
        });
      }
      if (url.includes("Signups!A2%3AH") && method === "GET") {
        return jsonResponse({
          values: [
            [
              "2026-12-06 12:00:00",
              "জামিয়া নূরিয়া",
              "pending",
              "jamia-noor",
              "মুফতি রহিম",
              "rahim@nooria.org",
              "01711111111",
              "সিলেট",
            ],
          ],
        });
      }
      if (method === "PUT" || url.endsWith(":batchUpdate")) {
        return jsonResponse({});
      }
      return jsonResponse({}, 404);
    });

    const res = await syncSignupStatusToGoogleSheet(
      {
        applicationId: "app-201",
        adminEmail: "rahim@nooria.org",
        proposedSlug: "jamia-noor",
        status: "approved",
        approvedSlug: "jamia-noor-bd",
      },
      { fetchFn: mockFetch as unknown as typeof fetch, env: makeTestEnv() }
    );

    expect(res).toEqual({ ok: true, rowNumber: 2 });

    // Both status (C2) and updated final slug (D2) written
    const putCall = calls.find((c) => c.method === "PUT");
    expect(putCall?.url).toContain("Signups!C2%3AD2");
    expect(JSON.parse(putCall!.body).values).toEqual([["approved", "jamia-noor-bd"]]);

    // Status colour updated to light green
    const fmtCall = calls.find((c) => c.url.endsWith(":batchUpdate"));
    const fmtReq = JSON.parse(fmtCall!.body).requests[0].repeatCell;
    expect(fmtReq.range).toMatchObject({
      sheetId: 55,
      startRowIndex: 1,
      endRowIndex: 2,
      startColumnIndex: 2,
      endColumnIndex: 3,
    });
    expect(fmtReq.cell.userEnteredFormat.backgroundColor.green).toBeGreaterThan(0.95);
  });

  it("syncs rejected status to Col C only and does not duplicate when row is missing", async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();
      const body = init?.body ? String(init.body) : undefined;
      calls.push({ url, method, body });

      if (url === "https://oauth2.googleapis.com/token") {
        return jsonResponse({ access_token: "mock-token", expires_in: 3600 });
      }
      if (url.includes("?fields=sheets")) {
        return jsonResponse({
          sheets: [{ properties: { sheetId: 55, title: "Signups" } }],
        });
      }
      if (url.includes("Signups!A2%3AH") && method === "GET") {
        return jsonResponse({
          values: [
            [
              "2026-12-06 12:00:00",
              "জামিয়া নূরিয়া",
              "pending",
              "jamia-noor",
              "মুফতি রহিম",
              "rahim@nooria.org",
              "01711111111",
              "সিলেট",
            ],
          ],
        });
      }
      return jsonResponse({});
    });

    const rejected = await syncSignupStatusToGoogleSheet(
      {
        applicationId: "app-202",
        adminEmail: "rahim@nooria.org",
        proposedSlug: "jamia-noor",
        status: "rejected",
      },
      { fetchFn: mockFetch as unknown as typeof fetch, env: makeTestEnv() }
    );
    expect(rejected).toEqual({ ok: true, rowNumber: 2 });

    const putCall = calls.find((c) => c.method === "PUT");
    expect(putCall?.url).toContain("Signups!C2?");
    expect(JSON.parse(putCall!.body).values).toEqual([["rejected"]]);

    // Missing row: logs warning, returns ok: false, never calls :append
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const missing = await syncSignupStatusToGoogleSheet(
      {
        applicationId: "app-missing",
        adminEmail: "nobody@example.org",
        proposedSlug: "no-such-slug",
        status: "rejected",
      },
      { fetchFn: mockFetch as unknown as typeof fetch, env: makeTestEnv() }
    );
    expect(missing).toEqual({ ok: false, reason: "row_not_found" });
    expect(calls.some((c) => c.url.includes(":append"))).toBe(false);
    expect(warnSpy).toHaveBeenCalled();
  });
});

describe("FOLLOWUP94 — Never-blocks-signup & never-blocks-admin-action guarantees", () => {
  it("submitMadrasaSignupApplication still succeeds when Google Sheets HTTP fails and never logs private key", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { db, insertedApps } = makeFakeSupabaseForSignup();

    const failingFetch = vi.fn(async () => {
      throw new Error("Simulated Sheets network outage");
    });

    const res = await submitMadrasaSignupApplication(
      {
        madrasaName: "জামিয়া ফারুকিয়া",
        proposedSlug: "jamia-faruqia",
        contactEmail: "info@faruqia.org",
        contactPhone: "01712345678",
        address: "গাজীপুর",
        adminName: "মাওলানা ফারুক",
        adminEmail: "faruq@faruqia.org",
      },
      {
        dbClient: db,
        nowMs: Date.parse("2026-12-06T10:00:00.000Z"),
        appendToSheetFn: (params) =>
          appendSignupToGoogleSheet(params, {
            fetchFn: failingFetch as unknown as typeof fetch,
            env: makeTestEnv(),
          }),
      }
    );

    expect(res.ok).toBe(true);
    expect(res.applicationId).toBe("app-uuid-94");
    expect(insertedApps).toHaveLength(1);
    expect(failingFetch).toHaveBeenCalled();

    // Error log must include applicationId and must NEVER contain the private key
    const loggedText = errSpy.mock.calls.map((c) => JSON.stringify(c)).join("\n");
    expect(loggedText).toContain("app-uuid-94");
    expect(loggedText).not.toContain("BEGIN PRIVATE KEY");
    expect(loggedText).not.toContain(testPrivateKeyPem.slice(20, 60));
  });

  it("approveSignupApplication still succeeds when Sheets status sync throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const actor: PlatformAdminActor = {
      userId: "platform-admin-1",
      email: "director@qawmierp.shop",
      fullName: "Platform Director",
      madrasaId: "platform-madrasa-1",
    };

    const { db } = makeFakeSupabaseForSignup({
      appById: {
        "app-approve-1": {
          id: "app-approve-1",
          madrasa_name: "জামিয়া সিদ্দিকিয়া",
          proposed_slug: "jamia-siddiqia",
          prefix: "JS",
          contact_email: "info@siddiqia.org",
          contact_phone: "01911223344",
          address: "বগুড়া",
          admin_name: "মাওলানা সিদ্দিক",
          admin_email: "siddiq@siddiqia.org",
          status: "pending",
        },
      },
    });

    const syncSpy = vi.fn(async () => {
      throw new Error("Sheets quota exceeded");
    });

    const res = await approveSignupApplication(
      {
        actor,
        applicationId: "app-approve-1",
        slugOverride: "siddiqia-bogura",
      },
      {
        dbClient: db,
        auditWriter: async () => {},
        createMadrasaFn: async () => ({
          ok: true,
          madrasaId: "madrasa-new-1",
          madrasaName: "জামিয়া সিদ্দিকিয়া",
          prefix: "JS",
          adminName: "মাওলানা সিদ্দিক",
          adminEmail: "siddiq@siddiqia.org",
        }),
        saveWebsiteFn: async () => ({ success: true } as any),
        baseDomain: "qawmierp.shop",
        syncSheetStatusFn: syncSpy,
      }
    );

    expect(res.ok).toBe(true);
    expect(res.slug).toBe("siddiqia-bogura");
    expect(syncSpy).toHaveBeenCalledWith({
      applicationId: "app-approve-1",
      adminEmail: "siddiq@siddiqia.org",
      proposedSlug: "jamia-siddiqia",
      status: "approved",
      approvedSlug: "siddiqia-bogura",
    });
  });

  it("rejectSignupApplication still succeeds when Sheets status sync throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const actor: PlatformAdminActor = {
      userId: "platform-admin-1",
      email: "director@qawmierp.shop",
      fullName: "Platform Director",
      madrasaId: "platform-madrasa-1",
    };

    const { db } = makeFakeSupabaseForSignup({
      appById: {
        "app-reject-1": {
          id: "app-reject-1",
          madrasa_name: "অসম্পূর্ণ আবেদন",
          proposed_slug: "incomplete-app",
          admin_email: "bad@example.org",
          status: "pending",
        },
      },
    });

    const syncSpy = vi.fn(async () => {
      throw new Error("Sheets 503 unavailable");
    });

    const res = await rejectSignupApplication(
      {
        actor,
        applicationId: "app-reject-1",
        reason: "সঠিক তথ্য প্রদান করা হয়নি",
      },
      {
        dbClient: db,
        auditWriter: async () => {},
        syncSheetStatusFn: syncSpy,
      }
    );

    expect(res.ok).toBe(true);
    expect(syncSpy).toHaveBeenCalledWith({
      applicationId: "app-reject-1",
      adminEmail: "bad@example.org",
      proposedSlug: "incomplete-app",
      status: "rejected",
    });
  });
});
