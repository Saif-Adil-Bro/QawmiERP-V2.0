import { RouteSkeletonShell, PageHeaderSkeleton, FilterBarSkeleton, FormBlockSkeleton } from "@/components/common/PageSkeletons";

export default function SettingsLoading() {
  return (
    <RouteSkeletonShell maxWidthClass="max-w-5xl mx-auto">
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <FilterBarSkeleton filters={0} hasTabs routeLoading={false} />
      <FormBlockSkeleton fields={6} sections={2} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
