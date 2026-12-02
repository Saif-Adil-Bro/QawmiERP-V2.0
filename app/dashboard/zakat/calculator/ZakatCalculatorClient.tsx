"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  Calculator,
  CheckCircle2,
  HeartHandshake,
  Info,
  Loader2,
  Printer,
  RotateCcw,
  Save,
  Settings2,
} from "lucide-react";
import { saveZakatCalculatorRates } from "@/app/actions/zakat";
import {
  calculateZakat,
  GRAMS_PER_BHORI,
  NISAB_GOLD_GRAMS,
  NISAB_SILVER_GRAMS,
  type ZakatCalculatorRates,
  type ZakatNisabStandard,
} from "@/lib/zakat-calculator";
import { toBanglaNumber } from "@/lib/numberToBangla";
import { printElementIsolated } from "@/lib/printUtils";

function formatTaka(n: number): string {
  return `৳${toBanglaNumber(Math.round(n).toLocaleString("en-US"))}`;
}

export default function ZakatCalculatorClient({
  initialRates,
  canEditRates,
  todayDhaka,
  madrasaInfo,
}: {
  initialRates: ZakatCalculatorRates;
  canEditRates: boolean;
  todayDhaka: string;
  madrasaInfo: { name: string; address: string; phone: string };
}) {
  // Saved rates
  const [rates, setRates] = useState<ZakatCalculatorRates>(initialRates);
  const [goldRateInput, setGoldRateInput] = useState(String(initialRates.goldRatePerGram));
  const [silverRateInput, setSilverRateInput] = useState(String(initialRates.silverRatePerGram));
  const [savingRates, setSavingRates] = useState(false);
  const [rateMessage, setRateMessage] = useState<{ type: "success" | "error"; text: string } | null>(
    null,
  );

  // Calculator inputs
  const [cash, setCash] = useState("");
  const [bank, setBank] = useState("");
  const [goldGrams, setGoldGrams] = useState("");
  const [silverGrams, setSilverGrams] = useState("");
  const [tradeGoods, setTradeGoods] = useState("");
  const [receivables, setReceivables] = useState("");
  const [other, setOther] = useState("");
  const [debts, setDebts] = useState("");
  const [standard, setStandard] = useState<ZakatNisabStandard>("silver");

  const effectiveRates = useMemo<ZakatCalculatorRates>(() => {
    const g = Number(goldRateInput);
    const s = Number(silverRateInput);
    return {
      goldRatePerGram: Number.isFinite(g) && g > 0 ? g : rates.goldRatePerGram,
      silverRatePerGram: Number.isFinite(s) && s > 0 ? s : rates.silverRatePerGram,
      updatedAt: rates.updatedAt,
    };
  }, [goldRateInput, silverRateInput, rates]);

  const result = useMemo(
    () =>
      calculateZakat(
        {
          cash: Number(cash) || 0,
          bank: Number(bank) || 0,
          goldGrams: Number(goldGrams) || 0,
          silverGrams: Number(silverGrams) || 0,
          tradeGoods: Number(tradeGoods) || 0,
          receivables: Number(receivables) || 0,
          other: Number(other) || 0,
          debts: Number(debts) || 0,
          standard,
        },
        effectiveRates,
      ),
    [cash, bank, goldGrams, silverGrams, tradeGoods, receivables, other, debts, standard, effectiveRates],
  );

  const handleSaveRates = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRates(true);
    setRateMessage(null);
    try {
      const res = await saveZakatCalculatorRates({
        goldRatePerGram: Number(goldRateInput),
        silverRatePerGram: Number(silverRateInput),
      });
      if (res.success && res.rates) {
        setRates(res.rates);
        setGoldRateInput(String(res.rates.goldRatePerGram));
        setSilverRateInput(String(res.rates.silverRatePerGram));
        setRateMessage({ type: "success", text: "স্বর্ণ ও রৌপ্যের বাজারদর সংরক্ষিত হয়েছে।" });
      } else {
        setRateMessage({
          type: "error",
          text: res.error || "দর সংরক্ষণ করা যায়নি।",
        });
      }
    } catch (err: any) {
      setRateMessage({
        type: "error",
        text: err?.message || "দর সংরক্ষণ করা যায়নি।",
      });
    } finally {
      setSavingRates(false);
    }
  };

  const handleResetInputs = () => {
    setCash("");
    setBank("");
    setGoldGrams("");
    setSilverGrams("");
    setTradeGoods("");
    setReceivables("");
    setOther("");
    setDebts("");
    setStandard("silver");
  };

  const handlePrint = () => {
    printElementIsolated("printable-zakat-calculation", "যাকাত হিসাব বিবরণী");
  };

  const donateHref =
    result.zakatDue > 0
      ? `/dashboard/zakat/collection?fund=${encodeURIComponent("যাকাত")}&amount=${encodeURIComponent(
          String(result.zakatDue),
        )}`
      : "/dashboard/zakat/collection";

  return (
    <div className="space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-emerald-100 text-emerald-700">
              <Calculator className="w-5 h-5" />
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
              যাকাত ক্যালকুলেটর (Zakat Calculator)
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            দাতা ও অভিভাবকদের জন্য নিসাব ও ২.৫% যাকাতের তাৎক্ষণিক হিসাব ও প্রিন্টযোগ্য বিবরণী
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleResetInputs}
            className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>রিসেট</span>
          </button>
          <button
            type="button"
            onClick={handlePrint}
            className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>হিসাব প্রিন্ট করুন</span>
          </button>
        </div>
      </div>

      {/* Market Rates Bar */}
      <form
        onSubmit={handleSaveRates}
        className="bg-amber-50/70 border border-amber-200 rounded-2xl p-4 sm:p-5 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-amber-900 font-bold text-xs sm:text-sm">
            <Settings2 className="w-4 h-4 text-amber-700" />
            <span>স্বর্ণ ও রৌপ্যের বাজারদর (প্রতি গ্রাম)</span>
          </div>
          <span className="text-[11px] font-semibold text-amber-800 bg-amber-100/80 px-2.5 py-1 rounded-full">
            বাজারের বর্তমান দর অনুযায়ী বদলে নিন
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end text-xs">
          <div>
            <label className="font-semibold text-slate-700 block mb-1">
              স্বর্ণের দর (৳ / গ্রাম)
            </label>
            <input
              type="number"
              min={1}
              step="0.01"
              value={goldRateInput}
              onChange={(e) => setGoldRateInput(e.target.value)}
              disabled={!canEditRates}
              className="w-full px-3 py-2 border border-amber-300 rounded-xl bg-white font-mono disabled:opacity-60"
            />
            <p className="text-[11px] text-slate-500 mt-0.5">
              ≈ {formatTaka(effectiveRates.goldRatePerGram * GRAMS_PER_BHORI)} / ভরি • নিসাব ({toBanglaNumber(NISAB_GOLD_GRAMS)} গ্রাম):{" "}
              <strong>{formatTaka(result.nisabGold)}</strong>
            </p>
          </div>

          <div>
            <label className="font-semibold text-slate-700 block mb-1">
              রৌপ্যের দর (৳ / গ্রাম)
            </label>
            <input
              type="number"
              min={1}
              step="0.01"
              value={silverRateInput}
              onChange={(e) => setSilverRateInput(e.target.value)}
              disabled={!canEditRates}
              className="w-full px-3 py-2 border border-amber-300 rounded-xl bg-white font-mono disabled:opacity-60"
            />
            <p className="text-[11px] text-slate-500 mt-0.5">
              ≈ {formatTaka(effectiveRates.silverRatePerGram * GRAMS_PER_BHORI)} / ভরি • নিসাব ({toBanglaNumber(NISAB_SILVER_GRAMS)} গ্রাম):{" "}
              <strong>{formatTaka(result.nisabSilver)}</strong>
            </p>
          </div>

          <div className="flex flex-col items-stretch sm:items-end justify-end gap-1.5">
            {canEditRates && (
              <button
                type="submit"
                disabled={savingRates}
                className="px-4 py-2 rounded-xl bg-amber-700 hover:bg-amber-800 text-white font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {savingRates ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                <span>দর সংরক্ষণ করুন</span>
              </button>
            )}
            {rateMessage && (
              <span
                className={`text-[11px] font-semibold flex items-center gap-1 ${
                  rateMessage.type === "success" ? "text-emerald-700" : "text-rose-700"
                }`}
              >
                {rateMessage.type === "success" ? (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5" />
                )}
                {rateMessage.text}
              </span>
            )}
          </div>
        </div>
      </form>

      {/* Main 2-Column Calculator + Live Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Inputs */}
        <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200/80 shadow-xs p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <h2 className="text-sm font-bold text-slate-900">যাকাতযোগ্য সম্পদ ও দেনার বিবরণ</h2>
            <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-xl text-xs">
              <button
                type="button"
                onClick={() => setStandard("silver")}
                className={`px-3 py-1.5 rounded-lg font-bold transition cursor-pointer ${
                  standard === "silver"
                    ? "bg-white text-emerald-700 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                রৌপ্য মান (প্রস্তাবিত)
              </button>
              <button
                type="button"
                onClick={() => setStandard("gold")}
                className={`px-3 py-1.5 rounded-lg font-bold transition cursor-pointer ${
                  standard === "gold"
                    ? "bg-white text-amber-700 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                স্বর্ণ মান
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <div>
              <label className="font-semibold text-slate-700 block mb-1">নগদ টাকা (হাতে জমা, ৳)</label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={cash}
                onChange={(e) => setCash(e.target.value)}
                placeholder="০"
                className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
              />
            </div>

            <div>
              <label className="font-semibold text-slate-700 block mb-1">ব্যাংক জমা / এফডিআর (৳)</label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={bank}
                onChange={(e) => setBank(e.target.value)}
                placeholder="০"
                className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
              />
            </div>

            <div>
              <label className="font-semibold text-slate-700 block mb-1">স্বর্ণ (গ্রাম)</label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={goldGrams}
                onChange={(e) => setGoldGrams(e.target.value)}
                placeholder="০"
                className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
              />
              {result.goldValue > 0 && (
                <p className="text-[11px] text-amber-700 mt-0.5 font-semibold">
                  মূল্য: {formatTaka(result.goldValue)}
                </p>
              )}
            </div>

            <div>
              <label className="font-semibold text-slate-700 block mb-1">রৌপ্য (গ্রাম)</label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={silverGrams}
                onChange={(e) => setSilverGrams(e.target.value)}
                placeholder="০"
                className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
              />
              {result.silverValue > 0 && (
                <p className="text-[11px] text-slate-600 mt-0.5 font-semibold">
                  মূল্য: {formatTaka(result.silverValue)}
                </p>
              )}
            </div>

            <div>
              <label className="font-semibold text-slate-700 block mb-1">
                ব্যবসার পণ্য / মজুদ মূল্য (৳)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={tradeGoods}
                onChange={(e) => setTradeGoods(e.target.value)}
                placeholder="০"
                className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
              />
            </div>

            <div>
              <label className="font-semibold text-slate-700 block mb-1">
                প্রাপ্য ঋণ (অন্যকে দেওয়া, ঐচ্ছিক, ৳)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={receivables}
                onChange={(e) => setReceivables(e.target.value)}
                placeholder="০"
                className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
              />
            </div>

            <div>
              <label className="font-semibold text-slate-700 block mb-1">
                অন্যান্য যাকাতযোগ্য সম্পদ (৳)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={other}
                onChange={(e) => setOther(e.target.value)}
                placeholder="০"
                className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
              />
            </div>

            <div>
              <label className="font-semibold text-rose-700 block mb-1">
                ঋণ / দেনা (বিয়োগযোগ্য, ৳)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={debts}
                onChange={(e) => setDebts(e.target.value)}
                placeholder="০"
                className="w-full px-3 py-2 border border-rose-300 rounded-xl font-mono bg-rose-50/30"
              />
            </div>
          </div>

          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-600 flex items-start gap-2">
            <Info className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
            <span>
              এই ক্যালকুলেটর নির্বাচিত মানের মূল্যভিত্তিক নিসাবের সাথে মোট নিট সম্পদ তুলনা করে।{" "}
              <strong className="text-slate-800">
                ওজনভিত্তিক নিসাবের ক্ষেত্রে আলেমের পরামর্শ নিন।
              </strong>
            </span>
          </div>
        </div>

        {/* Live Result + Printable Breakdown */}
        <div className="lg:col-span-5 space-y-4">
          <div
            id="printable-zakat-calculation"
            className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-5 sm:p-6 space-y-5"
          >
            <div className="text-center border-b border-slate-100 pb-3">
              <p className="text-sm font-extrabold text-slate-900">{madrasaInfo.name}</p>
              <p className="text-[11px] text-slate-500">যাকাত হিসাব বিবরণী • তারিখ: {todayDhaka}</p>
            </div>

            {/* Big Zakat Due Box */}
            <div
              className={`rounded-2xl p-5 text-center border ${
                result.isNisabReached
                  ? "bg-emerald-50 border-emerald-200"
                  : "bg-slate-50 border-slate-200"
              }`}
            >
              <p className="text-xs font-bold text-slate-600">প্রদেয় যাকাত (২.৫%)</p>
              <p
                className={`text-3xl sm:text-4xl font-black mt-1 ${
                  result.isNisabReached ? "text-emerald-800" : "text-slate-500"
                }`}
              >
                {formatTaka(result.zakatDue)}
              </p>
              <p className="text-xs font-semibold mt-2">
                {result.isNisabReached ? (
                  <span className="text-emerald-700">
                    নিসাব পূর্ণ হয়েছে ({result.chosenStandard === "gold" ? "স্বর্ণ মান" : "রৌপ্য মান"}:{" "}
                    {formatTaka(result.chosenNisab)})
                  </span>
                ) : (
                  <span className="text-slate-500">
                    নিসাব পূর্ণ হয়নি (প্রয়োজন {formatTaka(result.chosenNisab)})
                  </span>
                )}
              </p>
            </div>

            {/* Breakdown Table */}
            <div className="space-y-2 text-xs">
              <h3 className="font-bold text-slate-800">হিসাবের বিবরণ</h3>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                <div className="flex justify-between px-3 py-2">
                  <span className="text-slate-600">নগদ টাকা</span>
                  <span className="font-semibold">{formatTaka(result.cash)}</span>
                </div>
                <div className="flex justify-between px-3 py-2">
                  <span className="text-slate-600">ব্যাংক জমা</span>
                  <span className="font-semibold">{formatTaka(result.bank)}</span>
                </div>
                <div className="flex justify-between px-3 py-2">
                  <span className="text-slate-600">
                    স্বর্ণ ({toBanglaNumber(result.goldGrams)} গ্রাম)
                  </span>
                  <span className="font-semibold">{formatTaka(result.goldValue)}</span>
                </div>
                <div className="flex justify-between px-3 py-2">
                  <span className="text-slate-600">
                    রৌপ্য ({toBanglaNumber(result.silverGrams)} গ্রাম)
                  </span>
                  <span className="font-semibold">{formatTaka(result.silverValue)}</span>
                </div>
                <div className="flex justify-between px-3 py-2">
                  <span className="text-slate-600">ব্যবসার পণ্য / মজুদ</span>
                  <span className="font-semibold">{formatTaka(result.tradeGoods)}</span>
                </div>
                <div className="flex justify-between px-3 py-2">
                  <span className="text-slate-600">প্রাপ্য ঋণ</span>
                  <span className="font-semibold">{formatTaka(result.receivables)}</span>
                </div>
                <div className="flex justify-between px-3 py-2">
                  <span className="text-slate-600">অন্যান্য সম্পদ</span>
                  <span className="font-semibold">{formatTaka(result.other)}</span>
                </div>
                <div className="flex justify-between px-3 py-2 bg-slate-50 font-bold">
                  <span>মোট যাকাতযোগ্য সম্পদ</span>
                  <span>{formatTaka(result.totalAssets)}</span>
                </div>
                <div className="flex justify-between px-3 py-2 text-rose-700">
                  <span>বাদ: ঋণ / দেনা</span>
                  <span className="font-semibold">− {formatTaka(result.debts)}</span>
                </div>
                <div className="flex justify-between px-3 py-2.5 bg-emerald-50/70 font-extrabold text-emerald-950">
                  <span>নিট যাকাতযোগ্য সম্পদ</span>
                  <span>{formatTaka(result.netZakatable)}</span>
                </div>
              </div>

              <p className="text-[10.5px] text-slate-500 pt-1">
                * ওজনভিত্তিক নিসাবের ক্ষেত্রে আলেমের পরামর্শ নিন।
              </p>
            </div>
          </div>

          {result.zakatDue > 0 && (
            <Link
              href={donateHref}
              className="w-full py-3 px-4 rounded-2xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-bold flex items-center justify-center gap-2 shadow-xs transition"
            >
              <HeartHandshake className="w-4 h-4" />
              <span>দান হিসেবে নিন ({formatTaka(result.zakatDue)})</span>
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
