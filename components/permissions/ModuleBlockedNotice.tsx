import Link from "next/link";
import { ArrowRight, ShieldOff } from "lucide-react";
import { MODULE_BLOCKED_MESSAGE_BN } from "@/lib/module-access";

export default function ModuleBlockedNotice({
  firstAllowedHref,
}: {
  firstAllowedHref?: string | null;
}) {
  return (
    <div className="flex min-h-[60vh] items-center justify-center p-4 sm:p-8">
      <div className="w-full max-w-md rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm dark:border-rose-900/50 dark:bg-slate-900 sm:p-8">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-rose-50 text-rose-600 dark:bg-rose-950/60 dark:text-rose-400">
          <ShieldOff className="h-7 w-7" />
        </div>
        <h1 className="mt-4 text-lg font-bold text-slate-900 dark:text-white">
          {MODULE_BLOCKED_MESSAGE_BN}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
          {firstAllowedHref
            ? "এই মডিউলে প্রবেশাধিকার সীমাবদ্ধ করা হয়েছে। প্রয়োজনে মাদরাসা প্রশাসন বা প্ল্যাটফর্ম অ্যাডমিনের সাথে যোগাযোগ করুন।"
            : "বর্তমানে আপনার জন্য কোনো ড্যাশবোর্ড মডিউল চালু নেই। অনুগ্রহ করে মাদরাসা প্রশাসন বা প্ল্যাটফর্ম অ্যাডমিনের সাথে যোগাযোগ করুন।"}
        </p>

        {firstAllowedHref && (
          <div className="mt-6">
            <Link
              href={firstAllowedHref}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-emerald-700"
            >
              <span>অনুমোদিত মডিউলে যান</span>
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
