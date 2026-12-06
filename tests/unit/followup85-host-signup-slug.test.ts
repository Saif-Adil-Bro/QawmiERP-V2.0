import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  classifySubdomainHost,
  evaluateSpecialHostRequest,
  getPlatformHostUrl,
  getSignupHostUrl,
  getTenantSubdomainUrl,
  parseTenantSubdomain,
  PLATFORM_LOGIN_INTERNAL_PATH,
  PLATFORM_NOT_FOUND_INTERNAL_PATH,
  RESERVED_SUBDOMAIN_LABELS,
  resolveSignupRedirectTarget,
  SIGNUP_PORTAL_INTERNAL_PATH,
} from "@/lib/subdomain";
import {
  buildSlugSuggestionCandidates,
  RESERVED_WEBSITE_SLUGS,
  validateWebsiteSlug,
} from "@/lib/public-website";
import { isWebsiteSlugAvailable } from "@/lib/public-website-server";
import {
  isDuplicateSignupApplication,
  SIGNUP_APPLICATION_SUBMITTED_BN,
  validateSignupApplicationInput,
} from "@/lib/signup-applications";
import {
  approveSignupApplication,
  rejectSignupApplication,
  submitMadrasaSignupApplication,
} from "@/lib/signup-applications-server";
import type { PlatformAdminActor } from "@/lib/platform-admin";

const mocks = vi.hoisted(() => ({
  requirePlatformAdmin: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/platform-admin-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform-admin-server")>();
  return {
    ...actual,
    requirePlatformAdmin: mocks.requirePlatformAdmin,
  };
});

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  approveSignupApplicationAction,
  rejectSignupApplicationAction,
} from "@/app/actions/platform-applications";

function makeFakeDb(initial: {
  websiteSlugs?: Array<{ madrasa_id: string; slug: string }>;
  applications?: Array<Record<string, any>>;
}) {
  const state = {
    websiteRows: (initial.websiteSlugs || []).map((w) => ({
      madrasa_id: w.madrasa_id,
      setting_value: { slug: w.slug, enabled: true },
    })),
    applications: [...(initial.applications || [])],
    touchedTables: [] as string[],
    madrasasInserted: 0,
    usersInserted: 0,
    authUsersCreated: 0,
  };

  const makeBuilder = (table: string) => {
    state.touchedTables.push(table);
    let filterEq: Record<string, any> = {};
    let isSingle = false;
    let isMaybeSingle = false;

    const executeSelect = () => {
      if (table === "madrasa_settings") {
        return { data: state.websiteRows, error: null };
      }
      if (table === "madrasa_signup_applications") {
        let rows = [...state.applications];
        for (const [k, v] of Object.entries(filterEq)) {
          rows = rows.filter((r) => r[k] === v);
        }
        if (isSingle || isMaybeSingle) {
          return { data: rows[0] ?? null, error: null };
        }
        return { data: rows, error: null };
      }
      return { data: [], error: null };
    };

    const builder: any = {
      select() {
        return builder;
      },
      eq(col: string, val: any) {
        filterEq[col] = val;
        return builder;
      },
      order() {
        return builder;
      },
      limit() {
        return builder;
      },
      single() {
        isSingle = true;
        return Promise.resolve(executeSelect());
      },
      maybeSingle() {
        isMaybeSingle = true;
        return Promise.resolve(executeSelect());
      },
      insert(payload: any) {
        if (table === "madrasas") state.madrasasInserted += 1;
        if (table === "users") state.usersInserted += 1;
        if (table === "madrasa_signup_applications") {
          const row = {
            id: `app-${state.applications.length + 1}`,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...payload,
          };
          state.applications.push(row);
          return {
            select() {
              return {
                single() {
                  return Promise.resolve({ data: { id: row.id }, error: null });
                },
              };
            },
          };
        }
        return Promise.resolve({ data: payload, error: null });
      },
      update(patch: any) {
        return {
          eq(col: string, val: any) {
            if (table === "madrasa_signup_applications") {
              for (const row of state.applications) {
                if (row[col] === val) Object.assign(row, patch);
              }
            }
            return Promise.resolve({ data: null, error: null });
          },
        };
      },
      then(resolve: any, reject: any) {
        return Promise.resolve(executeSelect()).then(resolve, reject);
      },
    };
    return builder;
  };

  return {
    state,
    db: {
      from: (table: string) => makeBuilder(table),
      auth: {
        admin: {
          createUser: vi.fn(async () => {
            state.authUsersCreated += 1;
            return { data: { user: { id: "u-created" } }, error: null };
          }),
        },
      },
    },
  };
}

