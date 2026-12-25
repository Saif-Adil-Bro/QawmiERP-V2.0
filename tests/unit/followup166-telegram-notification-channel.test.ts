import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const MADRASA_A = "11111111-1111-4111-8111-111111111111";
const MADRASA_B = "22222222-2222-4222-8222-222222222222";

let tables: Record<string, any[]>;
let structuredSettings: Map<string, any>;
let metaStores: Record<string, Record<string, any>>;
let auditEvents: any[];
let sendMailSpy: ReturnType<typeof vi.fn>;
let portalIdentity: any;
let portalLinked: any;

function makeDb() {
  return {
    from(name: string) {
      const filters: Array<(r: any) => boolean> = [];
      let op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
      let payload: any;
      let onConflictCols: string[] = [];
      let one = false;

      const run = () => {
        tables[name] ??= [];
        if (op === "insert") {
          const list = (Array.isArray(payload) ? payload : [payload]).map((r: any, i: number) => ({
            id: r.id || `${name}-${tables[name].length + i + 1}`,
            created_at: new Date().toISOString(),
            ...r,
          }));
          tables[name].push(...list);
          return { data: one ? list[0] : list, error: null };
        }
        if (op === "upsert") {
          const list = Array.isArray(payload) ? payload : [payload];
          const out: any[] = [];
          for (const row of list) {
            const existingIdx =
              onConflictCols.length > 0
                ? tables[name].findIndex((r) =>
                    onConflictCols.every((c) => String(r[c]) === String(row[c])),
                  )
                : -1;
            if (existingIdx >= 0) {
              tables[name][existingIdx] = { ...tables[name][existingIdx], ...row };
              out.push(tables[name][existingIdx]);
            } else {
              const inserted = {
                id: row.id || `${name}-${tables[name].length + 1}`,
                ...row,
              };
              tables[name].push(inserted);
              out.push(inserted);
            }
          }
          return { data: one ? out[0] : out, error: null };
        }
        if (op === "update") {
          const matched: any[] = [];
          for (const row of tables[name]) {
            if (filters.every((f) => f(row))) {
              Object.assign(row, payload);
              matched.push({ ...row });
            }
          }
          return { data: one ? (matched[0] ?? null) : matched, error: null };
        }
        if (op === "delete") {
          const removed: any[] = [];
          tables[name] = tables[name].filter((r) => {
            if (filters.every((f) => f(r))) {
              removed.push(r);
              return false;
            }
            return true;
          });
          return { data: one ? (removed[0] ?? null) : removed, error: null };
        }

        const matched = tables[name].filter((r) => filters.every((f) => f(r)));
        return { data: one ? (matched[0] ?? null) : matched, error: null };
      };

      const chain: any = {
        select: () => chain,
        insert: (p: any) => ((op = "insert"), (payload = p), chain),
        upsert: (p: any, opts?: { onConflict?: string }) => (
          (op = "upsert"),
          (payload = p),
          (onConflictCols = (opts?.onConflict || "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)),
          chain
        ),
        update: (p: any) => ((op = "update"), (payload = p), chain),
        delete: () => ((op = "delete"), chain),
        eq: (k: string, v: any) => (filters.push((r) => String(r[k]) === String(v)), chain),
        neq: (k: string, v: any) => (filters.push((r) => String(r[k]) !== String(v)), chain),
        is: (k: string, v: any) => (
          filters.push((r) => (v === null ? r[k] === null || r[k] === undefined : r[k] === v)),
          chain
        ),
        gt: (k: string, v: any) => (
          filters.push((r) => String(r[k] ?? "") > String(v)),
          chain
        ),
        in: (k: string, arr: any[]) => (
          filters.push((r) => arr.map(String).includes(String(r[k]))),
          chain
        ),
        order: () => chain,
        limit: () => chain,
        maybeSingle: () => ((one = true), Promise.resolve(run())),
        single: () => ((one = true), Promise.resolve(run())),
        then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
      };
      return chain;
    },
  };
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: async () => makeDb(),
}));

