import { RouteSkeletonShell, PageHeaderSkeleton, FilterBarSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function TeachersLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <FilterBarSkeleton filters={2} routeLoading={false} />
      <TableSkeleton rows={7} columns={5} showAvatar routeLoading={false} />
    </RouteSkeletonShell>
  );
}
