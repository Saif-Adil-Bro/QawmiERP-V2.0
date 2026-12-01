"use client";

import React from "react";
import { Building2, Layers } from "lucide-react";
import { ALL_BRANCHES_ID } from "@/lib/branches";

interface BranchScopeBadgeProps {
  activeBranchId: string;
  activeBranchLabel: string;
  isMultiBranch: boolean;
}

/**
 * Explicit branch scope indicator rendered on dashboard counters and reports
 * so no metric ever appears without stating which branch scope it covers.
 */
export default function BranchScopeBadge({
  activeBranchId,
  activeBranchLabel,
  isMultiBranch,
}: BranchScopeBadgeProps) {
  const isAll = activeBranchId === ALL_BRANCHES_ID;
  return (
    <div
      data-testid="branch-scope-badge"
      data-branch-scope={activeBranchId}
      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border bg-indigo-50/80 text-indigo-900 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-200 dark:border-indigo-800"
    >
      {isAll && isMultiBranch ? (
        <Layers className="w-3.5 h-3.5 text-indigo-600" />
      ) : (
        <Building2 className="w-3.5 h-3.5 text-indigo-600" />
      )}
      <span>
        শাখা স্কোপ: {isAll && isMultiBranch ? "সকল শাখা (All Branches)" : activeBranchLabel}
      </span>
    </div>
  );
}
