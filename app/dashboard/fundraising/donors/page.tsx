import { Suspense } from "react";
import { getFundChoices } from "@/app/actions/zakat";
import { getLifeMemberDonors } from "@/app/actions/fundraising";
import { getMadrasaInfo, toPublicMadrasaInfo } from "@/lib/getMadrasaInfo";
import DonorsClient from "./DonorsClient";
import ModuleIntro from "@/components/common/ModuleIntro";
import {
  FilterBarSkeleton,
  PageHeaderSkeleton,
  StatCardsSkeleton,
  TableSkeleton,
} from "@/components/common/PageSkeletons";

export const dynamic = "force-dynamic";

async function DonorsContentSection() {
  const [{ donors, payments }, madrasaInfo, funds] = await Promise.all([
    getLifeMemberDonors(),
    getMadrasaInfo(), getFundChoices(),
  ]);

  return (
    <DonorsClient
      funds={funds}
      initialDonors={donors}
      initialPayments={payments}
      madrasaInfo={toPublicMadrasaInfo(madrasaInfo)}
    />
  );
}

export default function DonorsManagementPage() {
  return (
    <>
      <ModuleIntro />
      <Suspense
        fallback={
          <div data-route-loading="true" className="space-y-6">
            <PageHeaderSkeleton actions={2} routeLoading={false} />
            <StatCardsSkeleton count={4} routeLoading={false} />
            <FilterBarSkeleton filters={2} routeLoading={false} />
            <TableSkeleton rows={6} columns={5} showAvatar routeLoading={false} />
          </div>
        }
      >
        <DonorsContentSection />
      </Suspense>
    </>
  );
}
