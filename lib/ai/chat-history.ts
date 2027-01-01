import { normalizeRoutePath } from "./page-help";

export const MAX_AI_CONVERSATIONS = 30;
export const MAX_AI_MESSAGES_PER_CONVERSATION = 40;
export const MAX_AI_TITLE_LENGTH = 80;
export const MAX_AI_TEXT_PART_LENGTH = 4000;
export const MAX_AI_ACTION_STATES = 60;

export const AI_CONVERSATIONS_STORAGE_KEY = "qawmi_ai_conversations_v2";
export const AI_ACTIVE_CONVERSATION_KEY = "qawmi_ai_active_conversation_id";
export const AI_HISTORY_OWNER_KEY = "qawmi_ai_history_owner_v2";
export const AI_SESSION_ACTIVE_CONVERSATION_KEY = "qawmi_ai_session_active_conv_id";
export const AI_LEGACY_CHAT_STORAGE_KEY = "qawmi_ai_chat_history";
export const AI_LEGACY_ACTION_STORAGE_KEY = "qawmi_ai_action_states";
export const AI_HISTORY_SYNC_EVENT = "qawmi:ai-history-updated";

export interface StoredActionState {
  status: "pending" | "loading" | "submitted" | "confirmed" | "cancelled" | "error";
  message?: string;
}

export interface AiChatConversation {
  id: string;
  title: string;
  pagePath: string;
  messages: any[];
  actionStates: Record<string, StoredActionState>;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AiChatConversationSummary {
  id: string;
  title: string;
  pagePath: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
  previewText: string;
}

const VALID_ACTION_STATUSES = new Set<StoredActionState["status"]>([
  "pending",
  "loading",
  "submitted",
  "confirmed",
  "cancelled",
  "error",
]);

const SENSITIVE_KEY_PATTERN = /(token|otp|password|secret|authorization)/i;

export function generateConversationId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function extractMessagePlainText(msg: any): string {
  if (!msg || typeof msg !== "object") return "";
  if (typeof msg.content === "string" && msg.content.trim()) {
    return msg.content.trim();
  }
  if (!Array.isArray(msg.parts)) return "";
  return msg.parts
    .filter((p: any) => p && p.type === "text" && typeof p.text === "string")
    .map((p: any) => p.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

export function deriveConversationTitle(
  messages: any[],
  fallbackPageTitle?: string
): string {
  if (Array.isArray(messages)) {
    for (const msg of messages) {
      if (msg?.role === "user") {
        const text = extractMessagePlainText(msg);
        if (text) {
          return text.length > MAX_AI_TITLE_LENGTH
            ? `${text.slice(0, MAX_AI_TITLE_LENGTH - 1).trimEnd()}…`
            : text;
        }
      }
    }
  }
  if (fallbackPageTitle && fallbackPageTitle.trim()) {
    const label = `${fallbackPageTitle.trim()} — আলোচনা`;
    return label.slice(0, MAX_AI_TITLE_LENGTH);
  }
  return "নতুন কথোপকথন";
}

function stripSensitiveFields(value: any, depth = 0): any {
  if (depth > 4 || value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.length > MAX_AI_TEXT_PART_LENGTH
      ? value.slice(0, MAX_AI_TEXT_PART_LENGTH)
      : value;
  }
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 30).map((item) => stripSensitiveFields(item, depth + 1));
  }
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) continue;
    clean[k] = stripSensitiveFields(v, depth + 1);
  }
  return clean;
}

export function sanitizeStoredMessages(rawMessages: unknown): any[] {
  if (!Array.isArray(rawMessages)) return [];
  const bounded = rawMessages.slice(-MAX_AI_MESSAGES_PER_CONVERSATION);
  const cleaned: any[] = [];

  for (let i = 0; i < bounded.length; i++) {
    const msg = bounded[i];
    if (!msg || typeof msg !== "object") continue;
    const role =
      msg.role === "user" || msg.role === "assistant" || msg.role === "system"
        ? msg.role
        : null;
    if (!role) continue;

    const id =
      typeof msg.id === "string" && msg.id.trim()
        ? msg.id.trim().slice(0, 120)
        : `msg-${i}-${Date.now()}`;

    const rawParts = Array.isArray(msg.parts)
      ? msg.parts
      : typeof msg.content === "string"
        ? [{ type: "text", text: msg.content }]
        : [];

    const parts = rawParts
      .slice(0, 20)
      .filter((p: any) => p && typeof p === "object" && typeof p.type === "string")
      .map((p: any) => {
        if (p.type === "text") {
          const text = typeof p.text === "string" ? p.text : "";
          return {
            type: "text",
            text:
              text.length > MAX_AI_TEXT_PART_LENGTH
                ? text.slice(0, MAX_AI_TEXT_PART_LENGTH)
                : text,
          };
        }
        return stripSensitiveFields(p, 0);
      });

    cleaned.push({ id, role, parts });
  }

  return cleaned;
}

