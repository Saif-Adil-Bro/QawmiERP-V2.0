import { RouteSkeletonShell, PageHeaderSkeleton, FilterBarSkeleton, ListRowsSkeleton } from "@/components/common/PageSkeletons";

export default function TeacherAssignmentsLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <FilterBarSkeleton filters={2} routeLoading={false} />
      <ListRowsSkeleton rows={5} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
