"use client";

import React, { useState, useMemo, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  X,
  GripVertical,
  RotateCcw,
  Check,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  FolderPlus,
  Sparkles,
  Search,
  Eye,
  EyeOff,
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  Edit2,
  Trash2,
  SlidersHorizontal,
  CheckCircle2,
  AlertCircle,
  ChevronUp,
} from "lucide-react";
import {
  INITIAL_NAV_BLOCKS,
  SerializedNavBlock,
  SerializedNavGroupBlock,
  SerializedNavItem,
  sanitizeNavGroups,
} from "./defaultNavData";
import { getIconComponent } from "./iconRegistry";
import { useAppMode } from "./ModeContext";

export const MENU_CUSTOMIZER_ROUTE = "/dashboard/settings/menu-customizer";

const AVAILABLE_GROUP_ICONS = [
  "FolderOpen",
  "Users",
  "BookOpen",
  "CheckSquare",
  "Wallet",
  "Utensils",
  "Library",
  "CalendarDays",
  "Award",
  "IdCard",
  "GraduationCap",
  "Boxes",
  "Scale",
  "FileText",
  "Settings",
  "Sparkles",
];

export const STANDALONE_OPTION_VALUE = "__standalone__";

// ---------------------------------------------------------------------------
// Pure block-tree transformation helpers (single source of truth for editor
// interactions — reused directly by SidebarMenuCustomizer handlers & tested)
// ---------------------------------------------------------------------------

export function reorderBlocks(
  blocks: SerializedNavBlock[],
  fromIndex: number,
  toIndex: number
): SerializedNavBlock[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= blocks.length ||
    toIndex >= blocks.length ||
    fromIndex === toIndex
  ) {
    return blocks;
  }
  const updated = [...blocks];
  const [moved] = updated.splice(fromIndex, 1);
  updated.splice(toIndex, 0, moved);
  return updated;
}

export function moveBlockInList(
  blocks: SerializedNavBlock[],
  index: number,
  direction: "up" | "down"
): SerializedNavBlock[] {
  const targetIndex = direction === "up" ? index - 1 : index + 1;
  return reorderBlocks(blocks, index, targetIndex);
}

export function moveItemInGroup(
  blocks: SerializedNavBlock[],
  groupIdx: number,
  itemIdx: number,
  direction: "up" | "down"
): SerializedNavBlock[] {
  const updated = JSON.parse(JSON.stringify(blocks)) as SerializedNavBlock[];
  const groupBlock = updated[groupIdx];
  if (!groupBlock || groupBlock.kind !== "group") return blocks;
  const items = groupBlock.items;
  const targetIdx = direction === "up" ? itemIdx - 1 : itemIdx + 1;
  if (targetIdx < 0 || targetIdx >= items.length) return blocks;
  const [moved] = items.splice(itemIdx, 1);
  items.splice(targetIdx, 0, moved);
  return updated;
}

export function moveItemAcrossGroups(
  blocks: SerializedNavBlock[],
  sourceGroupIdx: number,
  sourceItemIdx: number,
  targetBlockIndex: number,
  targetItemIndex?: number
): SerializedNavBlock[] {
  if (sourceGroupIdx === targetBlockIndex && sourceItemIdx === targetItemIndex) {
    return blocks;
  }
  const updated = JSON.parse(JSON.stringify(blocks)) as SerializedNavBlock[];
  const sourceBlock = updated[sourceGroupIdx];
  const targetBlock = updated[targetBlockIndex];
  if (
    !sourceBlock ||
    sourceBlock.kind !== "group" ||
    !targetBlock ||
    targetBlock.kind !== "group"
  ) {
    return blocks;
  }
  const [movedItem] = sourceBlock.items.splice(sourceItemIdx, 1);
  if (!movedItem) return blocks;
  if (typeof targetItemIndex === "number") {
    targetBlock.items.splice(targetItemIndex, 0, movedItem);
  } else {
    targetBlock.items.push(movedItem);
  }
  return updated;
}

export function moveItemToDestination(
  blocks: SerializedNavBlock[],
  sourceGroupIdx: number,
  itemIdx: number,
  destinationId: string
): SerializedNavBlock[] {
  const updated = JSON.parse(JSON.stringify(blocks)) as SerializedNavBlock[];
  const sourceBlock = updated[sourceGroupIdx];
  if (!sourceBlock || sourceBlock.kind !== "group") return blocks;

  if (destinationId === STANDALONE_OPTION_VALUE) {
    const [movedItem] = sourceBlock.items.splice(itemIdx, 1);
    if (!movedItem) return blocks;
    updated.splice(sourceGroupIdx + 1, 0, {
      kind: "item",
      ...movedItem,
    });
    return updated;
  }

  const targetGroupIdx = updated.findIndex(
    (b) => b.kind === "group" && b.id === destinationId
  );
  if (targetGroupIdx === -1 || targetGroupIdx === sourceGroupIdx) return blocks;
  const targetGroup = updated[targetGroupIdx];
  if (targetGroup.kind !== "group") return blocks;

  const [movedItem] = sourceBlock.items.splice(itemIdx, 1);
  if (!movedItem) return blocks;
  targetGroup.items.push(movedItem);
  return updated;
}

export function moveStandaloneToGroup(
  blocks: SerializedNavBlock[],
  sourceBlockIdx: number,
  targetGroupId: string
): SerializedNavBlock[] {
  if (!targetGroupId || targetGroupId === STANDALONE_OPTION_VALUE) return blocks;
  const updated = JSON.parse(JSON.stringify(blocks)) as SerializedNavBlock[];
  const sourceBlock = updated[sourceBlockIdx];
  if (!sourceBlock || sourceBlock.kind !== "item") return blocks;

  const targetGroup = updated.find(
    (b): b is SerializedNavGroupBlock =>
      b.kind === "group" && b.id === targetGroupId
  );
  if (!targetGroup) return blocks;

  const { kind: _kind, ...itemData } = sourceBlock;
  targetGroup.items.push(itemData);
  updated.splice(sourceBlockIdx, 1);
  return updated;
}

