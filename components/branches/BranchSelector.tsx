"use client";

import { useState, useRef, useEffect } from "react";
import Link from "next/link";
import { Building2, ChevronDown, Check, Settings, Layers, Lock } from "lucide-react";
import { ALL_BRANCHES_ID } from "@/lib/branches";
import { useBranch } from "./BranchContext";

export default function BranchSelector() {
  const {
    scope,
    branches,
    activeBranchId,
    activeBranchLabel,
    canViewAllBranches,
    isMultiBranch,
    isLoading,
    isSwitching,
    switchBranch,
  } = useBranch();

  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  if (isLoading && !scope) {
    return null;
  }

  const isLocked = Boolean(scope?.lockedBranchId);
  const isAll = activeBranchId === ALL_BRANCHES_ID;

  return (
    <div className="relative" ref={dropdownRef} data-testid="branch-selector">
      <button
        type="button"
        onClick={() => setIsOpen((o) => !o)}
        disabled={isSwitching}
        className={`flex items-center gap-1.5 sm:gap-2 p-2 sm:px-3 sm:py-1.5 rounded-xl border text-xs sm:text-sm font-medium transition-all duration-150 shadow-2xs shrink-0 cursor-pointer ${
          isAll && isMultiBranch
            ? "bg-indigo-50 text-indigo-950 border-indigo-200 hover:bg-indigo-100/80 dark:bg-indigo-950/40 dark:text-indigo-200 dark:border-indigo-800"
            : "bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700"
        }`}
        title={`শাখা: ${activeBranchLabel}`}
        aria-expanded={isOpen}
      >
        <Building2 className="w-4 h-4 sm:w-3.5 sm:h-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
        <span className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 hidden lg:inline">
          শাখা:
        </span>
        <span className="font-semibold truncate hidden sm:inline max-w-[120px] md:max-w-[150px]">
          {isSwitching ? "পরিবর্তন হচ্ছে..." : activeBranchLabel}
        </span>
        {isLocked ? (
          <Lock className="w-3 h-3 text-slate-400 shrink-0 hidden sm:inline-block" />
        ) : (
          <ChevronDown
            className={`w-3.5 h-3.5 text-slate-500 transition-transform duration-150 shrink-0 hidden sm:inline-block ${
              isOpen ? "rotate-180" : ""
            }`}
          />
        )}
      </button>

      {isOpen && (
        <div className="absolute right-0 mt-2 w-72 max-w-[calc(100vw-1.5rem)] bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200/90 dark:border-slate-800 py-2 z-50">
          <div className="px-4 py-2 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <div>
              <p className="text-xs font-bold text-slate-800 dark:text-slate-100">
                শাখা নির্বাচন করুন
              </p>
              <p className="text-[10px] text-slate-500 dark:text-slate-400">
                {isLocked
                  ? "আপনার অ্যাকাউন্ট নির্ধারিত শাখায় সীমাবদ্ধ"
                  : "ড্যাশবোর্ড ও রিপোর্টের শাখা স্কোপ পরিবর্তন করুন"}
              </p>
            </div>
            {canViewAllBranches && (
              <Link
                href="/dashboard/settings/branches"
                onClick={() => setIsOpen(false)}
                className="text-xs text-emerald-700 dark:text-emerald-400 hover:underline font-semibold flex items-center gap-1"
              >
                <Settings className="w-3 h-3" />
                <span>পরিচালনা</span>
              </Link>
            )}
          </div>

          <div className="max-h-64 overflow-y-auto p-1.5 space-y-1">
            {canViewAllBranches && isMultiBranch && (
              <button
                type="button"
                onClick={() => {
                  setIsOpen(false);
                  void switchBranch(ALL_BRANCHES_ID);
                }}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-semibold transition cursor-pointer ${
                  isAll
                    ? "bg-indigo-50 text-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-200"
                    : "text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                <span className="flex items-center gap-2">
                  <Layers className="w-3.5 h-3.5 text-indigo-600" />
                  <span>সকল শাখা (All Branches)</span>
                </span>
                {isAll && <Check className="w-4 h-4 text-indigo-600" />}
              </button>
            )}

            {branches.map((branch) => {
              const selected = activeBranchId === branch.id;
              const disabled = isLocked && scope?.lockedBranchId !== branch.id;
              return (
                <button
                  key={branch.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    setIsOpen(false);
                    if (!disabled) void switchBranch(branch.id);
                  }}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-semibold transition ${
                    selected
                      ? "bg-emerald-50 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200"
                      : disabled
                      ? "opacity-40 cursor-not-allowed text-slate-400"
                      : "text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
                  }`}
                >
                  <div className="text-left min-w-0">
                    <div className="truncate flex items-center gap-1.5">
                      <span>{branch.name_bn}</span>
                      {branch.is_main && (
                        <span className="px-1.5 py-0.5 text-[9px] rounded bg-emerald-100 text-emerald-800 font-bold">
                          মূল
                        </span>
                      )}
                    </div>
                    {branch.address && (
                      <div className="text-[10px] text-slate-400 truncate">
                        {branch.address}
                      </div>
                    )}
                  </div>
                  {selected && <Check className="w-4 h-4 text-emerald-600 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
