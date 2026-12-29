"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Search, X, Filter } from "lucide-react";

const MONTHS_BN = [
  { value: "1", label: "জানুয়ারি" },
  { value: "2", label: "ফেব্রুয়ারি" },
  { value: "3", label: "মার্চ" },
  { value: "4", label: "এপ্রিল" },
  { value: "5", label: "মে" },
  { value: "6", label: "জুন" },
  { value: "7", label: "জুলাই" },
  { value: "8", label: "আগস্ট" },
  { value: "9", label: "সেপ্টেম্বর" },
  { value: "10", label: "অক্টোবর" },
  { value: "11", label: "নভেম্বর" },
  { value: "12", label: "ডিসেম্বর" },
];

const PAYMENT_METHODS = [
  { value: "", label: "সকল মাধ্যম" },
  { value: "Cash", label: "নগদ (Cash)" },
  { value: "bKash", label: "বিকাশ (bKash)" },
  { value: "Nagad", label: "নগদ (Nagad)" },
  { value: "Rocket", label: "রকেট (Rocket)" },
  { value: "Bank", label: "ব্যাংক (Bank)" },
];

export default function FeesFilterBar({
  basePath,
  initialQuery = "",
  initialMonth = "",
  initialYear = "",
  initialMethod = "",
}: {
  basePath: string;
  initialQuery?: string;
  initialMonth?: string;
  initialYear?: string;
  initialMethod?: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [q, setQ] = useState(initialQuery);
  const [month, setMonth] = useState(initialMonth);
  const [year, setYear] = useState(initialYear);
  const [method, setMethod] = useState(initialMethod);

  const currentYear = new Date().getFullYear();
  const years = Array.from({ length: 6 }, (_, i) => String(currentYear - i));

  const applyFilters = (next: { q: string; month: string; year: string; method: string }) => {
    const params = new URLSearchParams();
    if (next.q.trim()) params.set("q", next.q.trim());
    if (next.month) params.set("month", next.month);
    if (next.year) params.set("year", next.year);
    if (next.method) params.set("method", next.method);
    const qs = params.toString();
    startTransition(() => {
      router.push(qs ? `${basePath}?${qs}` : basePath);
    });
  };

  const hasFilters = Boolean(q.trim() || month || year || method);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        applyFilters({ q, month, year, method });
      }}
      className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 shadow-xs flex flex-col lg:flex-row lg:items-center gap-3"
    >
      <div className="relative flex-1 min-w-[200px]">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="রিসিট নং, শিক্ষার্থীর নাম, রোল বা জামাত খুঁজুন..."
          className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/60 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="মাস নির্বাচন"
          value={month}
          onChange={(e) => {
            const nextMonth = e.target.value;
            const nextYear = nextMonth && !year ? String(currentYear) : year;
            setMonth(nextMonth);
            setYear(nextYear);
            applyFilters({ q, month: nextMonth, year: nextYear, method });
          }}
          className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200"
        >
          <option value="">সকল মাস</option>
          {MONTHS_BN.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>

        <select
          aria-label="বছর নির্বাচন"
          value={year}
          onChange={(e) => {
            const nextYear = e.target.value;
            const nextMonth = nextYear ? month : "";
            setYear(nextYear);
            setMonth(nextMonth);
            applyFilters({ q, month: nextMonth, year: nextYear, method });
          }}
          className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200"
        >
          <option value="">সকল বছর</option>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>

        <select
          aria-label="পেমেন্ট মাধ্যম"
          value={method}
          onChange={(e) => {
            const nextMethod = e.target.value;
            setMethod(nextMethod);
            applyFilters({ q, month, year, method: nextMethod });
          }}
          className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200"
        >
          {PAYMENT_METHODS.map((m) => (
            <option key={m.value || "all"} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>

        <button
          type="submit"
          disabled={isPending}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold transition cursor-pointer disabled:opacity-60"
        >
          <Filter className="w-3.5 h-3.5" />
          <span>{isPending ? "খুঁজছে..." : "ফিল্টার"}</span>
        </button>

        {hasFilters && (
          <button
            type="button"
            onClick={() => {
              setQ("");
              setMonth("");
              setYear("");
              setMethod("");
              applyFilters({ q: "", month: "", year: "", method: "" });
            }}
            className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm transition cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>মুছুন</span>
          </button>
        )}
      </div>
    </form>
  );
}
