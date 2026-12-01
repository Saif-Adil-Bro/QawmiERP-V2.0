"use client";

import React, { useMemo, useState } from "react";
import {
  CalendarClock,
  TrendingUp,
  TrendingDown,
  Minus,
  AlertCircle,
  CheckCircle2,
  BookOpen,
  Info,
} from "lucide-react";
import {
  computeStudentHifzAnalytics,
  STALLED_THRESHOLD_DAYS,
  type JuzHeatmapCell,
  type JuzHeatmapState,
} from "@/lib/hifz-analytics";
import type { HifzBundle } from "@/lib/hifz-utils";
import type { ParaRevisionRecord } from "@/lib/hifz-mushaf";
import { toBanglaNumber } from "@/lib/numberToBangla";

interface HifzAnalyticsPanelProps {
  studentId: string;
  studentName?: string;
  bundle: HifzBundle;
  revisionsMap?: Record<number, ParaRevisionRecord>;
  today?: string;
}

const STATE_STYLES: Record<
  JuzHeatmapState,
  { labelBn: string; cellClass: string; badgeClass: string; dotClass: string }
> = {
  memorised: {
    labelBn: "মুখস্থ",
    cellClass: "bg-emerald-500 text-white border-emerald-600 hover:bg-emerald-600",
    badgeClass: "bg-emerald-100 text-emerald-800 border-emerald-200",
    dotClass: "bg-emerald-500",
  },
  in_progress: {
    labelBn: "চলমান",
    cellClass: "bg-sky-500 text-white border-sky-600 hover:bg-sky-600",
    badgeClass: "bg-sky-100 text-sky-800 border-sky-200",
    dotClass: "bg-sky-500",
  },
  in_revision: {
    labelBn: "দোহরাই চলছে",
    cellClass: "bg-indigo-500 text-white border-indigo-600 hover:bg-indigo-600",
    badgeClass: "bg-indigo-100 text-indigo-800 border-indigo-200",
    dotClass: "bg-indigo-500",
  },
  weak: {
    labelBn: "দুর্বল / মনোযোগ প্রয়োজন",
    cellClass: "bg-rose-500 text-white border-rose-600 hover:bg-rose-600",
    badgeClass: "bg-rose-100 text-rose-800 border-rose-200",
    dotClass: "bg-rose-500",
  },
  not_started: {
    labelBn: "শুরু হয়নি",
    cellClass: "bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
    dotClass: "bg-slate-300",
  },
};

