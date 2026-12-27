import { RouteSkeletonShell, PageHeaderSkeleton, BannerCardSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function TrialBalanceLoading() {
  return (
    <RouteSkeletonShell maxWidthClass="max-w-6xl mx-auto">
      <PageHeaderSkeleton actions={2} hasBreadcrumb routeLoading={false} />
      <BannerCardSkeleton routeLoading={false} />
      <TableSkeleton rows={8} columns={5} showAvatar={false} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
