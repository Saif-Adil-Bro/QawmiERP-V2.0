import { RouteSkeletonShell } from "@/components/common/PageSkeletons";

export default function ModuleBlockedLoading() {
  return (
    <RouteSkeletonShell className="flex min-h-[45vh] items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200/80 bg-white p-6 space-y-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto h-12 w-12 rounded-2xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
        <div className="mx-auto h-5 w-48 rounded bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
        <div className="h-3.5 w-full rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
        <div className="mx-auto h-9 w-36 rounded-xl bg-slate-200/90 dark:bg-slate-700 skeleton-shimmer" />
      </div>
    </RouteSkeletonShell>
  );
}
