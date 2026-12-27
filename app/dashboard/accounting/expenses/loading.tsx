import { RouteSkeletonShell, PageHeaderSkeleton, StatCardsSkeleton, FilterBarSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function ExpensesLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <StatCardsSkeleton count={3} routeLoading={false} />
      <FilterBarSkeleton filters={2} routeLoading={false} />
      <TableSkeleton rows={7} columns={5} showAvatar={false} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
