import { RouteSkeletonShell, PageHeaderSkeleton, TableSkeleton } from "@/components/common/PageSkeletons";

export default function SubjectsLoading() {
  return (
    <RouteSkeletonShell maxWidthClass="max-w-6xl mx-auto">
      <PageHeaderSkeleton actions={2} hasBadge routeLoading={false} />
      <TableSkeleton rows={7} columns={4} showAvatar={false} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
