import { RouteSkeletonShell, PageHeaderSkeleton, FilterBarSkeleton, CardGridSkeleton } from "@/components/common/PageSkeletons";

export default function AcademicLoading() {
  return (
    <RouteSkeletonShell maxWidthClass="max-w-7xl mx-auto">
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <FilterBarSkeleton filters={2} routeLoading={false} />
      <CardGridSkeleton count={6} columns={3} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
