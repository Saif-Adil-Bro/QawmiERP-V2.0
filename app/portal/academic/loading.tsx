import { RouteSkeletonShell, PageHeaderSkeleton, FilterBarSkeleton, StatCardsSkeleton, ListRowsSkeleton } from "@/components/common/PageSkeletons";

export default function PortalAcademicLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <FilterBarSkeleton filters={0} hasTabs routeLoading={false} />
      <StatCardsSkeleton count={3} routeLoading={false} />
      <ListRowsSkeleton rows={5} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
