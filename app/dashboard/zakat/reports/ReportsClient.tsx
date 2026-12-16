"use client";

import React, { useState, useEffect } from "react";
import { 
  FileText, 
  Printer, 
  TrendingUp, 
  Layers, 
  Users, 
  HeartHandshake, 
  Calendar, 
  Filter,
  CheckCircle,
  Clock,
  PieChart
} from "lucide-react";
import {
  FundItem,
  DonorItem,
  DonationItem,
  REVIEW_FUND,
  getFundCategoryBadge,
  getDonorTypeBadge,
} from "@/lib/fund-utils";
import {
  isDonationVoided,
  normalizeDonorType,
  resolveDonationDonorType,
  summarizeZakatReportDonations,
} from "@/lib/zakat-report-totals";
import { formatBanglaCurrency, toBanglaNumber } from "@/lib/numberToBangla";
import { printElementIsolated } from "@/lib/printUtils";
import { getActiveMadrasaHeaderInfo } from "@/app/actions/zakat";

interface ReportsClientProps {
  stats: any;
  funds: FundItem[];
  donors: DonorItem[];
  donations: DonationItem[];
  madrasaInfo: any;
}

export default function ReportsClient({
  stats,
  funds,
  donors,
  donations,
  madrasaInfo: initialMadrasaInfo,
}: ReportsClientProps) {
  const [selectedFund, setSelectedFund] = useState("ALL");
  const [selectedDonorType, setSelectedDonorType] = useState("ALL");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [liveMadrasaInfo, setLiveMadrasaInfo] = useState<any>(initialMadrasaInfo || null);

  useEffect(() => {
    if (initialMadrasaInfo && initialMadrasaInfo.name && initialMadrasaInfo.name !== "মাদরাসা") {
      setLiveMadrasaInfo(initialMadrasaInfo);
      return;
    }
    let isMounted = true;
    async function fetchInfo() {
      try {
        const info = await getActiveMadrasaHeaderInfo();
        if (isMounted && info) {
          setLiveMadrasaInfo((prev: any) => ({
            ...prev,
            ...info,
          }));
        }
      } catch (err) {
        console.error("Failed to load header info:", err);
      }
    }
    fetchInfo();
    return () => {
      isMounted = false;
    };
  }, [initialMadrasaInfo]);

  const madrasaInfo = liveMadrasaInfo || initialMadrasaInfo;

  const donorTypeById = new Map(
    donors.map((d) => [d.id, normalizeDonorType(d.donor_type)]),
  );

  const hasReviewEntries =
    donations.some((d) => d.fund_id === REVIEW_FUND.id) ||
    (stats?.fundBreakdown || []).some((fb: any) => fb.id === REVIEW_FUND.id);

  const filterFunds: FundItem[] =
    hasReviewEntries && !funds.some((f) => f.id === REVIEW_FUND.id)
      ? [...funds, REVIEW_FUND]
      : funds;

  const filteredDonations = donations.filter((d) => {
    const matchesFund = selectedFund === "ALL" || d.fund_id === selectedFund;
    const matchesType =
      selectedDonorType === "ALL" ||
      resolveDonationDonorType(d, donorTypeById) === selectedDonorType;
    const matchesStart = !startDate || d.donation_date >= startDate;
    const matchesEnd = !endDate || d.donation_date <= endDate;
    return matchesFund && matchesType && matchesStart && matchesEnd;
  });

  const allSummary = summarizeZakatReportDonations(donations, donorTypeById);
  const filteredSummary = summarizeZakatReportDonations(filteredDonations, donorTypeById);
  const totalFilteredAmount = filteredSummary.totalAmount;

  const isFiltered =
    selectedFund !== "ALL" ||
    selectedDonorType !== "ALL" ||
    Boolean(startDate) ||
    Boolean(endDate);

  const displayTotal = isFiltered
    ? totalFilteredAmount
    : (stats?.grandTotal ?? allSummary.totalAmount);
  const displayCount = isFiltered
    ? filteredSummary.activeCount
    : (stats?.totalCollectionsCount ?? allSummary.activeCount);

  const displayMonthly = isFiltered
    ? filteredSummary.monthlyAmount
    : (stats?.donorTypeStats?.monthly?.collected ?? allSummary.monthlyAmount);
  const displayAnnual = isFiltered
    ? filteredSummary.annualAmount
    : (stats?.donorTypeStats?.annual?.collected ?? allSummary.annualAmount);
  const displayOneTime = isFiltered
    ? filteredSummary.oneTimeAmount
    : (stats?.donorTypeStats?.oneTime?.collected ?? allSummary.oneTimeAmount);
  const totalMovement = Number(stats?.totalMovement || 0);

  const handlePrint = () => {
    printElementIsolated("zakat-reports-print-root", "যাকাত_ও_ফান্ড_কালেকশন_রিপোর্ট");
  };

  return (
    <div id="zakat-reports-print-root" className="space-y-6 bg-white p-2 sm:p-4 rounded-2xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 sm:p-6 rounded-2xl border border-slate-200 shadow-xs print:hidden">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            যাকাত ও ফান্ড বিস্তারিত অডিট রিপোর্ট
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            ফান্ডভিত্তিক আদায়, দাতার ধরনভিত্তিক বিশ্লেষণ এবং কাস্টম তারিখ ভিত্তিক রিপোর্ট
          </p>
        </div>

        <button
          type="button"
          onClick={handlePrint}
          className="flex items-center justify-center gap-2 px-5 py-2.5 bg-slate-900 text-white rounded-xl text-xs sm:text-sm font-bold hover:bg-slate-800 transition shadow-xs cursor-pointer active:scale-98"
        >
          <Printer className="w-4 h-4 text-emerald-400" />
          <span>রিপোর্ট প্রিন্ট করুন</span>
        </button>
      </div>

      {/* Printable Report Header */}
      <div className="hidden print:block text-center border-b-2 border-slate-900 pb-4 mb-6">
        <p className="text-center text-xs font-serif text-slate-600 mb-2">
          بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ • حَامِدًا وَّمُصَلِّيًا
        </p>
        <div className="flex items-center justify-between gap-4">
          <div className="w-16 h-16 shrink-0 flex items-center justify-center">
            {madrasaInfo?.logo_url ? (
              <img
                src={madrasaInfo.logo_url}
                alt={madrasaInfo.name || "লোগো"}
                className="w-16 h-16 object-cover rounded-full border border-slate-200"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="w-14 h-14 rounded-full border-2 border-emerald-700 bg-emerald-50 flex items-center justify-center text-emerald-800 font-bold text-xl">
                {madrasaInfo?.name?.charAt(0) || "ম"}
              </div>
            )}
          </div>

          <div className="text-center flex-1 space-y-1">
            <h1 className="text-2xl font-black text-slate-900">
              {madrasaInfo?.name || "মাদরাসা"}
            </h1>
            {madrasaInfo?.slogan && (
              <p className="text-xs italic text-emerald-700 font-medium">
                "{madrasaInfo.slogan}"
              </p>
            )}
            {madrasaInfo?.address && (
              <p className="text-xs text-slate-600 font-medium">
                {madrasaInfo.address}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-center gap-x-4 text-xs text-slate-600 font-medium">
              {madrasaInfo?.phone && (
                <span>মোবাইল: {toBanglaNumber(madrasaInfo.phone)}</span>
              )}
              {(madrasaInfo?.registration_no || madrasaInfo?.reg_no) && (
                <span>রেজিস্ট্রেশন নং: {toBanglaNumber(madrasaInfo?.registration_no || madrasaInfo?.reg_no)}</span>
              )}
            </div>
          </div>

          <div className="w-16 shrink-0 text-right text-[11px] text-slate-500">
            তারিখ: {toBanglaNumber(new Date().toLocaleDateString("en-GB"))}
          </div>
        </div>

        <h3 className="text-base font-bold text-slate-900 mt-3 inline-block bg-slate-100 px-4 py-1 rounded-md border border-slate-300">
          যাকাত ও ফান্ড কালেকশন অডিট রিপোর্ট
        </h3>
      </div>

      {/* Top Level Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-semibold">
              {isFiltered ? "ফিল্টার্ড ফান্ড কালেকশন" : "সর্বমোট ফান্ড কালেকশন"}
            </span>
            <div className="p-2 bg-emerald-50 text-emerald-600 rounded-xl">
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>
          <h3 className="text-2xl font-black text-slate-900 font-mono">
            ৳ {formatBanglaCurrency(displayTotal)}
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            {isFiltered ? "ফিল্টার অনুযায়ী মোট" : "মোট"} {toBanglaNumber(displayCount)} টি অনুদান রসিদ
          </p>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-semibold">মাসিক দাতাদের আদায়</span>
            <div className="p-2 bg-blue-50 text-blue-600 rounded-xl">
              <Clock className="w-4 h-4" />
            </div>
          </div>
          <h3 className="text-2xl font-black text-blue-900 font-mono">
            ৳ {formatBanglaCurrency(displayMonthly)}
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            নিয়মিত মাসিক অনুদান
          </p>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-semibold">বাৎসরিক দাতাদের আদায়</span>
            <div className="p-2 bg-purple-50 text-purple-600 rounded-xl">
              <Calendar className="w-4 h-4" />
            </div>
          </div>
          <h3 className="text-2xl font-black text-purple-900 font-mono">
            ৳ {formatBanglaCurrency(displayAnnual)}
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            বাৎসরিক অনুদান
          </p>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-semibold">এককালীন ও যাকাত আদায়</span>
            <div className="p-2 bg-amber-50 text-amber-600 rounded-xl">
              <HeartHandshake className="w-4 h-4" />
            </div>
          </div>
          <h3 className="text-2xl font-black text-amber-900 font-mono">
            ৳ {formatBanglaCurrency(displayOneTime)}
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            এককালীন ও সাধারণ অনুদান
          </p>
        </div>
      </div>

      {/* Fund-wise Balance & Breakdown Grid (B21) */}
      <div className="bg-white p-5 sm:p-6 rounded-2xl border border-slate-200 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Layers className="w-5 h-5 text-emerald-600" />
            <span>ফান্ডভিত্তিক সংগ্রহ, ব্যয় ও নিট স্থিতি (ব্যালেন্স) বিবরণী</span>
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
            <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold">
              মোট সংগ্রহ: ৳ {formatBanglaCurrency(stats?.grandTotal || 0)}
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-rose-50 text-rose-800 border border-rose-200 font-bold">
              মোট ব্যয়: ৳ {formatBanglaCurrency(stats?.totalExpense || 0)}
            </span>
            {totalMovement !== 0 && (
              <span className="px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-800 border border-indigo-200 font-bold">
                জার্নাল সমন্বয়: {totalMovement > 0 ? "+" : "−"}৳{" "}
                {formatBanglaCurrency(Math.abs(totalMovement))}
              </span>
            )}
            <span
              className={`px-2.5 py-1 rounded-lg border font-black ${
                (stats?.netBalance ?? 0) < 0
                  ? "bg-red-50 text-red-700 border-red-300"
                  : "bg-slate-900 text-white border-slate-900"
              }`}
            >
              নিট স্থিতি: ৳ {formatBanglaCurrency(stats?.netBalance ?? 0)}
            </span>
            {Number(stats?.feeCollectionTotal || 0) > 0 && (
              <span
                data-testid="zakat-report-separate-fees"
                className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 border border-slate-200 font-semibold"
              >
                শিক্ষার্থী ফি (অনুদানে অন্তর্ভুক্ত নয়): ৳{" "}
                {formatBanglaCurrency(Number(stats.feeCollectionTotal))}
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {(stats?.fundBreakdown || []).map((fb: any, idx: number) => {
            const grand = stats?.grandTotal || 1;
            const percentage = Math.round((fb.total / (grand > 0 ? grand : 1)) * 100);
            const expense = Number(fb.expense || 0);
            const netMovement = Number(fb.netMovement || 0);
            const netBalance =
              typeof fb.netBalance === "number"
                ? fb.netBalance
                : fb.total - expense + netMovement;

            return (
              <div
                key={fb.id || idx}
                className={`p-4 rounded-xl border space-y-2.5 ${
                  netBalance < 0
                    ? "border-red-200 bg-red-50/40"
                    : "border-slate-100 bg-slate-50/60"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-sm text-slate-900">{fb.name}</span>
                  <span className="text-xs font-bold text-slate-600 font-mono">{toBanglaNumber(percentage)}%</span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <span className="text-[11px] text-slate-500 block">মোট সংগ্রহ</span>
                    <span className="font-bold text-emerald-700 font-mono">
                      ৳ {formatBanglaCurrency(fb.total)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-500 block">মোট ব্যয়</span>
                    <span className="font-bold text-rose-700 font-mono">
                      ৳ {formatBanglaCurrency(expense)}
                    </span>
                  </div>
                </div>
                {netMovement !== 0 && (
                  <div className="flex items-baseline justify-between text-xs text-indigo-700">
                    <span className="text-[11px] font-medium">জার্নাল সমন্বয়</span>
                    <span className="font-bold font-mono">
                      {netMovement > 0 ? "+" : "−"}৳ {formatBanglaCurrency(Math.abs(netMovement))}
                    </span>
                  </div>
                )}
                <div className="flex items-baseline justify-between pt-2 border-t border-slate-200/70">
                  <span className="text-xs font-bold text-slate-600">নিট স্থিতি</span>
                  <span
                    className={`text-base font-black font-mono ${
                      netBalance < 0 ? "text-red-700" : "text-slate-900"
                    }`}
                  >
                    ৳ {formatBanglaCurrency(netBalance)}
                  </span>
                </div>
                <div className="w-full bg-slate-200 rounded-full h-1.5 overflow-hidden">
                  <div
                    className="bg-emerald-600 h-1.5 rounded-full"
                    style={{ width: `${Math.min(100, Math.max(0, percentage))}%` }}
                  ></div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Filter Box (Hidden in Print) */}
      <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs space-y-3 print:hidden">
        <div className="flex items-center gap-2 text-xs font-bold text-slate-700">
          <Filter className="w-4 h-4 text-slate-500" />
          <span>কাস্টম ফিল্টারিং ও অনুসন্ধান:</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="text-[11px] font-bold text-slate-600 block mb-1">ফান্ড নির্বাচন</label>
            <select
              value={selectedFund}
              onChange={(e) => setSelectedFund(e.target.value)}
              className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-medium bg-white"
            >
              <option value="ALL">সকল ফান্ড</option>
              {filterFunds.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[11px] font-bold text-slate-600 block mb-1">দাতার ধরন</label>
            <select
              value={selectedDonorType}
              onChange={(e) => setSelectedDonorType(e.target.value)}
              className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-medium bg-white"
            >
              <option value="ALL">সকল ধরন (মাসিক/বার্ষিক/এককালীন)</option>
              <option value="Monthly">মাসিক দাতা</option>
              <option value="Annual">বার্ষিক দাতা</option>
              <option value="OneTime">এককালীন দাতা</option>
            </select>
          </div>

          <div>
            <label className="text-[11px] font-bold text-slate-600 block mb-1">শুরুর তারিখ</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs"
            />
          </div>

          <div>
            <label className="text-[11px] font-bold text-slate-600 block mb-1">শেষ তারিখ</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs"
            />
          </div>
        </div>
      </div>

      {/* Filtered Transactions Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="p-4 sm:px-6 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h3 className="font-bold text-slate-900 text-sm">অনুদান কালেকশন লগ ও তালিকা</h3>
            <p className="text-xs text-slate-500">
              ফিল্টার অনুযায়ী মোট {toBanglaNumber(filteredSummary.activeCount)} টি সক্রিয় রেকর্ড
              {filteredSummary.voidCount > 0 && (
                <span className="text-red-600 ml-1">
                  ({toBanglaNumber(filteredSummary.voidCount)} টি বাতিল)
                </span>
              )}
            </p>
          </div>
          <div className="font-bold text-sm text-emerald-800 font-mono">
            নির্বাচিত মোট: ৳ {formatBanglaCurrency(totalFilteredAmount)}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                <th className="py-3 px-4 sm:px-6">তারিখ ও রসিদ</th>
                <th className="py-3 px-4">দাতার নাম ও যোগাযোগ</th>
                <th className="py-3 px-4">দাতার ধরন</th>
                <th className="py-3 px-4">জমার ফান্ড</th>
                <th className="py-3 px-4">মাধ্যম</th>
                <th className="py-3 px-4 sm:px-6 text-right">পরিমাণ ৳</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs text-slate-700">
              {filteredDonations.map((d) => {
                const donorBadge = getDonorTypeBadge(
                  resolveDonationDonorType(d, donorTypeById),
                );
                const isVoid = isDonationVoided(d);
                return (
                  <tr key={d.id} className={isVoid ? "bg-red-50/40 text-slate-400" : "hover:bg-slate-50/80"}>
                    <td className="py-3 px-4 sm:px-6">
                      <div className={`font-bold ${isVoid ? "text-slate-500" : "text-slate-900"}`}>
                        {toBanglaNumber(new Date(d.donation_date).toLocaleDateString("en-GB"))}
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="text-[11px] font-mono text-slate-400">
                          {d.receipt_no || "ZR-Auto"}
                        </span>
                        {isVoid && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-red-100 text-red-700 text-[10px] font-bold">
                            বাতিল
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="py-3 px-4">
                      <div className={`font-bold ${isVoid ? "text-slate-500 line-through" : "text-slate-900"}`}>
                        {d.donors?.name || "সাধারণ দাতা"}
                      </div>
                      {d.donors?.phone && (
                        <div className="text-[11px] text-slate-500 font-mono">{toBanglaNumber(d.donors.phone)}</div>
                      )}
                    </td>

                    <td className="py-3 px-4">
                      <span className={`px-2 py-0.5 rounded text-[11px] font-semibold ${donorBadge.bg} ${donorBadge.text}`}>
                        {donorBadge.label}
                      </span>
                    </td>

                    <td className={`py-3 px-4 font-semibold ${isVoid ? "text-slate-400" : "text-slate-800"}`}>
                      {d.fund_name || d.donation_type}
                    </td>

                    <td className={`py-3 px-4 ${isVoid ? "text-slate-400" : "text-slate-600"}`}>
                      {d.payment_method || "Cash"}
                    </td>

                    <td className={`py-3 px-4 sm:px-6 text-right font-black font-mono text-sm ${isVoid ? "line-through text-slate-400" : "text-emerald-800"}`}>
                      ৳ {formatBanglaCurrency(d.amount)}
                    </td>
                  </tr>
                );
              })}

              {filteredDonations.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-500">
                    কোনো তথ্য পাওয়া যায়নি
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
