import { RouteSkeletonShell, PageHeaderSkeleton, FilterBarSkeleton, ListRowsSkeleton } from "@/components/common/PageSkeletons";

export default function TeacherKitabLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <FilterBarSkeleton filters={2} routeLoading={false} />
      <ListRowsSkeleton rows={6} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
