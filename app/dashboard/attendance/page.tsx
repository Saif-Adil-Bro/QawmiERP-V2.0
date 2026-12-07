import Link from "next/link";
import { Users, GraduationCap, CalendarDays, FileBarChart, Sparkles, Sun, CheckCircle2, Fingerprint } from "lucide-react";
import ModuleIntro from "@/components/common/ModuleIntro";

export default function AttendanceDashboardPage() {
  return (
    <div className="space-y-6">
      <ModuleIntro />
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-800">হাজিরা ও ছুটি ব্যবস্থাপনা (Attendance & Leaves)</h1>
          <p className="text-slate-500 text-xs sm:text-sm">
            শিক্ষার্থী ও স্টাফদের দৈনিক উপস্থিতি, ফিংগারপ্রিন্ট পাঞ্চ মেশিন, ছুটির দরখাস্ত, মাসিক রিপোর্ট ও অবকাশ
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-3 gap-4 sm:gap-5">
        <Link href="/dashboard/attendance/devices" className="block">
          <div className="bg-gradient-to-br from-blue-600 to-indigo-700 p-5 rounded-2xl border border-blue-500 shadow-md hover:shadow-xl hover:scale-[1.01] transition group cursor-pointer h-full flex flex-col justify-between text-white">
            <div>
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center space-x-3">
                  <div className="bg-white/20 text-white p-3 rounded-xl group-hover:scale-105 transition backdrop-blur-xs">
                    <Fingerprint className="w-6 h-6" />
                  </div>
                  <h2 className="text-base font-bold text-white">বায়োমেট্রিক ডিভাইস ম্যানেজমেন্ট</h2>
                </div>
                <span className="text-[10px] bg-white text-blue-700 font-black px-2.5 py-0.5 rounded-full shadow-xs uppercase tracking-wider">
                  অটোমেটেড
                </span>
              </div>
              <p className="text-xs text-blue-100 leading-relaxed">
                মাদরাসার ফিংগারপ্রিন্ট ও ফেস রিকগনিশন পাঞ্চ মেশিন কনফিগারেশন, আইডি ম্যাপিং ও অফলাইন ইউএসবি ফাইল আপলোড।
              </p>
            </div>
            <div className="mt-4 pt-3 border-t border-white/20 text-xs font-bold text-white flex items-center gap-1 group-hover:translate-x-1 transition">
              ডিভাইস পরিচালনা ও সিঙ্ক &rarr;
            </div>
          </div>
        </Link>

        <Link href="/dashboard/attendance/leaves" className="block">
          <div className="bg-gradient-to-br from-blue-50/60 to-indigo-50/60 p-5 rounded-2xl border-2 border-blue-400/40 shadow-xs hover:shadow-md hover:border-blue-500 transition group cursor-pointer h-full flex flex-col justify-between ring-1 ring-blue-500/20">
            <div>
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center space-x-3">
                  <div className="bg-blue-600 text-white p-3 rounded-xl group-hover:scale-105 transition shadow-xs">
                    <CalendarDays className="w-6 h-6" />
                  </div>
                  <h2 className="text-base font-bold text-slate-900">ছুটির আবেদন ও অনুমোদন</h2>
                </div>
                <span className="text-[10px] bg-blue-600 text-white font-bold px-2 py-0.5 rounded-full">
                  নতুন
                </span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                শিক্ষক ও শিক্ষার্থীদের ছুটির দরখাস্ত অনুমোদন, সময়সীমা পরিবর্তন, মন্তব্য ও হাজিরা অটো-সিঙ্ক।
              </p>
            </div>
            <div className="mt-4 pt-3 border-t border-blue-200/60 text-xs font-bold text-blue-700 flex items-center gap-1 group-hover:translate-x-1 transition">
              দরখাস্ত অনুমোদন ও সিঙ্ক &rarr;
            </div>
          </div>
        </Link>

        <Link href="/dashboard/attendance/students" className="block">
          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs hover:shadow-md hover:border-blue-300 transition group cursor-pointer h-full flex flex-col justify-between">
            <div>
              <div className="flex items-center space-x-3 mb-3">
                <div className="bg-blue-50 p-3 rounded-xl group-hover:bg-blue-100 transition text-blue-600">
                  <GraduationCap className="w-6 h-6" />
                </div>
                <h2 className="text-base font-bold text-slate-800">শিক্ষার্থী উপস্থিতি (ম্যানুয়াল)</h2>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                জামাত ও শাখা অনুযায়ী শিক্ষার্থীদের দৈনিক উপস্থিতি ও অনুপস্থিতি রোল ডেকে এন্ট্রি করুন।
              </p>
            </div>
            <div className="mt-4 pt-3 border-t border-slate-100 text-xs font-semibold text-blue-600 flex items-center gap-1 group-hover:translate-x-1 transition">
              হাজিরা গ্রহণ করুন &rarr;
            </div>
          </div>
        </Link>

        <Link href="/dashboard/attendance/prayer" className="block">
          <div className="bg-white p-5 rounded-2xl border border-emerald-200 shadow-xs hover:shadow-md hover:border-emerald-400 ring-1 ring-emerald-400/20 transition group cursor-pointer h-full flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center space-x-3">
                  <div className="bg-emerald-50 p-3 rounded-xl group-hover:bg-emerald-100 transition text-emerald-700">
                    <Sparkles className="w-6 h-6" />
                  </div>
                  <h2 className="text-base font-bold text-slate-800">জামাতে নামাজের হাজিরা</h2>
                </div>
                <span className="text-[10px] bg-emerald-600 text-white font-bold px-2 py-0.5 rounded-full">
                  ৫ ওয়াক্ত
                </span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                ফজর, যোহর, আসর, মাগরিব ও এশার জামাতে উপস্থিতি লিপিবদ্ধ, সাপ্তাহিক/মাসিক রিপোর্ট ও অচিহ্নিত ওয়াক্তের সতর্কতা।
              </p>
            </div>
            <div className="mt-4 pt-3 border-t border-slate-100 text-xs font-semibold text-emerald-700 flex items-center gap-1 group-hover:translate-x-1 transition">
              নামাজের হাজিরা ও রিপোর্ট &rarr;
            </div>
          </div>
        </Link>

        <Link href="/dashboard/attendance/teachers" className="block">
          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs hover:shadow-md hover:border-emerald-300 transition group cursor-pointer h-full flex flex-col justify-between">
            <div>
              <div className="flex items-center space-x-3 mb-3">
                <div className="bg-emerald-50 p-3 rounded-xl group-hover:bg-emerald-100 transition text-emerald-600">
                  <Users className="w-6 h-6" />
                </div>
                <h2 className="text-base font-bold text-slate-800">স্টাফ উপস্থিতি (ম্যানুয়াল)</h2>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                শিক্ষক ও কর্মচারীদের আগমন, প্রস্থান ও দৈনিক ছুটির রেকর্ড সংরক্ষণ করুন।
              </p>
            </div>
            <div className="mt-4 pt-3 border-t border-slate-100 text-xs font-semibold text-emerald-600 flex items-center gap-1 group-hover:translate-x-1 transition">
              স্টাফ হাজিরা &rarr;
            </div>
          </div>
        </Link>

        <Link href="/dashboard/attendance/holidays" className="block">
          <div className="bg-white p-5 rounded-2xl border border-amber-200 shadow-xs hover:shadow-md hover:border-amber-400 ring-1 ring-amber-400/20 transition group cursor-pointer h-full flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center space-x-3">
                  <div className="bg-amber-50 p-3 rounded-xl group-hover:bg-amber-100 transition text-amber-600">
                    <CalendarDays className="w-6 h-6" />
                  </div>
                  <h2 className="text-base font-bold text-slate-800">ছুটি ও অবকাশ</h2>
                </div>
                <span className="text-[10px] bg-amber-100 text-amber-800 font-bold px-2 py-0.5 rounded-full">
                  নতুন
                </span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                সাময়িক পরীক্ষার ছুটি, ঈদের ছুটি, রমজান ও বার্ষিক ছুটির নোটিশ ও ক্যালেন্ডার।
              </p>
            </div>
            <div className="mt-4 pt-3 border-t border-slate-100 text-xs font-semibold text-amber-700 flex items-center gap-1 group-hover:translate-x-1 transition">
              ছুটি পরিচালনা করুন &rarr;
            </div>
          </div>
        </Link>

        <Link href="/dashboard/attendance/reports" className="block">
          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs hover:shadow-md hover:border-purple-300 transition group cursor-pointer h-full flex flex-col justify-between">
            <div>
              <div className="flex items-center space-x-3 mb-3">
                <div className="bg-purple-50 p-3 rounded-xl group-hover:bg-purple-100 transition text-purple-600">
                  <FileBarChart className="w-6 h-6" />
                </div>
                <h2 className="text-base font-bold text-slate-800">উপস্থিতি রিপোর্ট ও পার্সেন্টেজ</h2>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                মাসিক ও বার্ষিক উপস্থিতির সারাংশ ও পার্সেন্টেজ রিপোর্ট ডাউনলোড করুন।
              </p>
            </div>
            <div className="mt-4 pt-3 border-t border-slate-100 text-xs font-semibold text-purple-600 flex items-center gap-1 group-hover:translate-x-1 transition">
              রিপোর্ট দেখুন &rarr;
            </div>
          </div>
        </Link>
      </div>
    </div>
  );
}
