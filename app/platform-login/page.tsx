export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LogOut, ShieldAlert, ShieldCheck } from "lucide-react";
import { requirePlatformAdmin } from "@/lib/platform-admin-server";
import { getWebAppSession } from "@/lib/supabase/server";
import { platformAdminLogoutAction } from "@/app/actions/platform-auth";
import PlatformLoginForm from "./PlatformLoginForm";

export const metadata: Metadata = {
  title: "প্ল্যাটফর্ম অ্যাডমিন লগইন | QawmiERP",
  description: "QawmiERP প্ল্যাটফর্ম অপারেটর লগইন",
};

export default async function PlatformLoginPage() {
  const auth = await requirePlatformAdmin();
  if (auth.authorized && auth.actor) {
    redirect("/platform");
  }

  let signedInNonPlatformEmail: string | null = null;
  try {
    const session = await getWebAppSession();
    if (session?.user) {
      signedInNonPlatformEmail = session.user.email || "অন্য অ্যাকাউন্ট";
    }
  } catch {
    // ignore
  }

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center px-4 py-12">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-700 text-white shadow-sm">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            QawmiERP প্ল্যাটফর্ম অ্যাডমিন
          </h1>
          <p className="text-sm text-slate-400">
            শুধুমাত্র অনুমোদিত প্ল্যাটফর্ম অপারেটরদের জন্য স্বতন্ত্র প্রবেশদ্বার
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-white p-6 sm:p-8 shadow-xl space-y-5">
          {!auth.schemaReady && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              প্ল্যাটফর্ম ডেটাবেস সেটআপ বাকি আছে (
              <code>supabase_round12_platform_admin_migration.sql</code>)।
            </div>
          )}

          {signedInNonPlatformEmail ? (
            <div className="space-y-4 text-center">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-rose-50 text-rose-700 border border-rose-200">
                <ShieldAlert className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h2 className="text-base font-bold text-slate-900">
                  অ্যাক্সেস অনুমোদিত নয়
                </h2>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  বর্তমান অ্যাকাউন্ট (
                  <span className="font-mono font-semibold text-slate-800">
                    {signedInNonPlatformEmail}
                  </span>
                  )-এ প্ল্যাটফর্ম অ্যাডমিন অনুমতি নেই। প্ল্যাটফর্ম অ্যাডমিন
                  অ্যাকাউন্ট দিয়ে প্রবেশ করতে প্রথমে সাইন আউট করুন।
                </p>
              </div>
              <form action={platformAdminLogoutAction}>
                <button
                  type="submit"
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 cursor-pointer"
                >
                  <LogOut className="h-4 w-4" />
                  <span>সাইন আউট করে আবার লগইন করুন</span>
                </button>
              </form>
            </div>
          ) : (
            <PlatformLoginForm />
          )}
        </div>
      </div>
    </div>
  );
}
