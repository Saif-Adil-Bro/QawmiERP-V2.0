import { RouteSkeletonShell, PageHeaderSkeleton, FilterBarSkeleton, RoutineGridSkeleton } from "@/components/common/PageSkeletons";

export default function RoutineLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <FilterBarSkeleton filters={2} routeLoading={false} />
      <RoutineGridSkeleton routeLoading={false} />
    </RouteSkeletonShell>
  );
}
