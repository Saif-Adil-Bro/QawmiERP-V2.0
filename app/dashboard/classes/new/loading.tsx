import { RouteSkeletonShell, PageHeaderSkeleton, FormBlockSkeleton } from "@/components/common/PageSkeletons";

export default function NewClassLoading() {
  return (
    <RouteSkeletonShell maxWidthClass="max-w-3xl mx-auto">
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <FormBlockSkeleton fields={4} sections={1} hasTextarea={false} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
