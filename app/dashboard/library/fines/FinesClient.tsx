"use client";

import { useState } from "react";
import {
  AlertCircle,
  Banknote,
  Ban,
  CheckCircle2,
  Loader2,
  Settings,
  X,
} from "lucide-react";
import {
  collectLibraryFine,
  saveLibraryFinePolicy,
  waiveLibraryFine,
} from "@/app/actions/library";
import {
  computeOverdueFine,
  type LibraryFinePolicy,
} from "@/lib/library/library-domain";
import { convertToBanglaNumber } from "@/lib/student-utils";

interface FineIssue {
  id: string;
  issue_date: string;
  due_date: string | null;
  return_date: string | null;
  status: string;
  fine_amount?: number | null;
  fine_status?: string | null;
  fine_paid_at?: string | null;
  fine_waived_reason?: string | null;
  books: {
    id?: string;
    title: string;
    author: string | null;
    barcode?: string | null;
  } | null;
  students: {
    id?: string;
    first_name: string;
    last_name: string;
    roll_number: string | null;
    classes: { name: string } | null;
  } | null;
}

interface FinesClientProps {
  initialIssues: FineIssue[];
  initialPolicy: LibraryFinePolicy;
}

export default function FinesClient({
  initialIssues,
  initialPolicy,
}: FinesClientProps) {
  const [issues, setIssues] = useState<FineIssue[]>(initialIssues);
  const [statusFilter, setStatusFilter] = useState<"DUE" | "PAID" | "WAIVED" | "ALL">("DUE");

  // Fine policy settings state
  const [finePerDay, setFinePerDay] = useState(String(initialPolicy.fine_per_day));
  const [graceDays, setGraceDays] = useState(String(initialPolicy.grace_days));
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [policyMsg, setPolicyMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Collect modal state
  const [collectTarget, setCollectTarget] = useState<FineIssue | null>(null);
  const [paymentMethod, setPaymentMethod] = useState("Cash");
  const [isCollecting, setIsCollecting] = useState(false);
  const [collectError, setCollectError] = useState<string | null>(null);

  // Waive modal state
  const [waiveTarget, setWaiveTarget] = useState<FineIssue | null>(null);
  const [waiveReason, setWaiveReason] = useState("");
  const [isWaiving, setIsWaiving] = useState(false);
  const [waiveError, setWaiveError] = useState<string | null>(null);

  const fineIssues = issues.filter((i) => {
    const st = String(i.fine_status || "NONE").toUpperCase();
    return st !== "NONE" || Number(i.fine_amount || 0) > 0;
  });

  const filtered = fineIssues.filter((i) => {
    const st = String(i.fine_status || "NONE").toUpperCase();
    return statusFilter === "ALL" || st === statusFilter;
  });

  const totalDue = fineIssues
    .filter((i) => String(i.fine_status || "").toUpperCase() === "DUE")
    .reduce((s, i) => s + Number(i.fine_amount || 0), 0);

  const totalPaid = fineIssues
    .filter((i) => String(i.fine_status || "").toUpperCase() === "PAID")
    .reduce((s, i) => s + Number(i.fine_amount || 0), 0);

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPolicy(true);
    setPolicyMsg(null);
    try {
      const res = await saveLibraryFinePolicy({
        fine_per_day: Number(finePerDay),
        grace_days: Number(graceDays),
      });
      if ("error" in res && res.error) {
        setPolicyMsg({ type: "err", text: res.error });
      } else {
        setPolicyMsg({
          type: "ok",
          text: "লাইব্রেরি জরিমানা নীতিমালা সফলভাবে সংরক্ষণ করা হয়েছে।",
        });
      }
    } catch (err: any) {
      setPolicyMsg({ type: "err", text: err?.message || "নীতিমালা সংরক্ষণ ব্যর্থ হয়েছে।" });
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleConfirmCollect = async () => {
    if (!collectTarget) return;
    setIsCollecting(true);
    setCollectError(null);
    try {
      const res = await collectLibraryFine(collectTarget.id, paymentMethod);
      if ("error" in res && res.error) {
        setCollectError(res.error);
      } else {
        setIssues((prev) =>
          prev.map((item) =>
            item.id === collectTarget.id
              ? {
                  ...item,
                  fine_status: "PAID",
                  fine_paid_at: ("finePaidAt" in res && res.finePaidAt) || new Date().toISOString(),
                }
              : item
          )
        );
        setCollectTarget(null);
      }
    } catch (err: any) {
      setCollectError(err?.message || "জরিমানা আদায় সম্পন্ন করা যায়নি।");
    } finally {
      setIsCollecting(false);
    }
  };

  const handleConfirmWaive = async () => {
    if (!waiveTarget) return;
    if (!waiveReason.trim()) {
      setWaiveError("জরিমানা মওকুফের কারণ উল্লেখ করা আবশ্যক।");
      return;
    }
    setIsWaiving(true);
    setWaiveError(null);
    try {
      const res = await waiveLibraryFine(waiveTarget.id, waiveReason.trim());
      if ("error" in res && res.error) {
        setWaiveError(res.error);
      } else {
        setIssues((prev) =>
          prev.map((item) =>
            item.id === waiveTarget.id
              ? {
                  ...item,
                  fine_status: "WAIVED",
                  fine_waived_reason: waiveReason.trim(),
                }
              : item
          )
        );
        setWaiveTarget(null);
        setWaiveReason("");
      }
    } catch (err: any) {
      setWaiveError(err?.message || "জরিমানা মওকুফ সম্পন্ন করা যায়নি।");
    } finally {
      setIsWaiving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Grid: Summary + Fine Policy Settings */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-1 space-y-4">
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-5">
            <p className="text-xs font-bold text-amber-800 uppercase">মোট বকেয়া জরিমানা (DUE)</p>
            <p className="text-2xl font-extrabold text-amber-900 font-mono mt-1">
              ৳{convertToBanglaNumber(totalDue)}
            </p>
          </div>
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-5">
            <p className="text-xs font-bold text-emerald-800 uppercase">মোট আদায়কৃত জরিমানা (PAID)</p>
            <p className="text-2xl font-extrabold text-emerald-900 font-mono mt-1">
              ৳{convertToBanglaNumber(totalPaid)}
            </p>
          </div>
        </div>

        <form
          onSubmit={handleSavePolicy}
          className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-4"
        >
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
            <Settings className="w-4 h-4 text-indigo-600" />
            <h2 className="text-sm font-bold text-slate-800">
              জরিমানা নীতিমালা সেটিংস (Fine Policy)
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-600 block">
                প্রতিদিন বিলম্ব জরিমানা (৳)
              </label>
              <input
                type="number"
                min="0"
                step="0.5"
                required
                value={finePerDay}
                onChange={(e) => setFinePerDay(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-600 block">
                গ্রেস পিরিয়ড (দিন)
              </label>
              <input
                type="number"
                min="0"
                max="365"
                step="1"
                required
                value={graceDays}
                onChange={(e) => setGraceDays(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              />
            </div>
          </div>

          {policyMsg && (
            <div
              className={`rounded-lg px-3 py-2 text-xs font-medium flex items-center gap-2 ${
                policyMsg.type === "ok"
                  ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                  : "bg-rose-50 text-rose-800 border border-rose-200"
              }`}
            >
              {policyMsg.type === "ok" ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{policyMsg.text}</span>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingPolicy}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold transition disabled:opacity-50 cursor-pointer"
            >
              {savingPolicy ? "সংরক্ষণ হচ্ছে..." : "নীতিমালা সংরক্ষণ করুন"}
            </button>
          </div>
        </form>
      </div>

      {/* Filter Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { key: "DUE", label: "বকেয়া (DUE)" },
            { key: "PAID", label: "আদায়কৃত (PAID)" },
            { key: "WAIVED", label: "মওকুফ (WAIVED)" },
            { key: "ALL", label: "সকল" },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setStatusFilter(tab.key)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
              statusFilter === tab.key
                ? "bg-slate-900 text-white border-slate-900"
                : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Fines Table */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-slate-600 font-medium border-b">
              <tr>
                <th className="px-5 py-3">শিক্ষার্থী</th>
                <th className="px-5 py-3">কিতাব</th>
                <th className="px-5 py-3 text-center">বিলম্ব (দিন)</th>
                <th className="px-5 py-3 text-right">জরিমানা</th>
                <th className="px-5 py-3 text-center">স্ট্যাটাস</th>
                <th className="px-5 py-3 text-right">পদক্ষেপ</th>
              </tr>
            </thead>
            <tbody className="divide-y text-slate-700">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-12 text-center text-slate-400">
                    এই তালিকায় কোনো জরিমানা রেকর্ড পাওয়া যায়নি।
                  </td>
                </tr>
              ) : (
                filtered.map((issue) => {
                  const st = String(issue.fine_status || "NONE").toUpperCase();
                  const calc = computeOverdueFine({
                    dueDate: issue.due_date,
                    returnDate: issue.return_date || "",
                    finePerDay: Number(finePerDay) || 0,
                    graceDays: Number(graceDays) || 0,
                  });
                  return (
                    <tr key={issue.id} className="hover:bg-slate-50/50 transition">
                      <td className="px-5 py-3.5">
                        <div className="font-bold text-slate-900">
                          {issue.students?.first_name} {issue.students?.last_name}
                        </div>
                        <div className="text-xs text-slate-500">
                          রোল: {issue.students?.roll_number ? convertToBanglaNumber(issue.students.roll_number) : "-"} |{" "}
                          {issue.students?.classes?.name || "অনির্ধারিত"}
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="font-semibold text-indigo-700">{issue.books?.title}</div>
                        <div className="text-xs text-slate-500">
                          ডেডলাইন: {issue.due_date ? convertToBanglaNumber(issue.due_date) : "-"} | ফেরত:{" "}
                          {issue.return_date ? convertToBanglaNumber(issue.return_date) : "-"}
                        </div>
                      </td>
                      <td className="px-5 py-3.5 text-center font-mono text-xs">
                        {convertToBanglaNumber(calc.daysLate)} দিন
                      </td>
                      <td className="px-5 py-3.5 text-right font-bold font-mono text-slate-900">
                        ৳{convertToBanglaNumber(Number(issue.fine_amount || 0))}
                      </td>
                      <td className="px-5 py-3.5 text-center">
                        {st === "PAID" ? (
                          <span className="inline-flex px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            আদায়কৃত
                          </span>
                        ) : st === "WAIVED" ? (
                          <span
                            className="inline-flex px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-700 border border-slate-200"
                            title={issue.fine_waived_reason || ""}
                          >
                            মওকুফ
                          </span>
                        ) : (
                          <span className="inline-flex px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200">
                            বকেয়া
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        {st === "DUE" ? (
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setCollectError(null);
                                setPaymentMethod("Cash");
                                setCollectTarget(issue);
                              }}
                              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition cursor-pointer"
                            >
                              আদায় করুন
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setWaiveError(null);
                                setWaiveReason("");
                                setWaiveTarget(issue);
                              }}
                              className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 rounded-lg text-xs font-bold transition cursor-pointer"
                            >
                              মওকুফ
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">
                            {st === "WAIVED" && issue.fine_waived_reason
                              ? issue.fine_waived_reason
                              : "সম্পন্ন"}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Collect Fine Modal */}
      {collectTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <div className="flex items-center gap-2 text-emerald-700 font-bold text-sm">
                <Banknote className="w-5 h-5" />
                <span>লাইব্রেরি জরিমানা আদায় নিশ্চিতকরণ</span>
              </div>
              <button
                type="button"
                disabled={isCollecting}
                onClick={() => setCollectTarget(null)}
                className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 text-xs space-y-1">
              <div>
                শিক্ষার্থী:{" "}
                <strong>
                  {collectTarget.students?.first_name} {collectTarget.students?.last_name}
                </strong>
              </div>
              <div>
                কিতাব: <strong>{collectTarget.books?.title}</strong>
              </div>
              <div>
                আদায়যোগ্য জরিমানা:{" "}
                <strong className="text-emerald-900 text-sm">
                  ৳{convertToBanglaNumber(Number(collectTarget.fine_amount || 0))}
                </strong>
              </div>
            </div>

            <div className="text-xs">
              <label className="font-semibold text-slate-700 block mb-1">পরিশোধের মাধ্যম</label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                disabled={isCollecting}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg"
              >
                <option value="Cash">নগদ (Cash)</option>
                <option value="bKash">বিকাশ (bKash)</option>
                <option value="Nagad">নগদ (Nagad)</option>
                <option value="Bank">ব্যাংক (Bank)</option>
              </select>
            </div>

            <p className="text-xs text-slate-500">
              আদায় নিশ্চিত করলে সাধারণ ফান্ডে জমা এবং জেনারেল লেজারে (Dr Cash—General / Cr Library Fine Income) স্বয়ংক্রিয়ভাবে এন্ট্রি যুক্ত হবে।
            </p>

            {collectError && (
              <div className="rounded-lg bg-rose-50 border border-rose-200 p-2.5 text-xs text-rose-800 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{collectError}</span>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t">
              <button
                type="button"
                disabled={isCollecting}
                onClick={() => setCollectTarget(null)}
                className="px-4 py-2 bg-slate-100 rounded-xl text-xs font-semibold text-slate-700 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="button"
                disabled={isCollecting}
                onClick={handleConfirmCollect}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {isCollecting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>আদায় নিশ্চিত করুন</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Waive Fine Modal */}
      {waiveTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <div className="flex items-center gap-2 text-rose-600 font-bold text-sm">
                <Ban className="w-5 h-5" />
                <span>লাইব্রেরি জরিমানা মওকুফ নিশ্চিতকরণ</span>
              </div>
              <button
                type="button"
                disabled={isWaiving}
                onClick={() => setWaiveTarget(null)}
                className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-xs space-y-1">
              <div>
                শিক্ষার্থী:{" "}
                <strong>
                  {waiveTarget.students?.first_name} {waiveTarget.students?.last_name}
                </strong>
              </div>
              <div>
                কিতাব: <strong>{waiveTarget.books?.title}</strong>
              </div>
              <div>
                মওকুফযোগ্য জরিমানা:{" "}
                <strong className="text-slate-900 text-sm">
                  ৳{convertToBanglaNumber(Number(waiveTarget.fine_amount || 0))}
                </strong>
              </div>
            </div>

            <div className="text-xs">
              <label className="font-semibold text-slate-700 block mb-1">
                মওকুফের কারণ <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                required
                value={waiveReason}
                onChange={(e) => setWaiveReason(e.target.value)}
                disabled={isWaiving}
                placeholder="উদা: অসুস্থতার কারণে মুহতামিম সাহেবের অনুমতিতে মওকুফ"
                className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500/20"
              />
            </div>

            {waiveError && (
              <div className="rounded-lg bg-rose-50 border border-rose-200 p-2.5 text-xs text-rose-800 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{waiveError}</span>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t">
              <button
                type="button"
                disabled={isWaiving}
                onClick={() => setWaiveTarget(null)}
                className="px-4 py-2 bg-slate-100 rounded-xl text-xs font-semibold text-slate-700 cursor-pointer"
              >
                ফিরে যান
              </button>
              <button
                type="button"
                disabled={isWaiving}
                onClick={handleConfirmWaive}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {isWaiving && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>মওকুফ নিশ্চিত করুন</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