const PLATFORM_ACTOR: PlatformAdminActor = {
  userId: "platform-admin-1",
  email: "director@qawmierp.shop",
  fullName: "Platform Director",
  madrasaId: "madrasa-hq",
};

describe("FOLLOWUP85 — Host classification, signup isolation, platform isolation", () => {
  const originalBaseDomain = process.env.SUBDOMAIN_BASE_DOMAIN;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (originalBaseDomain === undefined) {
      delete process.env.SUBDOMAIN_BASE_DOMAIN;
    } else {
      process.env.SUBDOMAIN_BASE_DOMAIN = originalBaseDomain;
    }
  });

  it("reserves both 'platform' and 'signup' in subdomain labels and website slugs", () => {
    expect(RESERVED_SUBDOMAIN_LABELS.has("platform")).toBe(true);
    expect(RESERVED_SUBDOMAIN_LABELS.has("signup")).toBe(true);
    expect(RESERVED_WEBSITE_SLUGS.has("platform")).toBe(true);
    expect(RESERVED_WEBSITE_SLUGS.has("signup")).toBe(true);

    expect(parseTenantSubdomain("platform.qawmierp.shop", "qawmierp.shop")).toBeNull();
    expect(parseTenantSubdomain("signup.qawmierp.shop", "qawmierp.shop")).toBeNull();
    expect(parseTenantSubdomain("muse-test.qawmierp.shop", "qawmierp.shop")).toBe(
      "muse-test"
    );

    expect(validateWebsiteSlug("platform").valid).toBe(false);
    expect(validateWebsiteSlug("signup").valid).toBe(false);
  });

  it("classifies platform, signup, tenant, apex, and railway hosts accurately", () => {
    expect(classifySubdomainHost("platform.qawmierp.shop", "qawmierp.shop")).toEqual({
      role: "platform",
      slug: null,
    });
    expect(classifySubdomainHost("signup.qawmierp.shop", "qawmierp.shop")).toEqual({
      role: "signup",
      slug: null,
    });
    expect(classifySubdomainHost("muse-test.qawmierp.shop", "qawmierp.shop")).toEqual({
      role: "tenant",
      slug: "muse-test",
    });
    expect(classifySubdomainHost("qawmierp.shop", "qawmierp.shop")).toEqual({
      role: "default",
      slug: null,
    });
    expect(classifySubdomainHost("qawmierp.up.railway.app", "qawmierp.shop")).toEqual({
      role: "default",
      slug: null,
    });
    // Completely inert when baseDomain is unset
    expect(classifySubdomainHost("platform.qawmierp.shop", null)).toEqual({
      role: "default",
      slug: null,
    });
    expect(classifySubdomainHost("signup.qawmierp.shop", null)).toEqual({
      role: "default",
      slug: null,
    });
  });

  it("resolves /signup and /register redirect targets dynamically from SUBDOMAIN_BASE_DOMAIN", () => {
    expect(resolveSignupRedirectTarget("qawmierp.shop")).toBe(
      "https://signup.qawmierp.shop"
    );
    expect(resolveSignupRedirectTarget(null)).toBe(SIGNUP_PORTAL_INTERNAL_PATH);
    expect(getSignupHostUrl("qawmierp.shop")).toBe("https://signup.qawmierp.shop");
    expect(getPlatformHostUrl("qawmierp.shop")).toBe("https://platform.qawmierp.shop");
    expect(getTenantSubdomainUrl("jamia-dhaka", "qawmierp.shop")).toBe(
      "https://jamia-dhaka.qawmierp.shop"
    );
  });

  it("isolates signup.<baseDomain> to ONLY the registration form and blocks APIs/other paths", () => {
    expect(
      evaluateSpecialHostRequest({
        host: "signup.qawmierp.shop",
        baseDomain: "qawmierp.shop",
        pathname: "/",
      })
    ).toEqual({
      role: "signup",
      action: "rewrite",
      rewritePath: SIGNUP_PORTAL_INTERNAL_PATH,
    });
    for (const p of [
      "/signup",
      "/register",
      "/login",
      "/dashboard",
      "/platform",
      "/s/muse-test",
      "/donate",
      "/admission",
      "/unknown-path",
    ]) {
      expect(
        evaluateSpecialHostRequest({
          host: "signup.qawmierp.shop",
          baseDomain: "qawmierp.shop",
          pathname: p,
        })
      ).toEqual({
        role: "signup",
        action: "redirect-root",
        redirectPath: "/",
      });
    }
    expect(
      evaluateSpecialHostRequest({
        host: "signup.qawmierp.shop",
        baseDomain: "qawmierp.shop",
        pathname: "/api/students",
      })
    ).toEqual({
      role: "signup",
      action: "not-found-api",
    });
    // Completely inert when SUBDOMAIN_BASE_DOMAIN is unset
    expect(
      evaluateSpecialHostRequest({
        host: "signup.qawmierp.shop",
        baseDomain: null,
        pathname: "/dashboard",
      })
    ).toEqual({
      role: "default",
      action: "continue",
    });
  });

  it("isolates platform.<baseDomain> strictly to platform login + /platform/* and 404s all tenant/dashboard/API paths", () => {
    expect(
      evaluateSpecialHostRequest({
        host: "platform.qawmierp.shop",
        baseDomain: "qawmierp.shop",
        pathname: "/",
      })
    ).toEqual({
      role: "platform",
      action: "rewrite",
      rewritePath: PLATFORM_LOGIN_INTERNAL_PATH,
    });
    for (const allowed of [
      "/platform",
      "/platform/applications",
      "/platform/madrasas/123",
    ]) {
      expect(
        evaluateSpecialHostRequest({
          host: "platform.qawmierp.shop",
          baseDomain: "qawmierp.shop",
          pathname: allowed,
        })
      ).toEqual({
        role: "platform",
        action: "pass",
      });
    }
    expect(
      evaluateSpecialHostRequest({
        host: "platform.qawmierp.shop",
        baseDomain: "qawmierp.shop",
        pathname: "/login",
      })
    ).toEqual({
      role: "platform",
      action: "redirect-root",
      redirectPath: "/",
    });
    for (const blocked of [
      "/dashboard",
      "/dashboard/students",
      "/portal",
      "/teacher-portal",
      "/s/muse-test",
      "/donate",
      "/admission",
      "/pay",
      "/verify/abc",
      "/signup",
      "/register",
      "/random-path",
    ]) {
      expect(
        evaluateSpecialHostRequest({
          host: "platform.qawmierp.shop",
          baseDomain: "qawmierp.shop",
          pathname: blocked,
        })
      ).toEqual({
        role: "platform",
        action: "not-found-page",
        rewritePath: PLATFORM_NOT_FOUND_INTERNAL_PATH,
      });
    }
    expect(
      evaluateSpecialHostRequest({
        host: "platform.qawmierp.shop",
        baseDomain: "qawmierp.shop",
        pathname: "/api/students",
      })
    ).toEqual({
      role: "platform",
      action: "not-found-api",
    });
    // Completely inert when SUBDOMAIN_BASE_DOMAIN is unset
    expect(
      evaluateSpecialHostRequest({
        host: "platform.qawmierp.shop",
        baseDomain: null,
        pathname: "/dashboard",
      })
    ).toEqual({
      role: "default",
      action: "continue",
    });
  });
});

