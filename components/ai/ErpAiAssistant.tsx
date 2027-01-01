"use client";

import React, { useState, useRef, useEffect, useMemo, useCallback } from "react";
import StepUpVerificationModal from "@/components/security/StepUpVerificationModal";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { usePathname, useRouter } from "next/navigation";
import {
  Bot,
  X,
  Send,
  Sparkles,
  ArrowUpRight,
  CheckCircle2,
  XCircle,
  Loader2,
  ShieldAlert,
  Mic,
  Square,
  Volume2,
  VolumeX,
  AlertTriangle,
  History,
  Plus,
  Compass,
} from "lucide-react";
import {
  buildPageAwareGreeting,
  normalizeRoutePath,
  resolvePageHelp,
} from "@/lib/ai/page-help";
import {
  AI_HISTORY_SYNC_EVENT,
  type AiChatConversation,
  type StoredActionState,
  deriveConversationTitle,
  formatChatClientErrorBn,
  generateConversationId,
  readLocalConversations,
  readSessionActiveConversationId,
  resolveInitialSessionConversation,
  sanitizeActionStates,
  sanitizeStoredMessages,
  writeActiveConversationId,
  writeSessionActiveConversationId,
} from "@/lib/ai/chat-history";
import {
  loadAiConversations,
  saveAiConversation,
} from "@/lib/ai/chat-history-client";
import {
  hasStreamingAnswerText,
  resolveAssistantStatus,
} from "@/lib/ai/assistant-status";

export const AI_ASSISTANT_DISCLAIMER_BN =
  "AI ভুল করতে পারে — গুরুত্বপূর্ণ তথ্য যাচাই করে নিন।";

const ACTION_LABELS_BN: Record<string, string> = {
  create_expense: "খরচ এন্ট্রি",
  add_expense: "খরচ এন্ট্রি",
  collect_fee: "ফি আদায়",
  create_student_fee: "বকেয়া ফি তৈরি",
  send_due_fee_reminders: "বকেয়া তাগাদা",
  send_absent_guardian_notices: "অনুপস্থিতি নোটিশ",
  trigger_risk_recalculation: "ঝুঁকি গণনা",
  trigger_anomaly_scan: "অসঙ্গতি স্ক্যান",
  submit_approval_decision: "অনুমোদন সিদ্ধান্ত",
  create_notice: "নোটিশ প্রকাশ",
  mark_attendance: "হাজিরা মার্ক",
  create_student: "নতুন ভর্তি",
  enter_exam_mark: "নম্বর এন্ট্রি",
  create_question: "প্রশ্ন সংরক্ষণ",
};

const PAYLOAD_KEY_LABELS_BN: Record<string, string> = {
  category: "খাত",
  amount: "পরিমাণ (৳)",
  description: "বিবরণ",
  expenseDate: "তারিখ",
  date: "তারিখ",
  className: "জামাত",
  feeTypeName: "ফি-র ধরন",
  billingPeriod: "বিলিং মাস",
  paymentMethod: "মাধ্যম",
  studentName: "শিক্ষার্থী",
  attendanceStatus: "অবস্থা",
  noticeTitle: "শিরোনাম",
  decision: "সিদ্ধান্ত",
  notes: "মন্তব্য",
  lookbackDays: "সময়সীমা (দিন)",
};

export interface ErpAiAssistantProps {
  mode?: "floating" | "embedded";
  initialConversation?: AiChatConversation | null;
  conversationLoadVersion?: number;
  onConversationSaved?: (conv: AiChatConversation) => void;
  onOpenHistory?: () => void;
}

