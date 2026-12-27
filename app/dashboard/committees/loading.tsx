import { RouteSkeletonShell, PageHeaderSkeleton, StatCardsSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function CommitteesLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <StatCardsSkeleton count={3} routeLoading={false} />
      <TableSkeleton rows={6} columns={5} showAvatar routeLoading={false} />
    </RouteSkeletonShell>
  );
}
