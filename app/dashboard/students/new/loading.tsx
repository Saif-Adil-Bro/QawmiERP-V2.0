import { RouteSkeletonShell, PageHeaderSkeleton, FormBlockSkeleton } from "@/components/common/PageSkeletons";

export default function NewStudentLoading() {
  return (
    <RouteSkeletonShell maxWidthClass="max-w-5xl mx-auto">
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <FormBlockSkeleton fields={6} sections={2} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
