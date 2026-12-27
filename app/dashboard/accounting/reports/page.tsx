"use client";

import { getDhakaYear } from "@/lib/date-utils";
import { useState, useEffect } from "react";
import { getAccountingReport } from "@/app/actions/accounting";
import { StatCardsSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";
import { getFundChoices } from "@/app/actions/zakat";
import { FundItem, REVIEW_FUND } from "@/lib/fund-utils";
import { ArrowLeft, FileText, TrendingUp, TrendingDown, Wallet, Landmark } from "lucide-react";
import Link from "next/link";
import { getMadrasaProfileWithLogo } from "@/app/actions/tenant";
import PrintLetterpad from "@/app/components/PrintLetterpad";
import { printElementIsolated } from "@/lib/printUtils";
import ModuleIntro from "@/components/common/ModuleIntro";

export default function AccountingReportPage() {
  const currentMonth = new Date().getMonth() + 1;
  const currentYear = getDhakaYear();
  
  const [month, setMonth] = useState<string>(currentMonth.toString());
  const [year, setYear] = useState<string>(currentYear.toString());
  const [selectedFundId, setSelectedFundId] = useState<string>("all");
  const [funds, setFunds] = useState<FundItem[]>([]);
  
  const [report, setReport] = useState<{ totalIncome: number; totalExpense: number; netBalance: number; previousBalance?: number; isDebt?: boolean; adjustedClosingBalance?: number; fundStats?: any[]; hasReviewBucket?: boolean } | null>(null);
  const [reportError,setReportError] = useState("");
  const [loading, setLoading] = useState(false);
  
  const [madrasaInfo, setMadrasaInfo] = useState<any>(null);
  const [logoUrl, setLogoUrl] = useState<string>("");

  useEffect(() => {
    async function loadInitialData() {
      try {
        const [res, fundsList] = await Promise.all([
          getMadrasaProfileWithLogo(),
          getFundChoices(true),
        ]);
        if (res) {
          setMadrasaInfo(res.madrasa);
          setLogoUrl(res.logoUrl);
        }
        if (fundsList && fundsList.length > 0) {
          setFunds(fundsList);
        }
      } catch (e) {
        console.error("Error loading profile or funds:", e);
      }
    }
    loadInitialData();
  }, []);

  useEffect(() => {
    let current = true;
    setLoading(true); setReportError("");
    getAccountingReport(month,year,selectedFundId)
      .then(data => { if (current) setReport(data); })
      .catch(() => { if (current) { setReport(null); setReportError("সম্পূর্ণ হিসাব পড়া যায়নি। আবার চেষ্টা করুন।"); } })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [month, year, selectedFundId]);

  const hasReviewOption =
    Boolean(report?.hasReviewBucket) ||
    Boolean(report?.fundStats?.some((f) => f.fund_id === REVIEW_FUND.id)) ||
    selectedFundId === REVIEW_FUND.id;

  const filterFunds: FundItem[] =
    hasReviewOption && !funds.some((f) => f.id === REVIEW_FUND.id)
      ? [...funds, REVIEW_FUND]
      : funds;

  const handlePrint = () => {
    printElementIsolated("accounting-report-print-root", "মাসিক_আয়_ব্যয়_হিসাবরক্ষণ_রিপোর্ট");
  };

  return (
    <div className="space-y-6">
      <ModuleIntro />
      <div className="flex items-center space-x-4 print:hidden">
        <Link
          href="/dashboard/accounting"
          className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-full transition"
        >
          <ArrowLeft className="w-5 h-5" />
        </Link>
        <div>
          <h1 className="text-2xl font-bold text-slate-800">আয়-ব্যয়ের রিপোর্ট ও ফান্ড সমন্বয়</h1>
          <p className="text-slate-500 text-sm">মাসিক ও ফান্ডভিত্তিক আয়-ব্যয়ের পরিসংখ্যান</p>
        </div>
      </div>

      <div className="bg-white rounded-xl shadow-sm border p-6 print:shadow-none print:border-none print:p-0">
        <div className="flex flex-col md:flex-row gap-4 items-end mb-8 print:hidden">
          <div className="w-full md:w-auto">
            <label className="block text-sm font-medium text-slate-700 mb-1">ফান্ড ফিল্টার</label>
            <select
              value={selectedFundId}
              onChange={(e) => setSelectedFundId(e.target.value)}
              className="w-full px-3 py-2 border rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900 transition font-semibold text-slate-800"
            >
              <option value="all">সকল ফান্ড একনজরে (All Funds)</option>
              {filterFunds.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>

          <div className="w-full md:w-auto">
            <label className="block text-sm font-medium text-slate-700 mb-1">মাস</label>
            <select 
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              className="w-full px-3 py-2 border rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900 transition"
            >
              <option value="1">জানুয়ারি</option>
              <option value="2">ফেব্রুয়ারি</option>
              <option value="3">মার্চ</option>
              <option value="4">এপ্রিল</option>
              <option value="5">মে</option>
              <option value="6">জুন</option>
              <option value="7">জুলাই</option>
              <option value="8">আগস্ট</option>
              <option value="9">সেপ্টেম্বর</option>
              <option value="10">অক্টোবর</option>
              <option value="11">নভেম্বর</option>
              <option value="12">ডিসেম্বর</option>
            </select>
          </div>

          <div className="w-full md:w-auto">
            <label className="block text-sm font-medium text-slate-700 mb-1">বছর</label>
            <select 
              value={year}
              onChange={(e) => setYear(e.target.value)}
              className="w-full px-3 py-2 border rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900 transition"
            >
              <option value={(currentYear - 1).toString()}>{currentYear - 1}</option>
              <option value={currentYear.toString()}>{currentYear}</option>
              <option value={(currentYear + 1).toString()}>{currentYear + 1}</option>
            </select>
          </div>
          
          <div className="ml-auto w-full md:w-auto">
            <button 
              disabled={loading || !!reportError || !report} onClick={handlePrint}
              className="w-full md:w-auto flex items-center justify-center space-x-2 px-4 py-2 border border-slate-300 text-slate-700 rounded-md hover:bg-slate-50 transition font-medium cursor-pointer"
            >
              <FileText className="w-4 h-4" />
              <span>প্রিন্ট করুন</span>
            </button>
          </div>
        </div>

        <div id="accounting-report-print-root" className="bg-white p-2 sm:p-4 rounded-xl">
          <PrintLetterpad madrasaInfo={madrasaInfo} logoUrl={logoUrl}>
            <div className="mb-6 text-center border-b border-slate-100 pb-4">
            <h2 className="text-xl sm:text-2xl font-bold text-slate-800">
              {selectedFundId !== "all" 
                ? `${filterFunds.find(f => f.id === selectedFundId)?.name || "ফান্ড"} - আয়-ব্যয় রিপোর্ট`
                : "মাসিক সাধারণ ও ফান্ডভিত্তিক হিসাবরক্ষণ রিপোর্ট"}
            </h2>
            <p className="text-slate-500 font-semibold text-xs mt-1.5">
              মাস: {month === "1" ? "জানুয়ারি" : month === "2" ? "ফেব্রুয়ারি" : month === "3" ? "মার্চ" : month === "4" ? "এপ্রিল" : month === "5" ? "মে" : month === "6" ? "জুন" : month === "7" ? "জুলাই" : month === "8" ? "আগস্ট" : month === "9" ? "সেপ্টেম্বর" : month === "10" ? "অক্টোবর" : month === "11" ? "নভেম্বর" : "ডিসেম্বর"} / বছর: {year}
            </p>
          </div>

          {reportError && <p role="alert">{reportError}</p>}
          {loading ? (
            <div data-route-loading="true" className="space-y-5">
              <StatCardsSkeleton count={4} routeLoading={false} />
              <TableSkeleton rows={6} columns={5} showAvatar={false} routeLoading={false} />
            </div>
          ) : report ? (
            <div className="space-y-8">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-emerald-50 border border-emerald-100 rounded-xl p-5 print:border-2 print:border-black print:bg-white">
                  <div className="flex items-center justify-between mb-3">
                    <div className="text-emerald-700 print:text-black font-semibold text-sm">মোট আয় (Income)</div>
                    <TrendingUp className="w-5 h-5 text-emerald-600 print:text-black" />
                  </div>
                  <div className="text-2xl font-bold text-emerald-950 print:text-black">
                    ৳ {report.totalIncome.toLocaleString('bn-BD')}
                  </div>
                  <p className="text-xs text-emerald-700/80 mt-1">চলতি মাসের সমুদয় আদায়</p>
                </div>

                <div className="bg-red-50 border border-red-100 rounded-xl p-5 print:border-2 print:border-black print:bg-white">
                  <div className="flex items-center justify-between mb-3">
                    <div className="text-red-700 print:text-black font-semibold text-sm">মোট ব্যয় (Expense)</div>
                    <TrendingDown className="w-5 h-5 text-red-600 print:text-black" />
                  </div>
                  <div className="text-2xl font-bold text-red-950 print:text-black">
                    ৳ {report.totalExpense.toLocaleString('bn-BD')}
                  </div>
                  <p className="text-xs text-red-700/80 mt-1">চলতি মাসের সমুদয় খরচ</p>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 print:border-2 print:border-black print:bg-white">
                  <div className="flex items-center justify-between mb-3">
                    <div className="text-slate-700 print:text-black font-semibold text-sm">চলতি মাসের নিট স্থিতি</div>
                    <Wallet className="w-5 h-5 text-slate-600 print:text-black" />
                  </div>
                  <div className={`text-2xl font-bold ${report.netBalance >= 0 ? 'text-slate-900 print:text-black' : 'text-red-600 print:text-black'}`}>
                    {report.netBalance < 0 ? '-' : ''}৳ {Math.abs(report.netBalance).toLocaleString('bn-BD')}
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    {report.netBalance >= 0 ? "চলতি মাসের নিট উদ্বৃত্ত" : "চলতি মাসের নিট ঘাটতি"}
                  </p>
                </div>

                <div className={`border rounded-xl p-5 print:border-2 print:border-black print:bg-white ${
                  (report.adjustedClosingBalance ?? report.netBalance) >= 0
                    ? 'bg-blue-50 border-blue-200'
                    : 'bg-amber-50 border-amber-200'
                }`}>
                  <div className="flex items-center justify-between mb-3">
                    <div className={`font-semibold text-sm print:text-black ${
                      (report.adjustedClosingBalance ?? report.netBalance) >= 0 ? 'text-blue-800' : 'text-amber-800'
                    }`}>
                      {(report.adjustedClosingBalance ?? report.netBalance) >= 0 ? "সমন্বয়কৃত সমাপনী স্থিতি" : "সমন্বয়কৃত মোট ঋণ/ঘাটতি"}
                    </div>
                    <Landmark className="w-5 h-5 text-blue-700 print:text-black" />
                  </div>
                  <div className={`text-2xl font-bold print:text-black ${
                    (report.adjustedClosingBalance ?? report.netBalance) >= 0 ? 'text-blue-950' : 'text-amber-900'
                  }`}>
                    {(report.adjustedClosingBalance ?? report.netBalance) < 0 ? '-' : ''}৳ {Math.abs(report.adjustedClosingBalance ?? report.netBalance).toLocaleString('bn-BD')}
                  </div>
                  <p className="text-xs text-slate-600 mt-1 truncate">
                    {report.previousBalance !== undefined && report.previousBalance !== 0 ? (
                      report.isDebt
                        ? `পূর্বের ঋণ সমন্বয়: -৳ ${Math.abs(report.previousBalance).toLocaleString('bn-BD')}`
                        : `পূর্বের উদ্বৃত্ত: +৳ ${report.previousBalance.toLocaleString('bn-BD')}`
                    ) : (
                      "পূর্বের স্থিতি: ৳ ০"
                    )}
                  </p>
                </div>
              </div>

              {/* Fund-wise Reconciliation Breakdown Table */}
              {report.fundStats && report.fundStats.length > 0 && (
                <div className="border border-slate-200 rounded-xl overflow-hidden print:border-black">
                  <div className="bg-slate-50 px-4 py-3 border-b border-slate-200 flex items-center justify-between print:bg-white print:border-black">
                    <div className="flex items-center gap-2">
                      <Landmark className="w-4 h-4 text-emerald-700 print:hidden" />
                      <h3 className="font-bold text-slate-800 text-sm sm:text-base print:text-black">
                        {selectedFundId !== "all"
                          ? `${filterFunds.find((f) => f.id === selectedFundId)?.name || "নির্দিষ্ট ফান্ড"} - আয়-ব্যয় সমন্বয়`
                          : "ফান্ডভিত্তিক আয়-ব্যয়ের পুঙ্খানুপুঙ্খ সমন্বয় (Fund Reconciliation)"}
                      </h3>
                    </div>
                    {selectedFundId !== "all" && (
                      <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 print:hidden">
                        ফিল্টার্ড ভিউ
                      </span>
                    )}
                  </div>
                  <table className="w-full text-left text-xs sm:text-sm border-collapse">
                    <thead className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200 print:bg-slate-200 print:border-black">
                      <tr>
                        <th className="py-2.5 px-4">ফান্ডের নাম</th>
                        <th className="py-2.5 px-4 text-right">পূর্বের জের (৳)</th>
                        <th className="py-2.5 px-4 text-right">চলতি জমা (৳)</th>
                        <th className="py-2.5 px-4 text-right">চলতি খরচ (৳)</th>
                        <th className="py-2.5 px-4 text-right">চলতি স্থিতি (৳)</th>
                        <th className="py-2.5 px-4 text-right">জার্নাল নিট (৳)</th><th className="py-2.5 px-4 text-right">সমাপনী স্থিতি (৳)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 print:divide-black">
                      {report.fundStats.map((f: any) => {
                        const prevBal = f.previousBalance ?? 0;
                        const closeBal = f.closingBalance ?? f.balance;
                        return (
                          <tr key={f.fund_id} className="hover:bg-slate-50/60 transition">
                            <td className="py-2.5 px-4 font-semibold text-slate-900 print:text-black">
                              {f.fund_name}
                            </td>
                            <td className={`py-2.5 px-4 text-right font-mono font-bold ${prevBal >= 0 ? "text-slate-600" : "text-amber-700"} print:text-black`}>
                              {prevBal < 0 ? "-" : ""}৳ {Math.abs(prevBal).toLocaleString('bn-BD')}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono font-bold text-emerald-800 print:text-black">
                              ৳ {f.income.toLocaleString('bn-BD')}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono font-bold text-red-700 print:text-black">
                              ৳ {f.expense.toLocaleString('bn-BD')}
                            </td>
                            <td className={`py-2.5 px-4 text-right font-mono font-bold ${f.balance >= 0 ? "text-slate-800" : "text-red-600"} print:text-black`}>
                              {f.balance < 0 ? "-" : ""}৳ {Math.abs(f.balance).toLocaleString('bn-BD')}
                            </td>
                            <td className="p-2 text-right">৳ {(f.movement||0).toLocaleString("bn-BD")}</td>
                            <td className={`py-2.5 px-4 text-right font-mono font-bold ${closeBal >= 0 ? "text-blue-900" : "text-amber-700"} bg-slate-50/60 print:text-black`}>
                              {closeBal < 0 ? "-" : ""}৳ {Math.abs(closeBal).toLocaleString('bn-BD')}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr className="bg-slate-100 font-bold border-t-2 border-slate-300 print:border-black">
                        <td className="py-2.5 px-4 text-slate-900 print:text-black">সর্বমোট:</td>
                        <td className={`py-2.5 px-4 text-right font-mono font-black ${(report.previousBalance ?? 0) >= 0 ? "text-slate-800" : "text-amber-800"} print:text-black`}>
                          {(report.previousBalance ?? 0) < 0 ? "-" : ""}৳ {Math.abs(report.previousBalance ?? 0).toLocaleString('bn-BD')}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-emerald-900 font-black print:text-black">
                          ৳ {report.totalIncome.toLocaleString('bn-BD')}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-red-950 font-black print:text-black">
                          ৳ {report.totalExpense.toLocaleString('bn-BD')}
                        </td>
                        <td className={`py-2.5 px-4 text-right font-mono font-black ${report.netBalance >= 0 ? "text-slate-900" : "text-red-700"} print:text-black`}>
                          {report.netBalance < 0 ? "-" : ""}৳ {Math.abs(report.netBalance).toLocaleString('bn-BD')}
                        </td>
                        <td className="p-2 text-right">৳ {report.fundStats.reduce((s,f)=>s+(f.movement||0),0).toLocaleString("bn-BD")}</td>
                        <td className={`py-2.5 px-4 text-right font-mono font-black ${(report.adjustedClosingBalance ?? report.netBalance) >= 0 ? "text-blue-950" : "text-amber-800"} bg-slate-200/70 print:text-black`}>
                          {(report.adjustedClosingBalance ?? report.netBalance) < 0 ? "-" : ""}৳ {Math.abs(report.adjustedClosingBalance ?? report.netBalance).toLocaleString('bn-BD')}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}

              <div className="border-t border-slate-200 pt-8 print:border-black">
                <h3 className="text-lg font-bold text-slate-800 mb-4 print:text-black">রিপোর্টের সারসংক্ষেপ</h3>
                <p className="text-slate-600 print:text-black">
                  {selectedFundId !== "all" ? (
                    <>
                      {month}/{year} মাসে <strong>{funds.find((f) => f.id === selectedFundId)?.name || "ফান্ডে"}</strong> মোট আদায় হয়েছে <strong>৳{report.totalIncome.toLocaleString('bn-BD')}</strong> এবং ব্যয় হয়েছে <strong>৳{report.totalExpense.toLocaleString('bn-BD')}</strong>। 
                      চলতি মাসের নিট স্থিতি <strong className={report.netBalance >= 0 ? 'text-emerald-600 print:text-black' : 'text-red-600 print:text-black'}>
                        {report.netBalance < 0 ? '-' : ''}৳{Math.abs(report.netBalance).toLocaleString('bn-BD')}
                      </strong> এবং পূর্বের জের (<strong>{(report.previousBalance ?? 0) < 0 ? '-' : ''}৳{Math.abs(report.previousBalance ?? 0).toLocaleString('bn-BD')}</strong>) ও জার্নাল সমন্বয় শেষে সমাপনী স্থিতি দাঁড়াচ্ছে <strong className={(report.adjustedClosingBalance ?? report.netBalance) >= 0 ? 'text-blue-700 print:text-black' : 'text-amber-700 print:text-black'}>
                        {(report.adjustedClosingBalance ?? report.netBalance) < 0 ? '-' : ''}৳{Math.abs(report.adjustedClosingBalance ?? report.netBalance).toLocaleString('bn-BD')}
                      </strong>।
                    </>
                  ) : (
                    <>
                      {month}/{year} মাসে মাদরাসার মোট আয় হয়েছে <strong>৳{report.totalIncome.toLocaleString('bn-BD')}</strong> এবং মোট ব্যয় হয়েছে <strong>৳{report.totalExpense.toLocaleString('bn-BD')}</strong>। 
                      চলতি মাসের নিট স্থিতি <strong className={report.netBalance >= 0 ? 'text-emerald-600 print:text-black' : 'text-red-600 print:text-black'}>
                        {report.netBalance < 0 ? '-' : ''}৳{Math.abs(report.netBalance).toLocaleString('bn-BD')}
                      </strong> এবং পূর্ববর্তী মাসের জের (<strong>{(report.previousBalance ?? 0) < 0 ? '-' : ''}৳{Math.abs(report.previousBalance ?? 0).toLocaleString('bn-BD')}</strong>) ও জার্নাল সমন্বয় শেষে সমাপনী স্থিতি দাঁড়াচ্ছে <strong className={(report.adjustedClosingBalance ?? report.netBalance) >= 0 ? 'text-blue-700 print:text-black' : 'text-amber-700 print:text-black'}>
                        {(report.adjustedClosingBalance ?? report.netBalance) < 0 ? '-' : ''}৳{Math.abs(report.adjustedClosingBalance ?? report.netBalance).toLocaleString('bn-BD')}
                      </strong>।
                    </>
                  )}
                </p>
              </div>
            </div>
          ) : null}
        </PrintLetterpad>
        </div>
      </div>
    </div>
  );
}
