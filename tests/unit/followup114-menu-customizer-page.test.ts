import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Mock Next.js router/Link and dashboard contexts for SSR component assertions
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
  }),
  usePathname: () => "/dashboard/settings/menu-customizer",
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement("a", { href, ...rest }, children),
}));

vi.mock("@/components/mode/ModeContext", () => ({
  useAppMode: () => ({
    mode: "advanced",
    customNavGroups: null,
    saveCustomNavGroups: vi.fn(),
    resetCustomNavGroups: vi.fn(),
  }),
}));

vi.mock("@/components/permissions/PermissionContext", () => ({
  usePermissions: () => ({
    profile: { userId: "user-f114" },
    summary: { roles: ["super_admin"], permissions: [] },
    allRoles: [],
    loading: false,
    refreshPermissions: async () => {},
    hasPermission: () => true,
    hasAnyPermission: () => true,
    hasAllPermissions: () => true,
    canAccess: () => true,
  }),
}));

vi.mock("@/components/permissions/ModuleAccessContext", () => ({
  useModuleAccess: () => ({
    blockedModules: [],
    isNavItemBlocked: () => false,
    isModuleBlocked: () => false,
  }),
}));

vi.mock("@/lib/offline-auth", () => ({
  browserSession: () => null,
}));

import {
  INITIAL_NAV_BLOCKS,
  sanitizeNavGroups,
  type SerializedNavBlock,
  type SerializedNavGroupBlock,
} from "@/components/mode/defaultNavData";
import {
  MENU_CUSTOMIZER_ROUTE,
  STANDALONE_OPTION_VALUE,
  MenuCustomizerErrorBoundary,
  SidebarMenuCustomizer,
  reorderBlocks,
  moveBlockInList,
  moveItemInGroup,
  moveItemAcrossGroups,
  moveItemToDestination,
  moveStandaloneToGroup,
  toggleItemVisibilityInList,
  toggleBlockVisibilityInList,
  renameGroupInList,
  createCustomGroupInList,
  deleteGroupFromList,
} from "@/components/mode/SidebarMenuCustomizer";
import MenuCustomizerPage from "@/app/dashboard/settings/menu-customizer/page";
import DashboardNav from "@/app/dashboard/DashboardNav";
import { PAGE_HELP_MAP } from "@/lib/ai/page-help";
import { isRouteBlocked } from "@/lib/module-access";

const REPO_ROOT = process.cwd();

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function cloneDefaultBlocks(): SerializedNavBlock[] {
  return JSON.parse(JSON.stringify(INITIAL_NAV_BLOCKS)) as SerializedNavBlock[];
}

