import type { ConversationSummary, MessageView } from "@/lib/messaging/types";

export interface DisplayMessage extends MessageView {
  optimisticStatus?: "sending" | "failed";
  optimisticError?: string;
}

const DHAKA_TIMEZONE = "Asia/Dhaka";
const GROUP_WINDOW_MS = 5 * 60 * 1000; // 5 minutes

const AVATAR_TONES = [
  "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200",
  "bg-teal-100 text-teal-800 dark:bg-teal-900/60 dark:text-teal-200",
  "bg-sky-100 text-sky-800 dark:bg-sky-900/60 dark:text-sky-200",
  "bg-indigo-100 text-indigo-800 dark:bg-indigo-900/60 dark:text-indigo-200",
  "bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200",
  "bg-violet-100 text-violet-800 dark:bg-violet-900/60 dark:text-violet-200",
] as const;

export function getAvatarInitial(name?: string | null): string {
  const trimmed = String(name || "").trim();
  if (!trimmed) return "?";
  const chars = Array.from(trimmed);
  return chars[0] || "?";
}

export function getAvatarToneClass(seed?: string | null): string {
  const s = String(seed || "");
  let hash = 0;
  for (let i = 0; i < s.length; i += 1) {
    hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

export function getDhakaDateKey(iso: string | null | undefined, fallbackNow?: Date): string {
  const ms = iso ? Date.parse(iso) : NaN;
  const date = Number.isNaN(ms) ? fallbackNow || new Date() : new Date(ms);
  try {
    return date.toLocaleDateString("en-CA", { timeZone: DHAKA_TIMEZONE });
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function formatConversationListTimeBn(
  iso: string | null | undefined,
  now: Date = new Date(),
): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  try {
    const d = new Date(ms);
    const sameDay = getDhakaDateKey(iso, now) === getDhakaDateKey(now.toISOString(), now);
    if (sameDay) {
      return d.toLocaleTimeString("bn-BD", {
        timeZone: DHAKA_TIMEZONE,
        hour: "2-digit",
        minute: "2-digit",
      });
    }
    return d.toLocaleDateString("bn-BD", {
      timeZone: DHAKA_TIMEZONE,
      day: "numeric",
      month: "short",
    });
  } catch {
    return "";
  }
}

export function formatBubbleTimeBn(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  try {
    return new Date(ms).toLocaleTimeString("bn-BD", {
      timeZone: DHAKA_TIMEZONE,
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function formatDateSeparatorBn(
  iso: string | null | undefined,
  now: Date = new Date(),
): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const dateKey = getDhakaDateKey(iso, now);
  const todayKey = getDhakaDateKey(now.toISOString(), now);
  if (dateKey === todayKey) return "আজ";

  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const yesterdayKey = getDhakaDateKey(yesterday.toISOString(), yesterday);
  if (dateKey === yesterdayKey) return "গতকাল";

  try {
    return new Date(ms).toLocaleDateString("bn-BD", {
      timeZone: DHAKA_TIMEZONE,
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  } catch {
    return dateKey;
  }
}

export interface GroupedMessageItem {
  message: DisplayMessage;
  showDateSeparator: boolean;
  dateSeparatorLabel: string;
  isFirstInGroup: boolean;
  isLastInGroup: boolean;
}

export function groupMessagesForThread(
  messages: DisplayMessage[],
  now: Date = new Date(),
): GroupedMessageItem[] {
  const result: GroupedMessageItem[] = [];

  for (let i = 0; i < messages.length; i += 1) {
    const curr = messages[i];
    const prev = i > 0 ? messages[i - 1] : null;
    const next = i < messages.length - 1 ? messages[i + 1] : null;

    const currDay = getDhakaDateKey(curr.created_at, now);
    const prevDay = prev ? getDhakaDateKey(prev.created_at, now) : null;
    const nextDay = next ? getDhakaDateKey(next.created_at, now) : null;

    const showDateSeparator = !prev || currDay !== prevDay;
    const currMs = Date.parse(curr.created_at) || 0;
    const prevMs = prev ? Date.parse(prev.created_at) || 0 : 0;
    const nextMs = next ? Date.parse(next.created_at) || 0 : 0;

    const sameSenderAsPrev =
      Boolean(prev) &&
      !showDateSeparator &&
      prev!.sender_id === curr.sender_id &&
      Math.abs(currMs - prevMs) <= GROUP_WINDOW_MS;

    const sameSenderAsNext =
      Boolean(next) &&
      currDay === nextDay &&
      next!.sender_id === curr.sender_id &&
      Math.abs(nextMs - currMs) <= GROUP_WINDOW_MS;

    result.push({
      message: curr,
      showDateSeparator,
      dateSeparatorLabel: showDateSeparator ? formatDateSeparatorBn(curr.created_at, now) : "",
      isFirstInGroup: !sameSenderAsPrev,
      isLastInGroup: !sameSenderAsNext,
    });
  }

  return result;
}

export function mergeServerAndOptimisticMessages(
  serverMessages: MessageView[],
  optimisticMessages: DisplayMessage[],
): DisplayMessage[] {
  if (optimisticMessages.length === 0) return serverMessages;
  const confirmedClientIds = new Set(
    serverMessages.map((m) => m.client_message_id).filter(Boolean) as string[],
  );
  const confirmedIds = new Set(serverMessages.map((m) => m.id));
  const remainingOptimistic = optimisticMessages.filter((opt) => {
    if (confirmedIds.has(opt.id)) return false;
    if (opt.client_message_id && confirmedClientIds.has(opt.client_message_id)) return false;
    return true;
  });
  return [...serverMessages, ...remainingOptimistic];
}

export function getConversationCounterpartyLabel(
  conv: ConversationSummary,
  currentUserId: string,
): string {
  const others = (conv.participants || []).filter((p) => p.user_id !== currentUserId);
  if (others.length > 0) {
    const primary = others[0];
    const roleLabel =
      primary.role === "guardian"
        ? "অভিভাবক"
        : primary.role === "teacher"
          ? "উস্তাদ"
          : primary.role === "office" || primary.role === "admin"
            ? "অফিস"
            : "";
    if (primary.name && roleLabel) return `${primary.name} (${roleLabel})`;
    if (primary.name) return primary.name;
    if (roleLabel) return roleLabel;
  }
  return conv.type === "GUARDIAN_OFFICE" ? "মাদরাসা অফিস" : "শ্রেণি উস্তাদ";
}
