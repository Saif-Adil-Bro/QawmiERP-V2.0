"use client";

import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import {
  checkoutVisitor,
  generateDailyGatePass,
  getStudentSafetyAndHealth,
  getTodayGatePasses,
  getVisitors,
  registerVisitorCheckIn,
  verifyAndCheckoutGatePass,
} from "@/app/actions/child-safety";
import { getStudents } from "@/app/actions/students";
import {
  computeGateSummary,
  normalizeGatePassCodeInput,
  VISITOR_SUGGESTED_PURPOSES,
  type AuthorizedPickupPerson,
  type StudentGatePassRecord,
  type VisitorEntry,
} from "@/lib/child-safety-utils";
import { toBanglaNumber } from "@/lib/numberToBangla";

type TabId = "visitors" | "gate_passes";

type GateStudentOption = {
  id: string;
  name: string;
  roll?: string;
  className: string;
  studentIdLabel?: string;
};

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

  // Generate gate pass form state (F129: generate on the gate page itself,
  // reusing the existing generateDailyGatePass server action)
  const [isGenerateOpen, setIsGenerateOpen] = useState(false);
  const [gateStudents, setGateStudents] = useState<GateStudentOption[] | null>(null);
  const [isLoadingGateStudents, setIsLoadingGateStudents] = useState(false);
  const [studentQuery, setStudentQuery] = useState("");
  const [selectedStudentId, setSelectedStudentId] = useState("");
  const [pickups, setPickups] = useState<AuthorizedPickupPerson[]>([]);
  const [isLoadingPickups, setIsLoadingPickups] = useState(false);
  const [selectedPickupId, setSelectedPickupId] = useState("");
  const [passNotes, setPassNotes] = useState("");
  const [isGeneratingPass, setIsGeneratingPass] = useState(false);
  const [generatedPass, setGeneratedPass] = useState<StudentGatePassRecord | null>(null);

  const selectedStudent = useMemo(
    () => gateStudents?.find((s) => s.id === selectedStudentId) ?? null,
    [gateStudents, selectedStudentId],
  );
  const filteredGateStudents = useMemo(() => {
    const q = studentQuery.trim();
    if (!q) return gateStudents ?? [];
    return (gateStudents ?? []).filter((s) =>
      `${s.name} ${s.studentIdLabel ?? ""} ${s.roll ?? ""} ${s.className}`
        .toLowerCase()
        .includes(q.toLowerCase()),
    );
  }, [gateStudents, studentQuery]);
  const selectedPickup = useMemo(
    () => pickups.find((p) => p.id === selectedPickupId) ?? null,
    [pickups, selectedPickupId],
  );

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

  const toggleGenerateForm = async () => {
    const next = !isGenerateOpen;
    setIsGenerateOpen(next);
    if (next && gateStudents === null) {
      setIsLoadingGateStudents(true);
      try {
        const list = await getStudents({ lite: true });
        setGateStudents(
          (Array.isArray(list) ? list : []).map((s: any) => ({
            id: String(s.id),
            name: `${s.first_name ?? ""} ${s.last_name ?? ""}`.trim(),
            roll: s.roll_number ? String(s.roll_number) : undefined,
            className: String(
              s.class_name || (Array.isArray(s.classes) ? s.classes[0]?.name : s.classes?.name) || "",
            ),
            studentIdLabel: s.student_id_formatted ? String(s.student_id_formatted) : undefined,
          })),
        );
      } catch (err) {
        console.error("Failed to load students for gate pass:", err);
        setFeedback({ type: "error", text: "শিক্ষার্থীর তালিকা লোড করা যায়নি।" });
      } finally {
        setIsLoadingGateStudents(false);
      }
    }
  };

  const handleSelectGateStudent = async (studentId: string) => {
    setSelectedStudentId(studentId);
    setSelectedPickupId("");
    setPickups([]);
    setGeneratedPass(null);
    if (!studentId) return;
    setIsLoadingPickups(true);
    try {
      const res = await getStudentSafetyAndHealth(studentId);
      setPickups(res.authorizedPickups ?? []);
    } catch (err) {
      console.error("Failed to load authorized pickups:", err);
      setFeedback({ type: "error", text: "অনুমোদিত পিক-আপ তালিকা লোড করা যায়নি।" });
    } finally {
      setIsLoadingPickups(false);
    }
  };

  const handleGenerateGatePass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStudent || !selectedPickup) {
      setFeedback({
        type: "error",
        text: "শিক্ষার্থী ও গ্রহণকারী — দুটোই বাছাই করুন।",
      });
      return;
    }
    setIsGeneratingPass(true);
    setFeedback(null);
    try {
      const alreadyWaiting = gatePasses.some(
        (p) =>
          p.studentId === selectedStudent.id &&
          p.pickupPersonPhone === selectedPickup.phone &&
          p.status === "WAITING",
      );
      const res = await generateDailyGatePass({
        studentId: selectedStudent.id,
        studentName: selectedStudent.name,
        studentRoll: selectedStudent.roll,
        className: selectedStudent.className,
        pickupPerson: {
          name: selectedPickup.name,
          relation: selectedPickup.relation,
          phone: selectedPickup.phone,
          photoUrl: selectedPickup.photoUrl,
        },
        notes: passNotes.trim() || undefined,
      });
      if (res.success && res.data) {
        setGeneratedPass(res.data);
        const freshPasses = await getTodayGatePasses();
        setGatePasses(freshPasses);
        setFeedback({
          type: "success",
          text: alreadyWaiting
            ? `এই শিক্ষার্থীর আজকের পাস আগেই তৈরি আছে — কোড ${res.data.passCode}।`
            : `গেট পাস তৈরি হয়েছে — কোড ${res.data.passCode} (${selectedStudent.name})।`,
        });
      } else {
        setFeedback({
          type: "error",
          text: res.error || "গেট পাস তৈরি করা যায়নি।",
        });
      }
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "গেট পাস তৈরি করা যায়নি।",
      });
    } finally {
      setIsGeneratingPass(false);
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
        <div className="space-y-6">
          {/* Generate form (F129): issue a pass right here at the gate */}
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
            <button
              type="button"
              onClick={toggleGenerateForm}
              aria-expanded={isGenerateOpen}
              className="w-full p-4 flex items-center justify-between gap-3 text-left cursor-pointer hover:bg-slate-50/60"
            >
              <span className="flex items-center gap-2">
                <span className="p-2 rounded-xl bg-amber-100 text-amber-700">
                  <Plus className="w-4 h-4" />
                </span>
                <span>
                  <span className="block text-sm font-bold text-slate-900">নতুন গেট পাস তৈরি করুন</span>
                  <span className="block text-xs text-slate-500">
                    শিক্ষার্থী বাছুন, তার অনুমোদিত গ্রহণকারী বাছুন — পাসের কোড এখানেই পেয়ে যাবেন
                  </span>
                </span>
              </span>
              <span className="text-xs font-bold text-amber-700 whitespace-nowrap">
                {isGenerateOpen ? "লুকান" : "ফর্ম খুলুন"}
              </span>
            </button>

            {isGenerateOpen && (
              <form onSubmit={handleGenerateGatePass} className="border-t border-slate-100 p-4 sm:p-5 space-y-4 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="font-semibold text-slate-700 block mb-1">শিক্ষার্থী খুঁজুন *</label>
                    <input
                      type="text"
                      value={studentQuery}
                      onChange={(e) => setStudentQuery(e.target.value)}
                      placeholder="নাম, আইডি বা রোল লিখুন..."
                      disabled={isLoadingGateStudents}
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                    />
                  </div>
                  <div>
                    <label className="font-semibold text-slate-700 block mb-1">শিক্ষার্থী বাছুন *</label>
                    <select
                      value={selectedStudentId}
                      onChange={(e) => handleSelectGateStudent(e.target.value)}
                      disabled={isLoadingGateStudents}
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                    >
                      <option value="">
                        {isLoadingGateStudents ? "তালিকা লোড হচ্ছে..." : "— শিক্ষার্থী বাছুন —"}
                      </option>
                      {filteredGateStudents.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                          {s.studentIdLabel ? ` (${s.studentIdLabel})` : ""}
                          {s.className ? ` — ${s.className}` : ""}
                        </option>
                      ))}
                    </select>
                    {!isLoadingGateStudents && studentQuery.trim() && filteredGateStudents.length === 0 && (
                      <p className="text-[11px] text-slate-500 mt-1">খোঁজার সাথে মিলে এমন কোনো শিক্ষার্থী পাওয়া যায়নি।</p>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="font-semibold text-slate-700 block mb-1">গ্রহণকারী (অনুমোদিত পিক-আপ) *</label>
                    <select
                      value={selectedPickupId}
                      onChange={(e) => setSelectedPickupId(e.target.value)}
                      disabled={!selectedStudentId || isLoadingPickups || pickups.length === 0}
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                    >
                      <option value="">
                        {!selectedStudentId
                          ? "— আগে শিক্ষার্থী বাছুন —"
                          : isLoadingPickups
                            ? "তালিকা লোড হচ্ছে..."
                            : pickups.length === 0
                              ? "— অনুমোদিত কেউ নেই —"
                              : "— গ্রহণকারী বাছুন —"}
                      </option>
                      {pickups.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.relation}) — {p.phone}
                        </option>
                      ))}
                    </select>
                    {selectedStudentId && !isLoadingPickups && pickups.length === 0 && (
                      <p className="text-[11px] text-amber-700 mt-1">
                        এই শিক্ষার্থীর অনুমোদিত পিক-আপ তালিকা খালি — প্রথমে তার প্রোফাইলের শিশু নিরাপত্তা ট্যাব থেকে
                        গ্রহণকারী যোগ করুন।
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="font-semibold text-slate-700 block mb-1">মন্তব্য (ঐচ্ছিক)</label>
                    <input
                      type="text"
                      value={passNotes}
                      onChange={(e) => setPassNotes(e.target.value)}
                      placeholder="যেমন: জরুরি ছুটি, ডাক্তারের কাছে যাবে"
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                    />
                  </div>
                </div>

                {generatedPass && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-[11px] font-bold text-amber-800">তৈরি পাসের কোড — গ্রহণকারীকে জানিয়ে দিন</p>
                      <p className="text-lg font-black font-mono text-amber-950">{generatedPass.passCode}</p>
                      <p className="text-[11px] text-amber-800">
                        {generatedPass.studentName} • {generatedPass.pickupPersonName} ({generatedPass.pickupPersonRelation})
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setGeneratedPass(null)}
                      className="text-amber-800 opacity-70 hover:opacity-100 cursor-pointer"
                      aria-label="তৈরি পাসের তথ্য লুকান"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                <div>
                  <button
                    type="submit"
                    disabled={isGeneratingPass || !selectedStudent || !selectedPickup}
                    className="px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {isGeneratingPass ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Plus className="w-4 h-4" />
                    )}
                    <span>গেট পাস তৈরি করুন</span>
                  </button>
                </div>
              </form>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
          <div className="p-4 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">আজকের শিক্ষার্থী গেট পাস তালিকা</h2>
              <p className="text-xs text-slate-500">
                উপরের ফর্ম থেকে নতুন পাস তৈরি করুন, অথবা কোড লিখে কিংবা তালিকা থেকে যাচাই করে প্রস্থান সম্পন্ন করুন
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
                      আজকের জন্য কোনো শিক্ষার্থী গেট পাস ইস্যু করা হয়নি — উপরের ফর্ম থেকে তৈরি করুন।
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
        </div>
      )}
    </div>
  );
}
