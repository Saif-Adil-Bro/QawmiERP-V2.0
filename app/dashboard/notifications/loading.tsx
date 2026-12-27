import { RouteSkeletonShell, PageHeaderSkeleton, StatCardsSkeleton, FilterBarSkeleton, ListRowsSkeleton } from "@/components/common/PageSkeletons";

export default function NotificationsLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <StatCardsSkeleton count={4} routeLoading={false} />
      <FilterBarSkeleton filters={1} hasTabs routeLoading={false} />
      <ListRowsSkeleton rows={6} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
