"use client";

export default function PortalLoading() {
  return (
    <div data-route-loading="true" role="status" aria-busy="true" aria-label="লোড হচ্ছে..." className="space-y-6 p-2">
      <div className="flex items-center justify-between gap-3">
        <div className="space-y-2">
          <div className="h-6 w-44 bg-slate-200 dark:bg-slate-800 rounded-lg skeleton-shimmer" />
          <div className="h-3.5 w-64 max-w-full bg-slate-100 dark:bg-slate-800/70 rounded skeleton-shimmer" />
        </div>
        <div className="h-9 w-28 bg-slate-200 dark:bg-slate-800 rounded-xl skeleton-shimmer" />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {[1, 2, 3].map((i) => (
          <div
            key={i}
            className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-2xs space-y-3"
          >
            <div className="h-4 w-24 bg-slate-100 dark:bg-slate-800 rounded skeleton-shimmer" />
            <div className="h-7 w-24 bg-slate-200 dark:bg-slate-800 rounded-lg skeleton-shimmer" />
            <div className="h-3 w-32 bg-slate-100 dark:bg-slate-800/70 rounded skeleton-shimmer" />
          </div>
        ))}
      </div>

      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-2xs p-6 space-y-4">
        <div className="h-5 w-36 bg-slate-200 dark:bg-slate-800 rounded skeleton-shimmer" />
        <div className="space-y-3">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-12 bg-slate-100 dark:bg-slate-800/70 rounded-xl border border-slate-100 dark:border-slate-800 skeleton-shimmer"
            />
          ))}
        </div>
      </div>
    </div>
  );
}
