import { RouteSkeletonShell, PageHeaderSkeleton, StatCardsSkeleton, CardGridSkeleton } from "@/components/common/PageSkeletons";

export default function FinanceLoading() {
  return (
    <RouteSkeletonShell maxWidthClass="max-w-6xl mx-auto">
      <PageHeaderSkeleton actions={2} routeLoading={false} />
      <StatCardsSkeleton count={4} routeLoading={false} />
      <CardGridSkeleton count={6} columns={3} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
