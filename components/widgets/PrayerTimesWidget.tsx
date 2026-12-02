"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Clock, Loader2, MapPin, Settings, X } from "lucide-react";
import { savePrayerTimesConfig } from "@/app/actions/prayer-times";
import {
  addDaysIso,
  ASR_SCHOOL_LABELS_BN,
  BANGLADESH_DISTRICTS,
  calculatePrayerTimesForDate,
  getNextPrayerInfo,
  PRAYER_METHOD_LABELS_BN,
  PRAYER_SLOT_LABELS_BN,
  type AsrSchool,
  type DailyPrayerTimes,
  type PrayerCalculationMethod,
  type PrayerSlotKey,
  type PrayerTimesConfig,
} from "@/lib/prayer-times";
import { toBanglaNumber } from "@/lib/numberToBangla";

function formatTime12Bn(time24: string): string {
  const [hStr, mStr] = String(time24 || "00:00").split(":");
  const h = Number(hStr) || 0;
  const m = Number(mStr) || 0;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const period = h < 5 ? "রাত" : h < 12 ? "সকাল" : h < 15 ? "দুপুর" : h < 18 ? "বিকাল" : h < 20 ? "সন্ধ্যা" : "রাত";
  return `${toBanglaNumber(h12)}:${toBanglaNumber(String(m).padStart(2, "0"))} ${period}`;
}

function formatCountdownBn(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) {
    return `${toBanglaNumber(h)} ঘণ্টা ${toBanglaNumber(m)} মি.`;
  }
  if (h > 0) {
    return `${toBanglaNumber(h)} ঘণ্টা`;
  }
  return `${toBanglaNumber(m)} মি.`;
}

function getCurrentDhakaMinutes(): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const h = Number(parts.find((p) => p.type === "hour")?.value || 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value || 0);
  return h * 60 + m;
}

const SLOTS: PrayerSlotKey[] = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"];

