"use client";

import React, { createContext, useContext, useMemo } from "react";
import { isNavItemBlocked, isRouteBlocked } from "@/lib/module-access";

interface ModuleAccessContextValue {
  blockedModules: string[];
  blockedSet: ReadonlySet<string>;
  isModuleBlocked: (moduleId: string) => boolean;
  isRouteBlocked: (pathname: string) => boolean;
  isNavItemBlocked: (params: { blockId?: string; itemId?: string; href?: string }) => boolean;
}

const EMPTY_SET: ReadonlySet<string> = new Set();

const ModuleAccessContext = createContext<ModuleAccessContextValue>({
  blockedModules: [],
  blockedSet: EMPTY_SET,
  isModuleBlocked: () => false,
  isRouteBlocked: () => false,
  isNavItemBlocked: () => false,
});

export function ModuleAccessProvider({
  blockedModules = [],
  children,
}: {
  blockedModules?: string[];
  children: React.ReactNode;
}) {
  const value = useMemo<ModuleAccessContextValue>(() => {
    const clean = Array.isArray(blockedModules) ? blockedModules : [];
    const blockedSet = new Set(clean);
    return {
      blockedModules: clean,
      blockedSet,
      isModuleBlocked: (moduleId: string) => blockedSet.has(moduleId),
      isRouteBlocked: (pathname: string) =>
        blockedSet.size > 0 && isRouteBlocked(pathname, blockedSet),
      isNavItemBlocked: (params) =>
        blockedSet.size > 0 && isNavItemBlocked(params, blockedSet),
    };
  }, [blockedModules]);

  return (
    <ModuleAccessContext.Provider value={value}>
      {children}
    </ModuleAccessContext.Provider>
  );
}

export function useModuleAccess() {
  return useContext(ModuleAccessContext);
}
