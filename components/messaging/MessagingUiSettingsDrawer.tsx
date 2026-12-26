"use client";

import { useEffect, useState } from "react";
import {
  Check,
  Loader2,
  Palette,
  RotateCcw,
  Volume2,
  X,
} from "lucide-react";
import {
  DEFAULT_MESSAGING_UI_PREFS,
  MESSAGING_ACCENT_THEMES,
  MESSAGING_THEME_PRESETS,
  type MessagingBubbleStyle,
  type MessagingDensity,
  type MessagingFontSize,
  type MessagingUiPreferences,
} from "@/lib/messaging/control";
import { saveMyMessagingUiPrefsAction } from "@/app/actions/parent-communication";

interface MessagingUiSettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  prefs: MessagingUiPreferences;
  onApply: (next: MessagingUiPreferences) => void;
}

const FONT_SIZE_OPTIONS: Array<{ value: MessagingFontSize; label: string; sample: string }> = [
  { value: "sm", label: "ছোট", sample: "অ" },
  { value: "md", label: "মাঝারি", sample: "অ" },
  { value: "lg", label: "বড়", sample: "অ" },
];

const DENSITY_OPTIONS: Array<{ value: MessagingDensity; label: string; desc: string }> = [
  { value: "comfortable", label: "আরামদায়ক", desc: "স্বাভাবিক ফাঁকা জায়গা" },
  { value: "compact", label: "কম্প্যাক্ট", desc: "এক স্ক্রিনে বেশি বার্তা" },
];

const BUBBLE_OPTIONS: Array<{ value: MessagingBubbleStyle; label: string; desc: string }> = [
  { value: "rounded", label: "গোলাকার", desc: "নরম আধুনিক চ্যাট বাবল" },
  { value: "minimal", label: "মিনিমাল", desc: "পরিচ্ছন্ন অফিসিয়াল বর্ডার" },
];

