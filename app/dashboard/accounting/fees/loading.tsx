import { RouteSkeletonShell, PageHeaderSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function AccountingFeesLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <TableSkeleton rows={8} columns={7} showAvatar={false} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