export function sanitizeActionStates(
  raw: unknown
): Record<string, StoredActionState> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: Record<string, StoredActionState> = {};
  const entries = Object.entries(raw as Record<string, any>).slice(
    -MAX_AI_ACTION_STATES
  );
  for (const [key, val] of entries) {
    if (!key || typeof key !== "string" || !val || typeof val !== "object") continue;
    const status = VALID_ACTION_STATUSES.has(val.status) ? val.status : "pending";
    // Never leave a persisted action stuck in "loading"
    const safeStatus: StoredActionState["status"] =
      status === "loading" ? "pending" : status;
    result[key.slice(0, 120)] = {
      status: safeStatus,
      ...(typeof val.message === "string" && val.message.trim()
        ? { message: val.message.trim().slice(0, 300) }
        : {}),
    };
  }
  return result;
}

function safeIsoDate(raw: unknown, fallback: string): string {
  if (typeof raw === "string" && raw.trim()) {
    const t = Date.parse(raw);
    if (!Number.isNaN(t)) return new Date(t).toISOString();
  }
  return fallback;
}

export function normalizeConversation(raw: any): AiChatConversation | null {
  if (!raw || typeof raw !== "object") return null;
  const id =
    typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim().slice(0, 120)
      : "";
  if (!id) return null;

  const messages = sanitizeStoredMessages(raw.messages);
  const actionStates = sanitizeActionStates(raw.actionStates ?? raw.action_states);
  const pagePath =
    normalizeRoutePath(raw.pagePath ?? raw.page_path) || "/dashboard";
  const nowIso = new Date().toISOString();
  const createdAt = safeIsoDate(raw.createdAt ?? raw.created_at, nowIso);
  const updatedAt = safeIsoDate(raw.updatedAt ?? raw.updated_at, createdAt);

  const rawTitle = typeof raw.title === "string" ? raw.title.trim() : "";
  const title = rawTitle
    ? rawTitle.slice(0, MAX_AI_TITLE_LENGTH)
    : deriveConversationTitle(messages);

  const messageCount =
    typeof raw.messageCount === "number" && raw.messageCount >= messages.length
      ? raw.messageCount
      : typeof raw.message_count === "number" &&
          raw.message_count >= messages.length
        ? raw.message_count
        : messages.length;

  return {
    id,
    title,
    pagePath,
    messages,
    actionStates,
    messageCount,
    createdAt,
    updatedAt,
  };
}

function compareNewestFirst(a: AiChatConversation, b: AiChatConversation): number {
  const ta = Date.parse(a.updatedAt) || 0;
  const tb = Date.parse(b.updatedAt) || 0;
  if (tb !== ta) return tb - ta;
  return a.id.localeCompare(b.id);
}

export function upsertConversationInList(
  list: AiChatConversation[],
  conv: AiChatConversation,
  maxCount = MAX_AI_CONVERSATIONS
): AiChatConversation[] {
  const sanitized = normalizeConversation(conv);
  if (!sanitized) return [...list];

  const byId = new Map<string, AiChatConversation>();
  for (const item of list) {
    if (item && item.id) {
      byId.set(item.id, item);
    }
  }
  byId.set(sanitized.id, sanitized);

  return Array.from(byId.values())
    .sort(compareNewestFirst)
    .slice(0, Math.max(1, maxCount));
}

export function removeConversationFromList(
  list: AiChatConversation[],
  id: string
): AiChatConversation[] {
  return list.filter((item) => item.id !== id);
}

export function mergeConversationLists(
  primary: AiChatConversation[],
  secondary: AiChatConversation[],
  maxCount = MAX_AI_CONVERSATIONS
): AiChatConversation[] {
  const byId = new Map<string, AiChatConversation>();

  const ingest = (items: AiChatConversation[]) => {
    for (const raw of items) {
      const item = normalizeConversation(raw);
      if (!item) continue;
      const existing = byId.get(item.id);
      if (!existing) {
        byId.set(item.id, item);
      } else {
        const existingTs = Date.parse(existing.updatedAt) || 0;
        const incomingTs = Date.parse(item.updatedAt) || 0;
        if (incomingTs > existingTs) {
          byId.set(item.id, item);
        }
      }
    }
  };

  ingest(secondary);
  ingest(primary);

  return Array.from(byId.values())
    .sort(compareNewestFirst)
    .slice(0, Math.max(1, maxCount));
}

