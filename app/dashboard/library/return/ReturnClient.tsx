"use client";

import { toDhakaDateString } from "@/lib/date-utils";
import { useState } from "react";
import Link from "next/link";
import {
  BookDown,
  Search,
  CheckCircle,
  AlertTriangle,
  ScanBarcode,
  AlertCircle,
  X,
  Banknote,
  Loader2,
} from "lucide-react";
import { returnBook } from "@/app/actions/library";
import { convertToBanglaNumber } from "@/lib/student-utils";
import {
  computeOverdueFine,
  resolveScannedReturnCandidates,
  type LibraryFinePolicy,
} from "@/lib/library/library-domain";

interface ScannableBookItem {
  id: string;
  title: string;
  author: string | null;
  barcode?: string | null;
}

interface BookIssue {
  id: string;
  book_id: string;
  issue_date: string;
  due_date: string | null;
  return_date: string | null;
  status: string;
  fine_amount?: number | null;
  fine_status?: string | null;
  books: {
    id?: string;
    title: string;
    author: string | null;
    barcode?: string | null;
  } | null;
  students: {
    first_name: string;
    last_name: string;
    roll_number: string | null;
    classes: {
      name: string;
    } | null;
  } | null;
}

interface ReturnClientProps {
  initialIssues: BookIssue[];
  books: ScannableBookItem[];
  finePolicy: LibraryFinePolicy;
}

