import { RouteSkeletonShell, PageHeaderSkeleton, StatCardsSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function TeacherSyllabusLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <StatCardsSkeleton count={3} routeLoading={false} />
      <TableSkeleton rows={6} columns={4} showAvatar={false} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
