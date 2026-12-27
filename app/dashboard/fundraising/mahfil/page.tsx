import { Suspense } from "react";
import { getMahfils } from "@/app/actions/fundraising";
import MahfilListClient from "./MahfilListClient";
import ModuleIntro from "@/components/common/ModuleIntro";
import { CardGridSkeleton, PageHeaderSkeleton } from "@/components/common/PageSkeletons";

export const dynamic = "force-dynamic";

async function MahfilListSection() {
  const mahfils = await getMahfils();
  return <MahfilListClient initialMahfils={mahfils} />;
}

export default function MahfilManagementPage() {
  return (
    <>
      <ModuleIntro />
      <Suspense
        fallback={
          <div data-route-loading="true" className="space-y-6">
            <PageHeaderSkeleton actions={1} routeLoading={false} />
            <CardGridSkeleton count={6} columns={3} routeLoading={false} />
          </div>
        }
      >
        <MahfilListSection />
      </Suspense>
    </>
  );
}
