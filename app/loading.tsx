"use client";

export default function RootLoading() {
  return (
    <div
      data-route-loading="true"
      role="status"
      aria-busy="true"
      aria-label="লোড হচ্ছে..."
      className="min-h-[50vh] flex flex-col items-center justify-center space-y-5 p-8 text-center"
    >
      <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs p-6 space-y-3.5 text-left">
        <div className="h-5 w-44 bg-slate-200 dark:bg-slate-800 rounded-md skeleton-shimmer" />
        <div className="h-3.5 w-full bg-slate-100 dark:bg-slate-800/70 rounded skeleton-shimmer" />
        <div className="h-3.5 w-4/5 bg-slate-100 dark:bg-slate-800/70 rounded skeleton-shimmer" />
        <div className="pt-2 grid grid-cols-2 gap-3">
          <div className="h-16 bg-slate-100 dark:bg-slate-800/70 rounded-xl skeleton-shimmer" />
          <div className="h-16 bg-slate-100 dark:bg-slate-800/70 rounded-xl skeleton-shimmer" />
        </div>
      </div>
    </div>
  );
}
