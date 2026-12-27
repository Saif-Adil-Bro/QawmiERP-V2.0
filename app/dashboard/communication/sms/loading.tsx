import { RouteSkeletonShell, PageHeaderSkeleton, FormBlockSkeleton, ListRowsSkeleton } from "@/components/common/PageSkeletons";

export default function SmsLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={2} routeLoading={false} />
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7">
          <FormBlockSkeleton fields={4} sections={1} routeLoading={false} />
        </div>
        <div className="lg:col-span-5">
          <ListRowsSkeleton rows={5} withAvatar={false} routeLoading={false} />
        </div>
      </div>
    </RouteSkeletonShell>
  );
}
