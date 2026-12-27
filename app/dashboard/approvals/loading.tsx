import { RouteSkeletonShell, PageHeaderSkeleton, StatCardsSkeleton, FilterBarSkeleton, ListRowsSkeleton } from "@/components/common/PageSkeletons";

export default function ApprovalsLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <StatCardsSkeleton count={3} routeLoading={false} />
      <FilterBarSkeleton filters={1} hasTabs routeLoading={false} />
      <ListRowsSkeleton rows={5} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
