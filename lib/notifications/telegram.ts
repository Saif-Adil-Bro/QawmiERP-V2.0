import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { isMissingTableError, logAuditEvent } from "@/lib/audit-log";

export const TELEGRAM_LINK_CODE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const TELEGRAM_SECRET_HEADER = "x-telegram-bot-api-secret-token";
const LINK_CODE_RE = /^[A-Za-z0-9_-]{8,64}$/;

export interface TelegramGatewayStatus {
  configured: boolean;
  webhookConfigured: boolean;
  botUsername: string | null;
  maskedToken: string | null;
}

export function getTelegramBotToken(): string {
  return (process.env.TELEGRAM_BOT_TOKEN || "").trim();
}

export function getTelegramBotUsername(): string {
  return (process.env.TELEGRAM_BOT_USERNAME || "").trim().replace(/^@/, "");
}

export function getTelegramWebhookSecret(): string {
  return (process.env.TELEGRAM_WEBHOOK_SECRET || "").trim();
}

export function isTelegramBotConfigured(): boolean {
  return Boolean(getTelegramBotToken());
}

/**
 * Masks the Telegram Bot API token so the full secret never reaches UI or logs.
 */
export function maskTelegramBotToken(token: string | null | undefined): string | null {
  const trimmed = String(token || "").trim();
  if (!trimmed) return null;
  if (trimmed.length < 10) return "••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export function getTelegramGatewayStatus(): TelegramGatewayStatus {
  const token = getTelegramBotToken();
  const username = getTelegramBotUsername();
  const webhookSecret = getTelegramWebhookSecret();
  return {
    configured: Boolean(token),
    webhookConfigured: Boolean(webhookSecret),
    botUsername: username || null,
    maskedToken: maskTelegramBotToken(token),
  };
}

/**
 * Constant-time verification of `X-Telegram-Bot-Api-Secret-Token` against
 * `process.env.TELEGRAM_WEBHOOK_SECRET`. Fails closed when env secret is absent.
 */
