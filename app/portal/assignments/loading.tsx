import { RouteSkeletonShell, PageHeaderSkeleton, ListRowsSkeleton } from "@/components/common/PageSkeletons";

export default function PortalAssignmentsLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <ListRowsSkeleton rows={5} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
