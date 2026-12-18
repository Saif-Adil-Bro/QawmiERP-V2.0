import PortalOwnerProvider from "@/components/portal/PortalOwnerProvider";
import { redirect } from "next/navigation";
import { webIdentity, hasRole } from "@/lib/portal/identity";
import { HEALTH_ROLES } from "@/lib/student-health/model";
import { teacherRoles, studentRoles } from "@/lib/portal/rules";
import SubdomainTenantMismatchNotice from "@/components/auth/SubdomainTenantMismatchNotice";
import { verifySubdomainTenantMatch } from "@/lib/subdomain-server";
import TeacherShell from "./TeacherShell";
export const dynamic = "force-dynamic";
export default async function Layout({
  children,
}: {
  children: React.ReactNode;
}) {
  const identity = await webIdentity();
  if (!identity) redirect("/login");
  const subdomainCheck = await verifySubdomainTenantMatch(identity.tenant, identity.db);
  if (!subdomainCheck.matched) {
    return (
      <SubdomainTenantMismatchNotice
        subdomainMadrasaName={subdomainCheck.subdomainTenant?.madrasaName ?? null}
        slug={subdomainCheck.slug}
      />
    );
  }
  if (!hasRole(identity, [...teacherRoles, "super_admin", "admin", "muhtamim"])) redirect("/dashboard");
  const safeUser = {
    id: identity.user.id,
    email: identity.user.email ?? null,
    user_metadata: {
      full_name: identity.user.user_metadata?.full_name ?? null,
      role: identity.user.user_metadata?.role ?? null,
    },
  };
  const isDualStudentPortal = hasRole(identity, teacherRoles) && hasRole(identity, studentRoles);
  const safeUserData = {
    id: identity.userRow.id,
    madrasa_id: identity.tenant,
    full_name: identity.userRow.full_name ?? null,
    canUseHealth:
      hasRole(identity, HEALTH_ROLES) &&
      (!hasRole(identity, studentRoles) || hasRole(identity, teacherRoles)),
    canSwitchToStudentPortal: isDualStudentPortal,
    roles: Array.from(
      new Set([identity.userRow.role, identity.perms.profile.primaryRole, ...identity.perms.roles].filter(Boolean)),
    ),
    role:
      [identity.userRow.role, ...identity.perms.roles].find((r) =>
        teacherRoles.includes(r),
      ) || "teacher",
  };
  return (
    <PortalOwnerProvider
      owner={`${identity.tenant}:${identity.user.id}:teacher`}
    >
      <TeacherShell user={safeUser} userData={safeUserData}>
        {children}
      </TeacherShell>
    </PortalOwnerProvider>
  );
}
