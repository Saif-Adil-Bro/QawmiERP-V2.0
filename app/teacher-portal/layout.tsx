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
  return (
    <PortalOwnerProvider
      owner={`${identity.tenant}:${identity.user.id}:teacher`}
    >
      <TeacherShell
        user={identity.user}
        userData={{
          ...identity.userRow,
          canUseHealth: hasRole(identity, HEALTH_ROLES) && !hasRole(identity, studentRoles),
          role:
            [identity.userRow.role, ...identity.perms.roles].find((r) =>
              teacherRoles.includes(r),
            ) || "teacher",
        }}
      >
        {children}
      </TeacherShell>
    </PortalOwnerProvider>
  );
}