describe("FOLLOWUP85 — Pending signup queue, approval authority & slug re-check", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("submission creates ONLY a pending application row — no madrasas, users, or auth.users", async () => {
    const fake = makeFakeDb({
      websiteSlugs: [{ madrasa_id: "m-existing", slug: "muse-test" }],
    });

    const res = await submitMadrasaSignupApplication(
      {
        madrasaName: "জামিয়া দারুল উলুম ঢাকা",
        proposedSlug: "darul-ulum-dhaka",
        prefix: "DUD",
        contactEmail: "info@darululum.example",
        contactPhone: "01711000000",
        address: "যাত্রাবাড়ী, ঢাকা",
        adminName: "মাওলানা আব্দুর রহমান",
        adminEmail: "admin@darululum.example",
      },
      { dbClient: fake.db }
    );

    expect(res.ok).toBe(true);
    expect(res.pending).toBe(true);
    expect(res.message).toBe(SIGNUP_APPLICATION_SUBMITTED_BN);
    expect(fake.state.applications).toHaveLength(1);
    expect(fake.state.applications[0].status).toBe("pending");
    expect(fake.state.applications[0].proposed_slug).toBe("darul-ulum-dhaka");
    // Must NEVER create a tenant or auth account on submit
    expect(fake.state.madrasasInserted).toBe(0);
    expect(fake.state.usersInserted).toBe(0);
    expect(fake.state.authUsersCreated).toBe(0);
    expect("password" in fake.state.applications[0]).toBe(false);
  });

  it("rejects duplicate submission for the same admin_email + madrasa_name", async () => {
    const now = Date.now();
    expect(
      isDuplicateSignupApplication(
        [
          {
            admin_email: "admin@darululum.example",
            madrasa_name: "জামিয়া দারুল উলুম",
            status: "pending",
            created_at: new Date(now - 60_000).toISOString(),
          },
        ],
        {
          adminEmail: "ADMIN@darululum.example",
          madrasaName: "জামিয়া দারুল উলুম",
        },
        now
      )
    ).toBe(true);

    const fake = makeFakeDb({
      applications: [
        {
          id: "app-1",
          admin_email: "admin@darululum.example",
          madrasa_name: "জামিয়া দারুল উলুম",
          proposed_slug: "darul-ulum",
          status: "pending",
          created_at: new Date(now - 30_000).toISOString(),
        },
      ],
    });

    const dup = await submitMadrasaSignupApplication(
      {
        madrasaName: "জামিয়া দারুল উলুম",
        proposedSlug: "darul-ulum-2",
        contactEmail: "info@darululum.example",
        adminName: "মাওলানা করিম",
        adminEmail: "admin@darululum.example",
      },
      { dbClient: fake.db, nowMs: now }
    );

    expect(dup.ok).toBe(false);
    expect(fake.state.applications).toHaveLength(1);
  });

  it("refuses reserved slugs 'platform' and 'signup' during application validation", () => {
    const r1 = validateSignupApplicationInput({
      madrasaName: "টেস্ট মাদরাসা",
      proposedSlug: "platform",
      contactEmail: "a@b.com",
      adminName: "অ্যাডমিন",
      adminEmail: "admin@b.com",
    });
    expect(r1.ok).toBe(false);

    const r2 = validateSignupApplicationInput({
      madrasaName: "টেস্ট মাদরাসা",
      proposedSlug: "signup",
      contactEmail: "a@b.com",
      adminName: "অ্যাডমিন",
      adminEmail: "admin@b.com",
    });
    expect(r2.ok).toBe(false);
  });

  it("enforces ONLY is_platform_admin can approve or reject via server actions (tenant super_admin refused)", async () => {
    // Non-platform-admin (even a tenant super_admin) receives authorized: false from requirePlatformAdmin
    mocks.requirePlatformAdmin.mockResolvedValue({
      authorized: false,
      schemaReady: true,
      actor: null,
    });

    const approveRes = await approveSignupApplicationAction({
      applicationId: "app-1",
    });
    expect(approveRes.success).toBe(false);
    expect(approveRes.status).toBe(404);

    const rejectRes = await rejectSignupApplicationAction({
      applicationId: "app-1",
      reason: "অনুমোদিত নয়",
    });
    expect(rejectRes.success).toBe(false);
    expect(rejectRes.status).toBe(404);
  });

  it("approval re-checks slug uniqueness, refuses conflict, and succeeds with free slug + no password in audit", async () => {
    const fake = makeFakeDb({
      websiteSlugs: [{ madrasa_id: "m-other", slug: "jamia-dhaka" }],
      applications: [
        {
          id: "app-10",
          madrasa_name: "জামিয়া ঢাকা",
          proposed_slug: "jamia-dhaka",
          prefix: "JMD",
          contact_email: "info@jamia.example",
          contact_phone: "01700000000",
          address: "ঢাকা",
          admin_name: "মুহাম্মদ হাসান",
          admin_email: "hasan@jamia.example",
          status: "pending",
          created_at: new Date().toISOString(),
        },
      ],
    });

    const auditLogs: any[] = [];
    const createMadrasaFn = vi.fn(async (params: any) => ({
      ok: true,
      madrasaId: "m-new-10",
      madrasaName: params.madrasaName,
      prefix: "JMD",
      adminUserId: "u-new-10",
      adminName: params.adminName,
      adminEmail: params.adminEmail,
    }));
    const saveWebsiteFn = vi.fn(async (_id: string, input: any) => ({
      enabled: Boolean(input.enabled),
      slug: String(input.slug || ""),
      logo_url: "",
      banner_url: "",
      about_text: "",
      tagline: "",
      contact_phone: "",
      contact_email: "",
      address: "",
      theme_color: "emerald" as const,
      theme: "emerald" as const,
      show_departments: true,
      show_notices: false,
      show_teachers: false,
    }));

    // 1. First attempt with conflicting proposed slug must be refused
    const conflictRes = await approveSignupApplication(
      { actor: PLATFORM_ACTOR, applicationId: "app-10" },
      {
        dbClient: fake.db,
        auditWriter: async (e) => auditLogs.push(e),
        createMadrasaFn,
        saveWebsiteFn,
        baseDomain: "qawmierp.shop",
      }
    );
    expect(conflictRes.ok).toBe(false);
    expect(conflictRes.slugConflict).toBe(true);
    expect(createMadrasaFn).not.toHaveBeenCalled();

    // 2. Retry with free slugOverride succeeds
    const okRes = await approveSignupApplication(
      {
        actor: PLATFORM_ACTOR,
        applicationId: "app-10",
        slugOverride: "jamia-dhaka-1",
      },
      {
        dbClient: fake.db,
        auditWriter: async (e) => auditLogs.push(e),
        createMadrasaFn,
        saveWebsiteFn,
        baseDomain: "qawmierp.shop",
      }
    );

    expect(okRes.ok).toBe(true);
    expect(okRes.madrasaId).toBe("m-new-10");
    expect(okRes.slug).toBe("jamia-dhaka-1");
    expect(okRes.subdomainUrl).toBe("https://jamia-dhaka-1.qawmierp.shop");
    expect(okRes.adminEmail).toBe("hasan@jamia.example");
    expect(okRes.initialPassword && okRes.initialPassword.length >= 10).toBe(true);
    expect(createMadrasaFn).toHaveBeenCalledTimes(1);
    expect(saveWebsiteFn).toHaveBeenCalledWith(
      "m-new-10",
      expect.objectContaining({ slug: "jamia-dhaka-1", enabled: true })
    );
    expect(fake.state.applications[0].status).toBe("approved");
    expect(fake.state.applications[0].approved_madrasa_id).toBe("m-new-10");
    // Audit log must NEVER contain the initial password
    expect(auditLogs).toHaveLength(1);
    expect(JSON.stringify(auditLogs[0])).not.toContain(okRes.initialPassword!);
  });

  it("rejection marks application rejected with reason and creates NO tenant or auth account", async () => {
    const fake = makeFakeDb({
      applications: [
        {
          id: "app-20",
          madrasa_name: "অসম্পূর্ণ আবেদন",
          proposed_slug: "incomplete-app",
          admin_email: "test@example.com",
          status: "pending",
        },
      ],
    });
    const auditLogs: any[] = [];

    const noReason = await rejectSignupApplication(
      { actor: PLATFORM_ACTOR, applicationId: "app-20", reason: "" },
      { dbClient: fake.db, auditWriter: async (e) => auditLogs.push(e) }
    );
    expect(noReason.ok).toBe(false);

    const res = await rejectSignupApplication(
      {
        actor: PLATFORM_ACTOR,
        applicationId: "app-20",
        reason: "প্রতিষ্ঠানের তথ্য অসম্পূর্ণ",
      },
      { dbClient: fake.db, auditWriter: async (e) => auditLogs.push(e) }
    );
    expect(res.ok).toBe(true);
    expect(fake.state.applications[0].status).toBe("rejected");
    expect(fake.state.applications[0].rejection_reason).toBe(
      "প্রতিষ্ঠানের তথ্য অসম্পূর্ণ"
    );
    expect(fake.state.madrasasInserted).toBe(0);
    expect(fake.state.usersInserted).toBe(0);
    expect(fake.state.authUsersCreated).toBe(0);
    expect(auditLogs).toHaveLength(1);
  });
});

