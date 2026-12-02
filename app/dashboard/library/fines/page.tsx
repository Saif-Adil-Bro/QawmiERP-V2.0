import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { getBookIssues, getLibraryFinePolicy } from "@/app/actions/library";
import FinesClient from "./FinesClient";

export const revalidate = 0;

export default async function LibraryFinesPage() {
  const [issues, policy] = await Promise.all([
    getBookIssues(),
    getLibraryFinePolicy(),
  ]);

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center space-x-2 text-sm text-slate-500 mb-1">
          <Link href="/dashboard" className="hover:text-slate-800 transition">
            ড্যাশবোর্ড
          </Link>
          <ChevronRight className="w-3 h-3" />
          <Link href="/dashboard/library" className="hover:text-slate-800 transition">
            কুতুবখানা
          </Link>
          <ChevronRight className="w-3 h-3" />
          <span className="text-slate-800">জরিমানা ও নীতিমালা</span>
        </div>
        <h1 className="text-2xl font-bold text-slate-800">
          লাইব্রেরি জরিমানা ও নীতিমালা (Fines &amp; Settings)
        </h1>
        <p className="text-slate-500 text-sm">
          বকেয়া বিলম্ব জরিমানা আদায়, মওকুফ এবং দৈনিক জরিমানা ও গ্রেস পিরিয়ড কনফিগারেশন
        </p>
      </div>

      <FinesClient initialIssues={issues as any[]} initialPolicy={policy} />
    </div>
  );
}
