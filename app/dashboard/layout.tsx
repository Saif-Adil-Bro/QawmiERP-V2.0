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
import { getMadrasaSubscriptionBundle } from "@/lib/subscription-server";
import {
  buildSubscriptionWhatsAppUrl,
  canSeeSubscriptionBanner,
  type DashboardSubscriptionBannerData,
} from "@/lib/subscription";
import { parseWebsiteSummary } from "@/lib/platform-admin";
import DashboardShell from "./DashboardShell";

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  let initialMode: AppMode = "advanced";

  const i=await webIdentity();
  if (!i) redirect('/login');
  const [subdomainCheck, moduleAccess, subBundle, hdrs, cookieStore] = await Promise.all([
    verifySubdomainTenantMatch(i.tenant, i.db),
    getEffectiveBlockedModulesForUser(i.tenant, i.user.id),
    getMadrasaSubscriptionBundle(i.tenant).catch(() => null),
    headers(),
    cookies(),
  ]);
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

  const effectiveBlocked = moduleAccess.effectiveBlocked;
  const currentPathname = normalizePathname(hdrs.get(REQUEST_PATHNAME_HEADER) || "");
  const allUserRoles = [
    i.userRow?.role,
    i.perms?.profile?.primaryRole,
    ...(i.perms?.roles || []),
  ].filter(Boolean) as string[];

  if (
    effectiveBlocked.length > 0 &&
    currentPathname &&
    currentPathname !== MODULE_BLOCKED_PATH &&
    isRouteBlocked(currentPathname, effectiveBlocked)
  ) {
    if (currentPathname === "/dashboard") {
      const permissions = i.perms?.summary?.effectivePermissions || [];
      const firstAllowed = findFirstAllowedRoute(effectiveBlocked, {
        roles: allUserRoles,
        permissions,
      });
      redirect(firstAllowed || MODULE_BLOCKED_PATH);
    }
    redirect(MODULE_BLOCKED_PATH);
  }

  // Batch 29B (Spec §4.1): Compute subscription banner ONLY for admin roles
  // (muhtamim/admin/super_admin) when an active banner exists.
  // Never shown for free, lifetime, normal paid, or bypassed tenants.
  let subscriptionBanner: DashboardSubscriptionBannerData | null = null;
  if (subBundle?.effective.banner && canSeeSubscriptionBanner(allUserRoles)) {
    let madrasaName = subdomainCheck.subdomainTenant?.madrasaName || null;
    let websiteSlug = subdomainCheck.slug || null;
    if (!madrasaName || !websiteSlug) {
      try {
        const [mRes, wsRes] = await Promise.all([
          !madrasaName
            ? i.db.from("madrasas").select("name").eq("id", i.tenant).maybeSingle()
            : Promise.resolve({ data: null }),
          !websiteSlug
            ? i.db
                .from("madrasa_settings")
                .select("setting_value")
                .eq("madrasa_id", i.tenant)
                .eq("namespace", "website")
                .eq("setting_key", "public_website_config")
                .maybeSingle()
            : Promise.resolve({ data: null }),
        ]);
        if (!madrasaName && mRes?.data?.name) madrasaName = String(mRes.data.name);
        if (!websiteSlug && wsRes?.data?.setting_value) {
          websiteSlug = parseWebsiteSummary(wsRes.data.setting_value).slug;
        }
      } catch {
        // Best-effort metadata for WhatsApp pre-filled text
      }
    }
    subscriptionBanner = {
      level: subBundle.effective.banner.level,
      phase: subBundle.effective.phase,
      access: subBundle.effective.access,
      messageBn: subBundle.effective.banner.messageBn,
      whatsappUrl: buildSubscriptionWhatsAppUrl(
        subBundle.settings.whatsappNumber,
        madrasaName,
        websiteSlug
      ),
      whatsappNumber: subBundle.settings.whatsappNumber,
      contactHoursBn: subBundle.settings.contactHoursBn,
    };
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
      subscriptionBanner={subscriptionBanner}
    >
      {children}
    </DashboardShell>
  );
}

