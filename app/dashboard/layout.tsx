export const dynamic = "force-dynamic";

import { ReactNode } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import {webIdentity} from "@/lib/portal/identity";
import { getPortalRedirectUrl } from "@/lib/role-redirect";
import type { AppMode } from "@/components/mode/ModeContext";
import SubdomainTenantMismatchNotice from "@/components/auth/SubdomainTenantMismatchNotice";
import { verifySubdomainTenantMatch } from "@/lib/subdomain-server";
import {
  findFirstAllowedRoute,
  isRouteBlocked,
  MODULE_BLOCKED_PATH,
  normalizePathname,
  REQUEST_PATHNAME_HEADER,
} from "@/lib/module-access";
import { getEffectiveBlockedModulesForUser } from "@/lib/module-access-server";
import DashboardShell from "./DashboardShell";

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  let initialMode: AppMode = "advanced";

  const i=await webIdentity();
  if (!i) redirect('/login');
  const subdomainCheck = await verifySubdomainTenantMatch(i.tenant, i.db);
  if (!subdomainCheck.matched) {
    return (
      <SubdomainTenantMismatchNotice
        subdomainMadrasaName={subdomainCheck.subdomainTenant?.madrasaName ?? null}
        slug={subdomainCheck.slug}
      />
    );
  }
  const target=getPortalRedirectUrl(i.userRow.role,i.perms.roles);
  if(target!=='/dashboard') redirect(target);

  const [moduleAccess, hdrs, cookieStore] = await Promise.all([
    getEffectiveBlockedModulesForUser(i.tenant, i.user.id),
    headers(),
    cookies(),
  ]);
  const effectiveBlocked = moduleAccess.effectiveBlocked;
  const currentPathname = normalizePathname(hdrs.get(REQUEST_PATHNAME_HEADER) || "");

  if (
    effectiveBlocked.length > 0 &&
    currentPathname &&
    currentPathname !== MODULE_BLOCKED_PATH &&
    isRouteBlocked(currentPathname, effectiveBlocked)
  ) {
    if (currentPathname === "/dashboard") {
      const roles = [
        i.userRow?.role,
        i.perms?.profile?.primaryRole,
        ...(i.perms?.roles || []),
      ].filter(Boolean) as string[];
      const permissions = i.perms?.summary?.effectivePermissions || [];
      const firstAllowed = findFirstAllowedRoute(effectiveBlocked, { roles, permissions });
      redirect(firstAllowed || MODULE_BLOCKED_PATH);
    }
    redirect(MODULE_BLOCKED_PATH);
  }

  const cookieMode=cookieStore.get('qawmi_app_mode')?.value;
  const mode=i.user.user_metadata?.app_mode ?? cookieMode;
  if(mode==='basic' || mode==='advanced') initialMode=mode;
  return (
    <DashboardShell
      initialMode={initialMode}
      blockedModules={effectiveBlocked}
      initialSummary={i.perms.summary}
      initialProfile={i.perms.profile}
      initialRoles={i.perms.allRoles}
    >
      {children}
    </DashboardShell>
  );
}

