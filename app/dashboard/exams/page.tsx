import { Suspense } from "react";
import Link from "next/link";
import { getExams } from "@/app/actions/exams";
import { getCanManageLocks } from "@/app/actions/locks";
import { Plus, FileText, FileSignature, Sparkles, Award } from "lucide-react";
import ExamListClient from "./ExamListClient";
import ModuleIntro from "@/components/common/ModuleIntro";
import { FilterBarSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

async function ExamsListSection() {
  const [exams, canManageLocks] = await Promise.all([
    getExams(),
    getCanManageLocks(),
  ]);
  return <ExamListClient initialExams={exams} canManageLocks={canManageLocks} />;
}

export default function ExamsPage() {
  return (
    <div className="space-y-6">
      <ModuleIntro />
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-800">পরীক্ষা (Examinations)</h1>
          <p className="text-slate-500 text-sm">মাদরাসার সকল পরীক্ষার তালিকা, তথ্য সম্পাদনা ও ফলাফল ব্যবস্থাপনা</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/dashboard/exams/grading"
            className="bg-amber-50 text-amber-800 px-4 py-2 rounded-xl hover:bg-amber-100 transition flex items-center space-x-2 border border-amber-200 text-sm font-semibold shadow-2xs"
          >
            <Award className="w-4 h-4 text-amber-600" />
            <span>গ্রেড সেটিংস</span>
          </Link>
          <Link
            href="/dashboard/exams/ai-scanner"
            className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-xl transition flex items-center space-x-2 text-sm font-bold shadow-sm"
          >
            <Sparkles className="w-4 h-4 text-amber-300" />
            <span>এআই প্রশ্ন স্ক্যানার (AI OCR)</span>
          </Link>
          <Link
            href="/dashboard/exams/archives"
            className="bg-indigo-50 text-indigo-700 px-4 py-2 rounded-xl hover:bg-indigo-100 transition flex items-center space-x-2 border border-indigo-200 text-sm font-semibold shadow-2xs"
          >
            <FileSignature className="w-4 h-4 text-indigo-600" />
            <span>প্রশ্ন আর্কাইভ ও ক্লোন (Archive & Clone)</span>
          </Link>
          <Link
            href="/dashboard/exams/question-bank"
            className="bg-white border border-slate-300 text-slate-700 px-4 py-2 rounded-xl hover:bg-slate-50 transition flex items-center space-x-2 text-sm font-semibold shadow-2xs"
          >
            <FileText className="w-4 h-4 text-indigo-600" />
            <span>প্রশ্নব্যাংক (Question Bank)</span>
          </Link>
          <Link
            href="/dashboard/exams/new"
            className="bg-slate-900 text-white px-4 py-2 rounded-xl hover:bg-slate-800 transition flex items-center space-x-2 text-sm font-semibold shadow-sm"
          >
            <Plus className="w-4 h-4" />
            <span>নতুন পরীক্ষা তৈরি করুন</span>
          </Link>
        </div>
      </div>

      <Suspense
        fallback={
          <div data-route-loading="true" className="space-y-4">
            <FilterBarSkeleton filters={2} routeLoading={false} />
            <TableSkeleton rows={6} columns={5} showAvatar={false} routeLoading={false} />
          </div>
        }
      >
        <ExamsListSection />
      </Suspense>
    </div>
  );
}
