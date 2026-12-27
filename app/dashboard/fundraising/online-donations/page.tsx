import { Suspense } from "react";
import { getOnlineDonations, getOnlineDonationSettings } from "@/app/actions/fundraising";
import { getMadrasaInfo, toPublicMadrasaInfo } from "@/lib/getMadrasaInfo";
import { getFundChoices } from "@/app/actions/zakat";
import OnlineDonationsClient from "./OnlineDonationsClient";
import ModuleIntro from "@/components/common/ModuleIntro";
import {
  FilterBarSkeleton,
  PageHeaderSkeleton,
  StatCardsSkeleton,
  TableSkeleton,
} from "@/components/common/PageSkeletons";

export const dynamic = "force-dynamic";

async function OnlineDonationsContentSection() {
  // ⛔ গেটওয়ে কনফিগ ক্লায়েন্টে ব্যবহৃত হয় না — পূর্ণ কনফিগ (store_passwd/app_secret)
  // prop হিসেবে পাঠানো মানে সেটি browser-এ সিরিয়ালাইজ হয়ে ফাঁস হওয়া। বাদ দেওয়া হলো।
  const [donations, donationSettings, madrasaInfo, funds] = await Promise.all([
    getOnlineDonations(),
    getOnlineDonationSettings(),
    getMadrasaInfo(),
    getFundChoices(),
  ]);

  return (
    <OnlineDonationsClient
      initialDonations={donations}
      initialSettings={donationSettings}
      madrasaInfo={toPublicMadrasaInfo(madrasaInfo)}
      funds={funds}
    />
  );
}

export default function OnlineDonationsPage() {
  return (
    <>
      <ModuleIntro />
      <Suspense
        fallback={
          <div data-route-loading="true" className="space-y-6">
            <PageHeaderSkeleton actions={1} routeLoading={false} />
            <StatCardsSkeleton count={4} routeLoading={false} />
            <FilterBarSkeleton filters={2} routeLoading={false} />
            <TableSkeleton rows={6} columns={5} showAvatar={false} routeLoading={false} />
          </div>
        }
      >
        <OnlineDonationsContentSection />
      </Suspense>
    </>
  );
}

