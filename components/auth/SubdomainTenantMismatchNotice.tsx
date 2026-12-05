"use client";

import { useState } from "react";
import { ShieldAlert, LogOut } from "lucide-react";
import { clearOfflineAuthSession } from "@/lib/offline-auth";
import { logout } from "@/app/actions/auth";

export interface SubdomainTenantMismatchNoticeProps {
  subdomainMadrasaName?: string | null;
  slug?: string | null;
}

export default function SubdomainTenantMismatchNotice({
  subdomainMadrasaName,
  slug,
}: SubdomainTenantMismatchNoticeProps) {
  const [signingOut, setSigningOut] = useState(false);

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      try {
        await clearOfflineAuthSession();
      } catch {
        // non-fatal offline cache clear
      }
      await logout();
    } catch {
      window.location.href = "/login";
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-2xl border border-rose-200 dark:border-rose-900/60 shadow-xl p-6 sm:p-8 text-center space-y-5">
        <div className="mx-auto w-14 h-14 rounded-2xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 flex items-center justify-center">
          <ShieldAlert className="w-7 h-7" />
        </div>

        <div className="space-y-2">
          {subdomainMadrasaName && (
            <p className="text-xs font-bold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
              {subdomainMadrasaName}
            </p>
          )}
          <h1 className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white leading-snug">
            এই ঠিকানাটি অন্য একটি মাদ্রাসার জন্য নির্ধারিত। আপনি ভুল মাদ্রাসার ঠিকানায় এসেছেন।
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            আপনার বর্তমান লগইন সেশনটি এই সাবডোমেইনের মাদ্রাসার সাথে সংযুক্ত নয়। এই ঠিকানায় প্রবেশ করতে অনুগ্রহ করে বর্তমান অ্যাকাউন্ট থেকে সাইন আউট করে সঠিক অ্যাকাউন্ট দিয়ে লগইন করুন।
          </p>
          {slug && (
            <p className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
              সাবডোমেইন: {slug}
            </p>
          )}
        </div>

        <div className="pt-2">
          <button
            type="button"
            onClick={handleSignOut}
            disabled={signingOut}
            className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-sm shadow-sm transition cursor-pointer disabled:opacity-50"
          >
            <LogOut className="w-4 h-4" />
            <span>{signingOut ? "সাইন আউট হচ্ছে..." : "সাইন আউট করুন"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
