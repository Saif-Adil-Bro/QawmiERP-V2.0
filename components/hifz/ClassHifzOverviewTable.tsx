"use client";

import React, { useMemo, useState } from "react";
import { ArrowUpDown, AlertCircle, CheckCircle2, Users } from "lucide-react";
import {
  computeClassHifzOverview,
  STALLED_THRESHOLD_DAYS,
  type ClassHifzOverviewRow,
  type JuzHeatmapState,
} from "@/lib/hifz-analytics";
import type { HifzBundle } from "@/lib/hifz-utils";
import { toBanglaNumber } from "@/lib/numberToBangla";

interface ClassHifzOverviewTableProps {
  students: any[];
  bundle: HifzBundle;
  selectedStudentId?: string;
  onSelectStudent?: (studentId: string) => void;
  today?: string;
}

type SortKey = "stalled" | "juz" | "projected" | "pace" | "roll";

const MINI_BAR_COLORS: Record<JuzHeatmapState, string> = {
  memorised: "bg-emerald-500",
  in_progress: "bg-sky-500",
  in_revision: "bg-indigo-500",
  weak: "bg-rose-500",
  not_started: "bg-slate-200",
};

function formatDateBn(isoDate: string | null): string {
  if (!isoDate) return "পর্যাপ্ত তথ্য নেই";
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString("bn-BD", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export default function ClassHifzOverviewTable({
  students,
  bundle,
  selectedStudentId,
  onSelectStudent,
  today,
}: ClassHifzOverviewTableProps) {
  const [sortKey, setSortKey] = useState<SortKey>("stalled");
  const [sortAsc, setSortAsc] = useState<boolean>(false);

  const rows = useMemo(
    () => computeClassHifzOverview({ students, bundle, today }),
    [students, bundle, today]
  );

  const stalledCount = useMemo(
    () => rows.filter((r) => r.isStalled).length,
    [rows]
  );

  const sortedRows = useMemo(() => {
    const copy = [...rows];
    const dir = sortAsc ? 1 : -1;
    copy.sort((a: ClassHifzOverviewRow, b: ClassHifzOverviewRow) => {
      switch (sortKey) {
        case "stalled": {
          if (a.isStalled !== b.isStalled) return (a.isStalled ? -1 : 1) * (sortAsc ? -1 : 1);
          const da = a.daysSinceLastSabaq ?? 9999;
          const db = b.daysSinceLastSabaq ?? 9999;
          return (db - da) * (sortAsc ? -1 : 1);
        }
        case "juz":
          return (a.juzCompletedCount - b.juzCompletedCount) * dir;
        case "pace":
          return ((a.pacePagesPerDay ?? -1) - (b.pacePagesPerDay ?? -1)) * dir;
        case "projected": {
          const pa = a.projectedDate || "9999-12-31";
          const pb = b.projectedDate || "9999-12-31";
          return pa.localeCompare(pb) * dir;
        }
        case "roll":
        default: {
          const ra = Number(a.rollNumber) || 99999;
          const rb = Number(b.rollNumber) || 99999;
          return (ra - rb) * (sortAsc ? 1 : -1);
        }
      }
    });
    return copy;
  }, [rows, sortKey, sortAsc]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortAsc((prev) => !prev);
    } else {
      setSortKey(key);
      setSortAsc(key === "roll" || key === "projected");
    }
  };

  return (
    <div
      data-testid="class-hifz-overview-table"
      className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
            <Users className="w-5 h-5 text-emerald-600" />
            <span>জামাতভিত্তিক হিফজ ওভারভিউ ({toBanglaNumber(rows.length)} জন)</span>
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            <strong>স্থবির (Stalled)</strong> = শেষ{" "}
            {toBanglaNumber(STALLED_THRESHOLD_DAYS)} দিনে কোনো সবক লগ নেই · সারি ক্লিক করলে উপরের হিটম্যাপে সেই শিক্ষার্থীর বিস্তারিত দেখা যাবে।
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="px-2.5 py-1 rounded-full font-bold bg-amber-50 text-amber-900 border border-amber-200">
            স্থবির: {toBanglaNumber(stalledCount)} জন
          </span>
          {(
            [
              { key: "stalled", label: "স্থবির আগে" },
              { key: "juz", label: "পারা সম্পন্ন" },
              { key: "projected", label: "আনুমানিক তারিখ" },
              { key: "pace", label: "গতি" },
              { key: "roll", label: "রোল" },
            ] as Array<{ key: SortKey; label: string }>
          ).map((btn) => (
            <button
              key={btn.key}
              type="button"
              onClick={() => handleSort(btn.key)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-bold border transition cursor-pointer ${
                sortKey === btn.key
                  ? "bg-slate-900 text-white border-slate-900"
                  : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
              }`}
            >
              <ArrowUpDown className="w-3 h-3" />
              <span>{btn.label}</span>
            </button>
          ))}
        </div>
      </div>

      {sortedRows.length === 0 ? (
        <p className="text-xs text-slate-500 bg-slate-50 rounded-xl p-4 border border-slate-200">
          এই জামাতে কোনো শিক্ষার্থী পাওয়া যায়নি।
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-xs text-left border-collapse">
            <thead className="bg-slate-50 text-slate-700 font-bold">
              <tr>
                <th className="px-3 py-2.5">রোল ও শিক্ষার্থী</th>
                <th className="px-3 py-2.5">৩০-পারা হিটম্যাপ</th>
                <th className="px-3 py-2.5 text-center">সম্পন্ন পারা</th>
                <th className="px-3 py-2.5 text-right">গতি (৩০ দিন)</th>
                <th className="px-3 py-2.5">আনুমানিক খতম তারিখ</th>
                <th className="px-3 py-2.5">অবস্থা</th>
              </tr>
            </thead>
            <tbody>
              {sortedRows.map((row) => {
                const isSelected = selectedStudentId === row.studentId;
                return (
                  <tr
                    key={row.studentId}
                    onClick={() => onSelectStudent?.(row.studentId)}
                    className={`border-t border-slate-100 transition ${
                      onSelectStudent ? "cursor-pointer hover:bg-emerald-50/40" : ""
                    } ${isSelected ? "bg-emerald-50/70" : ""}`}
                  >
                    <td className="px-3 py-2.5">
                      <div className="font-bold text-slate-900">
                        {row.rollNumber ? `${toBanglaNumber(row.rollNumber)} · ` : ""}
                        {row.studentName}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {row.category === "khatmi" ? "খতমী" : "সবকী"} · বাকি{" "}
                        {toBanglaNumber(row.pagesRemaining)} পৃষ্ঠা
                      </div>
                    </td>

                    <td className="px-3 py-2.5">
                      <div className="flex items-center gap-0.5 min-w-[150px]" aria-label="৩০-পারা সংক্ষিপ্ত হিটম্যাপ">
                        {row.juzCells.map((c) => (
                          <span
                            key={c.juz}
                            title={`পারা ${toBanglaNumber(c.juz)}`}
                            className={`h-3.5 w-1.5 rounded-[2px] ${MINI_BAR_COLORS[c.state]}`}
                          />
                        ))}
                      </div>
                      {row.juzWeakCount > 0 && (
                        <div className="text-[10px] font-bold text-rose-700 mt-0.5">
                          দুর্বল পারা: {toBanglaNumber(row.juzWeakCount)}টি
                        </div>
                      )}
                    </td>

                    <td className="px-3 py-2.5 text-center font-extrabold text-emerald-700">
                      {toBanglaNumber(row.juzCompletedCount)} / ৩০
                    </td>

                    <td className="px-3 py-2.5 text-right font-mono text-slate-700">
                      {row.pacePagesPerDay !== null
                        ? `${toBanglaNumber(row.pacePagesPerDay)} পৃ/দিন`
                        : "—"}
                    </td>

                    <td className="px-3 py-2.5">
                      {row.isCompleted ? (
                        <span className="inline-flex items-center gap-1 font-bold text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          সম্পন্ন
                        </span>
                      ) : row.hasEnoughData && row.projectedDate ? (
                        <span className="font-bold text-teal-900">
                          {formatDateBn(row.projectedDate)}{" "}
                          <span className="text-[10px] font-normal text-slate-500">(আনুমানিক)</span>
                        </span>
                      ) : (
                        <span className="text-slate-500">পর্যাপ্ত তথ্য নেই</span>
                      )}
                    </td>

                    <td className="px-3 py-2.5">
                      {row.isStalled ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                          <AlertCircle className="w-3 h-3" />
                          <span>
                            স্থবির
                            {row.daysSinceLastSabaq !== null
                              ? ` (${toBanglaNumber(row.daysSinceLastSabaq)} দিন)`
                              : " (লগ নেই)"}
                          </span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          সচল
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
