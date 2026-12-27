import { RouteSkeletonShell, PageHeaderSkeleton, StatCardsSkeleton, FilterBarSkeleton, CardGridSkeleton } from "@/components/common/PageSkeletons";

export default function IdCardsLoading() {
  return (
    <RouteSkeletonShell maxWidthClass="max-w-7xl mx-auto">
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <StatCardsSkeleton count={4} routeLoading={false} />
      <FilterBarSkeleton filters={3} routeLoading={false} />
      <CardGridSkeleton count={6} columns={3} tall routeLoading={false} />
    </RouteSkeletonShell>
  );
}
