export const dynamic = "force-dynamic";

import Link from "next/link";
import { notFound } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  ExternalLink,
  GitBranch,
  Globe,
  HardDrive,
  Mail,
  MapPin,
  Phone,
  Shield,
} from "lucide-react";
import { getPlatformMadrasaDetail } from "@/lib/platform-admin-server";
import { getPlatformBlockedModulesForMadrasa } from "@/lib/module-access-server";
import { getPlatformMadrasaSubscriptionDetail } from "@/lib/subscription-server";
import { getAiPlatformSettings, getMadrasaAiSettingsPublic } from "@/lib/ai/provider-server";
import { PLATFORM_STATUS_LABEL_BN } from "@/lib/platform-admin";
import { getRequestHostRole } from "@/lib/subdomain-server";
import { getSubdomainBaseDomain } from "@/lib/subdomain";
import PlatformStatusToggle from "./PlatformStatusToggle";
import PlatformSubscriptionPanel from "./PlatformSubscriptionPanel";
import PlatformMadrasaAiQuotaPanel from "./PlatformMadrasaAiQuotaPanel";
import PlatformModuleAccessPanel from "./PlatformModuleAccessPanel";

function formatDateBn(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("bn-BD", {
      timeZone: "Asia/Dhaka",
      year: "numeric",
      month: "long",
      day: "numeric",
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

export default async function PlatformMadrasaDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [
    hostRole,
    detail,
    platformBlockedModules,
    subscriptionDetail,
    madrasaAiRes,
    aiPlatformRes,
  ] = await Promise.all([
    getRequestHostRole(),
    getPlatformMadrasaDetail(id),
    getPlatformBlockedModulesForMadrasa(id),
    getPlatformMadrasaSubscriptionDetail(id),
    getMadrasaAiSettingsPublic(id),
    getAiPlatformSettings(),
  ]);
  if (!detail) {
    notFound();
  }
  const isPlatformHost = hostRole === "platform";
  const baseDomain = getSubdomainBaseDomain();

  const { madrasa, counts, admins, branches, website, backup, schemaReady } =
    detail;
  const isNonActive = madrasa.platform_status !== "active";
  const statusBadgeClass =
    madrasa.platform_status === "pending"
      ? "rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800"
      : madrasa.platform_status === "rejected"
        ? "rounded-full bg-slate-200 px-2.5 py-0.5 text-xs font-semibold text-slate-700"
        : madrasa.platform_status === "suspended"
          ? "rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-800"
          : "rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800";
  const applicant = admins[0] || null;

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/platform/madrasas"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          সকল মাদরাসার তালিকায় ফিরুন
        </Link>
      </div>

      {!schemaReady && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
          <div>
            <p className="font-semibold">সেটআপ বাকি আছে</p>
            <p className="mt-0.5 text-amber-900">
              স্থগিত/অনুমোদন ফিচার ব্যবহার করতে প্রথমে Supabase SQL Editor-এ{" "}
              <code>supabase_round12_platform_admin_migration.sql</code> ও{" "}
              <code>supabase_round13_platform_approval_migration.sql</code> রান
              করুন।
            </p>
          </div>
        </div>
      )}

      {/* Profile Header */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-4">
            {madrasa.logo_url ? (
              <img
                src={madrasa.logo_url}
                alt={madrasa.name}
                className="h-14 w-14 rounded-xl border border-slate-200 object-cover"
              />
            ) : (
              <div className="flex h-14 w-14 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
                <Building2 className="h-7 w-7" />
              </div>
            )}
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-xl font-bold text-slate-900">
                  {madrasa.name}
                </h1>
                <span className={statusBadgeClass}>
                  {PLATFORM_STATUS_LABEL_BN[madrasa.platform_status]}
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                নিবন্ধনের তারিখ: {formatDateBn(madrasa.created_at)}
              </p>
              {(madrasa.platform_status === "pending" ||
                madrasa.platform_status === "rejected") &&
                applicant && (
                  <p className="mt-1 text-xs font-medium text-amber-900">
                    আবেদনকারী অ্যাডমিন: {applicant.full_name} ({applicant.email})
                  </p>
                )}
              <div className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-slate-600">
                {madrasa.address && (
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="h-3.5 w-3.5 text-slate-400" />
                    {madrasa.address}
                  </span>
                )}
                {madrasa.phone && (
                  <span className="inline-flex items-center gap-1">
                    <Phone className="h-3.5 w-3.5 text-slate-400" />
                    {madrasa.phone}
                  </span>
                )}
                {madrasa.email && (
                  <span className="inline-flex items-center gap-1">
                    <Mail className="h-3.5 w-3.5 text-slate-400" />
                    {madrasa.email}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Counts */}
        <div className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-4">
          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-xs text-slate-500">শিক্ষার্থী</p>
            <p className="mt-1 text-lg font-bold text-slate-900">
              {counts.students.toLocaleString("bn-BD")}
            </p>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-xs text-slate-500">শিক্ষক</p>
            <p className="mt-1 text-lg font-bold text-slate-900">
              {counts.teachers.toLocaleString("bn-BD")}
            </p>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-xs text-slate-500">শ্রেণি / জামাত</p>
            <p className="mt-1 text-lg font-bold text-slate-900">
              {counts.classes.toLocaleString("bn-BD")}
            </p>
          </div>
          <div className="rounded-lg bg-slate-50 p-3">
            <p className="text-xs text-slate-500">শাখা</p>
            <p className="mt-1 text-lg font-bold text-slate-900">
              {counts.branches.toLocaleString("bn-BD")}
            </p>
          </div>
        </div>
      </section>

      {/* Suspend / Activate */}
      <PlatformStatusToggle
        madrasaId={madrasa.id}
        madrasaName={madrasa.name}
        currentStatus={madrasa.platform_status}
        schemaReady={schemaReady}
      />

      {/* Subscription & Billing Control (Platform Level) */}
      <PlatformSubscriptionPanel
        madrasaId={madrasa.id}
        detail={subscriptionDetail}
      />

      {/* Batch 31A: Per-Madrasa AI Quota Overrides (Platform Level) */}
      <PlatformMadrasaAiQuotaPanel
        madrasaId={madrasa.id}
        settings={madrasaAiRes.settings}
        platformDefaults={aiPlatformRes.settings}
        schemaReady={madrasaAiRes.schemaReady}
      />

      {/* Module Access Control (Platform Level) */}
      <PlatformModuleAccessPanel
        madrasaId={madrasa.id}
        initialBlockedModules={platformBlockedModules}
      />

      {/* Website & Backup Summary */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Globe className="h-4 w-4 text-emerald-700" />
            পাবলিক ওয়েবসাইট
          </div>
          <div className="mt-3 space-y-1.5 text-sm text-slate-700">
            <p>
              অবস্থা:{" "}
              <span className="font-semibold">
                {website.enabled ? "চালু" : "বন্ধ"}
              </span>
            </p>
            <p>
              স্লাগ:{" "}
              {website.slug ? (
                website.enabled && !isNonActive ? (
                  isPlatformHost ? (
                    <span className="font-mono text-xs font-semibold text-emerald-800">
                      {baseDomain
                        ? `${website.slug}.${baseDomain}`
                        : website.slug}
                    </span>
                  ) : (
                    <Link
                      href={`/s/${website.slug}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-emerald-700 hover:underline"
                    >
                      {baseDomain
                        ? `${website.slug}.${baseDomain}`
                        : `/s/${website.slug}`}
                      <ExternalLink className="h-3.5 w-3.5" />
                    </Link>
                  )
                ) : (
                  <span className="font-mono text-xs text-slate-600">
                    {baseDomain
                      ? `${website.slug}.${baseDomain}`
                      : `/s/${website.slug}`}
                    {isNonActive
                      ? ` (${PLATFORM_STATUS_LABEL_BN[madrasa.platform_status]} থাকায় ৪০৪)`
                      : ""}
                  </span>
                )
              ) : (
                <span className="text-slate-400">সেট করা হয়নি</span>
              )}
            </p>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <HardDrive className="h-4 w-4 text-indigo-600" />
            শিডিউল্ড ব্যাকআপ (Google Drive)
          </div>
          <div className="mt-3 space-y-1.5 text-sm text-slate-700">
            <p>
              সর্বশেষ অবস্থা:{" "}
              <span
                className={
                  backup.status === "success"
                    ? "font-semibold text-emerald-700"
                    : backup.status === "failed"
                      ? "font-semibold text-rose-700"
                      : "text-slate-500"
                }
              >
                {backup.status === "success"
                  ? "সফল"
                  : backup.status === "failed"
                    ? "ব্যর্থ"
                    : "এখনো চালানো হয়নি"}
              </span>
            </p>
            {backup.lastSuccessAt && (
              <p className="text-xs text-slate-500">
                শেষ সফল ব্যাকআপ: {formatDateBn(backup.lastSuccessAt)}
              </p>
            )}
            {backup.errorMessage && (
              <p className="text-xs text-rose-700">
                ত্রুটি: {backup.errorMessage}
              </p>
            )}
          </div>
        </section>
      </div>

      {/* Admin Users (Read-only) */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center gap-2 border-b border-slate-200 px-5 py-3.5">
          <Shield className="h-4 w-4 text-slate-600" />
          <h2 className="text-sm font-semibold text-slate-900">
            মাদরাসার অ্যাডমিন ইউজার (শুধুমাত্র দেখার জন্য)
          </h2>
        </div>
        {detail.queryErrors?.admins ? (
          <p className="px-5 py-4 text-sm text-rose-700">
            অ্যাডমিন ইউজার তালিকা লোড করা যায়নি ({detail.queryErrors.admins})।
          </p>
        ) : admins.length === 0 ? (
          <p className="px-5 py-6 text-sm text-slate-500">
            কোনো অ্যাডমিন ইউজার পাওয়া যায়নি।
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-5 py-2.5">নাম</th>
                  <th className="px-5 py-2.5">ইমেইল</th>
                  <th className="px-5 py-2.5">রোল</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {admins.map((u) => (
                  <tr key={u.id}>
                    <td className="px-5 py-2.5 font-medium text-slate-900">
                      {u.full_name}
                    </td>
                    <td className="px-5 py-2.5 text-slate-600">{u.email}</td>
                    <td className="px-5 py-2.5 font-mono text-xs text-slate-700">
                      {u.role}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Branches */}
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center gap-2 border-b border-slate-200 px-5 py-3.5">
          <GitBranch className="h-4 w-4 text-slate-600" />
          <h2 className="text-sm font-semibold text-slate-900">
            শাখাসমূহ ({branches.length.toLocaleString("bn-BD")})
          </h2>
        </div>
        {detail.queryErrors?.branches ? (
          <p className="px-5 py-4 text-sm text-rose-700">
            শাখা তালিকা লোড করা যায়নি ({detail.queryErrors.branches})।
          </p>
        ) : branches.length === 0 ? (
          <p className="px-5 py-6 text-sm text-slate-500">
            এখনো কোনো শাখা কনফিগার করা হয়নি।
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {branches.map((b) => (
              <div
                key={b.id}
                className="flex items-center justify-between px-5 py-3 text-sm"
              >
                <div className="flex items-center gap-2">
                  <span className="font-medium text-slate-900">{b.name}</span>
                  {b.name_bn && b.name_en && b.name_en !== b.name_bn && (
                    <span className="text-xs text-slate-500">
                      ({b.name_en})
                    </span>
                  )}
                  {b.is_main && (
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
                      মূল শাখা
                    </span>
                  )}
                </div>
                <span className="text-xs text-slate-500">
                  {b.is_active ? "সক্রিয়" : "নিষ্ক্রিয়"}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
