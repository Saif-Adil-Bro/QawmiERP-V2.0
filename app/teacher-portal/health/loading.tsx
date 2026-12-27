import { RouteSkeletonShell, PageHeaderSkeleton, StatCardsSkeleton, ListRowsSkeleton } from "@/components/common/PageSkeletons";

export default function TeacherHealthLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <StatCardsSkeleton count={3} routeLoading={false} />
      <ListRowsSkeleton rows={5} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
