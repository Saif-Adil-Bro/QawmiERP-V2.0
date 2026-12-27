import { RouteSkeletonShell, PageHeaderSkeleton, BannerCardSkeleton, StatCardsSkeleton, CardGridSkeleton } from "@/components/common/PageSkeletons";

export default function AccountingLoading() {
  return (
    <RouteSkeletonShell maxWidthClass="max-w-6xl mx-auto">
      <PageHeaderSkeleton actions={2} routeLoading={false} />
      <div className="grid gap-2 sm:grid-cols-4">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="h-12 rounded-xl border border-slate-200/80 bg-white dark:border-slate-800 dark:bg-slate-900 skeleton-shimmer" />
        ))}
      </div>
      <BannerCardSkeleton routeLoading={false} />
      <StatCardsSkeleton count={4} routeLoading={false} />
      <CardGridSkeleton count={6} columns={3} routeLoading={false} />
    </RouteSkeletonShell>
  );
}
