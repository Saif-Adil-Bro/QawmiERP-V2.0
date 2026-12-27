import { RouteSkeletonShell, PageHeaderSkeleton, FilterBarSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function KitabLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <FilterBarSkeleton filters={3} routeLoading={false} />
      <TableSkeleton rows={7} columns={5} showAvatar routeLoading={false} />
    </RouteSkeletonShell>
  );
}
