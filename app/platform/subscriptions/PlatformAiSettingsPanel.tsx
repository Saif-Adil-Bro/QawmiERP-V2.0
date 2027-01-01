"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  BarChart3,
  Bot,
  CheckCircle2,
  KeyRound,
  Loader2,
  Save,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  AI_PROVIDER_META,
  AI_PROVIDERS,
  type AiPlatformSettings,
  type AiProviderConfigStatus,
  type AiProviderKind,
  type PlatformAiUsageSummary,
} from "@/lib/ai/providers";
import { updateAiPlatformSettingsAction } from "@/app/actions/platform-subscriptions";

export default function PlatformAiSettingsPanel({
  initialSettings,
  providerStatuses,
  encryptionSecretConfigured,
  usageSummary,
  schemaReady,
}: {
  initialSettings: AiPlatformSettings;
  providerStatuses: AiProviderConfigStatus[];
  encryptionSecretConfigured: boolean;
  usageSummary: PlatformAiUsageSummary;
  schemaReady: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [expanded, setExpanded] = useState(false);

  const [defaultProvider, setDefaultProvider] = useState<AiProviderKind>(
    initialSettings.defaultProvider
  );
  const [geminiModel, setGeminiModel] = useState(initialSettings.geminiModel);
  const [openrouterModel, setOpenrouterModel] = useState(initialSettings.openrouterModel);
  const [customName, setCustomName] = useState(initialSettings.customName);
  const [customBaseUrl, setCustomBaseUrl] = useState(initialSettings.customBaseUrl);
  const [customModel, setCustomModel] = useState(initialSettings.customModel);
  const [fallbackEnabled, setFallbackEnabled] = useState(initialSettings.fallbackEnabled);
  const [showProviderBadge, setShowProviderBadge] = useState(initialSettings.showProviderBadge);
  const [quotaMadrasaDaily, setQuotaMadrasaDaily] = useState(
    String(initialSettings.quotaMadrasaDaily)
  );
  const [quotaUserDaily, setQuotaUserDaily] = useState(String(initialSettings.quotaUserDaily));
  const [quotaBuilderMadrasaDaily, setQuotaBuilderMadrasaDaily] = useState(
    String(initialSettings.quotaBuilderMadrasaDaily)
  );
  const [quotaOwnKeyUserDaily, setQuotaOwnKeyUserDaily] = useState(
    String(initialSettings.quotaOwnKeyUserDaily)
  );
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );

  const statusByProvider = new Map<AiProviderKind, AiProviderConfigStatus>(
    providerStatuses.map((s) => [s.provider, s])
  );
  const savedDefaultStatus = statusByProvider.get(initialSettings.defaultProvider);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    startTransition(async () => {
      const res = await updateAiPlatformSettingsAction({
        defaultProvider,
        geminiModel: geminiModel.trim(),
        openrouterModel: openrouterModel.trim(),
        customName: customName.trim(),
        customBaseUrl: customBaseUrl.trim(),
        customModel: customModel.trim(),
        fallbackEnabled,
        showProviderBadge,
        quotaMadrasaDaily: Math.max(0, Math.trunc(Number(quotaMadrasaDaily) || 0)),
        quotaUserDaily: Math.max(0, Math.trunc(Number(quotaUserDaily) || 0)),
        quotaBuilderMadrasaDaily: Math.max(
          0,
          Math.trunc(Number(quotaBuilderMadrasaDaily) || 0)
        ),
        quotaOwnKeyUserDaily: Math.max(0, Math.trunc(Number(quotaOwnKeyUserDaily) || 0)),
      });

      if (!res?.success) {
        setFeedback({
          type: "error",
          text: res?.error || "প্ল্যাটফর্ম AI সেটিংস সংরক্ষণ করা যায়নি।",
        });
        return;
      }

      setFeedback({
        type: "success",
        text: "প্ল্যাটফর্ম AI প্রোভাইডার ও কোটা সেটিংস সফলভাবে সংরক্ষিত হয়েছে।",
      });
      router.refresh();
    });
  };

  return (
    <section
      id="platform-ai-settings"
      className="rounded-xl border border-slate-200 bg-white shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-700">
            <Bot className="h-4 w-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900">
                প্ল্যাটফর্ম AI প্রোভাইডার, কোটা ও ব্যবহার
              </h2>
              <span className="inline-flex items-center gap-1 rounded-full bg-violet-100 px-2.5 py-0.5 text-xs font-semibold text-violet-900">
                ডিফল্ট: {AI_PROVIDER_META[initialSettings.defaultProvider].shortLabel}
              </span>
              {savedDefaultStatus?.configured ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                  কনফিগার আছে
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                  কনফিগার নেই
                </span>
              )}
              <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                আজ: {usageSummary.todayTotal.toLocaleString("bn-BD")} · মাস:{" "}
                {usageSummary.monthTotal.toLocaleString("bn-BD")}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-600">
              দৈনিক কোটা — মাদরাসা {initialSettings.quotaMadrasaDaily.toLocaleString("bn-BD")} ·
              ইউজার {initialSettings.quotaUserDaily.toLocaleString("bn-BD")} · প্রশ্ন বিল্ডার{" "}
              {initialSettings.quotaBuilderMadrasaDaily.toLocaleString("bn-BD")} · নিজস্ব কী রেট{" "}
              {initialSettings.quotaOwnKeyUserDaily.toLocaleString("bn-BD")} · ফলব্যাক:{" "}
              {initialSettings.fallbackEnabled ? "চালু" : "বন্ধ"}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 cursor-pointer"
        >
          {expanded ? "সংকুচিত করুন" : "AI সেটিংস ও ব্যবহার দেখুন"}
        </button>
      </div>

      {expanded && (
        <div className="space-y-6 border-t border-slate-200 px-5 py-5">
          {/* Env Configured Status Cards (NEVER exposes API keys or secret values) */}
          <div className="space-y-2">
            <p className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-emerald-700" />
              সার্ভার Env কনফিগারেশন অবস্থা (কোনো API কী-এর মান দেখানো হয় না)
            </p>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {AI_PROVIDERS.map((p) => {
                const meta = AI_PROVIDER_META[p];
                const st = statusByProvider.get(p);
                const configured = Boolean(st?.configured);
                const selected = defaultProvider === p;
                return (
                  <div
                    key={p}
                    className={`rounded-xl border p-3 text-xs ${
                      selected
                        ? "border-violet-400 bg-violet-50/40 ring-1 ring-violet-200"
                        : "border-slate-200 bg-slate-50/60"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-bold text-slate-900">{meta.shortLabel}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          configured
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-amber-100 text-amber-900"
                        }`}
                      >
                        {configured ? "আছে" : "নেই"}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-600">{st?.noteBn}</p>
                    <p className="mt-1 font-mono text-[10px] text-slate-400">
                      {meta.envVars.join(", ")}
                    </p>
                  </div>
                );
              })}

              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 text-xs">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-bold text-slate-900 flex items-center gap-1">
                    <KeyRound className="h-3.5 w-3.5 text-slate-600" />
                    মাদরাসা কী এনক্রিপশন
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      encryptionSecretConfigured
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-rose-100 text-rose-800"
                    }`}
                  >
                    {encryptionSecretConfigured ? "চালু" : "নেই"}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-600">
                  {encryptionSecretConfigured
                    ? "মাদরাসা নিজস্ব API কী AES-256-GCM এনক্রিপ্ট করে সংরক্ষণ করতে পারবে।"
                    : "এনক্রিপশন সিক্রেট না থাকায় মাদরাসা নিজস্ব কী সংরক্ষণ করতে পারবে না।"}
                </p>
                <p className="mt-1 font-mono text-[10px] text-slate-400">
                  AI_SETTINGS_SECRET / STEP_UP_SECRET
                </p>
              </div>
            </div>
          </div>

          <form onSubmit={handleSave} className="space-y-5">
            {feedback && (
              <div
                role={feedback.type === "error" ? "alert" : "status"}
                className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-3 text-xs font-semibold ${
                  feedback.type === "success"
                    ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                    : "border-rose-200 bg-rose-50 text-rose-900"
                }`}
              >
                <span className="flex items-center gap-2">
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
                  aria-label="বন্ধ করুন"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* Provider & Model Config */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  প্ল্যাটফর্ম ডিফল্ট প্রোভাইডার
                </label>
                <select
                  value={defaultProvider}
                  onChange={(e) => setDefaultProvider(e.target.value as AiProviderKind)}
                  disabled={!schemaReady || isPending}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                >
                  {AI_PROVIDERS.map((p) => {
                    const meta = AI_PROVIDER_META[p];
                    const ok = Boolean(statusByProvider.get(p)?.configured);
                    return (
                      <option key={p} value={p}>
                        {meta.labelBn} — {ok ? "কনফিগার আছে" : "নেই"}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Gemini মডেল নাম
                </label>
                <input
                  type="text"
                  value={geminiModel}
                  onChange={(e) => setGeminiModel(e.target.value)}
                  placeholder="gemini-2.5-flash"
                  disabled={!schemaReady || isPending}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  OpenRouter মডেল নাম
                </label>
                <input
                  type="text"
                  value={openrouterModel}
                  onChange={(e) => setOpenrouterModel(e.target.value)}
                  placeholder="openrouter/free"
                  disabled={!schemaReady || isPending}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Custom প্রোভাইডার নাম (ঐচ্ছিক)
                </label>
                <input
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="যেমন: Groq / DeepSeek"
                  disabled={!schemaReady || isPending}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Custom HTTPS Base URL (SSRF সুরক্ষিত)
                </label>
                <input
                  type="url"
                  value={customBaseUrl}
                  onChange={(e) => setCustomBaseUrl(e.target.value)}
                  placeholder="https://api.groq.com/openai/v1"
                  disabled={!schemaReady || isPending}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Custom মডেল নাম (কী env `AI_CUSTOM_API_KEY`-এ)
                </label>
                <input
                  type="text"
                  value={customModel}
                  onChange={(e) => setCustomModel(e.target.value)}
                  placeholder="llama-3.3-70b-versatile"
                  disabled={!schemaReady || isPending}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>
            </div>

            {/* Daily Quota Settings (Asia/Dhaka) */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
              <div>
                <p className="text-xs font-bold text-slate-800">
                  দৈনিক AI কোটা সীমা (Asia/Dhaka তারিখ অনুযায়ী রিসেট)
                </p>
                <p className="mt-0.5 text-[11px] text-slate-600">
                  মাদরাসার নিজস্ব API কী থাকলে প্ল্যাটফর্ম কোটা প্রযোজ্য হবে না — শুধু অপব্যবহার রোধে নিজস্ব-কী প্রতি ইউজার দৈনিক রেট লিমিট চলবে। মাদরাসা-ভিত্তিক ওভাররাইড প্রতিটি মাদরাসার ডিটেইল পেজ থেকে করা যায়।
                </p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                    প্রতি মাদরাসা দৈনিক (ডিফল্ট ১০০)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100000}
                    value={quotaMadrasaDaily}
                    onChange={(e) => setQuotaMadrasaDaily(e.target.value)}
                    disabled={!schemaReady || isPending}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                    প্রতি ইউজার দৈনিক (ডিফল্ট ৩০)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100000}
                    value={quotaUserDaily}
                    onChange={(e) => setQuotaUserDaily(e.target.value)}
                    disabled={!schemaReady || isPending}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                    প্রশ্ন বিল্ডার দৈনিক/মাদরাসা (ডিফল্ট ২০)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100000}
                    value={quotaBuilderMadrasaDaily}
                    onChange={(e) => setQuotaBuilderMadrasaDaily(e.target.value)}
                    disabled={!schemaReady || isPending}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                    নিজস্ব কী ইউজার রেট/দিন (ডিফল্ট ৬০)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100000}
                    value={quotaOwnKeyUserDaily}
                    onChange={(e) => setQuotaOwnKeyUserDaily(e.target.value)}
                    disabled={!schemaReady || isPending}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-5 pt-2 border-t border-slate-200/70">
                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={fallbackEnabled}
                    onChange={(e) => setFallbackEnabled(e.target.checked)}
                    disabled={!schemaReady || isPending}
                    className="h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  <span className="text-xs font-semibold text-slate-800">
                    প্ল্যাটফর্ম কী ফলব্যাক চালু রাখুন (নিজস্ব কী ব্যর্থ হলে প্ল্যাটফর্ম কী ব্যবহৃত হবে না)
                  </span>
                </label>

                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={showProviderBadge}
                    onChange={(e) => setShowProviderBadge(e.target.checked)}
                    disabled={!schemaReady || isPending}
                    className="h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  <span className="text-xs font-semibold text-slate-800">
                    উত্তরে ব্যবহৃত প্রোভাইডার ব্যাজ দেখান
                  </span>
                </label>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-3">
              <button
                type="submit"
                disabled={!schemaReady || isPending}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
              >
                {isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                {isPending ? "সংরক্ষণ হচ্ছে..." : "AI সেটিংস সংরক্ষণ করুন"}
              </button>
            </div>
          </form>

          {/* Usage Summary (Today & This Month by Provider & Madrasa) */}
          <div className="space-y-3 border-t border-slate-200 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <BarChart3 className="h-4 w-4 text-violet-700" />
                AI ব্যবহার সারাংশ (আজ: {usageSummary.dhakaDate} · মাস: {usageSummary.dhakaMonth})
              </p>
              {!usageSummary.schemaReady && (
                <span className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-full px-2.5 py-0.5">
                  মাইগ্রেশন বাকি (supabase_followup176_ai_settings_usage_migration.sql)
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                <p className="text-[11px] text-slate-500">আজকের মোট অনুরোধ</p>
                <p className="mt-1 text-lg font-bold text-slate-900">
                  {usageSummary.todayTotal.toLocaleString("bn-BD")}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                <p className="text-[11px] text-slate-500">চলতি মাসের মোট অনুরোধ</p>
                <p className="mt-1 text-lg font-bold text-slate-900">
                  {usageSummary.monthTotal.toLocaleString("bn-BD")}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                <p className="text-[11px] text-slate-500">প্রোভাইডার ভাগ (আজ)</p>
                <p className="mt-1 text-xs font-semibold text-slate-800">
                  Gemini: {usageSummary.byProviderToday.gemini.toLocaleString("bn-BD")} · OR:{" "}
                  {usageSummary.byProviderToday.openrouter.toLocaleString("bn-BD")} · Custom:{" "}
                  {usageSummary.byProviderToday.custom.toLocaleString("bn-BD")}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                <p className="text-[11px] text-slate-500">প্রোভাইডার ভাগ (মাস)</p>
                <p className="mt-1 text-xs font-semibold text-slate-800">
                  Gemini: {usageSummary.byProviderMonth.gemini.toLocaleString("bn-BD")} · OR:{" "}
                  {usageSummary.byProviderMonth.openrouter.toLocaleString("bn-BD")} · Custom:{" "}
                  {usageSummary.byProviderMonth.custom.toLocaleString("bn-BD")}
                </p>
              </div>
            </div>

            {usageSummary.byMadrasa.length > 0 ? (
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="min-w-full divide-y divide-slate-200 text-xs">
                  <thead className="bg-slate-50 text-left font-semibold text-slate-600">
                    <tr>
                      <th className="px-3 py-2">মাদরাসা</th>
                      <th className="px-3 py-2 text-right">আজ</th>
                      <th className="px-3 py-2 text-right">এই মাস</th>
                      <th className="px-3 py-2 text-right">প্ল্যাটফর্ম কী</th>
                      <th className="px-3 py-2 text-right">নিজস্ব কী</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {usageSummary.byMadrasa.map((row) => (
                      <tr key={row.madrasaId}>
                        <td className="px-3 py-2 font-medium text-slate-900">
                          {row.madrasaName}
                        </td>
                        <td className="px-3 py-2 text-right font-mono">
                          {row.todayCount.toLocaleString("bn-BD")}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold">
                          {row.monthCount.toLocaleString("bn-BD")}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-slate-600">
                          {row.platformKeyMonthCount.toLocaleString("bn-BD")}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-emerald-700">
                          {row.ownKeyMonthCount.toLocaleString("bn-BD")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                চলতি মাসে এখনো কোনো AI ব্যবহার রেকর্ড পাওয়া যায়নি।
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