export default function ReturnClient({
  initialIssues,
  books,
  finePolicy,
}: ReturnClientProps) {
  const [issues, setIssues] = useState<BookIssue[]>(initialIssues);
  const [searchTerm, setSearchTerm] = useState("");

  // Barcode scan state
  const [scanCode, setScanCode] = useState("");
  const [scanError, setScanError] = useState<string | null>(null);
  const [candidateIssues, setCandidateIssues] = useState<{
    bookTitle: string;
    barcode: string;
    issues: BookIssue[];
  } | null>(null);

  // Return Confirmation Modal state (replaces native confirm())
  const [confirmIssue, setConfirmIssue] = useState<BookIssue | null>(null);
  const [paymentMethod, setPaymentMethod] = useState("Cash");
  const [isReturning, setIsReturning] = useState(false);
  const [returnError, setReturnError] = useState<string | null>(null);
  const [returnBanner, setReturnBanner] = useState<string | null>(null);

  const todayStr = toDhakaDateString();

  // Currently issued books (Pending return)
  const pendingIssues = issues.filter((issue) => issue.status === "Issued");
  // Returned books
  const returnedIssues = issues.filter((issue) => issue.status === "Returned");

  const openReturnConfirm = (issue: BookIssue) => {
    setReturnError(null);
    setPaymentMethod("Cash");
    setConfirmIssue(issue);
  };

  const handleBarcodeScan = () => {
    const raw = scanCode.trim();
    if (!raw) return;
    setScanError(null);
    setCandidateIssues(null);

    const resolved = resolveScannedReturnCandidates(books, pendingIssues, raw);
    if (resolved.status === "not_found") {
      setScanError(`"${raw}" কোডে কোনো কিতাব পাওয়া যায়নি।`);
      return;
    }
    if (resolved.status === "no_active_issue") {
      setScanError(`"${resolved.book.title}" কিতাবটির কোনো সক্রিয় (Issued) রেকর্ড পাওয়া যায়নি।`);
      return;
    }
    if (resolved.status === "single") {
      setScanCode("");
      openReturnConfirm(resolved.issue);
      return;
    }
    if (resolved.status === "multiple") {
      setScanCode("");
      setCandidateIssues({
        bookTitle: resolved.book.title,
        barcode: resolved.book.barcode || raw,
        issues: resolved.issues,
      });
    }
  };

  const handleConfirmReturn = async (collectFineNow: boolean) => {
    if (!confirmIssue) return;
    setIsReturning(true);
    setReturnError(null);

    try {
      const res = await returnBook(confirmIssue.id, {
        collectFineNow,
        paymentMethod,
      });
      if ("error" in res && res.error) {
        setReturnError(res.error);
      } else {
        const retDate = ("returnDate" in res && res.returnDate) || todayStr;
        const fineAmt = ("fineAmount" in res && Number(res.fineAmount || 0)) || 0;
        const fineSt = ("fineStatus" in res && res.fineStatus) || (fineAmt > 0 ? "DUE" : "NONE");

        setIssues((prev) =>
          prev.map((item) =>
            item.id === confirmIssue.id
              ? {
                  ...item,
                  status: "Returned",
                  return_date: retDate,
                  fine_amount: fineAmt,
                  fine_status: fineSt,
                }
              : item
          )
        );
        setCandidateIssues(null);
        setConfirmIssue(null);
        if ("warning" in res && res.warning) {
          setReturnBanner(res.warning);
        } else if (fineAmt > 0 && fineSt === "PAID") {
          setReturnBanner(
            `কিতাব ফেরত নেওয়া হয়েছে এবং ৳${convertToBanglaNumber(fineAmt)} বিলম্ব জরিমানা আদায় সম্পন্ন হয়েছে।`
          );
        } else if (fineAmt > 0) {
          setReturnBanner(
            `কিতাব ফেরত নেওয়া হয়েছে। ৳${convertToBanglaNumber(fineAmt)} জরিমানা বকেয়া (DUE) হিসেবে সংরক্ষিত হয়েছে।`
          );
        } else {
          setReturnBanner("কিতাব সফলভাবে ফেরত নেওয়া হয়েছে।");
        }
      }
    } catch (err: any) {
      setReturnError(err?.message || "একটি ত্রুটি ঘটেছে। পুনরায় চেষ্টা করুন।");
    } finally {
      setIsReturning(false);
    }
  };

  // Filtering pending issues
  const filteredPending = pendingIssues.filter((issue) => {
    const studentName = `${issue.students?.first_name || ""} ${issue.students?.last_name || ""}`.toLowerCase();
    const roll = (issue.students?.roll_number || "").toLowerCase();
    const bookTitle = (issue.books?.title || "").toLowerCase();
    const barcode = (issue.books?.barcode || "").toLowerCase();
    const search = searchTerm.toLowerCase();

    return (
      studentName.includes(search) ||
      roll.includes(search) ||
      bookTitle.includes(search) ||
      barcode.includes(search)
    );
  });

  const confirmFine = confirmIssue
    ? computeOverdueFine({
        dueDate: confirmIssue.due_date,
        returnDate: todayStr,
        finePerDay: finePolicy.fine_per_day,
        graceDays: finePolicy.grace_days,
      })
    : null;

  return (
    <div className="space-y-6">
      {returnBanner && (
        <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs font-semibold text-emerald-800 flex items-center justify-between gap-3">
          <span>{returnBanner}</span>
          <button
            type="button"
            onClick={() => setReturnBanner(null)}
            className="text-emerald-700 hover:text-emerald-900 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Prominent Barcode Scan Input + Search Bar */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-indigo-50/70 border border-indigo-200 rounded-xl p-4 space-y-2">
          <label className="text-xs font-bold text-indigo-900 flex items-center gap-1.5">
            <ScanBarcode className="w-4 h-4 text-indigo-600" />
            বারকোড স্ক্যান করে দ্রুত ফেরত নিন (USB স্ক্যানার বা কোড লিখুন)
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={scanCode}
              onChange={(e) => setScanCode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleBarcodeScan();
                }
              }}
              placeholder="যেমন: LIB-0001 (স্ক্যান করে Enter চাপুন)"
              className="flex-1 px-3 py-2 bg-white border border-indigo-200 rounded-lg text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
            />
            <button
              type="button"
              onClick={handleBarcodeScan}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold transition cursor-pointer"
            >
              খুঁজুন
            </button>
          </div>
          {scanError && (
            <div className="text-xs font-semibold text-rose-700 flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{scanError}</span>
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between gap-2">
          <label className="text-xs font-bold text-slate-600">ম্যানুয়াল অনুসন্ধান</label>
          <div className="relative">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              placeholder="শিক্ষার্থী, রোল, কিতাব বা বারকোড দিয়ে খুঁজুন..."
              className="w-full pl-9 pr-4 py-2 border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
        </div>
      </div>

      {/* Multi-copy Candidate Picker (never guesses when >1 copy is out) */}
      {candidateIssues && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-amber-900">
                একাধিক কপি ইস্যু আছে — &ldquo;{candidateIssues.bookTitle}&rdquo; ({candidateIssues.barcode})
              </h3>
              <p className="text-xs text-amber-800">
                সঠিক শিক্ষার্থী নির্বাচন করে ফেরত প্রক্রিয়া সম্পন্ন করুন:
              </p>
            </div>
            <button
              type="button"
              onClick={() => setCandidateIssues(null)}
              className="text-amber-700 hover:text-amber-900 p-1 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {candidateIssues.issues.map((cand) => (
              <button
                key={cand.id}
                type="button"
                onClick={() => openReturnConfirm(cand)}
                className="text-left bg-white hover:bg-emerald-50 border border-amber-200 hover:border-emerald-300 rounded-xl p-3 transition flex items-center justify-between cursor-pointer"
              >
                <div>
                  <div className="font-bold text-sm text-slate-900">
                    {cand.students?.first_name} {cand.students?.last_name}
                  </div>
                  <div className="text-xs text-slate-500">
                    রোল: {cand.students?.roll_number ? convertToBanglaNumber(cand.students.roll_number) : "-"} | ডেডলাইন:{" "}
                    {cand.due_date ? convertToBanglaNumber(cand.due_date) : "-"}
                  </div>
                </div>
                <span className="px-2.5 py-1 bg-emerald-600 text-white rounded-lg text-xs font-bold">
                  নির্বাচন করুন
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Pending Returns (ইস্যু করা কিতাবসমূহ) */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-800 flex items-center">
            <BookDown className="w-5 h-5 mr-2 text-emerald-600" />
            ইস্যু করা আছে (ফেরত নেওয়ার অপেক্ষমাণ)
          </h2>
          <Link
            href="/dashboard/library/fines"
            className="text-xs font-bold text-indigo-600 hover:underline flex items-center gap-1"
          >
            <Banknote className="w-3.5 h-3.5" />
            বকেয়া জরিমানা ও নীতিমালা
          </Link>
        </div>

        <div className="bg-white border rounded-xl shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-slate-600 font-medium border-b">
                <tr>
                  <th className="px-6 py-3.5">শিক্ষার্থী</th>
                  <th className="px-6 py-3.5">কিতাব</th>
                  <th className="px-6 py-3.5 text-center">ইস্যুর তারিখ</th>
                  <th className="px-6 py-3.5 text-center">ফেরতের ডেডলাইন</th>
                  <th className="px-6 py-3.5 text-center">অবস্থা / আনুমানিক জরিমানা</th>
                  <th className="px-6 py-3.5 text-right">পদক্ষেপ</th>
                </tr>
              </thead>
              <tbody className="divide-y text-slate-700">
                {filteredPending.length > 0 ? (
                  filteredPending.map((issue) => {
                    const finePreview = computeOverdueFine({
                      dueDate: issue.due_date,
                      returnDate: todayStr,
                      finePerDay: finePolicy.fine_per_day,
                      graceDays: finePolicy.grace_days,
                    });
                    const isOverdue = finePreview.daysLate > 0;
                    return (
                      <tr key={issue.id} className="hover:bg-slate-50/50 transition">
                        <td className="px-6 py-4">
                          <div className="font-bold text-slate-900">
                            {issue.students?.first_name} {issue.students?.last_name}
                          </div>
                          <div className="text-xs text-slate-500 font-medium mt-0.5">
                            রোল: {issue.students?.roll_number ? convertToBanglaNumber(issue.students.roll_number) : "-"} | ক্লাস:{" "}
                            {issue.students?.classes?.name || "অনির্ধারিত"}
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="font-semibold text-indigo-700">{issue.books?.title}</div>
                          <div className="text-xs text-slate-500">
                            {issue.books?.barcode && (
                              <span className="font-mono font-bold text-slate-700 mr-1.5">
                                [{issue.books.barcode}]
                              </span>
                            )}
                            {issue.books?.author || ""}
                          </div>
                        </td>
                        <td className="px-6 py-4 text-center font-mono text-xs">
                          {convertToBanglaNumber(issue.issue_date)}
                        </td>
                        <td className="px-6 py-4 text-center font-mono text-xs">
                          {issue.due_date ? convertToBanglaNumber(issue.due_date) : "-"}
                        </td>
                        <td className="px-6 py-4 text-center">
                          {isOverdue ? (
                            <div className="inline-flex flex-col items-center gap-0.5">
                              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-100">
                                <AlertTriangle className="w-3.5 h-3.5 mr-1" />
                                {convertToBanglaNumber(finePreview.daysLate)} দিন বিলম্ব
                              </span>
                              {finePreview.fineAmount > 0 && (
                                <span className="text-[11px] font-bold text-rose-700 font-mono">
                                  জরিমানা: ৳{convertToBanglaNumber(finePreview.fineAmount)}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-blue-50 text-blue-700 border border-blue-100">
                              নির্ধারিত সময়ের মধ্যে
                            </span>
                          )}
                        </td>
                        <td className="px-6 py-4 text-right">
                          <button
                            type="button"
                            onClick={() => openReturnConfirm(issue)}
                            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-lg transition hover:shadow shadow-sm active:scale-95 cursor-pointer"
                          >
                            ফেরত নিন
                          </button>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={6} className="px-6 py-12 text-center text-slate-500">
                      ফেরত নেওয়ার মতো কোনো কিতাব এই মুহূর্তে খালি নেই।
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Recently Returned List */}
      <div className="space-y-4 pt-4">
        <h2 className="text-lg font-bold text-slate-800 flex items-center">
          <CheckCircle className="w-5 h-5 mr-2 text-indigo-600" />
          সম্প্রতি ফেরত এসেছে (ইতিহাস)
        </h2>

        <div className="bg-white border rounded-xl shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-slate-600 font-medium border-b">
                <tr>
                  <th className="px-6 py-3.5">শিক্ষার্থী</th>
                  <th className="px-6 py-3.5">কিতাব</th>
                  <th className="px-6 py-3.5 text-center">ইস্যুর তারিখ</th>
                  <th className="px-6 py-3.5 text-center">ফেরতের তারিখ</th>
                  <th className="px-6 py-3.5 text-center">অবস্থা ও জরিমানা</th>
                </tr>
              </thead>
              <tbody className="divide-y text-slate-700">
                {returnedIssues.length > 0 ? (
                  returnedIssues.slice(0, 10).map((issue) => {
                    const fineSt = String(issue.fine_status || "NONE").toUpperCase();
                    const fineAmt = Number(issue.fine_amount || 0);
                    return (
                      <tr key={issue.id} className="bg-slate-50/20 hover:bg-slate-50/50 transition">
                        <td className="px-6 py-4">
                          <div className="font-semibold text-slate-800">
                            {issue.students?.first_name} {issue.students?.last_name}
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5">
                            রোল: {issue.students?.roll_number ? convertToBanglaNumber(issue.students.roll_number) : "-"} | ক্লাস:{" "}
                            {issue.students?.classes?.name || "অনির্ধারিত"}
                          </div>
                        </td>
                        <td className="px-6 py-4">
                          <div className="font-semibold text-slate-800">{issue.books?.title}</div>
                        </td>
                        <td className="px-6 py-4 text-center font-mono text-xs text-slate-500">
                          {convertToBanglaNumber(issue.issue_date)}
                        </td>
                        <td className="px-6 py-4 text-center font-mono text-xs font-bold text-emerald-600">
                          {issue.return_date ? convertToBanglaNumber(issue.return_date) : "-"}
                        </td>
                        <td className="px-6 py-4 text-center">
                          <div className="flex flex-wrap items-center justify-center gap-1.5">
                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                              ফেরত এসেছে
                            </span>
                            {fineSt === "DUE" && fineAmt > 0 && (
                              <Link
                                href="/dashboard/library/fines"
                                className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800 hover:underline"
                              >
                                বকেয়া ৳{convertToBanglaNumber(fineAmt)}
                              </Link>
                            )}
                            {fineSt === "PAID" && fineAmt > 0 && (
                              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-100 text-indigo-800">
                                জরিমানা আদায় ৳{convertToBanglaNumber(fineAmt)}
                              </span>
                            )}
                            {fineSt === "WAIVED" && (
                              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-200 text-slate-700">
                                জরিমানা মওকুফ
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={5} className="px-6 py-12 text-center text-slate-500">
                      কোনো ফেরতের রেকর্ড পাওয়া যায়নি।
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* In-App Return Confirmation Modal (shows computed fine BEFORE saving) */}
      {confirmIssue && confirmFine && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/75 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <div className="flex items-center gap-2 text-emerald-700 font-bold text-sm">
                <BookDown className="w-5 h-5" />
                <span>কিতাব ফেরত নিশ্চিতকরণ</span>
              </div>
              <button
                type="button"
                disabled={isReturning}
                onClick={() => setConfirmIssue(null)}
                className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-xs space-y-1">
              <div>
                শিক্ষার্থী:{" "}
                <strong>
                  {confirmIssue.students?.first_name} {confirmIssue.students?.last_name}
                </strong>
              </div>
              <div>
                কিতাব: <strong>{confirmIssue.books?.title}</strong>
                {confirmIssue.books?.barcode && (
                  <span className="font-mono text-slate-500 ml-1">[{confirmIssue.books.barcode}]</span>
                )}
              </div>
              <div>
                ফেরতের ডেডলাইন:{" "}
                <strong className="font-mono">
                  {confirmIssue.due_date ? convertToBanglaNumber(confirmIssue.due_date) : "নির্ধারিত নয়"}
                </strong>{" "}
                | আজ: <strong className="font-mono">{convertToBanglaNumber(todayStr)}</strong>
              </div>
            </div>

            {confirmFine.fineAmount > 0 ? (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-xs space-y-2">
                <div className="flex items-center justify-between font-bold text-amber-900">
                  <span>বিলম্ব জরিমানা প্রযোজ্য</span>
                  <span className="text-base font-mono">
                    ৳{convertToBanglaNumber(confirmFine.fineAmount)}
                  </span>
                </div>
                <p className="text-amber-800">
                  মোট বিলম্ব: {convertToBanglaNumber(confirmFine.daysLate)} দিন | গ্রেস:{" "}
                  {convertToBanglaNumber(finePolicy.grace_days)} দিন | হিসাবযোগ্য:{" "}
                  {convertToBanglaNumber(confirmFine.chargeableDays)} দিন × ৳
                  {convertToBanglaNumber(finePolicy.fine_per_day)}
                </p>
                <div>
                  <label className="font-semibold text-amber-900 block mb-1">
                    এখনই আদায়ের মাধ্যম
                  </label>
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value)}
                    disabled={isReturning}
                    className="w-full px-2.5 py-1.5 bg-white border border-amber-200 rounded-lg text-xs"
                  >
                    <option value="Cash">নগদ (Cash)</option>
                    <option value="bKash">বিকাশ (bKash)</option>
                    <option value="Nagad">নগদ (Nagad)</option>
                    <option value="Bank">ব্যাংক (Bank)</option>
                  </select>
                </div>
              </div>
            ) : (
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-xs font-medium text-emerald-800">
                কোনো বিলম্ব জরিমানা নেই (৳০)।
              </div>
            )}

            {returnError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{returnError}</span>
              </div>
            )}

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-2 border-t">
              <button
                type="button"
                disabled={isReturning}
                onClick={() => setConfirmIssue(null)}
                className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold cursor-pointer"
              >
                বাতিল
              </button>

              {confirmFine.fineAmount > 0 ? (
                <>
                  <button
                    type="button"
                    disabled={isReturning}
                    onClick={() => handleConfirmReturn(false)}
                    className="px-3.5 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {isReturning ? "সংরক্ষণ হচ্ছে..." : "ফেরত নিন (বকেয়া রাখুন)"}
                  </button>
                  <button
                    type="button"
                    disabled={isReturning}
                    onClick={() => handleConfirmReturn(true)}
                    className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {isReturning && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>এখনই আদায় ও ফেরত</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={isReturning}
                  onClick={() => handleConfirmReturn(false)}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {isReturning && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>ফেরত নিশ্চিত করুন</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
