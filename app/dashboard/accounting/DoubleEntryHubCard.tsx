"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ListTree,
  Scale,
  Sparkles,
} from "lucide-react";
import { activateDoubleEntryOpeningBalancesAction } from "@/app/actions/double-entry";

export default function DoubleEntryHubCard({
  schemaReady,
  openingPosted,
  openingDate,
  journalCount,
}: {
  schemaReady: boolean;
  openingPosted: boolean;
  openingDate: string | null;
  journalCount: number;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  function handleActivateOpening() {
    setError(null);
    setSuccess(null);
    startTransition(async () => {
      const res = await activateDoubleEntryOpeningBalancesAction();
      if (!res.ok) {
        setError(res.error || "প্রারম্ভিক স্থিতি চালু করা যায়নি।");
        return;
      }
      setSuccess(res.message || "প্রারম্ভিক স্থিতি পোস্ট হয়েছে।");
      router.refresh();
    });
  }

  if (!schemaReady) {
    return (
      <section className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 text-sm text-amber-950">
        <div className="flex items-start gap-3">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
          <div>
            <p className="font-bold">ডাবল-এন্ট্রি সেটআপ বাকি আছে</p>
            <p className="mt-0.5 text-xs text-amber-900">
              চার্ট অব অ্যাকাউন্টস, জেনারেল লেজার ও ট্রায়াল ব্যালেন্স চালু করতে
              Supabase SQL Editor-এ{" "}
              <code className="rounded bg-amber-100 px-1 py-0.5">
                supabase_round14_double_entry_gl_migration.sql
              </code>{" "}
              রান করুন। ততক্ষণ বিদ্যমান সকল হিসাব স্বাভাবিকভাবে চলবে।
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="rounded-2xl border border-emerald-200 bg-white p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Scale className="h-4 w-4 text-emerald-700" />
            <h2 className="text-base font-bold text-slate-900">
              ডাবল-এন্ট্রি হিসাবরক্ষণ (Chart of Accounts & General Ledger)
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-600">
            {openingPosted
              ? `চালু তারিখ: ${openingDate || "—"} · মোট জার্নাল: ${journalCount.toLocaleString("bn-BD")}টি। জেনারেল লেজার রিপোর্ট চালুর তারিখ থেকে প্রযোজ্য; পূর্ববর্তী বিস্তারিত ডেবুকে সংরক্ষিত আছে।`
              : "বর্তমান ফান্ড স্থিতি ও ছাত্র বকেয়া থেকে এককালীন প্রারম্ভিক স্থিতি (Opening Balance) পোস্ট করে ডাবল-এন্ট্রি রিপোর্ট চালু করুন। আয়/ব্যয় অ্যাকাউন্ট চালুর তারিখ থেকে ০ থেকে শুরু হবে; পূর্ববর্তী বিস্তারিত ডেবুকে থাকবে।"}
          </p>
        </div>

        {!openingPosted && (
          <button
            type="button"
            disabled={isPending}
            onClick={handleActivateOpening}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-xs font-bold text-white transition hover:bg-emerald-800 disabled:opacity-50"
          >
            <Sparkles className="h-4 w-4" />
            {isPending ? "পোস্ট হচ্ছে..." : "প্রারম্ভিক স্থিতি চালু করুন"}
          </button>
        )}
      </div>

      {error && (
        <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
          {error}
        </p>
      )}
      {success && (
        <p className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
          <CheckCircle2 className="h-4 w-4" />
          {success}
        </p>
      )}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Link
          href="/dashboard/accounting/chart-of-accounts"
          className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-sm font-semibold text-slate-800 transition hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-900"
        >
          <span className="inline-flex items-center gap-2">
            <ListTree className="h-4 w-4 text-emerald-700" />
            চার্ট অব অ্যাকাউন্টস
          </span>
          <span>→</span>
        </Link>
        <Link
          href="/dashboard/accounting/general-ledger"
          className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-sm font-semibold text-slate-800 transition hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-900"
        >
          <span className="inline-flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-emerald-700" />
            জেনারেল লেজার ও জার্নাল
          </span>
          <span>→</span>
        </Link>
        <Link
          href="/dashboard/accounting/trial-balance"
          className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-sm font-semibold text-slate-800 transition hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-900"
        >
          <span className="inline-flex items-center gap-2">
            <Scale className="h-4 w-4 text-emerald-700" />
            ট্রায়াল ব্যালেন্স
          </span>
          <span>→</span>
        </Link>
      </div>
    </section>
  );
}