export function toggleItemVisibilityInList(
  blocks: SerializedNavBlock[],
  groupIdx: number,
  itemIdx: number
): SerializedNavBlock[] {
  const updated = JSON.parse(JSON.stringify(blocks)) as SerializedNavBlock[];
  const groupBlock = updated[groupIdx];
  if (!groupBlock || groupBlock.kind !== "group") return blocks;
  const current = groupBlock.items[itemIdx];
  if (!current) return blocks;
  current.hidden = !current.hidden;
  return updated;
}

export function toggleBlockVisibilityInList(
  blocks: SerializedNavBlock[],
  blockIdx: number
): SerializedNavBlock[] {
  const updated = JSON.parse(JSON.stringify(blocks)) as SerializedNavBlock[];
  if (!updated[blockIdx]) return blocks;
  updated[blockIdx].hidden = !updated[blockIdx].hidden;
  return updated;
}

export function renameGroupInList(
  blocks: SerializedNavBlock[],
  groupId: string,
  newTitle: string
): SerializedNavBlock[] {
  const trimmed = newTitle.trim();
  if (!trimmed) return blocks;
  return blocks.map((b) =>
    b.kind === "group" && b.id === groupId ? { ...b, title: trimmed } : b
  );
}

export function createCustomGroupInList(
  blocks: SerializedNavBlock[],
  title: string,
  iconName: string,
  customId?: string
): { blocks: SerializedNavBlock[]; newGroupId: string } | null {
  const trimmed = title.trim();
  if (!trimmed) return null;
  const newGroupId = customId || "custom_" + Date.now();
  const newGroup: SerializedNavGroupBlock = {
    kind: "group",
    id: newGroupId,
    title: trimmed,
    iconName: iconName || "FolderOpen",
    items: [],
  };
  return { blocks: [...blocks, newGroup], newGroupId };
}

export function deleteGroupFromList(
  blocks: SerializedNavBlock[],
  groupId: string
): SerializedNavBlock[] {
  return blocks.filter((b) => !(b.kind === "group" && b.id === groupId));
}

// ---------------------------------------------------------------------------
// Error Boundary (in-page, non-modal fallback with default restore + return)
// ---------------------------------------------------------------------------

interface ErrorBoundaryState {
  hasError: boolean;
  error?: Error;
}

export class MenuCustomizerErrorBoundary extends React.Component<
  { children: React.ReactNode; onReset: () => void; onBack: () => void },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode; onReset: () => void; onBack: () => void }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error("MenuCustomizer caught error:", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="max-w-lg mx-auto my-8 bg-white dark:bg-slate-900 rounded-3xl p-6 shadow-sm border border-slate-200 dark:border-slate-800 text-center space-y-4"
        >
          <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center border border-amber-500/20 shadow-xs">
            <AlertCircle className="w-7 h-7" />
          </div>
          <div className="space-y-1">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              কাস্টমাইজেশন লোড হতে সমস্যা হয়েছে
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              ব্রাউজারে সংরক্ষিত পুরোনো ক্যাশ তথ্যের কারণে এই সমস্যা হতে পারে। ডিফল্ট মেনু রূপ রিস্টোর করলেই এটি তাৎক্ষণিক ঠিক হয়ে যাবে।
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false });
                this.props.onReset();
              }}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition shadow-xs cursor-pointer"
            >
              ডিফল্ট মেনু রিস্টোর করুন
            </button>
            <button
              type="button"
              onClick={this.props.onBack}
              className="px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-bold transition cursor-pointer"
            >
              ড্যাশবোর্ডে ফিরুন
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// ---------------------------------------------------------------------------
// Full-Page Sidebar Menu Customizer Editor (no modal wrapper, full width)
// ---------------------------------------------------------------------------

export interface SidebarMenuCustomizerProps {
  /** Optional navigation callback on Save / Cancel / Back; defaults to /dashboard. */
  onBack?: () => void;
}

