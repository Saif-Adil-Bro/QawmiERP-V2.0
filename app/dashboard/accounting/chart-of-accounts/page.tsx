export const dynamic = "force-dynamic";

import { Suspense } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, BookOpen, ListTree, Scale } from "lucide-react";
import { treasuryAccess } from "@/lib/finance/treasury-access";
import { getGlTrialBalance } from "@/lib/finance/double-entry-server";
import {
  GL_ACCOUNT_TYPE_LABELS_BN,
  type GlAccountType,
} from "@/lib/finance/double-entry";
import { formatBanglaCurrency } from "@/lib/numberToBangla";
import PermissionGuard from "@/components/permissions/PermissionGuard";
import { TableSkeleton } from "@/components/common/PageSkeletons";

const TYPE_ORDER: GlAccountType[] = ["asset", "liability", "fund", "income", "expense"];

export default function ChartOfAccountsPage() {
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
              <ListTree className="h-6 w-6 text-emerald-700" />
              চার্ট অব অ্যাকাউন্টস (Chart of Accounts)
            </h1>
            <p className="mt-0.5 text-xs text-slate-600">
              মাদরাসার সকল সম্পদ, দায়, তহবিল, আয় ও ব্যয় খাতের তালিকা ও বর্তমান
              জেনারেল লেজার ব্যালেন্স
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/dashboard/accounting/general-ledger"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <BookOpen className="h-4 w-4 text-emerald-700" />
              জেনারেল লেজার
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
              <TableSkeleton rows={5} columns={6} showAvatar={false} showToolbar routeLoading={false} />
              <TableSkeleton rows={5} columns={6} showAvatar={false} showToolbar routeLoading={false} />
            </div>
          }
        >
          <ChartOfAccountsContentSection />
        </Suspense>
      </div>
    </PermissionGuard>
  );
}

async function ChartOfAccountsContentSection() {
  const { db, tenant } = await treasuryAccess();
  const { schemaReady, report } = await getGlTrialBalance(tenant, db);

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
          <div className="space-y-6">
            {TYPE_ORDER.map((type) => {
              const rows = report.rows.filter((r) => r.account.account_type === type);
              if (rows.length === 0) return null;
              return (
                <section
                  key={type}
                  className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs"
                >
                  <div className="border-b border-slate-200 bg-slate-50 px-5 py-3">
                    <h2 className="text-sm font-bold text-slate-800">
                      {GL_ACCOUNT_TYPE_LABELS_BN[type]} ({rows.length.toLocaleString("bn-BD")})
                    </h2>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-slate-100 text-left text-sm">
                      <thead className="bg-slate-50/50 text-xs font-semibold text-slate-600">
                        <tr>
                          <th className="px-5 py-2.5">কোড</th>
                          <th className="px-5 py-2.5">অ্যাকাউন্টের নাম</th>
                          <th className="px-5 py-2.5 text-right">ডেবিট</th>
                          <th className="px-5 py-2.5 text-right">ক্রেডিট</th>
                          <th className="px-5 py-2.5 text-right">নিট ব্যালেন্স</th>
                          <th className="px-5 py-2.5 text-right">লেজার</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {rows.map((r) => (
                          <tr key={r.account.id} className="hover:bg-slate-50/70">
                            <td className="px-5 py-2.5 font-mono text-xs font-semibold text-slate-700">
                              {r.account.code}
                            </td>
                            <td className="px-5 py-2.5">
                              <p className="font-medium text-slate-900">
                                {r.account.name_bn}
                              </p>
                              {r.account.name_en && (
                                <p className="text-xs text-slate-500">
                                  {r.account.name_en}
                                </p>
                              )}
                            </td>
                            <td className="px-5 py-2.5 text-right font-mono text-xs text-slate-700">
                              ৳ {formatBanglaCurrency(r.totalDebit)}
                            </td>
                            <td className="px-5 py-2.5 text-right font-mono text-xs text-slate-700">
                              ৳ {formatBanglaCurrency(r.totalCredit)}
                            </td>
                            <td
                              className={`px-5 py-2.5 text-right font-mono text-xs font-bold ${
                                r.signedBalance < 0
                                  ? "text-rose-700"
                                  : "text-slate-900"
                              }`}
                            >
                              {r.signedBalance < 0 ? "−" : ""}৳{" "}
                              {formatBanglaCurrency(Math.abs(r.signedBalance))}
                            </td>
                            <td className="px-5 py-2.5 text-right">
                              <Link
                                href={`/dashboard/accounting/general-ledger?account=${r.account.id}`}
                                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50"
                              >
                                লেজার দেখুন
                              </Link>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              );
            })}
          </div>
        );
}
