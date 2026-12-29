"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  Building2,
  Clock,
  GraduationCap,
  Loader2,
  MessageSquare,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Shield,
  ShieldBan,
  User,
  X,
} from "lucide-react";
import {
  findOrCreateConversationAction,
  getMessagingUnreadSummaryAction,
  listConversationMessagesAction,
  listEligibleTeachersForStudentAction,
  listMessagingConversationsAction,
  markConversationReadAction,
  sendConversationMessageAction,
  type ConversationSummary,
  type ConversationType,
  type EligibleTeacherOption,
  type MessageView,
  type MessagingAccessControlConfig,
  type MessagingStudentOption,
  type MessagingUiPreferences,
} from "@/app/actions/parent-communication";
import type { MessagingActorKind } from "@/lib/messaging/types";
import {
  DEFAULT_MESSAGING_ACCESS_CONTROL,
  DEFAULT_MESSAGING_UI_PREFS,
  MESSAGING_THEME_PRESETS,
} from "@/lib/messaging/control";
import { toBanglaNumber } from "@/lib/numberToBangla";
import MessagingUiSettingsDrawer from "./MessagingUiSettingsDrawer";
import MessagingAccessControlDrawer from "./MessagingAccessControlDrawer";
import {
  formatBubbleTimeBn,
  formatConversationListTimeBn,
  getAvatarInitial,
  getAvatarToneClass,
  getConversationCounterpartyLabel,
  groupMessagesForThread,
  mergeServerAndOptimisticMessages,
  type DisplayMessage,
} from "./messaging-ui-helpers";

export interface MessagingHubClientProps {
  currentUserId: string;
  actorKind: MessagingActorKind;
  portalVariant?: "dashboard" | "teacher" | "guardian";
  canManageAccessControl?: boolean;
  messagingBlocked?: boolean;
  initialAccessControl?: MessagingAccessControlConfig;
  initialUiPrefs?: MessagingUiPreferences;
  initialConversations: ConversationSummary[];
  initialNextCursor: string | null;
  initialHasMore: boolean;
  initialTotalUnread: number;
  initialMigrationPending: boolean;
  initialError: string | null;
  initialStudents: MessagingStudentOption[];
}

const POLL_INTERVAL_MS = 15_000;
const NEAR_BOTTOM_THRESHOLD_PX = 100;
const MAX_TEXTAREA_HEIGHT_PX = 128;

function generateClientMessageId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function playSubtleNotificationChime() {
  try {
    if (typeof window === "undefined") return;
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.18);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.2);
  } catch {
    // Ignore autoplay/audio restrictions
  }
}

function ConversationListSkeleton() {
  return (
    <div className="space-y-1 p-2" aria-label="কথোপকথন লোড হচ্ছে" aria-busy="true">
      {Array.from({ length: 6 }).map((_, idx) => (
        <div key={idx} className="flex items-center gap-3 rounded-xl px-3 py-2.5">
          <div className="h-11 w-11 shrink-0 skeleton-shimmer rounded-full bg-slate-200 dark:bg-slate-800" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="h-3.5 w-28 skeleton-shimmer rounded bg-slate-200 dark:bg-slate-800" />
              <div className="h-2.5 w-10 skeleton-shimmer rounded bg-slate-200/80 dark:bg-slate-800/80" />
            </div>
            <div className="h-3 w-44 skeleton-shimmer rounded bg-slate-200/70 dark:bg-slate-800/70" />
          </div>
        </div>
      ))}
    </div>
  );
}

function ThreadMessagesSkeleton() {
  const rows = [
    { mine: false, width: "w-52" },
    { mine: false, width: "w-36" },
    { mine: true, width: "w-48" },
    { mine: false, width: "w-60" },
    { mine: true, width: "w-40" },
  ];
  return (
    <div className="space-y-3 py-4" aria-label="বার্তা লোড হচ্ছে" aria-busy="true">
      <div className="mx-auto h-5 w-16 skeleton-shimmer rounded-full bg-slate-200 dark:bg-slate-800" />
      {rows.map((r, i) => (
        <div key={i} className={`flex ${r.mine ? "justify-end" : "justify-start"}`}>
          <div
            className={`h-11 ${r.width} skeleton-shimmer rounded-2xl ${
              r.mine
                ? "bg-emerald-200/60 dark:bg-emerald-900/40"
                : "bg-slate-200/80 dark:bg-slate-800"
            }`}
          />
        </div>
      ))}
    </div>
  );
}

