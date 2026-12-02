"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  HeartHandshake,
  Loader2,
  PauseCircle,
  PlayCircle,
  Plus,
  Printer,
  RefreshCw,
  Search,
  StopCircle,
  UserPlus,
  Users,
  Wallet,
  X,
} from "lucide-react";
import {
  createSponsorship,
  getSponsorshipWorkspaceData,
  recordSponsorshipPayment,
  updateSponsorshipStatus,
  type SponsorshipWorkspaceData,
} from "@/app/actions/sponsorships";
import {
  ROUND18_MIGRATION_FILENAME,
  ROUND18_MISSING_TABLE_MSG,
  SPONSORSHIP_STATUS_LABELS_BN,
  type DonorSponsorshipStatement,
  type OrphanStudentSummary,
  type SponsorshipStatus,
  type SponsorshipWithDetails,
} from "@/lib/sponsorships";
import { toBanglaNumber } from "@/lib/numberToBangla";
import { printElementIsolated } from "@/lib/printUtils";

type TabId = "allocations" | "unsponsored" | "reports";

function formatTaka(val: number): string {
  return `৳${toBanglaNumber(Math.round(val).toLocaleString("en-US"))}`;
}

export default function SponsorsClient({
  initialData,
  initialDonorFilter = "",
}: {
  initialData: SponsorshipWorkspaceData;
  initialDonorFilter?: string;
}) {
  const [data, setData] = useState<SponsorshipWorkspaceData>(initialData);
  const [activeTab, setActiveTab] = useState<TabId>("allocations");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | SponsorshipStatus>("all");
  const [donorFilter, setDonorFilter] = useState<string>(initialDonorFilter);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Assign Sponsor Modal
  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [assignStudentId, setAssignStudentId] = useState("");
  const [assignDonorMode, setAssignDonorMode] = useState<"existing" | "new">("existing");
  const [assignDonorId, setAssignDonorId] = useState("");
  const [newDonorName, setNewDonorName] = useState("");
  const [newDonorPhone, setNewDonorPhone] = useState("");
  const [newDonorAddress, setNewDonorAddress] = useState("");
  const [assignMonthlyAmount, setAssignMonthlyAmount] = useState("2000");
  const [assignStartDate, setAssignStartDate] = useState(initialData.asOfDate);
  const [assignNotes, setAssignNotes] = useState("");
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);

  // Payment Modal
  const [payTarget, setPayTarget] = useState<SponsorshipWithDetails | null>(null);
  const [payAmount, setPayAmount] = useState("");
  const [payFundId, setPayFundId] = useState(initialData.suggestedFundId);
  const [payDate, setPayDate] = useState(initialData.asOfDate);
  const [payMethod, setPayMethod] = useState("Cash");
  const [payNotes, setPayNotes] = useState("");
  const [payBusy, setPayBusy] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);

  // Status Change Modal (no native confirm)
  const [statusTarget, setStatusTarget] = useState<SponsorshipWithDetails | null>(null);
  const [nextStatus, setNextStatus] = useState<SponsorshipStatus>("paused");
  const [statusEndDate, setStatusEndDate] = useState(initialData.asOfDate);
  const [statusNotes, setStatusNotes] = useState("");
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  // Printable Donor Statement Selection
  const [selectedStatementDonorId, setSelectedStatementDonorId] = useState<string>("ALL");

  const refreshData = async () => {
    setIsRefreshing(true);
    try {
      const fresh = await getSponsorshipWorkspaceData();
      setData(fresh);
    } catch (err) {
      console.error("Failed to refresh sponsorship data:", err);
    } finally {
      setIsRefreshing(false);
    }
  };

  const filteredSponsorships = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return data.sponsorships.filter((sp) => {
      if (statusFilter !== "all" && sp.status !== statusFilter) return false;
      if (donorFilter && sp.donor_id !== donorFilter) return false;
      if (!q) return true;
      return (
        sp.donor_name.toLowerCase().includes(q) ||
        sp.student_name.toLowerCase().includes(q) ||
        sp.class_name.toLowerCase().includes(q) ||
        sp.donor_phone.toLowerCase().includes(q)
      );
    });
  }, [data.sponsorships, statusFilter, donorFilter, searchQuery]);

  const unsponsoredOrphans = useMemo(
    () => data.orphanStudents.filter((o) => !o.has_active_sponsorship),
    [data.orphanStudents],
  );

  const visibleStatements: DonorSponsorshipStatement[] = useMemo(() => {
    if (selectedStatementDonorId === "ALL") return data.donorStatements;
    return data.donorStatements.filter((s) => s.donor_id === selectedStatementDonorId);
  }, [data.donorStatements, selectedStatementDonorId]);

  const openAssignModal = (orphan?: OrphanStudentSummary) => {
    setAssignError(null);
    setAssignStudentId(orphan?.id || unsponsoredOrphans[0]?.id || "");
    setAssignDonorMode(data.donors.length > 0 ? "existing" : "new");
    setAssignDonorId(donorFilter || data.donors[0]?.id || "");
    setNewDonorName("");
    setNewDonorPhone("");
    setNewDonorAddress("");
    setAssignMonthlyAmount("2000");
    setAssignStartDate(data.asOfDate);
    setAssignNotes("");
    setAssignModalOpen(true);
  };

  const handleAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAssignBusy(true);
    setAssignError(null);
    try {
      const res = await createSponsorship({
        donorId: assignDonorMode === "existing" ? assignDonorId : undefined,
        newDonor:
          assignDonorMode === "new"
            ? {
                name: newDonorName.trim(),
                phone: newDonorPhone.trim(),
                address: newDonorAddress.trim(),
              }
            : undefined,
        studentId: assignStudentId,
        monthlyAmount: Number(assignMonthlyAmount),
        startDate: assignStartDate,
        notes: assignNotes.trim() || undefined,
      });
      if (res.success) {
        await refreshData();
        setAssignModalOpen(false);
        setFeedback({ type: "success", text: "নতুন কাফিল স্পনসরশিপ সফলভাবে বরাদ্দ হয়েছে।" });
      } else {
        setAssignError(res.error || "স্পনসরশিপ সংরক্ষণ ব্যর্থ হয়েছে।");
      }
    } catch (err: any) {
      setAssignError(err?.message || "স্পনসরশিপ সংরক্ষণ ব্যর্থ হয়েছে।");
    } finally {
      setAssignBusy(false);
    }
  };

  const openPayModal = (sp: SponsorshipWithDetails) => {
    setPayError(null);
    setPayTarget(sp);
    setPayAmount(String(sp.financials.due > 0 ? sp.financials.due : sp.monthly_amount));
    setPayFundId(data.suggestedFundId || data.funds[0]?.id || "");
    setPayDate(data.asOfDate);
    setPayMethod("Cash");
    setPayNotes(`কাফিল স্পনসরশিপ — ${sp.student_name} (${sp.class_name})`);
  };

  const handlePaySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payTarget) return;
    setPayBusy(true);
    setPayError(null);
    try {
      const selectedFund = data.funds.find((f) => f.id === payFundId);
      const res = await recordSponsorshipPayment({
        sponsorshipId: payTarget.id,
        amount: Number(payAmount),
        fundId: payFundId,
        fundName: selectedFund?.name,
        donationDate: payDate,
        paymentMethod: payMethod,
        notes: payNotes.trim() || undefined,
      });
      if (res.success) {
        await refreshData();
        setPayTarget(null);
        setFeedback({
          type: "success",
          text: `পেমেন্ট সফলভাবে ফান্ড খতিয়ান ও জেনারেল লেজারে সংরক্ষিত হয়েছে${res.donation?.receipt_no ? ` (রসিদ: ${res.donation.receipt_no})` : ""}।`,
        });
      } else {
        setPayError(res.error || "পেমেন্ট সংরক্ষণ ব্যর্থ হয়েছে।");
      }
    } catch (err: any) {
      setPayError(err?.message || "পেমেন্ট সংরক্ষণ ব্যর্থ হয়েছে।");
    } finally {
      setPayBusy(false);
    }
  };

  const openStatusModal = (sp: SponsorshipWithDetails, targetStatus: SponsorshipStatus) => {
    setStatusError(null);
    setStatusTarget(sp);
    setNextStatus(targetStatus);
    setStatusEndDate(sp.end_date || data.asOfDate);
    setStatusNotes(sp.notes || "");
  };

  const handleStatusSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!statusTarget) return;
    setStatusBusy(true);
    setStatusError(null);
    try {
      const res = await updateSponsorshipStatus({
        sponsorshipId: statusTarget.id,
        status: nextStatus,
        endDate: nextStatus === "ended" ? statusEndDate : undefined,
        notes: statusNotes,
      });
      if (res.success) {
        await refreshData();
        setStatusTarget(null);
        setFeedback({
          type: "success",
          text: `স্পনসরশিপের অবস্থা "${SPONSORSHIP_STATUS_LABELS_BN[nextStatus]}" করা হয়েছে।`,
        });
      } else {
        setStatusError(res.error || "অবস্থা পরিবর্তন ব্যর্থ হয়েছে।");
      }
    } catch (err: any) {
      setStatusError(err?.message || "অবস্থা পরিবর্তন ব্যর্থ হয়েছে।");
    } finally {
      setStatusBusy(false);
    }
  };

  const handlePrintStatements = () => {
    printElementIsolated("printable-kafil-statement", "কাফিল স্পনসরশিপ রিপোর্ট");
  };

  const { summary } = data;

  return (
    <div className="space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-emerald-100 text-emerald-700">
              <HeartHandshake className="w-5 h-5" />
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
              এতিম স্পনসর (কাফিল) ব্যবস্থাপনা
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            এতিম শিক্ষার্থীদের কাফিল বরাদ্দ, মাসিক আদায়-বকেয়া হিসাব ও কাফিল স্টেটমেন্ট (কালেকশন, দাতা ও মাহফিল)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/dashboard/fundraising/donors"
            className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5"
          >
            <Users className="w-4 h-4" />
            <span>দাতা রেজিস্টার</span>
          </Link>
          <button
            type="button"
            onClick={refreshData}
            disabled={isRefreshing}
            className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? "animate-spin" : ""}`} />
            <span>রিফ্রেশ</span>
          </button>
          <button
            type="button"
            disabled={data.migrationMissing}
            onClick={() => openAssignModal()}
            className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            <span>নতুন কাফিল বরাদ্দ</span>
          </button>
        </div>
      </div>

      {/* Pre-migration Setup Banner */}
      {data.migrationMissing && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex items-start gap-3 text-amber-900 text-xs sm:text-sm">
          <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-bold">{ROUND18_MISSING_TABLE_MSG}</p>
            <p className="text-amber-800">
              মাইগ্রেশন ফাইল: <code className="px-1.5 py-0.5 bg-amber-100 rounded font-mono text-xs">{ROUND18_MIGRATION_FILENAME}</code> — Supabase SQL Editor-এ চালানোর পর পেজ রিফ্রেশ করুন।
            </p>
          </div>
        </div>
      )}

      {/* Workspace Load Error Banner */}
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

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <p className="text-[11px] font-semibold text-slate-500">মোট এতিম ছাত্র</p>
          <p className="text-xl font-black text-slate-900 mt-1">
            {toBanglaNumber(summary.totalOrphans)} জন
          </p>
        </div>
        <div className="bg-emerald-50/70 rounded-2xl p-4 border border-emerald-200/80 shadow-xs">
          <p className="text-[11px] font-semibold text-emerald-700">কাফিল আছে</p>
          <p className="text-xl font-black text-emerald-900 mt-1">
            {toBanglaNumber(summary.sponsoredOrphans)} জন
          </p>
        </div>
        <div className="bg-amber-50/70 rounded-2xl p-4 border border-amber-200/80 shadow-xs">
          <p className="text-[11px] font-semibold text-amber-700">কাফিল নেই</p>
          <p className="text-xl font-black text-amber-900 mt-1">
            {toBanglaNumber(summary.unsponsoredOrphans)} জন
          </p>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <p className="text-[11px] font-semibold text-slate-500">এই মাসে প্রত্যাশিত</p>
          <p className="text-xl font-black text-slate-900 mt-1">
            {formatTaka(summary.thisMonthExpected)}
          </p>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <p className="text-[11px] font-semibold text-emerald-600">এই মাসে আদায়</p>
          <p className="text-xl font-black text-emerald-700 mt-1">
            {formatTaka(summary.thisMonthPaid)}
          </p>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
          <p className="text-[11px] font-semibold text-rose-600">এই মাসে বকেয়া</p>
          <p className="text-xl font-black text-rose-700 mt-1">
            {formatTaka(summary.thisMonthDue)}
          </p>
        </div>
      </div>

      {/* Section Tabs */}
      <div className="flex flex-wrap items-center gap-2 bg-slate-200/70 p-1.5 rounded-2xl w-fit">
        <button
          type="button"
          onClick={() => setActiveTab("allocations")}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === "allocations"
              ? "bg-white text-emerald-700 shadow-xs"
              : "text-slate-600 hover:text-slate-900"
          }`}
        >
          বরাদ্দ তালিকা ({toBanglaNumber(data.sponsorships.length)})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("unsponsored")}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === "unsponsored"
              ? "bg-white text-amber-700 shadow-xs"
              : "text-slate-600 hover:text-slate-900"
          }`}
        >
          কাফিলহীন এতিম ({toBanglaNumber(unsponsoredOrphans.length)})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("reports")}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === "reports"
              ? "bg-white text-indigo-700 shadow-xs"
              : "text-slate-600 hover:text-slate-900"
          }`}
        >
          কাফিল রিপোর্ট ({toBanglaNumber(data.donorStatements.length)})
        </button>
      </div>

      {/* SECTION 1: ALLOCATIONS */}
      {activeTab === "allocations" && (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
          <div className="p-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px] max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="কাফিল, শিক্ষার্থী বা জামাত খুঁজুন..."
                className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={donorFilter}
                onChange={(e) => setDonorFilter(e.target.value)}
                className="px-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 font-semibold text-slate-700"
              >
                <option value="">সকল কাফিল (দাতা)</option>
                {data.donors.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as any)}
                className="px-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 font-semibold text-slate-700"
              >
                <option value="all">সকল অবস্থা</option>
                <option value="active">সক্রিয়</option>
                <option value="paused">বিরতিতে</option>
                <option value="ended">সমাপ্ত</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">কাফিল (দাতা)</th>
                  <th className="px-4 py-3">শিক্ষার্থী ও জামাত</th>
                  <th className="px-4 py-3 text-right">মাসিক অঙ্ক</th>
                  <th className="px-4 py-3">শুরুর তারিখ</th>
                  <th className="px-4 py-3 text-right">মোট আদায়</th>
                  <th className="px-4 py-3 text-right">মোট বকেয়া</th>
                  <th className="px-4 py-3 text-center">অবস্থা</th>
                  <th className="px-4 py-3 text-right">অ্যাকশন</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredSponsorships.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                      কোনো স্পনসরশিপ বরাদ্দ পাওয়া যায়নি।
                    </td>
                  </tr>
                ) : (
                  filteredSponsorships.map((sp) => (
                    <tr key={sp.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-bold text-slate-900">{sp.donor_name}</div>
                        {sp.donor_phone && (
                          <div className="text-[11px] text-slate-500">{sp.donor_phone}</div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-bold text-slate-900">{sp.student_name}</div>
                        <div className="text-[11px] text-slate-500">
                          {sp.class_name}
                          {sp.student_roll ? ` • রোল: ${toBanglaNumber(sp.student_roll)}` : ""}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-slate-800">
                        {formatTaka(sp.monthly_amount)}
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        <div>{sp.start_date}</div>
                        {sp.end_date && (
                          <div className="text-[10px] text-slate-400">শেষ: {sp.end_date}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-emerald-700">
                        {formatTaka(sp.financials.paid)}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-rose-700">
                        {formatTaka(sp.financials.due)}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                            sp.status === "active"
                              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                              : sp.status === "paused"
                                ? "bg-amber-50 text-amber-700 border-amber-200"
                                : "bg-slate-100 text-slate-600 border-slate-200"
                          }`}
                        >
                          {SPONSORSHIP_STATUS_LABELS_BN[sp.status]}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openPayModal(sp)}
                            className="px-2.5 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Wallet className="w-3.5 h-3.5" />
                            <span>পেমেন্ট নিন</span>
                          </button>

                          {sp.status === "active" && (
                            <>
                              <button
                                type="button"
                                onClick={() => openStatusModal(sp, "paused")}
                                className="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                title="বিরতিতে রাখুন"
                              >
                                <PauseCircle className="w-3.5 h-3.5" />
                                <span>বিরতি</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openStatusModal(sp, "ended")}
                                className="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                title="স্পনসরশিপ শেষ করুন"
                              >
                                <StopCircle className="w-3.5 h-3.5" />
                                <span>শেষ করুন</span>
                              </button>
                            </>
                          )}

                          {sp.status === "paused" && (
                            <>
                              <button
                                type="button"
                                onClick={() => openStatusModal(sp, "active")}
                                className="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <PlayCircle className="w-3.5 h-3.5" />
                                <span>চালু করুন</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openStatusModal(sp, "ended")}
                                className="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <StopCircle className="w-3.5 h-3.5" />
                                <span>শেষ করুন</span>
                              </button>
                            </>
                          )}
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

      {/* SECTION 2: UNSPONSORED ORPHANS */}
      {activeTab === "unsponsored" && (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
          <div className="p-4 border-b border-slate-100 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">কাফিলহীন এতিম শিক্ষার্থী তালিকা</h2>
              <p className="text-xs text-slate-500">
                শিক্ষার্থী প্রোফাইলে &quot;এতিম শিক্ষার্থী&quot; চিহ্নিত যেসব ছাত্রের বর্তমানে কোনো সক্রিয় কাফিল নেই
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">শিক্ষার্থীর নাম</th>
                  <th className="px-4 py-3">পিতার নাম</th>
                  <th className="px-4 py-3">জামাত ও রোল</th>
                  <th className="px-4 py-3 text-right">অ্যাকশন</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {unsponsoredOrphans.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-10 text-center text-slate-500">
                      {data.orphanStudents.length === 0
                        ? "এখনো কোনো শিক্ষার্থীকে এতিম হিসেবে চিহ্নিত করা হয়নি। শিক্ষার্থী এডিট পেজ থেকে এতিম শিক্ষার্থী চালু করুন।"
                        : "সকল এতিম শিক্ষার্থীর জন্য সক্রিয় কাফিল বরাদ্দ আছে। আলহামদুলিল্লাহ!"}
                    </td>
                  </tr>
                ) : (
                  unsponsoredOrphans.map((orphan) => (
                    <tr key={orphan.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-bold text-slate-900">{orphan.name}</td>
                      <td className="px-4 py-3 text-slate-600">{orphan.father_name || "—"}</td>
                      <td className="px-4 py-3 text-slate-700">
                        {orphan.class_name}
                        {orphan.roll_number ? ` • রোল: ${toBanglaNumber(orphan.roll_number)}` : ""}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          disabled={data.migrationMissing}
                          onClick={() => openAssignModal(orphan)}
                          className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <UserPlus className="w-3.5 h-3.5" />
                          <span>কাফিল যোগ করুন</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SECTION 3: KAFIL REPORT (PRINTABLE) */}
      {activeTab === "reports" && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs font-bold text-slate-700">কাফিল নির্বাচন:</label>
              <select
                value={selectedStatementDonorId}
                onChange={(e) => setSelectedStatementDonorId(e.target.value)}
                className="px-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 font-semibold text-slate-800"
              >
                <option value="ALL">সকল কাফিল (সমন্বিত স্টেটমেন্ট)</option>
                {data.donorStatements.map((st) => (
                  <option key={st.donor_id} value={st.donor_id}>
                    {st.donor_name}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={handlePrintStatements}
              className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>কাফিল রিপোর্ট প্রিন্ট করুন</span>
            </button>
          </div>

          <div
            id="printable-kafil-statement"
            className="bg-white rounded-2xl p-6 border border-slate-200/80 shadow-xs space-y-6"
          >
            {/* Header */}
            <div className="text-center border-b border-slate-200 pb-4">
              <h2 className="text-lg font-extrabold text-slate-900">{data.madrasaInfo.name}</h2>
              {data.madrasaInfo.address && (
                <p className="text-xs text-slate-600">
                  {data.madrasaInfo.address}
                  {data.madrasaInfo.phone ? ` • ফোন: ${data.madrasaInfo.phone}` : ""}
                </p>
              )}
              <p className="text-sm font-bold text-emerald-800 mt-1">
                এতিম স্পনসর (কাফিল) কভারেজ ও স্টেটমেন্ট রিপোর্ট — তারিখ: {data.asOfDate}
              </p>
            </div>

            {/* Coverage Summary */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-slate-500 block">মোট এতিম / কাফিলযুক্ত</span>
                <strong className="text-slate-900 text-sm">
                  {toBanglaNumber(summary.totalOrphans)} / {toBanglaNumber(summary.sponsoredOrphans)} জন
                </strong>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-slate-500 block">সর্বমোট প্রত্যাশিত</span>
                <strong className="text-slate-900 text-sm">{formatTaka(summary.totalExpected)}</strong>
              </div>
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                <span className="text-emerald-700 block">সর্বমোট আদায়</span>
                <strong className="text-emerald-900 text-sm">{formatTaka(summary.totalPaid)}</strong>
              </div>
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
                <span className="text-rose-700 block">সর্বমোট বকেয়া</span>
                <strong className="text-rose-900 text-sm">{formatTaka(summary.totalDue)}</strong>
              </div>
            </div>

            {/* Per-Donor Statements */}
            {visibleStatements.length === 0 ? (
              <p className="text-center text-xs text-slate-500 py-8">
                কোনো কাফিল স্টেটমেন্ট পাওয়া যায়নি।
              </p>
            ) : (
              <div className="space-y-5">
                {visibleStatements.map((stmt) => (
                  <div
                    key={stmt.donor_id}
                    className="border border-slate-200 rounded-xl overflow-hidden"
                  >
                    <div className="bg-slate-50 px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div>
                        <span className="font-bold text-slate-900 text-sm">{stmt.donor_name}</span>
                        {stmt.donor_phone && (
                          <span className="text-slate-500 ml-2">({stmt.donor_phone})</span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 font-semibold">
                        <span>সক্রিয়: {toBanglaNumber(stmt.activeCount)} জন</span>
                        <span>মাসিক অঙ্গীকার: {formatTaka(stmt.totalMonthlyCommitment)}</span>
                        <span className="text-emerald-700">আদায়: {formatTaka(stmt.totalPaid)}</span>
                        <span className="text-rose-700">বকেয়া: {formatTaka(stmt.totalDue)}</span>
                      </div>
                    </div>

                    <table className="w-full text-xs">
                      <thead className="bg-white border-b border-slate-100 text-slate-500">
                        <tr>
                          <th className="px-3 py-2 text-left">শিক্ষার্থী ও জামাত</th>
                          <th className="px-3 py-2 text-left">সময়কাল</th>
                          <th className="px-3 py-2 text-right">মাসিক</th>
                          <th className="px-3 py-2 text-right">প্রত্যাশিত</th>
                          <th className="px-3 py-2 text-right">আদায়</th>
                          <th className="px-3 py-2 text-right">বকেয়া</th>
                          <th className="px-3 py-2 text-center">অবস্থা</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {stmt.sponsorships.map((sp) => (
                          <tr key={sp.id}>
                            <td className="px-3 py-2 font-medium text-slate-900">
                              {sp.student_name} ({sp.class_name})
                            </td>
                            <td className="px-3 py-2 text-slate-600">
                              {sp.start_date}
                              {sp.end_date ? ` → ${sp.end_date}` : " → চলমান"}
                            </td>
                            <td className="px-3 py-2 text-right">{formatTaka(sp.monthly_amount)}</td>
                            <td className="px-3 py-2 text-right">{formatTaka(sp.financials.expected)}</td>
                            <td className="px-3 py-2 text-right text-emerald-700 font-semibold">
                              {formatTaka(sp.financials.paid)}
                            </td>
                            <td className="px-3 py-2 text-right text-rose-700 font-semibold">
                              {formatTaka(sp.financials.due)}
                            </td>
                            <td className="px-3 py-2 text-center">
                              {SPONSORSHIP_STATUS_LABELS_BN[sp.status]}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL 1: ASSIGN SPONSOR (কাফিল যোগ করুন) */}
      {assignModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-bold text-sm text-slate-900">নতুন কাফিল স্পনসরশিপ বরাদ্দ</h3>
              <button
                type="button"
                disabled={assignBusy}
                onClick={() => setAssignModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {assignError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                {assignError}
              </div>
            )}

            <form onSubmit={handleAssignSubmit} className="space-y-3 text-xs">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">শিক্ষার্থী নির্বাচন *</label>
                <select
                  required
                  value={assignStudentId}
                  onChange={(e) => setAssignStudentId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                >
                  <option value="">শিক্ষার্থী নির্বাচন করুন...</option>
                  {data.orphanStudents.length > 0 && (
                    <optgroup label="এতিম শিক্ষার্থী">
                      {data.orphanStudents.map((o) => (
                        <option key={o.id} value={o.id} disabled={o.has_active_sponsorship}>
                          {o.name} ({o.class_name}){o.has_active_sponsorship ? " — কাফিল আছে" : ""}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <optgroup label="সকল শিক্ষার্থী">
                    {data.allStudents
                      .filter((s) => !s.is_orphan)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.class_name})
                        </option>
                      ))}
                  </optgroup>
                </select>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setAssignDonorMode("existing")}
                  className={`flex-1 py-2 rounded-xl font-bold border cursor-pointer ${
                    assignDonorMode === "existing"
                      ? "bg-emerald-50 border-emerald-300 text-emerald-800"
                      : "bg-slate-50 border-slate-200 text-slate-600"
                  }`}
                >
                  বিদ্যমান দাতা (কাফিল)
                </button>
                <button
                  type="button"
                  onClick={() => setAssignDonorMode("new")}
                  className={`flex-1 py-2 rounded-xl font-bold border cursor-pointer ${
                    assignDonorMode === "new"
                      ? "bg-emerald-50 border-emerald-300 text-emerald-800"
                      : "bg-slate-50 border-slate-200 text-slate-600"
                  }`}
                >
                  + নতুন দাতা তৈরি করুন
                </button>
              </div>

              {assignDonorMode === "existing" ? (
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">কাফিল (দাতা) *</label>
                  <select
                    required
                    value={assignDonorId}
                    onChange={(e) => setAssignDonorId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                  >
                    <option value="">দাতা নির্বাচন করুন...</option>
                    {data.donors.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                        {d.phone ? ` (${d.phone})` : ""}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="sm:col-span-2">
                    <label className="font-semibold text-slate-700 block mb-1">নতুন কাফিলের নাম *</label>
                    <input
                      type="text"
                      required
                      value={newDonorName}
                      onChange={(e) => setNewDonorName(e.target.value)}
                      placeholder="যেমন: আলহাজ্ব আব্দুর রহমান"
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                    />
                  </div>
                  <div>
                    <label className="font-semibold text-slate-700 block mb-1">মোবাইল নম্বর</label>
                    <input
                      type="text"
                      value={newDonorPhone}
                      onChange={(e) => setNewDonorPhone(e.target.value)}
                      placeholder="01XXXXXXXXX"
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                    />
                  </div>
                  <div>
                    <label className="font-semibold text-slate-700 block mb-1">ঠিকানা</label>
                    <input
                      type="text"
                      value={newDonorAddress}
                      onChange={(e) => setNewDonorAddress(e.target.value)}
                      placeholder="শহর / এলাকা"
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">মাসিক স্পনসর অঙ্ক (৳) *</label>
                  <input
                    type="number"
                    min={1}
                    step="0.01"
                    required
                    value={assignMonthlyAmount}
                    onChange={(e) => setAssignMonthlyAmount(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
                  />
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">শুরুর তারিখ *</label>
                  <input
                    type="date"
                    required
                    value={assignStartDate}
                    onChange={(e) => setAssignStartDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">মন্তব্য (ঐচ্ছিক)</label>
                <input
                  type="text"
                  value={assignNotes}
                  onChange={(e) => setAssignNotes(e.target.value)}
                  placeholder="যেমন: প্রতি মাসের ৫ তারিখে প্রদান করবেন"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={assignBusy}
                  onClick={() => setAssignModalOpen(false)}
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
                  <span>বরাদ্দ সংরক্ষণ করুন</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: RECORD SPONSORSHIP PAYMENT */}
      {payTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-bold text-sm text-slate-900">কাফিল স্পনসরশিপ পেমেন্ট গ্রহণ</h3>
              <button
                type="button"
                disabled={payBusy}
                onClick={() => setPayTarget(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs space-y-1">
              <div>
                কাফিল: <strong className="text-slate-900">{payTarget.donor_name}</strong>
              </div>
              <div>
                শিক্ষার্থী:{" "}
                <strong className="text-slate-900">
                  {payTarget.student_name} ({payTarget.class_name})
                </strong>
              </div>
              <div className="flex justify-between pt-1 border-t border-emerald-200">
                <span>মাসিক: {formatTaka(payTarget.monthly_amount)}</span>
                <span className="text-rose-700 font-bold">
                  বকেয়া: {formatTaka(payTarget.financials.due)}
                </span>
              </div>
            </div>

            {payError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                {payError}
              </div>
            )}

            <form onSubmit={handlePaySubmit} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">পরিমাণ (৳) *</label>
                  <input
                    type="number"
                    min={1}
                    step="0.01"
                    required
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
                  />
                </div>
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">তারিখ *</label>
                  <input
                    type="date"
                    required
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">
                  তহবিল / ফান্ড (লিল্লাহ ফান্ড প্রস্তাবিত) *
                </label>
                <select
                  required
                  value={payFundId}
                  onChange={(e) => setPayFundId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                >
                  {data.funds.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">মাধ্যম</label>
                <select
                  value={payMethod}
                  onChange={(e) => setPayMethod(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                >
                  <option value="Cash">নগদ (Cash)</option>
                  <option value="bKash">বিকাশ (bKash)</option>
                  <option value="Nagad">নগদ মোবাইল (Nagad)</option>
                  <option value="Bank">ব্যাংক ট্রান্সফার (Bank)</option>
                </select>
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">মন্তব্য</label>
                <input
                  type="text"
                  value={payNotes}
                  onChange={(e) => setPayNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>

              <p className="text-[11px] text-slate-500">
                * এই পেমেন্ট সরাসরি বিদ্যমান অনুদান রসিদ, ফান্ড খতিয়ান ও জেনারেল লেজারে একবারই যুক্ত হবে।
              </p>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={payBusy}
                  onClick={() => setPayTarget(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                >
                  বাতিল
                </button>
                <button
                  type="submit"
                  disabled={payBusy}
                  className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {payBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>পেমেন্ট নিশ্চিত করুন</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: STATUS CHANGE (IN-APP, NO NATIVE CONFIRM) */}
      {statusTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-bold text-sm text-slate-900">
                স্পনসরশিপ {SPONSORSHIP_STATUS_LABELS_BN[nextStatus]} নিশ্চিতকরণ
              </h3>
              <button
                type="button"
                disabled={statusBusy}
                onClick={() => setStatusTarget(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-slate-600">
              কাফিল <strong>{statusTarget.donor_name}</strong> → শিক্ষার্থী{" "}
              <strong>{statusTarget.student_name}</strong>-এর স্পনসরশিপের অবস্থা{" "}
              <strong>{SPONSORSHIP_STATUS_LABELS_BN[nextStatus]}</strong> করা হবে। এতে কোনো আর্থিক লেনদেন তৈরি বা পরিবর্তন হবে না।
            </p>

            {statusError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
                {statusError}
              </div>
            )}

            <form onSubmit={handleStatusSubmit} className="space-y-3 text-xs">
              {nextStatus === "ended" && (
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">সমাপ্তির তারিখ</label>
                  <input
                    type="date"
                    required
                    value={statusEndDate}
                    onChange={(e) => setStatusEndDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
              )}

              <div>
                <label className="font-semibold text-slate-700 block mb-1">কারণ / মন্তব্য</label>
                <input
                  type="text"
                  value={statusNotes}
                  onChange={(e) => setStatusNotes(e.target.value)}
                  placeholder="ঐচ্ছিক মন্তব্য"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={statusBusy}
                  onClick={() => setStatusTarget(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                >
                  ফিরে যান
                </button>
                <button
                  type="submit"
                  disabled={statusBusy}
                  className={`px-4 py-2 rounded-xl text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                    nextStatus === "ended"
                      ? "bg-rose-600 hover:bg-rose-700"
                      : nextStatus === "paused"
                        ? "bg-amber-600 hover:bg-amber-700"
                        : "bg-emerald-700 hover:bg-emerald-800"
                  }`}
                >
                  {statusBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>নিশ্চিত করুন</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
