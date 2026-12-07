"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { AlertTriangle, CheckCircle2, HelpCircle, X } from "lucide-react";
import {
  normalizeRoutePath,
  resolvePageHelp,
  type PageHelpEntry,
} from "@/lib/ai/page-help";
import { usePermissions } from "@/components/permissions/PermissionContext";
import { browserSession } from "@/lib/offline-auth";

export const MODULE_INTRO_STORAGE_PREFIX = "qawmi_module_intro_dismissed_v1";

type StorageReader = Pick<Storage, "getItem">;
type StorageReadWriter = Pick<Storage, "getItem" | "setItem">;

function getDefaultStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function getModuleIntroStorageKey(userId?: string | null): string {
  const normalized = typeof userId === "string" ? userId.trim() : "";
  return `${MODULE_INTRO_STORAGE_PREFIX}:${normalized || "anonymous"}`;
}

/**
 * Resolves the page-help entry for ModuleIntro using the single existing
 * page-help resolver (exact -> parent -> fallback).
 * Returns null when the route has no specific entry (matchType === "fallback")
 * so ModuleIntro never renders an empty or generic card on unmapped routes.
 */
export function resolveModuleIntroEntry(
  pathname?: string | null
): PageHelpEntry | null {
  const resolution = resolvePageHelp(pathname);
  if (resolution.matchType === "fallback") return null;
  if (!resolution.entry?.purposeBn?.trim()) return null;
  return resolution.entry;
}

export function readDismissedModuleIntroRoutes(
  userId?: string | null,
  storage?: StorageReader | null
): Set<string> {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return new Set();
  try {
    const raw = store.getItem(getModuleIntroStorageKey(userId));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const routes = parsed
      .filter((item): item is string => typeof item === "string")
      .map((item) => normalizeRoutePath(item))
      .filter(Boolean);
    return new Set(routes);
  } catch {
    return new Set();
  }
}

export function isModuleIntroDismissed(
  userId: string | null | undefined,
  moduleRoute: string,
  storage?: StorageReader | null
): boolean {
  const normRoute = normalizeRoutePath(moduleRoute);
  if (!normRoute) return false;
  return readDismissedModuleIntroRoutes(userId, storage).has(normRoute);
}

export function computeInitialModuleIntroOpen(
  userId: string | null | undefined,
  moduleRoute: string,
  storage?: StorageReader | null
): boolean {
  return !isModuleIntroDismissed(userId, moduleRoute, storage);
}

export function dismissModuleIntro(
  userId: string | null | undefined,
  moduleRoute: string,
  storage?: StorageReadWriter | null
): boolean {
  const normRoute = normalizeRoutePath(moduleRoute);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!normRoute || !store) return false;
  try {
    const next = readDismissedModuleIntroRoutes(userId, store);
    next.add(normRoute);
    store.setItem(getModuleIntroStorageKey(userId), JSON.stringify(Array.from(next)));
    return true;
  } catch {
    return false;
  }
}

export function clearModuleIntroDismissed(
  userId: string | null | undefined,
  moduleRoute: string,
  storage?: StorageReadWriter | null
): boolean {
  const normRoute = normalizeRoutePath(moduleRoute);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!normRoute || !store) return false;
  try {
    const next = readDismissedModuleIntroRoutes(userId, store);
    next.delete(normRoute);
    store.setItem(getModuleIntroStorageKey(userId), JSON.stringify(Array.from(next)));
    return true;
  } catch {
    return false;
  }
}

export interface ModuleIntroProps {
  /** Optional explicit route override; defaults to current pathname via usePathname(). */
  route?: string;
  className?: string;
}

