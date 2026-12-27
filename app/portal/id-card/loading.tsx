import { RouteSkeletonShell, PageHeaderSkeleton } from "@/components/common/PageSkeletons";

export default function PortalIdCardLoading() {
  return (
    <RouteSkeletonShell>
      <PageHeaderSkeleton actions={1} routeLoading={false} />
      <div className="mx-auto max-w-md rounded-3xl border border-slate-200/80 bg-white p-6 space-y-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="h-14 w-full rounded-2xl bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
        <div className="mx-auto h-28 w-28 rounded-2xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
        <div className="space-y-2 text-center">
          <div className="mx-auto h-5 w-44 rounded bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
          <div className="mx-auto h-3.5 w-32 rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="h-10 rounded-xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
          <div className="h-10 rounded-xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
        </div>
      </div>
    </RouteSkeletonShell>
  );
}
