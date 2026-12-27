import { RouteSkeletonShell, PageHeaderSkeleton, StatCardsSkeleton, FilterBarSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function FundraisingLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={2} routeLoading={false} />
      <StatCardsSkeleton count={4} routeLoading={false} />
      <FilterBarSkeleton filters={2} hasTabs routeLoading={false} />
      <TableSkeleton rows={6} columns={5} showAvatar={false} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
