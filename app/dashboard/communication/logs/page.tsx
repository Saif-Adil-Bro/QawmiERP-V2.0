import Link from "next/link";
import { createClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "@/app/actions/students";
import { CheckCircle, XCircle, ChevronLeft, ChevronRight } from "lucide-react";

const SMS_LOGS_COLUMNS =
  "id, recipient_name, recipient_phone, message, message_type, status, sent_at";
const SMS_LOGS_PAGE_SIZE = 100;

export default async function SMSLogsPage(props: {
  searchParams?: Promise<{ page?: string }>;
}) {
  const resolved = props.searchParams ? (await props.searchParams) || {} : {};
  const page = Math.max(1, Math.floor(Number(resolved.page) || 1));
  const from = (page - 1) * SMS_LOGS_PAGE_SIZE;
  const to = from + SMS_LOGS_PAGE_SIZE - 1;

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  const madrasaId = user ? await getAuthMadrasaId(supabase, user) : null;

  let query = supabase
    .from("sms_logs")
    .select(SMS_LOGS_COLUMNS, { count: "exact" })
    .order("sent_at", { ascending: false })
    .range(from, to)
    .limit(SMS_LOGS_PAGE_SIZE);

  if (madrasaId) {
    query = query.eq("madrasa_id", madrasaId);
  }

  const { data: logs, count } = await query;
  const totalCount = typeof count === "number" ? count : logs?.length || 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / SMS_LOGS_PAGE_SIZE));

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-100">এসএমএস লগস (SMS Logs)</h1>
          <p className="text-slate-500">আগে পাঠানো সকল এসএমএস এর তালিকা এবং স্ট্যাটাস</p>
        </div>
      </div>

      <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="p-4 font-semibold text-slate-700 dark:text-slate-200">তারিখ ও সময়</th>
                <th className="p-4 font-semibold text-slate-700 dark:text-slate-200">প্রাপক</th>
                <th className="p-4 font-semibold text-slate-700 dark:text-slate-200">মেসেজ</th>
                <th className="p-4 font-semibold text-slate-700 dark:text-slate-200">ধরন</th>
                <th className="p-4 font-semibold text-slate-700 dark:text-slate-200 text-right">স্ট্যাটাস</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {logs?.map((log) => (
                <tr key={log.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="p-4 text-sm text-slate-600 dark:text-slate-300">
                    {new Date(log.sent_at).toLocaleString("bn-BD")}
                  </td>
                  <td className="p-4">
                    <div className="font-medium text-slate-800 dark:text-slate-100">{log.recipient_name || "অজ্ঞাত"}</div>
                    <div className="text-xs text-slate-500">{log.recipient_phone}</div>
                  </td>
                  <td className="p-4 text-sm text-slate-600 dark:text-slate-300 max-w-xs truncate" title={log.message}>
                    {log.message}
                  </td>
                  <td className="p-4 text-sm">
                    <span className="px-2 py-1 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-full text-xs font-medium">
                      {log.message_type}
                    </span>
                  </td>
                  <td className="p-4 text-right">
                    {log.status === "Sent" ? (
                      <span className="inline-flex items-center text-emerald-600 text-sm font-medium">
                        <CheckCircle className="w-4 h-4 mr-1" /> পাঠানো হয়েছে
                      </span>
                    ) : log.status === "Simulated" ? (
                      <span className="inline-flex items-center text-amber-700 text-sm font-medium">
                        সিমুলেটেড (গেটওয়ে বন্ধ)
                      </span>
                    ) : (
                      <span className="inline-flex items-center text-red-600 text-sm font-medium">
                        <XCircle className="w-4 h-4 mr-1" /> ব্যর্থ
                      </span>
                    )}
                  </td>
                </tr>
              ))}
              {(!logs || logs.length === 0) && (
                <tr>
                  <td colSpan={5} className="p-8 text-center text-slate-500">
                    কোনো এসএমএস লগ পাওয়া যায়নি
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {totalCount > SMS_LOGS_PAGE_SIZE && (
          <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900 flex items-center justify-between text-xs sm:text-sm text-slate-600 dark:text-slate-400">
            <span>
              মোট {totalCount.toLocaleString("bn-BD")} টি লগ • পৃষ্ঠা {page.toLocaleString("bn-BD")} / {totalPages.toLocaleString("bn-BD")}
            </span>
            <div className="flex items-center gap-2">
              {page > 1 ? (
                <Link
                  href={page - 1 > 1 ? `/dashboard/communication/logs?page=${page - 1}` : "/dashboard/communication/logs"}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 font-medium"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span>পূর্ববর্তী</span>
                </Link>
              ) : null}
              {page < totalPages ? (
                <Link
                  href={`/dashboard/communication/logs?page=${page + 1}`}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 font-medium"
                >
                  <span>পরবর্তী</span>
                  <ChevronRight className="w-4 h-4" />
                </Link>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
