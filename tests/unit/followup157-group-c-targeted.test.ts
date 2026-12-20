import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  writeGuard: vi.fn(),
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
  getStructuredMadrasaSetting: vi.fn(),
  getMadrasaMetadata: vi.fn(),
  createStatelessSupabaseClient: vi.fn(),
  currentAppSession: vi.fn(),
  getUserPermissionContext: vi.fn(),
  assertActiveAccount: vi.fn(),
  checkMadrasaPlatformAccess: vi.fn(),
  findStudentByIdentifier: vi.fn(),
  resolveRequestSubdomainScope: vi.fn(),
  recordFailedLogin: vi.fn(),
  signInWithPassword: vi.fn(),
  getAuthUser: vi.fn(),
  getAuthMadrasaId: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ getAll: () => [], get: () => undefined })),
  headers: vi.fn(async () => new Headers()),
}));
vi.mock("@/lib/action-authorization", async () => {
  const actual = await vi.importActual<typeof import("@/lib/action-authorization")>(
    "@/lib/action-authorization",
  );
  return {
    ...actual,
    writeGuard: mocks.writeGuard,
  };
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
  createAdminClient: mocks.createAdminClient,
  getAuthUser: mocks.getAuthUser,
  getWebAppSession: vi.fn(async () => null),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));
vi.mock("@/lib/supabase/stateless", () => ({
  createStatelessSupabaseClient: mocks.createStatelessSupabaseClient,
}));
vi.mock("@/lib/app-session", () => ({
  currentAppSession: mocks.currentAppSession,
  SessionUnavailableError: class SessionUnavailableError extends Error {},
}));
vi.mock("@/lib/current-app-session", () => ({
  currentAppSession: mocks.currentAppSession,
  authUnavailable: vi.fn(() => false),
  SessionUnavailableError: class SessionUnavailableError extends Error {},
}));
vi.mock("@/lib/permissions-server", () => ({
  getUserPermissionContext: mocks.getUserPermissionContext,
  assertActiveAccount: mocks.assertActiveAccount,
}));
vi.mock("@/lib/platform-admin-server", () => ({
  checkMadrasaPlatformAccess: mocks.checkMadrasaPlatformAccess,
}));
vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: mocks.getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: mocks.getMadrasaMetadata,
  saveMadrasaMetadata: vi.fn(async () => true),
}));
vi.mock("@/lib/student-auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/student-auth")>("@/lib/student-auth");
  return {
    ...actual,
    findStudentByIdentifier: mocks.findStudentByIdentifier,
  };
});
vi.mock("@/lib/subdomain-server", () => ({
  resolveRequestSubdomainScope: mocks.resolveRequestSubdomainScope,
  getRequestHostRole: vi.fn(async () => "main"),
}));
vi.mock("@/lib/failed-login-audit", () => ({
  recordFailedLogin: mocks.recordFailedLogin,
}));
vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: mocks.getAuthMadrasaId,
}));
vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async () => ({ success: true })),
}));
vi.mock("@/lib/app-login", () => ({
  completeAppLogin: vi.fn(),
  checkPasswordChangeRateLimit: vi.fn(() => ({ allowed: true })),
}));

const MADRASA = "11111111-1111-4111-8111-111111111111";
const CLASS_ID = "44444444-4444-4444-8444-444444444441";
const SUBJECT_ID = "55555555-5555-4555-8555-555555555551";

