import { RouteSkeletonShell, PageHeaderSkeleton, StatCardsSkeleton, ListRowsSkeleton, FormBlockSkeleton } from "@/components/common/PageSkeletons";

export default function IftaLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <StatCardsSkeleton count={3} routeLoading={false} />
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5">
          <ListRowsSkeleton rows={5} withAvatar={false} routeLoading={false} />
        </div>
        <div className="lg:col-span-7">
          <FormBlockSkeleton fields={4} sections={1} routeLoading={false} />
        </div>
      </div>
    </RouteSkeletonShell>
  );
}
