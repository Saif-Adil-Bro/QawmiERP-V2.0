export const dynamic = "force-dynamic";

import Link from "next/link";
import {
  AlertTriangle,
  ExternalLink,
  Globe,
  HardDrive,
  Plus,
  Search,
} from "lucide-react";
import { getPlatformMadrasasList } from "@/lib/platform-admin-server";
import {
  PLATFORM_STATUS_LABEL_BN,
  type PlatformMadrasaStatus,
} from "@/lib/platform-admin";
import { getRequestHostRole } from "@/lib/subdomain-server";
import { getSubdomainBaseDomain } from "@/lib/subdomain";

function formatDateBn(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("bn-BD", {
      timeZone: "Asia/Dhaka",
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

function statusBadgeClass(status: PlatformMadrasaStatus): string {
  if (status === "pending") {
    return "inline-flex rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800";
  }
  if (status === "rejected") {
    return "inline-flex rounded-full bg-slate-200 px-2.5 py-0.5 text-xs font-semibold text-slate-700";
  }
  if (status === "suspended") {
    return "inline-flex rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-800";
  }
  return "inline-flex rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800";
}

function normalizeStatusFilter(raw?: string): PlatformMadrasaStatus | "all" {
  const v = String(raw || "").trim().toLowerCase();
  if (v === "pending" || v === "active" || v === "suspended" || v === "rejected") {
    return v;
  }
  return "all";
}

export default async function PlatformMadrasasPage({
  searchParams,
}: {
  searchParams?: Promise<{ q?: string; status?: string }>;
}) {
  const sp = searchParams ? await searchParams : {};
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const statusFilter = normalizeStatusFilter(sp.status);

  const [hostRole, { schemaReady, rows: allRows }] = await Promise.all([
    getRequestHostRole(),
    getPlatformMadrasasList(q || undefined),
  ]);
  const isPlatformHost = hostRole === "platform";
  const baseDomain = getSubdomainBaseDomain();

  const counts = {
    all: allRows.length,
    pending: allRows.filter((r) => r.platform_status === "pending").length,
    active: allRows.filter((r) => r.platform_status === "active").length,
    suspended: allRows.filter((r) => r.platform_status === "suspended").length,
    rejected: allRows.filter((r) => r.platform_status === "rejected").length,
  };

  const rows =
    statusFilter === "all"
      ? allRows
      : allRows.filter((r) => r.platform_status === statusFilter);

  const tabs: Array<{ key: PlatformMadrasaStatus | "all"; label: string; count: number }> = [
    { key: "all", label: "সব", count: counts.all },
    { key: "pending", label: "অপেক্ষমাণ", count: counts.pending },
    { key: "active", label: "সক্রিয়", count: counts.active },
    { key: "suspended", label: "স্থগিত", count: counts.suspended },
    { key: "rejected", label: "প্রত্যাখ্যাত", count: counts.rejected },
  ];

  const tabHref = (key: PlatformMadrasaStatus | "all") => {
    const params = new URLSearchParams();
    if (key !== "all") params.set("status", key);
    if (q) params.set("q", q);
    const qs = params.toString();
    return qs ? `/platform/madrasas?${qs}` : "/platform/madrasas";
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">সকল মাদরাসা</h1>
          <p className="mt-1 text-sm text-slate-600">
            মোট {rows.length.toLocaleString("bn-BD")}টি মাদরাসা প্রদর্শিত হচ্ছে
            {q ? ` ("${q}" অনুসন্ধান)` : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <form
            action="/platform/madrasas"
            method="get"
            className="flex w-full max-w-sm items-center gap-2 sm:w-auto"
          >
            {statusFilter !== "all" && (
              <input type="hidden" name="status" value={statusFilter} />
            )}
            <div className="relative flex-1 sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                name="q"
                defaultValue={q}
                placeholder="নাম, স্লাগ বা আবেদনকারী..."
                className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-slate-800"
            >
              খুঁজুন
            </button>
            {q && (
              <Link
                href={tabHref(statusFilter === "all" ? "all" : statusFilter).replace(/&?q=[^&]*/, "")}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600 hover:bg-slate-50"
              >
                রিসেট
              </Link>
            )}
          </form>

          <Link
            href="/platform/madrasas/new"
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-800"
          >
            <Plus className="h-4 w-4" />
            নতুন মাদরাসা যোগ করুন
          </Link>
        </div>
      </div>

      {/* Status filter tabs */}
      <div className="flex flex-wrap items-center gap-2">
        {tabs.map((t) => {
          const active = statusFilter === t.key;
          return (
            <Link
              key={t.key}
              href={tabHref(t.key)}
              className={
                active
                  ? "inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white"
                  : t.key === "pending" && t.count > 0
                    ? "inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-3.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                    : "inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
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
                {t.count.toLocaleString("bn-BD")}
              </span>
            </Link>
          );
        })}
      </div>

      {!schemaReady && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
          <div>
            <p className="font-semibold">সেটআপ বাকি আছে</p>
            <p className="mt-0.5 text-amber-900">
              <code>supabase_round12_platform_admin_migration.sql</code> এখনো
              রান করা হয়নি। সব মাদরাসাকে আপাতত &ldquo;সক্রিয়&rdquo; হিসেবে
              দেখানো হচ্ছে।
            </p>
          </div>
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">মাদরাসা ও নিবন্ধন</th>
                <th className="px-4 py-3 text-right">শিক্ষার্থী</th>
                <th className="px-4 py-3 text-right">শিক্ষক</th>
                <th className="px-4 py-3 text-right">শ্রেণি</th>
                <th className="px-4 py-3 text-right">শাখা</th>
                <th className="px-4 py-3">ওয়েবসাইট</th>
                <th className="px-4 py-3">সর্বশেষ ব্যাকআপ</th>
                <th className="px-4 py-3">অবস্থা</th>
                <th className="px-4 py-3 text-right">কার্যক্রম</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={9}
                    className="px-4 py-10 text-center text-sm text-slate-500"
                  >
                    কোনো মাদরাসা পাওয়া যায়নি।
                  </td>
                </tr>
              ) : (
                rows.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <Link
                        href={`/platform/madrasas/${m.id}`}
                        className="font-semibold text-slate-900 hover:text-emerald-700 hover:underline"
                      >
                        {m.name}
                      </Link>
                      <p className="text-xs text-slate-500">
                        নিবন্ধন: {formatDateBn(m.created_at)}
                      </p>
                      {(m.platform_status === "pending" ||
                        m.platform_status === "rejected") &&
                        m.applicant && (
                          <p className="mt-0.5 text-xs text-slate-600">
                            আবেদনকারী: {m.applicant.full_name} ({m.applicant.email})
                          </p>
                        )}
                    </td>
                    <td className="px-4 py-3 text-right font-medium text-slate-800">
                      {m.student_count.toLocaleString("bn-BD")}
                    </td>
                    <td className="px-4 py-3 text-right text-slate-700">
                      {m.teacher_count.toLocaleString("bn-BD")}
                    </td>
                    <td className="px-4 py-3 text-right text-slate-700">
                      {m.class_count.toLocaleString("bn-BD")}
                    </td>
                    <td className="px-4 py-3 text-right text-slate-700">
                      {m.branch_count.toLocaleString("bn-BD")}
                    </td>
                    <td className="px-4 py-3">
                      {m.website.enabled && m.website.slug ? (
                        m.platform_status !== "active" ? (
                          <span className="inline-flex items-center gap-1 text-xs text-slate-400">
                            <Globe className="h-3.5 w-3.5" />
                            {baseDomain
                              ? `${m.website.slug}.${baseDomain}`
                              : `/s/${m.website.slug}`}{" "}
                            ({PLATFORM_STATUS_LABEL_BN[m.platform_status]})
                          </span>
                        ) : isPlatformHost ? (
                          <span className="inline-flex items-center gap-1 font-mono text-xs text-slate-700">
                            <Globe className="h-3.5 w-3.5 text-emerald-700" />
                            {baseDomain
                              ? `${m.website.slug}.${baseDomain}`
                              : m.website.slug}
                          </span>
                        ) : (
                          <Link
                            href={`/s/${m.website.slug}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline"
                          >
                            <Globe className="h-3.5 w-3.5" />
                            {baseDomain
                              ? `${m.website.slug}.${baseDomain}`
                              : `/s/${m.website.slug}`}
                            <ExternalLink className="h-3 w-3" />
                          </Link>
                        )
                      ) : (
                        <span className="text-xs text-slate-400">বন্ধ</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {m.backup.status === "success" ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700">
                          <HardDrive className="h-3.5 w-3.5" />
                          সফল
                          {m.backup.lastSuccessAt
                            ? ` · ${formatDateBn(m.backup.lastSuccessAt)}`
                            : ""}
                        </span>
                      ) : m.backup.status === "failed" ? (
                        <span
                          className="inline-flex items-center gap-1 font-medium text-rose-700"
                          title={m.backup.errorMessage || undefined}
                        >
                          <HardDrive className="h-3.5 w-3.5" />
                          ব্যর্থ
                        </span>
                      ) : (
                        <span className="text-slate-400">এখনো হয়নি</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className={statusBadgeClass(m.platform_status)}>
                        {PLATFORM_STATUS_LABEL_BN[m.platform_status]}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Link
                        href={`/platform/madrasas/${m.id}`}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
                      >
                        {m.platform_status === "pending"
                          ? "পর্যালোচনা"
                          : "ব্যবস্থাপনা"}
                      </Link>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
