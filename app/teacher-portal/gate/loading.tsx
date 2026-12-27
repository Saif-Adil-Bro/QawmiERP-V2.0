import { RouteSkeletonShell, PageHeaderSkeleton, FormBlockSkeleton, ListRowsSkeleton } from "@/components/common/PageSkeletons";

export default function TeacherGateLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={0} routeLoading={false} />
      <FormBlockSkeleton fields={4} sections={1} hasTextarea={false} routeLoading={false} />
      <ListRowsSkeleton rows={5} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
