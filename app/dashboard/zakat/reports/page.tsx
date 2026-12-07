import React from "react";
import { getZakatReportStats, getFundChoices, getDonors, getDonations } from "@/app/actions/zakat";
import { getMadrasaInfo, toPublicMadrasaInfo } from "@/lib/getMadrasaInfo";
import ZakatNav from "@/components/zakat/ZakatNav";
import ReportsClient from "./ReportsClient";
import ModuleIntro from "@/components/common/ModuleIntro";

export default async function ZakatReportsPage() {
  const [stats, funds, donors, donations, madrasaInfo] = await Promise.all([
    getZakatReportStats(),
    getFundChoices(true),
    getDonors(),
    getDonations(),
    getMadrasaInfo(),
  ]);

  return (
    <div className="space-y-6">
      <ModuleIntro />
      <ZakatNav totalFundsCount={funds.length} totalDonorsCount={donors.length} />
      <ReportsClient
        stats={stats}
        funds={funds}
        donors={donors}
        donations={donations}
        madrasaInfo={toPublicMadrasaInfo(madrasaInfo)}
      />
    </div>
  );
}
