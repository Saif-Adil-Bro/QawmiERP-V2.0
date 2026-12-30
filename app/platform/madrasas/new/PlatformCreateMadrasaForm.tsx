"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle2,
  CreditCard,
  Eye,
  EyeOff,
  Plus,
  Sparkles,
} from "lucide-react";
import { createMadrasaFromPlatformAction } from "@/app/actions/platform";
import { generateSuggestedPrefix } from "@/lib/madrasa-prefix";
import {
  SUBSCRIPTION_STATUS_LABEL_BN,
  toBnNumber,
  type SubscriptionPlanRecord,
} from "@/lib/subscription";

type InitialSubscriptionStatus = "trial" | "free" | "lifetime" | "paid";

const INITIAL_SUBSCRIPTION_STATUSES: InitialSubscriptionStatus[] = [
  "trial",
  "free",
  "lifetime",
  "paid",
];

interface CreatedSummary {
  madrasaId: string;
  madrasaName: string;
  prefix: string;
  adminName: string;
  adminEmail: string;
}

export default function PlatformCreateMadrasaForm({
  plans = [],
  defaultTrialDays = 30,
}: {
  plans?: SubscriptionPlanRecord[];
  defaultTrialDays?: number;
}) {
  const defaultPlan =
    plans.find((p) => p.is_default_trial) || plans[0] || null;
  const initialPlanId = defaultPlan?.id || "";
  const initialTrialDays = String(defaultPlan?.trial_days ?? defaultTrialDays);

  const [isPending, startTransition] = useTransition();
  const [madrasaName, setMadrasaName] = useState("");
  const [prefix, setPrefix] = useState("");
  const [isManualPrefix, setIsManualPrefix] = useState(false);
  const [contactEmail, setContactEmail] = useState("");
  const [adminName, setAdminName] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [subscriptionStatus, setSubscriptionStatus] =
    useState<InitialSubscriptionStatus>("trial");
  const [subscriptionPlanId, setSubscriptionPlanId] = useState(initialPlanId);
  const [trialDays, setTrialDays] = useState(initialTrialDays);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedSummary | null>(null);

  function handleNameChange(val: string) {
    setMadrasaName(val);
    if (!isManualPrefix) {
      setPrefix(generateSuggestedPrefix(val));
    }
  }

  function handlePrefixChange(val: string) {
    setIsManualPrefix(true);
    setPrefix(val.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4));
  }

  function handlePlanChange(nextPlanId: string) {
    setSubscriptionPlanId(nextPlanId);
    const matched = plans.find((p) => p.id === nextPlanId);
    if (matched) {
      setTrialDays(String(matched.trial_days ?? defaultTrialDays));
    }
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    if (adminPassword.length < 6) {
      setError("পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।");
      return;
    }

    const parsedTrialDays = Number.parseInt(trialDays, 10);
    if (
      subscriptionStatus === "trial" &&
      (!Number.isFinite(parsedTrialDays) || parsedTrialDays < 1 || parsedTrialDays > 3650)
    ) {
      setError("ট্রায়াল দিন ১ থেকে ৩৬৫০-এর মধ্যে হতে হবে।");
      return;
    }

    startTransition(async () => {
      const res = await createMadrasaFromPlatformAction({
        madrasaName: madrasaName.trim(),
        contactEmail: contactEmail.trim(),
        adminName: adminName.trim(),
        adminEmail: adminEmail.trim(),
        adminPassword,
        prefix: prefix.trim() || undefined,
        subscriptionPlanId: subscriptionPlanId || null,
        subscriptionStatus,
        trialDays: subscriptionStatus === "trial" ? parsedTrialDays : null,
      });

      if (!res.success || !res.madrasaId) {
        setError(res.error || "মাদরাসা তৈরি করা যায়নি।");
        return;
      }

      // Clear password from component state immediately; never show password in summary
      setAdminPassword("");
      setCreated({
        madrasaId: res.madrasaId,
        madrasaName: res.madrasaName || madrasaName.trim(),
        prefix: res.prefix || prefix,
        adminName: res.adminName || adminName.trim(),
        adminEmail: res.adminEmail || adminEmail.trim(),
      });
    });
  }

  function handleReset() {
    setCreated(null);
    setError(null);
    setMadrasaName("");
    setPrefix("");
    setIsManualPrefix(false);
    setContactEmail("");
    setAdminName("");
    setAdminEmail("");
    setAdminPassword("");
    setSubscriptionStatus("trial");
    setSubscriptionPlanId(initialPlanId);
    setTrialDays(initialTrialDays);
  }

  if (created) {
    return (
      <div className="rounded-2xl border border-emerald-200 bg-white p-6 shadow-sm">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
            <CheckCircle2 className="h-5 w-5" />
          </div>
          <div className="space-y-1">
            <h2 className="text-lg font-bold text-slate-900">
              মাদরাসা সফলভাবে তৈরি ও সক্রিয় করা হয়েছে
            </h2>
            <p className="text-xs text-slate-600">
              আপনি যে পাসওয়ার্ডটি নির্ধারণ করেছেন তা দিয়ে অ্যাডমিন এখনই লগইন
              করতে পারবেন (নিরাপত্তার কারণে পাসওয়ার্ড এখানে দেখানো হচ্ছে না)।
            </p>
          </div>
        </div>

        <dl className="mt-5 grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-slate-500">মাদরাসার নাম</dt>
            <dd className="mt-0.5 font-semibold text-slate-900">
              {created.madrasaName}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">প্রিফিক্স কোড</dt>
            <dd className="mt-0.5 font-mono font-bold text-emerald-700">
              {created.prefix}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">অ্যাডমিন নাম</dt>
            <dd className="mt-0.5 font-medium text-slate-900">
              {created.adminName}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">অ্যাডমিন ইমেইল</dt>
            <dd className="mt-0.5 font-mono text-xs font-semibold text-slate-900">
              {created.adminEmail}
            </dd>
          </div>
        </dl>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Link
            href={`/platform/madrasas/${created.madrasaId}`}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-800"
          >
            মাদরাসার বিস্তারিত দেখুন
            <ArrowRight className="h-4 w-4" />
          </Link>
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <Plus className="h-4 w-4" />
            আরেকটি মাদরাসা যোগ করুন
          </button>
        </div>
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
    >
      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      <div className="space-y-4">
        <div className="flex items-center gap-2 border-b border-slate-100 pb-2 text-sm font-semibold text-slate-900">
          <Building2 className="h-4 w-4 text-emerald-700" />
          মাদরাসার প্রাথমিক তথ্য
        </div>

        <div>
          <label className="mb-1 block text-sm font-medium text-slate-700">
            মাদরাসার নাম <span className="text-rose-600">*</span>
          </label>
          <input
            type="text"
            required
            value={madrasaName}
            onChange={(e) => handleNameChange(e.target.value)}
            placeholder="উদা: জামিয়া ইসলামিয়া দারুল উলুম"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-sm font-medium text-slate-700">
                প্রিফিক্স কোড (ঐচ্ছিক)
              </label>
              <button
                type="button"
                onClick={() => {
                  setIsManualPrefix(false);
                  setPrefix(generateSuggestedPrefix(madrasaName));
                }}
                className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline"
              >
                <Sparkles className="h-3 w-3" />
                সাজেস্ট
              </button>
            </div>
            <input
              type="text"
              maxLength={4}
              value={prefix}
              onChange={(e) => handlePrefixChange(e.target.value)}
              placeholder="JID"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm font-bold uppercase tracking-wider text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
            />
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">
              মাদরাসা ইমেইল <span className="text-rose-600">*</span>
            </label>
            <input
              type="email"
              required
              value={contactEmail}
              onChange={(e) => setContactEmail(e.target.value)}
              placeholder="info@madrasa.edu"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
            />
          </div>
        </div>
      </div>

      <div className="space-y-4 pt-2">
        <div className="border-b border-slate-100 pb-2 text-sm font-semibold text-slate-900">
          প্রাথমিক অ্যাডমিন অ্যাকাউন্ট (super_admin)
        </div>

        <div>
          <label className="mb-1 block text-sm font-medium text-slate-700">
            অ্যাডমিন পূর্ণ নাম <span className="text-rose-600">*</span>
          </label>
          <input
            type="text"
            required
            value={adminName}
            onChange={(e) => setAdminName(e.target.value)}
            placeholder="উদা: মাওলানা আব্দুল্লাহ"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">
              অ্যাডমিন ইমেইল <span className="text-rose-600">*</span>
            </label>
            <input
              type="email"
              required
              value={adminEmail}
              onChange={(e) => setAdminEmail(e.target.value)}
              placeholder="admin@madrasa.edu"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
            />
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">
              অ্যাডমিন পাসওয়ার্ড <span className="text-rose-600">*</span>
            </label>
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                required
                minLength={6}
                value={adminPassword}
                onChange={(e) => setAdminPassword(e.target.value)}
                placeholder="কমপক্ষে ৬ অক্ষর"
                autoComplete="new-password"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 pr-10 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                aria-label={showPassword ? "পাসওয়ার্ড লুকান" : "পাসওয়ার্ড দেখুন"}
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="space-y-4 pt-2">
        <div className="flex items-center gap-2 border-b border-slate-100 pb-2 text-sm font-semibold text-slate-900">
          <CreditCard className="h-4 w-4 text-emerald-700" />
          সাবস্ক্রিপশন সেটআপ
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">
              শুরুর অবস্থা
            </label>
            <select
              value={subscriptionStatus}
              onChange={(e) =>
                setSubscriptionStatus(e.target.value as InitialSubscriptionStatus)
              }
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
            >
              {INITIAL_SUBSCRIPTION_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {SUBSCRIPTION_STATUS_LABEL_BN[st]}
                  {st === "trial" ? " (ডিফল্ট)" : ""}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">
              প্যাকেজ
            </label>
            <select
              value={subscriptionPlanId}
              onChange={(e) => handlePlanChange(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
            >
              {plans.length === 0 ? (
                <option value="">ডিফল্ট ট্রায়াল প্যাকেজ</option>
              ) : (
                plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name_bn}
                    {p.student_limit !== null
                      ? ` (${toBnNumber(p.student_limit)} ছাত্র)`
                      : " (সীমাহীন)"}
                    {p.is_default_trial ? " ★" : ""}
                  </option>
                ))
              )}
            </select>
          </div>

          {subscriptionStatus === "trial" ? (
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">
                ট্রায়াল মেয়াদ (দিন)
              </label>
              <input
                type="number"
                min={1}
                max={3650}
                value={trialDays}
                onChange={(e) => setTrialDays(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>
          ) : (
            <div className="flex items-end pb-2 text-xs text-slate-500">
              {subscriptionStatus === "free" || subscriptionStatus === "lifetime"
                ? "মেয়াদহীন পূর্ণ প্রবেশাধিকার পাবে।"
                : "তৈরির পর মাদরাসা পাতা থেকে পেমেন্ট ও মেয়াদ যোগ করুন।"}
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
        <Link
          href="/platform/madrasas"
          className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          বাতিল
        </Link>
        <button
          type="submit"
          disabled={isPending}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-5 py-2 text-sm font-semibold text-white transition hover:bg-emerald-800 disabled:opacity-50"
        >
          <Plus className="h-4 w-4" />
          {isPending ? "তৈরি হচ্ছে..." : "মাদরাসা তৈরি করুন"}
        </button>
      </div>
    </form>
  );
}
