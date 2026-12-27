import { RouteSkeletonShell, PageHeaderSkeleton, FilterBarSkeleton, StatCardsSkeleton, FormBlockSkeleton } from "@/components/common/PageSkeletons";

export default function CashbookLoading() {
  return (
    <RouteSkeletonShell maxWidthClass="max-w-6xl mx-auto">
      <PageHeaderSkeleton actions={1} hasBreadcrumb routeLoading={false} />
      <FilterBarSkeleton filters={1} routeLoading={false} />
      <StatCardsSkeleton count={3} routeLoading={false} />
      <FormBlockSkeleton fields={4} sections={1} hasTextarea={false} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
