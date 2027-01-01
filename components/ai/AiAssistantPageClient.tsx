"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Sparkles,
  MessageSquare,
  History,
  Plus,
  Search,
  Trash2,
  ArrowRight,
  Compass,
  Clock,
  MessagesSquare,
  AlertTriangle,
  X,
} from "lucide-react";
import { ErpAiAssistant } from "@/components/ai/ErpAiAssistant";
import {
  AI_HISTORY_SYNC_EVENT,
  type AiChatConversation,
  readLocalConversations,
  readLocalHistoryOwner,
  toConversationSummary,
  upsertConversationInList,
} from "@/lib/ai/chat-history";
import { browserSession } from "@/lib/offline-auth";
import {
  deleteAiConversation,
  formatBanglaDateTime,
  loadAiConversations,
  toBanglaDigits,
} from "@/lib/ai/chat-history-client";
import { resolvePageHelp } from "@/lib/ai/page-help";

type ActiveTab = "chat" | "history";

export function AiAssistantPageClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab");

  const [activeTab, setActiveTab] = useState<ActiveTab>(
    tabParam === "history" ? "history" : "chat"
  );
  const [conversations, setConversations] = useState<AiChatConversation[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedConversation, setSelectedConversation] =
    useState<AiChatConversation | null>(null);
  const [conversationLoadVersion, setConversationLoadVersion] = useState(0);
  const [pendingDelete, setPendingDelete] =
    useState<AiChatConversation | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Sync tab when URL query param changes (e.g. clicking "ইতিহাস" from floating assistant)
  useEffect(() => {
    if (tabParam === "history") {
      setActiveTab("history");
    } else if (tabParam === "chat") {
      setActiveTab("chat");
    }
  }, [tabParam]);

  const refreshHistory = useCallback(async () => {
    try {
      // Only show optimistic localStorage rows when owner matches the current browser session
      const session = browserSession();
      const expectedOwner =
        session?.madrasaId && session?.userId
          ? `${session.madrasaId}:${session.userId}`
          : null;
      const storedOwner = readLocalHistoryOwner();
      if (expectedOwner && storedOwner === expectedOwner) {
        const local = readLocalConversations();
        if (local.length > 0) {
          setConversations(local);
        }
      }

      const { conversations: merged, ownerChanged } = await loadAiConversations();
      setConversations(merged);
      if (ownerChanged) {
        setSelectedConversation(null);
        setConversationLoadVersion((v) => v + 1);
      }
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    void refreshHistory();
  }, [refreshHistory]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onSync = () => {
      setConversations(readLocalConversations());
    };
    window.addEventListener(AI_HISTORY_SYNC_EVENT, onSync);
    return () => window.removeEventListener(AI_HISTORY_SYNC_EVENT, onSync);
  }, []);

  const switchTab = (next: ActiveTab) => {
    setActiveTab(next);
    const url =
      next === "history"
        ? "/dashboard/ai-assistant?tab=history"
        : "/dashboard/ai-assistant";
    router.replace(url, { scroll: false });
  };

  const handleStartNewChat = () => {
    setSelectedConversation(null);
    setConversationLoadVersion((v) => v + 1);
    switchTab("chat");
  };

  const handleReopenConversation = (conv: AiChatConversation) => {
    setSelectedConversation(conv);
    setConversationLoadVersion((v) => v + 1);
    switchTab("chat");
  };

  const handleConversationSaved = useCallback((saved: AiChatConversation) => {
    setConversations((prev) => upsertConversationInList(prev, saved));
  }, []);

  const handleConfirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    try {
      const id = pendingDelete.id;
      const updated = await deleteAiConversation(id);
      setConversations(updated);
      if (selectedConversation?.id === id) {
        setSelectedConversation(null);
        setConversationLoadVersion((v) => v + 1);
      }
      setPendingDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((conv) => {
      const summary = toConversationSummary(conv);
      const pageTitle = resolvePageHelp(conv.pagePath).entry.titleBn;
      return (
        conv.title.toLowerCase().includes(q) ||
        summary.previewText.toLowerCase().includes(q) ||
        pageTitle.toLowerCase().includes(q)
      );
    });
  }, [conversations, searchQuery]);

  return (
    <div className="max-w-6xl mx-auto px-3 sm:px-6 py-4 sm:py-6 space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-emerald-600 to-teal-700 text-white flex items-center justify-center shadow-md shadow-emerald-900/15 shrink-0">
            <Sparkles className="w-5 h-5 text-amber-300" />
          </div>
          <div>
            <h1 className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              এআই সহায়ক ও চ্যাট ইতিহাস
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
              মাদ্রাসার তাৎক্ষণিক তথ্য, ধাপে ধাপে গাইড এবং পূর্ববর্তী কথোপকথন পরিচালনা
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleStartNewChat}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold shadow-sm transition cursor-pointer self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" />
          <span>নতুন চ্যাট</span>
        </button>
      </div>

      {/* Tabs */}
      <div className="inline-flex p-1 rounded-2xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700/80">
        <button
          type="button"
          onClick={() => switchTab("chat")}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition cursor-pointer ${
            activeTab === "chat"
              ? "bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 shadow-xs"
              : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
          }`}
        >
          <MessageSquare className="w-4 h-4" />
          <span>চ্যাট</span>
        </button>
        <button
          type="button"
          onClick={() => switchTab("history")}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition cursor-pointer ${
            activeTab === "history"
              ? "bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 shadow-xs"
              : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
          }`}
        >
          <History className="w-4 h-4" />
          <span>ইতিহাস</span>
          <span className="px-1.5 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[11px] font-extrabold">
            {toBanglaDigits(conversations.length)}
          </span>
        </button>
      </div>

      {/* Chat Tab */}
      <div className={activeTab === "chat" ? "block" : "hidden"}>
        <ErpAiAssistant
          mode="embedded"
          initialConversation={selectedConversation}
          conversationLoadVersion={conversationLoadVersion}
          onConversationSaved={handleConversationSaved}
          onOpenHistory={() => switchTab("history")}
        />
      </div>

      {/* History Tab */}
      {activeTab === "history" && (
        <div className="space-y-4">
          {/* Search & Info Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-slate-900 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xs">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="শিরোনাম, বার্তা বা পেজ দিয়ে খুঁজুন..."
                className="w-full pl-10 pr-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white placeholder:text-slate-400 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 font-medium">
              মোট সংরক্ষিত কথোপকথন:{" "}
              <span className="font-bold text-slate-800 dark:text-slate-200">
                {toBanglaDigits(conversations.length)}টি
              </span>{" "}
              (সর্বোচ্চ ৩০টি সংরক্ষিত থাকে)
            </div>
          </div>

          {/* Loading Shimmer */}
          {loadingHistory && conversations.length === 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3"
                >
                  <div className="h-4 w-3/4 rounded-md skeleton-shimmer" />
                  <div className="h-3 w-full rounded-md skeleton-shimmer" />
                  <div className="h-3 w-1/2 rounded-md skeleton-shimmer" />
                </div>
              ))}
            </div>
          )}

          {/* Empty State */}
          {!loadingHistory && conversations.length === 0 && (
            <div className="p-10 rounded-3xl bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-3">
              <div className="w-12 h-12 mx-auto rounded-2xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                <MessagesSquare className="w-6 h-6" />
              </div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                এখনো কোনো চ্যাট ইতিহাস নেই
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                যেকোনো পেজে এআই সহায়কের সাথে কথা বললে আপনার কথোপকথন স্বয়ংক্রিয়ভাবে এখানে সংরক্ষিত হবে।
              </p>
              <button
                type="button"
                onClick={handleStartNewChat}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold transition cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>প্রথম চ্যাট শুরু করুন</span>
              </button>
            </div>
          )}

          {/* No Search Matches */}
          {!loadingHistory &&
            conversations.length > 0 &&
            filteredConversations.length === 0 && (
              <div className="p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                &ldquo;{searchQuery}&rdquo; দিয়ে কোনো কথোপকথন পাওয়া যায়নি।
              </div>
            )}

          {/* Conversation Cards */}
          {filteredConversations.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {filteredConversations.map((conv) => {
                const summary = toConversationSummary(conv);
                const pageTitle = resolvePageHelp(conv.pagePath).entry.titleBn;
                const isActive = selectedConversation?.id === conv.id;

                return (
                  <div
                    key={conv.id}
                    className={`p-4 rounded-2xl bg-white dark:bg-slate-900 border transition shadow-2xs flex flex-col justify-between gap-3 ${
                      isActive
                        ? "border-emerald-400 dark:border-emerald-600 ring-1 ring-emerald-500/20"
                        : "border-slate-200 dark:border-slate-800 hover:border-emerald-300 dark:hover:border-emerald-700"
                    }`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => handleReopenConversation(conv)}
                          className="text-left text-sm font-extrabold text-slate-900 dark:text-white hover:text-emerald-700 dark:hover:text-emerald-400 leading-snug line-clamp-2 transition cursor-pointer"
                        >
                          {summary.title}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingDelete(conv)}
                          className="p-1.5 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer shrink-0"
                          title="কথোপকথন মুছুন"
                          aria-label="কথোপকথন মুছুন"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      {summary.previewText && (
                        <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2 leading-relaxed">
                          {summary.previewText}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/60 font-semibold">
                          <Compass className="w-3 h-3" />
                          {pageTitle}
                        </span>
                        <span className="inline-flex items-center gap-1 font-medium">
                          <MessageSquare className="w-3 h-3" />
                          {toBanglaDigits(summary.messageCount)}টি বার্তা
                        </span>
                        <span className="inline-flex items-center gap-1 font-medium">
                          <Clock className="w-3 h-3" />
                          {formatBanglaDateTime(summary.updatedAt)}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={() => handleReopenConversation(conv)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition cursor-pointer"
                      >
                        <span>চালু করুন</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* In-app Delete Confirmation Modal (no native window.confirm) */}
      {pendingDelete && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-ai-chat-title"
        >
          <div className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-2xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h2
                    id="delete-ai-chat-title"
                    className="text-sm font-extrabold text-slate-900 dark:text-white"
                  >
                    কথোপকথন মুছে ফেলবেন?
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    মুছে ফেললে এটি আর ফিরিয়ে আনা যাবে না।
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => !deleting && setPendingDelete(null)}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80 text-xs font-semibold text-slate-700 dark:text-slate-200 truncate">
              {pendingDelete.title}
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setPendingDelete(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-bold transition cursor-pointer"
              >
                {deleting ? "মুছে ফেলা হচ্ছে..." : "হ্যাঁ, মুছুন"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
