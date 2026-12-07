export const dynamic = "force-dynamic";

import { webIdentity } from "@/lib/portal/identity";
import { getEffectiveBlockedModulesForUser } from "@/lib/module-access-server";
import { findFirstAllowedRoute } from "@/lib/module-access";
import ModuleBlockedNotice from "@/components/permissions/ModuleBlockedNotice";

export default async function ModuleBlockedPage() {
  const identity = await webIdentity();
  let firstAllowedHref: string | null = null;

  if (identity) {
    const access = await getEffectiveBlockedModulesForUser(identity.tenant, identity.user.id);
    const roles = [
      identity.userRow?.role,
      identity.perms?.profile?.primaryRole,
      ...(identity.perms?.roles || []),
    ].filter(Boolean) as string[];
    const permissions = identity.perms?.summary?.effectivePermissions || [];
    firstAllowedHref = findFirstAllowedRoute(access.effectiveBlocked, { roles, permissions });
  }

  return <ModuleBlockedNotice firstAllowedHref={firstAllowedHref} />;
}
