import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  getAuthUserMock,
  getAuthMadrasaIdMock,
  loadServerPermissionsMock,
  createAdminClientMock,
  getStudentRiskScoresMock,
  getFinancialAnomaliesMock,
  listApprovalRequestsMock,
  mockDbState,
} = vi.hoisted(() => ({
  getAuthUserMock: vi.fn(),
  getAuthMadrasaIdMock: vi.fn(),
  loadServerPermissionsMock: vi.fn(),
  createAdminClientMock: vi.fn(),
  getStudentRiskScoresMock: vi.fn(),
  getFinancialAnomaliesMock: vi.fn(),
  listApprovalRequestsMock: vi.fn(),
  mockDbState: {
    tables: {} as Record<string, any[]>,
    selectCalls: [] as Array<{ table: string; columns: string }>,
    orCalls: [] as Array<{ table: string; expr: string }>,
    inserts: [] as Array<{ table: string; payload: any }>,
    updates: [] as Array<{ table: string; payload: any; filters: Record<string, any> }>,
    deletes: [] as Array<{ table: string; filters: Record<string, any> }>,
    rpcResults: {} as Record<string, { data: any; error: any }>,
  },
}));

function buildMockDb() {
  return {
    rpc: vi.fn(async (name: string) => {
      if (name in mockDbState.rpcResults) {
        return mockDbState.rpcResults[name];
      }
      return { data: null, error: { code: "42883", message: "function does not exist" } };
    }),
    from(table: string) {
      const filters: Record<string, any> = {};
      const inFilters: Record<string, any[]> = {};
      let op: "select" | "insert" | "update" | "delete" = "select";
      let payload: any = null;
      let isHead = false;
      let limitVal: number | null = null;
      let isSingle = false;
      let isMaybeSingle = false;

      const exec = async () => {
        const rows = mockDbState.tables[table] || [];
        const matchRow = (r: any) => {
          for (const [k, v] of Object.entries(filters)) {
            if (r[k] !== v) return false;
          }
          for (const [k, arr] of Object.entries(inFilters)) {
            if (!arr.includes(r[k])) return false;
          }
          return true;
        };

        if (op === "insert") {
          mockDbState.inserts.push({ table, payload });
          const next = Array.isArray(payload) ? payload : [payload];
          mockDbState.tables[table] = [...rows, ...next];
          const resData = isSingle || isMaybeSingle ? next[0] : next;
          return { data: resData, error: null };
        }

        if (op === "update") {
          mockDbState.updates.push({ table, payload, filters: { ...filters } });
          let updated: any = null;
          mockDbState.tables[table] = rows.map((r) => {
            if (matchRow(r)) {
              updated = { ...r, ...payload };
              return updated;
            }
            return r;
          });
          return { data: updated, error: null };
        }

        if (op === "delete") {
          mockDbState.deletes.push({ table, filters: { ...filters } });
          mockDbState.tables[table] = rows.filter((r) => !matchRow(r));
          return { data: null, error: null };
        }

        let matched = rows.filter(matchRow);
        if (limitVal !== null) matched = matched.slice(0, limitVal);
        if (isHead) {
          return { data: null, count: matched.length, error: null };
        }
        if (isSingle || isMaybeSingle) {
          return { data: matched[0] ?? null, error: null };
        }
        return { data: matched, count: matched.length, error: null };
      };

      const builder: any = {
        select(cols?: string, opts?: any) {
          mockDbState.selectCalls.push({ table, columns: String(cols || "*") });
          if (opts?.head) isHead = true;
          return builder;
        },
        insert(p: any) {
          op = "insert";
          payload = p;
          return builder;
        },
        update(p: any) {
          op = "update";
          payload = p;
          return builder;
        },
        delete() {
          op = "delete";
          return builder;
        },
        eq(col: string, val: any) {
          filters[col] = val;
          return builder;
        },
        in(col: string, vals: any[]) {
          inFilters[col] = vals;
          return builder;
        },
        gte() {
          return builder;
        },
        lte() {
          return builder;
        },
        ilike() {
          return builder;
        },
        or(expr: string) {
          mockDbState.orCalls.push({ table, expr });
          return builder;
        },
        order() {
          return builder;
        },
        range() {
          return builder;
        },
        limit(n: number) {
          limitVal = n;
          return builder;
        },
        single() {
          isSingle = true;
          return exec();
        },
        maybeSingle() {
          isMaybeSingle = true;
          return exec();
        },
        then(onFulfilled: any, onRejected: any) {
          return exec().then(onFulfilled, onRejected);
        },
      };
      return builder;
    },
  };
}