export function ErpAiAssistant({
  mode = "floating",
  initialConversation,
  conversationLoadVersion = 0,
  onConversationSaved,
  onOpenHistory,
}: ErpAiAssistantProps = {}) {
  const isEmbedded = mode === "embedded";
  const pathname = usePathname();
  const router = useRouter();

  const normalizedPath = normalizeRoutePath(pathname) || "/dashboard";
  const pageHelp = useMemo(
    () => resolvePageHelp(normalizedPath),
    [normalizedPath]
  );
  const pageGreeting = useMemo(
    () => buildPageAwareGreeting(normalizedPath),
    [normalizedPath]
  );
  const pageSuggestions = pageHelp.entry.commonTasks.slice(0, 4);

  const [isOpen, setIsOpen] = useState(isEmbedded);
  const [showPageOpenBanner, setShowPageOpenBanner] = useState(false);
  const [input, setInput] = useState("");
  const [isListening, setIsListening] = useState(false);
  const [voiceAutoSend, setVoiceAutoSend] = useState(true);
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [actionStates, setActionStates] = useState<
    Record<string, StoredActionState>
  >({});
  // Only the pending confirmation is kept in memory; never persist an OTP or token in chat.
  const [verification, setVerification] = useState<{
    id: string;
    type: string;
    payload: any;
    scope: string;
  } | null>(null);
  const [hydrated, setHydrated] = useState(false);

  const activeConvIdRef = useRef<string>(generateConversationId());
  const activeConvCreatedAtRef = useRef<string>(new Date().toISOString());
  const activeConvTitleRef = useRef<string>("");
  const lastSavedSignatureRef = useRef<string>("");
  const currentPathRef = useRef<string>(normalizedPath);
  currentPathRef.current = normalizedPath;

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const navigatedIdsRef = useRef<Set<string>>(new Set());
  const recognitionRef = useRef<any>(null);
  const baseInputRef = useRef<string>("");
  const latestTranscriptRef = useRef<string>("");
  const voiceAutoSendRef = useRef<boolean>(true);
  const isLoadingRef = useRef<boolean>(false);
  const lastAutoSpokenIdRef = useRef<string | null>(null);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/ai/chat",
        body: () => ({ currentPath: currentPathRef.current }),
      }),
    []
  );

  const { messages, sendMessage, setMessages, status, error } = useChat({
    transport,
  });

  const isLoading = status === "submitted" || status === "streaming";
  voiceAutoSendRef.current = voiceAutoSend;
  isLoadingRef.current = isLoading;

  const [elapsedMs, setElapsedMs] = useState(0);
  const [respondingElapsedMs, setRespondingElapsedMs] = useState(0);
  const requestStartedAtRef = useRef<number | null>(null);
  const respondingStartedAtRef = useRef<number | null>(null);

  const latestMessage = messages.length > 0 ? messages[messages.length - 1] : null;
  const latestAssistantParts =
    latestMessage?.role === "assistant" ? (latestMessage.parts as readonly any[]) : null;
  const isStreamingAnswerText =
    isLoading && !error && hasStreamingAnswerText(latestAssistantParts);
  const isStreamingAnswerTextRef = useRef(false);
  isStreamingAnswerTextRef.current = isStreamingAnswerText;

  // Keep responding timer strictly aligned with active answer-text streaming
  useEffect(() => {
    if (!isLoading || error) {
      requestStartedAtRef.current = null;
      respondingStartedAtRef.current = null;
      setElapsedMs(0);
      setRespondingElapsedMs(0);
      return;
    }

    if (requestStartedAtRef.current === null) {
      requestStartedAtRef.current = Date.now();
    }

    const timer = window.setInterval(() => {
      const now = Date.now();
      if (requestStartedAtRef.current !== null) {
        setElapsedMs(now - requestStartedAtRef.current);
      }
      if (isStreamingAnswerTextRef.current) {
        if (respondingStartedAtRef.current === null) {
          respondingStartedAtRef.current = now;
          setRespondingElapsedMs(0);
        } else {
          setRespondingElapsedMs(now - respondingStartedAtRef.current);
        }
      } else if (respondingStartedAtRef.current !== null) {
        respondingStartedAtRef.current = null;
        setRespondingElapsedMs(0);
      }
    }, 250);

    return () => {
      window.clearInterval(timer);
    };
  }, [isLoading, error]);

  useEffect(() => {
    if (!isLoading || error) return;
    if (isStreamingAnswerText && respondingStartedAtRef.current === null) {
      respondingStartedAtRef.current = Date.now();
      setRespondingElapsedMs(0);
    } else if (!isStreamingAnswerText && respondingStartedAtRef.current !== null) {
      respondingStartedAtRef.current = null;
      setRespondingElapsedMs(0);
    }
  }, [isLoading, error, isStreamingAnswerText]);

  const assistantStatus = useMemo(
    () =>
      resolveAssistantStatus({
        chatStatus: status,
        hasError: Boolean(error),
        latestAssistantParts,
        elapsedMs,
        respondingElapsedMs,
      }),
    [status, error, latestAssistantParts, elapsedMs, respondingElapsedMs]
  );

  const markHistoricalNavigations = useCallback((msgs: any[]) => {
    for (const m of msgs) {
      for (const part of (m?.parts || []) as any[]) {
        if (
          part?.type?.startsWith("tool-") &&
          part?.state === "output-available" &&
          part?.output?.type === "navigate" &&
          part?.output?.path
        ) {
          const key = part.toolCallId || `${m.id}-${part.output.path}`;
          navigatedIdsRef.current.add(key);
        }
      }
    }
  }, []);

  const applyConversation = useCallback(
    (conv: AiChatConversation | null) => {
      if (!conv) {
        activeConvIdRef.current = generateConversationId();
        activeConvCreatedAtRef.current = new Date().toISOString();
        activeConvTitleRef.current = "";
        lastSavedSignatureRef.current = "";
        setMessages([]);
        setActionStates({});
        writeActiveConversationId(null);
        writeSessionActiveConversationId(null);
        return;
      }

      const safeMsgs = sanitizeStoredMessages(conv.messages);
      const safeActions = sanitizeActionStates(conv.actionStates);
      markHistoricalNavigations(safeMsgs);
      activeConvIdRef.current = conv.id;
      activeConvCreatedAtRef.current = conv.createdAt;
      activeConvTitleRef.current = conv.title;
      lastSavedSignatureRef.current = JSON.stringify({
        id: conv.id,
        count: safeMsgs.length,
        lastId: safeMsgs[safeMsgs.length - 1]?.id || "",
        actions: safeActions,
      });
      setMessages(safeMsgs);
      setActionStates(safeActions);
      writeActiveConversationId(conv.id);
      writeSessionActiveConversationId(conv.id);
    },
    [markHistoricalNavigations, setMessages]
  );

  // Hydrate initial conversation on mount:
  // - New browser session / login change auto-opens a clean empty chat while keeping prior chats in History (Spec §5).
  // - Same session resumes the active thread across page navigations until "নতুন চ্যাট" or session end.
  useEffect(() => {
    let cancelled = false;
    async function hydrate() {
      try {
        if (isEmbedded && initialConversation !== undefined) {
          applyConversation(initialConversation);
          if (!cancelled) setHydrated(true);
          return;
        }

        const sessionActiveId = readSessionActiveConversationId();
        const local = readLocalConversations();
        const localActive = resolveInitialSessionConversation({
          sessionActiveId,
          conversations: local,
        });
        if (!cancelled) {
          applyConversation(localActive);
        }

        // Sync own-user history from server & reconcile owner identity
        const { conversations, ownerChanged } = await loadAiConversations();
        if (cancelled) return;
        if (ownerChanged) {
          applyConversation(null);
          return;
        }
        const serverMatch = resolveInitialSessionConversation({
          sessionActiveId,
          conversations,
          ownerChanged,
        });
        if (serverMatch && !localActive) {
          applyConversation(serverMatch);
        }
      } catch {
        // Ignore hydration errors
      } finally {
        if (!cancelled) setHydrated(true);
      }
    }

    void hydrate();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Respond when embedded page selects a conversation from History tab or clicks New Chat
  useEffect(() => {
    if (!isEmbedded || conversationLoadVersion === 0) return;
    applyConversation(initialConversation ?? null);
  }, [isEmbedded, initialConversation, conversationLoadVersion, applyConversation]);

  // Keep panel in sync if the active conversation was deleted on the History page or owner changed
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleSync = () => {
      const currentId = activeConvIdRef.current;
      const local = readLocalConversations();
      const stillExists = local.some((c) => c.id === currentId);
      if (
        !stillExists &&
        lastSavedSignatureRef.current !== "" &&
        messages.length > 0 &&
        !isLoadingRef.current
      ) {
        applyConversation(null);
      }
    };
    window.addEventListener(AI_HISTORY_SYNC_EVENT, handleSync);
    return () => window.removeEventListener(AI_HISTORY_SYNC_EVENT, handleSync);
  }, [applyConversation, messages.length]);

  // Persist conversation cleanly after streaming finishes or action states change
  useEffect(() => {
    if (!hydrated || isLoading || messages.length === 0) return;

    const safeMsgs = sanitizeStoredMessages(messages);
    if (safeMsgs.length === 0) return;

    const safeActions = sanitizeActionStates(actionStates);
    const sig = JSON.stringify({
      id: activeConvIdRef.current,
      count: safeMsgs.length,
      lastId: safeMsgs[safeMsgs.length - 1]?.id || "",
      lastLen: JSON.stringify(safeMsgs[safeMsgs.length - 1]?.parts || []).length,
      actions: safeActions,
    });
    if (sig === lastSavedSignatureRef.current) return;
    lastSavedSignatureRef.current = sig;

    const nowIso = new Date().toISOString();
    const derivedTitle =
      activeConvTitleRef.current ||
      deriveConversationTitle(safeMsgs, pageHelp.entry.titleBn);
    activeConvTitleRef.current = derivedTitle;

    const conv: AiChatConversation = {
      id: activeConvIdRef.current,
      title: derivedTitle,
      pagePath: currentPathRef.current,
      messages: safeMsgs,
      actionStates: safeActions,
      messageCount: safeMsgs.length,
      createdAt: activeConvCreatedAtRef.current,
      updatedAt: nowIso,
    };

    void saveAiConversation(conv).then((saved) => {
      onConversationSaved?.(saved);
    });
  }, [messages, actionStates, hydrated, isLoading, pageHelp.entry.titleBn, onConversationSaved]);

  useEffect(() => {
    if (isOpen || isEmbedded) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, isOpen, isEmbedded, isLoading]);

  // Auto-navigate when AI agent invokes navigateToPage
  useEffect(() => {
    for (const msg of messages) {
      for (const part of (msg.parts || []) as any[]) {
        if (
          part.type?.startsWith("tool-") &&
          part.state === "output-available" &&
          part.output?.type === "navigate" &&
          part.output?.path
        ) {
          const key = part.toolCallId || `${msg.id}-${part.output.path}`;
          if (!navigatedIdsRef.current.has(key)) {
            navigatedIdsRef.current.add(key);
            router.push(part.output.path);
          }
        }
      }
    }
  }, [messages, router]);

  const stopSpeech = () => {
    try {
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    } catch {}
    setSpeakingMsgId(null);
  };

  const speakBangla = (text: string, msgId: string) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const cleanText = text.trim();
    if (!cleanText) return;

    if (speakingMsgId === msgId) {
      stopSpeech();
      return;
    }

    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(cleanText);
      utterance.lang = "bn-BD";
      const voices = window.speechSynthesis.getVoices();
      const bnVoice =
        voices.find((v) => v.lang.toLowerCase() === "bn-bd") ||
        voices.find((v) => v.lang.toLowerCase().startsWith("bn"));
      if (bnVoice) {
        utterance.voice = bnVoice;
      }
      utterance.onend = () => setSpeakingMsgId(null);
      utterance.onerror = () => setSpeakingMsgId(null);
      setSpeakingMsgId(msgId);
      window.speechSynthesis.speak(utterance);
    } catch {
      setSpeakingMsgId(null);
    }
  };

  // Auto-speak assistant response when streaming finishes if TTS is enabled
  useEffect(() => {
    if (!ttsEnabled || isLoading || messages.length === 0) return;
    const last = messages[messages.length - 1];
    if (last.role !== "assistant" || lastAutoSpokenIdRef.current === last.id) {
      return;
    }
    const text = (last.parts || [])
      .filter((p: any) => p.type === "text" && p.text)
      .map((p: any) => p.text)
      .join(" ")
      .trim();
    if (text) {
      lastAutoSpokenIdRef.current = last.id;
      speakBangla(text, last.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, isLoading, ttsEnabled]);

  const stopVoice = () => {
    try {
      recognitionRef.current?.stop();
    } catch {}
    setIsListening(false);
  };

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {}
      stopSpeech();
    };
  }, []);

  const handleOpenFloating = () => {
    setIsOpen(true);
    // Show page-aware greeting banner on panel open (not per message)
    setShowPageOpenBanner(true);
  };

  const handleStartNewChat = () => {
    stopSpeech();
    setShowPageOpenBanner(false);
    applyConversation(null);
  };

  const handleOpenHistory = () => {
    stopSpeech();
    if (onOpenHistory) {
      onOpenHistory();
      return;
    }
    setIsOpen(false);
    router.push("/dashboard/ai-assistant?tab=history");
  };

  const toggleVoiceInput = () => {
    setVoiceError(null);
    if (isListening) {
      stopVoice();
      return;
    }

    const SpeechRecognition =
      typeof window !== "undefined"
        ? (window as any).SpeechRecognition ||
          (window as any).webkitSpeechRecognition
        : null;

    if (!SpeechRecognition) {
      setVoiceError(
        "আপনার ব্রাউজার ভয়েস ইনপুট সাপোর্ট করে না (Chrome ব্যবহার করুন)।"
      );
      return;
    }

    try {
      const recognition = new SpeechRecognition();
      recognition.lang = "bn-BD";
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      baseInputRef.current = input.trim() ? `${input.trim()} ` : "";
      latestTranscriptRef.current = "";

      recognition.onresult = (event: any) => {
        const result = event.results?.[0];
        const transcript = result?.[0]?.transcript || "";
        const combined = `${baseInputRef.current}${transcript}`.trimStart();
        latestTranscriptRef.current = combined;
        setInput(combined);
      };

      recognition.onerror = (event: any) => {
        if (event?.error === "not-allowed") {
          setVoiceError("মাইক্রোফোন ব্যবহারের অনুমতি দিন।");
        } else if (event?.error !== "aborted") {
          setVoiceError("ভয়েস বুঝতে সমস্যা হয়েছে, আবার চেষ্টা করুন।");
        }
        setIsListening(false);
      };

      recognition.onend = () => {
        setIsListening(false);
        const finalText = latestTranscriptRef.current.trim();
        if (
          voiceAutoSendRef.current &&
          finalText &&
          !isLoadingRef.current
        ) {
          latestTranscriptRef.current = "";
          setInput("");
          setShowPageOpenBanner(false);
          void sendMessage(
            { text: finalText },
            { body: { currentPath: currentPathRef.current } }
          );
        }
      };

      recognitionRef.current = recognition;
      recognition.start();
      setIsListening(true);
    } catch {
      setVoiceError("ভয়েস চালু করা যায়নি।");
      setIsListening(false);
    }
  };

  const handleSend = async (text?: string) => {
    if (isListening) stopVoice();
    const content = (text ?? input).trim();
    if (!content || isLoading) return;
    if (!text) setInput("");
    setShowPageOpenBanner(false);
    await sendMessage(
      { text: content },
      { body: { currentPath: currentPathRef.current } }
    );
  };

  const handleConfirmAction = async (
    actionId: string,
    actionType: string,
    payload: any,
    token?: string
  ) => {
    setActionStates((prev) => ({ ...prev, [actionId]: { status: "loading" } }));
    try {
      const res = await fetch("/api/ai/confirm", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { "x-step-up-token": token } : {}),
        },
        body: JSON.stringify({
          actionType,
          payload:
            actionType === "collect_fee"
              ? { ...payload, idempotency_key: `ai:${actionId}` }
              : payload,
        }),
      });
      const data = await res.json();
      if (
        !token &&
        res.status === 403 &&
        data.code === "STEP_UP_REQUIRED" &&
        data.actionScope
      ) {
        setVerification({
          id: actionId,
          type: actionType,
          payload,
          scope: data.actionScope,
        });
        return;
      }
      if (!res.ok) {
        setActionStates((prev) => ({
          ...prev,
          [actionId]: {
            status: "error",
            message: data?.error || "ব্যর্থ হয়েছে।",
          },
        }));
        return;
      }
      setActionStates((prev) => ({
        ...prev,
        [actionId]: data.pendingApproval
          ? {
              status: "submitted",
              message:
                data.message || "আবেদন জমা হয়েছে; ভাউচার এখনো পোস্ট হয়নি।",
            }
          : {
              status:
                data.executionResult?.executed === false
                  ? "error"
                  : "confirmed",
              message: data?.message || "সফলভাবে সম্পন্ন হয়েছে!",
            },
      }));
    } catch {
      setActionStates((prev) => ({
        ...prev,
        [actionId]: { status: "error", message: "নেটওয়ার্ক সমস্যা হয়েছে।" },
      }));
    }
  };

  const handleCancelAction = (actionId: string) => {
    setActionStates((prev) => ({
      ...prev,
      [actionId]: { status: "cancelled", message: "কাজটি বাতিল করা হয়েছে।" },
    }));
  };

  // Avoid duplicate floating UI when already on the dedicated AI Assistant page
  if (!isEmbedded && normalizedPath === "/dashboard/ai-assistant") {
    return null;
  }

  const chatSurface = (
    <div
      className={
        isEmbedded
          ? "w-full h-[calc(100dvh-220px)] min-h-[520px] max-h-[780px] bg-white dark:bg-slate-900 rounded-3xl shadow-sm border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden"
          : "fixed bottom-20 right-3 left-3 sm:left-auto sm:right-6 lg:bottom-6 z-50 sm:w-[420px] h-[74dvh] max-h-[620px] bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-700/80 flex flex-col overflow-hidden animate-in fade-in slide-in-from-bottom-4 duration-200 print:hidden"
      }
    >
      {/* Header */}
      <div className="px-4 py-3 bg-gradient-to-r from-emerald-900 via-emerald-800 to-teal-900 text-white flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-2xl bg-white/15 border border-white/20 flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4 text-amber-300" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-extrabold leading-tight truncate">
              QawmiERP এআই সহায়ক
            </h3>
            <p className="text-[11px] text-emerald-100/85 truncate flex items-center gap-1">
              <Compass className="w-3 h-3 shrink-0 text-amber-300" />
              <span className="truncate">{pageHelp.entry.titleBn}</span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleStartNewChat}
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-xl bg-white/12 hover:bg-white/20 text-white text-[11px] font-bold transition cursor-pointer"
            title="নতুন চ্যাট শুরু করুন"
          >
            <Plus className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">নতুন</span>
          </button>
          <button
            type="button"
            onClick={handleOpenHistory}
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-xl bg-white/12 hover:bg-white/20 text-emerald-100 hover:text-white text-[11px] font-bold transition cursor-pointer"
            title="চ্যাট ইতিহাস দেখুন"
          >
            <History className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">ইতিহাস</span>
          </button>
          <button
            type="button"
            onClick={() => setVoiceAutoSend((v) => !v)}
            className={`px-2 py-1 rounded-xl text-[10px] font-bold border transition cursor-pointer hidden sm:inline-flex ${
              voiceAutoSend
                ? "bg-emerald-500/30 border-emerald-300/50 text-white"
                : "bg-white/10 border-white/20 text-emerald-100/70"
            }`}
            title="ভয়েস শেষ হলে স্বয়ংক্রিয়ভাবে পাঠান"
          >
            অটো-সেন্ড
          </button>
          <button
            type="button"
            onClick={() => {
              if (ttsEnabled) stopSpeech();
              setTtsEnabled((v) => !v);
            }}
            className={`p-1.5 rounded-xl transition cursor-pointer ${
              ttsEnabled
                ? "bg-white/25 text-amber-200"
                : "hover:bg-white/15 text-emerald-100"
            }`}
            title={
              ttsEnabled
                ? "বাংলা ভয়েস উত্তর বন্ধ করুন"
                : "বাংলা ভয়েস উত্তর চালু করুন"
            }
          >
            {ttsEnabled ? (
              <Volume2 className="w-4 h-4" />
            ) : (
              <VolumeX className="w-4 h-4" />
            )}
          </button>
          {!isEmbedded && (
            <button
              type="button"
              onClick={() => {
                stopSpeech();
                setIsOpen(false);
              }}
              className="p-1.5 rounded-xl hover:bg-white/15 text-white transition cursor-pointer"
              title="বন্ধ করুন"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Messages Viewport */}
      <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 space-y-3 bg-slate-50/70 dark:bg-slate-950/50">
        {/* Page-aware greeting banner on panel open when resuming an existing conversation */}
        {!isEmbedded && showPageOpenBanner && messages.length > 0 && (
          <div className="p-3 rounded-2xl bg-emerald-50/90 dark:bg-emerald-950/40 border border-emerald-200/80 dark:border-emerald-800/70 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2 min-w-0">
                <Compass className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <p className="text-xs font-semibold text-emerald-900 dark:text-emerald-200 leading-relaxed">
                  {pageGreeting}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowPageOpenBanner(false)}
                className="p-1 rounded-lg text-emerald-700/70 hover:text-emerald-900 dark:text-emerald-300/70 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 cursor-pointer shrink-0"
                title="লুকান"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {pageSuggestions.slice(0, 3).map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => handleSend(q)}
                  className="text-left text-[11px] font-semibold px-2.5 py-1 rounded-xl bg-white dark:bg-slate-900 hover:bg-emerald-100/70 dark:hover:bg-emerald-900/40 text-emerald-900 dark:text-emerald-100 border border-emerald-200 dark:border-emerald-800 transition cursor-pointer"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Empty-state welcome card with page-context greeting & quick suggestions */}
        {messages.length === 0 && (
          <div className="space-y-3.5 py-2 max-w-2xl mx-auto">
            <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 leading-relaxed shadow-2xs space-y-2">
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200/70 dark:border-emerald-800/70 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                  <Compass className="w-3 h-3" />
                  {pageHelp.entry.titleBn}
                </span>
              </div>
              <p className="font-bold text-slate-900 dark:text-slate-100 text-[13px] leading-snug">
                {pageGreeting}
              </p>
              <p className="text-slate-600 dark:text-slate-400">
                {pageHelp.entry.purposeBn}
              </p>
            </div>

            <div className="space-y-2">
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider px-1">
                এই পেজের দ্রুত প্রশ্ন
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {pageSuggestions.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => handleSend(q)}
                    className="text-left text-xs font-semibold px-3.5 py-2.5 rounded-2xl bg-white dark:bg-slate-900 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-800 hover:border-emerald-300 dark:hover:border-emerald-700 transition shadow-2xs cursor-pointer"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {messages.map((msg) => {
          const isUser = msg.role === "user";
          if (!isUser) {
            const hasRenderablePart = (msg.parts || []).some((p: any) => {
              if (p?.type === "text" && typeof p.text === "string" && p.text.trim().length > 0) {
                return true;
              }
              if (
                p?.type?.startsWith("tool-") &&
                p?.state === "output-available" &&
                (p?.output?.type === "navigate" || p?.output?.requiresConfirmation)
              ) {
                return true;
              }
              return false;
            });
            if (!hasRenderablePart) return null;
          }
          return (
            <div
              key={msg.id}
              className={`flex flex-col ${
                isUser ? "items-end" : "items-start"
              } gap-1.5`}
            >
              <div
                className={`${
                  isEmbedded ? "max-w-[82%] sm:max-w-[72%]" : "max-w-[88%]"
                } rounded-2xl px-3.5 py-2.5 text-xs sm:text-[13px] leading-relaxed whitespace-pre-wrap ${
                  isUser
                    ? "bg-emerald-600 text-white rounded-br-sm shadow-xs"
                    : "bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 border border-slate-200/80 dark:border-slate-800 rounded-bl-sm shadow-2xs"
                }`}
              >
                {msg.parts.map((part: any, idx: number) => {
                  if (part.type === "text") {
                    return <span key={idx}>{part.text}</span>;
                  }

                  // Navigation Tool Output
                  if (
                    part.type?.startsWith("tool-") &&
                    part.state === "output-available" &&
                    part.output?.type === "navigate"
                  ) {
                    return (
                      <div key={idx} className="mt-2">
                        <button
                          type="button"
                          onClick={() => {
                            router.push(part.output.path);
                            if (!isEmbedded) setIsOpen(false);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] shadow-xs transition cursor-pointer"
                        >
                          <span>{part.output.label}</span>
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  }

                  // Write Action Confirmation Card (Rich Preview — behavior preserved)
                  if (
                    part.type?.startsWith("tool-") &&
                    part.state === "output-available" &&
                    part.output?.requiresConfirmation
                  ) {
                    const {
                      actionId,
                      actionType,
                      title,
                      summary,
                      payload,
                      preview,
                      riskLevel,
                      warnings,
                    } = part.output;
                    const state = actionStates[actionId] || {
                      status: "pending",
                    };
                    const actionBadge =
                      ACTION_LABELS_BN[actionType] || actionType;
                    const payloadEntries = Object.entries(payload || {}).filter(
                      ([, v]) => v !== undefined && v !== null && v !== ""
                    );
                    const previewItems = Array.isArray(preview?.items)
                      ? preview.items
                      : [];
                    const hasHighRisk =
                      riskLevel === "HIGH" ||
                      riskLevel === "CRITICAL" ||
                      (Array.isArray(warnings) && warnings.length > 0);

                    return (
                      <div
                        key={idx}
                        className="mt-2.5 p-3 rounded-2xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-300/90 dark:border-amber-800 space-y-2.5 shadow-2xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 font-extrabold text-amber-900 dark:text-amber-300 text-xs">
                            <ShieldAlert className="w-4 h-4 shrink-0" />
                            <span>{title}</span>
                          </div>
                          <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-amber-200/80 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 shrink-0">
                            {actionBadge}
                          </span>
                        </div>

                        <p className="text-[11px] text-slate-700 dark:text-slate-300">
                          {summary}
                        </p>

                        {hasHighRisk && (
                          <div className="p-2 rounded-xl bg-rose-100/80 dark:bg-rose-950/60 border border-rose-300 dark:border-rose-800 text-[11px] text-rose-800 dark:text-rose-200 flex items-start gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <span>
                              {Array.isArray(warnings) && warnings.length > 0
                                ? warnings.join(" • ")
                                : "সতর্কতা: এটি একটি উচ্চ-ঝুঁকিপূর্ণ অ্যাকশন, অনুগ্রহ করে তথ্য যাচাই করুন।"}
                            </span>
                          </div>
                        )}

                        {payloadEntries.length > 0 && (
                          <div className="grid grid-cols-2 gap-1.5 p-2 rounded-xl bg-white/85 dark:bg-slate-900/70 border border-amber-200/70 dark:border-amber-800/50 text-[10px]">
                            {payloadEntries.slice(0, 8).map(([k, v]) => (
                              <div key={k} className="truncate">
                                <span className="text-slate-500 dark:text-slate-400">
                                  {PAYLOAD_KEY_LABELS_BN[k] || k}:{" "}
                                </span>
                                <span className="font-bold text-slate-800 dark:text-slate-200">
                                  {String(v)}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}

                        {previewItems.length > 0 && (
                          <ul className="space-y-1 text-[10px] text-slate-700 dark:text-slate-300 bg-white/60 dark:bg-slate-900/40 rounded-xl p-2">
                            {previewItems
                              .slice(0, 5)
                              .map((item: any, i: number) => (
                                <li key={i} className="truncate">
                                  •{" "}
                                  {typeof item === "string"
                                    ? item
                                    : JSON.stringify(item)}
                                </li>
                              ))}
                          </ul>
                        )}

                        {state.status === "pending" && (
                          <div className="flex items-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() =>
                                handleConfirmAction(
                                  actionId,
                                  actionType,
                                  payload
                                )
                              }
                              className="flex-1 py-1.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] flex items-center justify-center gap-1 cursor-pointer transition"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>নিশ্চিত করুন</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCancelAction(actionId)}
                              className="py-1.5 px-3 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold text-[11px] flex items-center justify-center gap-1 cursor-pointer transition"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              <span>বাতিল</span>
                            </button>
                          </div>
                        )}

                        {state.status === "loading" && (
                          <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-700 dark:text-amber-300">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>সংরক্ষণ হচ্ছে...</span>
                          </div>
                        )}

                        {state.status === "submitted" && (
                          <div className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                            {state.message} · অপেক্ষমাণ
                          </div>
                        )}
                        {state.status === "confirmed" && (
                          <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span>{state.message}</span>
                          </div>
                        )}

                        {state.status === "cancelled" && (
                          <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                            {state.message}
                          </div>
                        )}

                        {state.status === "error" && (
                          <div className="text-[11px] font-bold text-rose-600 dark:text-rose-400">
                            {state.message}
                          </div>
                        )}
                      </div>
                    );
                  }

                  return null;
                })}
              </div>
              {!isUser &&
                (() => {
                  const plainText = (msg.parts || [])
                    .filter((p: any) => p.type === "text" && p.text)
                    .map((p: any) => p.text)
                    .join(" ")
                    .trim();
                  if (!plainText) return null;
                  const isSpeaking = speakingMsgId === msg.id;
                  return (
                    <button
                      type="button"
                      onClick={() => speakBangla(plainText, msg.id)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-semibold text-slate-500 hover:text-emerald-700 dark:text-slate-400 dark:hover:text-emerald-400 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition cursor-pointer"
                    >
                      {isSpeaking ? (
                        <>
                          <Square className="w-2.5 h-2.5 fill-current" />
                          <span>থামান</span>
                        </>
                      ) : (
                        <>
                          <Volume2 className="w-3 h-3" />
                          <span>শুনুন</span>
                        </>
                      )}
                    </button>
                  );
                })()}
            </div>
          );
        })}

        {/* Live staged status indicator with cross-fade, animated ellipsis, and FOLLOWUP69 shimmer bars */}
        {assistantStatus.visible && (
          <div
            className={`flex flex-col items-start gap-1.5 transition-opacity duration-500 ${
              assistantStatus.fadingOut ? "opacity-0" : "opacity-100"
            }`}
            aria-live="polite"
            aria-label={`${assistantStatus.label}…`}
            data-ai-status-stage={assistantStatus.stage}
          >
            <div className="w-64 sm:w-72 rounded-2xl rounded-bl-sm px-3.5 py-3 bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-2xs space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span key={assistantStatus.stageKey} className="ai-status-fade inline-flex items-baseline">
                  <span>{assistantStatus.label}</span>
                  <span className="ai-ellipsis-dots" aria-hidden="true">
                    <span className="ai-ellipsis-dot">.</span>
                    <span className="ai-ellipsis-dot">.</span>
                    <span className="ai-ellipsis-dot">.</span>
                  </span>
                </span>
              </div>
              {assistantStatus.patienceNote && (
                <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400 ai-status-fade">
                  {assistantStatus.patienceNote}
                </p>
              )}
              {assistantStatus.showShimmer && (
                <div className="space-y-1.5">
                  <div className="h-2.5 w-11/12 rounded-md skeleton-shimmer" />
                  <div className="h-2.5 w-8/12 rounded-md skeleton-shimmer" />
                  <div className="h-2.5 w-5/12 rounded-md skeleton-shimmer" />
                </div>
              )}
            </div>
          </div>
        )}

        {error && (
          <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs">
            {formatChatClientErrorBn(error)}
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Voice Status / Error Strip */}
      {(isListening || voiceError) && (
        <div className="px-3.5 py-1.5 bg-slate-100 dark:bg-slate-800/90 border-t border-slate-200 dark:border-slate-700 flex items-center justify-between text-[11px] shrink-0">
          {isListening ? (
            <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400 font-bold">
              <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping" />
              <span>শুনছি... বাংলায় কথা বলুন (থামাতে লাল বাটনে চাপুন)</span>
            </div>
          ) : (
            <span className="text-rose-600 dark:text-rose-400 font-medium">
              {voiceError}
            </span>
          )}
          {voiceError && (
            <button
              type="button"
              onClick={() => setVoiceError(null)}
              className="text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              ✕
            </button>
          )}
        </div>
      )}

      {/* Input Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSend();
        }}
        className="px-3 pt-2.5 pb-1.5 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2 shrink-0"
      >
        <button
          type="button"
          onClick={toggleVoiceInput}
          disabled={isLoading}
          className={`p-2.5 rounded-2xl transition cursor-pointer shrink-0 ${
            isListening
              ? "bg-rose-600 hover:bg-rose-700 text-white animate-pulse shadow-md shadow-rose-600/30"
              : "bg-slate-100 dark:bg-slate-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 text-slate-600 dark:text-slate-300 hover:text-emerald-600 dark:hover:text-emerald-400"
          }`}
          title={isListening ? "ভয়েস থামান" : "ভয়েস দিয়ে লিখুন (বাংলা)"}
        >
          {isListening ? (
            <Square className="w-4 h-4 fill-white" />
          ) : (
            <Mic className="w-4 h-4" />
          )}
        </button>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={
            isListening
              ? "কথা বলুন, টেক্সট লেখা হচ্ছে..."
              : "এই পেজ বা মাদ্রাসা সম্পর্কে প্রশ্ন লিখুন..."
          }
          className="flex-1 px-3.5 py-2.5 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white placeholder:text-slate-400 text-xs sm:text-[13px] focus:outline-none focus:ring-2 focus:ring-emerald-500"
        />
        <button
          type="submit"
          disabled={isLoading || !input.trim()}
          className="p-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white transition cursor-pointer shrink-0"
          title="পাঠান"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
      <p
        data-ai-disclaimer="true"
        className="px-3 pb-2 pt-0.5 bg-white dark:bg-slate-900 text-center text-[10px] sm:text-[11px] leading-snug text-slate-400 dark:text-slate-500 shrink-0 select-none"
      >
        {AI_ASSISTANT_DISCLAIMER_BN}
      </p>
    </div>
  );

  return (
    <>
      {isEmbedded ? (
        chatSurface
      ) : (
        <>
          {!isOpen && (
            <button
              type="button"
              onClick={handleOpenFloating}
              className="fixed bottom-20 right-4 lg:bottom-6 lg:right-6 z-40 flex items-center gap-2 px-3.5 py-3 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white shadow-xl shadow-emerald-900/25 border border-emerald-400/30 transition-all duration-200 hover:scale-105 active:scale-95 cursor-pointer print:hidden"
              title="QawmiERP এআই সহায়ক খুলুন"
            >
              <div className="relative">
                <Bot className="w-5 h-5" />
                <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-amber-300 animate-ping" />
                <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-amber-300" />
              </div>
              <span className="text-xs font-extrabold hidden sm:inline">
                এআই সহায়ক
              </span>
            </button>
          )}
          {isOpen && chatSurface}
        </>
      )}

      {verification && (
        <StepUpVerificationModal
          open
          actionScope={verification.scope}
          actionLabel="অনুমোদনের সিদ্ধান্ত যাচাই"
          onClose={() => {
            setActionStates((prev) => ({
              ...prev,
              [verification.id]: { status: "pending" },
            }));
            setVerification(null);
          }}
          onVerified={(token) => {
            const v = verification;
            setVerification(null);
            void handleConfirmAction(v.id, v.type, v.payload, token);
          }}
        />
      )}
    </>
  );
}