export default function MessagingHubClient({
  currentUserId,
  actorKind,
  portalVariant = "dashboard",
  canManageAccessControl = false,
  messagingBlocked = false,
  initialAccessControl = DEFAULT_MESSAGING_ACCESS_CONTROL,
  initialUiPrefs = DEFAULT_MESSAGING_UI_PREFS,
  initialConversations,
  initialNextCursor,
  initialHasMore,
  initialTotalUnread,
  initialMigrationPending,
  initialError,
  initialStudents,
}: MessagingHubClientProps) {
  const [uiPrefs, setUiPrefs] = useState<MessagingUiPreferences>(initialUiPrefs);
  const [accessControl, setAccessControl] =
    useState<MessagingAccessControlConfig>(initialAccessControl);
  const [uiDrawerOpen, setUiDrawerOpen] = useState(false);
  const [accessDrawerOpen, setAccessDrawerOpen] = useState(false);

  const [conversations, setConversations] = useState<ConversationSummary[]>(initialConversations);
  const [convNextCursor, setConvNextCursor] = useState<string | null>(initialNextCursor);
  const [convHasMore, setConvHasMore] = useState<boolean>(initialHasMore);
  const [totalUnread, setTotalUnread] = useState<number>(initialTotalUnread);
  const [migrationPending, setMigrationPending] = useState<boolean>(initialMigrationPending);
  const [listError, setListError] = useState<string | null>(initialError);
  const [listLoading, setListLoading] = useState<boolean>(false);
  const [loadingMoreConvs, setLoadingMoreConvs] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");

  const [selectedConvId, setSelectedConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageView[]>([]);
  const [optimisticByConv, setOptimisticByConv] = useState<Record<string, DisplayMessage[]>>({});
  const [msgNextCursor, setMsgNextCursor] = useState<string | null>(null);
  const [msgHasMore, setMsgHasMore] = useState<boolean>(false);
  const [threadLoading, setThreadLoading] = useState<boolean>(false);
  const [loadingOlderMsgs, setLoadingOlderMsgs] = useState<boolean>(false);
  const [threadError, setThreadError] = useState<string | null>(null);

  const [composerText, setComposerText] = useState<string>("");
  const [newIncomingCount, setNewIncomingCount] = useState<number>(0);

  const threadScrollRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isNearBottomRef = useRef<boolean>(true);
  const prevThreadIdRef = useRef<string | null>(null);
  const prevServerLastMsgIdRef = useRef<string | null>(null);
  const prevUnreadRef = useRef<number>(initialTotalUnread);
  const pollInFlightRef = useRef<boolean>(false);
  const lastMarkedReadRef = useRef<Map<string, string>>(new Map());
  const conversationsRef = useRef<ConversationSummary[]>(initialConversations);
  conversationsRef.current = conversations;

  // Derived permissions for new-conversation button
  const canStartTeacherThread =
    !messagingBlocked &&
    (actorKind === "admin" ||
      (actorKind === "teacher" && accessControl.allowTeacherInitiate) ||
      (actorKind === "guardian" && accessControl.allowGuardianToTeacher));
  const canStartOfficeThread =
    !messagingBlocked &&
    (actorKind === "admin" ||
      (actorKind === "guardian" && accessControl.allowGuardianToOffice));
  const canCreateAnyConversation = canStartTeacherThread || canStartOfficeThread;

  // New conversation modal state
  const [newModalOpen, setNewModalOpen] = useState<boolean>(false);
  const [selectedStudentId, setSelectedStudentId] = useState<string>(
    initialStudents.length === 1 ? initialStudents[0].id : "",
  );
  const [studentSearch, setStudentSearch] = useState<string>("");
  const [newConvType, setNewConvType] = useState<ConversationType>(
    canStartTeacherThread && (actorKind === "teacher" || !canStartOfficeThread)
      ? "GUARDIAN_TEACHER"
      : "GUARDIAN_OFFICE",
  );
  const [eligibleTeachers, setEligibleTeachers] = useState<EligibleTeacherOption[]>([]);
  const [teachersLoading, setTeachersLoading] = useState<boolean>(false);
  const [teachersError, setTeachersError] = useState<string | null>(null);
  const [selectedTeacherUserId, setSelectedTeacherUserId] = useState<string>("");
  const [newSubject, setNewSubject] = useState<string>("");
  const [creatingConv, setCreatingConv] = useState<boolean>(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const theme = MESSAGING_THEME_PRESETS[uiPrefs.accentTheme] || MESSAGING_THEME_PRESETS.emerald;
  const msgFontClass =
    uiPrefs.fontSize === "sm" ? "text-xs" : uiPrefs.fontSize === "lg" ? "text-base" : "text-sm";
  const bubblePadClass = uiPrefs.density === "compact" ? "px-3 py-1.5" : "px-3.5 py-2";
  const listRowPadClass = uiPrefs.density === "compact" ? "px-3 py-2" : "px-3.5 py-2.5";

  const selectedConversation = useMemo(
    () => conversations.find((c) => c.id === selectedConvId) || null,
    [conversations, selectedConvId],
  );

  const activeOptimistic = useMemo(
    () => (selectedConvId ? optimisticByConv[selectedConvId] || [] : []),
    [optimisticByConv, selectedConvId],
  );

  const displayMessages = useMemo(
    () => mergeServerAndOptimisticMessages(messages, activeOptimistic),
    [messages, activeOptimistic],
  );

  const groupedMessages = useMemo(
    () => groupMessagesForThread(displayMessages),
    [displayMessages],
  );

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((c) =>
      [
        c.student_name,
        c.class_name,
        c.subject,
        c.last_message_preview,
        ...(c.participants || []).map((p) => p.name),
      ].some((v) => String(v || "").toLowerCase().includes(q)),
    );
  }, [conversations, searchQuery]);

  const filteredStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    if (!q) return initialStudents;
    return initialStudents.filter((s) =>
      [s.name, s.class_name, s.roll_number].some((v) =>
        String(v || "").toLowerCase().includes(q),
      ),
    );
  }, [initialStudents, studentSearch]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior, block: "end" });
    } else if (threadScrollRef.current) {
      threadScrollRef.current.scrollTo({
        top: threadScrollRef.current.scrollHeight,
        behavior,
      });
    }
    isNearBottomRef.current = true;
    setNewIncomingCount(0);
  }, []);

  const handleThreadScroll = useCallback(() => {
    const el = threadScrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom <= NEAR_BOTTOM_THRESHOLD_PX;
    isNearBottomRef.current = nearBottom;
    if (nearBottom) {
      setNewIncomingCount(0);
    }
  }, []);

  const resizeTextarea = useCallback((el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT_PX)}px`;
  }, []);

  const markRead = useCallback(async (conversationId: string, lastMessageId?: string | null) => {
    const res = await markConversationReadAction(conversationId, lastMessageId ?? undefined);
    if (res.success) {
      if (lastMessageId) {
        lastMarkedReadRef.current.set(conversationId, lastMessageId);
      }
      const nextConvUnread = res.unread_count ?? 0;
      const existingConv = conversationsRef.current.find((c) => c.id === conversationId);
      setConversations((prev) =>
        prev.map((c) =>
          c.id === conversationId ? { ...c, unread_count: nextConvUnread } : c,
        ),
      );
      if (existingConv) {
        const delta = nextConvUnread - (existingConv.unread_count || 0);
        if (delta !== 0) {
          setTotalUnread((prev) => {
            const next = Math.max(0, prev + delta);
            prevUnreadRef.current = next;
            return next;
          });
        }
      } else {
        const summary = await getMessagingUnreadSummaryAction();
        if (summary.success) {
          setTotalUnread(summary.totalUnread);
          prevUnreadRef.current = summary.totalUnread;
        }
      }
    }
  }, []);

  const refreshConversations = useCallback(
    async (silent = false): Promise<ConversationSummary[] | null> => {
      if (!silent) setListLoading(true);
      try {
        const convRes = await listMessagingConversationsAction({ limit: 30 });
        if (convRes.migrationPending || convRes.code === "MIGRATION_PENDING") {
          setMigrationPending(true);
          setListError(null);
          return null;
        } else if (!convRes.success) {
          setListError(convRes.error || "কথোপকথন তালিকা লোড করা যায়নি।");
          return null;
        } else {
          setMigrationPending(false);
          setListError(null);
          setConversations(convRes.items);
          setConvNextCursor(convRes.nextCursor);
          setConvHasMore(convRes.hasMore);
          const nextUnread = convRes.totalUnread;
          if (silent && uiPrefs.soundEnabled && nextUnread > prevUnreadRef.current) {
            playSubtleNotificationChime();
          }
          prevUnreadRef.current = nextUnread;
          setTotalUnread(nextUnread);
          return convRes.items;
        }
      } catch {
        if (!silent) setListError("নেটওয়ার্ক সমস্যার কারণে কথোপকথন লোড করা যায়নি।");
        return null;
      } finally {
        if (!silent) setListLoading(false);
      }
    },
    [uiPrefs.soundEnabled],
  );

  const loadThread = useCallback(
    async (conversationId: string, options: { silent?: boolean; autoMarkRead?: boolean } = {}) => {
      const { silent = false, autoMarkRead = true } = options;
      if (!silent) {
        setThreadLoading(true);
        setThreadError(null);
      }
      try {
        const res = await listConversationMessagesAction(conversationId, { limit: 40 });
        if (res.migrationPending || res.code === "MIGRATION_PENDING") {
          setMigrationPending(true);
          setThreadError(null);
          setMessages([]);
          return;
        }
        if (!res.success) {
          if (!silent) setThreadError(res.error || "বার্তা লোড করা যায়নি।");
          return;
        }
        const chronological = [...res.items].reverse();
        const confirmedClientIds = new Set(
          chronological.map((m) => m.client_message_id).filter(Boolean) as string[],
        );

        // Reconcile optimistic items that are now confirmed by server
        if (confirmedClientIds.size > 0) {
          setOptimisticByConv((prev) => {
            const existing = prev[conversationId];
            if (!existing || existing.length === 0) return prev;
            const remaining = existing.filter(
              (opt) => !opt.client_message_id || !confirmedClientIds.has(opt.client_message_id),
            );
            if (remaining.length === existing.length) return prev;
            return { ...prev, [conversationId]: remaining };
          });
        }

        const prevLastId = prevServerLastMsgIdRef.current;
        const newLastMsg = chronological[chronological.length - 1] || null;
        const isSameThread = prevThreadIdRef.current === conversationId;

        setMessages(chronological);
        setMsgNextCursor(res.nextCursor);
        setMsgHasMore(res.hasMore);
        setThreadError(null);

        if (!isSameThread) {
          prevThreadIdRef.current = conversationId;
          prevServerLastMsgIdRef.current = newLastMsg?.id || null;
          requestAnimationFrame(() => scrollToBottom("auto"));
        } else if (newLastMsg && newLastMsg.id !== prevLastId) {
          const prevIdx = prevLastId ? chronological.findIndex((m) => m.id === prevLastId) : -1;
          const addedCount =
            prevIdx >= 0 ? chronological.length - 1 - prevIdx : 1;
          prevServerLastMsgIdRef.current = newLastMsg.id;

          if (newLastMsg.sender_id === currentUserId || isNearBottomRef.current) {
            requestAnimationFrame(() => scrollToBottom("smooth"));
          } else {
            setNewIncomingCount((c) => c + Math.max(1, addedCount));
          }
        }

        const latestMsgId = newLastMsg?.id || null;
        const convUnread =
          conversationsRef.current.find((c) => c.id === conversationId)?.unread_count ?? 0;
        const alreadyMarkedLatest =
          Boolean(latestMsgId) &&
          lastMarkedReadRef.current.get(conversationId) === latestMsgId;
        if (autoMarkRead && latestMsgId && (convUnread > 0 || !alreadyMarkedLatest)) {
          await markRead(conversationId, latestMsgId);
        }
      } catch {
        if (!silent) setThreadError("বার্তা লোড করতে সমস্যা হয়েছে।");
      } finally {
        if (!silent) setThreadLoading(false);
      }
    },
    [currentUserId, markRead, scrollToBottom],
  );

  const handleSelectConversation = useCallback(
    (convId: string) => {
      setSelectedConvId(convId);
      setNewIncomingCount(0);
      isNearBottomRef.current = true;
      prevThreadIdRef.current = null;
      prevServerLastMsgIdRef.current = null;
      setMessages([]);
      void loadThread(convId, { silent: false, autoMarkRead: true });
    },
    [loadThread],
  );

  // 15s polling for list + unread count; reloads active thread ONLY when changed/unread
  useEffect(() => {
    if (migrationPending) return;
    const timer = setInterval(async () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      try {
        const latestItems = await refreshConversations(true);
        if (selectedConvId) {
          const updatedConv = latestItems?.find((c) => c.id === selectedConvId) || null;
          const activeThreadChanged =
            !updatedConv ||
            updatedConv.unread_count > 0 ||
            (Boolean(updatedConv.last_message_id) &&
              updatedConv.last_message_id !== prevServerLastMsgIdRef.current);
          if (activeThreadChanged) {
            await loadThread(selectedConvId, { silent: true, autoMarkRead: true });
          }
        }
      } finally {
        pollInFlightRef.current = false;
      }
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [migrationPending, selectedConvId, refreshConversations, loadThread]);

  // Load class-scoped eligible teachers when creating a GUARDIAN_TEACHER thread
  useEffect(() => {
    if (!newModalOpen || newConvType !== "GUARDIAN_TEACHER" || actorKind === "teacher") {
      return;
    }
    if (!selectedStudentId) {
      setEligibleTeachers([]);
      setSelectedTeacherUserId("");
      setTeachersError(null);
      return;
    }

    let cancelled = false;
    setTeachersLoading(true);
    setTeachersError(null);
    setSelectedTeacherUserId("");

    listEligibleTeachersForStudentAction(selectedStudentId)
      .then((res) => {
        if (cancelled) return;
        if (!res.success) {
          setEligibleTeachers([]);
          setTeachersError(res.error || "শিক্ষক তালিকা লোড করা যায়নি।");
        } else {
          setEligibleTeachers(res.teachers);
          if (res.teachers.length === 1) {
            setSelectedTeacherUserId(res.teachers[0].user_id);
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setEligibleTeachers([]);
          setTeachersError("শিক্ষক তালিকা লোড করতে সমস্যা হয়েছে।");
        }
      })
      .finally(() => {
        if (!cancelled) setTeachersLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [newModalOpen, newConvType, selectedStudentId, actorKind]);

  const handleLoadMoreConversations = async () => {
    if (!convHasMore || !convNextCursor || loadingMoreConvs) return;
    setLoadingMoreConvs(true);
    try {
      const res = await listMessagingConversationsAction({
        cursor: convNextCursor,
        limit: 30,
      });
      if (res.success) {
        setConversations((prev) => {
          const seen = new Set(prev.map((c) => c.id));
          return [...prev, ...res.items.filter((c) => !seen.has(c.id))];
        });
        setConvNextCursor(res.nextCursor);
        setConvHasMore(res.hasMore);
      }
    } finally {
      setLoadingMoreConvs(false);
    }
  };

  const handleLoadOlderMessages = async () => {
    if (!selectedConvId || !msgHasMore || !msgNextCursor || loadingOlderMsgs) return;
    const scrollEl = threadScrollRef.current;
    const prevScrollHeight = scrollEl?.scrollHeight || 0;
    const prevScrollTop = scrollEl?.scrollTop || 0;

    setLoadingOlderMsgs(true);
    try {
      const res = await listConversationMessagesAction(selectedConvId, {
        cursor: msgNextCursor,
        limit: 40,
      });
      if (res.success) {
        const olderChron = [...res.items].reverse();
        setMessages((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          return [...olderChron.filter((m) => !seen.has(m.id)), ...prev];
        });
        setMsgNextCursor(res.nextCursor);
        setMsgHasMore(res.hasMore);
        // Preserve scroll position when prepending older messages
        requestAnimationFrame(() => {
          if (scrollEl) {
            const nextScrollHeight = scrollEl.scrollHeight;
            scrollEl.scrollTop = prevScrollTop + (nextScrollHeight - prevScrollHeight);
          }
        });
      }
    } finally {
      setLoadingOlderMsgs(false);
    }
  };

  const dispatchMessage = useCallback(
    async (convId: string, bodyText: string, clientMessageId: string) => {
      try {
        const res = await sendConversationMessageAction({
          conversationId: convId,
          body: bodyText,
          clientMessageId,
        });

        if (res.code === "MIGRATION_PENDING") {
          setMigrationPending(true);
          setOptimisticByConv((prev) => ({
            ...prev,
            [convId]: (prev[convId] || []).map((m) =>
              m.client_message_id === clientMessageId
                ? {
                    ...m,
                    optimisticStatus: "failed",
                    optimisticError:
                      res.error || "মেসেজিং ডেটাবেজ মাইগ্রেশন এখনো সম্পন্ন হয়নি।",
                  }
                : m,
            ),
          }));
          return;
        }

        if (!res.success || !res.message) {
          setOptimisticByConv((prev) => ({
            ...prev,
            [convId]: (prev[convId] || []).map((m) =>
              m.client_message_id === clientMessageId
                ? {
                    ...m,
                    optimisticStatus: "failed",
                    optimisticError: res.error || "বার্তা পাঠানো যায়নি।",
                  }
                : m,
            ),
          }));
          return;
        }

        const sentMsg = res.message;
        // Remove optimistic placeholder & add confirmed server message
        setOptimisticByConv((prev) => ({
          ...prev,
          [convId]: (prev[convId] || []).filter(
            (m) => m.client_message_id !== clientMessageId,
          ),
        }));
        if (selectedConvId === convId) {
          prevServerLastMsgIdRef.current = sentMsg.id;
          setMessages((prev) =>
            prev.some((m) => m.id === sentMsg.id) ? prev : [...prev, sentMsg],
          );
        }
        setConversations((prev) =>
          prev
            .map((c) =>
              c.id === convId
                ? {
                    ...c,
                    last_message_id: sentMsg.id,
                    last_message_at: sentMsg.created_at,
                    last_message_preview: sentMsg.body.slice(0, 120),
                    unread_count: 0,
                  }
                : c,
            )
            .sort(
              (a, b) =>
                (Date.parse(b.last_message_at || b.created_at || "") || 0) -
                (Date.parse(a.last_message_at || a.created_at || "") || 0),
            ),
        );
      } catch {
        setOptimisticByConv((prev) => ({
          ...prev,
          [convId]: (prev[convId] || []).map((m) =>
            m.client_message_id === clientMessageId
              ? {
                  ...m,
                  optimisticStatus: "failed",
                  optimisticError: "নেটওয়ার্ক সমস্যা — আবার চেষ্টা করুন।",
                }
              : m,
          ),
        }));
      }
    },
    [selectedConvId],
  );

  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!selectedConvId || migrationPending || messagingBlocked) return;
    const text = composerText.trim();
    if (!text) return;

    const clientMessageId = generateClientMessageId();
    const optimisticMsg: DisplayMessage = {
      id: `optimistic:${clientMessageId}`,
      conversation_id: selectedConvId,
      madrasa_id: selectedConversation?.madrasa_id || "",
      sender_id: currentUserId,
      sender_name: "আপনি",
      sender_role: null,
      client_message_id: clientMessageId,
      body: text,
      attachment_url: null,
      edited_at: null,
      deleted_at: null,
      created_at: new Date().toISOString(),
      optimisticStatus: "sending",
    };

    setComposerText("");
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    setOptimisticByConv((prev) => ({
      ...prev,
      [selectedConvId]: [...(prev[selectedConvId] || []), optimisticMsg],
    }));
    requestAnimationFrame(() => scrollToBottom("smooth"));

    await dispatchMessage(selectedConvId, text, clientMessageId);
  };

  const handleRetryMessage = async (msg: DisplayMessage) => {
    if (!msg.client_message_id || !msg.conversation_id) return;
    const convId = msg.conversation_id;
    const clientMessageId = msg.client_message_id;

    setOptimisticByConv((prev) => ({
      ...prev,
      [convId]: (prev[convId] || []).map((m) =>
        m.client_message_id === clientMessageId
          ? { ...m, optimisticStatus: "sending", optimisticError: undefined }
          : m,
      ),
    }));
    await dispatchMessage(convId, msg.body, clientMessageId);
  };

  const handleDismissFailedMessage = (convId: string, clientMessageId: string | null) => {
    if (!clientMessageId) return;
    setOptimisticByConv((prev) => ({
      ...prev,
      [convId]: (prev[convId] || []).filter((m) => m.client_message_id !== clientMessageId),
    }));
  };

  const handleCreateConversation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingConv) return;
    if (!selectedStudentId) {
      setCreateError("অনুগ্রহ করে একজন শিক্ষার্থী নির্বাচন করুন।");
      return;
    }
    if (
      newConvType === "GUARDIAN_TEACHER" &&
      actorKind !== "teacher" &&
      !selectedTeacherUserId
    ) {
      setCreateError("অনুগ্রহ করে শিক্ষার্থীর জামাতের একজন নির্ধারিত শিক্ষক নির্বাচন করুন।");
      return;
    }

    setCreatingConv(true);
    setCreateError(null);
    try {
      const res = await findOrCreateConversationAction({
        studentId: selectedStudentId,
        type: newConvType,
        teacherUserId:
          newConvType === "GUARDIAN_TEACHER" && actorKind !== "teacher"
            ? selectedTeacherUserId
            : undefined,
        subject: newSubject.trim() || undefined,
      });

      if (res.code === "MIGRATION_PENDING") {
        setMigrationPending(true);
        setCreateError(res.error || "মেসেজিং ডেটাবেজ মাইগ্রেশন এখনো সম্পন্ন হয়নি।");
        return;
      }
      if (!res.success || !res.conversation) {
        setCreateError(res.error || "নতুন কথোপকথন শুরু করা যায়নি।");
        return;
      }

      const conv = res.conversation;
      setConversations((prev) => {
        const rest = prev.filter((c) => c.id !== conv.id);
        return [conv, ...rest];
      });
      setNewModalOpen(false);
      if (initialStudents.length !== 1) setSelectedStudentId("");
      setSelectedTeacherUserId("");
      setNewSubject("");
      setCreateError(null);
      handleSelectConversation(conv.id);
    } catch {
      setCreateError("নেটওয়ার্ক সমস্যার কারণে কথোপকথন তৈরি করা যায়নি।");
    } finally {
      setCreatingConv(false);
    }
  };

  const pageTitle =
    portalVariant === "guardian" ? "উস্তাদ ও অফিস বার্তা" : "অভিভাবক বার্তা";

  const rootHeightClass =
    portalVariant === "dashboard"
      ? "h-full"
      : // Mobile: reserve the fixed bottom-nav height (md:hidden in the
        // portal shells, ~3.75rem + safe-area) so the composer stays
        // visible above the bottom menu instead of sliding under it.
        "h-[calc(100dvh-4.5rem-3.75rem-env(safe-area-inset-bottom,0px))] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm md:h-[calc(100dvh-4.5rem)]";

  return (
    <div
      className={`flex w-full flex-col overflow-hidden bg-white dark:bg-slate-950 ${rootHeightClass}`}
    >
      {/* Compact status banners (only shown when blocked / migration pending / list error) */}
      {(messagingBlocked || migrationPending || (listError && !migrationPending)) && (
        <div className="shrink-0 space-y-1.5 border-b border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
          {messagingBlocked && (
            <div className="flex items-start gap-2.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
              <ShieldBan className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
              <div>
                <p className="font-semibold">অভিভাবক মেসেজিং অ্যাক্সেস বর্তমানে বন্ধ রয়েছে</p>
                <p className="mt-0.5 text-[11px] leading-relaxed">
                  মাদরাসা প্রশাসন আপনার অ্যাকাউন্টের জন্য অভিভাবক মেসেজিং বন্ধ রেখেছে। প্রয়োজনে মুহতামিম বা অফিস প্রশাসনের সাথে যোগাযোগ করুন।
                </p>
              </div>
            </div>
          )}

          {migrationPending && (
            <div className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div>
                <p className="font-semibold">মেসেজিং ডেটাবেজ এখনো সক্রিয় করা হয়নি</p>
                <p className="mt-0.5 text-[11px] leading-relaxed">
                  সরাসরি বার্তা আদান-প্রদান চালু করতে প্রশাসক কর্তৃক মেসেজিং ডেটাবেজ মাইগ্রেশন সম্পন্ন করা প্রয়োজন।
                </p>
              </div>
            </div>
          )}

          {listError && !migrationPending && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
              <span>{listError}</span>
              <button
                type="button"
                onClick={() => void refreshConversations(false)}
                className="shrink-0 rounded-md bg-rose-100 px-2.5 py-1 text-[11px] font-semibold text-rose-900 hover:bg-rose-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:bg-rose-900/50 dark:text-rose-200"
              >
                আবার চেষ্টা করুন
              </button>
            </div>
          )}
        </div>
      )}

      {/* Full-Height Split Messenger Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* LEFT COLUMN: Conversation List (independent scroll) */}
        <aside
          aria-label="কথোপকথন তালিকা"
          className={`flex min-h-0 w-full flex-col border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:w-[340px] lg:shrink-0 lg:border-r xl:w-[380px] ${
            selectedConvId ? "hidden lg:flex" : "flex"
          }`}
        >
          {/* Left Top Header */}
          <div className="shrink-0 border-b border-slate-200/80 px-3.5 py-3 dark:border-slate-800">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <h1 className="truncate text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
                  {pageTitle}
                </h1>
                {totalUnread > 0 && (
                  <span
                    className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-bold ${theme.unreadBadgeClass}`}
                  >
                    {toBanglaNumber(totalUnread)}
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => void refreshConversations(false)}
                  disabled={listLoading}
                  title="রিফ্রেশ করুন"
                  aria-label="কথোপকথন তালিকা রিফ্রেশ করুন"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full text-slate-600 transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <RefreshCw className={`h-4 w-4 ${listLoading ? "animate-spin" : ""}`} />
                </button>

                <button
                  type="button"
                  onClick={() => setUiDrawerOpen(true)}
                  title="ডিসপ্লে সেটিংস"
                  aria-label="ডিসপ্লে সেটিংস খুলুন"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full text-slate-600 transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <Palette className={`h-4 w-4 ${theme.iconAccentClass}`} />
                </button>

                {canManageAccessControl && (
                  <button
                    type="button"
                    onClick={() => setAccessDrawerOpen(true)}
                    title="অ্যাক্সেস কন্ট্রোল"
                    aria-label="অ্যাক্সেস কন্ট্রোল সেটিংস খুলুন"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-emerald-50 text-emerald-700 transition hover:bg-emerald-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-900/60"
                  >
                    <Shield className="h-4 w-4" />
                  </button>
                )}

                {canCreateAnyConversation && (
                  <button
                    type="button"
                    onClick={() => {
                      setCreateError(null);
                      setNewConvType(
                        canStartTeacherThread && (actorKind === "teacher" || !canStartOfficeThread)
                          ? "GUARDIAN_TEACHER"
                          : "GUARDIAN_OFFICE",
                      );
                      setNewModalOpen(true);
                    }}
                    disabled={migrationPending}
                    title="নতুন কথোপকথন"
                    aria-label="নতুন কথোপকথন শুরু করুন"
                    className={`inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-xs font-semibold shadow-2xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50 ${theme.primaryButtonClass}`}
                  >
                    <Plus className="h-4 w-4" />
                    <span className="hidden sm:inline">নতুন</span>
                  </button>
                )}
              </div>
            </div>

            {/* Search Input */}
            <div className="relative mt-2.5">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="নাম বা শিক্ষার্থী খুঁজুন..."
                aria-label="কথোপকথন খুঁজুন"
                className="w-full rounded-full border border-slate-200 bg-slate-100/80 py-2 pl-9 pr-8 text-sm text-slate-800 placeholder:text-slate-400 transition focus:border-emerald-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 dark:border-slate-700/80 dark:bg-slate-800/80 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:bg-slate-800"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label="অনুসন্ধান মুছুন"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Scrollable Conversation Rows */}
          <div
            className={`min-h-0 flex-1 overflow-y-auto px-2 py-1.5 ${
              portalVariant === "dashboard" ? "pb-20 lg:pb-2" : "pb-2"
            }`}
          >
            {listLoading && conversations.length === 0 ? (
              <ConversationListSkeleton />
            ) : filteredConversations.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2.5 px-6 py-12 text-center text-sm text-slate-500 dark:text-slate-400">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 dark:bg-slate-800">
                  <MessageSquare className="h-6 w-6 text-slate-400 dark:text-slate-500" />
                </div>
                <p className="font-semibold text-slate-700 dark:text-slate-300">
                  {searchQuery ? "অনুসন্ধানে কিছু পাওয়া যায়নি" : "কোনো কথোপকথন নেই"}
                </p>
                {!searchQuery && canCreateAnyConversation && (
                  <p className="max-w-[220px] text-xs leading-relaxed">
                    নতুন বার্তা পাঠাতে উপরের &ldquo;নতুন&rdquo; বোতামে ক্লিক করুন।
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-0.5" role="list">
                {filteredConversations.map((conv) => {
                  const isActive = conv.id === selectedConvId;
                  const hasUnread = conv.unread_count > 0;
                  const timeText = formatConversationListTimeBn(
                    conv.last_message_at || conv.created_at,
                  );
                  const avatarInitial = getAvatarInitial(conv.student_name);
                  const avatarTone = getAvatarToneClass(conv.student_id || conv.student_name);
                  const counterparty = getConversationCounterpartyLabel(conv, currentUserId);

                  return (
                    <button
                      key={conv.id}
                      type="button"
                      role="listitem"
                      aria-current={isActive ? "true" : undefined}
                      onClick={() => handleSelectConversation(conv.id)}
                      className={`group flex w-full items-center gap-3 rounded-xl text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${listRowPadClass} ${
                        isActive
                          ? `${theme.activeListClass} ring-1 ring-inset ring-emerald-500/20`
                          : "hover:bg-slate-100/80 dark:hover:bg-slate-800/60"
                      }`}
                    >
                      {/* Avatar */}
                      <div className="relative shrink-0">
                        <div
                          className={`flex h-11 w-11 items-center justify-center rounded-full text-sm font-bold shadow-2xs ${avatarTone}`}
                          aria-hidden="true"
                        >
                          {avatarInitial}
                        </div>
                        <span
                          title={conv.type === "GUARDIAN_OFFICE" ? "অফিস" : "উস্তাদ"}
                          className={`absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full border-2 border-white text-[9px] dark:border-slate-900 ${
                            conv.type === "GUARDIAN_OFFICE"
                              ? "bg-indigo-500 text-white"
                              : "bg-emerald-500 text-white"
                          }`}
                        >
                          {conv.type === "GUARDIAN_OFFICE" ? (
                            <Building2 className="h-2.5 w-2.5" />
                          ) : (
                            <GraduationCap className="h-2.5 w-2.5" />
                          )}
                        </span>
                      </div>

                      {/* Text content */}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <p
                            className={`truncate text-sm ${
                              hasUnread
                                ? "font-bold text-slate-950 dark:text-white"
                                : "font-semibold text-slate-800 dark:text-slate-100"
                            }`}
                          >
                            {conv.student_name}
                          </p>
                          {uiPrefs.showTimestamps && timeText && (
                            <span
                              className={`shrink-0 text-[11px] ${
                                hasUnread
                                  ? `font-semibold ${theme.iconAccentClass}`
                                  : "text-slate-400 dark:text-slate-500"
                              }`}
                            >
                              {timeText}
                            </span>
                          )}
                        </div>

                        <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                          {[conv.class_name, counterparty].filter(Boolean).join(" · ")}
                        </p>

                        {uiPrefs.showPreview && (
                          <div className="mt-0.5 flex items-center justify-between gap-2">
                            <p
                              className={`truncate text-xs ${
                                hasUnread
                                  ? "font-semibold text-slate-900 dark:text-slate-100"
                                  : "text-slate-500 dark:text-slate-400"
                              }`}
                            >
                              {conv.last_message_preview ||
                                conv.subject ||
                                "কোনো বার্তা এখনো পাঠানো হয়নি"}
                            </p>
                            {hasUnread && (
                              <span
                                className={`inline-flex h-5 min-w-[1.25rem] shrink-0 items-center justify-center rounded-full px-1.5 text-[10px] font-bold ${theme.unreadBadgeClass}`}
                              >
                                {toBanglaNumber(conv.unread_count)}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}

                {convHasMore && (
                  <div className="py-2 text-center">
                    <button
                      type="button"
                      onClick={() => void handleLoadMoreConversations()}
                      disabled={loadingMoreConvs}
                      className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                    >
                      {loadingMoreConvs && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      আরও কথোপকথন দেখুন
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>

        {/* RIGHT COLUMN: Active Thread (full-screen overlay on mobile, right pane on desktop).
            Mobile overlay stops above the fixed bottom menu (dashboard nav is
            lg:hidden, portal navs are md:hidden) so the composer/input box is
            never covered by it; desktop layout is unchanged. */}
        <section
          aria-label="বার্তা থ্রেড"
          className={
            selectedConvId
              ? `fixed inset-x-0 top-0 z-40 flex min-h-0 flex-col bg-white dark:bg-slate-950 lg:static lg:inset-auto lg:z-auto lg:h-full lg:flex-1 ${
                  portalVariant === "dashboard"
                    ? "bottom-[calc(3.75rem+env(safe-area-inset-bottom,0px))] lg:bottom-auto"
                    : "bottom-[calc(3.75rem+env(safe-area-inset-bottom,0px))] md:bottom-0 lg:bottom-auto"
                }`
              : "hidden min-h-0 flex-1 flex-col bg-slate-50/50 dark:bg-slate-950 lg:flex"
          }
        >
          {!selectedConversation ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-slate-500 dark:text-slate-400">
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-slate-100 shadow-inner dark:bg-slate-800/80">
                <MessageSquare className={`h-8 w-8 ${theme.iconAccentClass}`} />
              </div>
              <h2 className="text-base font-bold text-slate-800 dark:text-slate-200">
                একটি কথোপকথন নির্বাচন করুন
              </h2>
              <p className="max-w-xs text-xs leading-relaxed">
                বাম পাশের তালিকা থেকে কোনো কথোপকথন খুলুন অথবা নতুন কথোপকথন শুরু করে সরাসরি বার্তা পাঠান।
              </p>
              {canCreateAnyConversation && !migrationPending && (
                <button
                  type="button"
                  onClick={() => {
                    setCreateError(null);
                    setNewConvType(
                      canStartTeacherThread && (actorKind === "teacher" || !canStartOfficeThread)
                        ? "GUARDIAN_TEACHER"
                        : "GUARDIAN_OFFICE",
                    );
                    setNewModalOpen(true);
                  }}
                  className={`mt-1 inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold shadow-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${theme.primaryButtonClass}`}
                >
                  <Plus className="h-4 w-4" />
                  নতুন কথোপকথন শুরু করুন
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Thread Header */}
              <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white/95 px-3 py-2.5 backdrop-blur-xs dark:border-slate-800 dark:bg-slate-900/95 sm:px-4">
                <div className="flex min-w-0 items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setSelectedConvId(null)}
                    aria-label="কথোপকথন তালিকায় ফিরে যান"
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-700 transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:text-slate-200 dark:hover:bg-slate-800 lg:hidden"
                  >
                    <ArrowLeft className="h-5 w-5" />
                  </button>

                  <div
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-bold ${getAvatarToneClass(
                      selectedConversation.student_id || selectedConversation.student_name,
                    )}`}
                    aria-hidden="true"
                  >
                    {getAvatarInitial(selectedConversation.student_name)}
                  </div>

                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="truncate text-sm font-bold text-slate-900 dark:text-slate-100">
                        {selectedConversation.student_name}
                      </h2>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          selectedConversation.type === "GUARDIAN_OFFICE"
                            ? "bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
                            : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                        }`}
                      >
                        {selectedConversation.type === "GUARDIAN_OFFICE" ? "অফিস" : "উস্তাদ"}
                      </span>
                    </div>
                    <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                      {[
                        getConversationCounterpartyLabel(selectedConversation, currentUserId),
                        selectedConversation.class_name,
                        selectedConversation.student_roll
                          ? `রোল ${toBanglaNumber(selectedConversation.student_roll)}`
                          : "",
                        selectedConversation.subject || "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      void loadThread(selectedConversation.id, {
                        silent: false,
                        autoMarkRead: true,
                      })
                    }
                    disabled={threadLoading}
                    aria-label="বার্তা রিফ্রেশ করুন"
                    title="বার্তা রিফ্রেশ করুন"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full text-slate-600 transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <RefreshCw className={`h-4 w-4 ${threadLoading ? "animate-spin" : ""}`} />
                  </button>
                </div>
              </header>

              {/* Messages Scroll Container + Floating "New Messages" Pill */}
              <div className="relative min-h-0 flex-1 overflow-hidden bg-slate-50/70 dark:bg-slate-950">
                <div
                  ref={threadScrollRef}
                  onScroll={handleThreadScroll}
                  className="h-full overflow-y-auto px-3 py-3 sm:px-5 sm:py-4"
                >
                  {msgHasMore && (
                    <div className="mb-3 text-center">
                      <button
                        type="button"
                        onClick={() => void handleLoadOlderMessages()}
                        disabled={loadingOlderMsgs}
                        className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 py-1 text-xs font-medium text-slate-600 shadow-2xs hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                      >
                        {loadingOlderMsgs && <Loader2 className="h-3 w-3 animate-spin" />}
                        পূর্বের বার্তা দেখুন
                      </button>
                    </div>
                  )}

                  {threadLoading && displayMessages.length === 0 ? (
                    <ThreadMessagesSkeleton />
                  ) : threadError ? (
                    <div className="mx-auto my-8 max-w-md rounded-xl border border-rose-200 bg-rose-50 p-4 text-center text-sm text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
                      <p>{threadError}</p>
                      <button
                        type="button"
                        onClick={() =>
                          void loadThread(selectedConversation.id, {
                            silent: false,
                            autoMarkRead: true,
                          })
                        }
                        className="mt-2 inline-flex items-center gap-1 rounded-lg bg-rose-100 px-3 py-1 text-xs font-semibold text-rose-900 hover:bg-rose-200 dark:bg-rose-900/50 dark:text-rose-200"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        আবার চেষ্টা করুন
                      </button>
                    </div>
                  ) : displayMessages.length === 0 ? (
                    <div className="flex h-full flex-col items-center justify-center gap-2 py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-white shadow-2xs dark:bg-slate-900">
                        <MessageSquare className={`h-6 w-6 ${theme.iconAccentClass}`} />
                      </div>
                      <p className="font-semibold text-slate-700 dark:text-slate-300">
                        কথোপকথন শুরু করুন
                      </p>
                      <p className="max-w-xs">
                        এই কথোপকথনে এখনো কোনো বার্তা নেই। নিচের বক্সে লিখে প্রথম বার্তা পাঠান।
                      </p>
                    </div>
                  ) : (
                    <div className="mx-auto flex max-w-3xl flex-col">
                      {groupedMessages.map((item) => {
                        const m = item.message;
                        const isMine = m.sender_id === currentUserId;
                        const isSending = m.optimisticStatus === "sending";
                        const isFailed = m.optimisticStatus === "failed";

                        // Messenger-style grouped corner radii
                        let radiusClass: string;
                        if (uiPrefs.bubbleStyle === "minimal") {
                          radiusClass = "rounded-xl";
                        } else if (isMine) {
                          if (item.isFirstInGroup && item.isLastInGroup) {
                            radiusClass = "rounded-2xl rounded-br-sm";
                          } else if (item.isFirstInGroup) {
                            radiusClass = "rounded-2xl rounded-br-md";
                          } else if (item.isLastInGroup) {
                            radiusClass = "rounded-2xl rounded-tr-md rounded-br-sm";
                          } else {
                            radiusClass = "rounded-2xl rounded-r-md";
                          }
                        } else {
                          if (item.isFirstInGroup && item.isLastInGroup) {
                            radiusClass = "rounded-2xl rounded-bl-sm";
                          } else if (item.isFirstInGroup) {
                            radiusClass = "rounded-2xl rounded-bl-md";
                          } else if (item.isLastInGroup) {
                            radiusClass = "rounded-2xl rounded-tl-md rounded-bl-sm";
                          } else {
                            radiusClass = "rounded-2xl rounded-l-md";
                          }
                        }

                        const spacingClass = item.isFirstInGroup
                          ? uiPrefs.density === "compact"
                            ? "mt-2.5"
                            : "mt-3.5"
                          : "mt-0.5";

                        return (
                          <div key={m.id}>
                            {/* Date Separator */}
                            {item.showDateSeparator && item.dateSeparatorLabel && (
                              <div className="my-4 flex items-center justify-center">
                                <span className="rounded-full bg-slate-200/80 px-3 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                  {item.dateSeparatorLabel}
                                </span>
                              </div>
                            )}

                            {/* Message Row */}
                            <div
                              className={`flex items-end gap-2 ${spacingClass} ${
                                isMine ? "justify-end" : "justify-start"
                              }`}
                            >
                              {/* Other sender small avatar aligned to last bubble of group */}
                              {!isMine && (
                                <div className="w-7 shrink-0">
                                  {item.isLastInGroup ? (
                                    <div
                                      className={`flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-bold ${getAvatarToneClass(
                                        m.sender_id || m.sender_name,
                                      )}`}
                                      aria-hidden="true"
                                    >
                                      {getAvatarInitial(m.sender_name)}
                                    </div>
                                  ) : null}
                                </div>
                              )}

                              <div
                                className={`flex max-w-[82%] flex-col sm:max-w-[72%] ${
                                  isMine ? "items-end" : "items-start"
                                }`}
                              >
                                {!isMine && item.isFirstInGroup && (
                                  <span
                                    className={`mb-0.5 ml-1 text-[11px] font-semibold ${theme.senderNameClass}`}
                                  >
                                    {m.sender_name}
                                  </span>
                                )}

                                <div
                                  className={`shadow-2xs transition-opacity ${bubblePadClass} ${msgFontClass} ${radiusClass} ${
                                    isMine
                                      ? `${theme.mineBubbleClass} ${
                                          isSending ? "opacity-80" : ""
                                        } ${isFailed ? "ring-2 ring-rose-400 dark:ring-rose-500" : ""}`
                                      : "bg-slate-200/75 text-slate-900 dark:bg-slate-800 dark:text-slate-100"
                                  }`}
                                >
                                  {m.deleted_at ? (
                                    <p className="italic opacity-75">
                                      এই বার্তাটি মুছে ফেলা হয়েছে।
                                    </p>
                                  ) : (
                                    <p className="whitespace-pre-wrap break-words leading-relaxed">
                                      {m.body}
                                    </p>
                                  )}

                                  {m.attachment_url && !m.deleted_at && (
                                    <a
                                      href={m.attachment_url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className={`mt-1.5 inline-block text-xs underline ${
                                        isMine ? theme.mineLinkClass : theme.senderNameClass
                                      }`}
                                    >
                                      সংযুক্তি দেখুন
                                    </a>
                                  )}

                                  {(uiPrefs.showTimestamps || isSending) && (
                                    <div
                                      className={`mt-1 flex items-center justify-end gap-1 text-[10px] ${
                                        isMine
                                          ? theme.mineTimeClass
                                          : "text-slate-500 dark:text-slate-400"
                                      }`}
                                    >
                                      {isSending && <Clock className="h-2.5 w-2.5 animate-pulse" />}
                                      <span>
                                        {isSending
                                          ? "পাঠানো হচ্ছে..."
                                          : formatBubbleTimeBn(m.created_at)}
                                      </span>
                                    </div>
                                  )}
                                </div>

                                {/* Failed optimistic retry bar */}
                                {isFailed && (
                                  <div className="mt-1 flex items-center gap-2 text-[11px] text-rose-600 dark:text-rose-400">
                                    <span className="inline-flex items-center gap-1">
                                      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                                      {m.optimisticError || "পাঠানো যায়নি"}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => void handleRetryMessage(m)}
                                      className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 font-semibold text-rose-800 hover:bg-rose-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:bg-rose-950/60 dark:text-rose-200 dark:hover:bg-rose-900/60"
                                    >
                                      <RotateCcw className="h-3 w-3" />
                                      আবার চেষ্টা করুন
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleDismissFailedMessage(
                                          m.conversation_id,
                                          m.client_message_id,
                                        )
                                      }
                                      aria-label="ব্যর্থ বার্তা সরান"
                                      className="rounded-full p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                                    >
                                      <X className="h-3 w-3" />
                                    </button>
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <div ref={messagesEndRef} className="h-1" />
                </div>

                {/* Floating "New Messages" Jump Button when scrolled up */}
                {newIncomingCount > 0 && (
                  <button
                    type="button"
                    onClick={() => scrollToBottom("smooth")}
                    aria-label="নতুন বার্তায় যান"
                    className={`absolute bottom-3 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold shadow-lg transition hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${theme.primaryButtonClass}`}
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                    <span>
                      {toBanglaNumber(newIncomingCount)}টি নতুন বার্তা
                    </span>
                  </button>
                )}
              </div>

              {/* Composer (pinned above mobile keyboard with safe-area padding) */}
              <form
                onSubmit={handleSendMessage}
                className="shrink-0 border-t border-slate-200 bg-white px-3 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] dark:border-slate-800 dark:bg-slate-900 sm:px-4"
              >
                <div className="mx-auto flex max-w-3xl items-end gap-2">
                  <textarea
                    ref={textareaRef}
                    rows={1}
                    value={composerText}
                    onChange={(e) => {
                      setComposerText(e.target.value);
                      resizeTextarea(e.currentTarget);
                    }}
                    onKeyDown={(e) => {
                      if (uiPrefs.enterToSend && e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendMessage();
                      }
                    }}
                    placeholder={
                      uiPrefs.enterToSend
                        ? "বার্তা লিখুন... (Enter পাঠান, Shift+Enter নতুন লাইন)"
                        : "বার্তা লিখুন..."
                    }
                    aria-label="বার্তা লিখুন"
                    disabled={migrationPending || messagingBlocked}
                    maxLength={2000}
                    className={`max-h-32 min-h-[42px] flex-1 resize-none overflow-y-auto rounded-2xl border border-slate-200 bg-slate-100/80 px-4 py-2.5 text-slate-900 placeholder:text-slate-400 transition focus:border-emerald-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500 ${msgFontClass}`}
                  />
                  <button
                    type="submit"
                    disabled={!composerText.trim() || migrationPending || messagingBlocked}
                    aria-label="বার্তা পাঠান"
                    title="বার্তা পাঠান"
                    className={`inline-flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full shadow-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:cursor-not-allowed disabled:opacity-40 sm:w-auto sm:gap-1.5 sm:px-4 ${theme.primaryButtonClass}`}
                  >
                    <Send className="h-4 w-4" />
                    <span className="hidden text-sm font-semibold sm:inline">পাঠান</span>
                  </button>
                </div>
              </form>
            </>
          )}
        </section>
      </div>

      {/* New Conversation Modal (class-scoped picker rules preserved) */}
      {newModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-conversation-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 dark:border-slate-800">
              <h3
                id="new-conversation-title"
                className="flex items-center gap-2 text-base font-bold text-slate-900 dark:text-slate-100"
              >
                <MessageSquare className={`h-5 w-5 ${theme.iconAccentClass}`} />
                নতুন কথোপকথন শুরু করুন
              </h3>
              <button
                type="button"
                onClick={() => setNewModalOpen(false)}
                aria-label="বন্ধ করুন"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateConversation} className="mt-4 space-y-4">
              {createError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
                  {createError}
                </div>
              )}

              {/* Step 1: Select Student */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  ১. শিক্ষার্থী নির্বাচন করুন
                </label>
                {initialStudents.length > 8 && (
                  <input
                    type="text"
                    value={studentSearch}
                    onChange={(e) => setStudentSearch(e.target.value)}
                    placeholder="শিক্ষার্থীর নাম বা রোল লিখুন..."
                    aria-label="শিক্ষার্থী খুঁজুন"
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  />
                )}
                <select
                  value={selectedStudentId}
                  onChange={(e) => {
                    setSelectedStudentId(e.target.value);
                    setCreateError(null);
                  }}
                  required
                  aria-label="শিক্ষার্থী নির্বাচন করুন"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  <option value="">-- শিক্ষার্থী বাছাই করুন --</option>
                  {filteredStudents.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                      {s.class_name ? ` (${s.class_name})` : ""}
                      {s.roll_number ? ` — রোল ${toBanglaNumber(s.roll_number)}` : ""}
                    </option>
                  ))}
                </select>
                {initialStudents.length === 0 && (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    আপনার আওতাধীন কোনো শিক্ষার্থী পাওয়া যায়নি।
                  </p>
                )}
              </div>

              {/* Step 2: Thread Type */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  ২. কথোপকথনের ধরন
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {canStartTeacherThread && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewConvType("GUARDIAN_TEACHER");
                        setCreateError(null);
                      }}
                      className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                        newConvType === "GUARDIAN_TEACHER"
                          ? "border-emerald-600 bg-emerald-50 text-emerald-800 dark:border-emerald-500 dark:bg-emerald-950/50 dark:text-emerald-200"
                          : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                      }`}
                    >
                      <GraduationCap className="h-4 w-4" />
                      শিক্ষক থ্রেড
                    </button>
                  )}
                  {canStartOfficeThread && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewConvType("GUARDIAN_OFFICE");
                        setCreateError(null);
                      }}
                      className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                        newConvType === "GUARDIAN_OFFICE"
                          ? "border-emerald-600 bg-emerald-50 text-emerald-800 dark:border-emerald-500 dark:bg-emerald-950/50 dark:text-emerald-200"
                          : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                      }`}
                    >
                      <Building2 className="h-4 w-4" />
                      অফিস থ্রেড
                    </button>
                  )}
                </div>
              </div>

              {/* Step 3: Eligible Class-Scoped Teacher Picker */}
              {newConvType === "GUARDIAN_TEACHER" && actorKind !== "teacher" && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    ৩. নির্ধারিত শিক্ষক বাছাই করুন
                  </label>
                  {!selectedStudentId ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      প্রথমে শিক্ষার্থী নির্বাচন করলে তার জামাতের নির্ধারিত শিক্ষকদের তালিকা দেখাবে।
                    </p>
                  ) : teachersLoading ? (
                    <div className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-500 dark:border-slate-700">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600" />
                      শিক্ষক তালিকা লোড হচ্ছে...
                    </div>
                  ) : teachersError ? (
                    <p className="text-xs text-rose-600 dark:text-rose-400">{teachersError}</p>
                  ) : eligibleTeachers.length === 0 ? (
                    <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                      এই শিক্ষার্থীর জামাতে অনুমোদিত ও সক্রিয় ইউজার অ্যাকাউন্টসহ কোনো শিক্ষক পাওয়া যায়নি। চাইলে অফিস থ্রেড শুরু করতে পারেন।
                    </p>
                  ) : (
                    <select
                      value={selectedTeacherUserId}
                      onChange={(e) => {
                        setSelectedTeacherUserId(e.target.value);
                        setCreateError(null);
                      }}
                      required
                      aria-label="নির্ধারিত শিক্ষক বাছাই করুন"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                    >
                      <option value="">-- শিক্ষক বাছাই করুন --</option>
                      {eligibleTeachers.map((t) => (
                        <option key={t.user_id} value={t.user_id}>
                          {t.name} ({t.role_label})
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}

              {newConvType === "GUARDIAN_TEACHER" && actorKind === "teacher" && (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
                  <User className="h-4 w-4 shrink-0" />
                  <span>আপনার নিজের অ্যাকাউন্ট থেকে শিক্ষার্থীর অভিভাবকের সাথে কথোপকথন শুরু হবে।</span>
                </div>
              )}

              {/* Optional Subject */}
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  বিষয় (ঐচ্ছিক)
                </label>
                <input
                  type="text"
                  value={newSubject}
                  onChange={(e) => setNewSubject(e.target.value)}
                  maxLength={200}
                  placeholder="যেমন: হিফজ অগ্রগতি বা উপস্থিতি সংক্রান্ত"
                  aria-label="কথোপকথনের বিষয়"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setNewModalOpen(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  বাতিল
                </button>
                <button
                  type="submit"
                  disabled={
                    creatingConv ||
                    !selectedStudentId ||
                    (newConvType === "GUARDIAN_TEACHER" &&
                      actorKind !== "teacher" &&
                      !selectedTeacherUserId)
                  }
                  className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50 ${theme.primaryButtonClass}`}
                >
                  {creatingConv && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  কথোপকথন খুলুন
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Per-User Display Settings Drawer */}
      <MessagingUiSettingsDrawer
        open={uiDrawerOpen}
        onClose={() => setUiDrawerOpen(false)}
        prefs={uiPrefs}
        onApply={(next) => setUiPrefs(next)}
      />

      {/* Admin Access Control Drawer */}
      {canManageAccessControl && (
        <MessagingAccessControlDrawer
          open={accessDrawerOpen}
          onClose={() => setAccessDrawerOpen(false)}
          onSaved={(nextConfig) => {
            setAccessControl(nextConfig);
            void refreshConversations(true);
          }}
        />
      )}
    </div>
  );
}
