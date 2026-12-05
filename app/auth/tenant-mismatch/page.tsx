import SubdomainTenantMismatchNotice from "@/components/auth/SubdomainTenantMismatchNotice";
import { getRequestSubdomainContext } from "@/lib/subdomain-server";

export const dynamic = "force-dynamic";

export default async function SubdomainTenantMismatchPage() {
  const { slug, tenant } = await getRequestSubdomainContext();
  return (
    <SubdomainTenantMismatchNotice
      subdomainMadrasaName={tenant?.madrasaName ?? null}
      slug={slug}
    />
  );
}
