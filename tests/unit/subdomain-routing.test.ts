import { describe, it, expect, afterEach } from "vitest";
import {
  RESERVED_SUBDOMAIN_LABELS,
  SUBDOMAIN_MISMATCH_REWRITE_PATH,
  evaluateSubdomainRequest,
  extractHostFromHeaders,
  getSubdomainBaseDomain,
  isApiPath,
  isSubdomainTenantGuardedPath,
  parseTenantSubdomain,
  resolveSubdomainPublicRewrite,
} from "@/lib/subdomain";
import { resolveTenantByWebsiteSlug } from "@/lib/public-website-server";

describe("FOLLOWUP81 — Subdomain host->tenant resolution & routing decisions", () => {
  const originalEnv = process.env.SUBDOMAIN_BASE_DOMAIN;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.SUBDOMAIN_BASE_DOMAIN;
    } else {
      process.env.SUBDOMAIN_BASE_DOMAIN = originalEnv;
    }
  });

  describe("getSubdomainBaseDomain", () => {
    it("returns null when SUBDOMAIN_BASE_DOMAIN is unset, empty, or whitespace", () => {
      delete process.env.SUBDOMAIN_BASE_DOMAIN;
      expect(getSubdomainBaseDomain()).toBeNull();
      expect(getSubdomainBaseDomain("")).toBeNull();
      expect(getSubdomainBaseDomain("   ")).toBeNull();
      expect(getSubdomainBaseDomain(null)).toBeNull();
    });

    it("reads and normalizes SUBDOMAIN_BASE_DOMAIN when set", () => {
      process.env.SUBDOMAIN_BASE_DOMAIN = "QawmiERP.Shop";
      expect(getSubdomainBaseDomain()).toBe("qawmierp.shop");
      expect(getSubdomainBaseDomain(".qawmierp.shop")).toBe("qawmierp.shop");
      expect(getSubdomainBaseDomain("  qawmierp.shop  ")).toBe("qawmierp.shop");
    });

    it("rejects invalid base domains (localhost, IP, protocol, single label)", () => {
      expect(getSubdomainBaseDomain("localhost")).toBeNull();
      expect(getSubdomainBaseDomain("127.0.0.1")).toBeNull();
      expect(getSubdomainBaseDomain("https://qawmierp.shop")).toBeNull();
      expect(getSubdomainBaseDomain("qawmierp.shop:3000")).toBeNull();
      expect(getSubdomainBaseDomain("qawmierp")).toBeNull();
    });
  });

  describe("parseTenantSubdomain", () => {
    const base = "qawmierp.shop";

    it("resolves valid single-label tenant subdomains (lowercasing and stripping port)", () => {
      expect(parseTenantSubdomain("muse-test.qawmierp.shop", base)).toBe("muse-test");
      expect(parseTenantSubdomain("MUSE-TEST.QawmiERP.SHOP", base)).toBe("muse-test");
      expect(parseTenantSubdomain("muse-test.qawmierp.shop:3000", base)).toBe("muse-test");
      expect(parseTenantSubdomain("darul-uloom-2026.qawmierp.shop:443", base)).toBe(
        "darul-uloom-2026"
      );
    });

    it("returns null for all reserved subdomain labels", () => {
      const reserved = ["www", "mail", "ftp", "api", "app", "admin", "static", "assets"];
      for (const label of reserved) {
        expect(RESERVED_SUBDOMAIN_LABELS.has(label)).toBe(true);
        expect(parseTenantSubdomain(`${label}.qawmierp.shop`, base)).toBeNull();
        expect(parseTenantSubdomain(`${label.toUpperCase()}.qawmierp.shop:8080`, base)).toBeNull();
      }
    });

    it("returns null for apex domain, multi-label subdomains, IPs, localhost, and other domains", () => {
      // Apex
      expect(parseTenantSubdomain("qawmierp.shop", base)).toBeNull();
      expect(parseTenantSubdomain("qawmierp.shop:3000", base)).toBeNull();

      // Multi-label
      expect(parseTenantSubdomain("a.b.qawmierp.shop", base)).toBeNull();
      expect(parseTenantSubdomain("portal.muse-test.qawmierp.shop", base)).toBeNull();

      // IP addresses & localhost
      expect(parseTenantSubdomain("127.0.0.1", base)).toBeNull();
      expect(parseTenantSubdomain("127.0.0.1:3000", base)).toBeNull();
      expect(parseTenantSubdomain("192.168.1.10", base)).toBeNull();
      expect(parseTenantSubdomain("[::1]:3000", base)).toBeNull();
      expect(parseTenantSubdomain("localhost", base)).toBeNull();
      expect(parseTenantSubdomain("localhost:3000", base)).toBeNull();
      expect(parseTenantSubdomain("muse-test.localhost", base)).toBeNull();

      // Other domains & suffix traps
      expect(parseTenantSubdomain("muse-test.example.com", base)).toBeNull();
      expect(parseTenantSubdomain("fakeqawmierp.shop", base)).toBeNull();
      expect(parseTenantSubdomain("muse-test.fakeqawmierp.shop", base)).toBeNull();
      expect(parseTenantSubdomain("qawmierp-production.up.railway.app", base)).toBeNull();
    });

    it("returns null for malformed hosts or when baseDomain is null/empty", () => {
      expect(parseTenantSubdomain("-muse.qawmierp.shop", base)).toBeNull();
      expect(parseTenantSubdomain("muse-.qawmierp.shop", base)).toBeNull();
      expect(parseTenantSubdomain("muse_test.qawmierp.shop", base)).toBeNull();
      expect(parseTenantSubdomain(".qawmierp.shop", base)).toBeNull();
      expect(parseTenantSubdomain("..qawmierp.shop", base)).toBeNull();
      expect(parseTenantSubdomain("muse test.qawmierp.shop", base)).toBeNull();
      expect(parseTenantSubdomain("https://muse-test.qawmierp.shop", base)).toBeNull();
      expect(parseTenantSubdomain("muse-test.qawmierp.shop/login", base)).toBeNull();
      expect(parseTenantSubdomain("muse-test.qawmierp.shop:abc", base)).toBeNull();
      expect(parseTenantSubdomain("muse-test.qawmierp.shop:99999", base)).toBeNull();

      // Disabled / inert when baseDomain is unset
      expect(parseTenantSubdomain("muse-test.qawmierp.shop", null)).toBeNull();
      expect(parseTenantSubdomain("muse-test.qawmierp.shop", "")).toBeNull();
    });
  });

  describe("extractHostFromHeaders", () => {
    it("prefers x-forwarded-host (first entry if comma-separated) and falls back to host", () => {
      const h1 = new Headers({
        "x-forwarded-host": "muse-test.qawmierp.shop, internal.proxy.local",
        host: "internal.proxy.local",
      });
      expect(extractHostFromHeaders(h1)).toBe("muse-test.qawmierp.shop");

      const h2 = new Headers({ host: "muse-test.qawmierp.shop:3000" });
      expect(extractHostFromHeaders(h2)).toBe("muse-test.qawmierp.shop:3000");
    });
  });

  describe("resolveSubdomainPublicRewrite", () => {
    it("rewrites root and all public-website paths to /s/<slug>...", () => {
      expect(resolveSubdomainPublicRewrite("/", "muse-test")).toBe("/s/muse-test");
      expect(resolveSubdomainPublicRewrite("/notices", "muse-test")).toBe(
        "/s/muse-test/notices"
      );
      expect(resolveSubdomainPublicRewrite("/notice/notice-123", "muse-test")).toBe(
        "/s/muse-test/notice/notice-123"
      );
      expect(resolveSubdomainPublicRewrite("/ifta", "muse-test")).toBe("/s/muse-test/ifta");
      expect(resolveSubdomainPublicRewrite("/gallery", "muse-test")).toBe(
        "/s/muse-test/gallery"
      );
      expect(resolveSubdomainPublicRewrite("/teachers", "muse-test")).toBe(
        "/s/muse-test/teachers"
      );
      expect(resolveSubdomainPublicRewrite("/students", "muse-test")).toBe(
        "/s/muse-test/students"
      );
      expect(resolveSubdomainPublicRewrite("/p/admission-info", "muse-test")).toBe(
        "/s/muse-test/p/admission-info"
      );
    });

    it("never rewrites /s/*, /api/*, /login, /dashboard, /portal, or /teacher-portal", () => {
      expect(resolveSubdomainPublicRewrite("/s/muse-test", "muse-test")).toBeNull();
      expect(resolveSubdomainPublicRewrite("/s/other-madrasa/notices", "muse-test")).toBeNull();
      expect(resolveSubdomainPublicRewrite("/api/payments/sslcommerz/ipn", "muse-test")).toBeNull();
      expect(resolveSubdomainPublicRewrite("/login", "muse-test")).toBeNull();
      expect(resolveSubdomainPublicRewrite("/dashboard", "muse-test")).toBeNull();
      expect(resolveSubdomainPublicRewrite("/portal", "muse-test")).toBeNull();
      expect(resolveSubdomainPublicRewrite("/teacher-portal", "muse-test")).toBeNull();
    });
  });

  describe("evaluateSubdomainRequest (middleware & tenant-match guard decision logic)", () => {
    const baseDomain = "qawmierp.shop";
    const tenantHost = "muse-test.qawmierp.shop";
    const tenantMadrasaId = "1a61e28a-0935-4b77-a478-23cdb2bfb3be";
    const otherMadrasaId = "99999999-0000-4000-8000-000000000000";

    it("is completely inert when baseDomain is null or host is non-subdomain", () => {
      expect(
        evaluateSubdomainRequest({
          host: tenantHost,
          baseDomain: null,
          pathname: "/",
        })
      ).toEqual({ action: "pass", slug: null });

      expect(
        evaluateSubdomainRequest({
          host: "qawmierp.shop",
          baseDomain,
          pathname: "/dashboard",
          sessionMadrasaId: otherMadrasaId,
          subdomainMadrasaId: tenantMadrasaId,
        })
      ).toEqual({ action: "pass", slug: null });

      expect(
        evaluateSubdomainRequest({
          host: "www.qawmierp.shop",
          baseDomain,
          pathname: "/",
        })
      ).toEqual({ action: "pass", slug: null });
    });

    it("rewrites public website paths on a tenant subdomain", () => {
      expect(
        evaluateSubdomainRequest({
          host: tenantHost,
          baseDomain,
          pathname: "/",
        })
      ).toEqual({
        action: "rewrite-public",
        slug: "muse-test",
        rewritePath: "/s/muse-test",
      });

      expect(
        evaluateSubdomainRequest({
          host: tenantHost,
          baseDomain,
          pathname: "/notice/n-42",
        })
      ).toEqual({
        action: "rewrite-public",
        slug: "muse-test",
        rewritePath: "/s/muse-test/notice/n-42",
      });

      expect(
        evaluateSubdomainRequest({
          host: tenantHost,
          baseDomain,
          pathname: "/p/rules",
        })
      ).toEqual({
        action: "rewrite-public",
        slug: "muse-test",
        rewritePath: "/s/muse-test/p/rules",
      });
    });

    it("NEVER rewrites or blocks /api/* routes (including SSLCommerz callbacks/IPN, webhooks, cron)", () => {
      const apiPaths = [
        "/api/payments/sslcommerz/success",
        "/api/payments/sslcommerz/fail",
        "/api/payments/sslcommerz/cancel",
        "/api/payments/sslcommerz/ipn",
        "/api/webhooks/payment",
        "/api/cron/daily",
        "/api/auth/login",
      ];

      for (const pathname of apiPaths) {
        expect(isApiPath(pathname)).toBe(true);
        expect(isSubdomainTenantGuardedPath(pathname)).toBe(false);
        expect(
          evaluateSubdomainRequest({
            host: tenantHost,
            baseDomain,
            pathname,
            sessionMadrasaId: otherMadrasaId,
            subdomainMadrasaId: tenantMadrasaId,
          })
        ).toEqual({ action: "pass", slug: "muse-test" });
      }
    });

    it("passes through canonical /s/<slug>, /login, and mismatch notice routes on any host", () => {
      for (const pathname of [
        "/s/muse-test",
        "/s/muse-test/notices",
        "/s/other-slug",
        "/login",
        SUBDOMAIN_MISMATCH_REWRITE_PATH,
      ]) {
        expect(
          evaluateSubdomainRequest({
            host: tenantHost,
            baseDomain,
            pathname,
            sessionMadrasaId: otherMadrasaId,
            subdomainMadrasaId: tenantMadrasaId,
          })
        ).toEqual({ action: "pass", slug: "muse-test" });
      }
    });

    it("allows /dashboard, /portal, /teacher-portal, and /platform when signed-in tenant matches subdomain tenant", () => {
      for (const pathname of [
        "/dashboard",
        "/dashboard/students",
        "/portal",
        "/portal/fees",
        "/teacher-portal",
        "/teacher-portal/attendance",
        "/platform",
      ]) {
        expect(
          evaluateSubdomainRequest({
            host: tenantHost,
            baseDomain,
            pathname,
            sessionMadrasaId: tenantMadrasaId,
            subdomainMadrasaId: tenantMadrasaId,
          })
        ).toEqual({ action: "pass", slug: "muse-test" });
      }
    });

    it("blocks /dashboard, /portal, /teacher-portal, and /platform with mismatch-block when signed-in tenant does not match subdomain tenant (or slug is unknown)", () => {
      for (const pathname of [
        "/dashboard",
        "/dashboard/settings/website",
        "/portal",
        "/portal/fees",
        "/teacher-portal",
        "/teacher-portal/exams",
        "/platform",
        "/platform/madrasas",
      ]) {
        // Mismatched tenant
        expect(
          evaluateSubdomainRequest({
            host: tenantHost,
            baseDomain,
            pathname,
            sessionMadrasaId: otherMadrasaId,
            subdomainMadrasaId: tenantMadrasaId,
          })
        ).toEqual({
          action: "mismatch-block",
          slug: "muse-test",
          rewritePath: SUBDOMAIN_MISMATCH_REWRITE_PATH,
        });

        // Unknown subdomain slug (subdomainMadrasaId is null)
        expect(
          evaluateSubdomainRequest({
            host: "unknown-madrasa.qawmierp.shop",
            baseDomain,
            pathname,
            sessionMadrasaId: tenantMadrasaId,
            subdomainMadrasaId: null,
          })
        ).toEqual({
          action: "mismatch-block",
          slug: "unknown-madrasa",
          rewritePath: SUBDOMAIN_MISMATCH_REWRITE_PATH,
        });
      }
    });
  });

  describe("resolveTenantByWebsiteSlug", () => {
    it("resolves madrasaId and madrasaName from madrasa_settings by slug", async () => {
      const mockDb = {
        from(table: string) {
          if (table === "madrasa_settings") {
            return {
              select() {
                return {
                  eq() {
                    return {
                      async eq() {
                        return {
                          data: [
                            {
                              madrasa_id: "1a61e28a-0935-4b77-a478-23cdb2bfb3be",
                              setting_value: {
                                enabled: true,
                                slug: "muse-test",
                              },
                            },
                          ],
                          error: null,
                        };
                      },
                    };
                  },
                };
              },
            };
          }
          if (table === "madrasas") {
            return {
              select() {
                return {
                  eq() {
                    return {
                      async maybeSingle() {
                        return {
                          data: {
                            id: "1a61e28a-0935-4b77-a478-23cdb2bfb3be",
                            name: "মাদ্রাসাতুল মুসলিমিন",
                            is_active: true,
                          },
                          error: null,
                        };
                      },
                    };
                  },
                };
              },
            };
          }
          throw new Error(`Unexpected table: ${table}`);
        },
      };

      const resolved = await resolveTenantByWebsiteSlug("muse-test", mockDb);
      expect(resolved).toEqual({
        madrasaId: "1a61e28a-0935-4b77-a478-23cdb2bfb3be",
        madrasaName: "মাদ্রাসাতুল মুসলিমিন",
        slug: "muse-test",
        enabled: true,
      });

      const unknown = await resolveTenantByWebsiteSlug("nonexistent-slug", mockDb);
      expect(unknown).toBeNull();
    });
  });
});
