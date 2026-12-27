import type { ReactNode } from "react";

interface BaseSkeletonProps {
  className?: string;
  /** Sets `data-route-loading="true"` so TopProgressBar stays synchronized until real content mounts. Defaults to true. */
  routeLoading?: boolean;
}

function loadingAttrs(routeLoading = true) {
  return routeLoading
    ? ({ "data-route-loading": "true" } as const)
    : ({} as const);
}

/**
 * Outer wrapper for route `loading.tsx` skeletons.
 * Always carries `data-route-loading="true"` so TopProgressBar stays synchronized.
 */
export function RouteSkeletonShell({
  children,
  className = "space-y-6 p-2",
  maxWidthClass = "",
  routeLoading = true,
}: BaseSkeletonProps & {
  children: ReactNode;
  maxWidthClass?: string;
}) {
  return (
    <div
      {...loadingAttrs(routeLoading)}
      role="status"
      aria-busy="true"
      aria-label="লোড হচ্ছে..."
      className={`${className} ${maxWidthClass}`.trim()}
    >
      {children}
    </div>
  );
}

/**
 * Page header division skeleton (optional breadcrumb, title + subtitle, right-side action buttons).
 */
export function PageHeaderSkeleton({
  actions = 1,
  hasBreadcrumb = false,
  hasBadge = false,
  className = "",
  routeLoading = true,
}: BaseSkeletonProps & {
  actions?: number;
  hasBreadcrumb?: boolean;
  hasBadge?: boolean;
}) {
  return (
    <div
      {...loadingAttrs(routeLoading)}
      className={`flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between ${className}`.trim()}
    >
      <div className="space-y-2">
        {hasBreadcrumb && (
          <div className="h-3 w-36 rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
        )}
        <div className="flex items-center gap-2.5">
          <div className="h-7 w-52 sm:w-64 rounded-lg bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
          {hasBadge && (
            <div className="h-5 w-16 rounded-full bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
          )}
        </div>
        <div className="h-3.5 w-72 max-w-full rounded-md bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
      </div>

      {actions > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {Array.from({ length: actions }).map((_, idx) => (
            <div
              key={idx}
              className={`h-9 rounded-xl skeleton-shimmer ${
                idx === actions - 1
                  ? "w-32 bg-slate-200/90 dark:bg-slate-700"
                  : "w-24 bg-slate-100 dark:bg-slate-800"
              }`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * KPI / metric stat card row division skeleton.
 */
export function StatCardsSkeleton({
  count = 4,
  columnsClass,
  className = "",
  routeLoading = true,
}: BaseSkeletonProps & {
  count?: number;
  columnsClass?: string;
}) {
  const gridCols =
    columnsClass ||
    (count === 2
      ? "grid-cols-1 sm:grid-cols-2"
      : count === 3
        ? "grid-cols-1 sm:grid-cols-3"
        : "grid-cols-2 lg:grid-cols-4");

  return (
    <div
      {...loadingAttrs(routeLoading)}
      className={`grid ${gridCols} gap-4 ${className}`.trim()}
    >
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-3 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="h-3.5 w-24 rounded bg-slate-100 dark:bg-slate-800/80 skeleton-shimmer" />
            <div className="h-8 w-8 rounded-xl bg-slate-100 dark:bg-slate-800/80 skeleton-shimmer shrink-0" />
          </div>
          <div className="h-7 w-28 rounded-lg bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
          <div className="h-3 w-36 max-w-full rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
        </div>
      ))}
    </div>
  );
}

/**
 * Search + filter bar / tabs division skeleton.
 */
export function FilterBarSkeleton({
  filters = 3,
  hasTabs = false,
  className = "",
  routeLoading = true,
}: BaseSkeletonProps & {
  filters?: number;
  hasTabs?: boolean;
}) {
  return (
    <div {...loadingAttrs(routeLoading)} className={`space-y-3 ${className}`.trim()}>
      {hasTabs && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200/80 pb-2.5 dark:border-slate-800">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className={`h-8 rounded-xl skeleton-shimmer ${
                i === 0
                  ? "w-28 bg-slate-200/90 dark:bg-slate-700"
                  : "w-24 bg-slate-100 dark:bg-slate-800"
              }`}
            />
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-2xs dark:border-slate-800 dark:bg-slate-900">
        <div className="h-9 min-w-[200px] flex-1 rounded-xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
        {Array.from({ length: filters }).map((_, idx) => (
          <div
            key={idx}
            className="h-9 w-32 rounded-xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer"
          />
        ))}
      </div>
    </div>
  );
}

/**
 * Table division skeleton (optional toolbar + column headers + rows).
 */
export function TableSkeleton({
  rows = 6,
  columns = 5,
  showAvatar = true,
  showToolbar = false,
  className = "",
  routeLoading = true,
}: BaseSkeletonProps & {
  rows?: number;
  columns?: number;
  showAvatar?: boolean;
  showToolbar?: boolean;
}) {
  const safeCols = Math.max(2, Math.min(8, columns));
  const extraCols = Math.max(1, safeCols - 2);

  return (
    <div
      {...loadingAttrs(routeLoading)}
      className={`overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-2xs dark:border-slate-800 dark:bg-slate-900 ${className}`.trim()}
    >
      {showToolbar && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800">
          <div className="h-5 w-40 rounded-md bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
          <div className="flex items-center gap-2">
            <div className="h-8 w-44 rounded-lg bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
            <div className="h-8 w-24 rounded-lg bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
          </div>
        </div>
      )}

      {/* Table column header bar */}
      <div className="flex items-center justify-between gap-4 border-b border-slate-200/80 bg-slate-50/80 px-5 py-3 dark:border-slate-800 dark:bg-slate-800/50">
        <div className="h-3.5 w-32 rounded bg-slate-200/90 dark:bg-slate-700 skeleton-shimmer" />
        <div className="hidden sm:flex items-center gap-6">
          {Array.from({ length: extraCols }).map((_, idx) => (
            <div
              key={idx}
              className="h-3.5 w-20 rounded bg-slate-200/80 dark:bg-slate-700 skeleton-shimmer"
            />
          ))}
        </div>
        <div className="h-3.5 w-16 rounded bg-slate-200/80 dark:bg-slate-700 skeleton-shimmer" />
      </div>

      {/* Rows */}
      <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
        {Array.from({ length: rows }).map((_, rowIdx) => (
          <div
            key={rowIdx}
            className="flex items-center justify-between gap-4 px-5 py-3.5"
          >
            <div className="flex min-w-0 items-center gap-3">
              {showAvatar && (
                <div className="h-9 w-9 shrink-0 rounded-full bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
              )}
              <div className="space-y-1.5">
                <div className="h-4 w-36 sm:w-44 rounded bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
                <div className="h-3 w-24 rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
              </div>
            </div>

            <div className="hidden sm:flex items-center gap-6">
              {Array.from({ length: extraCols }).map((_, colIdx) => (
                <div
                  key={colIdx}
                  className="h-3.5 w-20 rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer"
                />
              ))}
            </div>

            <div className="h-6 w-20 shrink-0 rounded-full bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Stacked list rows skeleton (notices, notifications, approvals, feed cards).
 */
export function ListRowsSkeleton({
  rows = 5,
  withAvatar = true,
  withBadge = true,
  className = "",
  routeLoading = true,
}: BaseSkeletonProps & {
  rows?: number;
  withAvatar?: boolean;
  withBadge?: boolean;
}) {
  return (
    <div {...loadingAttrs(routeLoading)} className={`space-y-3 ${className}`.trim()}>
      {Array.from({ length: rows }).map((_, idx) => (
        <div
          key={idx}
          className="flex items-start justify-between gap-4 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-2xs dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex min-w-0 flex-1 items-start gap-3">
            {withAvatar && (
              <div className="mt-0.5 h-10 w-10 shrink-0 rounded-xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
            )}
            <div className="min-w-0 flex-1 space-y-2">
              <div className="h-4 w-48 max-w-full rounded bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
              <div className="h-3 w-full max-w-lg rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
              <div className="h-3 w-2/3 max-w-sm rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
            </div>
          </div>
          {withBadge && (
            <div className="h-6 w-16 shrink-0 rounded-full bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Card grid skeleton (hub modules, classes, ID cards, certificates, print hub).
 */
export function CardGridSkeleton({
  count = 6,
  columns = 3,
  tall = false,
  className = "",
  routeLoading = true,
}: BaseSkeletonProps & {
  count?: number;
  columns?: 2 | 3 | 4;
  tall?: boolean;
}) {
  const colsClass =
    columns === 2
      ? "grid-cols-1 md:grid-cols-2"
      : columns === 4
        ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4"
        : "grid-cols-1 md:grid-cols-2 lg:grid-cols-3";

  return (
    <div
      {...loadingAttrs(routeLoading)}
      className={`grid ${colsClass} gap-5 ${className}`.trim()}
    >
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <div className="h-11 w-11 shrink-0 rounded-2xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="h-4 w-36 max-w-full rounded bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
                <div className="h-3 w-24 rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
              </div>
            </div>
            <div className="space-y-2 pt-1">
              <div className="h-3 w-full rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
              <div className="h-3 w-4/5 rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
              {tall && (
                <div className="h-20 w-full rounded-xl bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer mt-2" />
              )}
            </div>
          </div>
          <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 dark:border-slate-800">
            <div className="h-3.5 w-24 rounded bg-slate-200/80 dark:bg-slate-800 skeleton-shimmer" />
            <div className="h-4 w-4 rounded bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Form block skeleton (create/edit pages, settings panels, fee/expense entry forms).
 */
export function FormBlockSkeleton({
  fields = 6,
  sections = 1,
  hasTextarea = true,
  className = "",
  routeLoading = true,
}: BaseSkeletonProps & {
  fields?: number;
  sections?: number;
  hasTextarea?: boolean;
}) {
  return (
    <div {...loadingAttrs(routeLoading)} className={`space-y-5 ${className}`.trim()}>
      {Array.from({ length: sections }).map((_, secIdx) => (
        <div
          key={secIdx}
          className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs space-y-5 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="space-y-1.5 border-b border-slate-100 pb-3 dark:border-slate-800">
            <div className="h-5 w-44 rounded bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
            <div className="h-3 w-64 max-w-full rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {Array.from({ length: fields }).map((_, fIdx) => (
              <div key={fIdx} className="space-y-2">
                <div className="h-3.5 w-28 rounded bg-slate-100 dark:bg-slate-800/80 skeleton-shimmer" />
                <div className="h-10 w-full rounded-xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
              </div>
            ))}
          </div>

          {hasTextarea && secIdx === sections - 1 && (
            <div className="space-y-2">
              <div className="h-3.5 w-24 rounded bg-slate-100 dark:bg-slate-800/80 skeleton-shimmer" />
              <div className="h-24 w-full rounded-xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
            </div>
          )}

          {secIdx === sections - 1 && (
            <div className="flex justify-end gap-3 border-t border-slate-100 pt-4 dark:border-slate-800">
              <div className="h-10 w-24 rounded-xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
              <div className="h-10 w-36 rounded-xl bg-slate-200/90 dark:bg-slate-700 skeleton-shimmer" />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Split-pane Messenger / chat / workspace skeleton (left list + right thread & composer).
 */
export function SplitPaneSkeleton({
  fullHeight = false,
  className = "",
  routeLoading = true,
}: BaseSkeletonProps & {
  fullHeight?: boolean;
}) {
  return (
    <div
      {...loadingAttrs(routeLoading)}
      role="status"
      aria-busy="true"
      aria-label="লোড হচ্ছে..."
      className={`flex w-full overflow-hidden bg-white dark:bg-slate-950 ${
        fullHeight
          ? "h-[calc(100dvh-4rem)]"
          : "h-[calc(100dvh-5rem)] rounded-2xl border border-slate-200/80 shadow-2xs dark:border-slate-800"
      } ${className}`.trim()}
    >
      {/* Left pane: header + search + conversation list */}
      <div className="flex w-full flex-col border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:w-[340px] lg:shrink-0 lg:border-r xl:w-[380px]">
        <div className="space-y-3 border-b border-slate-200/80 p-3.5 dark:border-slate-800">
          <div className="flex items-center justify-between">
            <div className="h-6 w-32 rounded-lg bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
            <div className="flex items-center gap-1.5">
              <div className="h-8 w-8 rounded-full bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
              <div className="h-8 w-16 rounded-full bg-slate-200/90 dark:bg-slate-700 skeleton-shimmer" />
            </div>
          </div>
          <div className="h-9 w-full rounded-full bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
        </div>
        <div className="flex-1 space-y-1 p-2">
          {Array.from({ length: 7 }).map((_, idx) => (
            <div key={idx} className="flex items-center gap-3 rounded-xl px-3 py-2.5">
              <div className="h-11 w-11 shrink-0 rounded-full bg-slate-200/80 dark:bg-slate-800 skeleton-shimmer" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="h-3.5 w-28 rounded bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
                  <div className="h-2.5 w-10 rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
                </div>
                <div className="h-3 w-44 max-w-full rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Right pane: thread header + message bubbles + composer */}
      <div className="hidden flex-1 flex-col bg-slate-50/70 dark:bg-slate-950 lg:flex">
        <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-full bg-slate-200/80 dark:bg-slate-800 skeleton-shimmer" />
            <div className="space-y-1.5">
              <div className="h-4 w-36 rounded bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
              <div className="h-3 w-48 rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
            </div>
          </div>
          <div className="h-8 w-8 rounded-full bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
        </div>

        <div className="flex-1 space-y-4 p-5">
          <div className="mx-auto h-5 w-16 rounded-full bg-slate-200/80 dark:bg-slate-800 skeleton-shimmer" />
          <div className="flex justify-start">
            <div className="h-12 w-60 rounded-2xl bg-slate-200/80 dark:bg-slate-800 skeleton-shimmer" />
          </div>
          <div className="flex justify-end">
            <div className="h-11 w-52 rounded-2xl bg-emerald-200/60 dark:bg-emerald-900/40 skeleton-shimmer" />
          </div>
          <div className="flex justify-start">
            <div className="h-14 w-72 rounded-2xl bg-slate-200/80 dark:bg-slate-800 skeleton-shimmer" />
          </div>
          <div className="flex justify-end">
            <div className="h-10 w-44 rounded-2xl bg-emerald-200/60 dark:bg-emerald-900/40 skeleton-shimmer" />
          </div>
        </div>

        <div className="flex items-center gap-2 border-t border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
          <div className="h-10 flex-1 rounded-2xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
          <div className="h-10 w-20 rounded-full bg-slate-200/90 dark:bg-slate-700 skeleton-shimmer" />
        </div>
      </div>
    </div>
  );
}

/**
 * 2-column analytics / chart + breakdown side panel skeleton.
 */
export function ChartAndListSkeleton({
  className = "",
  routeLoading = true,
}: BaseSkeletonProps) {
  return (
    <div
      {...loadingAttrs(routeLoading)}
      className={`grid grid-cols-1 lg:grid-cols-12 gap-6 ${className}`.trim()}
    >
      <div className="lg:col-span-7 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between">
          <div className="h-5 w-44 rounded bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
          <div className="h-7 w-24 rounded-lg bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
        </div>
        <div className="h-60 w-full rounded-xl bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
      </div>

      <div className="lg:col-span-5 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-3.5 dark:border-slate-800 dark:bg-slate-900">
        <div className="h-5 w-40 rounded bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
        {Array.from({ length: 5 }).map((_, idx) => (
          <div
            key={idx}
            className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 p-3 dark:border-slate-800"
          >
            <div className="space-y-1.5">
              <div className="h-3.5 w-32 rounded bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
              <div className="h-2.5 w-20 rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
            </div>
            <div className="h-5 w-16 rounded-md bg-slate-200/80 dark:bg-slate-800 skeleton-shimmer" />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Profile / detail hero + info cards skeleton.
 */
export function DetailProfileSkeleton({
  className = "",
  routeLoading = true,
}: BaseSkeletonProps) {
  return (
    <div {...loadingAttrs(routeLoading)} className={`space-y-6 ${className}`.trim()}>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-2xl border border-slate-200/80 bg-white p-6 shadow-2xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-4">
          <div className="h-16 w-16 shrink-0 rounded-2xl bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
          <div className="space-y-2">
            <div className="h-6 w-48 rounded-lg bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
            <div className="h-3.5 w-64 max-w-full rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
            <div className="flex items-center gap-2">
              <div className="h-5 w-20 rounded-full bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
              <div className="h-5 w-24 rounded-full bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="h-9 w-28 rounded-xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
          <div className="h-9 w-28 rounded-xl bg-slate-200/90 dark:bg-slate-700 skeleton-shimmer" />
        </div>
      </div>

      <StatCardsSkeleton count={3} routeLoading={false} />
      <TableSkeleton rows={5} columns={4} showAvatar={false} routeLoading={false} />
    </div>
  );
}

/**
 * Weekly routine / timetable grid skeleton.
 */
export function RoutineGridSkeleton({
  className = "",
  routeLoading = true,
}: BaseSkeletonProps) {
  return (
    <div
      {...loadingAttrs(routeLoading)}
      className={`grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 ${className}`.trim()}
    >
      {Array.from({ length: 6 }).map((_, dayIdx) => (
        <div
          key={dayIdx}
          className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-2xs space-y-3 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-2.5 dark:border-slate-800">
            <div className="h-4 w-24 rounded bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
            <div className="h-5 w-14 rounded-full bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
          </div>
          <div className="space-y-2.5">
            {Array.from({ length: 4 }).map((_, pIdx) => (
              <div
                key={pIdx}
                className="flex items-center justify-between rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800/50"
              >
                <div className="space-y-1">
                  <div className="h-3.5 w-28 rounded bg-slate-200/90 dark:bg-slate-700 skeleton-shimmer" />
                  <div className="h-2.5 w-20 rounded bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
                </div>
                <div className="h-5 w-16 rounded bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Compact horizontal banner/card strip skeleton (e.g., GL Hub Card, Integrity Banner).
 */
export function BannerCardSkeleton({
  className = "",
  routeLoading = true,
}: BaseSkeletonProps) {
  return (
    <div
      {...loadingAttrs(routeLoading)}
      className={`flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs dark:border-slate-800 dark:bg-slate-900 ${className}`.trim()}
    >
      <div className="flex items-center gap-3.5">
        <div className="h-11 w-11 shrink-0 rounded-2xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
        <div className="space-y-2">
          <div className="h-4 w-48 rounded bg-slate-200/90 dark:bg-slate-800 skeleton-shimmer" />
          <div className="h-3 w-72 max-w-full rounded bg-slate-100 dark:bg-slate-800/70 skeleton-shimmer" />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <div className="h-9 w-28 rounded-xl bg-slate-100 dark:bg-slate-800 skeleton-shimmer" />
        <div className="h-9 w-28 rounded-xl bg-slate-200/90 dark:bg-slate-700 skeleton-shimmer" />
      </div>
    </div>
  );
}
