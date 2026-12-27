import { RouteSkeletonShell, PageHeaderSkeleton, StatCardsSkeleton, CardGridSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function BackupLoading() {
  return (
    <RouteSkeletonShell maxWidthClass="max-w-6xl mx-auto">
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <StatCardsSkeleton count={3} routeLoading={false} />
      <CardGridSkeleton count={2} columns={2} routeLoading={false} />
      <TableSkeleton rows={5} columns={4} showAvatar={false} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
