"use client";

import { useEffect, useMemo, useState } from "react";
import {
  HeartHandshake,
  Plus,
  Printer,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  X,
  RotateCcw,
  Wallet,
  Calendar,
  Info,
  ArrowUpRight,
  ArrowDownLeft,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import {
  computeLoanSummary,
  resolveLoanDisplayNo,
  roundLoanMoney,
  type LoanDirection,
  type LoanPartyType,
  type LoanPaymentRecord,
  type LoanRecord,
} from "@/lib/loans";
import { formatBanglaDate } from "@/lib/date-utils";
import {
  createLoan,
  recordLoanPayment,
  voidLoan,
  getLoansWorkspaceData,
  type LoansWorkspaceData,
} from "@/app/actions/loans";
import { toBanglaNumber, formatCurrencyBangla } from "@/lib/numberToBangla";

export const LOAN_TOAST_AUTO_DISMISS_MS = 6000;

export default function LoansClient({
  initialData,
}: {
  initialData: LoansWorkspaceData;
}) {
  const [loans, setLoans] = useState<LoanRecord[]>(initialData.loans || []);
  const [payments, setPayments] = useState<LoanPaymentRecord[]>(
    initialData.payments || []
  );
  const [staff] = useState(initialData.staff || []);
  const [funds] = useState(initialData.funds || []);
  const [todayDate] = useState(initialData.todayDate);
  const [madrasaName] = useState(initialData.madrasaName);

  const [activeTab, setActiveTab] = useState<LoanDirection>("given");
  const [expandedLoanId, setExpandedLoanId] = useState<string | null>(null);
  const [printableLoanId, setPrintableLoanId] = useState<string | null>(null);

  const [toast, setToast] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => {
      setToast(null);
    }, LOAN_TOAST_AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  // Create Loan Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [direction, setDirection] = useState<LoanDirection>("given");
  const [partyType, setPartyType] = useState<LoanPartyType>("staff");
  const [staffId, setStaffId] = useState("");
  const [partyName, setPartyName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [principal, setPrincipal] = useState("");
  const [fundId, setFundId] = useState(initialData.funds?.[0]?.id || "");
  const [disbursedDate, setDisbursedDate] = useState(initialData.todayDate);
  const [instalmentAmount, setInstalmentAmount] = useState("");
  const [instalmentDay, setInstalmentDay] = useState("5");
  const [loanNotes, setLoanNotes] = useState("");
  const [creating, setCreating] = useState(false);

  // Repayment Modal
  const [payTarget, setPayTarget] = useState<LoanRecord | null>(null);
  const [payAmount, setPayAmount] = useState("");
  const [payDate, setPayDate] = useState(initialData.todayDate);
  const [payNotes, setPayNotes] = useState("");
  const [paying, setPaying] = useState(false);

  // Void Modal
  const [voidTarget, setVoidTarget] = useState<LoanRecord | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [voiding, setVoiding] = useState(false);

  const fundNameById = useMemo(
    () => new Map(funds.map((f) => [f.id, f.name])),
    [funds]
  );

  const enrichedLoans = useMemo(() => {
    return loans.map((loan) => {
      const loanPayments = payments
        .filter((p) => p.loan_id === loan.id)
        .sort((a, b) => b.date.localeCompare(a.date));
      const summary = computeLoanSummary(loan, loanPayments, todayDate);
      return { loan, loanPayments, summary };
    });
  }, [loans, payments, todayDate]);

  const kpis = useMemo(() => {
    let receivable = 0;
    let payable = 0;
    let overdueCount = 0;

    for (const item of enrichedLoans) {
      if (item.summary.status === "voided") continue;
      if (item.loan.direction === "given") {
        receivable = roundLoanMoney(receivable + item.summary.balance);
      } else {
        payable = roundLoanMoney(payable + item.summary.balance);
      }
      if (item.summary.status === "overdue") overdueCount += 1;
    }

    return { receivable, payable, overdueCount };
  }, [enrichedLoans]);

  const visibleLoans = useMemo(
    () => enrichedLoans.filter((item) => item.loan.direction === activeTab),
    [enrichedLoans, activeTab]
  );

  const printableItem = useMemo(
    () => enrichedLoans.find((i) => i.loan.id === printableLoanId) || null,
    [enrichedLoans, printableLoanId]
  );

  async function refreshData() {
    const fresh = await getLoansWorkspaceData();
    setLoans(fresh.loans || []);
    setPayments(fresh.payments || []);
  }

  function openCreateModal(dir: LoanDirection) {
    setDirection(dir);
    setPartyType(dir === "given" && staff.length > 0 ? "staff" : "other");
    setStaffId(staff[0]?.id || "");
    setPartyName(dir === "given" && staff[0] ? staff[0].name : "");
    setPurpose("");
    setPrincipal("");
    setFundId(funds[0]?.id || "");
    setDisbursedDate(todayDate);
    setInstalmentAmount("");
    setInstalmentDay("5");
    setLoanNotes("");
    setShowCreateModal(true);
  }

  async function handleCreateLoan(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setToast(null);
    try {
      const chosenStaff = staff.find((s) => s.id === staffId);
      const resolvedPartyName =
        partyType === "staff"
          ? chosenStaff?.name || partyName.trim()
          : partyName.trim();

      const res = await createLoan({
        direction,
        party_type: partyType,
        staff_id: partyType === "staff" ? staffId || null : null,
        party_name: resolvedPartyName,
        purpose,
        principal: Number(principal),
        fund_id: fundId,
        disbursed_date: disbursedDate,
        instalment_amount: instalmentAmount ? Number(instalmentAmount) : null,
        instalment_day: instalmentAmount ? Number(instalmentDay) : null,
        notes: loanNotes,
      });

      if (res.error) {
        setToast({ type: "error", text: res.error });
        return;
      }

      setShowCreateModal(false);
      setActiveTab(direction);
      setToast({
        type: "success",
        text: `${direction === "given" ? "ঋণ প্রদান" : "ঋণ গ্রহণ"} সফলভাবে সংরক্ষিত হয়েছে (${resolvedPartyName})।`,
      });
      await refreshData();
    } finally {
      setCreating(false);
    }
  }

  async function handleRecordPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!payTarget) return;
    setPaying(true);
    setToast(null);
    try {
      const res = await recordLoanPayment({
        loan_id: payTarget.id,
        amount: Number(payAmount),
        date: payDate,
        notes: payNotes,
      });
      if (res.error) {
        setToast({ type: "error", text: res.error });
        return;
      }
      setPayTarget(null);
      setPayAmount("");
      setPayNotes("");
      setToast({
        type: "success",
        text: `পরিশোধ সংরক্ষিত হয়েছে (${payTarget.party_name} — ৳${formatCurrencyBangla(Number(payAmount))})।`,
      });
      await refreshData();
    } finally {
      setPaying(false);
    }
  }

  async function handleVoidLoan() {
    if (!voidTarget) return;
    setVoiding(true);
    setToast(null);
    try {
      const res = await voidLoan(voidTarget.id, voidReason.trim());
      if (res.error) {
        setToast({ type: "error", text: res.error });
        return;
      }
      setVoidTarget(null);
      setVoidReason("");
      setToast({
        type: "success",
        text: `ঋণ রেকর্ড বাতিল করা হয়েছে এবং ফান্ড ও লেজার রিভার্স হয়েছে (${voidTarget.party_name})।`,
      });
      await refreshData();
    } finally {
      setVoiding(false);
    }
  }

  return (
    <div className="space-y-6 pb-12">
      {/* Floating Toast (above z-50 modals so server-action errors remain visible and auto-dismiss) */}
      {toast && (
        <div
          role={toast.type === "error" ? "alert" : "status"}
          aria-live={toast.type === "error" ? "assertive" : "polite"}
          className={`fixed top-4 right-4 z-[60] max-w-md w-[calc(100vw-2rem)] shadow-lg flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-sm font-medium print:hidden ${
            toast.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-red-50 border-red-200 text-red-800"
          }`}
        >
          <div className="flex items-center gap-2">
            {toast.type === "success" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{toast.text}</span>
          </div>
          <button
            type="button"
            aria-label="বিজ্ঞপ্তি বন্ধ করুন"
            onClick={() => setToast(null)}
            className="p-1 hover:bg-black/5 rounded-lg shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Print-only statement per loan */}
      {printableItem && (
        <div className="hidden print:block p-8 max-w-2xl mx-auto text-black bg-white space-y-4">
          <div className="text-center border-b border-slate-400 pb-3">
            <h2 className="text-xl font-bold">{madrasaName}</h2>
            <p className="text-sm font-semibold">
              সুদমুক্ত ঋণ (কর্জে হাসানা) বিবরণী —{" "}
              {printableItem.loan.direction === "given" ? "প্রদত্ত ঋণ" : "গৃহীত ঋণ"}
            </p>
            <p className="text-xs text-slate-600">প্রিন্টের তারিখ: {todayDate}</p>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs border border-slate-300 p-3 rounded">
            <div>
              <span className="font-bold">পক্ষের নাম:</span> {printableItem.loan.party_name}
            </div>
            <div>
              <span className="font-bold">তারিখ:</span> {printableItem.loan.disbursed_date}
            </div>
            <div>
              <span className="font-bold">উদ্দেশ্য:</span> {printableItem.loan.purpose}
            </div>
            <div>
              <span className="font-bold">ফান্ড:</span>{" "}
              {fundNameById.get(printableItem.loan.fund_id) || printableItem.loan.fund_id}
            </div>
            <div>
              <span className="font-bold">মূলধন:</span>{" "}
              ৳{formatCurrencyBangla(printableItem.loan.principal)}
            </div>
            <div>
              <span className="font-bold">মোট পরিশোধ:</span>{" "}
              ৳{formatCurrencyBangla(printableItem.summary.paid)}
            </div>
            <div>
              <span className="font-bold">অবশিষ্ট বকেয়া:</span>{" "}
              ৳{formatCurrencyBangla(printableItem.summary.balance)}
            </div>
            {printableItem.loan.instalment_amount && (
              <div>
                <span className="font-bold">মাসিক কিস্তি:</span>{" "}
                ৳{formatCurrencyBangla(printableItem.loan.instalment_amount)} (প্রতি মাসের{" "}
                {toBanglaNumber(printableItem.loan.instalment_day || 1)} তারিখ)
              </div>
            )}
          </div>

          <div>
            <h3 className="text-sm font-bold mb-2">পরিশোধের ইতিহাস</h3>
            {printableItem.loanPayments.length === 0 ? (
              <p className="text-xs text-slate-500">এখনো কোনো পরিশোধ রেকর্ড করা হয়নি।</p>
            ) : (
              <table className="w-full text-xs border-collapse border border-slate-300">
                <thead>
                  <tr className="bg-slate-100">
                    <th className="border border-slate-300 p-1.5 text-left">তারিখ</th>
                    <th className="border border-slate-300 p-1.5 text-left">মন্তব্য</th>
                    <th className="border border-slate-300 p-1.5 text-right">পরিমাণ</th>
                  </tr>
                </thead>
                <tbody>
                  {printableItem.loanPayments.map((p) => (
                    <tr key={p.id}>
                      <td className="border border-slate-300 p-1.5">{formatBanglaDate(p.date)}</td>
                      <td className="border border-slate-300 p-1.5">{p.notes || "—"}</td>
                      <td className="border border-slate-300 p-1.5 text-right font-semibold">
                        ৳{formatCurrencyBangla(p.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="pt-8 flex justify-between text-xs">
            <span className="border-t border-slate-400 pt-1 px-4">ঋণগ্রহীতা / পক্ষের স্বাক্ষর</span>
            <span className="border-t border-slate-400 pt-1 px-4">হিসাবরক্ষক / মুহতামিম</span>
          </div>
        </div>
      )}

      {/* Screen UI */}
      <div className="print:hidden space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
              <HeartHandshake className="w-7 h-7 text-indigo-600" />
              <span>ঋণ ব্যবস্থাপনা (কর্জে হাসানা)</span>
            </h1>
            <p className="text-xs sm:text-sm text-slate-500">
              স্টাফ ও অন্যান্য পক্ষের সাথে সুদমুক্ত ঋণ প্রদান, গ্রহণ ও কিস্তি পরিশোধ রেজিস্টার (লেজার ১২১০ / ২২১০)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => openCreateModal("given")}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs sm:text-sm font-bold shadow-xs transition cursor-pointer"
            >
              <ArrowUpRight className="w-4 h-4" />
              <span>+ ঋণ প্রদান</span>
            </button>
            <button
              type="button"
              onClick={() => openCreateModal("taken")}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs sm:text-sm font-bold shadow-xs transition cursor-pointer"
            >
              <ArrowDownLeft className="w-4 h-4" />
              <span>+ ঋণ গ্রহণ</span>
            </button>
          </div>
        </div>

        {/* Payroll Boundary & Principal-Only Notice */}
        <div className="bg-indigo-50/70 border border-indigo-200 rounded-xl px-4 py-3 flex items-start gap-2.5 text-xs sm:text-sm text-indigo-900">
          <Info className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
          <p>
            <span className="font-bold">সুদমুক্ত মূলধন রেজিস্টার:</span> এখানে কোনো সুদ বা অতিরিক্ত চার্জ নেই।{" "}
            <span className="font-semibold">
              বেতন থেকে কর্তনের ক্ষেত্রে পরিশোধ এখানে এন্ট্রি দিন।
            </span>{" "}
            প্রতিটি লেনদেন নির্বাচিত ফান্ড ও ডাবল-এন্ট্রি লেজারে (১২১০ ঋণ প্রাপ্য / ২২১০ ঋণ দায়) সমন্বিত হয়।
          </p>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
            <p className="text-xs font-medium text-slate-500">
              মোট প্রাপ্য বকেয়া (প্রদত্ত ঋণ — ১২১০)
            </p>
            <p className="text-2xl font-bold text-indigo-700 mt-1">
              ৳{formatCurrencyBangla(kpis.receivable)}
            </p>
            <p className="text-xs text-slate-400 mt-0.5">
              সক্রিয় প্রদত্ত ঋণ:{" "}
              {toBanglaNumber(
                enrichedLoans.filter(
                  (i) =>
                    i.loan.direction === "given" &&
                    (i.summary.status === "active" || i.summary.status === "overdue")
                ).length
              )}{" "}
              টি
            </p>
          </div>
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
            <p className="text-xs font-medium text-slate-500">
              মোট দায় বকেয়া (গৃহীত ঋণ — ২২১০)
            </p>
            <p className="text-2xl font-bold text-rose-700 mt-1">
              ৳{formatCurrencyBangla(kpis.payable)}
            </p>
            <p className="text-xs text-slate-400 mt-0.5">
              সক্রিয় গৃহীত ঋণ:{" "}
              {toBanglaNumber(
                enrichedLoans.filter(
                  (i) =>
                    i.loan.direction === "taken" &&
                    (i.summary.status === "active" || i.summary.status === "overdue")
                ).length
              )}{" "}
              টি
            </p>
          </div>
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
            <p className="text-xs font-medium text-slate-500">
              মেয়াদোত্তীর্ণ কিস্তি (Overdue)
            </p>
            <p className="text-2xl font-bold text-amber-600 mt-1">
              {toBanglaNumber(kpis.overdueCount)} টি
            </p>
            <p className="text-xs text-slate-400 mt-0.5">
              নির্ধারিত কিস্তির তারিখ অতিক্রান্ত
            </p>
          </div>
        </div>

        {/* Section Tabs */}
        <div className="flex items-center gap-2 border-b border-slate-200">
          <button
            type="button"
            onClick={() => setActiveTab("given")}
            className={`px-4 py-2.5 text-sm font-bold border-b-2 transition cursor-pointer flex items-center gap-1.5 ${
              activeTab === "given"
                ? "border-indigo-600 text-indigo-700"
                : "border-transparent text-slate-500 hover:text-slate-700"
            }`}
          >
            <ArrowUpRight className="w-4 h-4" />
            <span>
              প্রদত্ত ঋণ ({toBanglaNumber(enrichedLoans.filter((i) => i.loan.direction === "given").length)})
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("taken")}
            className={`px-4 py-2.5 text-sm font-bold border-b-2 transition cursor-pointer flex items-center gap-1.5 ${
              activeTab === "taken"
                ? "border-rose-600 text-rose-700"
                : "border-transparent text-slate-500 hover:text-slate-700"
            }`}
          >
            <ArrowDownLeft className="w-4 h-4" />
            <span>
              গৃহীত ঋণ ({toBanglaNumber(enrichedLoans.filter((i) => i.loan.direction === "taken").length)})
            </span>
          </button>
        </div>

        {/* Loan Cards List */}
        {visibleLoans.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-2">
            <HeartHandshake className="w-10 h-10 mx-auto text-slate-300" />
            <p className="text-sm font-medium text-slate-600">
              {activeTab === "given"
                ? "কোনো প্রদত্ত ঋণ রেকর্ড নেই"
                : "কোনো গৃহীত ঋণ রেকর্ড নেই"}
            </p>
            <button
              type="button"
              onClick={() => openCreateModal(activeTab)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-indigo-600 text-white rounded-lg text-xs font-bold hover:bg-indigo-700 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>
                {activeTab === "given" ? "নতুন ঋণ প্রদান" : "নতুন ঋণ গ্রহণ"}
              </span>
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {visibleLoans.map(({ loan, loanPayments, summary }) => {
              const isExpanded = expandedLoanId === loan.id;
              const isOverdue = summary.status === "overdue";
              const isSettled = summary.status === "settled";
              const isVoided = summary.status === "voided";
              const loanDisplayNo = resolveLoanDisplayNo(loan);

              return (
                <div
                  key={loan.id}
                  className={`bg-white rounded-2xl border p-4 shadow-xs transition ${
                    isOverdue
                      ? "border-amber-400 bg-amber-50/20"
                      : isVoided
                        ? "border-red-200 bg-red-50/20 opacity-75"
                        : "border-slate-200"
                  }`}
                >
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-bold text-slate-900">
                          {loan.party_name}
                        </h3>
                        {loanDisplayNo && (
                          <span className="text-[11px] font-mono font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                            {loanDisplayNo}
                          </span>
                        )}
                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                          {loan.party_type === "staff" ? "স্টাফ" : "অন্যান্য"}
                        </span>
                        {isOverdue && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                            <AlertTriangle className="w-3 h-3" />
                            <span>
                              বকেয়া কিস্তি (৳{formatCurrencyBangla(summary.overdueAmount)})
                            </span>
                          </span>
                        )}
                        {isSettled && (
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
                            পরিশোধিত
                          </span>
                        )}
                        {isVoided && (
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700">
                            বাতিলকৃত
                          </span>
                        )}
                        {summary.status === "active" && (
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700">
                            চলমান
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600">
                        উদ্দেশ্য: {loan.purpose} • তারিখ: {loan.disbursed_date} • ফান্ড:{" "}
                        {fundNameById.get(loan.fund_id) || loan.fund_id}
                      </p>
                      {loan.instalment_amount && (
                        <p className="text-xs text-slate-500 flex items-center gap-1">
                          <Calendar className="w-3.5 h-3.5" />
                          <span>
                            মাসিক কিস্তি: ৳{formatCurrencyBangla(loan.instalment_amount)} (প্রতি মাসের{" "}
                            {toBanglaNumber(loan.instalment_day || 1)} তারিখ)
                          </span>
                        </p>
                      )}
                      {loan.voided && (
                        <p className="text-xs text-red-600">
                          বাতিলের কারণ: {loan.voided.reason}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-4">
                      <div className="grid grid-cols-3 gap-3 text-right text-xs">
                        <div>
                          <p className="text-slate-400">মূলধন</p>
                          <p className="font-bold text-slate-800">
                            ৳{formatCurrencyBangla(loan.principal)}
                          </p>
                        </div>
                        <div>
                          <p className="text-slate-400">পরিশোধ</p>
                          <p className="font-bold text-emerald-700">
                            ৳{formatCurrencyBangla(summary.paid)}
                          </p>
                        </div>
                        <div>
                          <p className="text-slate-400">বকেয়া</p>
                          <p className="font-bold text-indigo-700 text-sm">
                            ৳{formatCurrencyBangla(summary.balance)}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {!isVoided && !isSettled && (
                          <button
                            type="button"
                            onClick={() => {
                              setPayTarget(loan);
                              setPayAmount(
                                String(
                                  loan.instalment_amount &&
                                    loan.instalment_amount <= summary.balance
                                    ? loan.instalment_amount
                                    : summary.balance
                                )
                              );
                              setPayDate(
                                loan.disbursed_date && todayDate < loan.disbursed_date
                                  ? loan.disbursed_date
                                  : todayDate
                              );
                              setPayNotes("");
                            }}
                            className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Wallet className="w-3.5 h-3.5" />
                            <span>
                              {loan.direction === "given"
                                ? "কিস্তি/পরিশোধ নিন"
                                : "কিস্তি/পরিশোধ দিন"}
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setPrintableLoanId(loan.id);
                            setTimeout(() => window.print(), 60);
                          }}
                          className="px-2.5 py-1.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span>বিবরণী</span>
                        </button>
                        {!isVoided && loanPayments.length === 0 && loan.fund_txn_ref && (
                          <button
                            type="button"
                            onClick={() => {
                              setVoidTarget(loan);
                              setVoidReason("");
                            }}
                            className="px-2.5 py-1.5 rounded-xl border border-red-200 hover:bg-red-50 text-red-600 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>বাতিল</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedLoanId(isExpanded ? null : loan.id)
                          }
                          className="p-1.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-600 cursor-pointer"
                          title="বিস্তারিত"
                        >
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Expanded Payment History */}
                  {isExpanded && (
                    <div className="mt-4 pt-3 border-t border-slate-100 space-y-2">
                      <h4 className="text-xs font-bold text-slate-700">
                        পরিশোধের ইতিহাস ({toBanglaNumber(loanPayments.length)}টি)
                      </h4>
                      {loan.notes && (
                        <p className="text-xs text-slate-500">মন্তব্য: {loan.notes}</p>
                      )}
                      {loanPayments.length === 0 ? (
                        <p className="text-xs text-slate-400">
                          এখনো কোনো পরিশোধ এন্ট্রি করা হয়নি।
                        </p>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-xs">
                            <thead>
                              <tr className="border-b border-slate-200 text-left text-slate-500">
                                <th className="py-1.5 pr-3">তারিখ</th>
                                <th className="py-1.5 pr-3">মন্তব্য</th>
                                <th className="py-1.5 text-right">পরিমাণ</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {loanPayments.map((p) => (
                                <tr key={p.id}>
                                  <td className="py-1.5 pr-3 font-medium text-slate-700">
                                    {formatBanglaDate(p.date)}
                                  </td>
                                  <td className="py-1.5 pr-3 text-slate-600">
                                    {p.notes || "—"}
                                  </td>
                                  <td className="py-1.5 text-right font-bold text-emerald-700">
                                    ৳{formatCurrencyBangla(p.amount)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Modal 1: Create Loan */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 print:hidden">
          <form
            onSubmit={handleCreateLoan}
            className="bg-white rounded-2xl max-w-lg w-full p-5 space-y-4 shadow-xl max-h-[92vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {direction === "given"
                  ? "নতুন ঋণ প্রদান (কর্জে হাসানা)"
                  : "নতুন ঋণ গ্রহণ"}
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  ঋণের ধরন
                </label>
                <select
                  value={direction}
                  onChange={(e) => setDirection(e.target.value as LoanDirection)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-white"
                >
                  <option value="given">প্রদত্ত ঋণ (মাদ্রাসা দিচ্ছে)</option>
                  <option value="taken">গৃহীত ঋণ (মাদ্রাসা নিচ্ছে)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  পক্ষের ধরন
                </label>
                <select
                  value={partyType}
                  onChange={(e) => {
                    const next = e.target.value as LoanPartyType;
                    setPartyType(next);
                    if (next === "staff" && staff[0]) {
                      setStaffId(staff[0].id);
                      setPartyName(staff[0].name);
                    }
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-white"
                >
                  <option value="staff">স্টাফ / উস্তাদ</option>
                  <option value="other">অন্যান্য ব্যক্তি / প্রতিষ্ঠান</option>
                </select>
              </div>
            </div>

            {partyType === "staff" && staff.length > 0 ? (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  স্টাফ নির্বাচন করুন *
                </label>
                <select
                  required
                  value={staffId}
                  onChange={(e) => {
                    setStaffId(e.target.value);
                    const found = staff.find((s) => s.id === e.target.value);
                    if (found) setPartyName(found.name);
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-white"
                >
                  {staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                      {s.designation ? ` (${s.designation})` : ""}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  ব্যক্তি / প্রতিষ্ঠানের নাম *
                </label>
                <input
                  type="text"
                  required
                  value={partyName}
                  onChange={(e) => setPartyName(e.target.value)}
                  placeholder="নাম লিখুন"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                উদ্দেশ্য *
              </label>
              <input
                type="text"
                required
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                placeholder="যেমন: পারিবারিক জরুরি প্রয়োজন / নির্মাণ সামগ্রী ক্রয়"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  মূলধন (৳) *
                </label>
                <input
                  type="number"
                  required
                  min="1"
                  step="1"
                  value={principal}
                  onChange={(e) => setPrincipal(e.target.value)}
                  placeholder="১০০০০"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  তারিখ *
                </label>
                <input
                  type="date"
                  required
                  max={todayDate}
                  value={disbursedDate}
                  onChange={(e) => setDisbursedDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                ফান্ড (ডিফল্ট: সাধারণ ফান্ড)
              </label>
              <select
                value={fundId}
                onChange={(e) => setFundId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-white"
              >
                {funds.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  মাসিক কিস্তি (ঐচ্ছিক, ৳)
                </label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={instalmentAmount}
                  onChange={(e) => setInstalmentAmount(e.target.value)}
                  placeholder="যেমন: ২০০০"
                  className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg bg-white"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  কিস্তির তারিখ (১–২৮)
                </label>
                <input
                  type="number"
                  min="1"
                  max="28"
                  step="1"
                  disabled={!instalmentAmount}
                  value={instalmentDay}
                  onChange={(e) => setInstalmentDay(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg bg-white disabled:bg-slate-100"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                মন্তব্য (ঐচ্ছিক)
              </label>
              <input
                type="text"
                value={loanNotes}
                onChange={(e) => setLoanNotes(e.target.value)}
                placeholder="অতিরিক্ত তথ্য"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={creating}
                onClick={() => setShowCreateModal(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={creating}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold cursor-pointer disabled:opacity-60"
              >
                {creating ? "সংরক্ষণ হচ্ছে..." : "সংরক্ষণ ও পোস্টিং করুন"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 2: Record Repayment */}
      {payTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 print:hidden">
          <form
            onSubmit={handleRecordPayment}
            className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {payTarget.direction === "given"
                  ? "কিস্তি / পরিশোধ গ্রহণ"
                  : "কিস্তি / পরিশোধ প্রদান"}
              </h3>
              <button
                type="button"
                onClick={() => setPayTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600">
              পক্ষ: <span className="font-bold">{payTarget.party_name}</span> • অবশিষ্ট বকেয়া:{" "}
              <span className="font-bold text-indigo-700">
                ৳{formatCurrencyBangla(
                  computeLoanSummary(payTarget, payments, todayDate).balance
                )}
              </span>
            </p>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  পরিমাণ (৳) *
                </label>
                <input
                  type="number"
                  required
                  min="1"
                  step="0.5"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  তারিখ *
                </label>
                <input
                  type="date"
                  required
                  min={payTarget.disbursed_date || undefined}
                  max={todayDate}
                  value={payDate}
                  onChange={(e) => setPayDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                মন্তব্য (ঐচ্ছিক)
              </label>
              <input
                type="text"
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                placeholder="যেমন: বেতন থেকে কর্তন / নগদ পরিশোধ"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={paying}
                onClick={() => setPayTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={paying}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold cursor-pointer disabled:opacity-60"
              >
                {paying ? "সংরক্ষণ হচ্ছে..." : "পরিশোধ নিশ্চিত করুন"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 3: Void Loan */}
      {voidTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 print:hidden">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-red-700">
                ঋণ রেকর্ড বাতিল ({voidTarget.party_name})
              </h3>
              <button
                type="button"
                onClick={() => setVoidTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              মূলধন ৳{formatCurrencyBangla(voidTarget.principal)} এর ফান্ড লেনদেন এবং লেজার জার্নাল রিভার্স করা হবে। কোনো পরিশোধ না থাকায় এটি নিরাপদে বাতিল করা যাচ্ছে।
            </p>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                বাতিলের কারণ *
              </label>
              <input
                type="text"
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="যেমন: ভুল এন্ট্রি"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={voiding}
                onClick={() => setVoidTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                ফিরে যান
              </button>
              <button
                type="button"
                disabled={voiding || !voidReason.trim()}
                onClick={handleVoidLoan}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold cursor-pointer disabled:opacity-60"
              >
                {voiding ? "বাতিল হচ্ছে..." : "বাতিল নিশ্চিত করুন"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
