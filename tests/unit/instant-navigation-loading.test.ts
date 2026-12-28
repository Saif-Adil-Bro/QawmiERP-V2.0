import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  BannerCardSkeleton,
  CardGridSkeleton,
  ChartAndListSkeleton,
  DetailProfileSkeleton,
  FilterBarSkeleton,
  FormBlockSkeleton,
  ListRowsSkeleton,
  PageHeaderSkeleton,
  RouteSkeletonShell,
  RoutineGridSkeleton,
  SplitPaneSkeleton,
  StatCardsSkeleton,
  TableSkeleton,
} from "@/components/common/PageSkeletons";
import {
  PRIMARY_PREFETCH_ROUTES,
  normalizeNavPrefetchHref,
  shouldAutoPrefetchRoute,
} from "@/lib/nav-prefetch";

const ROOT = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function listTopLevelSegments(baseRel: string, exclude: Set<string>): string[] {
  const abs = path.join(ROOT, baseRel);
  return fs
    .readdirSync(abs, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("_") && !exclude.has(d.name))
    .map((d) => d.name)
    .sort();
}

function collectAllLoadingFiles(baseRel: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    const abs = path.join(ROOT, rel);
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const childRel = path.posix.join(rel, entry.name);
      if (entry.isDirectory()) {
        walk(childRel);
      } else if (entry.name === "loading.tsx") {
        out.push(childRel);
      }
    }
  };
  walk(baseRel);
  return out.sort();
}

