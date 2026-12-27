import { RouteSkeletonShell, PageHeaderSkeleton, StatCardsSkeleton, CardGridSkeleton } from "@/components/common/PageSkeletons";

export default function LibraryLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={0} hasBreadcrumb routeLoading={false} />
      <StatCardsSkeleton count={4} routeLoading={false} />
      <CardGridSkeleton count={4} columns={4} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