vi.mock("@/lib/audit-log", () => ({
  isMissingTableError: (e: any) => ["42P01", "PGRST205"].includes(String(e?.code || "")),
  logAuditEvent: async (entry: any) => {
    auditEvents.push(entry);
    return { success: true };
  },
}));

vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: async (madrasaId: string, ns: string, key: string) => {
    const mapKey = `${madrasaId}:${ns}:${key}`;
    if (!structuredSettings.has(mapKey)) {
      return { found: false, value: null, source: "sql" as const };
    }
    return {
      found: true,
      value: JSON.parse(JSON.stringify(structuredSettings.get(mapKey))),
      source: "sql" as const,
    };
  },
  saveStructuredMadrasaSetting: async (
    madrasaId: string,
    ns: string,
    key: string,
    value: any,
  ) => {
    structuredSettings.set(`${madrasaId}:${ns}:${key}`, JSON.parse(JSON.stringify(value)));
    return { ok: true, storage: "sql" as const };
  },
}));

vi.mock("@/lib/madrasa-store", () => ({
  mergeJsonStore: async (madrasaId: string, _kind: string, updater: (cur: any) => any) => {
    metaStores[madrasaId] = updater(metaStores[madrasaId] || {});
    return true;
  },
}));

vi.mock("nodemailer", () => ({
  default: {
    createTransport: () => ({
      sendMail: (...args: any[]) => sendMailSpy(...args),
    }),
  },
}));

vi.mock("@/lib/portal/identity", () => ({
  webIdentity: async () => portalIdentity,
  hasRole: (i: any, roles: string[]) =>
    [i?.userRow?.role, i?.perms?.profile?.primaryRole, ...(i?.perms?.roles || [])].some((r: string) =>
      roles.includes(String(r || "").toLowerCase()),
    ),
  linkedStudents: async () => portalLinked,
}));

const originalEnv = { ...process.env };

beforeEach(() => {
  vi.resetModules();
  process.env = { ...originalEnv };
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_BOT_USERNAME;
  delete process.env.TELEGRAM_WEBHOOK_SECRET;
  delete process.env.FCM_SERVER_KEY;
  delete process.env.WHATSAPP_ACCESS_TOKEN;
  delete process.env.WHATSAPP_PHONE_NUMBER_ID;
  delete process.env.SMS_API_URL;
  delete process.env.SMS_API_KEY;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;
  delete process.env.GMAIL_USER;
  delete process.env.GMAIL_APP_PASSWORD;
  delete process.env.RESEND_API_KEY;

  tables = {
    users: [
      { id: "u-a1", madrasa_id: MADRASA_A, role: "guardian" },
      { id: "u-b1", madrasa_id: MADRASA_B, role: "guardian" },
    ],
    students: [
      { id: "s-a1", madrasa_id: MADRASA_A },
      { id: "s-b1", madrasa_id: MADRASA_B },
    ],
    telegram_links: [],
    telegram_link_codes: [],
    notification_device_tokens: [],
    notification_templates: [],
    notification_queue: [],
  };
  structuredSettings = new Map();
  metaStores = {};
  auditEvents = [];
  sendMailSpy = vi.fn().mockResolvedValue({ messageId: "smtp-ok-1", response: "250 OK" });
  portalIdentity = {
    tenant: MADRASA_A,
    user: { id: "u-a1" },
    userRow: { id: "u-a1", madrasa_id: MADRASA_A, role: "guardian" },
    perms: { status: "ACTIVE", roles: ["guardian"], profile: { primaryRole: "guardian" } },
  };
  portalLinked = {
    students: [{ id: "s-a1" }],
    child: { id: "s-a1" },
    isAdminPreview: false,
  };
});

afterEach(() => {
  process.env = originalEnv;
  vi.unstubAllGlobals();
});

