"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Bot, CheckCircle2, Loader2, Save, X } from "lucide-react";
import type { AiPlatformSettings, MadrasaAiSettingsPublic } from "@/lib/ai/providers";
import { updateMadrasaAiQuotaOverridesAction } from "@/app/actions/platform-subscriptions";

export default function PlatformMadrasaAiQuotaPanel({
  madrasaId,
  settings,
  platformDefaults,
  schemaReady,
}: {
  madrasaId: string;
  settings: MadrasaAiSettingsPublic;
  platformDefaults: AiPlatformSettings;
  schemaReady: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [madrasaDaily, setMadrasaDaily] = useState(
    settings.quotaMadrasaDailyOverride !== null ? String(settings.quotaMadrasaDailyOverride) : ""
  );
  const [userDaily, setUserDaily] = useState(
    settings.quotaUserDailyOverride !== null ? String(settings.quotaUserDailyOverride) : ""
  );
  const [builderDaily, setBuilderDaily] = useState(
    settings.quotaBuilderDailyOverride !== null ? String(settings.quotaBuilderDailyOverride) : ""
  );
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );

  const parseOpt = (val: string): number | null => {
    const clean = val.trim();
    if (!clean) return null;
    const n = Number(clean);
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    startTransition(async () => {
      const res = await updateMadrasaAiQuotaOverridesAction({
        madrasaId,
        quotaMadrasaDailyOverride: parseOpt(madrasaDaily),
        quotaUserDailyOverride: parseOpt(userDaily),
        quotaBuilderDailyOverride: parseOpt(builderDaily),
      });

      if (!res?.success) {
        setFeedback({
          type: "error",
          text: res?.error || "AI কোটা ওভাররাইড সংরক্ষণ করা যায়নি।",
        });
        return;
      }

      setFeedback({
        type: "success",
        text: "এই মাদরাসার দৈনিক AI কোটা ওভাররাইড সংরক্ষিত হয়েছে।",
      });
      router.refresh();
    });
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Bot className="h-4 w-4 text-violet-700" />
          <h2 className="text-base font-semibold text-slate-900">
            AI কোটা ওভাররাইড (প্ল্যাটফর্ম কন্ট্রোল)
          </h2>
        </div>
        <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
          মাদরাসা মোড:{" "}
          {settings.provider === "platform_default"
            ? "প্ল্যাটফর্ম ডিফল্ট"
            : `নিজস্ব (${settings.provider}${settings.maskedKey ? ` · ${settings.maskedKey}` : ""})`}
        </span>
      </div>

      {!schemaReady && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <code>supabase_followup176_ai_settings_usage_migration.sql</code> মাইগ্রেশন এখনো চালানো হয়নি।
        </div>
      )}

      {feedback && (
        <div
          role={feedback.type === "error" ? "alert" : "status"}
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs font-semibold ${
            feedback.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-900"
          }`}
        >
          <span className="flex items-center gap-1.5">
            {feedback.type === "success" ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0" />
            )}
            {feedback.text}
          </span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              মাদরাসা দৈনিক কোটা (ডিফল্ট: {platformDefaults.quotaMadrasaDaily})
            </label>
            <input
              type="number"
              min={0}
              max={100000}
              value={madrasaDaily}
              onChange={(e) => setMadrasaDaily(e.target.value)}
              placeholder={`ডিফল্ট (${platformDefaults.quotaMadrasaDaily})`}
              disabled={!schemaReady || isPending}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              ইউজার দৈনিক কোটা (ডিফল্ট: {platformDefaults.quotaUserDaily})
            </label>
            <input
              type="number"
              min={0}
              max={100000}
              value={userDaily}
              onChange={(e) => setUserDaily(e.target.value)}
              placeholder={`ডিফল্ট (${platformDefaults.quotaUserDaily})`}
              disabled={!schemaReady || isPending}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              প্রশ্ন বিল্ডার দৈনিক (ডিফল্ট: {platformDefaults.quotaBuilderMadrasaDaily})
            </label>
            <input
              type="number"
              min={0}
              max={100000}
              value={builderDaily}
              onChange={(e) => setBuilderDaily(e.target.value)}
              placeholder={`ডিফল্ট (${platformDefaults.quotaBuilderMadrasaDaily})`}
              disabled={!schemaReady || isPending}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>
        </div>
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] text-slate-500">
            ফাঁকা রাখলে প্ল্যাটফর্মের ডিফল্ট কোটা প্রযোজ্য হবে। নিজস্ব API কী থাকলে প্ল্যাটফর্ম কোটা লাগে না।
          </p>
          <button
            type="submit"
            disabled={!schemaReady || isPending}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
          >
            {isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            ওভাররাইড সংরক্ষণ
          </button>
        </div>
      </form>
    </section>
  );
}
