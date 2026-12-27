import { RouteSkeletonShell, PageHeaderSkeleton, FilterBarSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function GeneralLedgerLoading() {
  return (
    <RouteSkeletonShell maxWidthClass="max-w-6xl mx-auto">
      <PageHeaderSkeleton actions={2} hasBreadcrumb routeLoading={false} />
      <FilterBarSkeleton filters={2} routeLoading={false} />
      <TableSkeleton rows={8} columns={6} showAvatar={false} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