export default function MessagingUiSettingsDrawer({
  open,
  onClose,
  prefs,
  onApply,
}: MessagingUiSettingsDrawerProps) {
  const [draft, setDraft] = useState<MessagingUiPreferences>(prefs);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(prefs);
      setFeedback(null);
    }
  }, [open, prefs]);

  if (!open) return null;

  const theme = MESSAGING_THEME_PRESETS[draft.accentTheme];
  const previewTextClass =
    draft.fontSize === "sm" ? "text-xs" : draft.fontSize === "lg" ? "text-base" : "text-sm";
  const previewPadClass = draft.density === "compact" ? "px-3 py-1.5" : "px-3.5 py-2.5";
  const previewRadiusMine =
    draft.bubbleStyle === "minimal" ? "rounded-lg" : "rounded-2xl rounded-br-sm";
  const previewRadiusOther =
    draft.bubbleStyle === "minimal" ? "rounded-lg" : "rounded-2xl rounded-bl-sm";

  const handleSave = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await saveMyMessagingUiPrefsAction(draft);
      if (!res.success || !res.prefs) {
        setFeedback({ type: "err", text: res.error || "ডিসপ্লে সেটিংস সংরক্ষণ করা যায়নি।" });
        return;
      }
      onApply(res.prefs);
      setFeedback({ type: "ok", text: "আপনার ডিসপ্লে সেটিংস সংরক্ষিত হয়েছে।" });
    } catch {
      setFeedback({ type: "err", text: "নেটওয়ার্ক সমস্যার কারণে সংরক্ষণ করা যায়নি।" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/45 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-900 dark:text-slate-100">
              <Palette className={`h-5 w-5 ${theme.iconAccentClass}`} />
              ব্যক্তিগত ডিসপ্লে সেটিংস
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              শুধুমাত্র আপনার পোর্টালের মেসেজিং ভিউ কাস্টমাইজ করুন
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="বন্ধ করুন"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {feedback && (
            <div
              className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                feedback.type === "ok"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                  : "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
              }`}
            >
              {feedback.text}
            </div>
          )}

          {/* Live Chat Preview */}
          <div className="space-y-2">
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              লাইভ প্রিভিউ
            </p>
            <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-700 dark:bg-slate-950/50">
              <div className="flex flex-col items-start">
                <div
                  className={`max-w-[85%] border border-slate-200 bg-white text-slate-800 shadow-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 ${previewRadiusOther} ${previewPadClass} ${previewTextClass}`}
                >
                  <p className={`mb-0.5 text-[11px] font-semibold ${theme.senderNameClass}`}>
                    উস্তাদ করিম
                  </p>
                  <p className="leading-relaxed">আসসালামু আলাইকুম, আজকের সবক সুন্দর হয়েছে।</p>
                  {draft.showTimestamps && (
                    <p className="mt-1 text-right text-[10px] text-slate-400">১০:১৫ AM</p>
                  )}
                </div>
              </div>
              <div className="flex flex-col items-end">
                <div
                  className={`max-w-[85%] shadow-xs ${theme.mineBubbleClass} ${previewRadiusMine} ${previewPadClass} ${previewTextClass}`}
                >
                  <p className="leading-relaxed">ওয়া আলাইকুমুস সালাম, জাযাকাল্লাহু খাইরান।</p>
                  {draft.showTimestamps && (
                    <p className={`mt-1 text-right text-[10px] ${theme.mineTimeClass}`}>১০:১৬ AM</p>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Accent Theme Swatches */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              চ্যাট বাবলের রঙের থিম
            </label>
            <div className="grid grid-cols-5 gap-2">
              {MESSAGING_ACCENT_THEMES.map((themeId) => {
                const preset = MESSAGING_THEME_PRESETS[themeId];
                const selected = draft.accentTheme === themeId;
                return (
                  <button
                    key={themeId}
                    type="button"
                    onClick={() => setDraft((p) => ({ ...p, accentTheme: themeId }))}
                    title={preset.labelBn}
                    className={`flex flex-col items-center gap-1.5 rounded-xl border p-2 text-[10px] font-medium transition ${
                      selected
                        ? "border-slate-900 bg-slate-50 text-slate-900 dark:border-white dark:bg-slate-800 dark:text-white"
                        : "border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800/60"
                    }`}
                  >
                    <span
                      className={`flex h-6 w-6 items-center justify-center rounded-full ${preset.swatchClass} text-white`}
                    >
                      {selected && <Check className="h-3.5 w-3.5" />}
                    </span>
                    <span className="truncate w-full text-center">
                      {preset.labelBn.split(" ")[0]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Font Size */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              লেখার আকার (ফন্ট সাইজ)
            </label>
            <div className="grid grid-cols-3 gap-2">
              {FONT_SIZE_OPTIONS.map((opt) => {
                const selected = draft.fontSize === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setDraft((p) => ({ ...p, fontSize: opt.value }))}
                    className={`flex flex-col items-center rounded-xl border px-3 py-2.5 transition ${
                      selected
                        ? "border-emerald-600 bg-emerald-50 text-emerald-800 dark:border-emerald-500 dark:bg-emerald-950/50 dark:text-emerald-200"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    <span
                      className={`font-bold ${
                        opt.value === "sm"
                          ? "text-xs"
                          : opt.value === "lg"
                            ? "text-lg"
                            : "text-sm"
                      }`}
                    >
                      {opt.sample}
                    </span>
                    <span className="mt-0.5 text-[11px] font-medium">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Density */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              লেআউট ডেনসিটি
            </label>
            <div className="grid grid-cols-2 gap-2">
              {DENSITY_OPTIONS.map((opt) => {
                const selected = draft.density === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setDraft((p) => ({ ...p, density: opt.value }))}
                    className={`rounded-xl border px-3 py-2.5 text-left transition ${
                      selected
                        ? "border-emerald-600 bg-emerald-50 text-emerald-900 dark:border-emerald-500 dark:bg-emerald-950/50 dark:text-emerald-200"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    <p className="text-xs font-semibold">{opt.label}</p>
                    <p className="mt-0.5 text-[11px] opacity-75">{opt.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Bubble Style */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              বার্তার বাবল স্টাইল
            </label>
            <div className="grid grid-cols-2 gap-2">
              {BUBBLE_OPTIONS.map((opt) => {
                const selected = draft.bubbleStyle === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setDraft((p) => ({ ...p, bubbleStyle: opt.value }))}
                    className={`rounded-xl border px-3 py-2.5 text-left transition ${
                      selected
                        ? "border-emerald-600 bg-emerald-50 text-emerald-900 dark:border-emerald-500 dark:bg-emerald-950/50 dark:text-emerald-200"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    <p className="text-xs font-semibold">{opt.label}</p>
                    <p className="mt-0.5 text-[11px] opacity-75">{opt.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Behavior Toggles */}
          <div className="space-y-2.5 border-t border-slate-100 pt-4 dark:border-slate-800">
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              ব্যবহারিক ও প্রাইভেসি অপশন
            </p>
            {[
              {
                key: "enterToSend" as const,
                title: "Enter চাপলে বার্তা পাঠান",
                desc: "বন্ধ করলে Enter নতুন লাইন তৈরি করবে (পাঠাতে বাটনে ক্লিক)",
              },
              {
                key: "showPreview" as const,
                title: "তালিকায় শেষ বার্তার প্রিভিউ দেখান",
                desc: "বন্ধ করলে গোপনীয়তার জন্য বাম তালিকায় বার্তা লুকানো থাকবে",
              },
              {
                key: "showTimestamps" as const,
                title: "প্রতিটি বার্তার সময় দেখান",
                desc: "বার্তার নিচে সময় প্রদর্শন বা লুকানো",
              },
              {
                key: "soundEnabled" as const,
                title: "নতুন বার্তায় মৃদু সাউন্ড",
                desc: "নতুন বার্তা এলে হালকা অ্যালার্ট টোন বাজবে",
                icon: Volume2,
              },
            ].map((item) => (
              <label
                key={item.key}
                className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-slate-200 p-3 hover:bg-slate-50 dark:border-slate-700/80 dark:hover:bg-slate-800/40"
              >
                <div>
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    {item.title}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    {item.desc}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={draft[item.key]}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, [item.key]: e.target.checked }))
                  }
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
              </label>
            ))}
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/70 px-5 py-3.5 dark:border-slate-800 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => setDraft({ ...DEFAULT_MESSAGING_UI_PREFS })}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            ডিফল্ট রিসেট
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300"
            >
              বাতিল
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving}
              className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50 ${theme.primaryButtonClass}`}
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              সংরক্ষণ করুন
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
