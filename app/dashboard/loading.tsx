"use client";

export default function DashboardLoading() {
  return (
    <div data-route-loading="true" role="status" aria-busy="true" aria-label="লোড হচ্ছে..." className="space-y-6 p-2">
      {/* Top Header Skeleton */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-2">
          <div className="h-7 w-48 bg-slate-200 dark:bg-slate-800 rounded-lg skeleton-shimmer" />
          <div className="h-4 w-72 max-w-full bg-slate-100 dark:bg-slate-800/70 rounded-md skeleton-shimmer" />
        </div>
        <div className="h-9 w-32 bg-slate-200 dark:bg-slate-800 rounded-xl skeleton-shimmer" />
      </div>

      {/* Metrics Cards Skeleton */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map((i) => (
          <div
            key={i}
            className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-2xs space-y-3"
          >
            <div className="flex items-center justify-between">
              <div className="h-4 w-20 bg-slate-100 dark:bg-slate-800 rounded skeleton-shimmer" />
              <div className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
            </div>
            <div className="h-8 w-28 bg-slate-200 dark:bg-slate-800 rounded-lg skeleton-shimmer" />
            <div className="h-3 w-36 max-w-full bg-slate-100 dark:bg-slate-800/70 rounded skeleton-shimmer" />
          </div>
        ))}
      </div>

      {/* Main Table / Content Skeleton */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-2xs p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-4">
          <div className="h-5 w-36 bg-slate-200 dark:bg-slate-800 rounded skeleton-shimmer" />
          <div className="h-8 w-24 bg-slate-100 dark:bg-slate-800 rounded-lg skeleton-shimmer" />
        </div>
        <div className="space-y-3">
          {[1, 2, 3, 4, 5].map((i) => (
            <div
              key={i}
              className="flex items-center justify-between py-2 border-b border-slate-100 dark:border-slate-800/70 last:border-0"
            >
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
                <div className="space-y-1.5">
                  <div className="h-4 w-32 bg-slate-200 dark:bg-slate-800 rounded skeleton-shimmer" />
                  <div className="h-3 w-20 bg-slate-100 dark:bg-slate-800/70 rounded skeleton-shimmer" />
                </div>
              </div>
              <div className="hidden sm:block h-4 w-16 bg-slate-100 dark:bg-slate-800 rounded skeleton-shimmer" />
              <div className="h-6 w-20 bg-slate-100 dark:bg-slate-800 rounded-full skeleton-shimmer" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
