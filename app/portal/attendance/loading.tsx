import { RouteSkeletonShell, PageHeaderSkeleton, StatCardsSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function PortalAttendanceLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <StatCardsSkeleton count={4} routeLoading={false} />
      <TableSkeleton rows={7} columns={4} showAvatar={false} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
