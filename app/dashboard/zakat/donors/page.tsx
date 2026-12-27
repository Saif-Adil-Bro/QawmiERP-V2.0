import React, { Suspense } from "react";
import { getLifeMemberDonors } from "@/app/actions/fundraising";
import { getFundChoices } from "@/app/actions/zakat";
import { getMadrasaInfo, toPublicMadrasaInfo } from "@/lib/getMadrasaInfo";
import ZakatNav from "@/components/zakat/ZakatNav";
import DonorsClient from "@/app/dashboard/fundraising/donors/DonorsClient";
import {
  FilterBarSkeleton,
  StatCardsSkeleton,
  TableSkeleton,
} from "@/components/common/PageSkeletons";

export const dynamic = "force-dynamic";

async function ZakatDonorsContentSection() {
  const [{ donors, payments }, funds, madrasaInfo] = await Promise.all([
    getLifeMemberDonors(),
    getFundChoices(),
    getMadrasaInfo(),
  ]);

  return (
    <>
      <ZakatNav totalFundsCount={funds.length} totalDonorsCount={donors.length} />
      <DonorsClient
        funds={funds}
        initialDonors={donors}
        initialPayments={payments}
        madrasaInfo={toPublicMadrasaInfo(madrasaInfo)}
      />
    </>
  );
}

export default function DonorsPage() {
  return (
    <div className="space-y-6">
      <Suspense
        fallback={
          <div data-route-loading="true" className="space-y-6">
            <StatCardsSkeleton count={3} routeLoading={false} />
            <FilterBarSkeleton filters={2} routeLoading={false} />
            <TableSkeleton rows={6} columns={5} showAvatar routeLoading={false} />
          </div>
        }
      >
        <ZakatDonorsContentSection />
      </Suspense>
    </div>
  );
}
