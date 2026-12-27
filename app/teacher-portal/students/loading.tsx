import { RouteSkeletonShell, PageHeaderSkeleton, FilterBarSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function TeacherStudentsLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <FilterBarSkeleton filters={2} routeLoading={false} />
      <TableSkeleton rows={8} columns={5} showAvatar routeLoading={false} />
    </RouteSkeletonShell>
  );
}
