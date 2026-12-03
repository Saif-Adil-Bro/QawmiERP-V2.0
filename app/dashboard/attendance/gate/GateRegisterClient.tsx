"use client";

import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import {
  checkoutVisitor,
  getTodayGatePasses,
  getVisitors,
  registerVisitorCheckIn,
  verifyAndCheckoutGatePass,
} from "@/app/actions/child-safety";
import {
  computeGateSummary,
  normalizeGatePassCodeInput,
  VISITOR_SUGGESTED_PURPOSES,
  type StudentGatePassRecord,
  type VisitorEntry,
} from "@/lib/child-safety-utils";
import { toBanglaNumber } from "@/lib/numberToBangla";

type TabId = "visitors" | "gate_passes";

function formatDhakaTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString("bn-BD", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Dhaka",
  });
}

export default function GateRegisterClient({
  todayDhaka,
  initialGatePasses,
  initialVisitors,
}: {
  todayDhaka: string;
  initialGatePasses: StudentGatePassRecord[];
  initialVisitors: VisitorEntry[];
}) {
  const [activeTab, setActiveTab] = useState<TabId>("visitors");
  const [gatePasses, setGatePasses] = useState<StudentGatePassRecord[]>(initialGatePasses);
  const [todayVisitors, setTodayVisitors] = useState<VisitorEntry[]>(initialVisitors);
  const [visitors, setVisitors] = useState<VisitorEntry[]>(initialVisitors);

  const [selectedDate, setSelectedDate] = useState<string>(todayDhaka);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [isLoading, setIsLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Visitor check-in form state (in-app, no native confirm)
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [purpose, setPurpose] = useState<string>(VISITOR_SUGGESTED_PURPOSES[0]);
  const [meetWith, setMeetWith] = useState("");
  const [notes, setNotes] = useState("");
  const [isCheckingIn, setIsCheckingIn] = useState(false);

  // Busy row states
  const [checkingOutId, setCheckingOutId] = useState<string | null>(null);
  const [verifyingPassCode, setVerifyingPassCode] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState("");
  const [isVerifyingCodeInput, setIsVerifyingCodeInput] = useState(false);

  const summary = useMemo(
    () => computeGateSummary(todayVisitors, gatePasses),
    [todayVisitors, gatePasses],
  );

  const loadForDateAndQuery = async (dateVal: string, queryVal: string) => {
    setIsLoading(true);
    try {
      const [list, freshTodayVisitors, freshPasses] = await Promise.all([
        getVisitors({ date: dateVal, query: queryVal }),
        dateVal === todayDhaka && !queryVal.trim()
          ? Promise.resolve(null)
          : getVisitors({ date: todayDhaka }),
        getTodayGatePasses(),
      ]);
      setVisitors(list);
      setTodayVisitors(freshTodayVisitors ?? list);
      setGatePasses(freshPasses);
    } catch (err) {
      console.error("Failed to refresh gate register:", err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleCheckIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsCheckingIn(true);
    setFeedback(null);
    try {
      const res = await registerVisitorCheckIn({
        name,
        phone,
        purpose,
        meetWith,
        notes,
      });
      if (res.success && res.data) {
        setName("");
        setPhone("");
        setPurpose(VISITOR_SUGGESTED_PURPOSES[0]);
        setMeetWith("");
        setNotes("");
        setSelectedDate(todayDhaka);
        setSearchQuery("");
        await loadForDateAndQuery(todayDhaka, "");
        setFeedback({
          type: "success",
          text: `ভিজিটর "${res.data.name}"-এর প্রবেশ সফলভাবে নথিভুক্ত হয়েছে।`,
        });
      } else {
        setFeedback({
          type: "error",
          text: res.error || "ভিজিটর এন্ট্রি সংরক্ষণ করা যায়নি।",
        });
      }
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "ভিজিটর এন্ট্রি সংরক্ষণ করা যায়নি।",
      });
    } finally {
      setIsCheckingIn(false);
    }
  };

  const handleCheckoutVisitor = async (entry: VisitorEntry) => {
    setCheckingOutId(entry.id);
    setFeedback(null);
    try {
      const res = await checkoutVisitor({ entryId: entry.id });
      if (res.success) {
        await loadForDateAndQuery(selectedDate, searchQuery);
        setFeedback({
          type: "success",
          text: `ভিজিটর "${entry.name}"-এর প্রস্থান নথিভুক্ত হয়েছে।`,
        });
      } else {
        setFeedback({
          type: "error",
          text: res.error || "প্রস্থান সংরক্ষণ করা যায়নি।",
        });
      }
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "প্রস্থান সংরক্ষণ করা যায়নি।",
      });
    } finally {
      setCheckingOutId(null);
    }
  };

  const handleVerifyGatePass = async (pass: StudentGatePassRecord) => {
    setVerifyingPassCode(pass.passCode);
    setFeedback(null);
    try {
      const res = await verifyAndCheckoutGatePass(pass.passCode);
      if (res.success) {
        const freshPasses = await getTodayGatePasses();
        setGatePasses(freshPasses);
        setFeedback({
          type: "success",
          text: `গেট পাস (${pass.passCode}) যাচাই ও ছাত্র প্রস্থান সম্পন্ন হয়েছে।`,
        });
      } else {
        setFeedback({
          type: "error",
          text: res.error || "গেট পাস যাচাই করা যায়নি।",
        });
      }
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "গেট পাস যাচাই করা যায়নি।",
      });
    } finally {
      setVerifyingPassCode(null);
    }
  };

  const handleVerifyByCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeGatePassCodeInput(codeInput);
    if (!normalized) {
      setFeedback({
        type: "error",
        text: "অনুগ্রহ করে গেট পাস কোড লিখুন (যেমন: GP-9288 বা 9288)।",
      });
      return;
    }

    setIsVerifyingCodeInput(true);
    setFeedback(null);
    try {
      const res = await verifyAndCheckoutGatePass(normalized);
      if (res.success) {
        setCodeInput("");
        const freshPasses = await getTodayGatePasses();
        setGatePasses(freshPasses);
        const verifiedCode = res.pass?.passCode || normalized;
        const studentLabel = res.pass?.studentName ? ` — ${res.pass.studentName}` : "";
        setFeedback({
          type: "success",
          text: `গেট পাস (${verifiedCode}${studentLabel}) যাচাই ও ছাত্র প্রস্থান সম্পন্ন হয়েছে।`,
        });
      } else {
        setFeedback({
          type: "error",
          text: res.error || "গেট পাস যাচাই করা যায়নি।",
        });
      }
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "গেট পাস যাচাই করা যায়নি।",
      });
    } finally {
      setIsVerifyingCodeInput(false);
    }
  };

  return (
    <div className="space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-teal-100 text-teal-700">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
              গেট পাস ও ভিজিটর রেজিস্টার
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            প্রতিষ্ঠানের মূল ফটকে বহিরাগত ভিজিটর প্রবেশ-প্রস্থান লগ ও আজকের শিক্ষার্থী গেট পাস যাচাই
          </p>
        </div>

        <button
          type="button"
          onClick={() => loadForDateAndQuery(selectedDate, searchQuery)}
          disabled={isLoading}
          className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 w-fit"
        >
          <RefreshCw className={`w-4 h-4 ${isLoading ? "animate-spin" : ""}`} />
          <span>রিফ্রেশ</span>
        </button>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          role="status"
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

      {/* Summary Chips */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-teal-50 text-teal-700">
            <Users className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-500">আজকের ভিজিটর মোট</p>
            <p className="text-xl font-black text-slate-900">
              {toBanglaNumber(summary.totalVisitorsToday)} জন
            </p>
          </div>
        </div>

        <div className="bg-emerald-50/70 rounded-2xl p-4 border border-emerald-200/80 shadow-xs flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-emerald-100 text-emerald-700">
            <LogIn className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs font-semibold text-emerald-700">এখন ভেতরে আছেন</p>
            <p className="text-xl font-black text-emerald-900">
              {toBanglaNumber(summary.currentlyInside)} জন
            </p>
          </div>
        </div>

        <div className="bg-amber-50/70 rounded-2xl p-4 border border-amber-200/80 shadow-xs flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-amber-100 text-amber-700">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs font-semibold text-amber-800">আজকের গেট পাস</p>
            <p className="text-xl font-black text-amber-950">
              {toBanglaNumber(summary.todayGatePasses)} টি
            </p>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2 bg-slate-200/70 p-1.5 rounded-2xl w-fit">
        <button
          type="button"
          onClick={() => setActiveTab("visitors")}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === "visitors"
              ? "bg-white text-teal-700 shadow-xs"
              : "text-slate-600 hover:text-slate-900"
          }`}
        >
          ভিজিটর রেজিস্টার ({toBanglaNumber(visitors.length)})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("gate_passes")}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === "gate_passes"
              ? "bg-white text-amber-700 shadow-xs"
              : "text-slate-600 hover:text-slate-900"
          }`}
        >
          আজকের গেট পাস ({toBanglaNumber(gatePasses.length)})
        </button>
      </div>

      {/* TAB 1: VISITOR REGISTER */}
      {activeTab === "visitors" && (
        <div className="space-y-6">
          {/* Check-in Form */}
          <form
            onSubmit={handleCheckIn}
            className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-5 space-y-4 text-xs"
          >
            <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
              <LogIn className="w-4 h-4 text-teal-700" />
              <h2 className="font-bold text-sm text-slate-900">নতুন ভিজিটর প্রবেশ (Check-in)</h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">ভিজিটরের নাম *</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="যেমন: মাওলানা ইব্রাহিম"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">মোবাইল নম্বর</label>
                <input
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="01XXXXXXXXX"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">উদ্দেশ্য *</label>
                <input
                  type="text"
                  required
                  list="visitor-purpose-list"
                  value={purpose}
                  onChange={(e) => setPurpose(e.target.value)}
                  placeholder="অভিভাবক সাক্ষাৎ, ভর্তি..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
                <datalist id="visitor-purpose-list">
                  {VISITOR_SUGGESTED_PURPOSES.map((p) => (
                    <option key={p} value={p} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">কার সাথে দেখা</label>
                <input
                  type="text"
                  value={meetWith}
                  onChange={(e) => setMeetWith(e.target.value)}
                  placeholder="যেমন: মুহতামিম / ছাত্র আব্দুল্লাহ"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="অতিরিক্ত মন্তব্য (ঐচ্ছিক)"
                className="flex-1 px-3 py-2 border border-slate-300 rounded-xl"
              />
              <button
                type="submit"
                disabled={isCheckingIn}
                className="px-5 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
              >
                {isCheckingIn ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <LogIn className="w-4 h-4" />
                )}
                <span>প্রবেশ নথিভুক্ত করুন</span>
              </button>
            </div>
          </form>

          {/* History Filter + List */}
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <label className="text-xs font-bold text-slate-600">তারিখ:</label>
                <input
                  type="date"
                  value={selectedDate}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSelectedDate(next);
                    loadForDateAndQuery(next, searchQuery);
                  }}
                  className="px-3 py-1.5 text-xs border border-slate-200 rounded-xl bg-slate-50 font-semibold"
                />
              </div>

              <div className="relative min-w-[220px] flex-1 max-w-sm">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    const nextQ = e.target.value;
                    setSearchQuery(nextQ);
                    loadForDateAndQuery(selectedDate, nextQ);
                  }}
                  placeholder="নাম, ফোন, উদ্দেশ্য বা সাক্ষাৎ খুঁজুন..."
                  className="w-full pl-9 pr-3 py-1.5 text-xs border border-slate-200 rounded-xl"
                />
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3">ভিজিটর</th>
                    <th className="px-4 py-3">উদ্দেশ্য ও সাক্ষাৎ</th>
                    <th className="px-4 py-3">প্রবেশ সময়</th>
                    <th className="px-4 py-3">প্রস্থান সময়</th>
                    <th className="px-4 py-3 text-center">অবস্থা</th>
                    <th className="px-4 py-3 text-right">অ্যাকশন</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visitors.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                        নির্বাচিত তারিখে কোনো ভিজিটর এন্ট্রি পাওয়া যায়নি।
                      </td>
                    </tr>
                  ) : (
                    visitors.map((v) => (
                      <tr key={v.id} className="hover:bg-slate-50/60">
                        <td className="px-4 py-3">
                          <div className="font-bold text-slate-900">{v.name}</div>
                          {v.phone && <div className="text-[11px] text-slate-500">{v.phone}</div>}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-800">{v.purpose}</div>
                          {v.meetWith && (
                            <div className="text-[11px] text-slate-500">সাক্ষাৎ: {v.meetWith}</div>
                          )}
                          {v.notes && (
                            <div className="text-[11px] text-slate-400 italic">{v.notes}</div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-700 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3.5 h-3.5 text-slate-400" />
                            {formatDhakaTime(v.entryTime)}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-slate-700 whitespace-nowrap">
                          {formatDhakaTime(v.exitTime)}
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                              v.status === "IN"
                                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                : "bg-slate-100 text-slate-600 border-slate-200"
                            }`}
                          >
                            {v.status === "IN" ? "ভেতরে (IN)" : "প্রস্থান (OUT)"}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          {v.status === "IN" ? (
                            <button
                              type="button"
                              disabled={checkingOutId === v.id}
                              onClick={() => handleCheckoutVisitor(v)}
                              className="px-3 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-semibold text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                            >
                              {checkingOutId === v.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <LogOut className="w-3.5 h-3.5" />
                              )}
                              <span>প্রস্থান (Check-out)</span>
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">সম্পন্ন</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: TODAY'S GATE PASSES (existing getTodayGatePasses + verifyAndCheckoutGatePass) */}
      {activeTab === "gate_passes" && (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
          <div className="p-4 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">আজকের শিক্ষার্থী গেট পাস তালিকা</h2>
              <p className="text-xs text-slate-500">
                শিক্ষার্থী প্রোফাইল থেকে ইস্যুকৃত আজকের গেট পাসসমূহ — কোড লিখে অথবা তালিকা থেকে যাচাই করে প্রস্থান সম্পন্ন করুন
              </p>
            </div>

            <form
              onSubmit={handleVerifyByCode}
              className="flex items-center gap-2 shrink-0"
            >
              <input
                type="text"
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
                placeholder="পাস কোড (GP-9288 বা 9288)"
                aria-label="গেট পাস কোড"
                className="w-48 sm:w-56 px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
              <button
                type="submit"
                disabled={isVerifyingCodeInput || !codeInput.trim()}
                className="px-3.5 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                {isVerifyingCodeInput ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <UserCheck className="w-3.5 h-3.5" />
                )}
                <span>যাচাই ও প্রস্থান</span>
              </button>
            </form>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">পাস কোড</th>
                  <th className="px-4 py-3">শিক্ষার্থী ও জামাত</th>
                  <th className="px-4 py-3">গ্রহণকারী (অভিভাবক)</th>
                  <th className="px-4 py-3 text-center">অবস্থা</th>
                  <th className="px-4 py-3 text-right">অ্যাকশন</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {gatePasses.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-slate-500">
                      আজকের জন্য কোনো শিক্ষার্থী গেট পাস ইস্যু করা হয়নি।
                    </td>
                  </tr>
                ) : (
                  gatePasses.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50/60">
                      <td className="px-4 py-3 font-mono font-bold text-slate-900">{p.passCode}</td>
                      <td className="px-4 py-3">
                        <div className="font-bold text-slate-900">{p.studentName}</div>
                        <div className="text-[11px] text-slate-500">
                          {p.className}
                          {p.studentRoll ? ` • রোল: ${toBanglaNumber(p.studentRoll)}` : ""}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-800">
                          {p.pickupPersonName} ({p.pickupPersonRelation})
                        </div>
                        {p.pickupPersonPhone && (
                          <div className="text-[11px] text-slate-500">{p.pickupPersonPhone}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                            p.status === "WAITING"
                              ? "bg-amber-50 text-amber-800 border-amber-200"
                              : p.status === "PICKED_UP"
                                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                : "bg-slate-100 text-slate-600 border-slate-200"
                          }`}
                        >
                          {p.status === "WAITING"
                            ? "অপেক্ষমাণ (WAITING)"
                            : p.status === "PICKED_UP"
                              ? `গৃহীত (${p.pickedUpAt || ""})`
                              : "বাতিল"}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        {p.status === "WAITING" ? (
                          <button
                            type="button"
                            disabled={verifyingPassCode === p.passCode}
                            onClick={() => handleVerifyGatePass(p)}
                            className="px-3 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            {verifyingPassCode === p.passCode ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <UserCheck className="w-3.5 h-3.5" />
                            )}
                            <span>যাচাই ও প্রস্থান</span>
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            {p.verifiedByTeacher || "সম্পন্ন"}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
