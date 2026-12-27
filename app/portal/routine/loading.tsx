import { RouteSkeletonShell, PageHeaderSkeleton, RoutineGridSkeleton } from "@/components/common/PageSkeletons";

export default function PortalRoutineLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <RoutineGridSkeleton routeLoading={false} />
    </RouteSkeletonShell>
  );
}