describe("Instant Navigation — Shared Skeletons, Per-Route Loading, Suspense & Smart Prefetch", () => {
  describe("1. Shared skeleton primitives (components/common/PageSkeletons.tsx)", () => {
    it("renders data-route-loading='true', skeleton-shimmer, dark mode classes, and zero animate-pulse across all primitives", () => {
      const primitives: Array<[string, React.ReactElement]> = [
        [
          "RouteSkeletonShell",
          React.createElement(
            RouteSkeletonShell,
            null,
            React.createElement(PageHeaderSkeleton, { routeLoading: false }),
          ),
        ],
        ["PageHeaderSkeleton", React.createElement(PageHeaderSkeleton)],
        ["StatCardsSkeleton", React.createElement(StatCardsSkeleton, { count: 4 })],
        ["FilterBarSkeleton", React.createElement(FilterBarSkeleton, { filters: 2, hasTabs: true })],
        ["TableSkeleton", React.createElement(TableSkeleton, { rows: 5, columns: 5 })],
        ["ListRowsSkeleton", React.createElement(ListRowsSkeleton, { rows: 4 })],
        ["CardGridSkeleton", React.createElement(CardGridSkeleton, { count: 4, columns: 2 })],
        ["FormBlockSkeleton", React.createElement(FormBlockSkeleton, { fields: 4, sections: 1 })],
        ["SplitPaneSkeleton", React.createElement(SplitPaneSkeleton, { fullHeight: true })],
        ["ChartAndListSkeleton", React.createElement(ChartAndListSkeleton)],
        ["DetailProfileSkeleton", React.createElement(DetailProfileSkeleton)],
        ["RoutineGridSkeleton", React.createElement(RoutineGridSkeleton)],
        ["BannerCardSkeleton", React.createElement(BannerCardSkeleton)],
      ];

      for (const [name, el] of primitives) {
        const html = renderToStaticMarkup(el);
        expect(html, `${name} must carry data-route-loading="true"`).toContain(
          'data-route-loading="true"',
        );
        expect(html, `${name} must use skeleton-shimmer`).toContain("skeleton-shimmer");
        expect(html, `${name} must support dark mode`).toContain("dark:");
        expect(html, `${name} must not use animate-pulse`).not.toContain("animate-pulse");
      }

      // routeLoading={false} omits data-route-loading cleanly for nested/inline blocks
      const nestedHtml = renderToStaticMarkup(
        React.createElement(TableSkeleton, { routeLoading: false }),
      );
      expect(nestedHtml).not.toContain("data-route-loading");
      expect(nestedHtml).toContain("skeleton-shimmer");

      // Shared skeleton module stays server-and-client safe (no server-only lib imports)
      const src = readSrc("components/common/PageSkeletons.tsx");
      expect(src).not.toContain('from "@/lib/supabase');
      expect(src).not.toContain("animate-pulse");
    });
  });

  describe("2. Per-route loading.tsx coverage & layout-specific skeletons", () => {
    it("provides loading.tsx for EVERY top-level dashboard segment", () => {
      const segments = listTopLevelSegments("app/dashboard", new Set(["components"]));
      expect(segments.length).toBeGreaterThanOrEqual(30);

      for (const seg of segments) {
        const loadingPath = path.join(ROOT, "app/dashboard", seg, "loading.tsx");
        expect(fs.existsSync(loadingPath), `Missing app/dashboard/${seg}/loading.tsx`).toBe(true);
      }
    });

    it("provides loading.tsx for EVERY main portal and teacher-portal segment", () => {
      const portalSegments = listTopLevelSegments("app/portal", new Set(["@health", "donate"]));
      expect(portalSegments.length).toBeGreaterThanOrEqual(14);
      for (const seg of portalSegments) {
        const loadingPath = path.join(ROOT, "app/portal", seg, "loading.tsx");
        expect(fs.existsSync(loadingPath), `Missing app/portal/${seg}/loading.tsx`).toBe(true);
      }

      const teacherSegments = listTopLevelSegments("app/teacher-portal", new Set());
      expect(teacherSegments.length).toBeGreaterThanOrEqual(14);
      for (const seg of teacherSegments) {
        const loadingPath = path.join(ROOT, "app/teacher-portal", seg, "loading.tsx");
        expect(fs.existsSync(loadingPath), `Missing app/teacher-portal/${seg}/loading.tsx`).toBe(
          true,
        );
      }
    });

    it("ensures all route loading.tsx files wire data-route-loading/PageSkeletons with zero animate-pulse and distinct layouts", () => {
      const allLoading = [
        ...collectAllLoadingFiles("app/dashboard"),
        ...collectAllLoadingFiles("app/portal"),
        ...collectAllLoadingFiles("app/teacher-portal"),
      ];
      expect(allLoading.length).toBeGreaterThanOrEqual(80);

      const layoutKinds = new Set<string>();
      for (const rel of allLoading) {
        const src = readSrc(rel);
        expect(src, `${rel} must not use animate-pulse`).not.toContain("animate-pulse");
        const usesSharedRoot =
          src.includes("RouteSkeletonShell") ||
          src.includes("SplitPaneSkeleton") ||
          src.includes('data-route-loading="true"');
        expect(usesSharedRoot, `${rel} must mount a data-route-loading="true" root`).toBe(true);

        if (src.includes("TableSkeleton")) layoutKinds.add("table");
        if (src.includes("CardGridSkeleton")) layoutKinds.add("card-grid");
        if (src.includes("FormBlockSkeleton")) layoutKinds.add("form");
        if (src.includes("ListRowsSkeleton")) layoutKinds.add("list");
        if (src.includes("SplitPaneSkeleton")) layoutKinds.add("split-pane");
        if (src.includes("RoutineGridSkeleton")) layoutKinds.add("routine");
        if (src.includes("DetailProfileSkeleton")) layoutKinds.add("detail-profile");
      }

      // Confirms tailored layout diversity rather than one copied generic skeleton
      expect(Array.from(layoutKinds).sort()).toEqual([
        "card-grid",
        "detail-profile",
        "form",
        "list",
        "routine",
        "split-pane",
        "table",
      ]);

      // Spot-check layout alignment on representative routes
      expect(readSrc("app/dashboard/students/loading.tsx")).toContain("TableSkeleton");
      expect(readSrc("app/dashboard/accounting/loading.tsx")).toContain("CardGridSkeleton");
      expect(readSrc("app/dashboard/students/new/loading.tsx")).toContain("FormBlockSkeleton");
      expect(readSrc("app/dashboard/communication/messages/loading.tsx")).toContain(
        "SplitPaneSkeleton",
      );
      expect(readSrc("app/portal/messages/loading.tsx")).toContain("SplitPaneSkeleton");
      expect(readSrc("app/teacher-portal/profile/loading.tsx")).toContain("DetailProfileSkeleton");
    });
  });

  describe("3. Division-wise Suspense boundaries on heavy async server pages", () => {
    const splitPages = [
      "app/dashboard/accounting/page.tsx",
      "app/dashboard/library/page.tsx",
      "app/dashboard/exams/page.tsx",
      "app/dashboard/subjects/page.tsx",
      "app/dashboard/students/page.tsx",
      "app/dashboard/notifications/page.tsx",
      "app/dashboard/accounting/fees/page.tsx",
      "app/dashboard/accounting/receipts/page.tsx",
      "app/dashboard/accounting/daybook/page.tsx",
      "app/dashboard/accounting/cashbook/page.tsx",
      "app/dashboard/accounting/general-ledger/page.tsx",
      "app/dashboard/accounting/trial-balance/page.tsx",
      "app/dashboard/accounting/chart-of-accounts/page.tsx",
      "app/dashboard/communication/notices/page.tsx",
      "app/dashboard/academic/id-cards/page.tsx",
      "app/dashboard/fundraising/collections/page.tsx",
      "app/dashboard/fundraising/donors/page.tsx",
      "app/dashboard/fundraising/mahfil/page.tsx",
      "app/dashboard/fundraising/online-donations/page.tsx",
      "app/dashboard/zakat/donors/page.tsx",
      "app/dashboard/settings/page.tsx",
      "app/portal/academic/page.tsx",
    ];

    it("uses Suspense with PageSkeletons fallbacks and zero Loader2 spinners inside Suspense fallbacks", () => {
      for (const rel of splitPages) {
        const src = readSrc(rel);
        expect(src, `${rel} must use Suspense`).toContain("<Suspense");
        expect(src, `${rel} must import shared PageSkeletons`).toContain(
          "@/components/common/PageSkeletons",
        );
        expect(src, `${rel} must not use raw Loader2 spinner fallback`).not.toContain("<Loader2");
      }

      // Regression guard for /dashboard/settings & /dashboard/library (Batch 26 follow-up):
      // settings outer shell must stay synchronous (no top-level async page export blocking route switch)
      // while preserving PermissionGuard + ModuleIntro; library must export force-dynamic alongside revalidate=0.
      const settingsSrc = readSrc("app/dashboard/settings/page.tsx");
      expect(settingsSrc).toContain("export default function SettingsPage");
      expect(settingsSrc).toContain("<PermissionGuard");
      expect(settingsSrc).toContain("<ModuleIntro");
      expect(settingsSrc).toContain("FormBlockSkeleton");

      const librarySrc = readSrc("app/dashboard/library/page.tsx");
      expect(librarySrc).toContain('export const dynamic = "force-dynamic"');
    });
  });

  describe("4. Smart prefetch policy & middleware security preservation", () => {
    it("auto-prefetches primary routes only and defers secondary routes to hover/focus intent", () => {
      expect(PRIMARY_PREFETCH_ROUTES.size).toBeGreaterThanOrEqual(15);

      expect(shouldAutoPrefetchRoute("/dashboard")).toBe(true);
      expect(shouldAutoPrefetchRoute("/dashboard/students")).toBe(true);
      expect(shouldAutoPrefetchRoute("/dashboard/students?tab=active#top")).toBe(true);
      expect(shouldAutoPrefetchRoute("/dashboard/accounting/")).toBe(true);
      expect(shouldAutoPrefetchRoute("/dashboard/settings")).toBe(true);
      expect(shouldAutoPrefetchRoute("/dashboard/library")).toBe(true);
      expect(shouldAutoPrefetchRoute("/portal/fees?student_id=s-1")).toBe(true);
      expect(shouldAutoPrefetchRoute("/teacher-portal/attendance")).toBe(true);

      // Secondary routes must NOT auto-prefetch in viewport
      expect(shouldAutoPrefetchRoute("/dashboard/settings/audit-logs")).toBe(false);
      expect(shouldAutoPrefetchRoute("/dashboard/print-hub")).toBe(false);
      expect(shouldAutoPrefetchRoute("/dashboard/zakat/calculator")).toBe(false);
      expect(shouldAutoPrefetchRoute("/portal/holidays")).toBe(false);
      expect(shouldAutoPrefetchRoute("/teacher-portal/question-scanner")).toBe(false);

      // Invalid/external URLs rejected
      expect(shouldAutoPrefetchRoute("https://example.com/dashboard")).toBe(false);
      expect(shouldAutoPrefetchRoute("//evil.com/dashboard")).toBe(false);
      expect(shouldAutoPrefetchRoute("")).toBe(false);
      expect(normalizeNavPrefetchHref("/dashboard/students/?q=1#x")).toBe("/dashboard/students");
    });

    it("wires SmartNavLink into DashboardNav, PortalNav, TeacherNav, and DashboardShell with expanded-group eager prefetch", () => {
      for (const navFile of [
        "app/dashboard/DashboardNav.tsx",
        "app/portal/PortalNav.tsx",
        "app/teacher-portal/TeacherNav.tsx",
        "app/dashboard/DashboardShell.tsx",
      ]) {
        expect(readSrc(navFile), `${navFile} must use SmartNavLink`).toContain("SmartNavLink");
      }

      const smartLinkSrc = readSrc("components/common/SmartNavLink.tsx");
      expect(smartLinkSrc).toContain("eagerPrefetch");
      expect(smartLinkSrc).toContain("onPointerEnter");

      const dashNavSrc = readSrc("app/dashboard/DashboardNav.tsx");
      expect(dashNavSrc).toContain("allowExpandedGroupPrefetch");
      expect(dashNavSrc).toContain("eagerPrefetch={allowExpandedGroupPrefetch}");
    });

    it("keeps middleware.ts auth and tenant guards intact without spoofable prefetch bypass", () => {
      const mw = readSrc("middleware.ts");
      expect(mw).toContain("resolveMiddlewareAuthUser(supabase.auth)");
      expect(mw).toContain("currentAppSession(supabase)");
      expect(mw).toContain("evaluateSubdomainRequest");
      expect(mw).not.toContain("next-router-prefetch");
    });
  });

  describe("5. Client-side secondary loading alignment & TopProgressBar wiring", () => {
    it("aligns client-side useEffect pages to shared PageSkeletons instead of raw spinners/text", () => {
      const clientPages = [
        "app/dashboard/noorani/page.tsx",
        "app/dashboard/attendance/students/page.tsx",
        "app/dashboard/attendance/teachers/page.tsx",
        "app/dashboard/attendance/reports/page.tsx",
        "app/dashboard/boarding/bazar/page.tsx",
        "app/dashboard/boarding/meals/page.tsx",
        "app/dashboard/boarding/reports/page.tsx",
        "app/dashboard/hifz/report/page.tsx",
        "app/dashboard/accounting/reports/page.tsx",
        "app/dashboard/teachers/[id]/edit/page.tsx",
      ];
      for (const rel of clientPages) {
        expect(readSrc(rel), `${rel} must import shared PageSkeletons`).toContain(
          "@/components/common/PageSkeletons",
        );
      }
    });

    it("hardens TopProgressBar against defaultPrevented clicks and tracks programmatic navigation", () => {
      const bar = readSrc("components/TopProgressBar.tsx");
      expect(bar).toContain("event.defaultPrevented");
      expect(bar).toContain("!isActiveRef.current && urlChanged && hasRouteLoadingElement()");

      expect(readSrc("components/common/MobileActionSheet.tsx")).toContain("toploader:start");
      expect(readSrc("components/common/UniversalCommandPalette.tsx")).toContain("toploader:start");
    });
  });
});