export function SidebarMenuCustomizer({ onBack }: SidebarMenuCustomizerProps) {
  const router = useRouter();
  const { customNavGroups, saveCustomNavGroups, resetCustomNavGroups } =
    useAppMode();

  const navigateBack = () => {
    if (onBack) {
      onBack();
      return;
    }
    router.push("/dashboard");
  };

  // Local state initialized with sanitized custom blocks or default blocks
  const [blocks, setBlocks] = useState<SerializedNavBlock[]>(() => {
    return sanitizeNavGroups(customNavGroups);
  });

  // Keep local blocks synchronized when ModeContext hydrates customNavGroups
  useEffect(() => {
    setBlocks(sanitizeNavGroups(customNavGroups));
  }, [customNavGroups]);

  const [activeTab, setActiveTab] = useState<"organize" | "preview">("organize");
  const [searchQuery, setSearchQuery] = useState("");
  const [filterVisibility, setFilterVisibility] = useState<"all" | "visible" | "hidden">("all");

  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    const source = sanitizeNavGroups(customNavGroups);
    source.forEach((b) => {
      if (b && b.kind === "group" && b.id) initial[b.id] = true;
    });
    return initial;
  });

  // Sync expanded groups when blocks change
  useEffect(() => {
    setExpandedGroups((prev) => {
      const next = { ...prev };
      blocks.forEach((b) => {
        if (b?.kind === "group" && b.id && next[b.id] === undefined) {
          next[b.id] = true;
        }
      });
      return next;
    });
  }, [blocks]);

  // All group blocks for dropdown selectors
  const groupBlocks = useMemo(
    () =>
      blocks.filter(
        (b): b is SerializedNavGroupBlock => Boolean(b && b.kind === "group")
      ),
    [blocks]
  );

  // New Group Form state
  const [showAddGroup, setShowAddGroup] = useState(false);
  const [newGroupTitle, setNewGroupTitle] = useState("");
  const [newGroupIcon, setNewGroupIcon] = useState("FolderOpen");

  // Editing Group Title state
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingGroupTitle, setEditingGroupTitle] = useState("");

  // Drag states
  const [draggedBlockIndex, setDraggedBlockIndex] = useState<number | null>(null);
  const [draggedItem, setDraggedItem] = useState<{
    groupIndex: number;
    itemIndex: number;
  } | null>(null);
  const [dragOverBlockIndex, setDragOverBlockIndex] = useState<number | null>(null);

  // Feedback toast state
  const [statusToast, setStatusToast] = useState<string | null>(null);

  // Toggle group expand/collapse
  const toggleGroupExpand = (groupId: string) => {
    setExpandedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const expandAll = () => {
    const next: Record<string, boolean> = {};
    blocks.forEach((b) => {
      if (b?.kind === "group" && b.id) next[b.id] = true;
    });
    setExpandedGroups(next);
  };

  const collapseAll = () => {
    const next: Record<string, boolean> = {};
    blocks.forEach((b) => {
      if (b?.kind === "group" && b.id) next[b.id] = false;
    });
    setExpandedGroups(next);
  };

  // Top-level Block Drag Handlers (Group or Standalone Item)
  const handleBlockDragStart = (index: number) => {
    setDraggedBlockIndex(index);
  };

  const handleBlockDragOver = (e: React.DragEvent, _index: number) => {
    e.preventDefault();
  };

  const handleBlockDrop = (dropIndex: number) => {
    if (draggedBlockIndex === null || draggedBlockIndex === dropIndex) {
      setDraggedBlockIndex(null);
      return;
    }
    setBlocks((prev) => reorderBlocks(prev, draggedBlockIndex, dropIndex));
    setDraggedBlockIndex(null);
  };

  // Sub-item Drag Handlers (Within group or to another group)
  const handleItemDragStart = (
    e: React.DragEvent,
    groupIndex: number,
    itemIndex: number
  ) => {
    e.stopPropagation();
    setDraggedItem({ groupIndex, itemIndex });
  };

  const handleItemDragOver = (e: React.DragEvent, targetBlockIdx?: number) => {
    e.preventDefault();
    e.stopPropagation();
    if (typeof targetBlockIdx === "number") {
      setDragOverBlockIndex(targetBlockIdx);
    }
  };

  const handleItemDropOnGroup = (
    e: React.DragEvent,
    targetBlockIndex: number,
    targetItemIndex?: number
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverBlockIndex(null);

    if (draggedItem) {
      setBlocks((prev) =>
        moveItemAcrossGroups(
          prev,
          draggedItem.groupIndex,
          draggedItem.itemIndex,
          targetBlockIndex,
          targetItemIndex
        )
      );
      setDraggedItem(null);
      return;
    }

    // If a top-level block was dragged onto a group header/area, reorder the top-level blocks
    if (draggedBlockIndex !== null) {
      handleBlockDrop(targetBlockIndex);
    }
  };

  // Move top-level Block (Group or Standalone Item) Up/Down
  const moveBlock = (index: number, direction: "up" | "down") => {
    setBlocks((prev) => moveBlockInList(prev, index, direction));
  };

  // Move Item Up/Down within group
  const moveItem = (
    groupIdx: number,
    itemIdx: number,
    direction: "up" | "down"
  ) => {
    setBlocks((prev) => moveItemInGroup(prev, groupIdx, itemIdx, direction));
  };

  // Move group sub-item to another group OR promote to standalone top-level block
  const handleMoveItemToDestination = (
    sourceGroupIdx: number,
    itemIdx: number,
    destinationId: string
  ) => {
    setBlocks((prev) =>
      moveItemToDestination(prev, sourceGroupIdx, itemIdx, destinationId)
    );
  };

  // Move a standalone item into a group via selector
  const handleMoveStandaloneToGroup = (
    sourceBlockIdx: number,
    targetGroupId: string
  ) => {
    setBlocks((prev) =>
      moveStandaloneToGroup(prev, sourceBlockIdx, targetGroupId)
    );
  };

  // Toggle Group Sub-Item Visibility (Hide / Show)
  const toggleItemVisibility = (groupIdx: number, itemIdx: number) => {
    setBlocks((prev) => toggleItemVisibilityInList(prev, groupIdx, itemIdx));
  };

  // Toggle Top-Level Block Visibility (Group or Standalone Item)
  const toggleBlockVisibility = (blockIdx: number) => {
    setBlocks((prev) => toggleBlockVisibilityInList(prev, blockIdx));
  };

  // Start Editing Group Title
  const startEditingGroup = (group: SerializedNavGroupBlock) => {
    setEditingGroupId(group.id);
    setEditingGroupTitle(group.title);
  };

  // Save Edited Group Title
  const saveGroupTitle = (groupId: string) => {
    if (!editingGroupTitle.trim()) {
      setEditingGroupId(null);
      return;
    }
    setBlocks((prev) => renameGroupInList(prev, groupId, editingGroupTitle));
    setEditingGroupId(null);
  };

  // Delete Group (allowed if empty or custom)
  const handleDeleteGroup = (groupId: string) => {
    const group = blocks.find(
      (b): b is SerializedNavGroupBlock => b.kind === "group" && b.id === groupId
    );
    if (!group) return;

    const groupItems = Array.isArray(group.items) ? group.items : [];
    if (groupItems.length > 0) {
      if (
        !confirm(
          `'${group.title}' গ্রুপে ${groupItems.length} টি মেনু রয়েছে। গ্রুপটি মুছে ফেললে এর ভেতরে থাকা মেনুগুলো অন্য একটি গ্রুপে স্থানান্তরিত না হওয়া পর্যন্ত সাইডবারে দেখা যাবে না। আপনি কি নিশ্চিত?`
        )
      ) {
        return;
      }
    }

    setBlocks((prev) => deleteGroupFromList(prev, groupId));
  };

  // Add a new custom group
  const handleCreateGroup = () => {
    const created = createCustomGroupInList(blocks, newGroupTitle, newGroupIcon);
    if (!created) return;
    setBlocks(created.blocks);
    setExpandedGroups((prev) => ({ ...prev, [created.newGroupId]: true }));
    setNewGroupTitle("");
    setShowAddGroup(false);
  };

  // Save changes & return to dashboard
  const handleSave = () => {
    saveCustomNavGroups(blocks);
    setStatusToast("সংরক্ষিত হয়েছে!");
    setTimeout(() => {
      setStatusToast(null);
      navigateBack();
    }, 600);
  };

  // Reset to default 31-block layout
  const handleReset = () => {
    if (confirm("আপনি কি নিশ্চিত যে মেনুগুলো আগের মূল ডিফল্ট রূপে ফিরিয়ে নিতে চান?")) {
      resetCustomNavGroups();
      setBlocks(JSON.parse(JSON.stringify(INITIAL_NAV_BLOCKS)));
      setStatusToast("মূল ডিফল্ট মেনু রিস্টোর করা হয়েছে!");
      setTimeout(() => {
        setStatusToast(null);
      }, 2500);
    }
  };

  // Direct reset used by ErrorBoundary recovery
  const handleErrorReset = () => {
    resetCustomNavGroups();
    setBlocks(JSON.parse(JSON.stringify(INITIAL_NAV_BLOCKS)));
  };

  // Filter blocks & items based on search and visibility
  const filteredBlocks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    return blocks
      .map((block, bIdx) => {
        if (block.kind === "item") {
          const matchesVisibility =
            filterVisibility === "all"
              ? true
              : filterVisibility === "visible"
              ? !block.hidden
              : Boolean(block.hidden);

          const matchesSearch =
            !q ||
            Boolean(
              (block.name && block.name.toLowerCase().includes(q)) ||
                (block.badge && block.badge.toLowerCase().includes(q)) ||
                (Array.isArray(block.keywords) &&
                  block.keywords.some(
                    (k) => typeof k === "string" && k.toLowerCase().includes(q)
                  ))
            );

          return {
            kind: "item" as const,
            itemBlock: block,
            blockIdx: bIdx,
            include: matchesVisibility && matchesSearch,
          };
        }

        const rawItems = Array.isArray(block?.items) ? block.items : [];
        let items: SerializedNavItem[] = rawItems;

        if (filterVisibility === "visible") {
          items = items.filter((it) => it && !it.hidden);
        } else if (filterVisibility === "hidden") {
          items = items.filter((it) => it && it.hidden);
        }

        if (q) {
          items = items.filter(
            (it) =>
              (it?.name && it.name.toLowerCase().includes(q)) ||
              (it?.badge && it.badge.toLowerCase().includes(q)) ||
              (block?.title && block.title.toLowerCase().includes(q)) ||
              (Array.isArray(it?.keywords) &&
                it.keywords.some(
                  (k) => typeof k === "string" && k.toLowerCase().includes(q)
                ))
          );
        }

        const matchesGroupTitle = Boolean(
          q && block?.title && block.title.toLowerCase().includes(q)
        );
        const matchesGroupHiddenFilter =
          filterVisibility === "hidden" && Boolean(block?.hidden);
        const include =
          (!searchQuery && filterVisibility === "all") ||
          items.length > 0 ||
          matchesGroupTitle ||
          matchesGroupHiddenFilter;

        return {
          kind: "group" as const,
          group: block,
          blockIdx: bIdx,
          items,
          matchesGroupTitle,
          include,
        };
      })
      .filter((entry) => entry.include);
  }, [blocks, searchQuery, filterVisibility]);

  const totalItemsCount = useMemo(() => {
    return blocks.reduce((acc, b) => {
      if (!b) return acc;
      if (b.kind === "item") return acc + 1;
      return acc + (Array.isArray(b.items) ? b.items.length : 0);
    }, 0);
  }, [blocks]);

  const visibleItemsCount = useMemo(() => {
    return blocks.reduce((acc, b) => {
      if (!b || b.hidden) return acc;
      if (b.kind === "item") return acc + 1;
      return (
        acc +
        (Array.isArray(b.items)
          ? b.items.filter((it) => it && !it.hidden).length
          : 0)
      );
    }, 0);
  }, [blocks]);

  return (
    <MenuCustomizerErrorBoundary onReset={handleErrorReset} onBack={navigateBack}>
      <div
        data-testid="sidebar-menu-customizer-page"
        className="w-full max-w-6xl mx-auto space-y-5 text-slate-800 dark:text-slate-100"
      >
        {/* Breadcrumb & Back Navigation */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <nav
            aria-label="Breadcrumb"
            className="flex items-center flex-wrap gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400"
          >
            <Link
              href="/dashboard"
              className="hover:text-emerald-700 dark:hover:text-emerald-400 transition"
            >
              ড্যাশবোর্ড
            </Link>
            <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <Link
              href="/dashboard/settings"
              className="hover:text-emerald-700 dark:hover:text-emerald-400 transition"
            >
              সেটিংস
            </Link>
            <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span className="font-bold text-slate-800 dark:text-slate-200">
              সাইডবার মেনু কাস্টমাইজেশন
            </span>
          </nav>

          <Link
            href="/dashboard"
            data-testid="menu-customizer-back-link"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition shadow-2xs"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>ড্যাশবোর্ডে ফিরুন</span>
          </Link>
        </div>

        {/* Full-Width Header Card */}
        <div className="rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
          <div className="p-4 sm:p-6 border-b border-slate-200/80 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-4 bg-gradient-to-r from-slate-50 via-white to-emerald-50/30 dark:from-slate-900 dark:via-slate-900 dark:to-emerald-950/20">
            <div className="flex items-start sm:items-center gap-3 min-w-0">
              <div className="w-11 h-11 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shadow-md shadow-emerald-600/20 shrink-0">
                <SlidersHorizontal className="w-5 h-5 sm:w-6 sm:h-6" />
              </div>
              <div className="min-w-0">
                <h1 className="text-lg sm:text-xl md:text-2xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center flex-wrap gap-2">
                  <span>সাইডবার মেনু কাস্টমাইজেশন</span>
                  <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 font-semibold border border-emerald-200 dark:border-emerald-800">
                    ড্র্যাগ-অ্যান্ড-ড্রপ ও রিঅর্ডার
                  </span>
                </h1>
                <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
                  মেনু টেনে টেনে আগে-পিছে নিন, ক্যাটাগরি বদলান অথবা প্রয়োজনমতো মেনু প্রদর্শন বা লুকান
                </p>
              </div>
            </div>

            {/* View Mode Toggle: Organize vs Preview (reachable on mobile & desktop) */}
            <div className="flex items-center self-start md:self-auto p-1 bg-slate-100 dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold shrink-0">
              <button
                type="button"
                onClick={() => setActiveTab("organize")}
                className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                  activeTab === "organize"
                    ? "bg-white dark:bg-slate-700 text-emerald-700 dark:text-emerald-300 shadow-2xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900"
                }`}
              >
                মেনু সাজান
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("preview")}
                className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                  activeTab === "preview"
                    ? "bg-white dark:bg-slate-700 text-emerald-700 dark:text-emerald-300 shadow-2xs"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900"
                }`}
              >
                লাইভ প্রিভিউ
              </button>
            </div>
          </div>

          {/* Toolbar: Search, Visibility Filter & Quick Actions */}
          <div className="p-3.5 sm:p-4 bg-slate-50/70 dark:bg-slate-900/60 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-1 min-w-0">
              {/* Search Input */}
              <div className="relative flex-1 min-w-0 sm:max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="মেনু বা সাব-মেনু খুঁজুন..."
                  className="w-full pl-9 pr-8 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs sm:text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-emerald-500 shadow-2xs"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label="অনুসন্ধান মুছুন"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Visibility Filter Pills */}
              <div className="inline-flex items-center p-0.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-[11px] font-semibold self-start">
                {(
                  [
                    { id: "all", label: "সব" },
                    { id: "visible", label: "প্রদর্শিত" },
                    { id: "hidden", label: "লুকানো" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setFilterVisibility(opt.id)}
                    className={`px-2.5 py-1.5 rounded-lg transition cursor-pointer ${
                      filterVisibility === opt.id
                        ? "bg-emerald-600 text-white shadow-2xs"
                        : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Action Buttons */}
            <div className="flex items-center flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setShowAddGroup(!showAddGroup)}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition shadow-xs cursor-pointer active:scale-95"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                <span>+ নতুন গ্রুপ যোগ করুন</span>
              </button>

              <button
                type="button"
                onClick={expandAll}
                className="px-2.5 py-1.5 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-semibold transition cursor-pointer"
                title="সকল গ্রুপ একসাথে খুলুন"
              >
                সব খুলুন
              </button>

              <button
                type="button"
                onClick={collapseAll}
                className="px-2.5 py-1.5 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-semibold transition cursor-pointer"
                title="সকল গ্রুপ সংকুচিত করুন"
              >
                সংকুচিত
              </button>
            </div>
          </div>

          {/* Add Group Inline Form */}
          {showAddGroup && (
            <div className="p-4 bg-emerald-50/70 dark:bg-emerald-950/30 border-t border-emerald-200 dark:border-emerald-800 flex flex-col sm:flex-row sm:items-center gap-2.5">
              <div className="flex flex-col xs:flex-row sm:flex-row items-stretch sm:items-center gap-2 flex-1 min-w-0">
                <select
                  value={newGroupIcon}
                  onChange={(e) => setNewGroupIcon(e.target.value)}
                  className="py-2 px-2.5 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                >
                  {AVAILABLE_GROUP_ICONS.map((icon) => (
                    <option key={icon} value={icon}>
                      {icon}
                    </option>
                  ))}
                </select>

                <input
                  type="text"
                  placeholder="নতুন গ্রুপের নাম লিখুন (যেমন: জরুরি শর্টকাট)"
                  value={newGroupTitle}
                  onChange={(e) => setNewGroupTitle(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleCreateGroup()}
                  className="flex-1 min-w-0 px-3.5 py-2 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl text-xs sm:text-sm focus:outline-hidden focus:ring-2 focus:ring-emerald-500 font-medium"
                />
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleCreateGroup}
                  disabled={!newGroupTitle.trim()}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition shadow-xs cursor-pointer disabled:opacity-50"
                >
                  গ্রুপ তৈরি করুন
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddGroup(false)}
                  aria-label="বাতিল করুন"
                  className="p-2 text-slate-400 hover:text-slate-600 transition cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Status Toast Banner */}
        {statusToast && (
          <div
            role="status"
            className="rounded-2xl border border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/50 px-4 py-3 text-xs sm:text-sm font-bold text-emerald-800 dark:text-emerald-200 flex items-center gap-2 shadow-xs"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>{statusToast}</span>
          </div>
        )}

        {/* Content Area: Full-Page Flow (No Nested Scroll Traps) */}
        {activeTab === "preview" ? (
          /* Live Sidebar Preview Mode */
          <div className="rounded-2xl p-4 sm:p-6 bg-slate-900 text-slate-100 border border-slate-800 shadow-xs">
            <div className="max-w-lg mx-auto space-y-4">
              <div className="p-3 bg-slate-800/80 rounded-2xl border border-slate-700/80 text-xs text-emerald-300 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>
                  <strong>লাইভ প্রিভিউ:</strong> আপনি পরিবর্তন সংরক্ষণ করলে সাইডবার হুবহু নিচের মতো প্রদর্শিত হবে।
                </span>
              </div>

              <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 space-y-2.5">
                {blocks
                  .filter((b) => b && !b.hidden)
                  .map((block) => {
                    if (block.kind === "item") {
                      const ItemIcon = getIconComponent(block.iconName);
                      return (
                        <div
                          key={block.id || block.href}
                          className="flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-medium text-slate-200 bg-slate-900/60 hover:bg-slate-900 border border-slate-800/80 transition"
                        >
                          <div className="flex items-center gap-2.5 min-w-0 truncate">
                            <ItemIcon className="w-4 h-4 text-emerald-400 shrink-0" />
                            <span className="truncate">{block.name}</span>
                          </div>
                          {block.badge && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 font-semibold border border-emerald-500/30 shrink-0 ml-2">
                              {block.badge}
                            </span>
                          )}
                        </div>
                      );
                    }

                    const GroupIcon = getIconComponent(block?.iconName, FolderOpen);
                    const groupItems = Array.isArray(block?.items) ? block.items : [];
                    const visibleItems = groupItems.filter((it) => it && !it.hidden);

                    return (
                      <div key={block.id} className="space-y-1">
                        <div className="flex items-center justify-between px-3 py-2 text-slate-400 hover:text-slate-200 text-xs font-bold uppercase tracking-wider rounded-lg">
                          <span className="flex items-center gap-2 min-w-0">
                            <GroupIcon className="w-4 h-4 text-emerald-400 shrink-0" />
                            <span className="truncate">{block.title}</span>
                          </span>
                          <span className="text-[10px] text-slate-500 font-mono shrink-0 ml-2">
                            {visibleItems.length}
                          </span>
                        </div>

                        <div className="pl-5 sm:pl-6 space-y-0.5">
                          {visibleItems.map((item) => {
                            const ItemIcon = getIconComponent(item.iconName);
                            return (
                              <div
                                key={item.id || item.href}
                                className="flex items-center justify-between px-3 py-2 rounded-xl text-xs text-slate-300 hover:bg-slate-900 border border-transparent hover:border-slate-800 transition"
                              >
                                <div className="flex items-center gap-2 min-w-0 truncate">
                                  <ItemIcon className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                  <span className="truncate">{item.name}</span>
                                </div>
                                {item.badge && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 font-semibold border border-emerald-500/30 shrink-0 ml-2">
                                    {item.badge}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>
        ) : (
          /* Full-Width Organize & Drag-and-Drop Tree View */
          <div className="space-y-3">
            {filteredBlocks.length === 0 ? (
              <div className="p-12 text-center text-slate-400 space-y-2 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                <Search className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-600" />
                <p className="text-sm font-semibold">কোনো মেনু বা গ্রুপ খুঁজে পাওয়া যায়নি</p>
                <p className="text-xs text-slate-500">অন্য শব্দ দিয়ে অনুসন্ধান করুন অথবা ফিল্টার পরিবর্তন করুন</p>
              </div>
            ) : (
              filteredBlocks.map((entry) => {
                if (entry.kind === "item") {
                  const { itemBlock, blockIdx } = entry;
                  const ItemIcon = getIconComponent(itemBlock?.iconName);

                  return (
                    <div
                      key={itemBlock.id || itemBlock.href || `standalone_${blockIdx}`}
                      draggable
                      onDragStart={() => handleBlockDragStart(blockIdx)}
                      onDragOver={(e) => handleBlockDragOver(e, blockIdx)}
                      onDrop={() => handleBlockDrop(blockIdx)}
                      className={`p-3 sm:p-3.5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 transition-all duration-200 ${
                        draggedBlockIndex === blockIdx
                          ? "opacity-30 border-dashed border-emerald-500 bg-emerald-50/20"
                          : itemBlock.hidden
                          ? "bg-slate-100/60 dark:bg-slate-900/40 border-slate-200 dark:border-slate-800 opacity-60"
                          : "bg-white dark:bg-slate-800/90 border-emerald-200/80 dark:border-emerald-800/50 shadow-2xs hover:border-emerald-400 dark:hover:border-emerald-600"
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1 flex-wrap sm:flex-nowrap">
                        <div
                          className="cursor-grab active:cursor-grabbing text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 rounded-md hover:bg-slate-200/60 dark:hover:bg-slate-700 transition shrink-0"
                          title="টেনে স্বতন্ত্র মেনু আগে-পিছে নিন"
                        >
                          <GripVertical className="w-4 h-4" />
                        </div>

                        <div className="w-8 h-8 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0 border border-emerald-500/20">
                          <ItemIcon className="w-4 h-4" />
                        </div>

                        <span
                          className={`font-bold text-xs sm:text-sm min-w-0 truncate ${
                            itemBlock.hidden
                              ? "line-through text-slate-400"
                              : "text-slate-900 dark:text-white"
                          }`}
                        >
                          {itemBlock.name}
                        </span>

                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-100/80 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-bold border border-emerald-200/70 dark:border-emerald-800/60 shrink-0">
                          স্বতন্ত্র
                        </span>

                        {itemBlock.badge && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-400 font-semibold border border-emerald-200 dark:border-emerald-800 shrink-0">
                            {itemBlock.badge}
                          </span>
                        )}

                        {itemBlock.hidden && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 font-bold shrink-0">
                            লুকানো
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0 pl-1 sm:pl-0">
                        <button
                          type="button"
                          disabled={blockIdx === 0}
                          onClick={() => moveBlock(blockIdx, "up")}
                          className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-700 transition disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                          title="উপরে নিন"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={blockIdx === blocks.length - 1}
                          onClick={() => moveBlock(blockIdx, "down")}
                          className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-700 transition disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                          title="নিচে নিন"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => toggleBlockVisibility(blockIdx)}
                          className={`p-1.5 rounded-lg transition cursor-pointer ${
                            itemBlock.hidden
                              ? "text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                              : "text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
                          }`}
                          title={itemBlock.hidden ? "মেনু প্রদর্শন করুন" : "মেনু সাইডবার থেকে লুকান"}
                        >
                          {itemBlock.hidden ? (
                            <EyeOff className="w-3.5 h-3.5" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                        </button>

                        <select
                          value={STANDALONE_OPTION_VALUE}
                          onChange={(e) =>
                            handleMoveStandaloneToGroup(blockIdx, e.target.value)
                          }
                          className="text-[11px] font-medium py-1 px-2 bg-slate-100 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-lg text-slate-700 dark:text-slate-200 focus:outline-hidden focus:ring-1 focus:ring-emerald-500 cursor-pointer max-w-full sm:max-w-[200px] min-w-0 flex-1 sm:flex-initial"
                          title="স্বতন্ত্র রাখুন অথবা কোনো গ্রুপে পাঠান"
                        >
                          <option value={STANDALONE_OPTION_VALUE}>
                            ★ স্বতন্ত্র মেনু
                          </option>
                          {groupBlocks.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.title}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  );
                }

                const { group, blockIdx: groupIdx, items } = entry;
                const GroupIcon = getIconComponent(group?.iconName, FolderOpen);
                const isExpanded = group?.id ? (expandedGroups[group.id] ?? true) : true;
                const isCustomGroup = typeof group?.id === "string" && group.id.startsWith("custom_");
                const isDragOver = dragOverBlockIndex === groupIdx;
                const groupItems = Array.isArray(group?.items) ? group.items : [];

                return (
                  <div
                    key={group.id}
                    draggable
                    onDragStart={() => handleBlockDragStart(groupIdx)}
                    onDragOver={(e) => handleBlockDragOver(e, groupIdx)}
                    onDrop={() => handleBlockDrop(groupIdx)}
                    className={`rounded-2xl border transition-all duration-200 overflow-hidden ${
                      draggedBlockIndex === groupIdx
                        ? "opacity-30 border-dashed border-emerald-500 bg-emerald-50/20"
                        : group.hidden
                        ? "bg-slate-100/60 dark:bg-slate-900/40 border-slate-200 dark:border-slate-800 opacity-60"
                        : isDragOver
                        ? "bg-emerald-50/50 dark:bg-emerald-950/40 border-2 border-emerald-500 ring-2 ring-emerald-500/20 shadow-md"
                        : "bg-white dark:bg-slate-800/80 border-slate-200/90 dark:border-slate-700/80 shadow-2xs hover:border-slate-300 dark:hover:border-slate-600"
                    }`}
                  >
                    {/* Group Header Banner */}
                    <div
                      onDragOver={(e) => handleItemDragOver(e, groupIdx)}
                      onDrop={(e) => handleItemDropOnGroup(e, groupIdx)}
                      className="p-3 sm:p-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 cursor-pointer select-none bg-slate-50/90 dark:bg-slate-800 border-b border-slate-200/60 dark:border-slate-700/60"
                      onClick={() => toggleGroupExpand(group.id)}
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1 flex-wrap sm:flex-nowrap">
                        {/* Drag Handle */}
                        <div
                          className="cursor-grab active:cursor-grabbing text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 rounded-md hover:bg-slate-200/60 dark:hover:bg-slate-700 transition shrink-0"
                          title="টেনে পুরো গ্রুপ আগে-পিছে নিন"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <GripVertical className="w-4 h-4" />
                        </div>

                        {/* Group Icon */}
                        <div className="w-8 h-8 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0 border border-emerald-500/20">
                          <GroupIcon className="w-4 h-4" />
                        </div>

                        {/* Editable Group Title */}
                        {editingGroupId === group.id ? (
                          <div
                            className="flex items-center gap-1.5 flex-1 min-w-[160px] max-w-xs"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="text"
                              value={editingGroupTitle}
                              onChange={(e) => setEditingGroupTitle(e.target.value)}
                              onKeyDown={(e) => e.key === "Enter" && saveGroupTitle(group.id)}
                              autoFocus
                              className="w-full px-2 py-1 text-xs sm:text-sm font-bold bg-white dark:bg-slate-900 border border-emerald-500 rounded-lg focus:outline-hidden"
                            />
                            <button
                              type="button"
                              onClick={() => saveGroupTitle(group.id)}
                              className="p-1 bg-emerald-600 text-white rounded-md hover:bg-emerald-700 cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-bold text-xs sm:text-sm text-slate-900 dark:text-white truncate">
                              {group.title}
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                startEditingGroup(group);
                              }}
                              className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-700 transition shrink-0 cursor-pointer"
                              title="নাম পরিবর্তন করুন"
                            >
                              <Edit2 className="w-3 h-3" />
                            </button>
                          </div>
                        )}

                        {/* Count Badge */}
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 font-semibold shrink-0">
                          {groupItems.length} টি মেনু
                        </span>

                        {group.hidden && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 font-bold shrink-0">
                            লুকানো
                          </span>
                        )}
                      </div>

                      {/* Header Actions */}
                      <div
                        className="flex items-center gap-1 shrink-0 ml-auto"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          disabled={groupIdx === 0}
                          onClick={() => moveBlock(groupIdx, "up")}
                          className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-700 transition disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                          title="গ্রুপ উপরে নিন"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={groupIdx === blocks.length - 1}
                          onClick={() => moveBlock(groupIdx, "down")}
                          className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg hover:bg-slate-200 dark:hover:bg-slate-700 transition disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                          title="গ্রুপ নিচে নিন"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => toggleBlockVisibility(groupIdx)}
                          className={`p-1.5 rounded-lg transition cursor-pointer ${
                            group.hidden
                              ? "text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                              : "text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
                          }`}
                          title={group.hidden ? "গ্রুপ প্রদর্শন করুন" : "গ্রুপ সাইডবার থেকে লুকান"}
                        >
                          {group.hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>

                        {isCustomGroup && (
                          <button
                            type="button"
                            onClick={() => handleDeleteGroup(group.id)}
                            className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 transition cursor-pointer"
                            title="কাস্টম গ্রুপ মুছে ফেলুন"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}

                        <div
                          className="p-1.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                          onClick={() => toggleGroupExpand(group.id)}
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-4 h-4" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Sub-Items List (Drop Target Area) */}
                    {isExpanded && (
                      <div
                        onDragOver={(e) => handleItemDragOver(e, groupIdx)}
                        onDrop={(e) => handleItemDropOnGroup(e, groupIdx)}
                        className="p-2.5 sm:p-3 space-y-2 min-h-[60px] bg-slate-50/40 dark:bg-slate-900/50"
                      >
                        {items.length === 0 ? (
                          <div className="py-6 px-4 text-center border-2 border-dashed border-slate-200 dark:border-slate-800 rounded-xl text-xs text-slate-400 bg-white dark:bg-slate-900/40">
                            {groupItems.length === 0
                              ? "এই গ্রুপে কোনো মেনু নেই। অন্য গ্রুপ থেকে টেনে এখানে ছাড়ুন।"
                              : "কোনো মেনু ফিল্টারের সাথে মেলেনি।"}
                          </div>
                        ) : (
                          items.map((item, itemDisplayIdx) => {
                            const actualItemIdx = groupItems.findIndex(
                              (it) =>
                                (Boolean(it?.id && item?.id) && it.id === item.id) ||
                                (Boolean(it?.href && item?.href) && it.href === item.href)
                            );
                            const safeIdx = actualItemIdx !== -1 ? actualItemIdx : itemDisplayIdx;
                            const ItemIcon = getIconComponent(item?.iconName);
                            const isDraggingThis =
                              draggedItem?.groupIndex === groupIdx &&
                              draggedItem?.itemIndex === safeIdx;

                            return (
                              <div
                                key={item.id || item.href || `item_${groupIdx}_${itemDisplayIdx}`}
                                draggable
                                onDragStart={(e) =>
                                  handleItemDragStart(e, groupIdx, safeIdx)
                                }
                                onDragOver={(e) => handleItemDragOver(e, groupIdx)}
                                onDrop={(e) =>
                                  handleItemDropOnGroup(e, groupIdx, safeIdx)
                                }
                                className={`p-2.5 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 transition-all ${
                                  isDraggingThis
                                    ? "opacity-25 border-dashed border-emerald-500 bg-emerald-50/30"
                                    : item.hidden
                                    ? "bg-slate-100/70 dark:bg-slate-800/40 border-slate-200 dark:border-slate-700 text-slate-400 dark:text-slate-500 opacity-60"
                                    : "bg-white dark:bg-slate-800 border-slate-200/80 dark:border-slate-700/80 hover:border-emerald-400 dark:hover:border-emerald-600 shadow-2xs hover:shadow-sm"
                                }`}
                              >
                                {/* Left Section: Drag Handle, Icon, Name */}
                                <div className="flex items-center gap-2 min-w-0 flex-1">
                                  <div
                                    className="cursor-grab active:cursor-grabbing text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-700 transition shrink-0"
                                    title="টেনে মেনু সাজান"
                                  >
                                    <GripVertical className="w-3.5 h-3.5" />
                                  </div>

                                  <div className="w-7 h-7 rounded-lg bg-slate-100 dark:bg-slate-700/60 flex items-center justify-center text-slate-700 dark:text-slate-300 shrink-0 border border-slate-200/50 dark:border-slate-600/50">
                                    <ItemIcon className="w-3.5 h-3.5" />
                                  </div>

                                  <span
                                    className={`text-xs sm:text-sm font-semibold min-w-0 truncate ${
                                      item.hidden ? "line-through text-slate-400" : "text-slate-900 dark:text-slate-100"
                                    }`}
                                  >
                                    {item.name}
                                  </span>

                                  {item.badge && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-400 font-semibold border border-emerald-200 dark:border-emerald-800 shrink-0">
                                      {item.badge}
                                    </span>
                                  )}
                                </div>

                                {/* Right Section: 1-Click Move, Visibility, Group/Standalone Selector */}
                                <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0 pl-1 sm:pl-0">
                                  <button
                                    type="button"
                                    disabled={safeIdx === 0}
                                    onClick={() => moveItem(groupIdx, safeIdx, "up")}
                                    className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-20 disabled:pointer-events-none transition cursor-pointer"
                                    title="উপরে নিন"
                                  >
                                    <ChevronUp className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={safeIdx === groupItems.length - 1}
                                    onClick={() => moveItem(groupIdx, safeIdx, "down")}
                                    className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-20 disabled:pointer-events-none transition cursor-pointer"
                                    title="নিচে নিন"
                                  >
                                    <ChevronDown className="w-3.5 h-3.5" />
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => toggleItemVisibility(groupIdx, safeIdx)}
                                    className={`p-1 rounded transition cursor-pointer ${
                                      item.hidden
                                        ? "text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                                        : "text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                                    }`}
                                    title={item.hidden ? "মেনু প্রদর্শন করুন" : "মেনু সাইডবার থেকে লুকান"}
                                  >
                                    {item.hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                                  </button>

                                  <select
                                    value={group.id}
                                    onChange={(e) =>
                                      handleMoveItemToDestination(
                                        groupIdx,
                                        safeIdx,
                                        e.target.value
                                      )
                                    }
                                    className="text-[11px] font-medium py-1 px-2 bg-slate-100 dark:bg-slate-700 border border-slate-200 dark:border-slate-600 rounded-lg text-slate-700 dark:text-slate-200 focus:outline-hidden focus:ring-1 focus:ring-emerald-500 cursor-pointer max-w-full sm:max-w-[200px] min-w-0 flex-1 sm:flex-initial"
                                    title="গ্রুপ বদলান অথবা স্বতন্ত্র করুন"
                                  >
                                    <option value={STANDALONE_OPTION_VALUE}>
                                      ★ স্বতন্ত্র মেনু করুন
                                    </option>
                                    {groupBlocks.map((g) => (
                                      <option key={g.id} value={g.id}>
                                        {g.title}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Sticky Full-Page Action Footer */}
        <div className="sticky bottom-3 z-20 p-3.5 sm:p-4 rounded-2xl border border-slate-200/90 dark:border-slate-700/90 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-lg flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleReset}
              className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 transition cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>মূল ডিফল্ট মেনুতে ফেরত যান</span>
            </button>

            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              প্রদর্শিত: <strong>{visibleItemsCount}</strong> / মোট: <strong>{totalItemsCount}</strong>
            </span>
          </div>

          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={navigateBack}
              className="px-4 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold text-xs sm:text-sm rounded-xl hover:bg-slate-100 dark:hover:bg-slate-700 transition cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="flex items-center gap-1.5 px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs sm:text-sm rounded-xl shadow-md shadow-emerald-600/20 transition cursor-pointer active:scale-95"
            >
              {statusToast === "সংরক্ষিত হয়েছে!" ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-white animate-in zoom-in" />
                  <span>সংরক্ষিত হয়েছে!</span>
                </>
              ) : (
                <>
                  <Check className="w-4 h-4" />
                  <span>সংরক্ষণ করুন</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </MenuCustomizerErrorBoundary>
  );
}

export default SidebarMenuCustomizer;
