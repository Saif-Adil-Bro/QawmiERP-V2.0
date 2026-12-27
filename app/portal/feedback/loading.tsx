import { RouteSkeletonShell, PageHeaderSkeleton, FormBlockSkeleton, ListRowsSkeleton } from "@/components/common/PageSkeletons";

export default function PortalFeedbackLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <FormBlockSkeleton fields={4} sections={1} routeLoading={false} />
      <ListRowsSkeleton rows={4} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
