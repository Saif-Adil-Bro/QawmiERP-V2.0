import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/assignments",
}));

vi.mock("@/components/permissions/PermissionContext", () => ({
  usePermissions: () => ({
    profile: { userId: "user-test-1" },
    summary: null,
    allRoles: [],
    loading: false,
    refreshPermissions: async () => {},
    hasPermission: () => true,
    hasAnyPermission: () => true,
    hasAllPermissions: () => true,
    canAccess: () => true,
  }),
}));

vi.mock("@/lib/offline-auth", () => ({
  browserSession: () => null,
}));

import { PAGE_HELP_MAP } from "@/lib/ai/page-help";
import {
  ASSIGNMENTS_ROLE_SUBTITLE_BN,
  KITAB_ROLE_SUBTITLE_BN,
} from "@/lib/syllabus";
import { INITIAL_NAV_BLOCKS } from "@/components/mode/defaultNavData";
import {
  ModuleIntro,
  MODULE_INTRO_STORAGE_PREFIX,
  getModuleIntroStorageKey,
  resolveModuleIntroEntry,
  readDismissedModuleIntroRoutes,
  isModuleIntroDismissed,
  computeInitialModuleIntroOpen,
  dismissModuleIntro,
  clearModuleIntroDismissed,
} from "@/components/common/ModuleIntro";

const REPO_ROOT = process.cwd();
function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
  };
}

