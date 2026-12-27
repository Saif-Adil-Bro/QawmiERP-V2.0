import { RouteSkeletonShell, PageHeaderSkeleton, CardGridSkeleton } from "@/components/common/PageSkeletons";

export default function ClassesLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <CardGridSkeleton count={6} columns={3} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
