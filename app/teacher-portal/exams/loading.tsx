import { RouteSkeletonShell, PageHeaderSkeleton, FilterBarSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function TeacherExamsLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <FilterBarSkeleton filters={3} routeLoading={false} />
      <TableSkeleton rows={8} columns={5} showAvatar routeLoading={false} />
    </RouteSkeletonShell>
  );
}