export default function PrayerTimesWidget({
  initialConfig,
  initialTodayTimes,
  initialTomorrowFajrMinutes,
  canEditSettings,
}: {
  initialConfig: PrayerTimesConfig;
  initialTodayTimes: DailyPrayerTimes;
  initialTomorrowFajrMinutes: number;
  canEditSettings: boolean;
}) {
  const [config, setConfig] = useState<PrayerTimesConfig>(initialConfig);
  const [todayTimes, setTodayTimes] = useState<DailyPrayerTimes>(initialTodayTimes);
  const [tomorrowFajrMinutes, setTomorrowFajrMinutes] = useState<number>(initialTomorrowFajrMinutes);
  const [nowMinutes, setNowMinutes] = useState<number>(() => getCurrentDhakaMinutes());

  // Settings modal
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draftDistrictId, setDraftDistrictId] = useState(initialConfig.districtId);
  const [draftMethod, setDraftMethod] = useState<PrayerCalculationMethod>(initialConfig.method);
  const [draftAsrSchool, setDraftAsrSchool] = useState<AsrSchool>(initialConfig.asrSchool);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    const tick = () => setNowMinutes(getCurrentDhakaMinutes());
    tick();
    const id = setInterval(tick, 30_000);
    return () => clearInterval(id);
  }, []);

  const nextInfo = useMemo(
    () => getNextPrayerInfo(todayTimes, tomorrowFajrMinutes, nowMinutes),
    [todayTimes, tomorrowFajrMinutes, nowMinutes],
  );

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    try {
      const res = await savePrayerTimesConfig({
        districtId: draftDistrictId,
        method: draftMethod,
        asrSchool: draftAsrSchool,
      });
      if (res.success && res.config) {
        setConfig(res.config);
        const freshToday = calculatePrayerTimesForDate({
          date: todayTimes.date,
          config: res.config,
        });
        const freshTomorrow = calculatePrayerTimesForDate({
          date: addDaysIso(todayTimes.date, 1),
          config: res.config,
        });
        setTodayTimes(freshToday);
        setTomorrowFajrMinutes(freshTomorrow.minutes.fajr);
        setSettingsOpen(false);
      } else {
        setSaveError(res.error || "সেটিংস সংরক্ষণ করা যায়নি।");
      }
    } catch (err: any) {
      setSaveError(err?.message || "সেটিংস সংরক্ষণ করা যায়নি।");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs p-4 sm:p-5 space-y-3">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="p-1.5 rounded-lg bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300">
            <Clock className="w-4 h-4" />
          </div>
          <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white">
            আজকের নামাজের সময়
          </h2>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
            <MapPin className="w-3 h-3 text-emerald-600" />
            {todayTimes.district.nameBn}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
            <span>
              পরবর্তী: {nextInfo.labelBn}
              {nextInfo.isTomorrow ? " (আগামীকাল)" : ""} — বাকি{" "}
              {formatCountdownBn(nextInfo.remainingMinutes)}
            </span>
          </span>

          {canEditSettings && (
            <button
              type="button"
              onClick={() => {
                setSaveError(null);
                setDraftDistrictId(config.districtId);
                setDraftMethod(config.method);
                setDraftAsrSchool(config.asrSchool);
                setSettingsOpen(true);
              }}
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
              title="নামাজের সময়ের জেলা ও পদ্ধতি পরিবর্তন করুন"
            >
              <Settings className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* 6 Waqt Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        {SLOTS.map((key) => {
          const isNext = !nextInfo.isTomorrow && nextInfo.key === key;
          return (
            <div
              key={key}
              className={`rounded-xl px-3 py-2.5 border transition ${
                isNext
                  ? "bg-emerald-600 text-white border-emerald-700 shadow-xs"
                  : "bg-slate-50/80 dark:bg-slate-800/60 text-slate-800 dark:text-slate-200 border-slate-200/80 dark:border-slate-700"
              }`}
            >
              <div
                className={`text-[11px] font-bold flex items-center justify-between ${
                  isNext ? "text-emerald-100" : "text-slate-500 dark:text-slate-400"
                }`}
              >
                <span>{PRAYER_SLOT_LABELS_BN[key]}</span>
                {isNext && (
                  <span className="text-[10px] bg-white/20 px-1.5 py-0.2 rounded-full text-white">
                    পরবর্তী
                  </span>
                )}
              </div>
              <div className="text-sm font-black mt-0.5">
                {formatTime12Bn(todayTimes.times24[key])}
              </div>
            </div>
          );
        })}
      </div>

      {/* Method disclaimer line */}
      <p className="text-[11px] text-slate-500 dark:text-slate-400">
        হিসাবকৃত সময় ({PRAYER_METHOD_LABELS_BN[config.method]}, {ASR_SCHOOL_LABELS_BN[config.asrSchool]}) — স্থানীয় জামাতের সময় ভিন্ন হতে পারে।
      </p>

      {/* Settings Modal */}
      {settingsOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 dark:border-slate-700 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="font-bold text-sm text-slate-900 dark:text-white">
                নামাজের সময়ের সেটিংস (প্রতিষ্ঠানভিত্তিক)
              </h3>
              <button
                type="button"
                disabled={saving}
                onClick={() => setSettingsOpen(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {saveError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                {saveError}
              </div>
            )}

            <form onSubmit={handleSaveSettings} className="space-y-3 text-xs">
              <div>
                <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  জেলা নির্বাচন (বাংলাদেশ)
                </label>
                <select
                  value={draftDistrictId}
                  onChange={(e) => setDraftDistrictId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800"
                >
                  {BANGLADESH_DISTRICTS.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.nameBn} ({d.divisionBn} বিভাগ)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  হিসাব পদ্ধতি (Calculation Method)
                </label>
                <select
                  value={draftMethod}
                  onChange={(e) => setDraftMethod(e.target.value as PrayerCalculationMethod)}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800"
                >
                  <option value="Karachi">Karachi (ফজর ১৮° / এশা ১৮° — প্রস্তাবিত)</option>
                  <option value="MWL">MWL (ফজর ১৮° / এশা ১৭°)</option>
                  <option value="Egypt">Egypt (ফজর ১৯.৫° / এশা ১৭.৫°)</option>
                </select>
              </div>

              <div>
                <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  আসর মাযহাব (Asr School)
                </label>
                <select
                  value={draftAsrSchool}
                  onChange={(e) => setDraftAsrSchool(e.target.value as AsrSchool)}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800"
                >
                  <option value="Hanafi">হানাফি (ছায়া ২ গুণ — প্রস্তাবিত)</option>
                  <option value="Shafi">শাফেয়ী / অন্যান্য (ছায়া ১ গুণ)</option>
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setSettingsOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                >
                  বাতিল
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>সংরক্ষণ করুন</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
