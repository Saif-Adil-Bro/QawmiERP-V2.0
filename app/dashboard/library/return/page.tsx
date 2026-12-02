import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { getBookIssues, getBooks, getLibraryFinePolicy } from "@/app/actions/library";
import ReturnClient from "./ReturnClient";

export const revalidate = 0;

export default async function ReturnPage() {
  const [issues, books, finePolicy] = await Promise.all([
    getBookIssues(),
    getBooks(),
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
          <span className="text-slate-800">কিতাব ফেরত</span>
        </div>
        <h1 className="text-2xl font-bold text-slate-800">কিতাব ফেরত (Return)</h1>
        <p className="text-slate-500 text-sm">
          বারকোড স্ক্যান বা তালিকা থেকে ইস্যুকৃত কিতাব ফেরত নিন ও বিলম্ব জরিমানা পরিচালনা করুন
        </p>
      </div>

      <ReturnClient
        initialIssues={issues as any[]}
        books={books as any[]}
        finePolicy={finePolicy}
      />
    </div>
  );
}
