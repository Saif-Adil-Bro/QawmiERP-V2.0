import PortalOwnerProvider from "@/components/portal/PortalOwnerProvider";
import { redirect } from "next/navigation";
import { webIdentity, hasRole } from "@/lib/portal/identity";
import { studentRoles } from "@/lib/portal/rules";
import SubdomainTenantMismatchNotice from "@/components/auth/SubdomainTenantMismatchNotice";
import { verifySubdomainTenantMatch } from "@/lib/subdomain-server";
import PortalShell from "./PortalShell";
export const dynamic = "force-dynamic";
export default async function Layout({
  children,
  health,
}: {
  children: React.ReactNode;
  health: React.ReactNode;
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
  if (!hasRole(identity, [...studentRoles, "super_admin", "admin", "muhtamim"])) redirect("/dashboard");
  const { getMadrasaShowStudentIdPrefixById } = await import("@/lib/madrasa-prefix-server");
  const showStudentIdPrefix = await getMadrasaShowStudentIdPrefixById(identity.tenant, undefined, identity.db);
  return (
    <PortalOwnerProvider
      owner={`${identity.tenant}:${identity.user.id}:student`}
    >
      <PortalShell
        user={identity.user}
        userData={{
          ...identity.userRow,
          role:
            [identity.userRow.role, ...identity.perms.roles].find((r) =>
              studentRoles.includes(r),
            ) || "student",
        }}
        showStudentIdPrefix={showStudentIdPrefix}
      >
        {health}
        {children}
      </PortalShell>
    </PortalOwnerProvider>
  );
}
