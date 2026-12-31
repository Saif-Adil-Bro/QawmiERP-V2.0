"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Cloud,
  HardDrive,
  Loader2,
  RotateCcw,
  Save,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  DEFAULT_UPLOAD_FALLBACK_ORDER,
  UPLOAD_STORAGE_PROVIDER_META,
  UPLOAD_STORAGE_PROVIDERS,
  type UploadProviderConfigStatus,
  type UploadStorageProvider,
  type UploadStorageSettings,
} from "@/lib/upload-limits";
import { updateUploadStoragePlatformSettingsAction } from "@/app/actions/platform-subscriptions";

export default function PlatformUploadStoragePanel({
  initialSettings,
  providerStatuses,
  schemaReady,
}: {
  initialSettings: UploadStorageSettings;
  providerStatuses: UploadProviderConfigStatus[];
  schemaReady: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [expanded, setExpanded] = useState(false);

  const [provider, setProvider] = useState<UploadStorageProvider>(initialSettings.provider);
  const [fallbackEnabled, setFallbackEnabled] = useState<boolean>(
    initialSettings.fallbackEnabled
  );
  const [fallbackOrder, setFallbackOrder] = useState<UploadStorageProvider[]>(
    initialSettings.fallbackOrder.length > 0
      ? [...initialSettings.fallbackOrder]
      : [...DEFAULT_UPLOAD_FALLBACK_ORDER]
  );
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );

  const statusByProvider = new Map<UploadStorageProvider, UploadProviderConfigStatus>(
    providerStatuses.map((s) => [s.provider, s])
  );

  const primaryStatus = statusByProvider.get(provider);
  const savedPrimaryStatus = statusByProvider.get(initialSettings.provider);

  const moveFallbackItem = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= fallbackOrder.length) return;
    const next = [...fallbackOrder];
    const tmp = next[index];
    next[index] = next[target];
    next[target] = tmp;
    setFallbackOrder(next);
  };

  const toggleInFallbackOrder = (p: UploadStorageProvider) => {
    if (fallbackOrder.includes(p)) {
      if (fallbackOrder.length <= 1) return; // keep at least one fallback entry
      setFallbackOrder(fallbackOrder.filter((item) => item !== p));
    } else {
      setFallbackOrder([...fallbackOrder, p]);
    }
  };

  const handleResetFallbackOrder = () => {
    setFallbackOrder([...DEFAULT_UPLOAD_FALLBACK_ORDER]);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    startTransition(async () => {
      const res = await updateUploadStoragePlatformSettingsAction({
        provider,
        fallbackEnabled,
        fallbackOrder,
      });

      if (!res?.success) {
        setFeedback({
          type: "error",
          text: res?.error || "স্টোরেজ সেটিংস সংরক্ষণ করা যায়নি।",
        });
        return;
      }

      setFeedback({
        type: "success",
        text: "প্ল্যাটফর্ম ছবি আপলোড ও স্টোরেজ সেটিংস সফলভাবে সংরক্ষিত হয়েছে।",
      });
      router.refresh();
    });
  };

  const effectiveFallbackPreview = fallbackOrder
    .filter((p) => p !== initialSettings.provider)
    .map((p) => UPLOAD_STORAGE_PROVIDER_META[p].shortLabel)
    .join(" → ");

  return (
    <section
      id="upload-storage-settings"
      className="rounded-xl border border-slate-200 bg-white shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-700">
            <HardDrive className="h-4 w-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900">
                ছবি আপলোড ও স্টোরেজ সেটিংস
              </h2>
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-semibold text-indigo-800">
                <Cloud className="h-3 w-3" />
                প্রাথমিক: {UPLOAD_STORAGE_PROVIDER_META[initialSettings.provider].shortLabel}
              </span>
              {savedPrimaryStatus?.configured ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                  কনফিগার আছে
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                  কনফিগার নেই
                </span>
              )}
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                  initialSettings.fallbackEnabled
                    ? "bg-slate-100 text-slate-700"
                    : "bg-rose-100 text-rose-800"
                }`}
              >
                ফলব্যাক: {initialSettings.fallbackEnabled ? "চালু" : "বন্ধ"}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-600">
              সব মাদরাসার ছবি আপলোড কোন স্টোরেজে যাবে তা এখান থেকে নির্ধারিত হয় (ডিফল্ট: Cloudflare R2)
              {initialSettings.fallbackEnabled && effectiveFallbackPreview
                ? ` · ফলব্যাক ক্রম: ${effectiveFallbackPreview}`
                : " · ফলব্যাক বন্ধ থাকলে শুধু প্রাথমিক স্টোরেজই ব্যবহৃত হবে"}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 cursor-pointer"
        >
          {expanded ? "সংকুচিত করুন" : "স্টোরেজ সেটিংস পরিবর্তন করুন"}
        </button>
      </div>

      {expanded && (
        <form onSubmit={handleSave} className="space-y-5 border-t border-slate-200 px-5 py-5">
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

          {/* Read-only Env Configuration Status (NEVER exposes API keys or secret values) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-emerald-700" />
                প্রোভাইডার কনফিগারেশন অবস্থা (সার্ভার Env — কোনো গোপন মান দেখানো হয় না)
              </p>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
              {UPLOAD_STORAGE_PROVIDERS.map((p) => {
                const meta = UPLOAD_STORAGE_PROVIDER_META[p];
                const st = statusByProvider.get(p);
                const configured = Boolean(st?.configured);
                const isSelected = provider === p;
                return (
                  <div
                    key={p}
                    className={`rounded-xl border p-3 text-xs transition ${
                      isSelected
                        ? "border-indigo-400 bg-indigo-50/40 ring-1 ring-indigo-300"
                        : "border-slate-200 bg-slate-50/50"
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
                    {meta.envVars.length > 0 && (
                      <p className="mt-1.5 font-mono text-[10px] text-slate-400 break-words">
                        {meta.envVars.join(", ")}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Primary Storage Provider Selector */}
            <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
              <label
                htmlFor="upload-storage-provider"
                className="block text-xs font-bold text-slate-800"
              >
                প্রাথমিক স্টোরেজ প্রোভাইডার (upload_storage_provider)
              </label>
              <select
                id="upload-storage-provider"
                value={provider}
                onChange={(e) => setProvider(e.target.value as UploadStorageProvider)}
                disabled={!schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              >
                {UPLOAD_STORAGE_PROVIDERS.map((p) => {
                  const meta = UPLOAD_STORAGE_PROVIDER_META[p];
                  const configured = Boolean(statusByProvider.get(p)?.configured);
                  return (
                    <option key={p} value={p}>
                      {meta.labelBn} — {configured ? "কনফিগার আছে" : "কনফিগার নেই"}
                    </option>
                  );
                })}
              </select>
              <p className="text-[11px] text-slate-500">
                {UPLOAD_STORAGE_PROVIDER_META[provider].descriptionBn}
              </p>

              {/* Fallback Toggle */}
              <div className="mt-3 pt-3 border-t border-slate-100">
                <label className="inline-flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={fallbackEnabled}
                    onChange={(e) => setFallbackEnabled(e.target.checked)}
                    disabled={!schemaReady || isPending}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  <span className="text-xs">
                    <span className="block font-bold text-slate-900">
                      ফলব্যাক চেইন চালু রাখুন (upload_fallback_enabled)
                    </span>
                    <span className="block text-[11px] text-slate-600 mt-0.5">
                      প্রাথমিক স্টোরেজ কনফিগার না থাকলে বা সাময়িক ত্রুটি হলে নিচের ক্রম অনুযায়ী পরবর্তী প্রোভাইডারে আপলোড হবে। বন্ধ রাখলে ব্যর্থতায় সরাসরি বাংলা এরর দেখাবে।
                    </span>
                  </span>
                </label>
              </div>

              {!primaryStatus?.configured && !fallbackEnabled && (
                <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-[11px] text-amber-950">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
                  <span>
                    সতর্কতা: নির্বাচিত <strong>{UPLOAD_STORAGE_PROVIDER_META[provider].shortLabel}</strong>-এর env key কনফিগার করা নেই এবং ফলব্যাক বন্ধ আছে। এই অবস্থায় সংরক্ষণ করলে নতুন ছবি আপলোড ব্যর্থ হবে।
                  </span>
                </div>
              )}
            </div>

            {/* Fallback Order Editor */}
            <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold text-slate-800">
                    ফলব্যাক ক্রম (upload_fallback_order)
                  </p>
                  <p className="text-[11px] text-slate-500">
                    প্রাথমিক স্টোরেজের পর কোন ক্রমে চেষ্টা হবে তা সাজান।
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleResetFallbackOrder}
                  disabled={!schemaReady || isPending}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className="h-3 w-3" />
                  ডিফল্ট ক্রম
                </button>
              </div>

              <div className="space-y-1.5">
                {fallbackOrder.map((p, idx) => {
                  const meta = UPLOAD_STORAGE_PROVIDER_META[p];
                  const configured = Boolean(statusByProvider.get(p)?.configured);
                  return (
                    <div
                      key={p}
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-slate-100 text-[11px] font-bold text-slate-700">
                          {(idx + 1).toLocaleString("bn-BD")}
                        </span>
                        <span className="font-semibold text-slate-900 truncate">
                          {meta.shortLabel}
                        </span>
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                            configured
                              ? "bg-emerald-50 text-emerald-700"
                              : "bg-amber-50 text-amber-800"
                          }`}
                        >
                          {configured ? "আছে" : "নেই"}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => moveFallbackItem(idx, -1)}
                          disabled={!schemaReady || isPending || idx === 0}
                          aria-label="উপরে তুলুন"
                          className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveFallbackItem(idx, 1)}
                          disabled={
                            !schemaReady || isPending || idx === fallbackOrder.length - 1
                          }
                          aria-label="নিচে নামান"
                          className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleInFallbackOrder(p)}
                          disabled={!schemaReady || isPending || fallbackOrder.length <= 1}
                          aria-label="বাদ দিন"
                          className="rounded border border-slate-200 p-1 text-rose-600 hover:bg-rose-50 disabled:opacity-30 cursor-pointer"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Add excluded providers back to fallback order */}
              {UPLOAD_STORAGE_PROVIDERS.some((p) => !fallbackOrder.includes(p)) && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px]">
                  <span className="text-slate-500 font-medium">ফলব্যাকে যোগ করুন:</span>
                  {UPLOAD_STORAGE_PROVIDERS.filter((p) => !fallbackOrder.includes(p)).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => toggleInFallbackOrder(p)}
                      disabled={!schemaReady || isPending}
                      className="rounded-full border border-dashed border-slate-300 bg-white px-2.5 py-0.5 font-semibold text-slate-700 hover:border-emerald-500 hover:text-emerald-700 cursor-pointer disabled:opacity-50"
                    >
                      + {UPLOAD_STORAGE_PROVIDER_META[p].shortLabel}
                    </button>
                  ))}
                </div>
              )}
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
              {isPending ? "সংরক্ষণ হচ্ছে..." : "স্টোরেজ সেটিংস সংরক্ষণ করুন"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
