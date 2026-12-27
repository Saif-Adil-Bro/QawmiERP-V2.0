import { RouteSkeletonShell, PageHeaderSkeleton, CardGridSkeleton, FormBlockSkeleton } from "@/components/common/PageSkeletons";

export default function ShopPosLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={2} routeLoading={false} />
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8">
          <CardGridSkeleton count={6} columns={3} routeLoading={false} />
        </div>
        <div className="lg:col-span-4">
          <FormBlockSkeleton fields={4} sections={1} hasTextarea={false} routeLoading={false} />
        </div>
      </div>
    </RouteSkeletonShell>
  );
}
