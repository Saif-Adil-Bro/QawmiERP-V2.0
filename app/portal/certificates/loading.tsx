import { RouteSkeletonShell, PageHeaderSkeleton, CardGridSkeleton } from "@/components/common/PageSkeletons";

export default function PortalCertificatesLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <CardGridSkeleton count={4} columns={2} tall routeLoading={false} />
    </RouteSkeletonShell>
  );
}