describe("FOLLOWUP85 — Live slug availability, suggestions, migration & static promo-site", () => {
  it("builds WordPress-style free slug suggestions skipping taken and reserved labels", () => {
    const taken = new Set(["jamia-dhaka", "jamia-dhaka-1", "jamia-dhaka-2"]);
    const suggestions = buildSlugSuggestionCandidates("jamia-dhaka", taken, 3);
    expect(suggestions).toHaveLength(3);
    expect(new Set(suggestions).size).toBe(3);
    for (const s of suggestions) {
      expect(taken.has(s)).toBe(false);
      expect(RESERVED_WEBSITE_SLUGS.has(s)).toBe(false);
      expect(validateWebsiteSlug(s).valid).toBe(true);
      expect(s.startsWith("jamia-dhaka-")).toBe(true);
    }
  });

  it("isWebsiteSlugAvailable reports reserved, invalid, taken (+ suggestions), and available states", async () => {
    const fake = makeFakeDb({
      websiteSlugs: [
        { madrasa_id: "m-1", slug: "muse-test" },
        { madrasa_id: "m-2", slug: "muse-test-1" },
      ],
    });

    const reservedPlatform = await isWebsiteSlugAvailable("platform", undefined, fake.db);
    expect(reservedPlatform.available).toBe(false);
    expect(reservedPlatform.reason).toBe("reserved");

    const reservedSignup = await isWebsiteSlugAvailable("signup", undefined, fake.db);
    expect(reservedSignup.available).toBe(false);
    expect(reservedSignup.reason).toBe("reserved");

    const invalid = await isWebsiteSlugAvailable("a", undefined, fake.db);
    expect(invalid.available).toBe(false);
    expect(invalid.reason).toBe("invalid");

    const taken = await isWebsiteSlugAvailable("muse-test", "m-other", fake.db);
    expect(taken.available).toBe(false);
    expect(taken.reason).toBe("taken");
    expect(taken.suggestions?.length).toBeGreaterThanOrEqual(2);
    expect(taken.suggestions).not.toContain("muse-test");
    expect(taken.suggestions).not.toContain("muse-test-1");

    const available = await isWebsiteSlugAvailable("jamia-sylhet", "m-other", fake.db);
    expect(available.available).toBe(true);
    expect(available.normalized).toBe("jamia-sylhet");
  });

  it("migration SQL is standalone, idempotent, BEGIN/COMMIT wrapped, RLS-enabled, and stores no passwords", () => {
    const sqlPath = path.join(
      process.cwd(),
      "supabase_followup85_signup_applications_migration.sql"
    );
    const sql = fs.readFileSync(sqlPath, "utf8");
    const ddlOnly = sql
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n");
    expect(ddlOnly).toContain("BEGIN;");
    expect(ddlOnly).toContain("COMMIT;");
    expect(ddlOnly).toContain("CREATE TABLE IF NOT EXISTS public.madrasa_signup_applications");
    expect(ddlOnly).toContain("ENABLE ROW LEVEL SECURITY");
    expect(ddlOnly).not.toMatch(/SECURITY\s+DEFINER/i);
    expect(ddlOnly).not.toMatch(/\bpassword\b/i);
  });

  it("promo-site static files exist, link to https://signup.qawmierp.shop, and preserve DNS handoff notes", () => {
    const promoDir = path.join(process.cwd(), "promo-site");
    for (const file of ["index.html", "styles.css", "script.js", "_headers", "README.md"]) {
      expect(fs.existsSync(path.join(promoDir, file))).toBe(true);
    }
    const html = fs.readFileSync(path.join(promoDir, "index.html"), "utf8");
    expect(html).toContain("https://signup.qawmierp.shop");
    expect(html).toContain("qawmierp.shop");

    const readme = fs.readFileSync(path.join(promoDir, "README.md"), "utf8");
    expect(readme).toContain("Cloudflare Pages");
    expect(readme).toContain("promo-site");
    expect(readme).toMatch(/wildcard/i);
  });

  it("WebsiteSettingsPanel and PlatformLayout enforce FOLLOWUP85 UI invariants", () => {
    const websitePage = fs.readFileSync(
      path.join(process.cwd(), "app/dashboard/settings/website/page.tsx"),
      "utf8"
    );
    expect(websitePage).toContain("getSubdomainBaseDomain");
    expect(websitePage).toContain("baseDomain={baseDomain}");

    const panel = fs.readFileSync(
      path.join(process.cwd(), "components/settings/WebsiteSettingsPanel.tsx"),
      "utf8"
    );
    expect(panel).toContain("baseDomain");
    expect(panel).toContain("suggestions");
    expect(panel).toContain("বিকল্প পাথ: /s/");

    const platformLayout = fs.readFileSync(
      path.join(process.cwd(), "app/platform/layout.tsx"),
      "utf8"
    );
    expect(platformLayout).toContain("isPlatformHost");
    expect(platformLayout).toContain("/platform/applications");
    expect(platformLayout).toContain("platformAdminLogoutAction");
  });
});
