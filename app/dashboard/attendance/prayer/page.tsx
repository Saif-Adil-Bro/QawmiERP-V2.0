import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { getAdminPrayerDashboardData } from "@/app/actions/prayer-attendance";
import PrayerAdminClient from "./PrayerAdminClient";

export const dynamic = "force-dynamic";

export default async function PrayerAttendanceAdminPage({
  searchParams,
}: {
  searchParams: Promise<{ start?: string; end?: string; class_id?: string }>;
}) {
  const params = await searchParams;
  const data = await getAdminPrayerDashboardData({
    startDate: params.start,
    endDate: params.end,
    classId: params.class_id || null,
  });

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center space-x-2 text-sm text-slate-500 mb-1">
          <Link href="/dashboard" className="hover:text-slate-800 transition">
            ড্যাশবোর্ড
          </Link>
          <ChevronRight className="w-3 h-3" />
          <Link href="/dashboard/attendance" className="hover:text-slate-800 transition">
            হাজিরা ও ছুটি
          </Link>
          <ChevronRight className="w-3 h-3" />
          <span className="text-slate-800">জামাতে নামাজের হাজিরা</span>
        </div>
        <h1 className="text-2xl font-bold text-slate-800">
          জামাতে নামাজের হাজিরা (৫ ওয়াক্ত)
        </h1>
        <p className="text-slate-500 text-sm">
          দৈনিক ৫ ওয়াক্ত (ফজর, যোহর, আসর, মাগরিব, এশা) জামাতের হাজিরা গ্রহণ, সাপ্তাহিক/মাসিক রিপোর্ট ও অচিহ্নিত ওয়াক্তের সতর্কতা
        </p>
      </div>

      <PrayerAdminClient
        schemaReady={data.schemaReady}
        today={data.today}
        startDate={data.startDate}
        endDate={data.endDate}
        selectedClassId={params.class_id || ""}
        classes={data.classes}
        students={data.students}
        todayRows={data.todayRows}
        studentStats={data.studentStats}
        classSummary={data.classSummary}
        missingTodayAlerts={data.missingTodayAlerts}
      />
    </div>
  );
}
