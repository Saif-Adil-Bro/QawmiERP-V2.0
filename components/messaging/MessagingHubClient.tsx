"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  GraduationCap,
  Loader2,
  MessageSquare,
  Palette,
  Plus,
  RefreshCw,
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

function formatMessageTimeBn(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  try {
    const d = new Date(ms);
    const now = new Date();
    const sameDay =
      d.toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }) ===
      now.toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
    if (sameDay) {
      return d.toLocaleTimeString("bn-BD", {
        timeZone: "Asia/Dhaka",
        hour: "2-digit",
        minute: "2-digit",
      });
    }
    return d.toLocaleDateString("bn-BD", {
      timeZone: "Asia/Dhaka",
      day: "numeric",
      month: "short",
    });
  } catch {
    return "";
  }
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
  const [msgNextCursor, setMsgNextCursor] = useState<string | null>(null);
  const [msgHasMore, setMsgHasMore] = useState<boolean>(false);
  const [threadLoading, setThreadLoading] = useState<boolean>(false);
  const [loadingOlderMsgs, setLoadingOlderMsgs] = useState<boolean>(false);
  const [threadError, setThreadError] = useState<string | null>(null);

  const [composerText, setComposerText] = useState<string>("");
  const [sending, setSending] = useState<boolean>(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const pendingClientMsgIdRef = useRef<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const prevUnreadRef = useRef<number>(initialTotalUnread);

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
  const bubblePadClass = uiPrefs.density === "compact" ? "px-3 py-1.5" : "px-3.5 py-2.5";
  const listRowPadClass = uiPrefs.density === "compact" ? "px-3.5 py-2" : "px-4 py-3";
  const threadGapClass = uiPrefs.density === "compact" ? "space-y-1.5" : "space-y-3";
  const mineBubbleRadius =
    uiPrefs.bubbleStyle === "minimal" ? "rounded-lg" : "rounded-2xl rounded-br-sm";
  const otherBubbleRadius =
    uiPrefs.bubbleStyle === "minimal" ? "rounded-lg" : "rounded-2xl rounded-bl-sm";

  const selectedConversation = useMemo(
    () => conversations.find((c) => c.id === selectedConvId) || null,
    [conversations, selectedConvId],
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

  const markRead = useCallback(async (conversationId: string, lastMessageId?: string | null) => {
    const res = await markConversationReadAction(conversationId, lastMessageId ?? undefined);
    if (res.success) {
      setConversations((prev) =>
        prev.map((c) =>
          c.id === conversationId ? { ...c, unread_count: res.unread_count ?? 0 } : c,
        ),
      );
      const summary = await getMessagingUnreadSummaryAction();
      if (summary.success) {
        setTotalUnread(summary.totalUnread);
        prevUnreadRef.current = summary.totalUnread;
      }
    }
  }, []);

  const refreshConversations = useCallback(
    async (silent = false) => {
      if (!silent) setListLoading(true);
      try {
        const [convRes, unreadRes] = await Promise.all([
          listMessagingConversationsAction({ limit: 30 }),
          getMessagingUnreadSummaryAction(),
        ]);
        if (convRes.migrationPending || convRes.code === "MIGRATION_PENDING") {
          setMigrationPending(true);
          setListError(null);
        } else if (!convRes.success) {
          setListError(convRes.error || "কথোপকথন তালিকা লোড করা যায়নি।");
        } else {
          setMigrationPending(false);
          setListError(null);
          setConversations(convRes.items);
          setConvNextCursor(convRes.nextCursor);
          setConvHasMore(convRes.hasMore);
          const nextUnread = unreadRes.success ? unreadRes.totalUnread : convRes.totalUnread;
          if (silent && uiPrefs.soundEnabled && nextUnread > prevUnreadRef.current) {
            playSubtleNotificationChime();
          }
          prevUnreadRef.current = nextUnread;
          setTotalUnread(nextUnread);
        }
      } catch {
        if (!silent) setListError("নেটওয়ার্ক সমস্যার কারণে কথোপকথন লোড করা যায়নি।");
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
        setMessages(chronological);
        setMsgNextCursor(res.nextCursor);
        setMsgHasMore(res.hasMore);
        setThreadError(null);

        const latestMsgId = chronological[chronological.length - 1]?.id || null;
        if (autoMarkRead) {
          await markRead(conversationId, latestMsgId);
        }
      } catch {
        if (!silent) setThreadError("বার্তা লোড করতে সমস্যা হয়েছে।");
      } finally {
        if (!silent) setThreadLoading(false);
      }
    },
    [markRead],
  );

  const handleSelectConversation = useCallback(
    (convId: string) => {
      setSelectedConvId(convId);
      setSendError(null);
      pendingClientMsgIdRef.current = null;
      void loadThread(convId, { silent: false, autoMarkRead: true });
    },
    [loadThread],
  );

  useEffect(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [selectedConvId, messages.length]);

  useEffect(() => {
    if (migrationPending) return;
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void refreshConversations(true);
      if (selectedConvId) {
        void loadThread(selectedConvId, { silent: true, autoMarkRead: true });
      }
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [migrationPending, selectedConvId, refreshConversations, loadThread]);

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
      }
    } finally {
      setLoadingOlderMsgs(false);
    }
  };

  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!selectedConvId || sending || messagingBlocked) return;
    const text = composerText.trim();
    if (!text) return;

    setSending(true);
    setSendError(null);

    if (!pendingClientMsgIdRef.current) {
      pendingClientMsgIdRef.current = generateClientMessageId();
    }
    const clientMessageId = pendingClientMsgIdRef.current;

    try {
      const res = await sendConversationMessageAction({
        conversationId: selectedConvId,
        body: text,
        clientMessageId,
      });
      if (res.code === "MIGRATION_PENDING") {
        setMigrationPending(true);
        setSendError(res.error || "মেসেজিং ডেটাবেজ মাইগ্রেশন এখনো সম্পন্ন হয়নি।");
        return;
      }
      if (!res.success || !res.message) {
        setSendError(res.error || "বার্তা পাঠানো যায়নি। আবার চেষ্টা করুন।");
        return;
      }

      const sentMsg = res.message;
      pendingClientMsgIdRef.current = null;
      setComposerText("");
      setMessages((prev) =>
        prev.some((m) => m.id === sentMsg.id) ? prev : [...prev, sentMsg],
      );
      setConversations((prev) =>
        prev
          .map((c) =>
            c.id === selectedConvId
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
      setSendError("নেটওয়ার্ক সমস্যার কারণে বার্তা পাঠানো যায়নি।");
    } finally {
      setSending(false);
    }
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
    portalVariant === "guardian"
      ? "উস্তাদ ও অফিস বার্তা"
      : portalVariant === "teacher"
        ? "অভিভাবক বার্তা"
        : "অভিভাবক বার্তা";

  const pageSubtitle =
    portalVariant === "guardian"
      ? "আপনার সন্তানের নির্ধারিত উস্তাদ ও মাদরাসা অফিসের সাথে সরাসরি যোগাযোগ করুন"
      : portalVariant === "teacher"
        ? "আপনার অনুমোদিত জামাতের শিক্ষার্থীদের অভিভাবকদের সাথে সরাসরি যোগাযোগ করুন"
        : "শিক্ষার্থীভিত্তিক অভিভাবক, শ্রেণি শিক্ষক ও মাদরাসা অফিসের সরাসরি দ্বিমুখী বার্তা আদান-প্রদান";

  return (
    <div className="space-y-4 p-4 md:p-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900 dark:text-slate-100">
            <MessageSquare className={`h-6 w-6 ${theme.iconAccentClass}`} />
            {pageTitle}
            {totalUnread > 0 && (
              <span
                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${theme.unreadBadgeClass}`}
              >
                {toBanglaNumber(totalUnread)} অপঠিত
              </span>
            )}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{pageSubtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void refreshConversations(false)}
            disabled={listLoading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <RefreshCw className={`h-4 w-4 ${listLoading ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">রিফ্রেশ</span>
          </button>

          <button
            type="button"
            onClick={() => setUiDrawerOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <Palette className={`h-4 w-4 ${theme.iconAccentClass}`} />
            ডিসপ্লে সেটিংস
          </button>

          {canManageAccessControl && (
            <button
              type="button"
              onClick={() => setAccessDrawerOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
            >
              <Shield className="h-4 w-4" />
              অ্যাক্সেস কন্ট্রোল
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
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold disabled:opacity-50 ${theme.primaryButtonClass}`}
            >
              <Plus className="h-4 w-4" />
              নতুন কথোপকথন
            </button>
          )}
        </div>
      </div>

      {/* Admin-blocked teacher notice */}
      {messagingBlocked && (
        <div className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
          <ShieldBan className="mt-0.5 h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400" />
          <div>
            <p className="font-semibold">অভিভাবক মেসেজিং অ্যাক্সেস বর্তমানে বন্ধ রয়েছে</p>
            <p className="mt-0.5 text-xs leading-relaxed">
              মাদরাসা প্রশাসন আপনার অ্যাকাউন্টের জন্য অভিভাবক মেসেজিং বন্ধ রেখেছে। প্রয়োজনে মুহতামিম বা অফিস প্রশাসনের সাথে যোগাযোগ করুন।
            </p>
          </div>
        </div>
      )}

      {/* Migration pending graceful banner */}
      {migrationPending && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
          <div>
            <p className="font-semibold">মেসেজিং ডেটাবেজ এখনো সক্রিয় করা হয়নি</p>
            <p className="mt-0.5 text-xs leading-relaxed">
              সরাসরি বার্তা আদান-প্রদান চালু করতে প্রশাসক কর্তৃক মেসেজিং ডেটাবেজ মাইগ্রেশন সম্পন্ন করা প্রয়োজন। মাইগ্রেশন সম্পন্ন হলে এই পাতাটি স্বয়ংক্রিয়ভাবে চালু হবে।
            </p>
          </div>
        </div>
      )}

      {/* List error banner */}
      {listError && !migrationPending && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
          <span>{listError}</span>
          <button
            type="button"
            onClick={() => void refreshConversations(false)}
            className="rounded-md bg-rose-100 px-2.5 py-1 text-xs font-semibold text-rose-900 hover:bg-rose-200 dark:bg-rose-900/50 dark:text-rose-200"
          >
            আবার চেষ্টা করুন
          </button>
        </div>
      )}

      {/* Main Split Messaging Layout */}
      <div className="grid h-[calc(100vh-15rem)] min-h-[520px] grid-cols-1 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:grid-cols-12">
        {/* LEFT PANE: Conversation List */}
        <aside
          className={`flex flex-col border-slate-200 dark:border-slate-800 lg:col-span-4 lg:border-r ${
            selectedConvId ? "hidden lg:flex" : "flex"
          }`}
        >
          <div className="border-b border-slate-200 p-3 dark:border-slate-800">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="শিক্ষার্থী, জামাত বা বার্তা খুঁজুন..."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-800 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="flex-1 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
            {listLoading && conversations.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 p-10 text-sm text-slate-500">
                <Loader2 className={`h-6 w-6 animate-spin ${theme.iconAccentClass}`} />
                <span>কথোপকথন লোড হচ্ছে...</span>
              </div>
            ) : filteredConversations.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 p-10 text-center text-sm text-slate-500 dark:text-slate-400">
                <MessageSquare className="h-9 w-9 text-slate-300 dark:text-slate-600" />
                <p className="font-medium text-slate-700 dark:text-slate-300">
                  কোনো কথোপকথন পাওয়া যায়নি
                </p>
                {canCreateAnyConversation && (
                  <p className="text-xs">
                    নতুন বার্তা পাঠাতে উপরের &ldquo;নতুন কথোপকথন&rdquo; বোতামে ক্লিক করুন।
                  </p>
                )}
              </div>
            ) : (
              <>
                {filteredConversations.map((conv) => {
                  const isActive = conv.id === selectedConvId;
                  const timeText = formatMessageTimeBn(conv.last_message_at || conv.created_at);
                  return (
                    <button
                      key={conv.id}
                      type="button"
                      onClick={() => handleSelectConversation(conv.id)}
                      className={`w-full text-left transition ${listRowPadClass} ${
                        isActive
                          ? theme.activeListClass
                          : "hover:bg-slate-50 dark:hover:bg-slate-800/60"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                              {conv.student_name}
                            </p>
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                conv.type === "GUARDIAN_OFFICE"
                                  ? "bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
                                  : "bg-teal-100 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                              }`}
                            >
                              {conv.type === "GUARDIAN_OFFICE" ? "অফিস" : "উস্তাদ"}
                            </span>
                          </div>
                          {conv.class_name && (
                            <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                              {conv.class_name}
                              {conv.student_roll ? ` · রোল ${toBanglaNumber(conv.student_roll)}` : ""}
                            </p>
                          )}
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          {uiPrefs.showTimestamps && timeText && (
                            <span className="text-[11px] text-slate-400 dark:text-slate-500">
                              {timeText}
                            </span>
                          )}
                          {conv.unread_count > 0 && (
                            <span
                              className={`inline-flex min-w-[1.25rem] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold ${theme.unreadBadgeClass}`}
                            >
                              {toBanglaNumber(conv.unread_count)}
                            </span>
                          )}
                        </div>
                      </div>
                      {uiPrefs.showPreview && (
                        <p className="mt-1 truncate text-xs text-slate-600 dark:text-slate-300">
                          {conv.last_message_preview ||
                            conv.subject ||
                            "কোনো বার্তা এখনো পাঠানো হয়নি"}
                        </p>
                      )}
                    </button>
                  );
                })}

                {convHasMore && (
                  <div className="p-3 text-center">
                    <button
                      type="button"
                      onClick={() => void handleLoadMoreConversations()}
                      disabled={loadingMoreConvs}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    >
                      {loadingMoreConvs && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      আরও কথোপকথন দেখুন
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </aside>

        {/* RIGHT PANE: Thread + Composer */}
        <section
          className={`flex flex-col lg:col-span-8 ${
            selectedConvId ? "flex" : "hidden lg:flex"
          }`}
        >
          {!selectedConversation ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-slate-500 dark:text-slate-400">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100 dark:bg-slate-800">
                <MessageSquare className={`h-7 w-7 ${theme.iconAccentClass}`} />
              </div>
              <h2 className="text-base font-semibold text-slate-800 dark:text-slate-200">
                একটি কথোপকথন নির্বাচন করুন
              </h2>
              <p className="max-w-sm text-xs leading-relaxed">
                বাম পাশের তালিকা থেকে কোনো কথোপকথন খুলুন অথবা নতুন কথোপকথন শুরু করে সরাসরি যোগাযোগ করুন।
              </p>
            </div>
          ) : (
            <>
              {/* Thread Header */}
              <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/70 px-4 py-3 dark:border-slate-800 dark:bg-slate-900/80">
                <div className="flex min-w-0 items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setSelectedConvId(null)}
                    aria-label="তালিকায় ফিরে যান"
                    className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white p-1.5 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 lg:hidden"
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="truncate text-sm font-bold text-slate-900 dark:text-slate-100">
                        {selectedConversation.student_name}
                      </h2>
                      <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                        {selectedConversation.type === "GUARDIAN_OFFICE"
                          ? "অভিভাবক ↔ অফিস"
                          : "অভিভাবক ↔ উস্তাদ"}
                      </span>
                    </div>
                    <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                      {[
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

                <button
                  type="button"
                  onClick={() =>
                    void loadThread(selectedConversation.id, { silent: false, autoMarkRead: true })
                  }
                  disabled={threadLoading}
                  className="rounded-lg border border-slate-200 bg-white p-2 text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                  title="বার্তা রিফ্রেশ করুন"
                >
                  <RefreshCw className={`h-4 w-4 ${threadLoading ? "animate-spin" : ""}`} />
                </button>
              </div>

              {/* Messages Area */}
              <div
                className={`flex-1 overflow-y-auto bg-slate-50/40 p-4 dark:bg-slate-950/30 ${threadGapClass}`}
              >
                {msgHasMore && (
                  <div className="text-center">
                    <button
                      type="button"
                      onClick={() => void handleLoadOlderMessages()}
                      disabled={loadingOlderMsgs}
                      className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    >
                      {loadingOlderMsgs && <Loader2 className="h-3 w-3 animate-spin" />}
                      পূর্বের বার্তা লোড করুন
                    </button>
                  </div>
                )}

                {threadLoading && messages.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-slate-500">
                    <Loader2 className={`h-6 w-6 animate-spin ${theme.iconAccentClass}`} />
                    <span>বার্তা লোড হচ্ছে...</span>
                  </div>
                ) : threadError ? (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-center text-sm text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
                    {threadError}
                  </div>
                ) : messages.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-slate-500 dark:text-slate-400">
                    <MessageSquare className="h-8 w-8 text-slate-300 dark:text-slate-600" />
                    <p>এই কথোপকথনে এখনো কোনো বার্তা নেই। নিচের বক্স থেকে প্রথম বার্তা পাঠান।</p>
                  </div>
                ) : (
                  messages.map((m) => {
                    const isMine = m.sender_id === currentUserId;
                    return (
                      <div
                        key={m.id}
                        className={`flex flex-col ${isMine ? "items-end" : "items-start"}`}
                      >
                        <div
                          className={`max-w-[82%] shadow-xs ${bubblePadClass} ${msgFontClass} ${
                            isMine
                              ? `${mineBubbleRadius} ${theme.mineBubbleClass}`
                              : `${otherBubbleRadius} border border-slate-200 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100`
                          }`}
                        >
                          {!isMine && (
                            <p className={`mb-1 text-[11px] font-semibold ${theme.senderNameClass}`}>
                              {m.sender_name}
                            </p>
                          )}
                          {m.deleted_at ? (
                            <p className="italic opacity-75">এই বার্তাটি মুছে ফেলা হয়েছে।</p>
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
                          {uiPrefs.showTimestamps && (
                            <p
                              className={`mt-1 text-right text-[10px] ${
                                isMine ? theme.mineTimeClass : "text-slate-400 dark:text-slate-500"
                              }`}
                            >
                              {formatMessageTimeBn(m.created_at)}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Composer */}
              <form
                onSubmit={handleSendMessage}
                className="border-t border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900"
              >
                {sendError && (
                  <p className="mb-2 text-xs text-rose-600 dark:text-rose-400">{sendError}</p>
                )}
                <div className="flex items-end gap-2">
                  <textarea
                    rows={2}
                    value={composerText}
                    onChange={(e) => {
                      setComposerText(e.target.value);
                      pendingClientMsgIdRef.current = null;
                    }}
                    onKeyDown={(e) => {
                      if (uiPrefs.enterToSend && e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendMessage();
                      }
                    }}
                    placeholder={
                      uiPrefs.enterToSend
                        ? "আপনার বার্তা লিখুন... (পাঠাতে Enter চাপুন)"
                        : "আপনার বার্তা লিখুন..."
                    }
                    disabled={sending || migrationPending || messagingBlocked}
                    maxLength={2000}
                    className={`flex-1 resize-none rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-slate-900 focus:border-emerald-500 focus:bg-white focus:outline-none disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 ${msgFontClass}`}
                  />
                  <button
                    type="submit"
                    disabled={
                      sending || !composerText.trim() || migrationPending || messagingBlocked
                    }
                    className={`inline-flex h-10 items-center gap-1.5 rounded-xl px-4 text-sm font-medium disabled:opacity-50 ${theme.primaryButtonClass}`}
                  >
                    {sending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Send className="h-4 w-4" />
                    )}
                    <span className="hidden sm:inline">পাঠান</span>
                  </button>
                </div>
              </form>
            </>
          )}
        </section>
      </div>

      {/* New Conversation Modal */}
      {newModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3 dark:border-slate-800">
              <h3 className="flex items-center gap-2 text-base font-bold text-slate-900 dark:text-slate-100">
                <MessageSquare className={`h-5 w-5 ${theme.iconAccentClass}`} />
                নতুন কথোপকথন শুরু করুন
              </h3>
              <button
                type="button"
                onClick={() => setNewModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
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
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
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
                      className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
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
                      className={`flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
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
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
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
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setNewModalOpen(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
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
                  className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50 ${theme.primaryButtonClass}`}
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
