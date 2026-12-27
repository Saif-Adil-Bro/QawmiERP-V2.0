import { RouteSkeletonShell, PageHeaderSkeleton, ListRowsSkeleton } from "@/components/common/PageSkeletons";

export default function PortalHolidaysLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <ListRowsSkeleton rows={6} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
