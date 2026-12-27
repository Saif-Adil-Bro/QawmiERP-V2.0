import { RouteSkeletonShell, PageHeaderSkeleton, RoutineGridSkeleton } from "@/components/common/PageSkeletons";

export default function TeacherRoutineLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <RoutineGridSkeleton routeLoading={false} />
    </RouteSkeletonShell>
  );
}
