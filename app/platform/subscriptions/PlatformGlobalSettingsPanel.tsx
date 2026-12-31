"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Power,
  Save,
  Settings2,
  ShieldAlert,
  X,
} from "lucide-react";
import {
  EXPIRY_BEHAVIOR_LABEL_BN,
  EXPIRY_BEHAVIOR_VALUES,
  parseReminderDaysInput,
  type ExpiryBehavior,
  type SubscriptionPlatformSettings,
} from "@/lib/subscription";
import { updateSubscriptionPlatformSettingsAction } from "@/app/actions/platform-subscriptions";

export default function PlatformGlobalSettingsPanel({
  initialSettings,
  schemaReady,
}: {
  initialSettings: SubscriptionPlatformSettings;
  schemaReady: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [expanded, setExpanded] = useState(false);

  const [enforcementEnabled, setEnforcementEnabled] = useState(
    initialSettings.enforcementEnabled
  );
  const [trialDaysDefault, setTrialDaysDefault] = useState(
    String(initialSettings.trialDaysDefault)
  );
  const [graceDaysDefault, setGraceDaysDefault] = useState(
    String(initialSettings.graceDaysDefault)
  );
  const [expiryBehaviorDefault, setExpiryBehaviorDefault] = useState<ExpiryBehavior>(
    initialSettings.expiryBehaviorDefault
  );
  const [reminderDaysText, setReminderDaysText] = useState(
    initialSettings.reminderDays.join(", ")
  );
  const [bannerShowDaysBefore, setBannerShowDaysBefore] = useState(
    String(initialSettings.bannerShowDaysBefore)
  );
  const [whatsappNumber, setWhatsappNumber] = useState(initialSettings.whatsappNumber);
  const [contactHoursBn, setContactHoursBn] = useState(initialSettings.contactHoursBn);
  const [reminderEnableWhatsapp, setReminderEnableWhatsapp] = useState(
    initialSettings.reminderEnableWhatsapp === true
  );
  const [reminderEnableSms, setReminderEnableSms] = useState(
    initialSettings.reminderEnableSms === true
  );
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const parsedReminders = parseReminderDaysInput(reminderDaysText);
    if (parsedReminders.length === 0) {
      setFeedback({
        type: "error",
        text: "রিমাইন্ডার দিন কমা দিয়ে দিন (যেমন: 7, 3, 1, 0)।",
      });
      return;
    }

    startTransition(async () => {
      const res = await updateSubscriptionPlatformSettingsAction({
        enforcementEnabled,
        trialDaysDefault: Math.max(0, Math.trunc(Number(trialDaysDefault) || 0)),
        graceDaysDefault: Math.max(0, Math.trunc(Number(graceDaysDefault) || 0)),
        expiryBehaviorDefault,
        reminderDays: parsedReminders,
        bannerShowDaysBefore: Math.max(0, Math.trunc(Number(bannerShowDaysBefore) || 0)),
        whatsappNumber: whatsappNumber.trim(),
        contactHoursBn: contactHoursBn.trim(),
        reminderEnableWhatsapp,
        reminderEnableSms,
      });

      if (!res?.success) {
        setFeedback({
          type: "error",
          text: res?.error || "গ্লোবাল সেটিংস সংরক্ষণ করা যায়নি।",
        });
        return;
      }

      setFeedback({
        type: "success",
        text: "প্ল্যাটফর্ম সাবস্ক্রিপশন গ্লোবাল সেটিংস সফলভাবে সংরক্ষিত হয়েছে।",
      });
      router.refresh();
    });
  };

  return (
    <section
      id="global-settings"
      className="rounded-xl border border-slate-200 bg-white shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
            <Settings2 className="h-4 w-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900">
                গ্লোবাল সাবস্ক্রিপশন সেটিংস ও কিল সুইচ
              </h2>
              {enforcementEnabled ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                  এনফোর্সমেন্ট: চালু
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-800">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  কিল সুইচ বন্ধ (সবার পূর্ণ অ্যাক্সেস)
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-600">
              ডিফল্ট ট্রায়াল ({initialSettings.trialDaysDefault.toLocaleString("bn-BD")} দিন) · গ্রেস (
              {initialSettings.graceDaysDefault.toLocaleString("bn-BD")} দিন) · মেয়াদোত্তীর্ণ আচরণ:{" "}
              {EXPIRY_BEHAVIOR_LABEL_BN[initialSettings.expiryBehaviorDefault]} · WhatsApp:{" "}
              <span className="font-mono">{initialSettings.whatsappNumber}</span>
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 cursor-pointer"
        >
          {expanded ? "সংকুচিত করুন" : "সেটিংস পরিবর্তন করুন"}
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

          {/* Emergency Kill Switch */}
          <div
            className={`flex flex-wrap items-center justify-between gap-4 rounded-xl border p-4 ${
              enforcementEnabled
                ? "border-emerald-200 bg-emerald-50/50"
                : "border-rose-300 bg-rose-50"
            }`}
          >
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <Power className="h-4 w-4 text-rose-600" />
                এনফোর্সমেন্ট কিল সুইচ (Global Enforcement)
              </div>
              <p className="text-xs text-slate-700">
                জরুরি অবস্থায় এটি বন্ধ করলে কোনো মাদরাসাই read-only বা blocked হবে না এবং কোনো ব্যানার দেখাবে না (প্ল্যাটফর্ম অ্যাডমিন কখনোই আটকান না)।
              </p>
            </div>
            <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={enforcementEnabled}
                onChange={(e) => setEnforcementEnabled(e.target.checked)}
                disabled={!schemaReady || isPending}
                className="h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
              />
              <span className="text-xs font-bold text-slate-900">
                {enforcementEnabled ? "এনফোর্সমেন্ট চালু আছে" : "এনফোর্সমেন্ট বন্ধ (বাইপাস)"}
              </span>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                ডিফল্ট ট্রায়াল দিন
              </label>
              <input
                type="number"
                min={0}
                max={365}
                value={trialDaysDefault}
                onChange={(e) => setTrialDaysDefault(e.target.value)}
                disabled={!schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                ডিফল্ট গ্রেস পিরিয়ড (দিন)
              </label>
              <input
                type="number"
                min={0}
                max={90}
                value={graceDaysDefault}
                onChange={(e) => setGraceDaysDefault(e.target.value)}
                disabled={!schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                মেয়াদোত্তীর্ণ ডিফল্ট আচরণ
              </label>
              <select
                value={expiryBehaviorDefault}
                onChange={(e) => setExpiryBehaviorDefault(e.target.value as ExpiryBehavior)}
                disabled={!schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              >
                {EXPIRY_BEHAVIOR_VALUES.map((val) => (
                  <option key={val} value={val}>
                    {EXPIRY_BEHAVIOR_LABEL_BN[val]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                রিমাইন্ডার দিনসমূহ (কমা দিয়ে)
              </label>
              <input
                type="text"
                value={reminderDaysText}
                onChange={(e) => setReminderDaysText(e.target.value)}
                placeholder="7, 3, 1, 0"
                disabled={!schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                ব্যানার দেখাবে (শেষের কত দিন আগে)
              </label>
              <input
                type="number"
                min={0}
                max={90}
                value={bannerShowDaysBefore}
                onChange={(e) => setBannerShowDaysBefore(e.target.value)}
                disabled={!schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                যোগাযোগ WhatsApp নম্বর
              </label>
              <input
                type="text"
                value={whatsappNumber}
                onChange={(e) => setWhatsappNumber(e.target.value)}
                placeholder="01600989555"
                disabled={!schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-3">
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                যোগাযোগের সময় (বাংলা)
              </label>
              <input
                type="text"
                value={contactHoursBn}
                onChange={(e) => setContactHoursBn(e.target.value)}
                placeholder="সকাল ৯টা – রাত ৯টা"
                disabled={!schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2.5">
              <div>
                <p className="text-xs font-bold text-slate-800">
                  রিমাইন্ডার পেইড চ্যানেল (WhatsApp / SMS — ডিফল্ট: বন্ধ)
                </p>
                <p className="mt-0.5 text-[11px] text-slate-600">
                  ডিফল্টে রিমাইন্ডার শুধু ইন-অ্যাপ + ফ্রি চ্যানেল চেইনে (Push / Telegram / Email) যায়। খরচ বাঁচাতে WhatsApp ও SMS বন্ধ রাখা আছে; চাইলে এখান থেকে চালু করতে পারেন।
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-5 pt-1">
                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={reminderEnableWhatsapp}
                    onChange={(e) => setReminderEnableWhatsapp(e.target.checked)}
                    disabled={!schemaReady || isPending}
                    className="h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  <span className="text-xs font-semibold text-slate-800">
                    রিমাইন্ডারে WhatsApp চালু করুন
                  </span>
                </label>

                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={reminderEnableSms}
                    onChange={(e) => setReminderEnableSms(e.target.checked)}
                    disabled={!schemaReady || isPending}
                    className="h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  <span className="text-xs font-semibold text-slate-800">
                    রিমাইন্ডারে SMS চালু করুন
                  </span>
                </label>
              </div>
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
              {isPending ? "সংরক্ষণ হচ্ছে..." : "গ্লোবাল সেটিংস সংরক্ষণ করুন"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
