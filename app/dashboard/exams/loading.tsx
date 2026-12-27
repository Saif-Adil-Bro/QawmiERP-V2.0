import { RouteSkeletonShell, PageHeaderSkeleton, FilterBarSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function ExamsLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={3} routeLoading={false} />
      <FilterBarSkeleton filters={2} routeLoading={false} />
      <TableSkeleton rows={6} columns={5} showAvatar={false} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
