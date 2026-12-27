export const dynamic = "force-dynamic";

import { Suspense } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, BookOpen, ListTree, Scale } from "lucide-react";
import { treasuryAccess } from "@/lib/finance/treasury-access";
import { getGlAccountLedger } from "@/lib/finance/double-entry-server";
import {
  GL_ACCOUNT_TYPE_LABELS_BN,
  GL_SOURCE_LABELS_BN,
} from "@/lib/finance/double-entry";
import { formatBanglaCurrency } from "@/lib/numberToBangla";
import PermissionGuard from "@/components/permissions/PermissionGuard";
import ReverseJournalButton from "./ReverseJournalButton";
import { FilterBarSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function GeneralLedgerPage({
  searchParams,
}: {
  searchParams?: Promise<{ account?: string; q?: string }>;
}) {
  return (
    <PermissionGuard permission="finance.view">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <Link
              href="/dashboard/accounting"
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              হিসাবরক্ষণ হাব
            </Link>
            <h1 className="mt-1 flex items-center gap-2 text-2xl font-bold text-slate-900">
              <BookOpen className="h-6 w-6 text-emerald-700" />
              জেনারেল লেজার ও জার্নাল (General Ledger)
            </h1>
            <p className="mt-0.5 text-xs text-slate-600">
              অ্যাকাউন্ট অনুযায়ী ডেবিট-ক্রেডিট খতিয়ান, চলমান স্থিতি (Running
              Balance) ও অপরিবর্তনীয় জার্নাল তালিকা
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/dashboard/accounting/chart-of-accounts"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <ListTree className="h-4 w-4 text-emerald-700" />
              চার্ট অব অ্যাকাউন্টস
            </Link>
            <Link
              href="/dashboard/accounting/trial-balance"
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
            >
              <Scale className="h-4 w-4" />
              ট্রায়াল ব্যালেন্স
            </Link>
          </div>
        </div>

        <Suspense
          fallback={
            <div data-route-loading="true" className="space-y-5">
              <FilterBarSkeleton filters={2} routeLoading={false} />
              <TableSkeleton rows={8} columns={6} showAvatar={false} routeLoading={false} />
            </div>
          }
        >
          <GeneralLedgerContentSection searchParams={searchParams} />
        </Suspense>
      </div>
    </PermissionGuard>
  );
}

async function GeneralLedgerContentSection({
  searchParams,
}: {
  searchParams?: Promise<{ account?: string; q?: string }>;
}) {
  const sp = searchParams ? await searchParams : {};
  const accountParam = typeof sp.account === "string" ? sp.account.trim() : "";
  const queryParam = typeof sp.q === "string" ? sp.q.trim() : "";

  const { db, tenant } = await treasuryAccess();
  const {
    schemaReady,
    accounts,
    selectedAccount,
    rows,
    recentEntries,
    reversedEntryIds,
  } = await getGlAccountLedger(tenant, accountParam, db, queryParam || undefined);

  return !schemaReady ? (
          <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div>
              <p className="font-bold">ডাবল-এন্ট্রি সেটআপ বাকি আছে</p>
              <p className="mt-0.5 text-xs">
                Supabase SQL Editor-এ{" "}
                <code>supabase_round14_double_entry_gl_migration.sql</code> রান
                করুন।
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* Account Picker & Voucher Search */}
            <form
              action="/dashboard/accounting/general-ledger"
              method="get"
              className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs"
            >
              <div className="min-w-[240px] flex-1">
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  খতিয়ান অ্যাকাউন্ট নির্বাচন করুন
                </label>
                <select
                  name="account"
                  defaultValue={selectedAccount?.id || ""}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} — {a.name_bn} (
                      {GL_ACCOUNT_TYPE_LABELS_BN[a.account_type]})
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-[200px] flex-1">
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  ভাউচার বা বিবরণ অনুসন্ধান
                </label>
                <input
                  type="text"
                  name="q"
                  defaultValue={queryParam}
                  placeholder="যেমন: JV-00001 বা বিবরণ…"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
              >
                খতিয়ান দেখুন
              </button>
              {queryParam && (
                <Link
                  href={
                    accountParam
                      ? `/dashboard/accounting/general-ledger?account=${encodeURIComponent(accountParam)}`
                      : "/dashboard/accounting/general-ledger"
                  }
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  রিসেট
                </Link>
              )}
            </form>

            {/* Selected Account Ledger */}
            {selectedAccount && (
              <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      {selectedAccount.code} — {selectedAccount.name_bn}
                    </h2>
                    <p className="text-xs text-slate-500">
                      {GL_ACCOUNT_TYPE_LABELS_BN[selectedAccount.account_type]}
                    </p>
                  </div>
                  {queryParam ? (
                    <p className="text-xs font-semibold text-emerald-800">
                      অনুসন্ধান: &ldquo;{queryParam}&rdquo; · মিল: {rows.length}টি
                    </p>
                  ) : (
                    <p className="font-mono text-sm font-bold text-slate-900">
                      বর্তমান স্থিতি:{" "}
                      {rows.length > 0 && rows[rows.length - 1].runningBalance < 0
                        ? "−"
                        : ""}
                      ৳{" "}
                      {formatBanglaCurrency(
                        Math.abs(
                          rows.length > 0 ? rows[rows.length - 1].runningBalance : 0
                        )
                      )}
                    </p>
                  )}
                </div>

                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-slate-100 text-left text-sm">
                    <thead className="bg-slate-50/50 text-xs font-semibold text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5">তারিখ</th>
                        <th className="px-4 py-2.5">বিবরণ ও উৎস</th>
                        <th className="px-4 py-2.5 text-right">ডেবিট (Dr)</th>
                        <th className="px-4 py-2.5 text-right">ক্রেডিট (Cr)</th>
                        <th className="px-4 py-2.5 text-right">চলমান স্থিতি</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {rows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="px-4 py-8 text-center text-sm text-slate-500"
                          >
                            {queryParam
                              ? `"${queryParam}" অনুসন্ধানে এই অ্যাকাউন্টে কোনো লেনদেন পাওয়া যায়নি।`
                              : "এই অ্যাকাউন্টে এখনো কোনো লেনদেন পোস্ট হয়নি।"}
                          </td>
                        </tr>
                      ) : (
                        rows.map((r) => (
                          <tr key={r.lineId} className="hover:bg-slate-50/70">
                            <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-slate-600">
                              {r.entryDate}
                            </td>
                            <td className="px-4 py-2.5">
                              <p className="font-medium text-slate-900">
                                {r.narration}
                              </p>
                              <p className="text-xs text-slate-500">
                                {GL_SOURCE_LABELS_BN[r.sourceType] || r.sourceType}
                                {r.lineMemo ? ` · ${r.lineMemo}` : ""}
                              </p>
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-800">
                              {r.debit > 0
                                ? `৳ ${formatBanglaCurrency(r.debit)}`
                                : "—"}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-800">
                              {r.credit > 0
                                ? `৳ ${formatBanglaCurrency(r.credit)}`
                                : "—"}
                            </td>
                            <td
                              className={`px-4 py-2.5 text-right font-mono text-xs font-bold ${
                                r.runningBalance < 0
                                  ? "text-rose-700"
                                  : "text-slate-900"
                              }`}
                            >
                              {r.runningBalance < 0 ? "−" : ""}৳{" "}
                              {formatBanglaCurrency(Math.abs(r.runningBalance))}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* Recent Immutable GL Journal Entries */}
            <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
              <div className="border-b border-slate-200 bg-slate-50 px-5 py-3">
                <h2 className="text-sm font-bold text-slate-900">
                  সাম্প্রতিক জার্নাল এন্ট্রি (অপরিবর্তনীয় — সংশোধনের জন্য রিভার্স
                  করুন)
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-100 text-left text-sm">
                  <thead className="bg-slate-50/50 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5">তারিখ</th>
                      <th className="px-4 py-2.5">উৎস</th>
                      <th className="px-4 py-2.5">বিবরণ</th>
                      <th className="px-4 py-2.5 text-right">রিভার্সাল</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {recentEntries.length === 0 ? (
                      <tr>
                        <td
                          colSpan={4}
                          className="px-4 py-6 text-center text-sm text-slate-500"
                        >
                          কোনো জার্নাল এন্ট্রি নেই।
                        </td>
                      </tr>
                    ) : (
                      recentEntries.map((e) => {
                        const isReversal = e.source_type === "REVERSAL" || Boolean(e.reversal_of);
                        const alreadyReversed = reversedEntryIds.has(e.id);
                        return (
                          <tr key={e.id} className="hover:bg-slate-50/70">
                            <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-slate-600">
                              {e.entry_date}
                            </td>
                            <td className="px-4 py-2.5 text-xs font-medium text-slate-700">
                              {GL_SOURCE_LABELS_BN[e.source_type] || e.source_type}
                            </td>
                            <td className="px-4 py-2.5 text-sm text-slate-900">
                              {e.narration}
                            </td>
                            <td className="px-4 py-2.5 text-right">
                              {isReversal ? (
                                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                                  রিভার্সাল এন্ট্রি
                                </span>
                              ) : (
                                <ReverseJournalButton
                                  entryId={e.id}
                                  disabled={alreadyReversed}
                                />
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        );
}
