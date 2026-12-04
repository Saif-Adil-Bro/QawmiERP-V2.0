"use client";

import {
  type AiChatConversation,
  dispatchAiHistorySync,
  mergeConversationLists,
  readActiveConversationId,
  readLocalConversations,
  removeConversationFromList,
  upsertConversationInList,
  writeActiveConversationId,
  writeLocalConversations,
} from "./chat-history";

const BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];

export function toBanglaDigits(value: number | string): string {
  return String(value).replace(/\d/g, (d) => BN_DIGITS[Number(d)] ?? d);
}

export function formatBanglaDateTime(iso: string): string {
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat("bn-BD", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  } catch {
    return "";
  }
}

/**
 * Load user's AI conversations from server (tenant+user scoped), merged safely with
 * localStorage fallback so nothing breaks if the DB table is not yet migrated.
 */
export async function loadAiConversations(): Promise<{
  conversations: AiChatConversation[];
  source: "server" | "local";
}> {
  const local = readLocalConversations();
  try {
    const res = await fetch("/api/ai/history", {
      method: "GET",
      cache: "no-store",
    });
    if (!res.ok) {
      return { conversations: local, source: "local" };
    }
    const data = await res.json();
    if (data?.fallbackToLocal) {
      return { conversations: local, source: "local" };
    }
    const serverList: AiChatConversation[] = Array.isArray(data?.conversations)
      ? data.conversations
      : [];
    const merged = mergeConversationLists(serverList, local);
    writeLocalConversations(merged);
    return { conversations: merged, source: "server" };
  } catch {
    return { conversations: local, source: "local" };
  }
}

/**
 * Persist a conversation to localStorage immediately and sync to /api/ai/history
 * in try/catch so network or unmigrated-table errors never break chat UX.
 */
export async function saveAiConversation(
  conv: AiChatConversation
): Promise<AiChatConversation> {
  const currentLocal = readLocalConversations();
  const updatedLocal = upsertConversationInList(currentLocal, conv);
  writeLocalConversations(updatedLocal);
  writeActiveConversationId(conv.id);
  dispatchAiHistorySync();

  try {
    const res = await fetch("/api/ai/history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: conv.id,
        title: conv.title,
        pagePath: conv.pagePath,
        messages: conv.messages,
        actionStates: conv.actionStates,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.saved && data?.conversation) {
        const synced = upsertConversationInList(
          readLocalConversations(),
          data.conversation
        );
        writeLocalConversations(synced);
        dispatchAiHistorySync();
        return data.conversation;
      }
    }
  } catch {
    // Silent fallback to localStorage
  }

  return conv;
}

/**
 * Delete a conversation locally and from the server (scoped to tenant + user).
 */
export async function deleteAiConversation(
  id: string
): Promise<AiChatConversation[]> {
  const nextLocal = removeConversationFromList(readLocalConversations(), id);
  writeLocalConversations(nextLocal);
  if (readActiveConversationId() === id) {
    writeActiveConversationId(null);
  }
  dispatchAiHistorySync();

  try {
    await fetch(`/api/ai/history?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  } catch {
    // Silent fallback — already removed locally
  }

  return nextLocal;
}
