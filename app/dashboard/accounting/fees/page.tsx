import { Suspense } from "react";
import { getFeesPage } from "@/app/actions/accounting";
import Link from "next/link";
import { Plus, ArrowLeft, Printer, ChevronLeft, ChevronRight } from "lucide-react";
import { format } from "date-fns";
import { FeeDeleteButton } from "@/components/accounting/fee-actions";
import ModuleIntro from "@/components/common/ModuleIntro";
import { TableSkeleton } from "@/components/common/PageSkeletons";
import { toBanglaNumber } from "@/lib/numberToBangla";
import FeesFilterBar from "./FeesFilterBar";

type FeesSearchParams = {
  month?: string;
  year?: string;
  q?: string;
  method?: string;
  page?: string;
  pageSize?: string;
};

function buildFeesUrl(basePath: string, params: FeesSearchParams, nextPage: number): string {
  const sp = new URLSearchParams();
  if (params.q) sp.set("q", params.q);
  if (params.month) sp.set("month", params.month);
  if (params.year) sp.set("year", params.year);
  if (params.method) sp.set("method", params.method);
  if (params.pageSize) sp.set("pageSize", params.pageSize);
  if (nextPage > 1) sp.set("page", String(nextPage));
  const qs = sp.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

function formatFeeTypeLabel(feeType: string): string {
  if (feeType === "Admission") return "ভর্তি ফি";
  if (feeType === "Monthly") return "মাসিক বেতন";
  if (feeType === "Exam") return "পরীক্ষার ফি";
  return feeType || "অন্যান্য";
}

async function FeesTableSection({
  searchParams,
}: {
  searchParams?: Promise<FeesSearchParams>;
}) {
  const resolvedParams = searchParams ? (await searchParams) || {} : {};
  const pageResult = await getFeesPage({
    month: resolvedParams.month,
    year: resolvedParams.year,
    q: resolvedParams.q,
    method: resolvedParams.method,
    page: resolvedParams.page ? Number(resolvedParams.page) : 1,
    pageSize: resolvedParams.pageSize ? Number(resolvedParams.pageSize) : 25,
  });
  const { items: fees, totalCount, page, pageSize, totalPages } = pageResult;
  const startRow = totalCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const endRow = Math.min(page * pageSize, totalCount);

  return (
    <div className="space-y-4">
      <FeesFilterBar
        basePath="/dashboard/accounting/fees"
        initialQuery={resolvedParams.q || ""}
        initialMonth={resolvedParams.month || ""}
        initialYear={resolvedParams.year || ""}
        initialMethod={resolvedParams.method || ""}
      />

      <div className="bg-white dark:bg-slate-900 rounded-xl shadow-sm border border-slate-200 dark:border-slate-800 overflow-hidden">
        {fees.length === 0 ? (
          <div className="p-8 text-center text-slate-500">কোনো ফি রেকর্ড পাওয়া যায়নি।</div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm text-slate-600 dark:text-slate-300">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-700 dark:text-slate-200 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-6 py-4 font-medium">রিসিট নং</th>
                    <th className="px-6 py-4 font-medium">তারিখ</th>
                    <th className="px-6 py-4 font-medium">শিক্ষার্থী</th>
                    <th className="px-6 py-4 font-medium">ফি&apos;র ধরন</th>
                    <th className="px-6 py-4 font-medium">মাস/বছর</th>
                    <th className="px-6 py-4 font-medium text-right">পরিমাণ (৳)</th>
                    <th className="px-6 py-4 font-medium text-right">পদক্ষেপ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {fees.map((fee) => (
                    <tr key={fee.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40 transition">
                      <td className="px-6 py-4 font-mono text-slate-500 dark:text-slate-400">{fee.receipt_no}</td>
                      <td className="px-6 py-4">
                        {fee.payment_date ? format(new Date(fee.payment_date), "dd MMM, yyyy") : "-"}
                      </td>
                      <td className="px-6 py-4 font-medium text-slate-900 dark:text-slate-100">
                        {fee.students?.first_name} {fee.students?.last_name}
                        <span className="block text-xs text-slate-500 font-normal mt-0.5">
                          {fee.students?.class_name || ""} {fee.students?.roll_number ? `| রোল: ${fee.students.roll_number}` : ""}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-100">
                          {formatFeeTypeLabel(fee.fee_type)}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-slate-500">
                        {fee.fee_month || fee.fee_year ? `${fee.fee_month ? fee.fee_month + ", " : ""}${fee.fee_year || ""}` : "-"}
                      </td>
                      <td className="px-6 py-4 font-semibold text-slate-900 dark:text-slate-100 text-right">
                        {Number(fee.amount).toLocaleString("bn-BD")}
                      </td>
                      <td className="px-6 py-4 text-right">
                        <div className="flex items-center justify-end space-x-2">
                          <Link
                            href={`/dashboard/accounting/fees/${encodeURIComponent(fee.id)}/receipt`}
                            className="p-1.5 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-md transition"
                            title="রিসিট প্রিন্ট করুন"
                          >
                            <Printer className="w-4 h-4" />
                          </Link>
                          <FeeDeleteButton feeId={fee.id} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="px-6 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs sm:text-sm text-slate-600 dark:text-slate-400">
              <div>
                প্রদর্শিত: <span className="font-semibold text-slate-900 dark:text-slate-100">{toBanglaNumber(startRow)}–{toBanglaNumber(endRow)}</span> / মোট{" "}
                <span className="font-semibold text-slate-900 dark:text-slate-100">{toBanglaNumber(totalCount)}</span> টি রিসিট
              </div>
              <div className="flex items-center gap-2">
                {page > 1 ? (
                  <Link
                    href={buildFeesUrl("/dashboard/accounting/fees", resolvedParams, page - 1)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 text-slate-700 dark:text-slate-200 font-medium transition"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>পূর্ববর্তী</span>
                  </Link>
                ) : (
                  <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-400 opacity-60">
                    <ChevronLeft className="w-4 h-4" />
                    <span>পূর্ববর্তী</span>
                  </span>
                )}
                <span className="px-2.5 py-1 font-medium text-slate-700 dark:text-slate-300">
                  পৃষ্ঠা {toBanglaNumber(page)} / {toBanglaNumber(totalPages)}
                </span>
                {page < totalPages ? (
                  <Link
                    href={buildFeesUrl("/dashboard/accounting/fees", resolvedParams, page + 1)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 text-slate-700 dark:text-slate-200 font-medium transition"
                  >
                    <span>পরবর্তী</span>
                    <ChevronRight className="w-4 h-4" />
                  </Link>
                ) : (
                  <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-400 opacity-60">
                    <span>পরবর্তী</span>
                    <ChevronRight className="w-4 h-4" />
                  </span>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default function FeesPage(props: {
  searchParams?: Promise<FeesSearchParams>;
}) {
  return (
    <div className="space-y-6">
      <ModuleIntro />
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center space-x-4">
          <Link
            href="/dashboard/accounting"
            className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-full transition"
          >
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <div>
            <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-100">ফি আদায়</h1>
            <p className="text-slate-500 text-sm">শিক্ষার্থীদের থেকে আদায়কৃত সকল ফি</p>
          </div>
        </div>
        <Link
          href="/dashboard/accounting/fees/new"
          className="bg-slate-900 text-white px-4 py-2 rounded-md hover:bg-slate-800 transition flex items-center space-x-2"
        >
          <Plus className="w-4 h-4" />
          <span>নতুন ফি গ্রহণ</span>
        </Link>
      </div>

      <Suspense fallback={<TableSkeleton rows={8} columns={7} showAvatar={false} />}>
        <FeesTableSection searchParams={props.searchParams} />
      </Suspense>
    </div>
  );
}
