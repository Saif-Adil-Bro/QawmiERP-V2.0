export const dynamic = "force-dynamic";

import type { ReactNode } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  Building2,
  CreditCard,
  Inbox,
  LayoutDashboard,
  LogOut,
  Package,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { requirePlatformAdmin } from "@/lib/platform-admin-server";
import SubdomainTenantMismatchNotice from "@/components/auth/SubdomainTenantMismatchNotice";
import {
  getRequestHostRole,
  verifySubdomainTenantMatch,
} from "@/lib/subdomain-server";
import { createClient, getAuthUser } from "@/lib/supabase/server";
import { platformAdminLogoutAction } from "@/app/actions/platform-auth";

export default async function PlatformLayout({
  children,
}: {
  children: ReactNode;
}) {
  const hostRole = await getRequestHostRole();
  const isPlatformHost = hostRole === "platform";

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
    if (isPlatformHost) {
      // Check whether the visitor has an active session (non-platform-admin) vs logged out
      let signedInEmail: string | null = null;
      try {
        const supabase = await createClient();
        const user = await getAuthUser(supabase);
        if (user) {
          signedInEmail = user.email || "অজানা অ্যাকাউন্ট";
        }
      } catch {
        signedInEmail = null;
      }

      if (!signedInEmail) {
        redirect("/");
      }

      return (
        <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-10">
          <div className="w-full max-w-md rounded-2xl border border-rose-500/30 bg-slate-900 p-7 text-center shadow-2xl">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-rose-500/15 text-rose-400">
              <ShieldAlert className="h-6 w-6" />
            </div>
            <h1 className="mt-4 text-lg font-bold text-white">
              প্ল্যাটফর্ম প্যানেলে প্রবেশাধিকার নেই
            </h1>
            <p className="mt-2 text-sm text-slate-300 leading-relaxed">
              বর্তমান অ্যাকাউন্ট (<span className="font-mono text-slate-100">{signedInEmail}</span>)
              প্ল্যাটফর্ম অ্যাডমিন হিসেবে অনুমোদিত নয়। অনুগ্রহ করে সাইন আউট করে অনুমোদিত
              প্ল্যাটফর্ম অ্যাডমিন অ্যাকাউন্ট দিয়ে লগইন করুন।
            </p>
            <form action={platformAdminLogoutAction} className="mt-6">
              <button
                type="submit"
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-rose-500 cursor-pointer"
              >
                <LogOut className="h-4 w-4" />
                <span>সাইন আউট করুন</span>
              </button>
            </form>
          </div>
        </div>
      );
    }

    notFound();
  }

  if (!isPlatformHost) {
    const subdomainCheck = await verifySubdomainTenantMatch(auth.actor.madrasaId);
    if (!subdomainCheck.matched) {
      return (
        <SubdomainTenantMismatchNotice
          subdomainMadrasaName={subdomainCheck.subdomainTenant?.madrasaName ?? null}
          slug={subdomainCheck.slug}
        />
      );
    }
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

            <nav className="flex flex-wrap items-center gap-1 text-sm font-medium">
              <Link
                href="/platform"
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-slate-700 transition hover:bg-slate-100 hover:text-slate-950"
              >
                <LayoutDashboard className="h-4 w-4" />
                ওভারভিউ
              </Link>
              <Link
                href="/platform/applications"
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-slate-700 transition hover:bg-slate-100 hover:text-slate-950"
              >
                <Inbox className="h-4 w-4" />
                আবেদনসমূহ
              </Link>
              <Link
                href="/platform/madrasas"
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-slate-700 transition hover:bg-slate-100 hover:text-slate-950"
              >
                <Building2 className="h-4 w-4" />
                সকল মাদরাসা
              </Link>
              <Link
                href="/platform/subscriptions"
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-slate-700 transition hover:bg-slate-100 hover:text-slate-950"
              >
                <CreditCard className="h-4 w-4" />
                সাবস্ক্রিপশন
              </Link>
              <Link
                href="/platform/plans"
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-slate-700 transition hover:bg-slate-100 hover:text-slate-950"
              >
                <Package className="h-4 w-4" />
                প্যাকেজ
              </Link>
            </nav>
          </div>

          <div className="flex items-center gap-3 text-xs text-slate-600">
            <span className="hidden rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-medium text-emerald-800 sm:inline-flex">
              প্ল্যাটফর্ম অ্যাডমিন · {auth.actor.email}
            </span>
            {isPlatformHost ? (
              <form action={platformAdminLogoutAction}>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 transition hover:bg-rose-50 hover:border-rose-200 hover:text-rose-700 cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>লগআউট</span>
                </button>
              </form>
            ) : (
              <Link
                href="/dashboard"
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 transition hover:bg-slate-50"
              >
                ড্যাশবোর্ড
              </Link>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">{children}</main>
    </div>
  );
}
