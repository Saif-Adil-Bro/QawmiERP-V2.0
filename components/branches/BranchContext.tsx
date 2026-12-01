"use client";

import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { ALL_BRANCHES_ID, type BranchRecord, type BranchScope } from "@/lib/branches";
import {
  getBranchesContextAction,
  setSelectedBranchCookieAction,
} from "@/app/actions/branches";

interface BranchContextValue {
  scope: BranchScope | null;
  branches: BranchRecord[];
  activeBranchId: string;
  activeBranchLabel: string;
  canViewAllBranches: boolean;
  isMultiBranch: boolean;
  isLoading: boolean;
  isSwitching: boolean;
  switchBranch: (branchId: string) => Promise<void>;
  refreshBranches: () => Promise<void>;
}

const BranchContext = createContext<BranchContextValue | undefined>(undefined);

export function BranchProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [scope, setScope] = useState<BranchScope | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSwitching, setIsSwitching] = useState(false);
  const fetchedRef = useRef(false);

  const refreshBranches = useCallback(async () => {
    try {
      const res = await getBranchesContextAction();
      if (res.success && res.data) {
        setScope(res.data);
      }
    } catch (err) {
      console.error("Failed to load branches context:", err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (fetchedRef.current) return;
    fetchedRef.current = true;
    refreshBranches();
  }, [refreshBranches]);

  const switchBranch = useCallback(
    async (branchId: string) => {
      setIsSwitching(true);
      try {
        const res = await setSelectedBranchCookieAction(branchId);
        if (res.success) {
          await refreshBranches();
          router.refresh();
        }
      } finally {
        setIsSwitching(false);
      }
    },
    [refreshBranches, router]
  );

  const value: BranchContextValue = {
    scope,
    branches: scope?.branches || [],
    activeBranchId: scope?.activeBranchId || ALL_BRANCHES_ID,
    activeBranchLabel: scope?.activeBranchLabel || "সকল শাখা",
    canViewAllBranches: scope?.canViewAllBranches ?? true,
    isMultiBranch: scope?.isMultiBranch ?? false,
    isLoading,
    isSwitching,
    switchBranch,
    refreshBranches,
  };

  return <BranchContext.Provider value={value}>{children}</BranchContext.Provider>;
}

export function useBranch() {
  const ctx = useContext(BranchContext);
  if (!ctx) {
    return {
      scope: null,
      branches: [] as BranchRecord[],
      activeBranchId: ALL_BRANCHES_ID,
      activeBranchLabel: "সকল শাখা",
      canViewAllBranches: true,
      isMultiBranch: false,
      isLoading: false,
      isSwitching: false,
      switchBranch: async () => {},
      refreshBranches: async () => {},
    };
  }
  return ctx;
}