vi.mock("@/lib/supabase/server", () => ({
  getAuthUser: (...args: any[]) => getAuthUserMock(...args),
  createAdminClient: (...args: any[]) => createAdminClientMock(...args),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: (...args: any[]) => createAdminClientMock(...args),
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: (...args: any[]) => getAuthMadrasaIdMock(...args),
}));

vi.mock("@/lib/permissions-server", () => ({
  loadServerPermissions: (...args: any[]) => loadServerPermissionsMock(...args),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async () => ({})),
}));

vi.mock("@/lib/automation/attendance-cron-service", () => ({
  autoMarkHolidayAttendanceForDate: vi.fn(async () => null),
}));

vi.mock("@/lib/early-warning-service", () => ({
  getStudentRiskScores: (...args: any[]) => getStudentRiskScoresMock(...args),
}));

vi.mock("@/lib/anomaly-detection-service", () => ({
  getFinancialAnomalies: (...args: any[]) => getFinancialAnomaliesMock(...args),
}));

vi.mock("@/lib/approval-workflow", () => ({
  listApprovalRequestsForMadrasa: (...args: any[]) => listApprovalRequestsMock(...args),
}));

import { POST as chatPost } from "@/app/api/ai/chat/route";
import {
  GET as historyGet,
  POST as historyPost,
  DELETE as historyDelete,
} from "@/app/api/ai/history/route";
import {
  createAiAssistantStreamResponse,
  extractSafeAiErrorCode,
  invalidateAiPlatformSettingsCache,
} from "@/lib/ai/provider-server";
import {
  createErpTools,
  stripSensitiveStudentPiiForAi,
} from "@/lib/ai/erp-tools";
import {
  AI_CONVERSATIONS_STORAGE_KEY,
  AI_HISTORY_OWNER_KEY,
  AI_SESSION_ACTIVE_CONVERSATION_KEY,
  clearLocalAiHistory,
  formatChatClientErrorBn,
  readLocalConversations,
  readLocalHistoryOwner,
  readSessionActiveConversationId,
  reconcileLocalHistoryOwner,
  resolveInitialSessionConversation,
  writeLocalConversations,
  writeLocalHistoryOwner,
  writeSessionActiveConversationId,
  type AiChatConversation,
} from "@/lib/ai/chat-history";
import {
  deleteAiConversation,
  loadAiConversations,
  saveAiConversation,
} from "@/lib/ai/chat-history-client";
import type { ResolvedAiEndpoint } from "@/lib/ai/providers";
import type { ServerPermissionContext } from "@/lib/permissions-server";

function makePermCtx(
  overrides: Partial<ServerPermissionContext> = {}
): ServerPermissionContext {
  return {
    userId: "user-1",
    madrasaId: "madrasa-1",
    role: "muhtamim",
    roles: ["muhtamim"],
    status: "ACTIVE",
    profile: {
      fullName: "মুহতামিম সাহেব",
      email: "muhtamim@example.com",
      primaryRole: "muhtamim",
      roles: ["muhtamim"],
    },
    summary: {
      effectivePermissions: [
        "student.view",
        "finance.view",
        "attendance.view",
        "analytics.early_warning",
        "anomaly.view",
        "approval.view",
        "students.view_unmasked_phone",
      ],
      deniedPermissions: [],
      unmaskedFieldScopes: ["students.phone"],
    },
    ...overrides,
  } as any;
}

function makeMockStreamModel(behavior: {
  text?: string;
  inputTokens?: number;
  outputTokens?: number;
  failStatus?: number;
  failBody?: string;
}) {
  return {
    specificationVersion: "v4",
    provider: "mock",
    modelId: "mock-model",
    supportedUrls: {},
    async doStream() {
      if (behavior.failStatus) {
        const err: any = new Error(`Upstream error ${behavior.failStatus}`);
        err.statusCode = behavior.failStatus;
        err.responseBody = behavior.failBody || '{"secret":"RAW_KEY_LEAK"}';
        throw err;
      }
      const text = behavior.text ?? "আসসালামু আলাইকুম!";
      const inTok = behavior.inputTokens ?? 25;
      const outTok = behavior.outputTokens ?? 11;
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "txt-1" });
            controller.enqueue({ type: "text-delta", id: "txt-1", delta: text });
            controller.enqueue({ type: "text-end", id: "txt-1" });
            controller.enqueue({
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: {
                inputTokens: { total: inTok },
                outputTokens: { total: outTok },
              },
            });
            controller.close();
          },
        }),
      };
    },
    async doGenerate() {
      throw new Error("not used");
    },
  };
}

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
    key: (idx: number) => Array.from(store.keys())[idx] ?? null,
    get length() {
      return store.size;
    },
  };
}

