import { RouteSkeletonShell, PageHeaderSkeleton, CardGridSkeleton } from "@/components/common/PageSkeletons";

export default function BoardingLoading() {
  return (
    <RouteSkeletonShell maxWidthClass="max-w-6xl mx-auto">
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <CardGridSkeleton count={3} columns={3} tall routeLoading={false} />
    </RouteSkeletonShell>
  );
}
