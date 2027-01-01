"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  CheckCircle2,
  Info,
  KeyRound,
  Loader2,
  PlugZap,
  Save,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import {
  AI_DEFAULT_MODELS,
  AI_PROVIDER_META,
  type AiDailyUsageCounts,
  type AiEffectiveQuotaLimits,
  type AiProviderKind,
  type MadrasaAiProviderChoice,
  type MadrasaAiSettingsPublic,
} from "@/lib/ai/providers";
import {
  saveMadrasaAiSettingsAction,
  testMadrasaAiConnectionAction,
} from "@/app/actions/ai-settings";

interface AiSettingsClientProps {
  initialSettings: MadrasaAiSettingsPublic;
  schemaReady: boolean;
  encryptionSecretConfigured: boolean;
  platformDefaults: {
    defaultProvider: AiProviderKind;
    geminiModel: string;
    openrouterModel: string;
    customName: string;
    customModel: string;
  };
  usage: {
    dhakaDate: string;
    schemaReady: boolean;
    counts: AiDailyUsageCounts;
    limits: AiEffectiveQuotaLimits;
    usesOwnKey: boolean;
  };
}

export default function AiSettingsClient({
  initialSettings,
  schemaReady,
  encryptionSecretConfigured,
  platformDefaults,
  usage,
}: AiSettingsClientProps) {
  const router = useRouter();
  const [isSaving, startSaving] = useTransition();
  const [isTesting, startTesting] = useTransition();

  const [provider, setProvider] = useState<MadrasaAiProviderChoice>(initialSettings.provider);
  const [model, setModel] = useState<string>(initialSettings.model);
  const [baseUrl, setBaseUrl] = useState<string>(initialSettings.baseUrl);
  const [newApiKey, setNewApiKey] = useState<string>("");
  const [removeApiKey, setRemoveApiKey] = useState<boolean>(false);
  const [hasStoredKey, setHasStoredKey] = useState<boolean>(initialSettings.hasApiKey);
  const [maskedKey, setMaskedKey] = useState<string | null>(initialSettings.maskedKey);

  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );
  const [testResult, setTestResult] = useState<{ ok: boolean; messageBn: string } | null>(null);

  const isOwnProvider = provider !== "platform_default";

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setTestResult(null);

    startSaving(async () => {
      const res = await saveMadrasaAiSettingsAction({
        provider,
        model: model.trim() || null,
        baseUrl: baseUrl.trim() || null,
        newApiKey: newApiKey.trim() || null,
        removeApiKey,
      });

      if (!res?.success) {
        setFeedback({
          type: "error",
          text: res?.error || "AI সেটিংস সংরক্ষণ করা যায়নি।",
        });
        return;
      }

      if (res.settings) {
        setHasStoredKey(res.settings.hasApiKey);
        setMaskedKey(res.settings.maskedKey);
        setProvider(res.settings.provider);
        setModel(res.settings.model);
        setBaseUrl(res.settings.baseUrl);
      }
      setNewApiKey("");
      setRemoveApiKey(false);
      setFeedback({
        type: "success",
        text: "মাদরাসার AI সেটিংস সফলভাবে সংরক্ষিত হয়েছে।",
      });
      router.refresh();
    });
  };

  const handleTestConnection = () => {
    setTestResult(null);
    startTesting(async () => {
      const res = await testMadrasaAiConnectionAction({
        provider,
        model: model.trim() || null,
        baseUrl: baseUrl.trim() || null,
        newApiKey: newApiKey.trim() || null,
        removeApiKey,
      });
      setTestResult({
        ok: Boolean(res?.ok),
        messageBn: res?.messageBn || "সংযোগ পরীক্ষা সম্পন্ন করা যায়নি।",
      });
    });
  };

  const defaultProviderLabel = AI_PROVIDER_META[platformDefaults.defaultProvider].shortLabel;

  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-10">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div>
          <Link
            href="/dashboard/settings"
            className="mb-2 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-emerald-700 dark:text-slate-400"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            মাদরাসা সেটিংসে ফিরুন
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <Bot className="h-5 w-5 text-violet-700 dark:text-violet-400" />
            <h1 className="text-xl font-bold text-slate-900 dark:text-white">
              AI প্রোভাইডার ও নিজস্ব API কী সেটিংস
            </h1>
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                usage.usesOwnKey
                  ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300"
                  : "bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-300"
              }`}
            >
              {usage.usesOwnKey ? "নিজস্ব API কী সক্রিয়" : `প্ল্যাটফর্ম ডিফল্ট (${defaultProviderLabel})`}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
            প্ল্যাটফর্মের ডিফল্ট AI ব্যবহার করুন অথবা নিজস্ব Gemini / OpenRouter / Custom API কী যুক্ত করে সীমাহীনভাবে AI অ্যাসিস্ট্যান্ট ও প্রশ্ন বিল্ডার চালান।
          </p>
        </div>
      </div>

      {!schemaReady && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <div>
            <p className="font-semibold">AI সেটিংস ডেটাবেস মাইগ্রেশন এখনো চলেনি</p>
            <p className="mt-0.5">
              প্ল্যাটফর্ম অ্যাডমিন মাইগ্রেশন চালালে নিজস্ব API কী সংরক্ষণ চালু হবে। আপাতত প্ল্যাটফর্মের ডিফল্ট AI স্বাভাবিক নিয়মে কাজ করবে।
            </p>
          </div>
        </div>
      )}

      {/* Today's Dhaka-Day Usage Summary */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">
            আজকের AI ব্যবহার ও দৈনিক সীমা ({usage.dhakaDate} · ঢাকা সময়)
          </h2>
          {usage.usesOwnKey && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 border border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800">
              <ShieldCheck className="h-3.5 w-3.5" />
              নিজস্ব কী — প্ল্যাটফর্ম কোটা প্রযোজ্য নয়
            </span>
          )}
        </div>

        {usage.usesOwnKey ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3.5 dark:border-emerald-900 dark:bg-emerald-950/30">
              <p className="text-xs text-slate-600 dark:text-slate-300">
                আপনার আজকের অনুরোধ (নিজস্ব কী অপব্যবহার-সুরক্ষা সীমা)
              </p>
              <p className="mt-1 text-xl font-bold text-emerald-800 dark:text-emerald-300">
                {usage.counts.userOwnKeyTotal.toLocaleString("bn-BD")} /{" "}
                {usage.limits.ownKeyUserDaily.toLocaleString("bn-BD")}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-800/40">
              <p className="text-xs text-slate-600 dark:text-slate-300">কোটা নিয়ম</p>
              <p className="mt-1 text-xs font-medium text-slate-700 dark:text-slate-200">
                নিজস্ব API কী ব্যবহার করলে প্রতিষ্ঠানের ওপর প্ল্যাটফর্ম কোটা প্রযোজ্য হয় না। প্রতিদিন ঢাকা সময় রাত ১২টায় হিসাব নতুন করে শুরু হয়।
              </p>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-800/40">
              <p className="text-xs text-slate-500 dark:text-slate-400">প্রতিষ্ঠানের আজকের মোট</p>
              <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                {usage.counts.madrasaTotal.toLocaleString("bn-BD")} /{" "}
                {usage.limits.madrasaDaily.toLocaleString("bn-BD")}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-800/40">
              <p className="text-xs text-slate-500 dark:text-slate-400">আপনার আজকের অনুরোধ</p>
              <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                {usage.counts.userTotal.toLocaleString("bn-BD")} /{" "}
                {usage.limits.userDaily.toLocaleString("bn-BD")}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-800/40">
              <p className="text-xs text-slate-500 dark:text-slate-400">প্রশ্ন বিল্ডার (আজ)</p>
              <p className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                {usage.counts.madrasaBuilder.toLocaleString("bn-BD")} /{" "}
                {usage.limits.builderDaily.toLocaleString("bn-BD")}
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Main Configuration Form */}
      <form
        onSubmit={handleSave}
        className="space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900"
      >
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

        {testResult && (
          <div
            role="status"
            className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-3 text-xs font-semibold ${
              testResult.ok
                ? "border-sky-200 bg-sky-50 text-sky-900"
                : "border-amber-300 bg-amber-50 text-amber-950"
            }`}
          >
            <span className="flex items-center gap-2">
              {testResult.ok ? (
                <CheckCircle2 className="h-4 w-4 text-sky-600 shrink-0" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
              )}
              {testResult.messageBn}
            </span>
            <button
              type="button"
              onClick={() => setTestResult(null)}
              className="p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
              aria-label="বন্ধ করুন"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Provider Selection */}
        <div className="space-y-2">
          <label className="block text-xs font-bold text-slate-800 dark:text-slate-200">
            AI প্রোভাইডার নির্বাচন করুন
          </label>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {(
              [
                {
                  value: "platform_default",
                  title: `প্ল্যাটফর্ম ডিফল্ট (${defaultProviderLabel})`,
                  desc: "কোনো নিজস্ব API কী ছাড়াই প্ল্যাটফর্মের নির্ধারিত দৈনিক কোটায় চলবে।",
                },
                {
                  value: "gemini",
                  title: "নিজস্ব Google Gemini API",
                  desc: "Google AI Studio-র নিজস্ব কী দিন (OpenAI-compatible endpoint)।",
                },
                {
                  value: "openrouter",
                  title: "নিজস্ব OpenRouter API",
                  desc: "OpenRouter অ্যাকাউন্টের নিজস্ব কী ও পছন্দের মডেল ব্যবহার করুন।",
                },
                {
                  value: "custom",
                  title: "Custom OpenAI-Compatible API",
                  desc: "যেকোনো নিরাপদ HTTPS এন্ডপয়েন্ট (Groq, Together, DeepSeek ইত্যাদি)।",
                },
              ] as const
            ).map((opt) => {
              const active = provider === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setProvider(opt.value)}
                  disabled={!schemaReady || isSaving}
                  className={`rounded-xl border p-3.5 text-left transition cursor-pointer ${
                    active
                      ? "border-emerald-600 bg-emerald-50/50 ring-1 ring-emerald-500 dark:border-emerald-500 dark:bg-emerald-950/30"
                      : "border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
                  }`}
                >
                  <p className="text-xs font-bold text-slate-900 dark:text-white">{opt.title}</p>
                  <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">{opt.desc}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Own Provider Details */}
        {isOwnProvider && (
          <div className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-700 dark:bg-slate-800/40">
            {!encryptionSecretConfigured && (
              <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <span>
                  সার্ভারে এনক্রিপশন সিক্রেট (<code>AI_SETTINGS_SECRET</code> /{" "}
                  <code>STEP_UP_SECRET</code>) কনফিগার না থাকায় এই মুহূর্তে নতুন API কী সংরক্ষণ করা যাবে না। প্ল্যাটফর্ম অ্যাডমিনের সাথে যোগাযোগ করুন।
                </span>
              </div>
            )}

            {/* Stored Key Masked Banner */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs dark:border-slate-700 dark:bg-slate-900">
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-emerald-700 shrink-0" />
                {hasStoredKey && !removeApiKey ? (
                  <span className="font-semibold text-emerald-800 dark:text-emerald-300">
                    কী বসানো আছে{" "}
                    <code className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-200">
                      {maskedKey || "••••****"}
                    </code>{" "}
                    (AES-256-GCM এনক্রিপ্টেড)
                  </span>
                ) : removeApiKey ? (
                  <span className="font-semibold text-rose-700">
                    সংরক্ষিত কী মুছে ফেলা হবে (সংরক্ষণ চাপুন)
                  </span>
                ) : (
                  <span className="text-slate-600 dark:text-slate-400">
                    এখনো কোনো নিজস্ব API কী সংরক্ষিত নেই
                  </span>
                )}
              </div>

              {hasStoredKey && (
                <button
                  type="button"
                  onClick={() => {
                    setRemoveApiKey((v) => !v);
                    setNewApiKey("");
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                  {removeApiKey ? "মুছা বাতিল করুন" : "সংরক্ষিত কী মুছুন"}
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className={provider === "custom" ? "sm:col-span-2" : ""}>
                <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {hasStoredKey && !removeApiKey
                    ? "নতুন API কী (বদলাতে চাইলে লিখুন; ফাঁকা রাখলে আগের কী থাকবে)"
                    : "নিজস্ব API কী"}
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={newApiKey}
                  onChange={(e) => {
                    setNewApiKey(e.target.value);
                    if (e.target.value.trim()) setRemoveApiKey(false);
                  }}
                  placeholder="API কী পেস্ট করুন (সংরক্ষণের পর পুরো কী আর দেখানো হবে না)"
                  disabled={!schemaReady || isSaving || !encryptionSecretConfigured}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-emerald-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>

              {provider === "custom" && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Custom HTTPS Base URL <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="url"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://api.groq.com/openai/v1"
                    disabled={!schemaReady || isSaving}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-emerald-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                  <p className="mt-1 text-[11px] text-slate-500">
                    নিরাপত্তার কারণে শুধুমাত্র পাবলিক https:// ঠিকানা অনুমোদিত।
                  </p>
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  মডেলের নাম {provider === "custom" ? <span className="text-rose-500">*</span> : "(ঐচ্ছিক)"}
                </label>
                <input
                  type="text"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder={
                    provider === "gemini"
                      ? platformDefaults.geminiModel || AI_DEFAULT_MODELS.gemini
                      : provider === "openrouter"
                        ? platformDefaults.openrouterModel || AI_DEFAULT_MODELS.openrouter
                        : "llama-3.3-70b-versatile"
                  }
                  disabled={!schemaReady || isSaving}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-emerald-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
            </div>
          </div>
        )}

        {/* Privacy & Free-Tier Advisory (Spec §5) */}
        <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-300">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
          <p>
            <strong>গোপনীয়তা সতর্কতা:</strong> ফ্রি-টিয়ার AI প্রোভাইডারসমূহ তাদের নীতিমালা অনুযায়ী অনুরোধের ডেটা মডেল উন্নয়নে ব্যবহার করতে পারে। সুরক্ষার জন্য শিক্ষার্থীর ফোন নম্বর, NID বা ব্যক্তিগত ঠিকানা AI প্রম্পটে পাঠানো হয় না এবং কোনো চ্যাট লেখা ব্যবহারের লগে সংরক্ষিত হয় না।
          </p>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4 dark:border-slate-800">
          <button
            type="button"
            onClick={handleTestConnection}
            disabled={isTesting || isSaving}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition hover:bg-slate-50 disabled:opacity-50 cursor-pointer dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
          >
            {isTesting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <PlugZap className="h-3.5 w-3.5 text-violet-600" />
            )}
            {isTesting ? "সংযোগ পরীক্ষা হচ্ছে..." : "সংযোগ পরীক্ষা করুন (কোটা কাটে না)"}
          </button>

          <button
            type="submit"
            disabled={!schemaReady || isSaving}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
          >
            {isSaving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            {isSaving ? "সংরক্ষণ হচ্ছে..." : "AI সেটিংস সংরক্ষণ করুন"}
          </button>
        </div>
      </form>
    </div>
  );
}