function makeSampleConversation(
  id: string,
  title: string,
  updatedAt = "2026-12-31T10:00:00.000Z"
): AiChatConversation {
  return {
    id,
    title,
    pagePath: "/dashboard/students",
    messages: [
      { id: "m1", role: "user", parts: [{ type: "text", text: title }] },
      { id: "m2", role: "assistant", parts: [{ type: "text", text: "উত্তর প্রস্তুত" }] },
    ],
    actionStates: {},
    messageCount: 2,
    createdAt: updatedAt,
    updatedAt,
  };
}

describe("Batch 31B (FOLLOWUP178) — AI Assistant Provider Wiring, Quota, Fallback, Session/History & Student PII Safety", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    invalidateAiPlatformSettingsCache();
    process.env = { ...originalEnv };
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.AI_CUSTOM_API_KEY;

    mockDbState.tables = {
      madrasas: [{ id: "madrasa-1", name: "জামিয়া ইসলামিয়া" }],
      platform_settings: [],
      madrasa_ai_settings: [],
      ai_usage_log: [],
      ai_chat_conversations: [],
    };
    mockDbState.selectCalls = [];
    mockDbState.orCalls = [];
    mockDbState.inserts = [];
    mockDbState.updates = [];
    mockDbState.deletes = [];
    mockDbState.rpcResults = {};

    const db = buildMockDb();
    createAdminClientMock.mockResolvedValue(db);
    getAuthUserMock.mockResolvedValue({ id: "user-1", email: "muhtamim@example.com" });
    getAuthMadrasaIdMock.mockResolvedValue("madrasa-1");
    loadServerPermissionsMock.mockResolvedValue(makePermCtx());
  });

  // =========================================================================
  // 1. Chat Assistant Provider Abstraction, Quota Enforcement & Safe Errors
  // =========================================================================

  it("POST /api/ai/chat returns fail-soft 503 Bengali message when no AI provider key is configured", async () => {
    const req = new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [], currentPath: "/dashboard" }),
    });

    const res = await chatPost(req);
    expect(res.status).toBe(503);
    const data = await res.json();
    expect(data.code).toBe("AI_NOT_CONFIGURED");
    expect(data.error).toContain("AI সার্ভিস");
  });

  it("POST /api/ai/chat enforces daily quota (429 Bengali error) before invoking any LLM", async () => {
    process.env.GEMINI_API_KEY = "AQ.test-gemini-platform-key-9999";
    mockDbState.rpcResults.get_ai_daily_usage_counts = {
      data: {
        madrasa_total: 100,
        madrasa_builder: 0,
        user_total: 5,
        user_own_key_total: 0,
      },
      error: null,
    };

    const req = new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [
          { id: "u1", role: "user", parts: [{ type: "text", text: "আজকের হাজিরা কত?" }] },
        ],
        currentPath: "/dashboard/attendance",
      }),
    });

    const res = await chatPost(req);
    expect(res.status).toBe(429);
    const data = await res.json();
    expect(data.code).toBe("AI_MADRASA_QUOTA_EXCEEDED");
    expect(data.error).toContain("দৈনিক AI কোটা");
    expect(data.error).not.toContain("AQ.test-gemini-platform-key-9999");
  });

  it("createAiAssistantStreamResponse streams with stepCountIs(5), logs metadata-only usage (no prompt/answer text), and sets non-secret headers", async () => {
    const primary: ResolvedAiEndpoint = {
      provider: "gemini",
      providerLabel: "Gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "gemini-2.5-flash",
      apiKey: "AQ.super-secret-gemini-key",
      source: "platform",
      usesOwnKey: false,
    };

    const usageLogs: any[] = [];
    const seenEndpoints: string[] = [];

    const resp = await createAiAssistantStreamResponse(
      {
        plan: { primary, fallback: null, showProviderBadge: true },
        madrasaId: "madrasa-1",
        userId: "user-1",
        systemPrompt: "বাংলায় উত্তর দিন",
        modelMessages: [{ role: "user", content: "অত্যন্ত গোপন প্রশ্ন" }],
        tools: createErpTools(makePermCtx()),
        maxSteps: 5,
      },
      {
        createModel: async (ep) => {
          seenEndpoints.push(`${ep.provider}:${ep.model}`);
          return makeMockStreamModel({
            text: "আজকের হাজিরা প্রস্তুত",
            inputTokens: 42,
            outputTokens: 17,
          });
        },
        recordUsage: async (entry) => {
          usageLogs.push(entry);
        },
      }
    );

    expect(resp.status).toBe(200);
    expect(resp.headers.get("X-AI-Provider")).toBe("gemini");
    expect(resp.headers.get("X-AI-Model")).toBe("gemini-2.5-flash");

    const bodyText = await resp.text();
    expect(bodyText).toContain("আজকের হাজিরা প্রস্তুত");
    expect(bodyText).not.toContain("AQ.super-secret-gemini-key");
    expect(seenEndpoints).toEqual(["gemini:gemini-2.5-flash"]);

    expect(usageLogs).toHaveLength(1);
    expect(usageLogs[0]).toMatchObject({
      madrasaId: "madrasa-1",
      userId: "user-1",
      feature: "assistant",
      provider: "gemini",
      model: "gemini-2.5-flash",
      usesOwnKey: false,
      inputTokens: 42,
      outputTokens: 17,
      success: true,
      errorCode: null,
    });
    // Usage row MUST NEVER contain prompt or response text
    const serializedLog = JSON.stringify(usageLogs[0]);
    expect(serializedLog).not.toContain("অত্যন্ত গোপন প্রশ্ন");
    expect(serializedLog).not.toContain("আজকের হাজিরা প্রস্তুত");
  });

  it("retries ONCE transparently on platform fallback when primary platform provider fails, logging 1 fallback usage row", async () => {
    const primary: ResolvedAiEndpoint = {
      provider: "gemini",
      providerLabel: "Gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "gemini-2.5-flash",
      apiKey: "AQ.primary-secret-key",
      source: "platform",
      usesOwnKey: false,
    };
    const fallback: ResolvedAiEndpoint = {
      provider: "openrouter",
      providerLabel: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "openrouter/free",
      apiKey: "sk-or-fallback-secret-key",
      source: "env_fallback",
      usesOwnKey: false,
    };

    const attempts: string[] = [];
    const usageLogs: any[] = [];

    const resp = await createAiAssistantStreamResponse(
      {
        plan: { primary, fallback, showProviderBadge: true },
        madrasaId: "madrasa-1",
        userId: "user-1",
        systemPrompt: "বাংলায় উত্তর দিন",
        modelMessages: [{ role: "user", content: "সালাম" }],
        tools: {},
      },
      {
        createModel: async (ep) => {
          attempts.push(ep.provider);
          if (ep.provider === "gemini") {
            return makeMockStreamModel({
              failStatus: 429,
              failBody: '{"error":"SECRET_UPSTREAM_QUOTA_BODY_AQ.primary"}',
            });
          }
          return makeMockStreamModel({
            text: "ফলব্যাক থেকে সফল উত্তর",
            inputTokens: 15,
            outputTokens: 9,
          });
        },
        recordUsage: async (entry) => {
          usageLogs.push(entry);
        },
        logger: { warn: vi.fn(), error: vi.fn() },
      }
    );

    const bodyText = await resp.text();
    expect(attempts).toEqual(["gemini", "openrouter"]);
    expect(bodyText).toContain("ফলব্যাক থেকে সফল উত্তর");
    expect(bodyText).not.toContain('"type":"error"');
    expect(bodyText).not.toContain("SECRET_UPSTREAM_QUOTA_BODY");
    expect(bodyText).not.toContain("AQ.primary-secret-key");

    // Only 1 metering row recorded (the provider that answered)
    expect(usageLogs).toHaveLength(1);
    expect(usageLogs[0]).toMatchObject({
      provider: "openrouter",
      model: "openrouter/free",
      usesOwnKey: false,
      success: true,
      inputTokens: 15,
      outputTokens: 9,
    });
  });

  it("NEVER falls back to platform key when madrasa uses its OWN API key, and returns safe Bengali error (no raw responseBody)", async () => {
    const ownPrimary: ResolvedAiEndpoint = {
      provider: "gemini",
      providerLabel: "Gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "gemini-2.5-flash",
      apiKey: "AQ.madrasa-own-key-secret",
      source: "madrasa",
      usesOwnKey: true,
    };
    const hypotheticalPlatformFallback: ResolvedAiEndpoint = {
      provider: "openrouter",
      providerLabel: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "openrouter/free",
      apiKey: "sk-or-platform-secret",
      source: "platform",
      usesOwnKey: false,
    };

    const attempts: string[] = [];
    const usageLogs: any[] = [];

    const resp = await createAiAssistantStreamResponse(
      {
        plan: {
          primary: ownPrimary,
          // Even if caller mistakenly passed a fallback object, usesOwnKey MUST block it
          fallback: hypotheticalPlatformFallback,
          showProviderBadge: true,
        },
        madrasaId: "madrasa-1",
        userId: "user-1",
        systemPrompt: "বাংলায় উত্তর দিন",
        modelMessages: [{ role: "user", content: "সালাম" }],
        tools: {},
      },
      {
        createModel: async (ep) => {
          attempts.push(ep.provider);
          return makeMockStreamModel({
            failStatus: 401,
            failBody: '{"error":"RAW_INVALID_KEY_AQ.madrasa-own-key-secret"}',
          });
        },
        recordUsage: async (entry) => {
          usageLogs.push(entry);
        },
        logger: { warn: vi.fn(), error: vi.fn() },
      }
    );

    const bodyText = await resp.text();
    expect(attempts).toEqual(["gemini"]);
    expect(bodyText).toContain('"type":"error"');
    expect(bodyText).toContain("AI API কী অবৈধ বা অনুমোদিত নয়");
    expect(bodyText).not.toContain("RAW_INVALID_KEY");
    expect(bodyText).not.toContain("AQ.madrasa-own-key-secret");
    expect(bodyText).not.toContain("sk-or-platform-secret");

    expect(usageLogs).toHaveLength(1);
    expect(usageLogs[0]).toMatchObject({
      provider: "gemini",
      usesOwnKey: true,
      success: false,
      errorCode: "HTTP_401",
    });
  });

  it("does NOT retry fallback when fallback is disabled (plan.fallback === null) and formats safe error codes", async () => {
    const primary: ResolvedAiEndpoint = {
      provider: "openrouter",
      providerLabel: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "openrouter/free",
      apiKey: "sk-or-secret-999",
      source: "platform",
      usesOwnKey: false,
    };

    const attempts: string[] = [];
    const resp = await createAiAssistantStreamResponse(
      {
        plan: { primary, fallback: null, showProviderBadge: false },
        madrasaId: "madrasa-1",
        userId: "user-1",
        systemPrompt: "sys",
        modelMessages: [{ role: "user", content: "hi" }],
        tools: {},
      },
      {
        createModel: async (ep) => {
          attempts.push(ep.provider);
          return makeMockStreamModel({
            failStatus: 503,
            failBody: "upstream internal html stack trace",
          });
        },
        recordUsage: async () => {},
        logger: { warn: vi.fn(), error: vi.fn() },
      }
    );

    const text = await resp.text();
    expect(attempts).toEqual(["openrouter"]);
    expect(text).toContain("সাময়িকভাবে ব্যস্ত বা অনুপলব্ধ");
    expect(text).not.toContain("upstream internal html stack trace");
    expect(resp.headers.get("X-AI-Provider")).toBeNull();
    expect(extractSafeAiErrorCode({ statusCode: 429 })).toBe("HTTP_429");
    expect(extractSafeAiErrorCode({ name: "TimeoutError", message: "aborted" })).toBe("TIMEOUT");
    expect(extractSafeAiErrorCode(new Error("SSRF_BLOCKED:bad"))).toBe("SSRF_BLOCKED");
  });

  // =========================================================================
  // 2. Session / History Behavior & Own-User Isolation
  // =========================================================================

  it("opens a clean empty chat on a new session while preserving older conversations in History", () => {
    const c1 = makeSampleConversation("11111111-1111-4111-8111-111111111111", "পুরনো প্রশ্ন ১");
    const c2 = makeSampleConversation("22222222-2222-4222-8222-222222222222", "পুরনো প্রশ্ন ২");

    // Brand new browser session -> sessionActiveId is null -> MUST open empty chat
    expect(
      resolveInitialSessionConversation({
        sessionActiveId: null,
        conversations: [c1, c2],
      })
    ).toBeNull();

    // Same session with active thread -> resumes exact conversation
    expect(
      resolveInitialSessionConversation({
        sessionActiveId: c2.id,
        conversations: [c1, c2],
      })?.id
    ).toBe(c2.id);

    // Owner/login switched -> ALWAYS opens empty chat
    expect(
      resolveInitialSessionConversation({
        sessionActiveId: c2.id,
        conversations: [c1, c2],
        ownerChanged: true,
      })
    ).toBeNull();
  });

  it("isolates browser localStorage/sessionStorage history per user+tenant and supports continue & delete", async () => {
    const localStorage = createMemoryStorage();
    const sessionStorage = createMemoryStorage();
    const dispatchedEvents: string[] = [];
    const origWindow = (globalThis as any).window;
    const origFetch = globalThis.fetch;

    (globalThis as any).window = {
      localStorage,
      sessionStorage,
      dispatchEvent: (ev: any) => {
        dispatchedEvents.push(ev?.type || "");
      },
    };

    try {
      const userAConv = makeSampleConversation(
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        "ইউজার-এ এর গোপন চ্যাট"
      );
      const userBConv = makeSampleConversation(
        "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        "ইউজার-বি এর নিজস্ব চ্যাট"
      );

      // User A saves a chat
      writeLocalHistoryOwner("madrasa-1:user-a");
      writeLocalConversations([userAConv]);
      writeSessionActiveConversationId(userAConv.id);
      expect(readLocalConversations()).toHaveLength(1);
      expect(readSessionActiveConversationId()).toBe(userAConv.id);

      // User B logs in on the same browser without logout -> loadAiConversations gets ownerKey for User B
      globalThis.fetch = vi.fn(async (url: any, init?: any) => {
        if (String(url).startsWith("/api/ai/history") && (!init?.method || init.method === "GET")) {
          return new Response(
            JSON.stringify({
              conversations: [userBConv],
              ownerKey: "madrasa-1:user-b",
              fallbackToLocal: false,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (init?.method === "POST") {
          const body = JSON.parse(String(init.body));
          return new Response(
            JSON.stringify({
              saved: true,
              ownerKey: "madrasa-1:user-b",
              fallbackToLocal: false,
              conversation: {
                ...userBConv,
                ...body,
                messageCount: body.messages.length,
                updatedAt: "2026-12-31T12:00:00.000Z",
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        if (init?.method === "DELETE") {
          return new Response(
            JSON.stringify({
              deleted: true,
              ownerKey: "madrasa-1:user-b",
              fallbackToLocal: false,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("{}", { status: 404 });
      }) as any;

      const loadedForB = await loadAiConversations();
      expect(loadedForB.ownerChanged).toBe(true);
      expect(loadedForB.ownerKey).toBe("madrasa-1:user-b");
      // User A's chat MUST NOT leak or merge into User B's history
      expect(loadedForB.conversations.map((c) => c.id)).toEqual([userBConv.id]);
      expect(readLocalHistoryOwner()).toBe("madrasa-1:user-b");
      expect(readSessionActiveConversationId()).toBeNull();

      // Reopen & continue User B's thread -> same id updated with new message
      const continued: AiChatConversation = {
        ...userBConv,
        messages: [
          ...userBConv.messages,
          { id: "m3", role: "user", parts: [{ type: "text", text: "পরবর্তী প্রশ্ন" }] },
        ],
        messageCount: 3,
        updatedAt: "2026-12-31T12:00:00.000Z",
      };
      const saved = await saveAiConversation(continued);
      expect(saved.id).toBe(userBConv.id);
      expect(saved.messageCount).toBe(3);
      expect(readSessionActiveConversationId()).toBe(userBConv.id);

      // Delete removes thread locally & clears active session id
      const afterDel = await deleteAiConversation(userBConv.id);
      expect(afterDel).toEqual([]);
      expect(readLocalConversations()).toEqual([]);
      expect(readSessionActiveConversationId()).toBeNull();

      // Direct clearLocalAiHistory wipes everything cleanly
      writeLocalConversations([userBConv]);
      writeSessionActiveConversationId(userBConv.id);
      clearLocalAiHistory();
      expect(localStorage.getItem(AI_CONVERSATIONS_STORAGE_KEY)).toBeNull();
      expect(localStorage.getItem(AI_HISTORY_OWNER_KEY)).toBeNull();
      expect(sessionStorage.getItem(AI_SESSION_ACTIVE_CONVERSATION_KEY)).toBeNull();

      // Same-owner reconciliation preserves local history
      writeLocalHistoryOwner("madrasa-1:user-b");
      writeLocalConversations([userBConv]);
      const sameOwnerRec = reconcileLocalHistoryOwner("madrasa-1:user-b");
      expect(sameOwnerRec.ownerChanged).toBe(false);
      expect(readLocalConversations()).toHaveLength(1);
      expect(dispatchedEvents.length).toBeGreaterThan(0);
    } finally {
      (globalThis as any).window = origWindow;
      globalThis.fetch = origFetch;
    }
  });

  it("/api/ai/history returns ownerKey and enforces strict own-user + tenant isolation on GET/POST/DELETE", async () => {
    const ownId = "11111111-1111-4111-8111-111111111111";
    const otherUserId = "22222222-2222-4222-8222-222222222222";
    mockDbState.tables.ai_chat_conversations = [
      {
        id: ownId,
        madrasa_id: "madrasa-1",
        user_id: "user-1",
        title: "আমার চ্যাট",
        page_path: "/dashboard",
        messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "হ্যালো" }] }],
        action_states: {},
        message_count: 1,
        created_at: "2026-12-31T08:00:00.000Z",
        updated_at: "2026-12-31T08:00:00.000Z",
      },
      {
        id: otherUserId,
        madrasa_id: "madrasa-1",
        user_id: "user-2",
        title: "অন্য ইউজারের চ্যাট",
        page_path: "/dashboard",
        messages: [{ id: "m2", role: "user", parts: [{ type: "text", text: "গোপন" }] }],
        action_states: {},
        message_count: 1,
        created_at: "2026-12-31T09:00:00.000Z",
        updated_at: "2026-12-31T09:00:00.000Z",
      },
    ];

    const getRes = await historyGet(new Request("http://localhost/api/ai/history"));
    expect(getRes).toBeDefined();
    expect(getRes!.status).toBe(200);
    const getData = await getRes!.json();
    expect(getData.ownerKey).toBe("madrasa-1:user-1");
    expect(getData.conversations.map((c: any) => c.id)).toEqual([ownId]);

    // Attempting to overwrite another user's conversation ID -> 403
    const overwriteRes = await historyPost(
      new Request("http://localhost/api/ai/history", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: otherUserId,
          title: "হাইজ্যাক",
          messages: [{ id: "x", role: "user", parts: [{ type: "text", text: "হাইজ্যাক" }] }],
        }),
      })
    );
    expect(overwriteRes).toBeDefined();
    expect(overwriteRes!.status).toBe(403);

    // Deleting own conversation succeeds & scopes delete by madrasa_id + user_id
    const delRes = await historyDelete(
      new Request(`http://localhost/api/ai/history?id=${ownId}`, { method: "DELETE" })
    );
    expect(delRes).toBeDefined();
    expect(delRes!.status).toBe(200);
    const delData = await delRes!.json();
    expect(delData.ownerKey).toBe("madrasa-1:user-1");
    expect(mockDbState.tables.ai_chat_conversations.map((r) => r.id)).toEqual([otherUserId]);
  });

  it("formatChatClientErrorBn cleanly extracts Bengali messages from JSON HTTP error responses", () => {
    expect(
      formatChatClientErrorBn(
        new Error('{"error":"আজকের দৈনিক AI কোটা শেষ হয়েছে।","code":"AI_USER_QUOTA_EXCEEDED"}')
      )
    ).toBe("আজকের দৈনিক AI কোটা শেষ হয়েছে।");
    expect(formatChatClientErrorBn(new Error("<html>502 Bad Gateway</html>"))).toBe(
      "দুঃখিত, এই মুহূর্তে উত্তর আনা সম্ভব হয়নি।"
    );
  });

  // =========================================================================
  // 3. erp-tools Student Sensitive PII Stripping (Phone / NID / Address)
  // =========================================================================

  it("stripSensitiveStudentPiiForAi recursively strips phone, parent_phone, NID, birth certificate, and address fields", () => {
    const raw = {
      student: {
        id: "stu-1",
        name: "আহমদ উল্লাহ",
        rollNumber: "101",
        phone: "01711111111",
        parent_phone: "01722222222",
        parentPhone: "01733333333",
        guardian_phone: "01744444444",
        nid: "1999123456789",
        nid_number: "9999888877776",
        birth_certificate_no: "20101234567890123",
        address: "গ্রাম: কসবা, ব্রাহ্মণবাড়িয়া",
        present_address: "ঢাকা ১২১২",
        permanentAddress: "কুমিল্লা",
        nested: [
          {
            className: "মিজান",
            father_nid: "1234567890",
            mobile: "01800000000",
          },
        ],
      },
    };

    const sanitized: any = stripSensitiveStudentPiiForAi(raw);
    expect(sanitized.student.id).toBe("stu-1");
    expect(sanitized.student.name).toBe("আহমদ উল্লাহ");
    expect(sanitized.student.rollNumber).toBe("101");
    expect(sanitized.student.nested[0].className).toBe("মিজান");

    const serialized = JSON.stringify(sanitized);
    for (const leaked of [
      "01711111111",
      "01722222222",
      "01733333333",
      "01744444444",
      "01800000000",
      "1999123456789",
      "9999888877776",
      "20101234567890123",
      "1234567890",
      "কসবা",
      "ঢাকা ১২১২",
      "কুমিল্লা",
    ]) {
      expect(serialized).not.toContain(leaked);
    }
  });

  it("searchStudents, getTodayAbsentStudents, and getEarlyWarningRisks never return student phone/NID/address to LLM prompts", async () => {
    mockDbState.tables.students = [
      {
        id: "stu-1",
        madrasa_id: "madrasa-1",
        first_name: "আহমদ",
        last_name: "উল্লাহ",
        roll_number: "101",
        father_name: "আব্দুর রহমান",
        parent_phone: "01712345678",
        nid_number: "1998123456789",
        address: "বাড়ি ১২, মিরপুর, ঢাকা",
        class_id: "cls-1",
        classes: { name: "মিজান" },
      },
    ];
    mockDbState.tables.attendance = [
      {
        id: "att-1",
        madrasa_id: "madrasa-1",
        student_id: "stu-1",
        date: "2026-12-31",
        status: "Absent",
      },
    ];
    getStudentRiskScoresMock.mockResolvedValue([
      {
        student_id: "stu-1",
        student_name: "আহমদ উল্লাহ",
        class_id: "cls-1",
        risk_level: "HIGH",
        parent_phone: "01712345678",
        nid: "1998123456789",
        present_address: "বাড়ি ১২, মিরপুর, ঢাকা",
      },
    ]);

    // Even for a muhtamim with unmasked phone permission, AI tool outputs MUST NOT leak student PII to the LLM
    const tools = createErpTools(makePermCtx());

    const searchRes: any = await (tools.searchStudents as any).execute({ query: "আহমদ" });
    expect(searchRes.count).toBe(1);
    expect(searchRes.students[0].name).toBe("আহমদ উল্লাহ");
    expect("phone" in searchRes.students[0]).toBe(false);
    expect(JSON.stringify(searchRes)).not.toContain("01712345678");
    expect(JSON.stringify(searchRes)).not.toContain("1998123456789");
    expect(JSON.stringify(searchRes)).not.toContain("মিরপুর");
    // Must not select or filter by parent_phone
    const studentSelects = mockDbState.selectCalls.filter((c) => c.table === "students");
    for (const sel of studentSelects) {
      expect(sel.columns).not.toContain("parent_phone");
    }
    expect(mockDbState.orCalls[0]?.expr || "").not.toContain("parent_phone");

    const absentRes: any = await (tools.getTodayAbsentStudents as any).execute({
      date: "2026-12-31",
    });
    expect(absentRes.count).toBe(1);
    expect("parentPhone" in absentRes.absentStudents[0]).toBe(false);
    expect(JSON.stringify(absentRes)).not.toContain("01712345678");

    const riskRes: any = await (tools.getEarlyWarningRisks as any).execute({});
    expect(riskRes.count).toBe(1);
    expect("parent_phone" in riskRes.risks[0]).toBe(false);
    expect("nid" in riskRes.risks[0]).toBe(false);
    expect("present_address" in riskRes.risks[0]).toBe(false);
    expect(JSON.stringify(riskRes)).not.toContain("01712345678");
    expect(JSON.stringify(riskRes)).not.toContain("1998123456789");
    expect(JSON.stringify(riskRes)).not.toContain("মিরপুর");
  });
});
