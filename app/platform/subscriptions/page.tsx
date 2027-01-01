export const dynamic = "force-dynamic";

import Link from "next/link";
import {
  AlertTriangle,
  Banknote,
  CalendarClock,
  CreditCard,
  Package,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import { getPlatformSubscriptionsList } from "@/lib/subscription-server";
import { toBnNumber } from "@/lib/subscription";
import {
  getUploadProviderConfigStatus,
  getUploadStoragePlatformSettings,
} from "@/lib/upload-server";
import {
  getAiPlatformSettings,
  getAiProviderConfigStatus,
  getPlatformAiUsageSummary,
} from "@/lib/ai/provider-server";
import PlatformGlobalSettingsPanel from "./PlatformGlobalSettingsPanel";
import PlatformUploadStoragePanel from "./PlatformUploadStoragePanel";
import PlatformAiSettingsPanel from "./PlatformAiSettingsPanel";
import PlatformSubscriptionsTableClient from "./PlatformSubscriptionsTableClient";

export default async function PlatformSubscriptionsPage({
  searchParams,
}: {
  searchParams?: Promise<{ q?: string; status?: string; expiring?: string }>;
}) {
  const sp = searchParams ? await searchParams : {};
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const statusFilter = typeof sp.status === "string" ? sp.status.trim().toLowerCase() : "all";
  const expiringRaw = Number(sp.expiring || "");
  const expiringDays =
    expiringRaw === 7 || expiringRaw === 14 || expiringRaw === 30 ? expiringRaw : null;

  const [{ schemaReady, rows, summary, settings }, uploadStorageRes, aiSettingsRes, aiUsageSummary] =
    await Promise.all([
      getPlatformSubscriptionsList({
        q: q || undefined,
        status: statusFilter || "all",
        expiringDays,
      }),
      getUploadStoragePlatformSettings(),
      getAiPlatformSettings(),
      getPlatformAiUsageSummary(),
    ]);
  const uploadProviderStatuses = getUploadProviderConfigStatus();
  const aiConfigStatus = getAiProviderConfigStatus();

  const buildHref = (next: { status?: string; expiring?: number | null; q?: string }) => {
    const params = new URLSearchParams();
    const s = next.status !== undefined ? next.status : statusFilter;
    const e = next.expiring !== undefined ? next.expiring : expiringDays;
    const query = next.q !== undefined ? next.q : q;
    if (s && s !== "all") params.set("status", s);
    if (e) params.set("expiring", String(e));
    if (query) params.set("q", query);
    const qs = params.toString();
    return qs ? `/platform/subscriptions?${qs}` : "/platform/subscriptions";
  };

  const statusTabs = [
    { key: "all", label: "সব", count: summary.totalMadrasas },
    { key: "trial", label: "ট্রায়াল", count: summary.trialCount },
    { key: "paid", label: "পেইড", count: summary.paidCount },
    { key: "grace", label: "গ্রেস", count: summary.graceCount },
    {
      key: "unpaid_or_readonly",
      label: "Unpaid / Read-only",
      count: summary.unpaidCount,
    },
    { key: "suspended", label: "বিলিং স্থগিত", count: summary.suspendedCount },
    { key: "lifetime", label: "আজীবন / ফ্রি", count: summary.freeOrLifetimeCount },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <CreditCard className="h-5 w-5 text-emerald-700" />
            <h1 className="text-2xl font-bold text-slate-900">
              সাবস্ক্রিপশন ও বিলিং পরিচালনা
            </h1>
          </div>
          <p className="mt-1 text-sm text-slate-600">
            মোট {toBnNumber(rows.length)}টি মাদরাসা প্রদর্শিত হচ্ছে
            {q ? ` ("${q}" অনুসন্ধান)` : ""} · সব পরিবর্তন প্ল্যাটফর্ম অডিট ও টাইমলাইনে সংরক্ষিত হয়।
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/platform/plans"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            <Package className="h-4 w-4 text-emerald-700" />
            প্যাকেজ ব্যবস্থাপনা
          </Link>
        </div>
      </div>

      {!schemaReady && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
          <div>
            <p className="font-semibold">সাবস্ক্রিপশন ডেটাবেস মাইগ্রেশন বাকি আছে</p>
            <p className="mt-0.5 text-amber-900">
              Supabase SQL Editor-এ{" "}
              <code className="rounded bg-amber-100 px-1.5 py-0.5 text-xs">
                supabase_followup172_subscription_migration.sql
              </code>{" "}
              রান করুন। মাইগ্রেশন না চলা পর্যন্ত সব মাদরাসা fail-soft নিয়মে পূর্ণ অ্যাক্সেসে (আজীবন) প্রদর্শিত হচ্ছে।
            </p>
          </div>
        </div>
      )}

      {/* Summary Cards (Spec §3.1) */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium text-slate-500">চলমান ট্রায়াল</p>
          <p className="mt-1 text-2xl font-bold text-sky-700">
            {toBnNumber(summary.trialCount)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            মোট {toBnNumber(summary.totalMadrasas)}টির মধ্যে
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium text-slate-500">পেইড (সক্রিয়)</p>
          <p className="mt-1 text-2xl font-bold text-emerald-700">
            {toBnNumber(summary.paidCount)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            আজীবন/ফ্রি: {toBnNumber(summary.freeOrLifetimeCount)}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium text-slate-500">Unpaid / মেয়াদোত্তীর্ণ</p>
          <p className="mt-1 text-2xl font-bold text-rose-700">
            {toBnNumber(summary.unpaidCount)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            গ্রেস: {toBnNumber(summary.graceCount)} · Read-only: {toBnNumber(summary.readOnlyCount)}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">এই মাসে মেয়াদ শেষ</p>
            <CalendarClock className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-1 text-2xl font-bold text-amber-700">
            {toBnNumber(summary.expiringThisMonthCount)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">চলতি মাসে নবায়নযোগ্য</p>
        </div>

        <div className="col-span-2 rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 shadow-sm sm:col-span-1">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-emerald-800">এই মাসে আদায়</p>
            <Banknote className="h-4 w-4 text-emerald-700" />
          </div>
          <p className="mt-1 text-2xl font-bold text-emerald-900">
            ৳{summary.collectedThisMonthAmount.toLocaleString("bn-BD")}
          </p>
          <p className="mt-0.5 text-[11px] text-emerald-700">বাতিল পেমেন্ট বাদে</p>
        </div>
      </div>

      {/* Global Settings & Kill Switch (Spec §3.4) */}
      <PlatformGlobalSettingsPanel initialSettings={settings} schemaReady={schemaReady} />

      {/* Batch 30B: Upload Storage Provider Settings (Default Cloudflare R2) */}
      <PlatformUploadStoragePanel
        initialSettings={uploadStorageRes.settings}
        providerStatuses={uploadProviderStatuses}
        schemaReady={uploadStorageRes.schemaReady}
      />

      {/* Batch 31A: Platform AI Provider, Quota & Usage Settings */}
      <PlatformAiSettingsPanel
        initialSettings={aiSettingsRes.settings}
        providerStatuses={aiConfigStatus.providers}
        encryptionSecretConfigured={aiConfigStatus.encryptionSecretConfigured}
        usageSummary={aiUsageSummary}
        schemaReady={aiSettingsRes.schemaReady}
      />

      {/* Filters & Search */}
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Status tabs */}
          <div className="flex flex-wrap items-center gap-1.5">
            {statusTabs.map((t) => {
              const active = statusFilter === t.key;
              return (
                <Link
                  key={t.key}
                  href={buildHref({ status: t.key })}
                  className={
                    active
                      ? "inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white"
                      : "inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  }
                >
                  {t.label}
                  <span
                    className={
                      active
                        ? "rounded-full bg-white/20 px-1.5 py-0.5 text-[11px]"
                        : "rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600"
                    }
                  >
                    {toBnNumber(t.count)}
                  </span>
                </Link>
              );
            })}
          </div>

          {/* Search box */}
          <form
            action="/platform/subscriptions"
            method="get"
            className="flex w-full items-center gap-2 sm:w-auto"
          >
            {statusFilter !== "all" && (
              <input type="hidden" name="status" value={statusFilter} />
            )}
            {expiringDays && (
              <input type="hidden" name="expiring" value={String(expiringDays)} />
            )}
            <div className="relative flex-1 sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                name="q"
                defaultValue={q}
                placeholder="মাদরাসা, স্লাগ বা ইমেইল..."
                className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
            >
              খুঁজুন
            </button>
          </form>
        </div>

        {/* Expiring soon quick chips (7 / 14 / 30 days) */}
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs">
          <span className="inline-flex items-center gap-1 font-semibold text-slate-600">
            <SlidersHorizontal className="h-3.5 w-3.5" />
            মেয়াদ শেষ হতে যাচ্ছে:
          </span>
          {[7, 14, 30].map((d) => {
            const active = expiringDays === d;
            return (
              <Link
                key={d}
                href={buildHref({ expiring: active ? null : d })}
                className={
                  active
                    ? "rounded-lg bg-amber-600 px-2.5 py-1 font-semibold text-white"
                    : "rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100"
                }
              >
                আগামী {toBnNumber(d)} দিন
              </Link>
            );
          })}
          {(statusFilter !== "all" || expiringDays !== null || q) && (
            <Link
              href="/platform/subscriptions"
              className="ml-auto text-xs font-semibold text-slate-500 hover:text-slate-900 hover:underline"
            >
              সব ফিল্টার মুছুন
            </Link>
          )}
        </div>
      </div>

      {/* Interactive Subscriptions Table with Bulk Actions & CSV Export (Spec §3.1) */}
      <PlatformSubscriptionsTableClient rows={rows} schemaReady={schemaReady} />
    </div>
  );
}
