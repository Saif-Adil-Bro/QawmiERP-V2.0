import PortalOwnerProvider from "@/components/portal/PortalOwnerProvider";
import { redirect } from "next/navigation";
import { webIdentity, hasRole } from "@/lib/portal/identity";
import { studentRoles, teacherRoles } from "@/lib/portal/rules";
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
  const safeUser = {
    id: identity.user.id,
    email: identity.user.email ?? null,
    user_metadata: {
      full_name: identity.user.user_metadata?.full_name ?? null,
      role: identity.user.user_metadata?.role ?? null,
      avatar_url: identity.user.user_metadata?.avatar_url ?? null,
      student_id_code: identity.user.user_metadata?.student_id_code ?? null,
      is_default_password: identity.user.user_metadata?.is_default_password,
    },
  };
  const isDualTeacherPortal = hasRole(identity, studentRoles) && hasRole(identity, teacherRoles);
  const safeUserData = {
    id: identity.userRow.id,
    madrasa_id: identity.tenant,
    full_name: identity.userRow.full_name ?? null,
    photo_url: identity.userRow.photo_url ?? null,
    canSwitchToTeacherPortal: isDualTeacherPortal,
    roles: Array.from(
      new Set([identity.userRow.role, identity.perms.profile.primaryRole, ...identity.perms.roles].filter(Boolean)),
    ),
    role:
      [identity.userRow.role, ...identity.perms.roles].find((r) =>
        studentRoles.includes(r),
      ) || "student",
  };
  return (
    <PortalOwnerProvider
      owner={`${identity.tenant}:${identity.user.id}:student`}
    >
      <PortalShell
        user={safeUser}
        userData={safeUserData}
        showStudentIdPrefix={showStudentIdPrefix}
      >
        {health}
        {children}
      </PortalShell>
    </PortalOwnerProvider>
  );
}
