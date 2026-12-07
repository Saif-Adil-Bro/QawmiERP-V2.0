"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import {
  EffectivePermissionSummary,
  UserSecurityProfile,
  RoleDefinition,
  DEFAULT_SYSTEM_ROLES,
  calculateEffectivePermissions,
  canUserAccessRecord,
  AccessCheckContext,
} from "@/lib/permissions";
import { getCurrentUserPermissions } from "@/app/actions/permissions";

interface PermissionContextType {
  summary: EffectivePermissionSummary | null;
  profile: UserSecurityProfile | null;
  allRoles: RoleDefinition[];
  loading: boolean;
  refreshPermissions: () => Promise<void>;
  hasPermission: (permissionId: string) => boolean;
  hasAnyPermission: (permissionIds: string[]) => boolean;
  hasAllPermissions: (permissionIds: string[]) => boolean;
  canAccess: (permissionId: string, context?: AccessCheckContext) => boolean;
}

const PermissionContext = createContext<PermissionContextType>({
  summary: null,
  profile: null,
  allRoles: DEFAULT_SYSTEM_ROLES,
  loading: true,
  refreshPermissions: async () => {},
  hasPermission: () => false,
  hasAnyPermission: () => false,
  hasAllPermissions: () => false,
  canAccess: () => false,
});

export function PermissionProvider({
  children,
  initialSummary = null,
  initialProfile = null,
  initialRoles = DEFAULT_SYSTEM_ROLES,
}: {
  children: React.ReactNode;
  initialSummary?: EffectivePermissionSummary | null;
  initialProfile?: UserSecurityProfile | null;
  initialRoles?: RoleDefinition[];
}) {
  const [summary, setSummary] = useState<EffectivePermissionSummary | null>(initialSummary);
  const [profile, setProfile] = useState<UserSecurityProfile | null>(initialProfile);
  const [allRoles, setAllRoles] = useState<RoleDefinition[]>(initialRoles);
  const [loading, setLoading] = useState(!initialSummary || !initialProfile);

  // Keep state and localStorage aligned whenever server-verified props arrive or change (e.g. user switch)
  useEffect(() => {
    if (initialSummary && initialProfile) {
      setSummary(initialSummary);
      setProfile(initialProfile);
      setAllRoles(initialRoles || DEFAULT_SYSTEM_ROLES);
      setLoading(false);
      if (typeof window !== "undefined") {
        try {
          localStorage.setItem("qawmi_perm_summary", JSON.stringify(initialSummary));
          localStorage.setItem("qawmi_perm_profile", JSON.stringify(initialProfile));
        } catch {
          // Ignore quota errors
        }
      }
      return;
    }

    // Without server-verified props, never flash an unverified previous user from localStorage.
    // Only use cached permissions while strictly offline (so offline portal/PWA stays usable).
    if (typeof window !== "undefined" && typeof navigator !== "undefined" && navigator.onLine === false) {
      try {
        const cachedSummary = localStorage.getItem("qawmi_perm_summary");
        const cachedProfile = localStorage.getItem("qawmi_perm_profile");
        if (cachedSummary && cachedProfile) {
          const parsedSummary = JSON.parse(cachedSummary);
          const parsedProfile = JSON.parse(cachedProfile);
          if (parsedSummary && parsedProfile) {
            setSummary(parsedSummary);
            setProfile(parsedProfile);
            setLoading(false);
          }
        }
      } catch {
        // Ignore JSON parse errors
      }
    }
  }, [initialSummary, initialProfile, initialRoles]);

  const fetchPermissions = async () => {
    try {
      const res = await getCurrentUserPermissions();
      if (res.summary && res.profile) {
        setSummary(res.summary);
        setProfile(res.profile);
        setAllRoles(res.allRoles || DEFAULT_SYSTEM_ROLES);
        if (typeof window !== "undefined") {
          try {
            localStorage.setItem("qawmi_perm_summary", JSON.stringify(res.summary));
            localStorage.setItem("qawmi_perm_profile", JSON.stringify(res.profile));
          } catch {
            // Ignore quota errors
          }
        }
      } else {
        setSummary(null);
        setProfile(null);
        if (typeof window !== "undefined") {
          try {
            localStorage.removeItem("qawmi_perm_summary");
            localStorage.removeItem("qawmi_perm_profile");
          } catch {
            // Ignore storage errors
          }
        }
      }
    } catch (err) {
      console.error("Error loading permissions context:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPermissions();
  }, [initialProfile?.userId]);

  const hasPermission = (permissionId: string): boolean => {
    if (!summary) return false;
    if (summary.status === "SUSPENDED" || summary.status === "DISABLED") return false;
    if (summary.roles.includes("super_admin")) return true;
    return summary.effectivePermissions.includes(permissionId);
  };

  const hasAnyPermission = (permissionIds: string[]): boolean => {
    if (!summary) return false;
    if (summary.status === "SUSPENDED" || summary.status === "DISABLED") return false;
    if (summary.roles.includes("super_admin")) return true;
    return permissionIds.some((p) => summary.effectivePermissions.includes(p));
  };

  const hasAllPermissions = (permissionIds: string[]): boolean => {
    if (!summary) return false;
    if (summary.status === "SUSPENDED" || summary.status === "DISABLED") return false;
    if (summary.roles.includes("super_admin")) return true;
    return permissionIds.every((p) => summary.effectivePermissions.includes(p));
  };

  const canAccess = (permissionId: string, context?: AccessCheckContext): boolean => {
    if (!summary || !profile) return false;
    if (summary.status === "SUSPENDED" || summary.status === "DISABLED") return false;
    return canUserAccessRecord(summary, profile, permissionId, context);
  };

  return (
    <PermissionContext.Provider
      value={{
        summary,
        profile,
        allRoles,
        loading,
        refreshPermissions: fetchPermissions,
        hasPermission,
        hasAnyPermission,
        hasAllPermissions,
        canAccess,
      }}
    >
      {children}
    </PermissionContext.Provider>
  );
}

export function usePermissions() {
  return useContext(PermissionContext);
}
