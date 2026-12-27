import { Suspense } from "react";
import { getLeatherCollections, getCollectionBoxes } from "@/app/actions/fundraising";
import { getFundChoices } from "@/app/actions/zakat";
import { getMadrasaInfo, toPublicMadrasaInfo } from "@/lib/getMadrasaInfo";
import CollectionsClient from "./CollectionsClient";
import ModuleIntro from "@/components/common/ModuleIntro";
import {
  FilterBarSkeleton,
  PageHeaderSkeleton,
  StatCardsSkeleton,
  TableSkeleton,
} from "@/components/common/PageSkeletons";

export const dynamic = "force-dynamic";

async function CollectionsContentSection() {
  const [leatherBatches, boxesData, funds, madrasaInfo] = await Promise.all([
    getLeatherCollections(),
    getCollectionBoxes(),
    getFundChoices(),
    getMadrasaInfo(),
  ]);

  return (
    <CollectionsClient
      initialLeathers={leatherBatches}
      initialBoxes={boxesData.boxes}
      availableFunds={funds}
      madrasaInfo={toPublicMadrasaInfo(madrasaInfo)}
    />
  );
}

export default function CollectionsManagementPage() {
  return (
    <>
      <ModuleIntro />
      <Suspense
        fallback={
          <div data-route-loading="true" className="space-y-6">
            <PageHeaderSkeleton actions={2} routeLoading={false} />
            <StatCardsSkeleton count={4} routeLoading={false} />
            <FilterBarSkeleton filters={2} hasTabs routeLoading={false} />
            <TableSkeleton rows={6} columns={5} showAvatar={false} routeLoading={false} />
          </div>
        }
      >
        <CollectionsContentSection />
      </Suspense>
    </>
  );
}
