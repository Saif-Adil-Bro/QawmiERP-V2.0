export const dynamic = "force-dynamic";

import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Building2, LayoutDashboard, ShieldCheck } from "lucide-react";
import { requirePlatformAdmin } from "@/lib/platform-admin-server";
import SubdomainTenantMismatchNotice from "@/components/auth/SubdomainTenantMismatchNotice";
import { verifySubdomainTenantMatch } from "@/lib/subdomain-server";

export default async function PlatformLayout({
  children,
}: {
  children: ReactNode;
}) {
  const auth = await requirePlatformAdmin();
  if (!auth.schemaReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="max-w-lg rounded-2xl border border-amber-200 bg-white p-6 text-center shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-amber-700">
            সেটআপ বাকি আছে
          </p>
          <h1 className="mt-2 text-lg font-bold text-slate-900">
            প্ল্যাটফর্ম অ্যাডমিন প্যানেলের ডেটাবেস সেটআপ সম্পন্ন হয়নি
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            Supabase SQL Editor-এ{" "}
            <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">
              supabase_round12_platform_admin_migration.sql
            </code>{" "}
            চালিয়ে অপারেটর অ্যাকাউন্টে{" "}
            <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">
              is_platform_admin = true
            </code>{" "}
            সেট করুন।
          </p>
        </div>
      </div>
    );
  }
  if (!auth.authorized || !auth.actor) {
    notFound();
  }

  const subdomainCheck = await verifySubdomainTenantMatch(auth.actor.madrasaId);
  if (!subdomainCheck.matched) {
    return (
      <SubdomainTenantMismatchNotice
        subdomainMadrasaName={subdomainCheck.subdomainTenant?.madrasaName ?? null}
        slug={subdomainCheck.slug}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-6">
            <Link
              href="/platform"
              className="flex items-center gap-2 font-bold text-slate-900"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-700 text-white">
                <ShieldCheck className="h-4 w-4" />
              </span>
              <span className="text-base tracking-tight">
                QawmiERP প্ল্যাটফর্ম
              </span>
            </Link>

            <nav className="flex items-center gap-1 text-sm font-medium">
              <Link
                href="/platform"
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-slate-700 transition hover:bg-slate-100 hover:text-slate-950"
              >
                <LayoutDashboard className="h-4 w-4" />
                ওভারভিউ
              </Link>
              <Link
                href="/platform/madrasas"
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-slate-700 transition hover:bg-slate-100 hover:text-slate-950"
              >
                <Building2 className="h-4 w-4" />
                সকল মাদরাসা
              </Link>
            </nav>
          </div>

          <div className="flex items-center gap-3 text-xs text-slate-600">
            <span className="hidden rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-medium text-emerald-800 sm:inline-flex">
              প্ল্যাটফর্ম অ্যাডমিন · {auth.actor.email}
            </span>
            <Link
              href="/dashboard"
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 transition hover:bg-slate-50"
            >
              ড্যাশবোর্ড
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">{children}</main>
    </div>
  );
}
