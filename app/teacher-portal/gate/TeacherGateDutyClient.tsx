"use client";

import React, { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  X,
} from "lucide-react";
import {
  getTeacherTodayGatePasses,
  verifyAndCheckoutGatePassAsTeacher,
} from "@/app/actions/child-safety";
import {
  normalizeGatePassCodeInput,
  type StudentGatePassRecord,
} from "@/lib/child-safety-utils";
import { toBanglaNumber } from "@/lib/numberToBangla";

export default function TeacherGateDutyClient({
  todayDhaka,
  teacherName,
  initialGatePasses,
}: {
  todayDhaka: string;
  teacherName: string;
  initialGatePasses: StudentGatePassRecord[];
}) {
  const [gatePasses, setGatePasses] =
    useState<StudentGatePassRecord[]>(initialGatePasses);
  const [codeInput, setCodeInput] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isVerifyingCodeInput, setIsVerifyingCodeInput] = useState(false);
  const [verifyingPassCode, setVerifyingPassCode] = useState<string | null>(
    null,
  );
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const waitingCount = gatePasses.filter((p) => p.status === "WAITING").length;
  const pickedUpCount = gatePasses.filter(
    (p) => p.status === "PICKED_UP",
  ).length;

  const refreshPasses = async () => {
    setIsRefreshing(true);
    try {
      const fresh = await getTeacherTodayGatePasses();
      setGatePasses(fresh);
    } catch (err) {
      console.error("Failed to refresh teacher gate passes:", err);
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleVerifyCodeSubmit = async (e: React.FormEvent) => {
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
      const res = await verifyAndCheckoutGatePassAsTeacher(normalized);
      if (res.success) {
        setCodeInput("");
        const fresh = await getTeacherTodayGatePasses();
        setGatePasses(fresh);
        const verifiedCode = res.pass?.passCode || normalized;
        const studentLabel = res.pass?.studentName
          ? ` — ${res.pass.studentName}`
          : "";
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

  const handleVerifyRow = async (pass: StudentGatePassRecord) => {
    setVerifyingPassCode(pass.passCode);
    setFeedback(null);
    try {
      const res = await verifyAndCheckoutGatePassAsTeacher(pass.passCode);
      if (res.success) {
        const fresh = await getTeacherTodayGatePasses();
        setGatePasses(fresh);
        setFeedback({
          type: "success",
          text: `গেট পাস (${pass.passCode} — ${pass.studentName}) যাচাই ও ছাত্র প্রস্থান সম্পন্ন হয়েছে।`,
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

  return (
    <div className="space-y-6 pb-10">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-emerald-100 text-emerald-700">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
              গেট ডিউটি ও পাস যাচাই
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            তারিখ: {toBanglaNumber(todayDhaka)} • দায়িত্বরত উস্তাদ:{" "}
            <span className="font-semibold text-slate-700">{teacherName}</span>
          </p>
        </div>

        <button
          type="button"
          onClick={refreshPasses}
          disabled={isRefreshing}
          className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 w-fit"
        >
          <RefreshCw
            className={`w-4 h-4 ${isRefreshing ? "animate-spin" : ""}`}
          />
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

      {/* Summary Strip */}
      <div className="grid grid-cols-3 gap-3">
        <div className="bg-white rounded-2xl p-3.5 border border-slate-200/80 shadow-xs">
          <p className="text-[11px] font-semibold text-slate-500">আজকের মোট পাস</p>
          <p className="text-lg sm:text-xl font-black text-slate-900">
            {toBanglaNumber(gatePasses.length)} টি
          </p>
        </div>
        <div className="bg-amber-50/70 rounded-2xl p-3.5 border border-amber-200/80 shadow-xs">
          <p className="text-[11px] font-semibold text-amber-800">অপেক্ষমাণ</p>
          <p className="text-lg sm:text-xl font-black text-amber-950">
            {toBanglaNumber(waitingCount)} টি
          </p>
        </div>
        <div className="bg-emerald-50/70 rounded-2xl p-3.5 border border-emerald-200/80 shadow-xs">
          <p className="text-[11px] font-semibold text-emerald-700">গৃহীত</p>
          <p className="text-lg sm:text-xl font-black text-emerald-900">
            {toBanglaNumber(pickedUpCount)} টি
          </p>
        </div>
      </div>

      {/* Gate Passes Card with Code-Entry Verification Box */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              আজকের শিক্ষার্থী গেট পাস তালিকা
            </h2>
            <p className="text-xs text-slate-500">
              পাস কোড লিখে অথবা তালিকা থেকে যাচাই করে শিক্ষার্থীর প্রস্থান সম্পন্ন করুন
            </p>
          </div>

          <form
            onSubmit={handleVerifyCodeSubmit}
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
                  <td
                    colSpan={5}
                    className="px-4 py-10 text-center text-slate-500"
                  >
                    আজকের জন্য কোনো শিক্ষার্থী গেট পাস ইস্যু করা হয়নি।
                  </td>
                </tr>
              ) : (
                gatePasses.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/60">
                    <td className="px-4 py-3 font-mono font-bold text-slate-900">
                      {p.passCode}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900">
                        {p.studentName}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {p.className}
                        {p.studentRoll
                          ? ` • রোল: ${toBanglaNumber(p.studentRoll)}`
                          : ""}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-800">
                        {p.pickupPersonName} ({p.pickupPersonRelation})
                      </div>
                      {p.pickupPersonPhone && (
                        <div className="text-[11px] text-slate-500">
                          {p.pickupPersonPhone}
                        </div>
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
                          onClick={() => handleVerifyRow(p)}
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
  );
}