export function toConversationSummary(
  conv: AiChatConversation
): AiChatConversationSummary {
  let previewText = "";
  for (let i = conv.messages.length - 1; i >= 0; i--) {
    const text = extractMessagePlainText(conv.messages[i]);
    if (text) {
      previewText = text.length > 120 ? `${text.slice(0, 119).trimEnd()}…` : text;
      break;
    }
  }
  return {
    id: conv.id,
    title: conv.title,
    pagePath: conv.pagePath,
    messageCount: conv.messageCount || conv.messages.length,
    createdAt: conv.createdAt,
    updatedAt: conv.updatedAt,
    previewText,
  };
}

// --- Client-side localStorage fallback helpers (all try/catch guarded) ---

export function readLocalConversations(): AiChatConversation[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(AI_CONVERSATIONS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const valid = parsed
          .map((item) => normalizeConversation(item))
          .filter((c): c is AiChatConversation => c !== null)
          .sort(compareNewestFirst)
          .slice(0, MAX_AI_CONVERSATIONS);
        return valid;
      }
    }

    // One-time transparent migration from legacy single-thread localStorage keys
    const legacyMsgsRaw = window.localStorage.getItem(AI_LEGACY_CHAT_STORAGE_KEY);
    if (legacyMsgsRaw) {
      const legacyMsgs = sanitizeStoredMessages(JSON.parse(legacyMsgsRaw));
      if (legacyMsgs.length > 0) {
        const legacyActionsRaw = window.localStorage.getItem(
          AI_LEGACY_ACTION_STORAGE_KEY
        );
        const legacyActions = legacyActionsRaw
          ? sanitizeActionStates(JSON.parse(legacyActionsRaw))
          : {};
        const nowIso = new Date().toISOString();
        const migrated: AiChatConversation = {
          id: generateConversationId(),
          title: deriveConversationTitle(legacyMsgs),
          pagePath: "/dashboard",
          messages: legacyMsgs,
          actionStates: legacyActions,
          messageCount: legacyMsgs.length,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        writeLocalConversations([migrated]);
        return [migrated];
      }
    }
  } catch {
    // Ignore storage / JSON errors
  }
  return [];
}

export function writeLocalConversations(list: AiChatConversation[]): void {
  if (typeof window === "undefined") return;
  try {
    const bounded = list
      .map((item) => normalizeConversation(item))
      .filter((c): c is AiChatConversation => c !== null)
      .sort(compareNewestFirst)
      .slice(0, MAX_AI_CONVERSATIONS);
    window.localStorage.setItem(
      AI_CONVERSATIONS_STORAGE_KEY,
      JSON.stringify(bounded)
    );
  } catch {
    // Ignore quota errors
  }
}

export function readActiveConversationId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const id = window.localStorage.getItem(AI_ACTIVE_CONVERSATION_KEY);
    return id && id.trim() ? id.trim() : null;
  } catch {
    return null;
  }
}

