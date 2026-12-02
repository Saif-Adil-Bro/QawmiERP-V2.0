"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  MessageSquarePlus,
  RefreshCw,
  Search,
  Send,
  UserCheck,
  X,
} from "lucide-react";
import {
  answerFatwaQuestion,
  assignFatwaQuestion,
  createInternalFatwaQuestion,
  getFatwaWorkspaceData,
  toggleFatwaPublish,
  type FatwaWorkspaceData,
} from "@/app/actions/fatwa";
import {
  FATWA_SUGGESTED_CATEGORIES,
  ROUND19_MIGRATION_FILENAME,
  ROUND19_MISSING_TABLE_MSG,
  type FatwaQuestionWithNames,
} from "@/lib/fatwa";
import { toBanglaNumber } from "@/lib/numberToBangla";

type TabId = "pending" | "answered" | "new";

function formatDateBn(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString("bn-BD", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Dhaka",
  });
}

export default function IftaClient({
  initialData,
}: {
  initialData: FatwaWorkspaceData;
}) {
  const [data, setData] = useState<FatwaWorkspaceData>(initialData);
  const [activeTab, setActiveTab] = useState<TabId>("pending");
  const [searchQuery, setSearchQuery] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // New internal question form
  const [newAskerName, setNewAskerName] = useState("");
  const [newAskerContact, setNewAskerContact] = useState("");
  const [newCategory, setNewCategory] = useState<string>(FATWA_SUGGESTED_CATEGORIES[0]);
  const [newQuestion, setNewQuestion] = useState("");
  const [newAssignedTo, setNewAssignedTo] = useState("");
  const [newBusy, setNewBusy] = useState(false);
  const [newError, setNewError] = useState<string | null>(null);

  // Assign modal
  const [assignTarget, setAssignTarget] = useState<FatwaQuestionWithNames | null>(null);
  const [assignUserId, setAssignUserId] = useState("");
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);

  // Answer modal
  const [answerTarget, setAnswerTarget] = useState<FatwaQuestionWithNames | null>(null);
  const [answerText, setAnswerText] = useState("");
  const [referencesText, setReferencesText] = useState("");
  const [publishOnAnswer, setPublishOnAnswer] = useState(false);
  const [answerBusy, setAnswerBusy] = useState(false);
  const [answerError, setAnswerError] = useState<string | null>(null);

  // Publish toggle busy ID
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const refreshData = async () => {
    setIsRefreshing(true);
    try {
      const fresh = await getFatwaWorkspaceData();
      setData(fresh);
    } catch (err) {
      console.error("Failed to refresh fatwa workspace:", err);
    } finally {
      setIsRefreshing(false);
    }
  };

  const pendingList = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return data.questions.filter((item) => {
      if (item.status !== "pending") return false;
      if (!q) return true;
      return (
        item.asker_name.toLowerCase().includes(q) ||
        item.question.toLowerCase().includes(q) ||
        String(item.category || "").toLowerCase().includes(q) ||
        String(item.assigned_to_name || "").toLowerCase().includes(q)
      );
    });
  }, [data.questions, searchQuery]);

  const answeredList = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return data.questions.filter((item) => {
      if (item.status !== "answered") return false;
      if (!q) return true;
      return (
        item.asker_name.toLowerCase().includes(q) ||
        item.question.toLowerCase().includes(q) ||
        String(item.answer || "").toLowerCase().includes(q) ||
        String(item.category || "").toLowerCase().includes(q)
      );
    });
  }, [data.questions, searchQuery]);

  const handleCreateInternal = async (e: React.FormEvent) => {
    e.preventDefault();
    setNewBusy(true);
    setNewError(null);
    try {
      const res = await createInternalFatwaQuestion({
        askerName: newAskerName,
        askerContact: newAskerContact,
        category: newCategory,
        question: newQuestion,
        assignedTo: newAssignedTo || null,
      });
      if (res.success) {
        await refreshData();
        setNewAskerName("");
        setNewAskerContact("");
        setNewCategory(FATWA_SUGGESTED_CATEGORIES[0]);
        setNewQuestion("");
        setNewAssignedTo("");
        setActiveTab("pending");
        setFeedback({ type: "success", text: "নতুন প্রশ্ন অপেক্ষমাণ তালিকায় যুক্ত হয়েছে।" });
      } else {
        setNewError(res.error || "প্রশ্ন সংরক্ষণ ব্যর্থ হয়েছে।");
      }
    } catch (err: any) {
      setNewError(err?.message || "প্রশ্ন সংরক্ষণ ব্যর্থ হয়েছে।");
    } finally {
      setNewBusy(false);
    }
  };

  const openAssignModal = (q: FatwaQuestionWithNames) => {
    setAssignError(null);
    setAssignTarget(q);
    setAssignUserId(q.assigned_to || "");
  };

  const handleAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignTarget) return;
    setAssignBusy(true);
    setAssignError(null);
    try {
      const res = await assignFatwaQuestion({
        questionId: assignTarget.id,
        assignedTo: assignUserId || null,
      });
      if (res.success) {
        await refreshData();
        setAssignTarget(null);
        setFeedback({ type: "success", text: "মুফতি নির্ধারণ সংরক্ষিত হয়েছে।" });
      } else {
        setAssignError(res.error || "মুফতি নির্ধারণ ব্যর্থ হয়েছে।");
      }
    } catch (err: any) {
      setAssignError(err?.message || "মুফতি নির্ধারণ ব্যর্থ হয়েছে।");
    } finally {
      setAssignBusy(false);
    }
  };

  const openAnswerModal = (q: FatwaQuestionWithNames) => {
    setAnswerError(null);
    setAnswerTarget(q);
    setAnswerText(q.answer || "");
    setReferencesText(q.references_text || "");
    setPublishOnAnswer(Boolean(q.is_public));
  };

  const handleAnswerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!answerTarget) return;
    setAnswerBusy(true);
    setAnswerError(null);
    try {
      const res = await answerFatwaQuestion({
        questionId: answerTarget.id,
        answer: answerText,
        referencesText,
        isPublic: publishOnAnswer,
      });
      if (res.success) {
        await refreshData();
        setAnswerTarget(null);
        setActiveTab("answered");
        setFeedback({
          type: "success",
          text: publishOnAnswer
            ? "ফতোয়ার উত্তর সংরক্ষণ ও পাবলিক আর্কাইভে প্রকাশিত হয়েছে।"
            : "ফতোয়ার উত্তর সংরক্ষিত হয়েছে।",
        });
      } else {
        setAnswerError(res.error || "উত্তর সংরক্ষণ ব্যর্থ হয়েছে।");
      }
    } catch (err: any) {
      setAnswerError(err?.message || "উত্তর সংরক্ষণ ব্যর্থ হয়েছে।");
    } finally {
      setAnswerBusy(false);
    }
  };

  const handleTogglePublish = async (q: FatwaQuestionWithNames) => {
    setTogglingId(q.id);
    setFeedback(null);
    try {
      const res = await toggleFatwaPublish({
        questionId: q.id,
        isPublic: !q.is_public,
      });
      if (res.success) {
        await refreshData();
        setFeedback({
          type: "success",
          text: !q.is_public
            ? "ফতোয়াটি পাবলিক আর্কাইভে প্রকাশ করা হয়েছে।"
            : "ফতোয়াটি পাবলিক আর্কাইভ থেকে সরানো হয়েছে।",
        });
      } else {
        setFeedback({ type: "error", text: res.error || "প্রকাশনার অবস্থা পরিবর্তন ব্যর্থ হয়েছে।" });
      }
    } catch (err: any) {
      setFeedback({ type: "error", text: err?.message || "প্রকাশনার অবস্থা পরিবর্তন ব্যর্থ হয়েছে।" });
    } finally {
      setTogglingId(null);
    }
  };

  const { summary } = data;

  return (
    <div className="space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-emerald-100 text-emerald-700">
              <BookOpen className="w-5 h-5" />
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
              দারুল ইফতা (ফতোয়া বিভাগ)
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            মাসআলা ও ফতোয়ার প্রশ্ন গ্রহণ, মুফতি নির্ধারণ, দলিলসহ উত্তর প্রদান ও পাবলিক আর্কাইভ ব্যবস্থাপনা
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {data.publicWebsiteEnabled && data.publicWebsiteSlug && (
            <Link
              href={`/s/${encodeURIComponent(data.publicWebsiteSlug)}/ifta`}
              target="_blank"
              className="px-3.5 py-2 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>পাবলিক ফতোয়া পেজ</span>
            </Link>
          )}
          <button
            type="button"
            onClick={refreshData}
            disabled={isRefreshing}
            className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? "animate-spin" : ""}`} />
            <span>রিফ্রেশ</span>
          </button>
          <button
            type="button"
            disabled={data.migrationMissing}
            onClick={() => setActiveTab("new")}
            className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50"
          >
            <MessageSquarePlus className="w-4 h-4" />
            <span>নতুন প্রশ্ন</span>
          </button>
        </div>
      </div>

      {/* Pre-migration Banner */}
      {data.migrationMissing && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex items-start gap-3 text-amber-900 text-xs sm:text-sm">
          <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-bold">{ROUND19_MISSING_TABLE_MSG}</p>
            <p className="text-amber-800">
              মাইগ্রেশন ফাইল: <code className="px-1.5 py-0.5 bg-amber-100 rounded font-mono text-xs">{ROUND19_MIGRATION_FILENAME}</code> — Supabase SQL Editor-এ চালানোর পর পেজ রিফ্রেশ করুন।
            </p>
          </div>
        </div>
      )}

      {/* Workspace Load Error */}
      {data.error && (
        <div
          role="alert"
          className="bg-rose-50 border border-rose-300 rounded-2xl p-4 flex items-center gap-3 text-rose-800 text-xs sm:text-sm font-semibold"
        >
          <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
          <span>{data.error}</span>
        </div>
      )}

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`rounded-2xl p-3.5 text-xs sm:text-sm font-medium flex items-center justify-between gap-3 border ${
            feedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-rose-50 border-rose-200 text-rose-800"
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === "success" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-current opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 4 Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <p className="text-xs font-semibold text-slate-500">মোট প্রশ্ন</p>
          <p className="text-2xl font-black text-slate-900 mt-1">
            {toBanglaNumber(summary.total)} টি
          </p>
        </div>
        <div className="bg-amber-50/70 rounded-2xl p-4 border border-amber-200/80 shadow-xs">
          <p className="text-xs font-semibold text-amber-700">অপেক্ষমাণ</p>
          <p className="text-2xl font-black text-amber-900 mt-1">
            {toBanglaNumber(summary.pending)} টি
          </p>
        </div>
        <div className="bg-emerald-50/70 rounded-2xl p-4 border border-emerald-200/80 shadow-xs">
          <p className="text-xs font-semibold text-emerald-700">উত্তর দেওয়া</p>
          <p className="text-2xl font-black text-emerald-900 mt-1">
            {toBanglaNumber(summary.answered)} টি
          </p>
        </div>
        <div className="bg-indigo-50/70 rounded-2xl p-4 border border-indigo-200/80 shadow-xs">
          <p className="text-xs font-semibold text-indigo-700">প্রকাশিত (আর্কাইভ)</p>
          <p className="text-2xl font-black text-indigo-900 mt-1">
            {toBanglaNumber(summary.published)} টি
          </p>
        </div>
      </div>

      {/* Tabs + Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 bg-slate-200/70 p-1.5 rounded-2xl">
          <button
            type="button"
            onClick={() => setActiveTab("pending")}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              activeTab === "pending"
                ? "bg-white text-amber-700 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            অপেক্ষমাণ প্রশ্ন ({toBanglaNumber(summary.pending)})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("answered")}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              activeTab === "answered"
                ? "bg-white text-emerald-700 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            উত্তর দেওয়া ({toBanglaNumber(summary.answered)})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("new")}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              activeTab === "new"
                ? "bg-white text-indigo-700 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            নতুন প্রশ্ন
          </button>
        </div>

        {activeTab !== "new" && (
          <div className="relative min-w-[220px] flex-1 max-w-xs">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="প্রশ্ন, বিষয় বা প্রশ্নকারী খুঁজুন..."
              className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
        )}
      </div>

      {/* TAB 1: PENDING */}
      {activeTab === "pending" && (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">প্রশ্নকারী ও উৎস</th>
                  <th className="px-4 py-3">বিষয় ও প্রশ্ন</th>
                  <th className="px-4 py-3">তারিখ</th>
                  <th className="px-4 py-3">নির্ধারিত মুফতি</th>
                  <th className="px-4 py-3 text-right">অ্যাকশন</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pendingList.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-slate-500">
                      কোনো অপেক্ষমাণ প্রশ্ন নেই।
                    </td>
                  </tr>
                ) : (
                  pendingList.map((q) => (
                    <tr key={q.id} className="hover:bg-slate-50/60 align-top">
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="font-bold text-slate-900">{q.asker_name}</div>
                        {q.asker_contact && (
                          <div className="text-[11px] text-slate-500">{q.asker_contact}</div>
                        )}
                        <span
                          className={`inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            q.source === "public"
                              ? "bg-sky-50 text-sky-700 border-sky-200"
                              : "bg-slate-100 text-slate-600 border-slate-200"
                          }`}
                        >
                          {q.source === "public" ? "পাবলিক ওয়েবসাইট" : "অভ্যন্তরীণ"}
                        </span>
                      </td>
                      <td className="px-4 py-3 max-w-md">
                        {q.category && (
                          <span className="inline-block mb-1 px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                            {q.category}
                          </span>
                        )}
                        <p className="text-slate-800 whitespace-pre-line leading-relaxed line-clamp-3">
                          {q.question}
                        </p>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-600">
                        {formatDateBn(q.created_at)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {q.assigned_to_name ? (
                          <span className="font-semibold text-slate-800">{q.assigned_to_name}</span>
                        ) : (
                          <span className="text-slate-400">অনির্ধারিত</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openAssignModal(q)}
                            className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <UserCheck className="w-3.5 h-3.5" />
                            <span>মুফতি নির্ধারণ</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openAnswerModal(q)}
                            className="px-2.5 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>উত্তর দিন</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: ANSWERED */}
      {activeTab === "answered" && (
        <div className="space-y-4">
          {answeredList.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200/80 p-10 text-center text-xs text-slate-500">
              এখনো কোনো উত্তর দেওয়া ফতোয়া নেই।
            </div>
          ) : (
            answeredList.map((q) => (
              <div
                key={q.id}
                className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-5 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {q.category && (
                        <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-bold">
                          {q.category}
                        </span>
                      )}
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                          q.is_public
                            ? "bg-indigo-50 text-indigo-700 border-indigo-200"
                            : "bg-slate-100 text-slate-600 border-slate-200"
                        }`}
                      >
                        {q.is_public ? "আর্কাইভে প্রকাশিত" : "অপ্রকাশিত (অভ্যন্তরীণ)"}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        প্রশ্নকারী: <strong>{q.asker_name}</strong>
                        {q.asker_contact ? ` (${q.asker_contact})` : ""}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      উত্তরদাতা: <strong>{q.answered_by_name || "মুফতি"}</strong> • উত্তর তারিখ:{" "}
                      {formatDateBn(q.answered_at)}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={togglingId === q.id}
                      onClick={() => handleTogglePublish(q)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 border cursor-pointer disabled:opacity-50 ${
                        q.is_public
                          ? "bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200"
                          : "bg-indigo-600 hover:bg-indigo-700 text-white border-indigo-600"
                      }`}
                    >
                      {togglingId === q.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : q.is_public ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                      <span>{q.is_public ? "আর্কাইভ থেকে সরান" : "আর্কাইভে প্রকাশ করুন"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openAnswerModal(q)}
                      className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 cursor-pointer"
                    >
                      উত্তর সম্পাদনা
                    </button>
                  </div>
                </div>

                <div className="space-y-2 text-xs sm:text-sm">
                  <div>
                    <span className="font-bold text-slate-700">প্রশ্ন: </span>
                    <p className="text-slate-800 whitespace-pre-line mt-0.5">{q.question}</p>
                  </div>
                  <div className="p-3.5 rounded-xl bg-emerald-50/50 border border-emerald-100">
                    <span className="font-bold text-emerald-900">উত্তর: </span>
                    <p className="text-slate-800 whitespace-pre-line mt-1 leading-relaxed">
                      {q.answer}
                    </p>
                    {q.references_text && (
                      <div className="mt-2 pt-2 border-t border-emerald-200/60 text-xs text-slate-600">
                        <strong className="text-emerald-800">দলিল / উৎস:</strong>{" "}
                        <span className="whitespace-pre-line">{q.references_text}</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 3: NEW INTERNAL QUESTION */}
      {activeTab === "new" && (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-6 max-w-2xl space-y-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">নতুন ফতোয়ার প্রশ্ন নথিভুক্ত করুন</h2>
            <p className="text-xs text-slate-500">
              সরাসরি বা ফোনে আসা প্রশ্ন দারুল ইফতার অপেক্ষমাণ তালিকায় যুক্ত করুন
            </p>
          </div>

          {newError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
              {newError}
            </div>
          )}

          <form onSubmit={handleCreateInternal} className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">প্রশ্নকারীর নাম *</label>
                <input
                  type="text"
                  required
                  value={newAskerName}
                  onChange={(e) => setNewAskerName(e.target.value)}
                  placeholder="যেমন: মুহাম্মদ আব্দুল্লাহ"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
              <div>
                <label className="font-semibold text-slate-700 block mb-1">
                  যোগাযোগ (ফোন / ইমেইল — ব্যক্তিগত)
                </label>
                <input
                  type="text"
                  value={newAskerContact}
                  onChange={(e) => setNewAskerContact(e.target.value)}
                  placeholder="01XXXXXXXXX"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">বিষয় / ক্যাটাগরি</label>
                <input
                  type="text"
                  list="fatwa-categories-list"
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                  placeholder="ইবাদত, মুআমালাত, পরিবার..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
                <datalist id="fatwa-categories-list">
                  {FATWA_SUGGESTED_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">মুফতি নির্ধারণ (ঐচ্ছিক)</label>
                <select
                  value={newAssignedTo}
                  onChange={(e) => setNewAssignedTo(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                >
                  <option value="">অনির্ধারিত</option>
                  {data.staffUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.full_name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="font-semibold text-slate-700 block mb-1">বিস্তারিত প্রশ্ন *</label>
              <textarea
                rows={5}
                required
                value={newQuestion}
                onChange={(e) => setNewQuestion(e.target.value)}
                placeholder="মাসআলা বা প্রশ্নটি বিস্তারিত লিখুন..."
                className="w-full px-3 py-2 border border-slate-300 rounded-xl"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="submit"
                disabled={newBusy || data.migrationMissing}
                className="px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {newBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>প্রশ্ন সংরক্ষণ করুন</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ASSIGN MODAL */}
      {assignTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-bold text-sm text-slate-900">মুফতি / দায়িত্বশীল নির্ধারণ</h3>
              <button
                type="button"
                disabled={assignBusy}
                onClick={() => setAssignTarget(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {assignError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                {assignError}
              </div>
            )}

            <form onSubmit={handleAssignSubmit} className="space-y-3 text-xs">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">মুফতি / স্টাফ নির্বাচন</label>
                <select
                  value={assignUserId}
                  onChange={(e) => setAssignUserId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                >
                  <option value="">অনির্ধারিত</option>
                  {data.staffUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.full_name} ({u.role})
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={assignBusy}
                  onClick={() => setAssignTarget(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                >
                  বাতিল
                </button>
                <button
                  type="submit"
                  disabled={assignBusy}
                  className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {assignBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>সংরক্ষণ করুন</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ANSWER MODAL */}
      {answerTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-bold text-sm text-slate-900">ফতোয়ার উত্তর প্রদান</h3>
              <button
                type="button"
                disabled={answerBusy}
                onClick={() => setAnswerTarget(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
              <div className="text-slate-500">
                প্রশ্নকারী: <strong className="text-slate-800">{answerTarget.asker_name}</strong>
                {answerTarget.category ? ` • বিষয়: ${answerTarget.category}` : ""}
              </div>
              <p className="text-slate-800 whitespace-pre-line leading-relaxed">
                {answerTarget.question}
              </p>
            </div>

            {answerError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                {answerError}
              </div>
            )}

            <form onSubmit={handleAnswerSubmit} className="space-y-3 text-xs">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">ফতোয়ার উত্তর *</label>
                <textarea
                  rows={6}
                  required
                  value={answerText}
                  onChange={(e) => setAnswerText(e.target.value)}
                  placeholder="বিস্তারিত শরঈ উত্তর লিখুন..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">দলিল / উৎস (ঐচ্ছিক)</label>
                <textarea
                  rows={3}
                  value={referencesText}
                  onChange={(e) => setReferencesText(e.target.value)}
                  placeholder="যেমন: ফাতাওয়া শামী ৩/৪৫, বাদায়েউস সানায়ে..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>

              <label className="flex items-center gap-2.5 p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={publishOnAnswer}
                  onChange={(e) => setPublishOnAnswer(e.target.checked)}
                  className="w-4 h-4 rounded accent-indigo-600"
                />
                <span className="font-semibold text-indigo-900">
                  পাবলিক ফতোয়া আর্কাইভে প্রকাশ করুন (প্রশ্নকারীর নাম ও যোগাযোগ গোপন থাকবে)
                </span>
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={answerBusy}
                  onClick={() => setAnswerTarget(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                >
                  বাতিল
                </button>
                <button
                  type="submit"
                  disabled={answerBusy}
                  className="px-5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {answerBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>উত্তর সংরক্ষণ করুন</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