export function verifyTelegramWebhookSecret(req: Request): boolean {
  const expected = getTelegramWebhookSecret();
  if (!expected) return false;
  const provided = (req.headers.get(TELEGRAM_SECRET_HEADER) || "").trim();
  if (!provided) return false;

  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");
  if (expectedBuf.length !== providedBuf.length) return false;
  return timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * SHA-256 hex hash of a one-time link code for at-rest storage.
 */
export function hashTelegramLinkCode(code: string): string {
  return createHash("sha256").update(String(code || "").trim(), "utf8").digest("hex");
}

export function buildTelegramDeepLink(code: string, botUsername = getTelegramBotUsername()): string | null {
  const cleanBot = String(botUsername || "").trim().replace(/^@/, "");
  const cleanCode = String(code || "").trim();
  if (!cleanBot || !cleanCode) return null;
  return `https://t.me/${cleanBot}?start=${encodeURIComponent(cleanCode)}`;
}

/**
 * Generates a single-use, 15-minute Telegram linking code for an authenticated portal user.
 * Stores ONLY the SHA-256 hash in `public.telegram_link_codes`.
 */
export async function generateTelegramLinkCode(params: {
  madrasaId: string;
  userId: string;
  studentId?: string | null;
}): Promise<
  | {
      ok: true;
      code: string;
      expiresAt: string;
      botUsername: string | null;
      deepLink: string | null;
    }
  | { ok: false; error: string }
> {
  const madrasaId = String(params.madrasaId || "").trim();
  const userId = String(params.userId || "").trim();
  const studentId = params.studentId ? String(params.studentId).trim() : null;
  if (!madrasaId || !userId) {
    return { ok: false, error: "ব্যবহারকারী বা মাদ্রাসা শনাক্ত করা যায়নি।" };
  }

  const code = randomBytes(16).toString("base64url");
  const codeHash = hashTelegramLinkCode(code);
  const expiresAt = new Date(Date.now() + TELEGRAM_LINK_CODE_TTL_MS).toISOString();

  try {
    const admin = await createAdminClient();

    // Clear previous unconsumed codes for this user within the same tenant
    const { error: cleanupErr } = await admin
      .from("telegram_link_codes")
      .delete()
      .eq("madrasa_id", madrasaId)
      .eq("user_id", userId)
      .is("consumed_at", null);

    if (cleanupErr && isMissingTableError(cleanupErr)) {
      return {
        ok: false,
        error: "টেলিগ্রাম সংযোগ টেবিল এখনো ডেটাবেজে যুক্ত করা হয়নি। প্রশাসকের সাথে যোগাযোগ করুন।",
      };
    }

    const { error: insertErr } = await admin.from("telegram_link_codes").insert({
      madrasa_id: madrasaId,
      user_id: userId,
      student_id: studentId,
      code_hash: codeHash,
      expires_at: expiresAt,
      consumed_at: null,
    });

    if (insertErr) {
      if (isMissingTableError(insertErr)) {
        return {
          ok: false,
          error: "টেলিগ্রাম সংযোগ টেবিল এখনো ডেটাবেজে যুক্ত করা হয়নি। প্রশাসকের সাথে যোগাযোগ করুন।",
        };
      }
      return { ok: false, error: "সংযোগ কোড তৈরি করা যায়নি। আবার চেষ্টা করুন।" };
    }

    const botUsername = getTelegramBotUsername() || null;
    return {
      ok: true,
      code,
      expiresAt,
      botUsername,
      deepLink: buildTelegramDeepLink(code, botUsername || ""),
    };
  } catch {
    return { ok: false, error: "সংযোগ কোড তৈরি করা যায়নি। আবার চেষ্টা করুন।" };
  }
}

/**
 * Atomically consumes a one-time link code (hashed, unexpired, unconsumed),
 * verifies tenant ownership of user/student, and binds `chat_id` in `telegram_links`.
 * Returns generic failure on any invalid/expired/reused/cross-tenant case (no enumeration).
 */
export async function consumeTelegramLinkCodeAndBind(params: {
  code: string;
  chatId: string | number;
  telegramUsername?: string | null;
}): Promise<
  | { ok: true; madrasaId: string; userId: string; studentId: string | null }
  | { ok: false }
> {
  const cleanCode = String(params.code || "").trim();
  const cleanChatId = String(params.chatId ?? "").trim();
  const cleanUsername = params.telegramUsername
    ? String(params.telegramUsername).trim().slice(0, 100)
    : null;

  if (!LINK_CODE_RE.test(cleanCode) || !cleanChatId) {
    return { ok: false };
  }

  const codeHash = hashTelegramLinkCode(cleanCode);
  const nowIso = new Date().toISOString();

  try {
    const admin = await createAdminClient();

    // Atomic single-use claim: only succeeds if hash matches, unconsumed, and not expired
    const { data: claimed, error: claimErr } = await admin
      .from("telegram_link_codes")
      .update({ consumed_at: nowIso })
      .eq("code_hash", codeHash)
      .is("consumed_at", null)
      .gt("expires_at", nowIso)
      .select("id, madrasa_id, user_id, student_id, expires_at")
      .maybeSingle();

    if (claimErr || !claimed || !claimed.madrasa_id || !claimed.user_id) {
      return { ok: false };
    }

    // Defense-in-depth expiry verification in case a mock does not evaluate .gt()
    if (claimed.expires_at && new Date(claimed.expires_at).getTime() <= Date.now()) {
      return { ok: false };
    }

    const madrasaId = String(claimed.madrasa_id);
    const userId = String(claimed.user_id);
    const studentId = claimed.student_id ? String(claimed.student_id) : null;

    // Cross-tenant integrity verification: user (and optional student) MUST belong to claimed.madrasa_id
    const { data: userRow, error: userErr } = await admin
      .from("users")
      .select("id, madrasa_id")
      .eq("id", userId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (userErr || !userRow || String(userRow.madrasa_id) !== madrasaId) {
      return { ok: false };
    }

    if (studentId) {
      const { data: stuRow, error: stuErr } = await admin
        .from("students")
        .select("id, madrasa_id")
        .eq("id", studentId)
        .eq("madrasa_id", madrasaId)
        .maybeSingle();

      if (stuErr || !stuRow || String(stuRow.madrasa_id) !== madrasaId) {
        return { ok: false };
      }
    }

    // Deactivate any previous active link for this user+madrasa on a different chat_id
    await admin
      .from("telegram_links")
      .update({ is_active: false, unlinked_at: nowIso, updated_at: nowIso })
      .eq("madrasa_id", madrasaId)
      .eq("user_id", userId)
      .neq("chat_id", cleanChatId)
      .eq("is_active", true);

    const { error: upsertErr } = await admin.from("telegram_links").upsert(
      {
        madrasa_id: madrasaId,
        user_id: userId,
        student_id: studentId,
        chat_id: cleanChatId,
        telegram_username: cleanUsername,
        is_active: true,
        linked_at: nowIso,
        unlinked_at: null,
        updated_at: nowIso,
      },
      { onConflict: "madrasa_id,chat_id" },
    );

    if (upsertErr) {
      return { ok: false };
    }

    await logAuditEvent({
      madrasaId,
      actorId: userId,
      module: "notifications",
      action: "TELEGRAM_LINKED",
      entityType: "telegram_links",
      entityId: userId,
      summary: "ব্যবহারকারীর টেলিগ্রাম অ্যাকাউন্ট নোটিফিকেশনের সাথে যুক্ত হয়েছে।",
      metadata: { studentId: studentId || null },
      severity: "INFO",
    }).catch(() => {});

    return { ok: true, madrasaId, userId, studentId };
  } catch {
    return { ok: false };
  }
}

export async function unlinkTelegramByChatId(chatId: string | number): Promise<boolean> {
  const cleanChatId = String(chatId ?? "").trim();
  if (!cleanChatId) return false;
  const nowIso = new Date().toISOString();
  try {
    const admin = await createAdminClient();
    const { error } = await admin
      .from("telegram_links")
      .update({ is_active: false, unlinked_at: nowIso, updated_at: nowIso })
      .eq("chat_id", cleanChatId)
      .eq("is_active", true);
    return !error;
  } catch {
    return false;
  }
}

export async function unlinkTelegramForUser(params: {
  madrasaId: string;
  userId: string;
}): Promise<boolean> {
  const madrasaId = String(params.madrasaId || "").trim();
  const userId = String(params.userId || "").trim();
  if (!madrasaId || !userId) return false;
  const nowIso = new Date().toISOString();
  try {
    const admin = await createAdminClient();
    const { error } = await admin
      .from("telegram_links")
      .update({ is_active: false, unlinked_at: nowIso, updated_at: nowIso })
      .eq("madrasa_id", madrasaId)
      .eq("user_id", userId)
      .eq("is_active", true);
    return !error;
  } catch {
    return false;
  }
}

export async function getUserTelegramLinkStatus(params: {
  madrasaId: string;
  userId: string;
}): Promise<{
  configured: boolean;
  botUsername: string | null;
  linked: boolean;
  linkedAt: string | null;
  telegramUsername: string | null;
}> {
  const status = getTelegramGatewayStatus();
  const madrasaId = String(params.madrasaId || "").trim();
  const userId = String(params.userId || "").trim();
  if (!madrasaId || !userId) {
    return {
      configured: status.configured,
      botUsername: status.botUsername,
      linked: false,
      linkedAt: null,
      telegramUsername: null,
    };
  }

  try {
    const admin = await createAdminClient();
    const { data, error } = await admin
      .from("telegram_links")
      .select("id, linked_at, telegram_username, is_active")
      .eq("madrasa_id", madrasaId)
      .eq("user_id", userId)
      .eq("is_active", true)
      .order("linked_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!error && data && data.is_active !== false) {
      return {
        configured: status.configured,
        botUsername: status.botUsername,
        linked: true,
        linkedAt: data.linked_at ? String(data.linked_at) : null,
        telegramUsername: data.telegram_username ? String(data.telegram_username) : null,
      };
    }
  } catch {
    // Fail soft if table is not yet migrated
  }

  return {
    configured: status.configured,
    botUsername: status.botUsername,
    linked: false,
    linkedAt: null,
    telegramUsername: null,
  };
}

/**
 * Tenant-scoped Telegram chat_id lookup by recipient user_id and/or student_id.
 * Cross-tenant resolution is impossible: every query scopes by `madrasa_id` and
 * re-verifies `row.madrasa_id === madrasaId` in memory.
 */
export async function resolveTelegramChatIds(params: {
  madrasaId: string;
  recipientUserId?: string | null;
  recipientStudentId?: string | null;
}): Promise<string[]> {
  const madrasaId = String(params.madrasaId || "").trim();
  const recipientUserId = params.recipientUserId ? String(params.recipientUserId).trim() : "";
  const recipientStudentId = params.recipientStudentId
    ? String(params.recipientStudentId).trim()
    : "";

  if (!madrasaId || (!recipientUserId && !recipientStudentId)) {
    return [];
  }

  const chatIds = new Set<string>();

  try {
    const admin = await createAdminClient();

    const collect = (rows: any[] | null | undefined) => {
      if (!Array.isArray(rows)) return;
      for (const row of rows) {
        if (!row || row.is_active === false) continue;
        if (String(row.madrasa_id || "") !== madrasaId) continue;
        const cid = String(row.chat_id || "").trim();
        if (cid) chatIds.add(cid);
      }
    };

    if (recipientUserId) {
      const { data, error } = await admin
        .from("telegram_links")
        .select("madrasa_id, chat_id, is_active")
        .eq("madrasa_id", madrasaId)
        .eq("user_id", recipientUserId)
        .eq("is_active", true);
      if (!error) collect(data);
    }

    if (chatIds.size === 0 && recipientStudentId) {
      const { data, error } = await admin
        .from("telegram_links")
        .select("madrasa_id, chat_id, is_active")
        .eq("madrasa_id", madrasaId)
        .eq("student_id", recipientStudentId)
        .eq("is_active", true);
      if (!error) collect(data);
    }
  } catch {
    // Fail soft on missing table or lookup error so orchestrator falls through to WhatsApp
  }

  return Array.from(chatIds);
}

/**
 * Sends a plain-text message via the Telegram Bot API `sendMessage` endpoint.
 * Never leaks TELEGRAM_BOT_TOKEN in errors or return values.
 */
export async function sendTelegramMessage(
  chatId: string | number,
  text: string,
): Promise<{ ok: boolean; messageId?: string; error?: string; response?: unknown }> {
  const token = getTelegramBotToken();
  if (!token) {
    return { ok: false, error: "TELEGRAM_BOT_TOKEN is not configured" };
  }

  const cleanChatId = String(chatId ?? "").trim();
  const cleanText = String(text || "").trim().slice(0, 4096);
  if (!cleanChatId || !cleanText) {
    return { ok: false, error: "Missing Telegram chat_id or message text" };
  }

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      signal: AbortSignal.timeout(12000),
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: cleanChatId,
        text: cleanText,
        disable_web_page_preview: true,
      }),
    });

    const rawText = await res.text();
    let parsed: any = rawText;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      // keep raw text
    }

    if (!res.ok || !parsed || parsed.ok !== true) {
      const desc =
        typeof parsed?.description === "string" && parsed.description.trim()
          ? parsed.description.trim()
          : `Telegram HTTP ${res.status}`;
      return { ok: false, error: desc, response: parsed };
    }

    const msgId = parsed?.result?.message_id;
    return {
      ok: true,
      messageId: msgId !== undefined && msgId !== null ? String(msgId) : undefined,
      response: parsed,
    };
  } catch (err: any) {
    const rawMsg = String(err?.message || "Telegram request failed");
    // Strip token if an underlying fetch error message included the request URL
    const safeMsg = rawMsg.split(token).join("[REDACTED]");
    return { ok: false, error: safeMsg };
  }
}
