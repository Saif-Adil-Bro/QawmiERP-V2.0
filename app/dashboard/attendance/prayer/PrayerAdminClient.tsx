"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, BarChart3, CheckCircle2, ClipboardCheck } from "lucide-react";
import PrayerMarkingForm from "@/components/attendance/PrayerMarkingForm";
import {
  WAQT_LABELS_BN,
  WAQT_LIST,
  type ClassPrayerSummaryRow,
  type MissingPrayerAlert,
  type PrayerAttendanceRecord,
  type PrayerClassLite,
  type PrayerStudentLite,
  type StudentPrayerReportRow,
} from "@/lib/prayer-attendance";
import { toBanglaNumber } from "@/lib/numberToBangla";

interface PrayerAdminClientProps {
  schemaReady: boolean;
  today: string;
  startDate: string;
  endDate: string;
  selectedClassId: string;
  classes: PrayerClassLite[];
  students: PrayerStudentLite[];
  todayRows: PrayerAttendanceRecord[];
  studentStats: StudentPrayerReportRow[];
  classSummary: ClassPrayerSummaryRow[];
  missingTodayAlerts: MissingPrayerAlert[];
}

export default function PrayerAdminClient({
  schemaReady,
  today,
  startDate,
  endDate,
  selectedClassId,
  classes,
  students,
  todayRows,
  studentStats,
  classSummary,
  missingTodayAlerts,
}: PrayerAdminClientProps) {
  const router = useRouter();
  const [tab, setTab] = useState<"mark" | "report" | "missing">("mark");
  const [rangeStart, setRangeStart] = useState(startDate);
  const [rangeEnd, setRangeEnd] = useState(endDate);
  const [filterClass, setFilterClass] = useState(selectedClassId);

  const applyRange = (start: string, end: string, cls: string) => {
    const qs = new URLSearchParams();
    qs.set("start", start);
    qs.set("end", end);
    if (cls) qs.set("class_id", cls);
    router.push(`/dashboard/attendance/prayer?${qs.toString()}`);
  };

  const setPresetDays = (days: number) => {
    const [y, m, d] = today.split("-").map(Number);
    const startDt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) - (days - 1)));
    const s = startDt.toISOString().slice(0, 10);
    setRangeStart(s);
    setRangeEnd(today);
    applyRange(s, today, filterClass);
  };

  return (
    <div className="space-y-5">
      {!schemaReady && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs font-semibold text-amber-900">
          নামাজের হাজিরা টেবিল এখনো ডাটাবেজে তৈরি হয়নি। এই ফিচার চালু করতে{" "}
          <code className="font-mono">supabase_round17_prayer_attendance_migration.sql</code>{" "}
          মাইগ্রেশনটি রান করুন।
        </div>
      )}

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
        <button
          type="button"
          onClick={() => setTab("mark")}
          className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer ${
            tab === "mark"
              ? "bg-emerald-700 text-white shadow-xs"
              : "bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
          }`}
        >
          <ClipboardCheck className="w-4 h-4" />
          <span>দৈনিক হাজিরা গ্রহণ</span>
        </button>

        <button
          type="button"
          onClick={() => setTab("report")}
          className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer ${
            tab === "report"
              ? "bg-emerald-700 text-white shadow-xs"
              : "bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
          }`}
        >
          <BarChart3 className="w-4 h-4" />
          <span>সাপ্তাহিক / মাসিক রিপোর্ট</span>
        </button>

        <button
          type="button"
          onClick={() => setTab("missing")}
          className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer ${
            tab === "missing"
              ? "bg-rose-600 text-white shadow-xs"
              : "bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
          }`}
        >
          <AlertTriangle className="w-4 h-4" />
          <span>
            আজকের অচিহ্নিত ওয়াক্ত ({toBanglaNumber(missingTodayAlerts.length)})
          </span>
        </button>
      </div>

      {tab === "mark" && (
        <PrayerMarkingForm
          classes={classes}
          students={students}
          initialDate={today}
          initialClassId={selectedClassId || classes[0]?.id}
          initialRecords={todayRows}
          onSaved={() => router.refresh()}
        />
      )}

      {tab === "report" && (
        <div className="space-y-6">
          {/* Date Range & Class Filter */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">শুরু তারিখ</label>
              <input
                type="date"
                value={rangeStart}
                onChange={(e) => setRangeStart(e.target.value)}
                className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">শেষ তারিখ</label>
              <input
                type="date"
                value={rangeEnd}
                onChange={(e) => setRangeEnd(e.target.value)}
                className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">জামাত</label>
              <select
                value={filterClass}
                onChange={(e) => setFilterClass(e.target.value)}
                className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs bg-white"
              >
                <option value="">সকল জামাত</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => applyRange(rangeStart, rangeEnd, filterClass)}
              className="px-4 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold cursor-pointer"
            >
              ফিল্টার করুন
            </button>
            <div className="flex gap-1.5 ml-auto">
              <button
                type="button"
                onClick={() => setPresetDays(7)}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold cursor-pointer"
              >
                সাপ্তাহিক (৭ দিন)
              </button>
              <button
                type="button"
                onClick={() => setPresetDays(30)}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold cursor-pointer"
              >
                মাসিক (৩০ দিন)
              </button>
            </div>
          </div>

          {/* Per-Class Jamaat Rate Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {classSummary.map((cls) => (
              <div
                key={cls.classId}
                className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-1.5"
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-sm text-slate-900">{cls.className}</span>
                  <span className="text-sm font-extrabold font-mono text-emerald-700">
                    {toBanglaNumber(cls.jamaatRate)}%
                  </span>
                </div>
                <div className="text-xs text-slate-500">
                  শিক্ষার্থী: {toBanglaNumber(cls.studentCount)} | চিহ্নিত ওয়াক্ত:{" "}
                  {toBanglaNumber(cls.markedWaqt)}
                </div>
                <div className="text-[11px] flex gap-3 pt-1">
                  <span className="text-emerald-700 font-semibold">
                    উপস্থিত: {toBanglaNumber(cls.present)}
                  </span>
                  <span className="text-rose-600 font-semibold">
                    অনুপস্থিত: {toBanglaNumber(cls.absent)}
                  </span>
                  <span className="text-blue-600 font-semibold">
                    ছুটি: {toBanglaNumber(cls.leave)}
                  </span>
                </div>
              </div>
            ))}
          </div>

          {/* Per-Student Waqt Count Table */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b">
                  <tr>
                    <th className="px-4 py-3 font-bold">শিক্ষার্থী</th>
                    {WAQT_LIST.map((w) => (
                      <th key={w} className="px-3 py-3 font-bold text-center">
                        {WAQT_LABELS_BN[w]}
                      </th>
                    ))}
                    <th className="px-3 py-3 font-bold text-center">উপস্থিত</th>
                    <th className="px-3 py-3 font-bold text-center">অনুপস্থিত</th>
                    <th className="px-3 py-3 font-bold text-center">ছুটি</th>
                    <th className="px-3 py-3 font-bold text-right">জামাত হার</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {studentStats.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="px-4 py-10 text-center text-slate-400">
                        কোনো শিক্ষার্থী পাওয়া যায়নি।
                      </td>
                    </tr>
                  ) : (
                    studentStats.map((st) => (
                      <tr key={st.studentId} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-bold text-slate-900">{st.studentName}</div>
                          <div className="text-[11px] text-slate-500">
                            রোল: {toBanglaNumber(st.rollNumber)} | {st.className}
                          </div>
                        </td>
                        {WAQT_LIST.map((w) => (
                          <td key={w} className="px-3 py-3 text-center font-mono">
                            {toBanglaNumber(st.byWaqt[w].present)}
                          </td>
                        ))}
                        <td className="px-3 py-3 text-center font-bold text-emerald-700 font-mono">
                          {toBanglaNumber(st.present)}
                        </td>
                        <td className="px-3 py-3 text-center font-bold text-rose-600 font-mono">
                          {toBanglaNumber(st.absent)}
                        </td>
                        <td className="px-3 py-3 text-center font-bold text-blue-600 font-mono">
                          {toBanglaNumber(st.leave)}
                        </td>
                        <td className="px-3 py-3 text-right font-extrabold font-mono text-slate-900">
                          {st.markedWaqt > 0 ? `${toBanglaNumber(st.jamaatRate)}%` : "—"}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === "missing" && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-5 py-3.5 border-b bg-slate-50 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-800">
              আজকের ({toBanglaNumber(today)}) অচিহ্নিত জামাত ও ওয়াক্ত
            </h2>
            <span className="text-xs text-slate-500">
              অচিহ্নিত ওয়াক্ত কখনোই উপস্থিত হিসেবে গণ্য হয় না
            </span>
          </div>
          {missingTodayAlerts.length === 0 ? (
            <div className="p-10 text-center text-emerald-700 text-sm font-semibold flex flex-col items-center gap-2">
              <CheckCircle2 className="w-8 h-8" />
              <span>আলহামদুলিল্লাহ! আজকের সকল জামাত ও ওয়াক্তের নামাজের হাজিরা সম্পন্ন হয়েছে।</span>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {missingTodayAlerts.map((al) => (
                <div
                  key={`${al.classId}-${al.waqt}`}
                  className="px-5 py-3 flex items-center justify-between text-xs"
                >
                  <div>
                    <span className="font-bold text-slate-900">{al.className}</span>
                    <span className="mx-2 text-slate-300">|</span>
                    <span className="font-semibold text-indigo-700">{al.waqtLabelBn}</span>
                  </div>
                  <span
                    className={`px-2.5 py-0.5 rounded-full font-bold border ${
                      al.status === "UNMARKED"
                        ? "bg-rose-50 text-rose-700 border-rose-200"
                        : "bg-amber-50 text-amber-800 border-amber-200"
                    }`}
                  >
                    {al.status === "UNMARKED"
                      ? `সম্পূর্ণ অচিহ্নিত (০/${toBanglaNumber(al.studentCount)})`
                      : `আংশিক (${toBanglaNumber(al.markedCount)}/${toBanglaNumber(al.studentCount)})`}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
