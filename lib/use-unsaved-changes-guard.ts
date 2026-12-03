"use client";

import { useEffect } from "react";
import { acquireSaveGuard } from "@/lib/save-guard";

/**
 * Holds a single `unsaved:<label>` token in the global save-guard while `isDirty`
 * is true. Automatically releases when `isDirty` turns false or on unmount.
 * DashboardShell's global listeners handle the native beforeunload prompt and
 * in-app navigation confirmation modal.
 */
export function useUnsavedChangesGuard(isDirty: boolean, label: string): void {
  useEffect(() => {
    if (!isDirty) return;
    const normalizedLabel = String(label || "form").trim() || "form";
    const release = acquireSaveGuard(`unsaved:${normalizedLabel}`);
    return () => {
      release();
    };
  }, [isDirty, label]);
}