export function writeActiveConversationId(id: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (id && id.trim()) {
      window.localStorage.setItem(AI_ACTIVE_CONVERSATION_KEY, id.trim());
    } else {
      window.localStorage.removeItem(AI_ACTIVE_CONVERSATION_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

/**
 * Reads the active conversation ID scoped strictly to the CURRENT browser session
 * (`sessionStorage`). A brand new session/tab/login always starts with `null` so a
 * clean empty chat opens automatically while prior chats remain in History (Spec §5).
 */
export function readSessionActiveConversationId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const id = window.sessionStorage.getItem(AI_SESSION_ACTIVE_CONVERSATION_KEY);
    return id && id.trim() ? id.trim() : null;
  } catch {
    return null;
  }
}

export function writeSessionActiveConversationId(id: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (id && id.trim()) {
      window.sessionStorage.setItem(AI_SESSION_ACTIVE_CONVERSATION_KEY, id.trim());
    } else {
      window.sessionStorage.removeItem(AI_SESSION_ACTIVE_CONVERSATION_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function readLocalHistoryOwner(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const owner = window.localStorage.getItem(AI_HISTORY_OWNER_KEY);
    return owner && owner.trim() ? owner.trim() : null;
  } catch {
    return null;
  }
}

export function writeLocalHistoryOwner(ownerKey: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (ownerKey && ownerKey.trim()) {
      window.localStorage.setItem(AI_HISTORY_OWNER_KEY, ownerKey.trim());
    } else {
      window.localStorage.removeItem(AI_HISTORY_OWNER_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

/**
 * Wipes all locally cached AI chat conversations, legacy keys, owner tag, and
 * current-session active conversation ID (called on logout or user/tenant switch).
 */
export function clearLocalAiHistory(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(AI_CONVERSATIONS_STORAGE_KEY);
    window.localStorage.removeItem(AI_ACTIVE_CONVERSATION_KEY);
    window.localStorage.removeItem(AI_HISTORY_OWNER_KEY);
    window.localStorage.removeItem(AI_LEGACY_CHAT_STORAGE_KEY);
    window.localStorage.removeItem(AI_LEGACY_ACTION_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
  try {
    window.sessionStorage.removeItem(AI_SESSION_ACTIVE_CONVERSATION_KEY);
  } catch {
    // Ignore storage errors
  }
  dispatchAiHistorySync();
}

/**
 * Verifies that locally stored AI conversations belong to `ownerKey` (`madrasaId:userId`).
 * If another user/tenant previously used this browser without explicit logout, immediately
 * wipes the stale local cache and session pointer so another user's history can NEVER leak.
 */
export function reconcileLocalHistoryOwner(ownerKey: string): {
  ownerChanged: boolean;
  previousOwner: string | null;
  hadStoredOwner: boolean;
} {
  const cleanOwner = String(ownerKey || "").trim();
  if (!cleanOwner || typeof window === "undefined") {
    return { ownerChanged: false, previousOwner: null, hadStoredOwner: false };
  }

  const previousOwner = readLocalHistoryOwner();
  if (previousOwner && previousOwner !== cleanOwner) {
    try {
      window.localStorage.removeItem(AI_CONVERSATIONS_STORAGE_KEY);
      window.localStorage.removeItem(AI_ACTIVE_CONVERSATION_KEY);
      window.localStorage.removeItem(AI_LEGACY_CHAT_STORAGE_KEY);
      window.localStorage.removeItem(AI_LEGACY_ACTION_STORAGE_KEY);
      window.sessionStorage.removeItem(AI_SESSION_ACTIVE_CONVERSATION_KEY);
    } catch {
      // Ignore storage errors
    }
    writeLocalHistoryOwner(cleanOwner);
    dispatchAiHistorySync();
    return { ownerChanged: true, previousOwner, hadStoredOwner: true };
  }

  if (!previousOwner) {
    writeLocalHistoryOwner(cleanOwner);
    return { ownerChanged: false, previousOwner: null, hadStoredOwner: false };
  }

  return { ownerChanged: false, previousOwner, hadStoredOwner: true };
}

/**
 * Pure session-start selector (Spec §5):
 * - On a new session (`sessionActiveId === null`) or login/owner change (`ownerChanged === true`),
 *   returns `null` so a clean empty chat opens automatically while older conversations remain in History.
 * - Within an active session where the user already opened/started a conversation, returns that exact thread.
 */
export function resolveInitialSessionConversation(input: {
  sessionActiveId: string | null;
  conversations: AiChatConversation[];
  ownerChanged?: boolean;
}): AiChatConversation | null {
  if (input.ownerChanged) return null;
  const activeId = String(input.sessionActiveId || "").trim();
  if (!activeId) return null;
  return input.conversations.find((c) => c.id === activeId) ?? null;
}

/**
 * Formats chat request / transport errors into clean Bengali text (parses JSON
 * `{ error }` payloads returned on 429 quota or 503 service-disabled responses).
 */
export function formatChatClientErrorBn(err: unknown): string {
  const fallback = "দুঃখিত, এই মুহূর্তে উত্তর আনা সম্ভব হয়নি।";
  const raw =
    typeof err === "string"
      ? err.trim()
      : err && typeof err === "object" && typeof (err as any).message === "string"
        ? String((err as any).message).trim()
        : "";
  if (!raw) return fallback;

  if (raw.startsWith("{") && raw.endsWith("}")) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.error === "string" && parsed.error.trim()) {
        return parsed.error.trim();
      }
      if (typeof parsed?.message === "string" && parsed.message.trim()) {
        return parsed.message.trim();
      }
    } catch {
      // fall through
    }
  }

  // Never show raw technical stack/HTML/secret-looking payloads to users
  if (/<html|<body|<!doctype/i.test(raw) || raw.length > 400) {
    return fallback;
  }
  return raw;
}

export function dispatchAiHistorySync(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent(AI_HISTORY_SYNC_EVENT));
  } catch {
    // Ignore
  }
}
