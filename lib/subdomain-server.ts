import { cache } from "react";
import { headers } from "next/headers";
import {
  classifySubdomainHost,
  extractHostFromHeaders,
  getSubdomainBaseDomain,
  HOST_ROLE_HEADER_NAME,
  parseTenantSubdomain,
  SUBDOMAIN_HEADER_NAME,
  type SubdomainHostRole,
} from "@/lib/subdomain";
import {
  resolveTenantByWebsiteSlug,
  type ResolvedWebsiteSlugTenant,
} from "@/lib/public-website-server";

export interface RequestSubdomainContext {
  slug: string | null;
  tenant: ResolvedWebsiteSlugTenant | null;
}

/**
 * Per-request server helper that returns the classified host role
 * (`"platform" | "signup" | "tenant" | "default"`).
 * Always returns `"default"` when `SUBDOMAIN_BASE_DOMAIN` is unset.
 */
export const getRequestHostRole = cache(async (): Promise<SubdomainHostRole> => {
  const baseDomain = getSubdomainBaseDomain();
  if (!baseDomain) {
    return "default";
  }

  try {
    const reqHeaders = await headers();
    const host = extractHostFromHeaders(reqHeaders);
    const classified = classifySubdomainHost(host, baseDomain);
    if (classified.role !== "default") {
      return classified.role;
    }
    const forwardedRole = reqHeaders.get(HOST_ROLE_HEADER_NAME);
    if (
      forwardedRole === "platform" ||
      forwardedRole === "signup" ||
      forwardedRole === "tenant"
    ) {
      return forwardedRole;
    }
  } catch {
    return "default";
  }

  return "default";
});

/**
 * Per-request server helper that resolves the current request's tenant subdomain
 * (if `SUBDOMAIN_BASE_DOMAIN` is configured and the request host is `<slug>.<baseDomain>`)
 * and looks up the corresponding madrasa via `resolveTenantByWebsiteSlug`.
 *
 * On `platform.<baseDomain>` and `signup.<baseDomain>`, `parseTenantSubdomain`
 * returns `null`, so tenant resolution is skipped completely with zero DB queries.
 */
export const getRequestSubdomainContext = cache(
  async (dbClient?: any): Promise<RequestSubdomainContext> => {
    const baseDomain = getSubdomainBaseDomain();
    if (!baseDomain) {
      return { slug: null, tenant: null };
    }

    let slug: string | null = null;
    try {
      const reqHeaders = await headers();
      const host = extractHostFromHeaders(reqHeaders);
      slug = parseTenantSubdomain(host, baseDomain);
      if (!slug) {
        const forwardedSlug = reqHeaders.get(SUBDOMAIN_HEADER_NAME);
        if (forwardedSlug) {
          slug = parseTenantSubdomain(`${forwardedSlug}.${baseDomain}`, baseDomain);
        }
      }
    } catch {
      return { slug: null, tenant: null };
    }

    if (!slug) {
      return { slug: null, tenant: null };
    }

    try {
      const tenant = await resolveTenantByWebsiteSlug(slug, dbClient);
      return { slug, tenant };
    } catch {
      return { slug, tenant: null };
    }
  }
);

export interface SubdomainTenantMatchResult {
  isSubdomain: boolean;
  matched: boolean;
  slug: string | null;
  subdomainTenant: ResolvedWebsiteSlugTenant | null;
}

/**
 * Verifies that a signed-in user's `sessionMadrasaId` matches the current request's
 * tenant subdomain (when on a tenant subdomain).
 *
 * - On non-subdomain hosts (or when `SUBDOMAIN_BASE_DOMAIN` is unset), returns `matched: true`.
 * - On a tenant subdomain, requires `subdomainTenant.madrasaId === sessionMadrasaId`
 *   with no exemptions (platform admin included).
 */
export async function verifySubdomainTenantMatch(
  sessionMadrasaId: string | null | undefined,
  dbClient?: any
): Promise<SubdomainTenantMatchResult> {
  const { slug, tenant } = await getRequestSubdomainContext(dbClient);
  if (!slug) {
    return {
      isSubdomain: false,
      matched: true,
      slug: null,
      subdomainTenant: null,
    };
  }

  const userTenant = String(sessionMadrasaId || "").trim();
  const targetTenant = String(tenant?.madrasaId || "").trim();
  const matched = Boolean(userTenant && targetTenant && userTenant === targetTenant);

  return {
    isSubdomain: true,
    matched,
    slug,
    subdomainTenant: tenant,
  };
}
