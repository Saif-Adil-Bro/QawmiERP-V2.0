export const dynamic = "force-dynamic";

import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Building2,
  CalendarPlus,
  Clock,
  GraduationCap,
  Inbox,
  Plus,
  Users,
} from "lucide-react";
import { getPlatformOverviewData } from "@/lib/platform-admin-server";
import { listSignupApplications } from "@/lib/signup-applications-server";
import {
  PLATFORM_STATUS_LABEL_BN,
  type PlatformMadrasaStatus,
} from "@/lib/platform-admin";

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
    return "rounded-full bg-amber-100 px-2.5 py-0.5 font-semibold text-amber-800";
  }
  if (status === "rejected") {
    return "rounded-full bg-slate-200 px-2.5 py-0.5 font-semibold text-slate-700";
  }
  if (status === "suspended") {
    return "rounded-full bg-rose-100 px-2.5 py-0.5 font-semibold text-rose-800";
  }
  return "rounded-full bg-emerald-100 px-2.5 py-0.5 font-semibold text-emerald-800";
}

export default async function PlatformOverviewPage() {
  const [data, appQueue] = await Promise.all([
    getPlatformOverviewData(),
    listSignupApplications({ status: "pending" }),
  ]);
  const { totals, recent_madrasas, schemaReady } = data;
  const pendingApplicationsCount = appQueue.counts.pending;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            প্ল্যাটফর্ম ওভারভিউ
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            সকল নিবন্ধিত মাদরাসার সামগ্রিক পরিসংখ্যান ও অনুমোদনের তালিকা
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/platform/applications"
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-900 transition hover:bg-emerald-100"
          >
            <Inbox className="h-4 w-4" />
            আবেদনসমূহ
            {pendingApplicationsCount > 0 && (
              <span className="rounded-full bg-amber-600 px-2 py-0.5 text-xs font-bold text-white">
                {pendingApplicationsCount.toLocaleString("bn-BD")}
              </span>
            )}
          </Link>
          <Link
            href="/platform/madrasas/new"
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
            নতুন মাদরাসা যোগ করুন
          </Link>
          <Link
            href="/platform/madrasas"
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-800"
          >
            সকল মাদরাসা দেখুন
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </div>

      {!schemaReady && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
          <div>
            <p className="font-semibold">সেটআপ বাকি আছে</p>
            <p className="mt-0.5 text-amber-900">
              প্ল্যাটফর্ম স্ট্যাটাস কলাম (<code>madrasas.platform_status</code>)
              এখনো মাইগ্রেট করা হয়নি। Supabase SQL Editor-এ{" "}
              <code>supabase_round12_platform_admin_migration.sql</code> ও{" "}
              <code>supabase_round13_platform_approval_migration.sql</code> রান
              করুন।
            </p>
          </div>
        </div>
      )}

      {pendingApplicationsCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-300 bg-emerald-50 px-5 py-3.5 text-sm text-emerald-950">
          <div className="flex items-center gap-2.5">
            <Inbox className="h-5 w-5 shrink-0 text-emerald-700" />
            <p>
              <span className="font-bold">
                {pendingApplicationsCount.toLocaleString("bn-BD")}টি নতুন নিবন্ধন আবেদন
              </span>{" "}
              পর্যালোচনার অপেক্ষায় আছে।
            </p>
          </div>
          <Link
            href="/platform/applications"
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-800"
          >
            আবেদন পর্যালোচনা করুন
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      )}

      {totals.pending_madrasas > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-5 py-3.5 text-sm text-amber-950">
          <div className="flex items-center gap-2.5">
            <Clock className="h-5 w-5 shrink-0 text-amber-700" />
            <p>
              <span className="font-bold">
                {totals.pending_madrasas.toLocaleString("bn-BD")}টি অপেক্ষমাণ মাদরাসা
              </span>{" "}
              অনুমোদনের অপেক্ষায় আছে।
            </p>
          </div>
          <Link
            href="/platform/madrasas?status=pending"
            className="inline-flex items-center gap-1 rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-amber-800"
          >
            অপেক্ষমাণ তালিকা দেখুন
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-6">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-medium">মোট মাদরাসা</span>
            <Building2 className="h-4 w-4 text-emerald-700" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {totals.madrasas.toLocaleString("bn-BD")}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            সক্রিয় {totals.active_madrasas.toLocaleString("bn-BD")} · স্থগিত{" "}
            {totals.suspended_madrasas.toLocaleString("bn-BD")}
          </p>
        </div>

        <Link
          href="/platform/madrasas?status=pending"
          className="rounded-xl border border-amber-200 bg-amber-50/50 p-4 shadow-sm transition hover:border-amber-300"
        >
          <div className="flex items-center justify-between text-amber-800">
            <span className="text-xs font-medium">অনুমোদনের অপেক্ষায়</span>
            <Clock className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-amber-900">
            {totals.pending_madrasas.toLocaleString("bn-BD")}
          </p>
          <p className="mt-1 text-xs text-amber-700">
            প্রত্যাখ্যাত {totals.rejected_madrasas.toLocaleString("bn-BD")}
          </p>
        </Link>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-medium">মোট শিক্ষার্থী</span>
            <GraduationCap className="h-4 w-4 text-blue-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {totals.students.toLocaleString("bn-BD")}
          </p>
          <p className="mt-1 text-xs text-slate-500">সকল প্রতিষ্ঠানে</p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-medium">মোট শিক্ষক</span>
            <Users className="h-4 w-4 text-indigo-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {totals.teachers.toLocaleString("bn-BD")}
          </p>
          <p className="mt-1 text-xs text-slate-500">সকল প্রতিষ্ঠানে</p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-medium">মোট শ্রেণি / জামাত</span>
            <BookOpen className="h-4 w-4 text-teal-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {totals.classes.toLocaleString("bn-BD")}
          </p>
          <p className="mt-1 text-xs text-slate-500">সকল প্রতিষ্ঠানে</p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-medium">এই মাসে নিবন্ধন</span>
            <CalendarPlus className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {totals.registrations_this_month.toLocaleString("bn-BD")}
          </p>
          <p className="mt-1 text-xs text-slate-500">চলতি মাস (BDT)</p>
        </div>
      </div>

      <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">
            সাম্প্রতিক নিবন্ধিত মাদরাসা
          </h2>
          <Link
            href="/platform/madrasas"
            className="text-xs font-medium text-emerald-700 hover:underline"
          >
            সব দেখুন
          </Link>
        </div>

        {recent_madrasas.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-slate-500">
            কোনো মাদরাসা পাওয়া যায়নি।
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {recent_madrasas.map((m) => (
              <Link
                key={m.id}
                href={`/platform/madrasas/${m.id}`}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition hover:bg-slate-50"
              >
                <div>
                  <p className="font-medium text-slate-900">{m.name}</p>
                  <p className="text-xs text-slate-500">
                    নিবন্ধন: {formatDateBn(m.created_at)}
                    {(m.platform_status === "pending" ||
                      m.platform_status === "rejected") &&
                      m.applicant &&
                      ` · আবেদনকারী: ${m.applicant.full_name} (${m.applicant.email})`}
                  </p>
                </div>
                <div className="flex items-center gap-4 text-xs text-slate-600">
                  <span>
                    শিক্ষার্থী: {m.student_count.toLocaleString("bn-BD")}
                  </span>
                  <span>
                    শিক্ষক: {m.teacher_count.toLocaleString("bn-BD")}
                  </span>
                  <span className={statusBadgeClass(m.platform_status)}>
                    {PLATFORM_STATUS_LABEL_BN[m.platform_status]}
                  </span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
