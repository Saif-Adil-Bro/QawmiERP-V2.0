import { RouteSkeletonShell, PageHeaderSkeleton, StatCardsSkeleton, FilterBarSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function StudentsLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={2} routeLoading={false} />
      <StatCardsSkeleton count={4} routeLoading={false} />
      <FilterBarSkeleton filters={3} routeLoading={false} />
      <TableSkeleton rows={8} columns={6} showAvatar routeLoading={false} />
    </RouteSkeletonShell>
  );
}