describe("FOLLOWUP166 — Telegram notification channel, webhook, linking & settings", () => {
  it("migration defines additive telegram_links and telegram_link_codes with service-role-only RLS", () => {
    const sql = fs.readFileSync(
      path.join(process.cwd(), "supabase_followup166_telegram_links_migration.sql"),
      "utf8",
    );
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.telegram_links");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.telegram_link_codes");
    expect(sql).toContain("ALTER TABLE public.telegram_links ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("REVOKE ALL ON TABLE public.telegram_links FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.telegram_links TO service_role");
    expect(sql).not.toMatch(/DROP TABLE/i);
  });

  it("webhook rejects missing env secret, missing header, and wrong X-Telegram-Bot-Api-Secret-Token with 401", async () => {
    const { POST } = await import("@/app/api/telegram/webhook/route");

    // 1. Env secret unset -> fail-closed 401
    const rNoEnv = await POST(
      new Request("https://example.com/api/telegram/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": "any",
        },
        body: JSON.stringify({ message: { chat: { id: 123 }, text: "/start abcdefgh" } }),
      }),
    );
    expect(rNoEnv.status).toBe(401);

    // 2. Env secret set, header missing -> 401
    process.env.TELEGRAM_WEBHOOK_SECRET = "super-secret-webhook-key";
    const rNoHdr = await POST(
      new Request("https://example.com/api/telegram/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: { chat: { id: 123 }, text: "/start abcdefgh" } }),
      }),
    );
    expect(rNoHdr.status).toBe(401);

    // 3. Env secret set, wrong header -> 401
    const rWrong = await POST(
      new Request("https://example.com/api/telegram/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": "wrong-secret",
        },
        body: JSON.stringify({ message: { chat: { id: 123 }, text: "/start abcdefgh" } }),
      }),
    );
    expect(rWrong.status).toBe(401);
  });

  it("linking: code is hashed at rest, /start binds once, reused/expired/wrong codes rejected generically, /stop unlinks", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "123456789:ABCDEFGH_test_bot_token_XYZ";
    process.env.TELEGRAM_BOT_USERNAME = "QawmiErpTestBot";
    process.env.TELEGRAM_WEBHOOK_SECRET = "wh-secret-123";

    const sentReplies: Array<{ chat_id: string; text: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: any) => {
        const parsed = JSON.parse(init?.body || "{}");
        sentReplies.push({ chat_id: String(parsed.chat_id), text: String(parsed.text) });
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, result: { message_id: 901 } }),
        };
      }),
    );

    const { generateTelegramLinkCode, getTelegramGatewayStatus, hashTelegramLinkCode } = await import(
      "@/lib/notifications/telegram"
    );
    const { POST } = await import("@/app/api/telegram/webhook/route");

    // Masked token check: full token NEVER exposed
    const gw = getTelegramGatewayStatus();
    expect(gw.configured).toBe(true);
    expect(gw.botUsername).toBe("QawmiErpTestBot");
    expect(gw.maskedToken).toBe("1234••••_XYZ");
    expect(gw.maskedToken).not.toContain("ABCDEFGH_test_bot_token");

    // Generate one-time code
    const gen = await generateTelegramLinkCode({
      madrasaId: MADRASA_A,
      userId: "u-a1",
      studentId: "s-a1",
    });
    expect(gen.ok).toBe(true);
    if (!gen.ok) throw new Error("expected ok");
    expect(gen.deepLink).toBe(`https://t.me/QawmiErpTestBot?start=${encodeURIComponent(gen.code)}`);

    // Verify plaintext code is NOT stored at rest; only SHA-256 hash is stored
    expect(tables.telegram_link_codes).toHaveLength(1);
    expect(JSON.stringify(tables.telegram_link_codes)).not.toContain(gen.code);
    expect(tables.telegram_link_codes[0].code_hash).toBe(hashTelegramLinkCode(gen.code));

    const webhookCall = (text: string, chatId = 555001) =>
      POST(
        new Request("https://example.com/api/telegram/webhook", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-telegram-bot-api-secret-token": "wh-secret-123",
          },
          body: JSON.stringify({
            message: { chat: { id: chatId }, from: { username: "guardian_tg" }, text },
          }),
        }),
      );

    // 1. Valid /start <code> binds chat_id and sends Bengali confirmation
    const bindRes = await webhookCall(`/start ${gen.code}`, 555001);
    expect(bindRes.status).toBe(200);
    expect((await bindRes.json()).linked).toBe(true);
    expect(tables.telegram_links).toHaveLength(1);
    expect(tables.telegram_links[0]).toMatchObject({
      madrasa_id: MADRASA_A,
      user_id: "u-a1",
      student_id: "s-a1",
      chat_id: "555001",
      is_active: true,
    });
    expect(sentReplies[0].text).toContain("সফলভাবে");

    // 2. Reused code -> rejected with generic message (no enumeration)
    const reuseRes = await webhookCall(`/start ${gen.code}`, 555002);
    expect(reuseRes.status).toBe(200);
    expect((await reuseRes.json()).linked).toBe(false);
    const reuseMsg = sentReplies[sentReplies.length - 1].text;

    // 3. Wrong code -> identical generic message
    const wrongRes = await webhookCall("/start invalidCode123456", 555003);
    expect(wrongRes.status).toBe(200);
    expect((await wrongRes.json()).linked).toBe(false);
    const wrongMsg = sentReplies[sentReplies.length - 1].text;
    expect(wrongMsg).toBe(reuseMsg);

    // 4. Expired code -> rejected with identical generic message
    const gen2 = await generateTelegramLinkCode({ madrasaId: MADRASA_A, userId: "u-a1" });
    expect(gen2.ok).toBe(true);
    if (!gen2.ok) throw new Error("expected ok");
    const lastRow = tables.telegram_link_codes[tables.telegram_link_codes.length - 1];
    lastRow.expires_at = new Date(Date.now() - 60_000).toISOString();

    const expRes = await webhookCall(`/start ${gen2.code}`, 555004);
    expect(expRes.status).toBe(200);
    expect((await expRes.json()).linked).toBe(false);
    expect(sentReplies[sentReplies.length - 1].text).toBe(wrongMsg);
    expect(tables.telegram_links.some((r) => r.chat_id === "555004")).toBe(false);

    // 5. /stop unlinks active chat
    const stopRes = await webhookCall("/stop", 555001);
    expect(stopRes.status).toBe(200);
    expect(tables.telegram_links[0].is_active).toBe(false);
    expect(sentReplies[sentReplies.length - 1].text).toContain("বিচ্ছিন্ন");
  });

  it("cross-tenant bind and cross-tenant chat_id resolution are impossible", async () => {
    const {
      consumeTelegramLinkCodeAndBind,
      hashTelegramLinkCode,
      resolveTelegramChatIds,
    } = await import("@/lib/notifications/telegram");
    const { generateMyTelegramLinkCodeAction } = await import("@/app/actions/telegram-link");

    // 1. Portal guardian in Madrasa A cannot generate code for cross-tenant student s-b1
    const crossGen = await generateMyTelegramLinkCodeAction("s-b1");
    expect(crossGen.success).toBe(false);

    // 2. Even if a tampered code row pairs MADRASA_A with MADRASA_B's user u-b1, consume rejects it
    const tamperedCode = "tamperedCrossTenantCode99";
    tables.telegram_link_codes.push({
      id: "code-cross",
      madrasa_id: MADRASA_A,
      user_id: "u-b1", // belongs to MADRASA_B!
      student_id: null,
      code_hash: hashTelegramLinkCode(tamperedCode),
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      consumed_at: null,
    });
    const boundCross = await consumeTelegramLinkCodeAndBind({
      code: tamperedCode,
      chatId: "999001",
    });
    expect(boundCross.ok).toBe(false);
    expect(tables.telegram_links).toHaveLength(0);

    // 3. Active link in MADRASA_A is never returned when resolving for MADRASA_B
    tables.telegram_links.push({
      id: "link-a",
      madrasa_id: MADRASA_A,
      user_id: "u-a1",
      student_id: "s-a1",
      chat_id: "777001",
      is_active: true,
    });

    expect(
      await resolveTelegramChatIds({ madrasaId: MADRASA_A, recipientUserId: "u-a1" }),
    ).toEqual(["777001"]);
    expect(
      await resolveTelegramChatIds({ madrasaId: MADRASA_B, recipientUserId: "u-a1" }),
    ).toEqual([]);
    expect(
      await resolveTelegramChatIds({ madrasaId: MADRASA_B, recipientStudentId: "s-a1" }),
    ).toEqual([]);
  });

  it("orchestrator default chain is push->telegram->whatsapp->sms->email->in_app; Telegram failure & missing token fall back to WhatsApp", async () => {
    const { DEFAULT_FALLBACK_CHAIN, dispatchNotification } = await import(
      "@/lib/notifications/orchestrator"
    );

    expect(DEFAULT_FALLBACK_CHAIN).toEqual([
      "push",
      "telegram",
      "whatsapp",
      "sms",
      "email",
      "in_app",
    ]);

    tables.telegram_links.push({
      id: "link-a",
      madrasa_id: MADRASA_A,
      user_id: "u-a1",
      student_id: "s-a1",
      chat_id: "777001",
      is_active: true,
    });

    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "wa-phone-id";

    const fetchCalls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        fetchCalls.push(url);
        if (url.includes("api.telegram.org")) {
          return {
            ok: false,
            status: 500,
            text: async () => JSON.stringify({ ok: false, description: "Telegram unavailable" }),
          };
        }
        if (url.includes("graph.facebook.com")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ messages: [{ id: "wamid-1" }] }),
          };
        }
        return { ok: false, status: 500, text: async () => "" };
      }),
    );

    // Case 1: Missing TELEGRAM_BOT_TOKEN -> graceful failure, falls through push -> telegram -> whatsapp
    const noTokRes = await dispatchNotification("attendance.absent", {
      madrasaId: MADRASA_A,
      recipientUserId: "u-a1",
      recipientPhone: "01712345678",
      body: "আজ অনুপস্থিত",
    });
    expect(noTokRes.ok).toBe(true);
    expect(noTokRes.deliveredChannel).toBe("whatsapp");
    expect(noTokRes.attemptedChannels.map((a) => a.channel)).toEqual([
      "push",
      "telegram",
      "whatsapp",
    ]);
    expect(noTokRes.attemptedChannels[1].error).toContain("TELEGRAM_BOT_TOKEN");
    expect(fetchCalls.some((u) => u.includes("api.telegram.org"))).toBe(false);

    // Case 2: TELEGRAM_BOT_TOKEN set, Telegram API returns error -> falls back to WhatsApp
    process.env.TELEGRAM_BOT_TOKEN = "123456:TEST_TOKEN_SECRET";
    fetchCalls.length = 0;
    const tgFailRes = await dispatchNotification("fee.overdue", {
      madrasaId: MADRASA_A,
      recipientUserId: "u-a1",
      recipientPhone: "01712345678",
      body: "বকেয়া ফি",
    });
    expect(tgFailRes.ok).toBe(true);
    expect(tgFailRes.deliveredChannel).toBe("whatsapp");
    expect(tgFailRes.attemptedChannels.map((a) => a.channel)).toEqual([
      "push",
      "telegram",
      "whatsapp",
    ]);
    expect(fetchCalls[0]).toContain("api.telegram.org");
    expect(fetchCalls[1]).toContain("graph.facebook.com");

    // Case 3: Telegram succeeds -> stops before paid WhatsApp
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("api.telegram.org")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ ok: true, result: { message_id: 42 } }),
          };
        }
        throw new Error("Should not call WhatsApp when Telegram succeeds");
      }),
    );
    const tgOkRes = await dispatchNotification("notice.published", {
      madrasaId: MADRASA_A,
      recipientStudentId: "s-a1",
      recipientPhone: "01712345678",
      body: "নতুন নোটিশ",
    });
    expect(tgOkRes.ok).toBe(true);
    expect(tgOkRes.deliveredChannel).toBe("telegram");
    expect(tgOkRes.attemptedChannels.map((a) => a.channel)).toEqual(["push", "telegram"]);
  });

  it("confidential and OTP events NEVER go to Telegram (even if explicitly listed)", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "123456:TEST_TOKEN_SECRET";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "wa-phone-id";

    tables.telegram_links.push({
      id: "link-a",
      madrasa_id: MADRASA_A,
      user_id: "u-a1",
      chat_id: "777001",
      is_active: true,
    });

    const fetchSpy = vi.fn(async (url: string) => {
      if (url.includes("api.telegram.org")) {
        throw new Error("Telegram MUST NEVER be called for OTP/confidential events");
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ messages: [{ id: "wamid-otp" }] }),
      };
    });
    vi.stubGlobal("fetch", fetchSpy);

    const { dispatchNotification } = await import("@/lib/notifications/orchestrator");
    const { sendTelegramNotification } = await import("@/lib/notifications/channels");

    // 1. OTP event name -> telegram stripped even when explicitly in channels
    const otpRes = await dispatchNotification("auth.step_up_otp", {
      madrasaId: MADRASA_A,
      recipientUserId: "u-a1",
      recipientPhone: "01712345678",
      body: "OTP: 123456",
      channels: ["telegram", "whatsapp"],
    });
    expect(otpRes.ok).toBe(true);
    expect(otpRes.deliveredChannel).toBe("whatsapp");
    expect(otpRes.attemptedChannels.map((a) => a.channel)).toEqual(["whatsapp"]);

    // 2. confidential: true -> telegram stripped even from default chain
    const confRes = await dispatchNotification("custom.alert", {
      madrasaId: MADRASA_A,
      recipientUserId: "u-a1",
      recipientPhone: "01712345678",
      body: "Sensitive data",
      confidential: true,
    });
    expect(confRes.ok).toBe(true);
    expect(confRes.attemptedChannels.some((a) => a.channel === "telegram")).toBe(false);

    // 3. Direct channel call refuses OTP/confidential too
    const directRes = await sendTelegramNotification({
      madrasaId: MADRASA_A,
      channel: "telegram",
      recipientUserId: "u-a1",
      event: "security.otp",
      body: "Code 999999",
    });
    expect(directRes.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalledWith(expect.stringContaining("api.telegram.org"), expect.anything());
  });

  it("Addendum: per-madrasa channel order respected, disabled channels skipped, explicit payload wins, default unchanged, tenant isolated", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "123456:TEST_TOKEN_SECRET";
    process.env.WHATSAPP_ACCESS_TOKEN = "wa-token";
    process.env.WHATSAPP_PHONE_NUMBER_ID = "wa-phone-id";
    process.env.GMAIL_USER = "madrasa@gmail.com";
    process.env.GMAIL_APP_PASSWORD = "app password 1234";

    tables.telegram_links.push(
      { id: "la", madrasa_id: MADRASA_A, user_id: "u-a1", chat_id: "1001", is_active: true },
      { id: "lb", madrasa_id: MADRASA_B, user_id: "u-b1", chat_id: "2002", is_active: true },
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("api.telegram.org")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ ok: true, result: { message_id: 77 } }),
          };
        }
        if (url.includes("graph.facebook.com")) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ messages: [{ id: "wa-77" }] }),
          };
        }
        return { ok: false, status: 500, text: async () => "" };
      }),
    );

    const { saveMadrasaNotificationSettings } = await import("@/lib/notifications/settings");
    const { dispatchNotification } = await import("@/lib/notifications/orchestrator");

    // Reject disabling all channels
    const allOff = await saveMadrasaNotificationSettings(MADRASA_A, {
      enabledChannels: {
        push: false,
        telegram: false,
        whatsapp: false,
        sms: false,
        email: false,
        in_app: false,
      },
    });
    expect(allOff.ok).toBe(false);

    // Madrasa A configures custom priority: email -> whatsapp -> in_app, with push & telegram disabled
    const saved = await saveMadrasaNotificationSettings(MADRASA_A, {
      channelOrder: ["email", "whatsapp", "telegram", "sms", "push", "in_app"],
      enabledChannels: {
        push: false,
        telegram: false,
        whatsapp: true,
        sms: false,
        email: true,
        in_app: true,
      },
      emailProvider: "smtp",
      emailFallbackToOther: true,
    });
    expect(saved.ok).toBe(true);

    // 1. Madrasa A respects configured order (email first, push & telegram skipped!)
    //    Send without email address so email fails and falls to whatsapp (skipping disabled telegram/sms/push)
    const resA = await dispatchNotification("fee.reminder", {
      madrasaId: MADRASA_A,
      recipientUserId: "u-a1",
      recipientPhone: "01712345678",
      body: "ফি পরিশোধ",
    });
    expect(resA.ok).toBe(true);
    expect(resA.deliveredChannel).toBe("whatsapp");
    expect(resA.attemptedChannels.map((a) => a.channel)).toEqual(["email", "whatsapp"]);

    // 2. Explicit `channels` payload STILL wins over Madrasa A's disabled setting
    const explicitRes = await dispatchNotification("fee.reminder", {
      madrasaId: MADRASA_A,
      recipientUserId: "u-a1",
      recipientPhone: "01712345678",
      body: "Explicit channel wins",
      channels: ["telegram"],
    });
    expect(explicitRes.ok).toBe(true);
    expect(explicitRes.deliveredChannel).toBe("telegram");

    // 3. Tenant isolation & default unchanged: Madrasa B has no custom setting -> uses default chain (push -> telegram)
    const resB = await dispatchNotification("fee.reminder", {
      madrasaId: MADRASA_B,
      recipientUserId: "u-b1",
      recipientPhone: "01712345678",
      body: "Madrasa B default",
    });
    expect(resB.ok).toBe(true);
    expect(resB.deliveredChannel).toBe("telegram");
    expect(resB.attemptedChannels.map((a) => a.channel)).toEqual(["push", "telegram"]);
  });

  it("Addendum: email provider preference (Resend vs SMTP), fallback behavior, and unconfigured warning", async () => {
    const { sendTransactionalEmail } = await import("@/lib/email-sender");
    const { describeEmailProviderWarning } = await import("@/lib/notifications/policy");

    // Warning when chosen provider (Resend) is unconfigured, with clear fallback messaging
    const warnFallbackOn = describeEmailProviderWarning(
      { emailProvider: "resend", emailFallbackToOther: true },
      { smtpConfigured: true, resendConfigured: false },
    );
    expect(warnFallbackOn.warning).toContain("Resend");
    expect(warnFallbackOn.warning).toContain("SMTP");

    const warnFallbackOff = describeEmailProviderWarning(
      { emailProvider: "resend", emailFallbackToOther: false },
      { smtpConfigured: true, resendConfigured: false },
    );
    expect(warnFallbackOff.warning).toContain("ফলব্যাক বন্ধ");

    // Both SMTP and Resend configured: preference "resend" calls Resend instead of SMTP
    process.env.GMAIL_USER = "madrasa@gmail.com";
    process.env.GMAIL_APP_PASSWORD = "app password 1234";
    process.env.RESEND_API_KEY = "re_test_key";

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ id: "resend-msg-1" }),
      })),
    );

    const preferResend = await sendTransactionalEmail({
      to: "parent@example.com",
      subject: "Notice",
      text: "Hello",
      preferredProvider: "resend",
    });
    expect(preferResend.ok).toBe(true);
    expect(preferResend.provider).toBe("resend");
    expect(sendMailSpy).not.toHaveBeenCalled();

    // Resend unconfigured + preference "resend" + fallback ON -> falls back to SMTP
    delete process.env.RESEND_API_KEY;
    const fallbackToSmtp = await sendTransactionalEmail({
      to: "parent@example.com",
      subject: "Notice",
      text: "Hello",
      preferredProvider: "resend",
      fallbackToOtherProvider: true,
    });
    expect(fallbackToSmtp.ok).toBe(true);
    expect(fallbackToSmtp.provider).toBe("smtp");
    expect(fallbackToSmtp.fallbackUsed).toBe(true);

    // Resend unconfigured + preference "resend" + fallback OFF -> fails cleanly without using SMTP
    sendMailSpy.mockClear();
    const noFallback = await sendTransactionalEmail({
      to: "parent@example.com",
      subject: "Notice",
      text: "Hello",
      preferredProvider: "resend",
      fallbackToOtherProvider: false,
    });
    expect(noFallback.ok).toBe(false);
    expect(noFallback.provider).toBe("none");
    expect(sendMailSpy).not.toHaveBeenCalled();
  });
});
