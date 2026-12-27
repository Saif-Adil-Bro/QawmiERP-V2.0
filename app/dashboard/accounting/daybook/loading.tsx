import { RouteSkeletonShell, PageHeaderSkeleton, FilterBarSkeleton, StatCardsSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function DaybookLoading() {
  return (
    <RouteSkeletonShell maxWidthClass="max-w-6xl mx-auto">
      <PageHeaderSkeleton actions={1} hasBreadcrumb routeLoading={false} />
      <FilterBarSkeleton filters={4} routeLoading={false} />
      <StatCardsSkeleton count={3} routeLoading={false} />
      <TableSkeleton rows={8} columns={6} showAvatar={false} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