function formatDateBn(isoDate: string | null): string {
  if (!isoDate) return "—";
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString("bn-BD", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export default function HifzAnalyticsPanel({
  studentId,
  studentName,
  bundle,
  revisionsMap,
  today,
}: HifzAnalyticsPanelProps) {
  const analytics = useMemo(() => {
    const profile = (bundle.hifz_profiles || []).find(
      (p) => String(p.student_id) === String(studentId)
    );
    return computeStudentHifzAnalytics({
      studentId,
      profile,
      logs: bundle.hifz_logs || [],
      weeklySabinas: bundle.hifz_weekly_sabina || [],
      revisionsMap,
      today,
    });
  }, [studentId, bundle, revisionsMap, today]);

  const [selectedJuz, setSelectedJuz] = useState<number | null>(null);

  const activeCell: JuzHeatmapCell | null = useMemo(() => {
    if (selectedJuz !== null) {
      return analytics.juzCells.find((c) => c.juz === selectedJuz) || null;
    }
    return null;
  }, [selectedJuz, analytics.juzCells]);

  const { projection } = analytics;

  return (
    <div
      data-testid="hifz-analytics-panel"
      className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 sm:p-6 space-y-5"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <BookOpen className="w-5 h-5 text-emerald-600" />
            <h3 className="text-base sm:text-lg font-extrabold text-slate-900">
              ৩০-পারা হিটম্যাপ ও আনুমানিক খতম বিশ্লেষণ
            </h3>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
              {analytics.category === "khatmi" ? "খতমী" : "সবকী"}
            </span>
            {analytics.isStalled && (
              <span
                data-testid="hifz-stalled-badge"
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300"
              >
                <AlertCircle className="w-3.5 h-3.5" />
                <span>
                  স্থবির (শেষ {toBanglaNumber(STALLED_THRESHOLD_DAYS)} দিনে কোনো সবক নেই)
                </span>
              </span>
            )}
          </div>
          {studentName && (
            <p className="text-xs text-slate-500">
              শিক্ষার্থী: <strong className="text-slate-700">{studentName}</strong> — খাতার দৈনিক লগ থেকে স্বয়ংক্রিয়ভাবে হিসাবকৃত
            </p>
          )}
        </div>

        <div className="text-xs font-bold text-slate-700 bg-slate-50 px-3 py-2 rounded-xl border border-slate-200">
          সম্পন্ন পারা:{" "}
          <span className="text-emerald-700">
            {toBanglaNumber(analytics.juzCompletedCount)} / ৩০
          </span>{" "}
          ({toBanglaNumber(projection.overallPercent)}%)
        </div>
      </div>

      {/* Projected Khatm Date + Pacing Summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
        {/* Remaining Pages */}
        <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-1.5">
          <div className="text-xs font-bold text-slate-500">খতম সম্পন্ন হতে বাকি পৃষ্ঠা</div>
          <div className="text-xl font-black text-slate-900">
            {projection.isCompleted ? (
              <span className="inline-flex items-center gap-1.5 text-emerald-700">
                <CheckCircle2 className="w-5 h-5" />
                খতম সম্পন্ন
              </span>
            ) : (
              <>
                {toBanglaNumber(projection.pagesRemaining)}{" "}
                <span className="text-xs font-bold text-slate-500">
                  / {toBanglaNumber(projection.totalMushafPages)} পৃষ্ঠা
                </span>
              </>
            )}
          </div>
          <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-600 rounded-full transition-all"
              style={{ width: `${Math.min(100, projection.overallPercent)}%` }}
            />
          </div>
        </div>

        {/* Projected Completion Date (Explicitly Estimate) */}
        <div
          data-testid="hifz-projected-khatm-card"
          className="rounded-2xl border border-teal-200 bg-teal-50/60 p-4 space-y-1.5"
        >
          <div className="flex items-center justify-between gap-2 text-xs font-bold text-teal-800">
            <span className="inline-flex items-center gap-1">
              <CalendarClock className="w-4 h-4" />
              আনুমানিক খতম তারিখ
            </span>
            <span className="px-2 py-0.5 rounded-full text-[10px] bg-white border border-teal-200 text-teal-700">
              আনুমানিক
            </span>
          </div>

          {projection.isCompleted ? (
            <div className="text-base font-extrabold text-emerald-700">
              বর্তমান খতম সম্পন্ন হয়েছে
            </div>
          ) : projection.hasEnoughData && projection.projectedDate ? (
            <>
              <div className="text-lg font-black text-teal-950">
                {formatDateBn(projection.projectedDate)}
              </div>
              <div className="text-[11px] font-semibold text-teal-800">
                গতি: <strong>{toBanglaNumber(projection.pacePagesPerDay ?? 0)} পৃষ্ঠা/দিন</strong>{" "}
                (শেষ {toBanglaNumber(projection.spanDays)} দিনে{" "}
                {toBanglaNumber(projection.trailingPages)} পৃষ্ঠা, আনুমানিক{" "}
                {toBanglaNumber(projection.projectedDaysRemaining ?? 0)} দিন বাকি)
              </div>
            </>
          ) : (
            <>
              <div className="text-base font-extrabold text-slate-700">পর্যাপ্ত তথ্য নেই</div>
              <div className="text-[11px] text-slate-500">
                আনুমানিক তারিখ দেখাতে শেষ ৩০ দিনে অন্তত ৩ দিনের সবক লগ প্রয়োজন (বর্তমান:{" "}
                {toBanglaNumber(projection.activeDaysInWindow)} দিন)
              </div>
            </>
          )}
        </div>

        {/* Pacing Line: This Month vs Last Month */}
        <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-1.5">
          <div className="text-xs font-bold text-slate-500">মাসিক গতির তুলনা (এই মাস বনাম গত মাস)</div>
          <div className="flex items-center gap-2 text-sm font-extrabold">
            {projection.trend === "up" && (
              <span className="inline-flex items-center gap-1 text-emerald-700">
                <TrendingUp className="w-4 h-4" />
                গতি বেড়েছে
                {projection.trendDeltaPct !== null &&
                  ` (+${toBanglaNumber(projection.trendDeltaPct)}%)`}
              </span>
            )}
            {projection.trend === "down" && (
              <span className="inline-flex items-center gap-1 text-rose-700">
                <TrendingDown className="w-4 h-4" />
                গতি কমেছে
                {projection.trendDeltaPct !== null &&
                  ` (${toBanglaNumber(projection.trendDeltaPct)}%)`}
              </span>
            )}
            {projection.trend === "steady" && (
              <span className="inline-flex items-center gap-1 text-indigo-700">
                <Minus className="w-4 h-4" />
                গতি স্থিতিশীল
              </span>
            )}
            {projection.trend === "insufficient" && (
              <span className="text-slate-500 text-xs font-bold">
                তুলনার জন্য পর্যাপ্ত তথ্য নেই
              </span>
            )}
          </div>
          <div className="text-[11px] text-slate-600">
            এই মাস: <strong>{toBanglaNumber(projection.thisMonthPages)} পৃষ্ঠা</strong> (
            {toBanglaNumber(projection.thisMonthPace)}/দিন) · গত মাস:{" "}
            <strong>{toBanglaNumber(projection.lastMonthPages)} পৃষ্ঠা</strong> (
            {toBanglaNumber(projection.lastMonthPace)}/দিন)
          </div>
        </div>
      </div>

      {/* 30-Juz Heatmap Row */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-extrabold text-slate-800">
            ৩০-পারা হিটম্যাপ (যেকোনো পারায় ক্লিক করে বিস্তারিত দেখুন)
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] font-semibold text-slate-600">
            {(
              ["memorised", "in_progress", "in_revision", "weak", "not_started"] as JuzHeatmapState[]
            ).map((st) => (
              <span key={st} className="inline-flex items-center gap-1.5">
                <span className={`w-2.5 h-2.5 rounded-sm ${STATE_STYLES[st].dotClass}`} />
                <span>{STATE_STYLES[st].labelBn}</span>
              </span>
            ))}
          </div>
        </div>

        <div
          data-testid="hifz-30-juz-heatmap"
          className="grid grid-cols-6 sm:grid-cols-10 md:grid-cols-[repeat(15,minmax(0,1fr))] xl:grid-cols-[repeat(30,minmax(0,1fr))] gap-1.5"
        >
          {analytics.juzCells.map((cell) => {
            const style = STATE_STYLES[cell.state];
            const isSelected = selectedJuz === cell.juz;
            return (
              <button
                key={cell.juz}
                type="button"
                data-testid={`juz-cell-${cell.juz}`}
                data-juz-state={cell.state}
                onClick={() => setSelectedJuz(isSelected ? null : cell.juz)}
                title={`পারা ${toBanglaNumber(cell.juz)} — ${style.labelBn} (${toBanglaNumber(cell.pagesDone)}/${toBanglaNumber(cell.totalPages)} পৃষ্ঠা)`}
                className={`h-10 rounded-lg border text-xs font-extrabold flex flex-col items-center justify-center transition cursor-pointer ${
                  style.cellClass
                } ${isSelected ? "ring-2 ring-offset-1 ring-slate-900 scale-105" : ""}`}
              >
                <span>{toBanglaNumber(cell.juz)}</span>
              </button>
            );
          })}
        </div>

        {/* Selected Juz Detail Box */}
        {activeCell ? (
          <div
            data-testid="juz-detail-panel"
            className="rounded-2xl border border-slate-200 bg-slate-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
          >
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-extrabold text-slate-900">
                  পারা {toBanglaNumber(activeCell.juz)}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                    STATE_STYLES[activeCell.state].badgeClass
                  }`}
                >
                  {STATE_STYLES[activeCell.state].labelBn}
                </span>
                {activeCell.weakReason && (
                  <span className="text-rose-700 font-semibold">· {activeCell.weakReason}</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-600">
                <span>
                  পৃষ্ঠা সম্পন্ন:{" "}
                  <strong className="text-slate-900">
                    {toBanglaNumber(activeCell.pagesDone)} / {toBanglaNumber(activeCell.totalPages)}
                  </strong>{" "}
                  ({toBanglaNumber(activeCell.percent)}%)
                </span>
                <span>
                  শেষ সবক:{" "}
                  <strong className="text-slate-900">
                    {formatDateBn(activeCell.lastSabaqDate)}
                  </strong>
                </span>
                <span>
                  শেষ দোহরাই:{" "}
                  <strong className="text-slate-900">
                    {formatDateBn(activeCell.lastRevisionDate)}
                  </strong>
                </span>
                <span>
                  মোট ভুল:{" "}
                  <strong
                    className={
                      activeCell.errorCount > 0 ? "text-rose-700" : "text-slate-900"
                    }
                  >
                    {toBanglaNumber(activeCell.errorCount)}টি
                  </strong>
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setSelectedJuz(null)}
              className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-bold hover:bg-slate-100 shrink-0 cursor-pointer"
            >
              বন্ধ করুন
            </button>
          </div>
        ) : (
          <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
            <Info className="w-3.5 h-3.5 shrink-0" />
            <span>
              কোনো পারার পৃষ্ঠা, শেষ সবক, শেষ দোহরাই ও ভুলের হিসাব দেখতে উপরের ৩০-পারা ঘরের যেকোনোটিতে ক্লিক করুন।
            </span>
          </p>
        )}
      </div>
    </div>
  );
}
