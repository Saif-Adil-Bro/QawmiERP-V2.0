"use client";

import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  XCircle,
  Clock,
  Save,
  Loader2,
  AlertCircle,
  CheckCheck,
} from "lucide-react";
import {
  getPrayerAttendanceForDate,
  savePrayerAttendance,
} from "@/app/actions/prayer-attendance";
import {
  PRAYER_STATUS_LABELS_BN,
  WAQT_LABELS_BN,
  WAQT_LIST,
  type PrayerAttendanceRecord,
  type PrayerClassLite,
  type PrayerStatus,
  type PrayerStudentLite,
  type PrayerWaqt,
} from "@/lib/prayer-attendance";
import { toBanglaNumber } from "@/lib/numberToBangla";

interface PrayerMarkingFormProps {
  classes: PrayerClassLite[];
  students: PrayerStudentLite[];
  initialDate: string;
  initialClassId?: string;
  initialWaqt?: PrayerWaqt;
  initialRecords?: PrayerAttendanceRecord[];
  /** When true (teacher portal), changing class navigates/filters via prop or local state */
  onSaved?: () => void;
}

export default function PrayerMarkingForm({
  classes,
  students,
  initialDate,
  initialClassId,
  initialWaqt = "fajr",
  initialRecords = [],
  onSaved,
}: PrayerMarkingFormProps) {
  const [selectedClassId, setSelectedClassId] = useState(
    initialClassId || classes[0]?.id || ""
  );
  const [date, setDate] = useState(initialDate);
  const [waqt, setWaqt] = useState<PrayerWaqt>(initialWaqt);
  const [loadingRows, setLoadingRows] = useState(false);
  const [saving, setSaving] = useState(false);
  const [banner, setBanner] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [statusMap, setStatusMap] = useState<Record<string, PrayerStatus>>(() => {
    const map: Record<string, PrayerStatus> = {};
    for (const r of initialRecords) {
      if (r.date === initialDate && r.waqt === initialWaqt) {
        map[r.student_id] = r.status;
      }
    }
    return map;
  });

  const classStudents = useMemo(() => {
    if (!selectedClassId) return students;
    return students.filter((s) => String(s.class_id || "") === selectedClassId);
  }, [students, selectedClassId]);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoadingRows(true);
      try {
        const res = await getPrayerAttendanceForDate({
          date,
          waqt,
          classId: selectedClassId || null,
        });
        if (!active) return;
        const next: Record<string, PrayerStatus> = {};
        for (const r of res.rows) {
          next[r.student_id] = r.status;
        }
        setStatusMap(next);
      } catch {
        // Keep current state on transient read error
      } finally {
        if (active) setLoadingRows(false);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [date, waqt, selectedClassId]);

  const markAll = (st: PrayerStatus) => {
    const next: Record<string, PrayerStatus> = { ...statusMap };
    for (const s of classStudents) {
      next[s.id] = st;
    }
    setStatusMap(next);
  };

  const handleSave = async () => {
    const entries = classStudents
      .filter((s) => statusMap[s.id])
      .map((s) => ({
        studentId: s.id,
        status: statusMap[s.id],
      }));

    if (entries.length === 0) {
      setBanner({
        type: "err",
        text: "সংরক্ষণ করার আগে কমপক্ষে একজন শিক্ষার্থীর স্ট্যাটাস নির্বাচন করুন।",
      });
      return;
    }

    setSaving(true);
    setBanner(null);
    try {
      const res = await savePrayerAttendance({
        date,
        waqt,
        classId: selectedClassId || null,
        entries,
      });
      if ("error" in res && res.error) {
        setBanner({ type: "err", text: res.error });
      } else {
        const savedCount = ("savedCount" in res && res.savedCount) || entries.length;
        const correctedCount = ("correctedCount" in res && res.correctedCount) || 0;
        setBanner({
          type: "ok",
          text:
            correctedCount > 0
              ? `${WAQT_LABELS_BN[waqt]} ওয়াক্তের ${toBanglaNumber(savedCount)} জনের হাজিরা সংরক্ষিত হয়েছে (${toBanglaNumber(correctedCount)}টি সংশোধন অডিটে লিপিবদ্ধ)।`
              : `${WAQT_LABELS_BN[waqt]} ওয়াক্তের ${toBanglaNumber(savedCount)} জন শিক্ষার্থীর নামাজের হাজিরা সফলভাবে সংরক্ষিত হয়েছে।`,
        });
        onSaved?.();
      }
    } catch (err: any) {
      setBanner({
        type: "err",
        text: err?.message || "নামাজের হাজিরা সংরক্ষণ করা যায়নি।",
      });
    } finally {
      setSaving(false);
    }
  };

  const markedCount = classStudents.filter((s) => Boolean(statusMap[s.id])).length;
  const presentCount = classStudents.filter((s) => statusMap[s.id] === "Present").length;

  return (
    <div className="space-y-4">
      {/* Controls Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">তারিখ</label>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm font-mono focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">জামাত / ক্লাস</label>
            <select
              value={selectedClassId}
              onChange={(e) => setSelectedClassId(e.target.value)}
              className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
            >
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-end gap-2">
            <button
              type="button"
              onClick={() => markAll("Present")}
              disabled={classStudents.length === 0 || saving}
              className="flex-1 px-3 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <CheckCheck className="w-4 h-4" />
              <span>সবাই উপস্থিত</span>
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || classStudents.length === 0}
              className="flex-1 px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 shadow-xs cursor-pointer disabled:opacity-50"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Save className="w-4 h-4" />
              )}
              <span>{saving ? "সংরক্ষণ হচ্ছে..." : "সংরক্ষণ করুন"}</span>
            </button>
          </div>
        </div>

        {/* 5-Waqt Selector Pills */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
          <span className="text-xs font-bold text-slate-500 mr-1">ওয়াক্ত:</span>
          {WAQT_LIST.map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => {
                setBanner(null);
                setWaqt(w);
              }}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
                waqt === w
                  ? "bg-emerald-700 text-white border-emerald-700 shadow-xs"
                  : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
              }`}
            >
              {WAQT_LABELS_BN[w]}
            </button>
          ))}
          <span className="ml-auto text-xs text-slate-500">
            চিহ্নিত: <strong>{toBanglaNumber(markedCount)}</strong> /{" "}
            {toBanglaNumber(classStudents.length)} | উপস্থিত:{" "}
            <strong className="text-emerald-700">{toBanglaNumber(presentCount)}</strong>
          </span>
        </div>
      </div>

      {banner && (
        <div
          className={`rounded-xl px-4 py-3 text-xs font-semibold flex items-center gap-2 border ${
            banner.type === "ok"
              ? "bg-emerald-50 text-emerald-800 border-emerald-200"
              : "bg-rose-50 text-rose-800 border-rose-200"
          }`}
        >
          {banner.type === "ok" ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {/* Student Roster Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        {loadingRows ? (
          <div className="p-8 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>{WAQT_LABELS_BN[waqt]} ওয়াক্তের তথ্য লোড হচ্ছে...</span>
          </div>
        ) : classStudents.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-400">
            এই জামাতে কোনো শিক্ষার্থী পাওয়া যায়নি।
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {classStudents.map((stu) => {
              const cur = statusMap[stu.id];
              const fullName =
                `${stu.first_name || ""} ${stu.last_name || ""}`.trim() || "শিক্ষার্থী";
              return (
                <div
                  key={stu.id}
                  className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-slate-50/70 transition"
                >
                  <div>
                    <div className="font-bold text-sm text-slate-900">{fullName}</div>
                    <div className="text-xs text-slate-500">
                      রোল: {stu.roll_number != null ? toBanglaNumber(String(stu.roll_number)) : "-"}
                      {!cur && (
                        <span className="ml-2 text-amber-600 font-semibold">• অচিহ্নিত</span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {(["Present", "Absent", "Leave"] as const).map((st) => {
                      const selected = cur === st;
                      const style =
                        st === "Present"
                          ? selected
                            ? "bg-emerald-600 text-white border-emerald-600"
                            : "bg-white text-emerald-700 border-emerald-200 hover:bg-emerald-50"
                          : st === "Absent"
                            ? selected
                              ? "bg-rose-600 text-white border-rose-600"
                              : "bg-white text-rose-700 border-rose-200 hover:bg-rose-50"
                            : selected
                              ? "bg-blue-600 text-white border-blue-600"
                              : "bg-white text-blue-700 border-blue-200 hover:bg-blue-50";

                      return (
                        <button
                          key={st}
                          type="button"
                          onClick={() =>
                            setStatusMap((prev) => ({
                              ...prev,
                              [stu.id]: st,
                            }))
                          }
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition flex items-center gap-1 cursor-pointer ${style}`}
                        >
                          {st === "Present" ? (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          ) : st === "Absent" ? (
                            <XCircle className="w-3.5 h-3.5" />
                          ) : (
                            <Clock className="w-3.5 h-3.5" />
                          )}
                          <span>{PRAYER_STATUS_LABELS_BN[st]}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