describe("FOLLOWUP113 — Shared ModuleIntro backed by page-help registry", () => {
  // -------------------------------------------------------------------------
  // (1) Route resolution & safe null fallback on unmapped routes
  // -------------------------------------------------------------------------
  describe("1. Route resolution (exact -> parent -> null fallback)", () => {
    it("resolves exact entries for all 8 priority modules and newly added nav modules", () => {
      const targetRoutes = [
        "/dashboard/assignments",
        "/dashboard/kitab",
        "/dashboard/academic/syllabus",
        "/dashboard/noorani",
        "/dashboard/hifz",
        "/dashboard/accounting",
        "/dashboard/accounting/fees",
        "/dashboard/attendance",
        "/dashboard/communication/feedback",
        "/dashboard/settings/widgets",
        "/dashboard/accounting/gateway",
      ];

      for (const route of targetRoutes) {
        const entry = resolveModuleIntroEntry(route);
        expect(entry, `Expected entry for ${route}`).not.toBeNull();
        expect(entry!.route).toBe(route);
        expect(entry!.purposeBn.trim().length).toBeGreaterThan(0);
        expect(entry!.commonTasks.length).toBeGreaterThanOrEqual(1);
        expect(entry!.commonTasks.length).toBeLessThanOrEqual(4);
        expect(entry!.commonMistakes.length).toBeLessThanOrEqual(2);
      }
    });

    it("normalizes query strings / trailing slashes and resolves parent module for nested routes", () => {
      const exactWithQuery = resolveModuleIntroEntry("/dashboard/kitab/?tab=logs#top");
      expect(exactWithQuery?.route).toBe("/dashboard/kitab");

      const nestedStudent = resolveModuleIntroEntry("/dashboard/students/stu-42/edit");
      expect(nestedStudent?.route).toBe("/dashboard/students");

      const nestedExam = resolveModuleIntroEntry("/dashboard/exams/ex-2026/marks");
      expect(nestedExam?.route).toBe("/dashboard/exams");
    });

    it("returns null (renders nothing, never breaks) for routes with no page-help entry", () => {
      expect(resolveModuleIntroEntry("/dashboard/unknown-module-xyz")).toBeNull();
      expect(resolveModuleIntroEntry("/completely-unknown")).toBeNull();
      expect(resolveModuleIntroEntry("")).toBeNull();
      expect(resolveModuleIntroEntry(null)).toBeNull();
      expect(resolveModuleIntroEntry(undefined)).toBeNull();

      // Rendering ModuleIntro on an unmapped route produces empty markup without throwing
      const html = renderToStaticMarkup(
        React.createElement(ModuleIntro, { route: "/dashboard/nonexistent-xyz" })
      );
      expect(html).toBe("");
    });
  });

  // -------------------------------------------------------------------------
  // (2) Per-user per-module dismiss preference & reopen behavior
  // -------------------------------------------------------------------------
  describe("2. Per-user per-module dismiss preference in localStorage & (?) reopen", () => {
    it("auto-opens on first visit, stays closed after dismiss for same user+module, and isolates other users/modules", () => {
      const storage = createMemoryStorage();

      // First visit: auto-opens for user-1 on /dashboard/kitab
      expect(isModuleIntroDismissed("user-1", "/dashboard/kitab", storage)).toBe(false);
      expect(computeInitialModuleIntroOpen("user-1", "/dashboard/kitab", storage)).toBe(true);

      // Dismiss for user-1 on /dashboard/kitab
      expect(dismissModuleIntro("user-1", "/dashboard/kitab", storage)).toBe(true);
      expect(storage.getItem(getModuleIntroStorageKey("user-1"))).toContain("/dashboard/kitab");
      expect(getModuleIntroStorageKey("user-1")).toBe(
        `${MODULE_INTRO_STORAGE_PREFIX}:user-1`
      );

      // Revisit same user + same module (even with query/trailing slash): does NOT auto-open
      expect(isModuleIntroDismissed("user-1", "/dashboard/kitab", storage)).toBe(true);
      expect(isModuleIntroDismissed("user-1", "/dashboard/kitab/?tab=logs", storage)).toBe(true);
      expect(computeInitialModuleIntroOpen("user-1", "/dashboard/kitab", storage)).toBe(false);

      // Same user + different module: still auto-opens
      expect(isModuleIntroDismissed("user-1", "/dashboard/hifz", storage)).toBe(false);
      expect(computeInitialModuleIntroOpen("user-1", "/dashboard/hifz", storage)).toBe(true);

      // Different user + same module: still auto-opens
      expect(isModuleIntroDismissed("user-2", "/dashboard/kitab", storage)).toBe(false);
      expect(computeInitialModuleIntroOpen("user-2", "/dashboard/kitab", storage)).toBe(true);

      // Clearing dismiss restores auto-open cleanly
      expect(clearModuleIntroDismissed("user-1", "/dashboard/kitab", storage)).toBe(true);
      expect(computeInitialModuleIntroOpen("user-1", "/dashboard/kitab", storage)).toBe(true);
    });

    it("handles corrupted or unavailable storage safely without throwing", () => {
      const storage = createMemoryStorage();
      storage.setItem(getModuleIntroStorageKey("user-bad"), "{invalid-json");

      expect(readDismissedModuleIntroRoutes("user-bad", storage).size).toBe(0);
      expect(computeInitialModuleIntroOpen("user-bad", "/dashboard/kitab", storage)).toBe(true);
      expect(dismissModuleIntro("user-bad", "/dashboard/kitab", null)).toBe(false);
    });

    it("provides an in-flow collapsible card with dismiss button and (?) পরিচিতি reopen trigger (never a modal/popup)", () => {
      const src = readRepoFile("components/common/ModuleIntro.tsx");
      // Uses single page-help resolver, no parallel content store
      expect(src).toContain('from "@/lib/ai/page-help"');
      expect(src).toContain("resolvePageHelp");
      // Dismiss writes preference and collapses
      expect(src).toContain("dismissModuleIntro(resolvedUserId, entry.route)");
      expect(src).toContain('data-testid="module-intro-dismiss"');
      // Collapsed state exposes (?) পরিচিতি button that re-opens card on click
      expect(src).toContain('data-testid="module-intro-toggle"');
      expect(src).toContain("<span>পরিচিতি</span>");
      expect(src).toContain("setIsOpen(true)");
      // In-flow card (not fixed/modal overlay) and hidden on print
      expect(src).not.toContain("fixed inset-0");
      expect(src).toContain("print:hidden");
    });
  });

  // -------------------------------------------------------------------------
  // (3) F112 deduplication: Assignments & Kitab come from page-help via ModuleIntro
  // -------------------------------------------------------------------------
  describe("3. F112 role lines served via ModuleIntro from page-help without duplication", () => {
    it("stores exact F112 purpose lines in PAGE_HELP_MAP and removes duplicate hardcoded lines from dashboard Assignments & Kitab", () => {
      expect(PAGE_HELP_MAP["/dashboard/assignments"].purposeBn).toBe(
        ASSIGNMENTS_ROLE_SUBTITLE_BN
      );
      expect(PAGE_HELP_MAP["/dashboard/kitab"].purposeBn).toBe(
        KITAB_ROLE_SUBTITLE_BN
      );

      const assignClient = readRepoFile("app/dashboard/assignments/AssignmentsClient.tsx");
      const kitabClient = readRepoFile("components/kitab/KitabDashboardClient.tsx");

      expect(assignClient).toContain("<ModuleIntro />");
      expect(assignClient).not.toContain(ASSIGNMENTS_ROLE_SUBTITLE_BN);

      expect(kitabClient).toContain("<ModuleIntro />");
      expect(kitabClient).not.toContain(KITAB_ROLE_SUBTITLE_BN);
      expect(kitabClient).not.toContain("KITAB_ROLE_SUBTITLE_BN");
    });

    it("does NOT touch portal pages (teacher-portal / parent portal remain out of F113 scope)", () => {
      const teacherAssign = readRepoFile("app/teacher-portal/assignments/TeacherAssignmentsClient.tsx");
      const teacherKitab = readRepoFile("app/teacher-portal/kitab/KitabEntryClient.tsx");
      expect(teacherAssign).not.toContain("ModuleIntro");
      expect(teacherKitab).not.toContain("ModuleIntro");
    });
  });

  // -------------------------------------------------------------------------
  // (4) Content bounds & complete nav rollout coverage
  // -------------------------------------------------------------------------
  describe("4. Page-help content bounds and dashboard nav rollout completeness", () => {
    it("keeps every PAGE_HELP_MAP entry concise (non-empty purpose, <=4 tasks, <=2 mistakes)", () => {
      for (const [route, entry] of Object.entries(PAGE_HELP_MAP)) {
        expect(entry.purposeBn.trim().length, `Empty purposeBn on ${route}`).toBeGreaterThan(0);
        expect(entry.commonTasks.length, `Too many tasks on ${route}`).toBeLessThanOrEqual(4);
        expect(entry.commonMistakes.length, `Too many mistakes on ${route}`).toBeLessThanOrEqual(2);
      }
    });

    it("covers every non-portal dashboard module route in INITIAL_NAV_BLOCKS with PAGE_HELP_MAP + <ModuleIntro />", () => {
      const navHrefs = new Set<string>();
      for (const block of INITIAL_NAV_BLOCKS) {
        if (block.kind === "item") {
          navHrefs.add(block.href.split("?")[0]);
        } else {
          for (const item of block.items) {
            navHrefs.add(item.href.split("?")[0]);
          }
        }
      }

      // Add explicit priority fees page & payment-gateway target
      navHrefs.add("/dashboard/accounting/fees");
      navHrefs.add("/dashboard/accounting/gateway");

      const skippedRoutes = new Set([
        "/dashboard", // Home dashboard overview / Basic-mode Start Screen
        "/teacher-portal", // Portal out of scope
        "/portal", // Portal out of scope
        "/dashboard/settings/payment-gateway", // Redirects to /dashboard/accounting/gateway (covered)
      ]);

      for (const route of navHrefs) {
        if (skippedRoutes.has(route)) continue;
        expect(PAGE_HELP_MAP[route], `Missing PAGE_HELP_MAP entry for ${route}`).toBeDefined();

        // Assignments and Kitab render <ModuleIntro /> inside their page client components
        if (route === "/dashboard/assignments") {
          expect(readRepoFile("app/dashboard/assignments/AssignmentsClient.tsx")).toContain("<ModuleIntro");
          continue;
        }
        if (route === "/dashboard/kitab") {
          expect(readRepoFile("components/kitab/KitabDashboardClient.tsx")).toContain("<ModuleIntro");
          continue;
        }

        const pageFile = `app${route}/page.tsx`;
        expect(
          readRepoFile(pageFile),
          `Missing <ModuleIntro /> on ${pageFile}`
        ).toContain("<ModuleIntro");
      }
    });
  });
});
