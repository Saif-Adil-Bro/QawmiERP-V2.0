import { RouteSkeletonShell, PageHeaderSkeleton, StatCardsSkeleton, CardGridSkeleton, ChartAndListSkeleton } from "@/components/common/PageSkeletons";

export default function ZakatLoading() {
  return (
    <RouteSkeletonShell>
      <div className="flex flex-wrap items-center gap-2">
        {[1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="h-9 w-28 rounded-xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
        ))}
      </div>
      <PageHeaderSkeleton actions={2} hasBadge routeLoading={false} />
      <StatCardsSkeleton count={4} routeLoading={false} />
      <CardGridSkeleton count={4} columns={4} routeLoading={false} />
      <ChartAndListSkeleton routeLoading={false} />
    </RouteSkeletonShell>
  );
}