describe("FOLLOWUP114 — Sidebar Menu Customizer Full-Page Migration", () => {
  // -------------------------------------------------------------------------
  // (1) No entry point renders a modal; customize control links to full page
  // -------------------------------------------------------------------------
  describe("1. Modal removal & full-page entry point routing", () => {
    it("deletes the obsolete AdvancedMenuCustomizerModal file and removes all references from DashboardNav", () => {
      const legacyModalPath = path.join(
        REPO_ROOT,
        "components/mode/AdvancedMenuCustomizerModal.tsx"
      );
      expect(fs.existsSync(legacyModalPath)).toBe(false);

      const navSrc = readRepoFile("app/dashboard/DashboardNav.tsx");
      expect(navSrc).not.toContain("AdvancedMenuCustomizerModal");
      expect(navSrc).not.toContain("customizerModalOpen");
      expect(navSrc).toContain(`href="${MENU_CUSTOMIZER_ROUTE}"`);
    });

    it("renders the DashboardNav customize trigger as a direct link to /dashboard/settings/menu-customizer with no modal", () => {
      const html = renderToStaticMarkup(React.createElement(DashboardNav, {}));

      expect(html).toContain('data-testid="sidebar-menu-customizer-link"');
      expect(html).toContain(`href="${MENU_CUSTOMIZER_ROUTE}"`);
      expect(html).toContain("মেনু সাজান ও ড্র্যাগ-ড্রপ");
      expect(html).not.toContain("fixed inset-0");
    });

    it("provides full-page entry links in SettingsClient and UniversalCommandPalette without any modal", () => {
      const settingsSrc = readRepoFile("app/dashboard/settings/SettingsClient.tsx");
      const paletteSrc = readRepoFile("components/common/UniversalCommandPalette.tsx");

      expect(settingsSrc).toContain(`href="${MENU_CUSTOMIZER_ROUTE}"`);
      expect(settingsSrc).not.toContain("AdvancedMenuCustomizerModal");

      expect(paletteSrc).toContain(`href: "${MENU_CUSTOMIZER_ROUTE}"`);
      expect(paletteSrc).not.toContain("AdvancedMenuCustomizerModal");
    });
  });

  // -------------------------------------------------------------------------
  // (2) Core editor logic parity & zero duplication with defaultNavData
  // -------------------------------------------------------------------------
  describe("2. Core editor logic (reorder, hide, rename, custom folder, reset)", () => {
    it("reorders top-level blocks via drag-drop index and up/down buttons with boundary safety", () => {
      const base = cloneDefaultBlocks();
      const firstId = base[0].id;
      const secondId = base[1].id;

      // Boundary guard: moving index 0 up is a no-op
      expect(moveBlockInList(base, 0, "up")[0].id).toBe(firstId);

      // Move index 0 down -> swaps with index 1
      const movedDown = moveBlockInList(base, 0, "down");
      expect(movedDown[0].id).toBe(secondId);
      expect(movedDown[1].id).toBe(firstId);

      // Direct drag-drop reorder from 2 -> 0
      const dragged = reorderBlocks(base, 2, 0);
      expect(dragged[0].id).toBe(base[2].id);
      expect(dragged[1].id).toBe(firstId);
    });

    it("reorders items inside a group, moves across groups, promotes to standalone, and moves standalone back to group", () => {
      const base = cloneDefaultBlocks();
      const firstGroupIdx = base.findIndex(
        (b) => b.kind === "group" && b.items.length >= 2
      );
      const secondGroupIdx = base.findIndex(
        (b, idx) => idx > firstGroupIdx && b.kind === "group"
      );
      expect(firstGroupIdx).toBeGreaterThanOrEqual(0);
      expect(secondGroupIdx).toBeGreaterThan(firstGroupIdx);

      const firstGroup = base[firstGroupIdx] as SerializedNavGroupBlock;
      const secondGroup = base[secondGroupIdx] as SerializedNavGroupBlock;
      const item0Id = firstGroup.items[0].id;
      const item1Id = firstGroup.items[1].id;

      // Move item 0 down inside its group
      const swapped = moveItemInGroup(base, firstGroupIdx, 0, "down");
      const swappedGroup = swapped[firstGroupIdx] as SerializedNavGroupBlock;
      expect(swappedGroup.items[0].id).toBe(item1Id);
      expect(swappedGroup.items[1].id).toBe(item0Id);

      // Drag item across groups (at index 0 of secondGroup)
      const movedAcross = moveItemAcrossGroups(base, firstGroupIdx, 0, secondGroupIdx, 0);
      const updatedTarget = movedAcross[secondGroupIdx] as SerializedNavGroupBlock;
      expect(updatedTarget.items[0].id).toBe(item0Id);

      // Promote a group item to standalone block
      const promoted = moveItemToDestination(
        base,
        firstGroupIdx,
        0,
        STANDALONE_OPTION_VALUE
      );
      const promotedBlock = promoted[firstGroupIdx + 1];
      expect(promotedBlock.kind).toBe("item");
      expect(promotedBlock.id).toBe(item0Id);

      // Move that standalone block into secondGroup
      const movedIntoGroup = moveStandaloneToGroup(
        promoted,
        firstGroupIdx + 1,
        secondGroup.id
      );
      const destGroup = movedIntoGroup.find(
        (b): b is SerializedNavGroupBlock =>
          b.kind === "group" && b.id === secondGroup.id
      );
      expect(destGroup?.items.some((it) => it.id === item0Id)).toBe(true);
    });

    it("toggles block and item visibility, renames groups, creates/deletes custom folders, and round-trips through sanitizeNavGroups", () => {
      let current = cloneDefaultBlocks();
      const groupIdx = current.findIndex(
        (b) => b.kind === "group" && b.items.length >= 1
      );
      expect(groupIdx).toBeGreaterThanOrEqual(0);
      const targetGroup = current[groupIdx] as SerializedNavGroupBlock;
      const targetItemId = targetGroup.items[0].id;

      // Hide item & toggle block visibility
      current = toggleItemVisibilityInList(current, groupIdx, 0);
      expect((current[groupIdx] as SerializedNavGroupBlock).items[0].hidden).toBe(true);

      current = toggleBlockVisibilityInList(current, 0);
      expect(current[0].hidden).toBe(true);

      // Rename group (trims whitespace; ignores empty)
      current = renameGroupInList(current, targetGroup.id, "   ");
      expect((current[groupIdx] as SerializedNavGroupBlock).title).toBe(targetGroup.title);

      current = renameGroupInList(current, targetGroup.id, "  কাস্টম শিরোনাম  ");
      expect((current[groupIdx] as SerializedNavGroupBlock).title).toBe("কাস্টম শিরোনাম");

      // Create custom folder
      expect(createCustomGroupInList(current, "   ", "FolderOpen")).toBeNull();
      const created = createCustomGroupInList(
        current,
        "জরুরি শর্টকাট",
        "Sparkles",
        "custom_test_1"
      );
      expect(created).not.toBeNull();
      current = created!.blocks;
      expect(current.some((b) => b.kind === "group" && b.id === "custom_test_1")).toBe(true);

      // Sanitize round-trip preserves rename, hidden flags, and custom group
      const sanitized = sanitizeNavGroups(current);
      const sanitizedGroup = sanitized.find(
        (b): b is SerializedNavGroupBlock =>
          b.kind === "group" && b.id === targetGroup.id
      );
      expect(sanitizedGroup?.title).toBe("কাস্টম শিরোনাম");
      expect(sanitizedGroup?.items.find((it) => it.id === targetItemId)?.hidden).toBe(true);
      expect(sanitized.some((b) => b.kind === "group" && b.id === "custom_test_1")).toBe(true);

      // Delete custom folder
      const afterDelete = deleteGroupFromList(sanitized, "custom_test_1");
      expect(afterDelete.some((b) => b.id === "custom_test_1")).toBe(false);

      // Reset to defaults leaves INITIAL_NAV_BLOCKS untouched (31 blocks)
      const resetBlocks = sanitizeNavGroups(null);
      expect(resetBlocks.length).toBe(INITIAL_NAV_BLOCKS.length);
      expect(resetBlocks[0].hidden).toBeFalsy();
    });
  });

  // -------------------------------------------------------------------------
  // (3) New full-page route renders cleanly using SidebarMenuCustomizer
  // -------------------------------------------------------------------------
  describe("3. Full-page route component, UX structure, ErrorBoundary & F99 compatibility", () => {
    it("renders /dashboard/settings/menu-customizer page via the shared SidebarMenuCustomizer without modal wrappers or scroll traps", () => {
      const pageSrc = readRepoFile("app/dashboard/settings/menu-customizer/page.tsx");
      expect(pageSrc).toContain("SidebarMenuCustomizer");
      expect(pageSrc).toContain("ModuleIntro");

      const editorSrc = readRepoFile("components/mode/SidebarMenuCustomizer.tsx");
      // No modal overlay and no nested modal scroll traps
      expect(editorSrc).not.toContain("fixed inset-0");
      expect(editorSrc).not.toContain("max-h-[92vh]");
      expect(editorSrc).not.toContain("overflow-y-auto");
      // Uses existing ModeContext + defaultNavData persistence without duplication
      expect(editorSrc).toContain("saveCustomNavGroups");
      expect(editorSrc).toContain("resetCustomNavGroups");
      expect(editorSrc).toContain("sanitizeNavGroups");

      const html = renderToStaticMarkup(React.createElement(MenuCustomizerPage));
      expect(html).toContain('data-testid="sidebar-menu-customizer-page"');
      expect(html).toContain("সাইডবার মেনু কাস্টমাইজেশন");
      // Breadcrumb + clear return path to /dashboard
      expect(html).toContain('href="/dashboard"');
      expect(html).toContain('href="/dashboard/settings"');
      expect(html).toContain('data-testid="menu-customizer-back-link"');
      expect(html).toContain("ড্যাশবোর্ডে ফিরুন");
      // All major editor controls rendered in-page
      expect(html).toContain("মেনু সাজান");
      expect(html).toContain("লাইভ প্রিভিউ");
      expect(html).toContain("+ নতুন গ্রুপ যোগ করুন");
      expect(html).toContain("মূল ডিফল্ট মেনুতে ফেরত যান");
      expect(html).toContain("বাতিল");
      expect(html).toContain("সংরক্ষণ করুন");
    });

    it("preserves in-page ErrorBoundary fallback without modal overlay and registers page-help without F99 conflict", () => {
      // Instantiate ErrorBoundary in error state to verify in-page fallback
      const boundary = new MenuCustomizerErrorBoundary({
        children: React.createElement("div", null, "ok"),
        onReset: () => {},
        onBack: () => {},
      });
      boundary.state = { hasError: true, error: new Error("corrupt cache") };
      const fallbackHtml = renderToStaticMarkup(boundary.render() as React.ReactElement);

      expect(fallbackHtml).toContain('role="alert"');
      expect(fallbackHtml).toContain("কাস্টমাইজেশন লোড হতে সমস্যা হয়েছে");
      expect(fallbackHtml).toContain("ডিফল্ট মেনু রিস্টোর করুন");
      expect(fallbackHtml).toContain("ড্যাশবোর্ডে ফিরুন");
      expect(fallbackHtml).not.toContain("fixed inset-0");

      // Direct render of SidebarMenuCustomizer works standalone with optional onBack
      const directHtml = renderToStaticMarkup(
        React.createElement(SidebarMenuCustomizer, { onBack: () => {} })
      );
      expect(directHtml).toContain('data-testid="sidebar-menu-customizer-page"');

      // Page-help entry exists and adheres to F113 bounds
      const helpEntry = PAGE_HELP_MAP[MENU_CUSTOMIZER_ROUTE];
      expect(helpEntry).toBeDefined();
      expect(helpEntry.purposeBn.trim().length).toBeGreaterThan(0);
      expect(helpEntry.commonTasks.length).toBeLessThanOrEqual(4);
      expect(helpEntry.commonMistakes.length).toBeLessThanOrEqual(2);

      // F99 module blocking remains untouched: unrelated blocks do not block menu-customizer,
      // while blocking settings_general preserves its /dashboard/settings/* cascade.
      expect(isRouteBlocked(MENU_CUSTOMIZER_ROUTE, ["hifz", "finance", "dashboard"])).toBe(false);
      expect(isRouteBlocked(MENU_CUSTOMIZER_ROUTE, ["settings_general"])).toBe(true);
    });
  });
});
