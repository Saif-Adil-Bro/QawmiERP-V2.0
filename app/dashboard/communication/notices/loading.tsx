import { RouteSkeletonShell, PageHeaderSkeleton, FormBlockSkeleton, ListRowsSkeleton } from "@/components/common/PageSkeletons";

export default function NoticesLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-1">
          <FormBlockSkeleton fields={3} sections={1} routeLoading={false} />
        </div>
        <div className="lg:col-span-2">
          <ListRowsSkeleton rows={5} routeLoading={false} />
        </div>
      </div>
    </RouteSkeletonShell>
  );
}
