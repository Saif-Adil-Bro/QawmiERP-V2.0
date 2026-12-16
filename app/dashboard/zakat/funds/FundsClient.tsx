"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import {
  PlusCircle,
  Search,
  Layers,
  Trash2,
  Edit3,
  CheckCircle,
  ShieldCheck,
  DollarSign,
  Users,
  Building,
  Heart,
  TrendingUp,
  Award,
  FileText,
  Wallet,
  AlertTriangle,
  X,
  Sparkles,
  Loader2,
} from "lucide-react";
import { deleteFund, getFundOverview, loadFundPresets } from "@/app/actions/zakat";
import { FundItem, getFundCategoryBadge, isVirtualDefaultFund } from "@/lib/fund-utils";
import { formatBanglaCurrency, toBanglaNumber } from "@/lib/numberToBangla";
import FundManagerModal, { type FundManagerSaveResult } from "@/components/zakat/FundManagerModal";
import FundLedgerModal from "@/components/zakat/FundLedgerModal";
import type { FundReviewTotals } from "@/lib/zakat-report-totals";
import Link from "next/link";

interface EnrichedFund extends FundItem {
  total_collected: number;
  donations_count: number;
  unique_donors_count: number;
}

export default function FundsClient({
  initialFunds,
  initialReviewTotals,
}: {
  initialFunds: EnrichedFund[];
  initialReviewTotals?: FundReviewTotals;
}) {
  const router = useRouter();
  const [funds, setFunds] = useState<EnrichedFund[]>(initialFunds);
  const [reviewTotals, setReviewTotals] = useState<FundReviewTotals | undefined>(
    initialReviewTotals,
  );
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [selectedFund, setSelectedFund] = useState<FundItem | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [loadingPresets, setLoadingPresets] = useState(false);
  const [feedbackBanner, setFeedbackBanner] = useState<{
    type: "success" | "warning";
    text: string;
  } | null>(null);

  // Fund Statement / Ledger state
  const [ledgerFund, setLedgerFund] = useState<FundItem | null>(null);
  const [isLedgerOpen, setIsLedgerOpen] = useState(false);
  const [ledgerShowOpeningForm, setLedgerShowOpeningForm] = useState(false);

  const openLedger = (fund: FundItem, showOpening = false) => {
    setLedgerFund(fund);
    setLedgerShowOpeningForm(showOpening);
    setIsLedgerOpen(true);
  };

  const refreshFunds = async () => {
    try {
      const { funds: refreshed, reviewTotals: refreshedReview } = await getFundOverview();
      if (Array.isArray(refreshed)) {
        setFunds(
          refreshed.map((f) => ({
            ...f,
            total_collected: f.total_collected || 0,
            donations_count: f.donations_count || 0,
            unique_donors_count: f.unique_donors_count || 0,
          })) as EnrichedFund[],
        );
      }
      if (refreshedReview) {
        setReviewTotals(refreshedReview);
      }
    } catch (err) {
      console.error("Failed to refresh funds:", err);
    } finally {
      router.refresh();
    }
  };

  const handleLoadFundPresets = async () => {
    setLoadingPresets(true);
    setFeedbackBanner(null);
    try {
      const res = await loadFundPresets();
      if (res?.success) {
        if (Array.isArray(res.funds)) {
          setFunds(
            res.funds.map((f) => ({
              ...f,
              total_collected: f.total_collected || 0,
              donations_count: f.donations_count || 0,
              unique_donors_count: f.unique_donors_count || 0,
            })) as EnrichedFund[],
          );
        }
        setFeedbackBanner({
          type: "success",
          text: res.message || "প্রিসেট ফান্ড সফলভাবে লোড করা হয়েছে।",
        });
        router.refresh();
      } else {
        setFeedbackBanner({
          type: "warning",
          text: res?.error || "প্রিসেট ফান্ড লোড করা সম্ভব হয়নি।",
        });
      }
    } catch (err) {
      console.error("loadFundPresets failed:", err);
      setFeedbackBanner({
        type: "warning",
        text: "প্রিসেট ফান্ড লোড করতে অপ্রত্যাশিত সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।",
      });
    } finally {
      setLoadingPresets(false);
    }
  };

  const filteredFunds = funds.filter(fund => {
    const matchesSearch = fund.name.toLowerCase().includes(search.toLowerCase()) ||
      fund.code.toLowerCase().includes(search.toLowerCase()) ||
      (fund.description && fund.description.toLowerCase().includes(search.toLowerCase()));
    
    const matchesCat = categoryFilter === "ALL" || fund.category === categoryFilter;
    return matchesSearch && matchesCat;
  });

  const totalCollectedAll = funds.reduce((sum, f) => sum + (f.total_collected || 0), 0);
  const totalExpenseAll = funds.reduce((sum, f) => sum + ((f as any).total_expense || 0), 0);
  const totalNetBalanceAll = funds.reduce(
    (sum, f) =>
      sum +
      (typeof (f as any).current_balance === "number"
        ? (f as any).current_balance
        : (f.total_collected || 0) - ((f as any).total_expense || 0)),
    0,
  );
  const totalCustomFunds = funds.filter(f => !isVirtualDefaultFund(f)).length;

  const handleDelete = async (fundId: string) => {
    if (!confirm("আপনি কি নিশ্চিতভাবে এই ফান্ডটি আর্কাইভ করতে চান? পুরনো ভাউচার অপরিবর্তিত থাকবে।")) return;
    setDeletingId(fundId);
    try {
      const res = await deleteFund(fundId);
      if (res?.error) {
        alert(res.error);
        return;
      }
      setFunds(funds.map(f => f.id === fundId ? {...f,is_active:false} : f));
    } catch (err: any) {
      console.error("deleteFund failed:", err);
      alert("একটি অপ্রত্যাশিত সমস্যা হয়েছে। সম্ভবত নতুন আপডেট ডিপ্লয় হয়েছে — অনুগ্রহ করে পেজ রিফ্রেশ করে আবার চেষ্টা করুন।");
    } finally {
      setDeletingId(null);
    }
  };

  const openCreateModal = () => {
    setSelectedFund(null);
    setIsModalOpen(true);
  };

  const openEditModal = (fund: FundItem) => {
    setSelectedFund(fund);
    setIsModalOpen(true);
  };

  return (
    <div className="space-y-6">
      {feedbackBanner && (
        <div
          role="status"
          className={`flex items-start justify-between gap-3 rounded-2xl border p-4 text-xs sm:text-sm font-semibold shadow-2xs ${
            feedbackBanner.type === "warning"
              ? "border-amber-300 bg-amber-50 text-amber-950"
              : "border-emerald-200 bg-emerald-50 text-emerald-900"
          }`}
        >
          <div className="flex items-start gap-2.5">
            {feedbackBanner.type === "warning" ? (
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            ) : (
              <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            )}
            <span>{feedbackBanner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedbackBanner(null)}
            className="p-1 rounded-lg hover:bg-black/5 transition shrink-0 cursor-pointer"
            aria-label="বার্তা বন্ধ করুন"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 sm:p-6 rounded-2xl border border-slate-200 shadow-xs">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
              ফান্ড ক্যাটাগরি ও ব্যবস্থাপনা
            </h1>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">
              {toBanglaNumber(funds.length)} টি ফান্ড
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            সাধারণ ফান্ড, লিল্লাহ বোর্ডিং ফান্ড, যাকাত ফান্ড ছাড়াও যেকোনো কাস্টম ফান্ড তৈরি ও পরিচালনা করুন
          </p>
        </div>

        <button
          type="button"
          onClick={openCreateModal}
          className="flex items-center justify-center gap-2 px-5 py-2.5 bg-slate-900 text-white rounded-xl text-xs sm:text-sm font-bold hover:bg-slate-800 transition shadow-xs cursor-pointer active:scale-98"
        >
          <PlusCircle className="w-4 h-4 text-emerald-400" />
          <span>+ নতুন ফান্ড তৈরি করুন</span>
        </button>
      </div>

      {/* Overview Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center gap-4">
          <div className="p-3 bg-emerald-50 text-emerald-600 rounded-xl">
            <TrendingUp className="w-6 h-6" />
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">মোট ফান্ড সংগ্রহ</p>
            <h3 className="text-xl sm:text-2xl font-black text-emerald-700 font-mono">
              ৳ {formatBanglaCurrency(totalCollectedAll)}
            </h3>
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center gap-4">
          <div className="p-3 bg-rose-50 text-rose-600 rounded-xl">
            <DollarSign className="w-6 h-6" />
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">মোট ফান্ড ব্যয়</p>
            <h3 className="text-xl sm:text-2xl font-black text-rose-700 font-mono">
              ৳ {formatBanglaCurrency(totalExpenseAll)}
            </h3>
          </div>
        </div>

        <div className={`bg-white p-4 sm:p-5 rounded-2xl border shadow-xs flex items-center gap-4 ${totalNetBalanceAll < 0 ? "border-red-300 bg-red-50/40" : "border-slate-200"}`}>
          <div className={`p-3 rounded-xl ${totalNetBalanceAll < 0 ? "bg-red-100 text-red-700" : "bg-indigo-50 text-indigo-600"}`}>
            <Layers className="w-6 h-6" />
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">সর্বমোট নিট স্থিতি (ব্যালেন্স)</p>
            <h3 className={`text-xl sm:text-2xl font-black font-mono ${totalNetBalanceAll < 0 ? "text-red-700" : "text-slate-900"}`}>
              ৳ {formatBanglaCurrency(totalNetBalanceAll)}
            </h3>
            {reviewTotals &&
              (reviewTotals.current_balance !== 0 || reviewTotals.donations_count > 0) && (
                <p
                  data-testid="funds-review-balance"
                  className="text-[11px] font-bold text-amber-700 mt-0.5 font-mono"
                >
                  যাচাই বাকি: ৳ {formatBanglaCurrency(reviewTotals.current_balance)}
                </p>
              )}
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center gap-4">
          <div className="p-3 bg-amber-50 text-amber-600 rounded-xl">
            <Award className="w-6 h-6" />
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">সক্রিয় / কাস্টম ফান্ড</p>
            <h3 className="text-xl sm:text-2xl font-black text-slate-900 font-mono">
              {toBanglaNumber(funds.length)} / {toBanglaNumber(totalCustomFunds)} টি
            </h3>
          </div>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white p-3.5 rounded-2xl border border-slate-200 shadow-xs">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
          <input
            type="text"
            placeholder="ফান্ডের নাম বা কোড দিয়ে খুঁজুন..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-10 pr-4 py-2 border border-slate-200 rounded-xl text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
          />
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto overflow-x-auto pb-1 sm:pb-0">
          <span className="text-xs font-semibold text-slate-500 shrink-0">ফিল্টার:</span>
          {["ALL", "General", "Lillah", "Zakat", "Fitra", "Development"].map((cat) => (
            <button
              key={cat}
              onClick={() => setCategoryFilter(cat)}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition shrink-0 ${
                categoryFilter === cat
                  ? "bg-slate-900 text-white shadow-2xs"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {cat === "ALL" ? "সবগুলো" : cat === "General" ? "সাধারণ" : cat === "Lillah" ? "লিল্লাহ" : cat === "Zakat" ? "যাকাত" : cat === "Fitra" ? "ফিতরা" : "উন্নয়ন"}
            </button>
          ))}
        </div>
      </div>

      {/* Funds Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {filteredFunds.map((fund) => {
          const badge = getFundCategoryBadge(fund.category);
          const percent = fund.target_amount && fund.target_amount > 0 
            ? Math.min(100, Math.round((fund.total_collected / fund.target_amount) * 100))
            : null;
          const fundExpense = fund.total_expense || 0;
          const fundBalance =
            typeof fund.current_balance === "number"
              ? fund.current_balance
              : (fund.total_collected || 0) - fundExpense;

          return (
            <div
              key={fund.id} data-fund-id={fund.id}
              className={`bg-white rounded-2xl border shadow-xs hover:shadow-md transition-all p-5 flex flex-col justify-between relative group ${
                fundBalance < 0 ? "border-red-300" : "border-slate-200"
              }`}
            >
              <div>
                {/* Card Top Row */}
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-0.5 rounded-lg text-xs font-bold font-mono uppercase bg-slate-100 text-slate-700 border border-slate-200">
                      {fund.code || "FND"}
                    </span>
                    <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${badge.bg} ${badge.text}`}>
                      {badge.label}
                    </span>
                  </div>

                  {fund.is_active === false ? (
                    <span className="text-[11px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full border border-slate-200">
                      আর্কাইভ
                    </span>
                  ) : isVirtualDefaultFund(fund) ? (
                    <span
                      data-testid="system-default-fund-badge"
                      className="text-[11px] font-bold text-slate-600 flex items-center gap-1 bg-slate-100 px-2.5 py-0.5 rounded-full border border-slate-200"
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                      সিস্টেম ডিফল্ট
                    </span>
                  ) : (
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => openEditModal(fund)}
                        className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition"
                        title="সম্পাদনা করুন"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => handleDelete(fund.id)}
                        disabled={deletingId === fund.id}
                        className="p-1.5 text-red-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition disabled:opacity-50"
                        title="আর্কাইভ করুন"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Fund Name & Description */}
                <div className="mt-3">
                  <h3 className="font-bold text-slate-900 text-base leading-snug">
                    {fund.name}
                  </h3>
                  {fund.description && (
                    <p className="text-xs text-slate-500 mt-1 line-clamp-2 leading-relaxed">
                      {fund.description}
                    </p>
                  )}
                </div>

                {/* Fund Stats Block: Collection - Expense = Net Balance (B21) */}
                <div className="mt-4 pt-3 border-t border-slate-100 space-y-2.5">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <span className="text-[11px] font-medium text-slate-400">মোট সংগৃহীত</span>
                      <p className="text-sm font-black text-emerald-700 font-mono mt-0.5">
                        ৳ {formatBanglaCurrency(fund.total_collected)}
                      </p>
                    </div>
                    <div>
                      <span className="text-[11px] font-medium text-slate-400">মোট ব্যয়</span>
                      <p className="text-sm font-black text-rose-700 font-mono mt-0.5">
                        ৳ {formatBanglaCurrency(fundExpense)}
                      </p>
                    </div>
                  </div>
                  {Number(fund.net_movement || 0) !== 0 && (
                    <div className="flex items-center justify-between text-xs text-indigo-700 px-1">
                      <span className="text-[11px] font-medium">জার্নাল সমন্বয়</span>
                      <span className="font-bold font-mono">
                        {Number(fund.net_movement || 0) > 0 ? "+" : "−"}৳{" "}
                        {formatBanglaCurrency(Math.abs(Number(fund.net_movement || 0)))}
                      </span>
                    </div>
                  )}
                  <div className={`flex items-center justify-between px-3 py-2 rounded-xl border ${
                    fundBalance < 0
                      ? "bg-red-50 border-red-200 text-red-800"
                      : "bg-slate-50 border-slate-200 text-slate-900"
                  }`}>
                    <span className="text-xs font-bold">নিট স্থিতি (ব্যালেন্স)</span>
                    <span className={`text-base font-black font-mono ${fundBalance < 0 ? "text-red-700" : "text-slate-900"}`}>
                      ৳ {formatBanglaCurrency(fundBalance)}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 flex items-center justify-between">
                    <span>অবদানকারী: {toBanglaNumber(fund.unique_donors_count)} জন</span>
                    <span>আদায়: {toBanglaNumber(fund.donations_count)} বার</span>
                  </div>
                </div>

                {/* Target Progress Bar if target exists */}
                {percent !== null && (
                  <div className="mt-3">
                    <div className="flex justify-between text-[10px] text-slate-500 font-medium mb-1">
                      <span>টার্গেট: ৳ {formatBanglaCurrency(fund.target_amount || 0)}</span>
                      <span>{toBanglaNumber(percent)}%</span>
                    </div>
                    <div className="w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
                      <div
                        className="bg-emerald-600 h-1.5 rounded-full transition-all"
                        style={{ width: `${percent}%` }}
                      ></div>
                    </div>
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              <div className="mt-4 pt-3 border-t border-slate-100 space-y-2">
                <div className="flex flex-col sm:flex-row items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openLedger(fund, false)}
                    className="w-full sm:w-1/2 flex items-center justify-center gap-1.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition shadow-2xs cursor-pointer active:scale-98"
                    title="ফান্ডের আয়-ব্যয় ও মাহফিল সমন্বয় খতিয়ান দেখুন"
                  >
                    <FileText className="w-3.5 h-3.5 text-emerald-400" />
                    <span>খতিয়ান ও স্টেটমেন্ট</span>
                  </button>

                  {fund.is_active !== false && <Link
                    href={`/dashboard/zakat/collection?fund=${encodeURIComponent(fund.id)}`}
                    prefetch={false}
                    className="w-full sm:w-1/2 flex items-center justify-center gap-1.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-xs font-bold transition border border-slate-200 cursor-pointer text-center"
                  >
                    <PlusCircle className="w-3.5 h-3.5 text-emerald-600" />
                    <span>অনুদান সংগ্রহ</span>
                  </Link>}
                </div>
                {fund.is_active !== false && (
                  <button
                    type="button"
                    onClick={() => openLedger(fund, true)}
                    className="w-full flex items-center justify-center gap-1.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 rounded-xl text-[11px] font-bold transition border border-emerald-200/80 cursor-pointer"
                    title="এই ফান্ডে প্রারম্ভিক স্থিতি (Opening Balance) যোগ করুন"
                  >
                    <Wallet className="w-3.5 h-3.5 text-emerald-600" />
                    <span>প্রারম্ভিক স্থিতি যোগ করুন</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}

        {funds.length === 0 ? (
          <div
            data-testid="funds-empty-presets-state"
            className="col-span-full py-12 text-center bg-white rounded-2xl border border-slate-200 p-8 space-y-4"
          >
            <Layers className="w-12 h-12 text-emerald-500 mx-auto" />
            <div className="space-y-1">
              <h3 className="text-base font-bold text-slate-900">এখনো কোনো ফান্ড তৈরি করা হয়নি</h3>
              <p className="text-xs sm:text-sm text-slate-500 max-w-md mx-auto">
                শুরু করতে ৬টি স্ট্যান্ডার্ড প্রিসেট ফান্ড (সাধারণ, লিল্লাহ, যাকাত, ফিতরা, উন্নয়ন ও এতিম) এক ক্লিকে লোড করুন অথবা নিজের মতো কাস্টম ফান্ড তৈরি করুন।
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <button
                type="button"
                disabled={loadingPresets}
                onClick={handleLoadFundPresets}
                data-testid="load-fund-presets-btn"
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs sm:text-sm font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
              >
                {loadingPresets ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Sparkles className="w-4 h-4" />
                )}
                <span>প্রিসেট ফান্ড লোড করুন</span>
              </button>
              <button
                type="button"
                onClick={openCreateModal}
                data-testid="create-custom-fund-btn"
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs sm:text-sm font-bold shadow-xs transition cursor-pointer"
              >
                <PlusCircle className="w-4 h-4 text-emerald-400" />
                <span>কাস্টম ফান্ড তৈরি করুন</span>
              </button>
            </div>
          </div>
        ) : filteredFunds.length === 0 ? (
          <div className="col-span-full py-12 text-center bg-white rounded-2xl border border-slate-200 p-8">
            <Layers className="w-12 h-12 text-slate-300 mx-auto mb-3" />
            <h3 className="text-sm font-bold text-slate-700">কোনো ফান্ড পাওয়া যায়নি</h3>
            <p className="text-xs text-slate-500 mt-1 mb-4">
              নতুন ফান্ড তৈরি করতে উপরের বোতামে ক্লিক করুন
            </p>
            <button
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-bold cursor-pointer"
            >
              <PlusCircle className="w-4 h-4 text-emerald-400" />
              <span>+ নতুন ফান্ড তৈরি করুন</span>
            </button>
          </div>
        ) : null}
      </div>

      {/* Fund Create/Edit Modal */}
      <FundManagerModal
        fund={selectedFund}
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={async (result?: FundManagerSaveResult) => {
          if (result?.warning) {
            setFeedbackBanner({ type: "warning", text: result.warning });
          } else if (result?.message) {
            setFeedbackBanner({ type: "success", text: result.message });
          } else {
            setFeedbackBanner({
              type: "success",
              text:
                result?.mode === "edit"
                  ? "ফান্ড সফলভাবে হালনাগাদ হয়েছে।"
                  : "নতুন ফান্ড সফলভাবে তৈরি হয়েছে।",
            });
          }
          await refreshFunds();
        }}
      />

      {/* Fund Ledger & Financial Statement Modal */}
      <FundLedgerModal
        fund={ledgerFund}
        isOpen={isLedgerOpen}
        initialShowOpeningForm={ledgerShowOpeningForm}
        onClose={() => {
          setIsLedgerOpen(false);
          setLedgerShowOpeningForm(false);
        }}
        onTransactionChanged={refreshFunds}
      />
    </div>
  );
}
