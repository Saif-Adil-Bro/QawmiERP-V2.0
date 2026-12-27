import { Suspense } from "react";
import { getGlobalNotifications } from "@/app/actions/notifications";
import { getActivityLogs } from "@/app/actions/activity-logs";
import NotificationsClient from "./NotificationsClient";
import ModuleIntro from "@/components/common/ModuleIntro";
import {
  FilterBarSkeleton,
  ListRowsSkeleton,
  PageHeaderSkeleton,
  StatCardsSkeleton,
} from "@/components/common/PageSkeletons";

export const metadata = {
  title: "বিজ্ঞপ্তি ও অ্যাক্টিভিটি লগ | QawmiERP",
  description: "মাদরাসার সকল গুরুত্বপূর্ণ ইভেন্ট, ছুটির আবেদন, অভিভাবকের অভিযোগ ও গ্লোবাল অ্যাক্টিভিটি হিস্ট্রি লগ ট্র্যাকিং।",
};

export const dynamic = "force-dynamic";

async function NotificationsContentSection() {
  const [notifData, activityData] = await Promise.all([
    getGlobalNotifications(100).catch((err) => {
      console.error("NotificationsPage getGlobalNotifications fallback:", err);
      return null;
    }),
    getActivityLogs({ limit: 150 }).catch((err) => {
      console.error("NotificationsPage getActivityLogs fallback:", err);
      return null;
    }),
  ]);

  return (
    <NotificationsClient
      initialNotifications={notifData?.notifications || []}
      initialStats={
        notifData?.stats || {
          total: 0,
          unread: 0,
          pendingLeaves: 0,
          pendingComplaints: 0,
          pendingAdmissions: 0,
          pendingPayments: 0,
          pendingDonations: 0,
          pendingAlerts: 0,
        }
      }
      initialActivityLogs={activityData?.logs || []}
      initialActivityStats={
        activityData?.stats || {
          totalLogs: 0,
          todayCount: 0,
          weekCount: 0,
          successCount: 0,
          moduleCounts: {},
        }
      }
    />
  );
}

export default function NotificationsPage() {
  return (
    <>
      <ModuleIntro />
      <Suspense
        fallback={
          <div data-route-loading="true" className="space-y-6">
            <PageHeaderSkeleton actions={1} routeLoading={false} />
            <StatCardsSkeleton count={4} routeLoading={false} />
            <FilterBarSkeleton filters={1} hasTabs routeLoading={false} />
            <ListRowsSkeleton rows={6} routeLoading={false} />
          </div>
        }
      >
        <NotificationsContentSection />
      </Suspense>
    </>
  );
}

