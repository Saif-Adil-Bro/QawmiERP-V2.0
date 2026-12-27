import { RouteSkeletonShell, PageHeaderSkeleton, FormBlockSkeleton } from "@/components/common/PageSkeletons";

export default function NewExpenseLoading() {
  return (
    <RouteSkeletonShell maxWidthClass="max-w-4xl mx-auto">
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <FormBlockSkeleton fields={6} sections={1} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
