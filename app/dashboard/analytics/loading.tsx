import { RouteSkeletonShell, PageHeaderSkeleton, StatCardsSkeleton, ChartAndListSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function AnalyticsLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <StatCardsSkeleton count={4} routeLoading={false} />
      <ChartAndListSkeleton routeLoading={false} />
      <TableSkeleton rows={5} columns={5} showAvatar={false} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
