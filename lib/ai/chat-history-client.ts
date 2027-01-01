"use client";

import {
  type AiChatConversation,
  dispatchAiHistorySync,
  mergeConversationLists,
  readActiveConversationId,
  readLocalConversations,
  readLocalHistoryOwner,
  readSessionActiveConversationId,
  reconcileLocalHistoryOwner,
  removeConversationFromList,
  upsertConversationInList,
  writeActiveConversationId,
  writeLocalConversations,
  writeSessionActiveConversationId,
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
 * Load user's AI conversations from server (tenant+user scoped), verifying owner
 * identity BEFORE merging localStorage so switching logins on the same browser
 * can never leak or merge another user's local chat history (Spec §5).
 */
export async function loadAiConversations(): Promise<{
  conversations: AiChatConversation[];
  source: "server" | "local";
  ownerKey: string | null;
  ownerChanged: boolean;
}> {
  const localBefore = readLocalConversations();
  const storedOwnerBefore = readLocalHistoryOwner();
  try {
    const res = await fetch("/api/ai/history", {
      method: "GET",
      cache: "no-store",
    });
    if (res.status === 401 || res.status === 403) {
      return {
        conversations: [],
        source: "local",
        ownerKey: null,
        ownerChanged: false,
      };
    }
    if (!res.ok) {
      return {
        conversations: localBefore,
        source: "local",
        ownerKey: storedOwnerBefore,
        ownerChanged: false,
      };
    }
    const data = await res.json();
    const ownerKey =
      typeof data?.ownerKey === "string" && data.ownerKey.trim()
        ? data.ownerKey.trim()
        : null;

    let ownerChanged = false;
    let hadStoredOwner = Boolean(storedOwnerBefore);
    if (ownerKey) {
      const rec = reconcileLocalHistoryOwner(ownerKey);
      ownerChanged = rec.ownerChanged;
      hadStoredOwner = rec.hadStoredOwner;
    }

    const effectiveLocal = ownerChanged ? [] : readLocalConversations();

    if (data?.fallbackToLocal) {
      return {
        conversations: effectiveLocal,
        source: "local",
        ownerKey,
        ownerChanged,
      };
    }

    const serverList: AiChatConversation[] = Array.isArray(data?.conversations)
      ? data.conversations
      : [];

    // When server DB is active and localStorage had no verified owner tag yet,
    // treat serverList as authoritative so untagged legacy data from another user cannot merge in.
    const localToMerge =
      ownerKey && !hadStoredOwner && !ownerChanged ? [] : effectiveLocal;
    const merged = mergeConversationLists(serverList, localToMerge);
    writeLocalConversations(merged);
    dispatchAiHistorySync();
    return {
      conversations: merged,
      source: "server",
      ownerKey,
      ownerChanged,
    };
  } catch {
    return {
      conversations: localBefore,
      source: "local",
      ownerKey: storedOwnerBefore,
      ownerChanged: false,
    };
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
  writeSessionActiveConversationId(conv.id);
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
      if (typeof data?.ownerKey === "string" && data.ownerKey.trim()) {
        reconcileLocalHistoryOwner(data.ownerKey.trim());
      }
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
  if (readSessionActiveConversationId() === id) {
    writeSessionActiveConversationId(null);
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