describe("FOLLOWUP157 Group C — Sample Tagging, Logo Fallback, Holiday Tag Strip & Login Enumeration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.MOBILE_API_KEY = "test-mobile-key";
    mocks.writeGuard.mockResolvedValue({
      allowed: true,
      madrasaId: MADRASA,
      userId: "user-1",
      role: "admin",
      roles: ["admin"],
      permissions: ["*"],
      deniedPermissions: [],
    });
    mocks.resolveRequestSubdomainScope.mockResolvedValue({
      isTenantSubdomain: false,
      slug: null,
      madrasaId: null,
    });
    mocks.createStatelessSupabaseClient.mockReturnValue({
      auth: {
        signInWithPassword: mocks.signInWithPassword,
        getUser: vi.fn(async () => ({
          data: { user: { id: "user-1", email: "admin@test.com", user_metadata: {} } },
          error: null,
        })),
      },
    });
    mocks.currentAppSession.mockResolvedValue({
      user_id: "user-1",
      madrasa_id: MADRASA,
      id: "sess-1",
    });
    mocks.checkMadrasaPlatformAccess.mockResolvedValue({ allowed: true });
    const permContext = {
      userId: "user-1",
      madrasaId: MADRASA,
      role: "admin",
      roles: ["admin"],
      status: "ACTIVE",
      profile: { primaryRole: "admin" },
      summary: {
        effectivePermissions: ["communication.view", "communication.manage"],
        deniedPermissions: [],
        roles: ["admin"],
      },
    };
    mocks.getUserPermissionContext.mockResolvedValue(permContext);
    mocks.assertActiveAccount.mockResolvedValue({
      allowed: true,
      context: permContext,
    });
    mocks.createClient.mockResolvedValue({
      auth: { signInWithPassword: mocks.signInWithPassword },
    });
  });

  it("C1: seedSampleQuestionsForSubject tags rows with is_sample (fail-soft) and removeSampleQuestionsForSubject deletes ONLY samples", async () => {
    const insertedPayloads: any[][] = [];
    const deletedIds: string[] = [];

    const existingQuestions = [
      { id: "q-real-1", question_text: "বাস্তব প্রশ্ন", options: { chapter: "ক" }, is_sample: false },
      { id: "q-sample-1", question_text: "নমুনা ১", options: { is_sample: true }, is_sample: true },
      { id: "q-sample-2", question_text: "নমুনা ২", options: { is_sample: true } },
    ];

    const fakeDb: any = {
      from: (table: string) => {
        if (table === "classes" || table === "subjects") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { id: "ok" }, error: null }),
                }),
              }),
            }),
          };
        }
        if (table === "question_bank") {
          const q: any = {
            select: () => q,
            eq: () => q,
            order: () => q,
            insert: (rows: any[]) => {
              insertedPayloads.push(rows);
              return {
                select: async () => {
                  if (rows[0] && "is_sample" in rows[0]) {
                    return {
                      data: null,
                      error: { code: "42703", message: "column is_sample does not exist" },
                    };
                  }
                  return {
                    data: rows.map((r, i) => ({ id: `seeded-${i + 1}`, ...r })),
                    error: null,
                  };
                },
              };
            },
            delete: () => ({
              eq: () => ({
                in: (_col: string, ids: string[]) => {
                  deletedIds.push(...ids);
                  return {
                    select: async () => ({
                      data: ids.map((id) => ({ id })),
                      error: null,
                    }),
                  };
                },
              }),
            }),
            then: (resolve: any) => resolve({ data: existingQuestions, error: null }),
          };
          return q;
        }
        return { select: () => ({ eq: () => Promise.resolve({ data: [], error: null }) }) };
      },
    };
    mocks.createClient.mockResolvedValue(fakeDb);

    const { seedSampleQuestionsForSubject, removeSampleQuestionsForSubject } = await import(
      "@/app/actions/questions"
    );

    const seeded = await seedSampleQuestionsForSubject(CLASS_ID, SUBJECT_ID);
    expect((seeded as any).success).toBe(true);
    expect((seeded as any).count).toBeGreaterThan(0);
    expect(insertedPayloads[0][0].is_sample).toBe(true);
    expect(insertedPayloads[1][0].options.is_sample).toBe(true);

    const removed = await removeSampleQuestionsForSubject(CLASS_ID, SUBJECT_ID);
    expect(removed).toEqual({ success: true, deletedCount: 2 });
    expect(deletedIds).toEqual(["q-sample-1", "q-sample-2"]);
    expect(deletedIds).not.toContain("q-real-1");
  });

  it("C2: getMadrasaWebsiteConfig falls back to madrasa profile logo_url when stored website logo_url is empty string", async () => {
    const fakeAdminDb: any = {
      from: (table: string) => {
        const q: any = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => {
            if (table === "madrasas") {
              return {
                data: {
                  id: MADRASA,
                  name: "জামিয়া নুরিয়া",
                  slug: "jamia-nuria",
                  logo_url: "https://cdn.example.com/madrasa-logo.png",
                  phone: "01700000000",
                  email: "info@jamia.edu",
                  address: "ঢাকা",
                },
                error: null,
              };
            }
            return {
              data: {
                setting_value: {
                  enabled: true,
                  logo_url: "", // Empty stored string MUST fall back to profile logo!
                },
              },
              error: null,
            };
          },
        };
        return q;
      },
    };

    const { getMadrasaWebsiteConfig } = await import("@/lib/public-website-server");
    const result = await getMadrasaWebsiteConfig(MADRASA, fakeAdminDb);
    expect(result.config.logo_url).toBe("https://cdn.example.com/madrasa-logo.png");
  });

  it("C3: mobile notices endpoints and activity logs strip internal [HOLIDAY_REF:...] tags", async () => {
    const rawNotice = {
      id: "notice-1",
      madrasa_id: MADRASA,
      title: "ঈদের ছুটি",
      content: "[HOLIDAY_REF:hol-123]\nআগামীকাল পবিত্র ঈদের ছুটি থাকবে।",
      target_audience: "All",
      is_active: true,
      created_at: "2026-04-10T08:00:00Z",
    };

    const noticeDb: any = {
      from: (table: string) => {
        const q: any = {
          select: () => q,
          eq: () => q,
          or: () => q,
          order: () => q,
          range: async () => ({ data: [rawNotice], count: 1, error: null }),
          limit: () => q,
          single: async () => {
            if (table === "users") {
              return {
                data: {
                  id: "user-1",
                  email: "admin@test.com",
                  role: "admin",
                  madrasa_id: MADRASA,
                  status: "ACTIVE",
                },
                error: null,
              };
            }
            if (table === "notices") return { data: rawNotice, error: null };
            return { data: null, error: null };
          },
          maybeSingle: async () => {
            if (table === "users") {
              return {
                data: {
                  id: "user-1",
                  email: "admin@test.com",
                  role: "admin",
                  madrasa_id: MADRASA,
                  status: "ACTIVE",
                },
                error: null,
              };
            }
            if (table === "notices") return { data: rawNotice, error: null };
            return { data: null, error: null };
          },
          then: (resolve: any) =>
            resolve({
              data: table === "notices" ? [rawNotice] : [],
              error: null,
            }),
        };
        return q;
      },
    };
    mocks.createAdminClient.mockResolvedValue(noticeDb);

    const authHeaders = {
      "x-api-key": "test-mobile-key",
      authorization: "Bearer valid-jwt-token",
    };

    // Mobile list route
    const { GET: listNotices } = await import("@/app/api/mobile/notices/route");
    const listRes = await listNotices(
      new NextRequest("http://localhost/api/mobile/notices", { headers: authHeaders }),
    );
    const listJson = await listRes.json();
    expect(listRes.status).toBe(200);
    expect(listJson.data[0].content).toBe("আগামীকাল পবিত্র ঈদের ছুটি থাকবে।");
    expect(listJson.data[0].content).not.toContain("[HOLIDAY_REF:");

    // Mobile item route
    const { GET: getNoticeItem } = await import("@/app/api/mobile/notices/[id]/route");
    const itemRes = await getNoticeItem(
      new NextRequest("http://localhost/api/mobile/notices/notice-1", { headers: authHeaders }),
      { params: Promise.resolve({ id: "notice-1" }) },
    );
    const itemJson = await itemRes.json();
    expect(itemRes.status).toBe(200);
    expect(itemJson.data.content).toBe("আগামীকাল পবিত্র ঈদের ছুটি থাকবে।");
    expect(itemJson.data.content).not.toContain("[HOLIDAY_REF:");

    // Activity logs notice description
    mocks.getAuthUser.mockResolvedValue({ id: "user-1", email: "admin@test.com" });
    mocks.getAuthMadrasaId.mockResolvedValue(MADRASA);
    mocks.getMadrasaMetadata.mockResolvedValue({});
    mocks.createClient.mockResolvedValue(noticeDb);

    const { getActivityLogs } = await import("@/app/actions/activity-logs");
    const activity = await getActivityLogs({ module: "COMMUNICATION" });
    const noticeLog = activity.logs.find((l) => l.id === "nt_reg_notice-1");
    expect(noticeLog).toBeDefined();
    expect(noticeLog!.description).not.toContain("[HOLIDAY_REF:");
    expect(noticeLog!.description).toContain("আগামীকাল পবিত্র ঈদের ছুটি থাকবে।");
  });

  it("C4: student login returns identical generic error for unknown ID vs wrong password across server action, web API, and mobile API", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";

    const existingStudentResolved = {
      madrasaId: MADRASA,
      student: { id: "s1", madrasa_id: MADRASA },
      canonicalStudentId: "MM480001",
      portalEmail: "student_mm480001@qawmi.app",
      legacyPortalEmail: "mm-480001@qawmi.app",
      candidateEmails: ["student_mm480001@qawmi.app"],
    };

    mocks.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: "Invalid login credentials" },
    });

    const { login: serverActionLogin } = await import("@/app/actions/auth");
    const { POST: webLoginPost } = await import("@/app/api/auth/login/route");
    const { POST: mobileLoginPost } = await import("@/app/api/mobile/auth/login/route");

    // 1) Server Action
    mocks.findStudentByIdentifier.mockResolvedValueOnce(null);
    const fdUnknown = new FormData();
    fdUnknown.set("identifier", "MM-999999");
    fdUnknown.set("password", "wrong");
    const actionUnknown = await serverActionLogin(null, fdUnknown);

    mocks.findStudentByIdentifier.mockResolvedValueOnce(existingStudentResolved);
    const fdWrongPw = new FormData();
    fdWrongPw.set("identifier", "MM-480001");
    fdWrongPw.set("password", "wrong");
    const actionWrongPw = await serverActionLogin(null, fdWrongPw);

    expect(actionUnknown?.error).toBeTruthy();
    expect(actionWrongPw?.error).toBe(actionUnknown?.error);

    // 2) Web API
    mocks.findStudentByIdentifier.mockResolvedValueOnce(null);
    const webUnknownRes = await webLoginPost(
      new NextRequest("http://localhost/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ identifier: "MM-999999", password: "wrong" }),
      }),
    );
    const webUnknown = await webUnknownRes.json();

    mocks.findStudentByIdentifier.mockResolvedValueOnce(existingStudentResolved);
    const webWrongPwRes = await webLoginPost(
      new NextRequest("http://localhost/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ identifier: "MM-480001", password: "wrong" }),
      }),
    );
    const webWrongPw = await webWrongPwRes.json();

    expect(webUnknownRes.status).toBe(401);
    expect(webWrongPwRes.status).toBe(401);
    expect(webWrongPw.error).toBe(webUnknown.error);

    // 3) Mobile API
    mocks.findStudentByIdentifier.mockResolvedValueOnce(null);
    const mobUnknownRes = await mobileLoginPost(
      new NextRequest("http://localhost/api/mobile/auth/login", {
        method: "POST",
        headers: { "x-api-key": "test-mobile-key" },
        body: JSON.stringify({ identifier: "MM-999999", password: "wrong" }),
      }),
    );
    const mobUnknown = await mobUnknownRes.json();

    mocks.findStudentByIdentifier.mockResolvedValueOnce(existingStudentResolved);
    const mobWrongPwRes = await mobileLoginPost(
      new NextRequest("http://localhost/api/mobile/auth/login", {
        method: "POST",
        headers: { "x-api-key": "test-mobile-key" },
        body: JSON.stringify({ identifier: "MM-480001", password: "wrong" }),
      }),
    );
    const mobWrongPw = await mobWrongPwRes.json();

    expect(mobUnknownRes.status).toBe(401);
    expect(mobWrongPwRes.status).toBe(401);
    expect(mobWrongPw.message).toBe(mobUnknown.message);
  });
});
