export const dynamic = "force-dynamic";

import { Suspense } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ListTree,
  Scale,
} from "lucide-react";
import { treasuryAccess } from "@/lib/finance/treasury-access";
import { getGlTrialBalance } from "@/lib/finance/double-entry-server";
import { GL_ACCOUNT_TYPE_LABELS_BN } from "@/lib/finance/double-entry";
import { formatBanglaCurrency } from "@/lib/numberToBangla";
import PermissionGuard from "@/components/permissions/PermissionGuard";
import { BannerCardSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function TrialBalancePage() {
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
              <Scale className="h-6 w-6 text-emerald-700" />
              ট্রায়াল ব্যালেন্স (Trial Balance)
            </h1>
            <p className="mt-0.5 text-xs text-slate-600">
              সকল অ্যাকাউন্টের ডেবিট ও ক্রেডিট জের — মোট ডেবিট ও মোট ক্রেডিট
              সর্বদা সমান থাকতে হবে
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
              href="/dashboard/accounting/general-ledger"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <BookOpen className="h-4 w-4 text-emerald-700" />
              জেনারেল লেজার
            </Link>
          </div>
        </div>

        <Suspense
          fallback={
            <div data-route-loading="true" className="space-y-5">
              <BannerCardSkeleton routeLoading={false} />
              <TableSkeleton rows={8} columns={5} showAvatar={false} routeLoading={false} />
            </div>
          }
        >
          <TrialBalanceContentSection />
        </Suspense>
      </div>
    </PermissionGuard>
  );
}

async function TrialBalanceContentSection() {
  const { db, tenant } = await treasuryAccess();
  const { schemaReady, report } = await getGlTrialBalance(tenant, db);
  const activeRows = report.rows.filter(
    (r) => r.debitBalance > 0 || r.creditBalance > 0
  );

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
            {/* Integrity Indicator */}
            <div
              className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 text-sm ${
                report.isBalanced
                  ? "border-emerald-200 bg-emerald-50 text-emerald-950"
                  : "border-rose-300 bg-rose-50 text-rose-950"
              }`}
            >
              <div className="flex items-center gap-2.5">
                {report.isBalanced ? (
                  <CheckCircle2 className="h-5 w-5 text-emerald-700" />
                ) : (
                  <AlertTriangle className="h-5 w-5 text-rose-700" />
                )}
                <div>
                  <p className="font-bold">
                    {report.isBalanced
                      ? "ট্রায়াল ব্যালেন্স ১০০% মিলেছে (Σডেবিট = Σক্রেডিট)"
                      : `অসঙ্গতি শনাক্ত হয়েছে: পার্থক্য ৳${formatBanglaCurrency(Math.abs(report.difference))}`}
                  </p>
                  <p className="text-xs opacity-80">
                    মোট ডেবিট: ৳ {formatBanglaCurrency(report.totalDebit)} · মোট
                    ক্রেডিট: ৳ {formatBanglaCurrency(report.totalCredit)}
                  </p>
                </div>
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                  <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-5 py-3">কোড</th>
                      <th className="px-5 py-3">অ্যাকাউন্ট</th>
                      <th className="px-5 py-3">ধরন</th>
                      <th className="px-5 py-3 text-right">ডেবিট (Dr)</th>
                      <th className="px-5 py-3 text-right">ক্রেডিট (Cr)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeRows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={5}
                          className="px-5 py-8 text-center text-sm text-slate-500"
                        >
                          এখনো কোনো জার্নাল এন্ট্রি পোস্ট হয়নি। হিসাবরক্ষণ হাব
                          থেকে প্রারম্ভিক স্থিতি চালু করুন।
                        </td>
                      </tr>
                    ) : (
                      activeRows.map((r) => (
                        <tr key={r.account.id} className="hover:bg-slate-50/70">
                          <td className="px-5 py-2.5 font-mono text-xs font-semibold text-slate-700">
                            {r.account.code}
                          </td>
                          <td className="px-5 py-2.5">
                            <Link
                              href={`/dashboard/accounting/general-ledger?account=${r.account.id}`}
                              className="font-medium text-slate-900 hover:text-emerald-700 hover:underline"
                            >
                              {r.account.name_bn}
                            </Link>
                          </td>
                          <td className="px-5 py-2.5 text-xs text-slate-500">
                            {GL_ACCOUNT_TYPE_LABELS_BN[r.account.account_type]}
                          </td>
                          <td className="px-5 py-2.5 text-right font-mono text-xs font-semibold text-slate-900">
                            {r.debitBalance > 0
                              ? `৳ ${formatBanglaCurrency(r.debitBalance)}`
                              : "—"}
                          </td>
                          <td className="px-5 py-2.5 text-right font-mono text-xs font-semibold text-slate-900">
                            {r.creditBalance > 0
                              ? `৳ ${formatBanglaCurrency(r.creditBalance)}`
                              : "—"}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                  <tfoot className="border-t-2 border-slate-300 bg-slate-50 font-bold text-slate-900">
                    <tr>
                      <td colSpan={3} className="px-5 py-3 text-right text-sm">
                        সর্বমোট (Total)
                      </td>
                      <td className="px-5 py-3 text-right font-mono text-sm">
                        ৳ {formatBanglaCurrency(report.totalDebit)}
                      </td>
                      <td className="px-5 py-3 text-right font-mono text-sm">
                        ৳ {formatBanglaCurrency(report.totalCredit)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          </>
        );
}