export function ModuleIntro({ route, className = "" }: ModuleIntroProps) {
  const pathname = usePathname();
  const { profile } = usePermissions();

  const effectivePath = route ?? pathname;
  const entry = useMemo(
    () => resolveModuleIntroEntry(effectivePath),
    [effectivePath]
  );

  const [hydrated, setHydrated] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [resolvedUserId, setResolvedUserId] = useState<string>("anonymous");

  useEffect(() => {
    const sessionUserId =
      profile?.userId || browserSession()?.userId || "anonymous";
    setResolvedUserId(sessionUserId);
    if (!entry) {
      setIsOpen(false);
      setHydrated(true);
      return;
    }
    setIsOpen(computeInitialModuleIntroOpen(sessionUserId, entry.route));
    setHydrated(true);
  }, [profile?.userId, entry]);

  if (!entry || !hydrated) {
    return null;
  }

  const tasks = entry.commonTasks.slice(0, 4);
  const warning = entry.commonMistakes[0] || null;

  const handleDismiss = () => {
    dismissModuleIntro(resolvedUserId, entry.route);
    setIsOpen(false);
  };

  const handleReopen = () => {
    setIsOpen(true);
  };

  if (!isOpen) {
    return (
      <div
        data-testid="module-intro-collapsed"
        className={`mb-2 flex justify-end print:hidden ${className}`.trim()}
      >
        <button
          type="button"
          onClick={handleReopen}
          aria-expanded={false}
          aria-label={`${entry.titleBn} পরিচিতি দেখুন`}
          title={`${entry.titleBn} — সংক্ষিপ্ত পরিচিতি দেখুন`}
          data-testid="module-intro-toggle"
          className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200/90 bg-emerald-50/80 px-3 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100/90 transition cursor-pointer shadow-2xs dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300 dark:hover:bg-emerald-900/60 sepia-mode:border-[#D5C9B3] sepia-mode:bg-[#F5EFE6] sepia-mode:text-[#451A03]"
        >
          <HelpCircle className="w-3.5 h-3.5 shrink-0" />
          <span>পরিচিতি</span>
        </button>
      </div>
    );
  }

  return (
    <section
      role="region"
      aria-label={`${entry.titleBn} পরিচিতি`}
      data-testid="module-intro-card"
      data-module-route={entry.route}
      className={`mb-4 rounded-2xl border border-emerald-200/80 bg-gradient-to-br from-emerald-50/75 via-white to-teal-50/40 p-4 shadow-2xs print:hidden dark:border-emerald-900/70 dark:from-emerald-950/35 dark:via-slate-900 dark:to-slate-900 sepia-mode:border-[#E2D6C3] sepia-mode:from-[#F7F1E5] sepia-mode:via-[#FCF8F2] sepia-mode:to-[#F5EFE6] ${className}`.trim()}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="mt-0.5 rounded-xl bg-emerald-100/90 p-1.5 text-emerald-700 shrink-0 dark:bg-emerald-900/60 dark:text-emerald-300 sepia-mode:bg-[#EFE6D8] sepia-mode:text-[#451A03]">
            <HelpCircle className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100 sepia-mode:text-[#2C1A0C]">
                {entry.titleBn}
              </h2>
              <span className="rounded-full bg-emerald-100/90 px-2 py-0.5 text-[10px] font-bold text-emerald-800 border border-emerald-200/80 dark:bg-emerald-900/50 dark:text-emerald-300 dark:border-emerald-800/70">
                সংক্ষিপ্ত পরিচিতি
              </span>
            </div>
            <p
              data-testid="module-intro-purpose"
              className="mt-1 text-xs sm:text-sm text-slate-700 leading-relaxed dark:text-slate-300 sepia-mode:text-[#5A3825]"
            >
              {entry.purposeBn}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleDismiss}
          aria-expanded={true}
          aria-label="পরিচিতি বন্ধ করুন"
          title="বন্ধ করুন (পরে 'পরিচিতি' বোতাম থেকে আবার খুলতে পারবেন)"
          data-testid="module-intro-dismiss"
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200/80 bg-white/80 px-2 py-1 text-[11px] font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800 transition shrink-0 cursor-pointer dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-slate-200"
        >
          <span className="hidden sm:inline">বন্ধ করুন</span>
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {tasks.length > 0 && (
        <ul
          data-testid="module-intro-tasks"
          className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-1.5 pl-0 sm:pl-9"
        >
          {tasks.map((task, idx) => (
            <li
              key={idx}
              className="flex items-start gap-1.5 text-xs text-slate-600 dark:text-slate-300 sepia-mode:text-[#5A3825]"
            >
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <span className="leading-snug">{task}</span>
            </li>
          ))}
        </ul>
      )}

      {warning && (
        <div
          data-testid="module-intro-warning"
          className="mt-3 sm:ml-9 flex items-start gap-2 rounded-xl border border-amber-200/90 bg-amber-50/80 px-3 py-2 text-xs text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200"
        >
          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <span className="leading-snug">
            <strong className="font-bold">সতর্কতা:</strong> {warning}
          </span>
        </div>
      )}
    </section>
  );
}

export default ModuleIntro;
