import { RouteSkeletonShell, PageHeaderSkeleton, FilterBarSkeleton, StatCardsSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function PortalExamsLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <FilterBarSkeleton filters={1} routeLoading={false} />
      <StatCardsSkeleton count={3} routeLoading={false} />
      <TableSkeleton rows={6} columns={5} showAvatar={false} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
