import { RouteSkeletonShell, PageHeaderSkeleton, CardGridSkeleton } from "@/components/common/PageSkeletons";

export default function PrintHubLoading() {
  return (
    <RouteSkeletonShell maxWidthClass="max-w-6xl mx-auto">
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <CardGridSkeleton count={6} columns={3} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
