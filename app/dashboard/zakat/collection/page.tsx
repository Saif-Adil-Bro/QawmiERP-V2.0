import React from "react";
import { getDonations, getDonors, getFundChoices } from "@/app/actions/zakat";
import { getMadrasaInfo, toPublicMadrasaInfo } from "@/lib/getMadrasaInfo";
import ZakatNav from "@/components/zakat/ZakatNav";
import CollectionClient from "./CollectionClient";
import ModuleIntro from "@/components/common/ModuleIntro";

export default async function ZakatCollectionPage({
  searchParams,
}: {
  searchParams?: Promise<{ donor_id?: string; fund?: string; amount?: string }>;
}) {
  const resolvedParams = searchParams ? await searchParams : {};
  const [donations, donors, funds, madrasaInfo] = await Promise.all([
    getDonations(),
    getDonors(),
    getFundChoices(true),
    getMadrasaInfo(),
  ]);

  return (
    <div className="space-y-6">
      <ModuleIntro />
      <ZakatNav totalFundsCount={funds.length} totalDonorsCount={donors.length} />
      <CollectionClient
        initialDonations={donations}
        donors={donors}
        funds={funds}
        madrasaInfo={toPublicMadrasaInfo(madrasaInfo)}
        preselectedDonorId={resolvedParams.donor_id}
        preselectedFundName={resolvedParams.fund}
        preselectedAmount={resolvedParams.amount}
      />
    </div>
  );
}
