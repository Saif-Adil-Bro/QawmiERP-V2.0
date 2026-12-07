import { describe, it, expect, vi } from "vitest";
import { INITIAL_NAV_BLOCKS } from "@/components/mode/defaultNavData";
import {
  computeEffectiveBlockedModules,
  findFirstAllowedRoute,
  isActionModuleKeyBlocked,
  isNavItemBlocked,
  isRouteBlocked,
  matchesRoutePrefix,
  MODULE_ACCESS_SETTING_KEY,
  MODULE_BLOCKED_PATH,
  MODULE_REGISTRY,
  MODULE_REGISTRY_BY_ID,
  PLATFORM_MODULE_ACCESS_NAMESPACE,
  USER_MODULE_ACCESS_NAMESPACE,
} from "@/lib/module-access";
import {
  getEffectiveBlockedModulesForUser,
  setPlatformBlockedModulesForMadrasa,
  setUserBlockedModulesForUser,
} from "@/lib/module-access-server";

function createMockSettingsDb(initialRows: Array<{ namespace: string; setting_key: string; setting_value: any }> = []) {
  const store = new Map<string, { madrasa_id: string; namespace: string; setting_key: string; setting_value: any }>();
  for (const r of initialRows) {
    store.set(`${r.namespace}:${r.setting_key}`, { madrasa_id: "m-1", ...r });
  }
  const upserts: Array<{ namespace: string; setting_key: string; setting_value: any }> = [];

  const db = {
    upserts,
    store,
    from(table: string) {
      expect(table).toBe("madrasa_settings");
      let namespacesFilter: string[] | null = null;
      let keyFilter: string | null = null;
      const chain: any = {
        select: () => chain,
        eq(col: string, val: string) {
          if (col === "setting_key") keyFilter = val;
          return chain;
        },
        in(col: string, vals: string[]) {
          if (col === "namespace") namespacesFilter = vals;
          return chain;
        },
        then(resolve: any) {
          const rows = Array.from(store.values()).filter(
            (r) =>
              (!namespacesFilter || namespacesFilter.includes(r.namespace)) &&
              (!keyFilter || r.setting_key === keyFilter)
          );
          return Promise.resolve(resolve({ data: rows, error: null }));
        },
        async upsert(payload: any) {
          upserts.push({
            namespace: payload.namespace,
            setting_key: payload.setting_key,
            setting_value: payload.setting_value,
          });
          store.set(`${payload.namespace}:${payload.setting_key}`, {
            madrasa_id: payload.madrasa_id,
            namespace: payload.namespace,
            setting_key: payload.setting_key,
            setting_value: payload.setting_value,
          });
          return { error: null };
        },
      };
      return chain;
    },
  };
  return db;
}

describe("FOLLOWUP99 — Single Module Registry & Nav Parity", () => {
  it("contains all 31 nav blocks from INITIAL_NAV_BLOCKS in exact order with all 78 nav entries covered", () => {
    expect(MODULE_REGISTRY).toHaveLength(INITIAL_NAV_BLOCKS.length);
    expect(MODULE_REGISTRY).toHaveLength(31);

    expect(MODULE_REGISTRY.map((m) => m.id)).toEqual(INITIAL_NAV_BLOCKS.map((b) => b.id));

    const totalNavItems = MODULE_REGISTRY.reduce((sum, m) => sum + m.navItemIds.length, 0);
    expect(totalNavItems).toBe(78);

    // Spot-check dashboard home, hifz, finance, settings_general, system_website
    expect(MODULE_REGISTRY_BY_ID.get("dashboard")?.exactRoutes).toEqual(["/dashboard"]);
    expect(MODULE_REGISTRY_BY_ID.get("dashboard")?.routePrefixes).toEqual([]);
    expect(MODULE_REGISTRY_BY_ID.get("hifz")?.routePrefixes).toContain("/dashboard/hifz");
    expect(MODULE_REGISTRY_BY_ID.get("finance")?.routePrefixes).toContain("/dashboard/accounting");
    expect(MODULE_REGISTRY_BY_ID.get("settings_general")?.routePrefixes).toContain("/dashboard/settings");
    expect(MODULE_REGISTRY_BY_ID.get("system_website")?.routePrefixes).toContain("/dashboard/settings/website");
  });
});

describe("FOLLOWUP99 — Effective Block Union Logic", () => {
  it("returns tenantBlocks ∪ userBlocks and never lets user level unblock a platform block", () => {
    const tenantBlocks = ["hifz", "finance"];
    const userBlocks = ["dashboard", "exams"];
    const effective = computeEffectiveBlockedModules(tenantBlocks, userBlocks);

    expect(effective).toContain("hifz");
    expect(effective).toContain("finance");
    expect(effective).toContain("dashboard");
    expect(effective).toContain("exams");
    expect(effective).toHaveLength(4);

    // Even if userBlocks is empty, tenantBlocks remain enforced
    expect(computeEffectiveBlockedModules(["hifz"], [])).toEqual(["hifz"]);
    // Unknown IDs are stripped
    expect(computeEffectiveBlockedModules(["hifz", "nonexistent_mod"], ["invalid_id"])).toEqual(["hifz"]);
    // Default (no blocks) is empty
    expect(computeEffectiveBlockedModules([], [])).toEqual([]);
  });
});

describe("FOLLOWUP99 — Route-Prefix Matching & Isolation", () => {
  it("keeps /dashboard home strictly distinct from /dashboard/* child modules", () => {
    expect(isRouteBlocked("/dashboard", ["dashboard"])).toBe(true);
    expect(isRouteBlocked("/dashboard/", ["dashboard"])).toBe(true);
    expect(isRouteBlocked("/dashboard?tab=overview", ["dashboard"])).toBe(true);

    // Blocking dashboard home must NOT block other dashboard modules
    expect(isRouteBlocked("/dashboard/students", ["dashboard"])).toBe(false);
    expect(isRouteBlocked("/dashboard/hifz", ["dashboard"])).toBe(false);
    expect(isRouteBlocked("/dashboard/accounting", ["dashboard"])).toBe(false);

    // Blocking another module must NOT block /dashboard home
    expect(isRouteBlocked("/dashboard", ["students", "hifz", "finance"])).toBe(false);
  });

  it("matches group prefix and its children, and /dashboard/settings blocks /dashboard/settings/website but NOT /dashboard/students", () => {
    // Group prefix covers children
    expect(isRouteBlocked("/dashboard/hifz", ["hifz"])).toBe(true);
    expect(isRouteBlocked("/dashboard/hifz/report", ["hifz"])).toBe(true);
    expect(isRouteBlocked("/dashboard/hifz/student-1", ["hifz"])).toBe(true);
    expect(isRouteBlocked("/dashboard/accounting", ["finance"])).toBe(true);
    expect(isRouteBlocked("/dashboard/accounting/expenses/new", ["finance"])).toBe(true);
    expect(isRouteBlocked("/dashboard/zakat/funds", ["finance"])).toBe(true);

    // /dashboard/settings (via module ID or raw prefix) blocks /dashboard/settings/website, NOT /dashboard/students
    expect(isRouteBlocked("/dashboard/settings", ["settings_general"])).toBe(true);
    expect(isRouteBlocked("/dashboard/settings/website", ["settings_general"])).toBe(true);
    expect(isRouteBlocked("/dashboard/settings/backup", ["settings_general"])).toBe(true);
    expect(isRouteBlocked("/dashboard/students", ["settings_general"])).toBe(false);

    expect(matchesRoutePrefix("/dashboard/settings/website", "/dashboard/settings")).toBe(true);
    expect(matchesRoutePrefix("/dashboard/students", "/dashboard/settings")).toBe(false);
    expect(matchesRoutePrefix("/dashboard/settings-other", "/dashboard/settings")).toBe(false);

    // Blocking only system_website blocks website settings, NOT /dashboard/settings root
    expect(isRouteBlocked("/dashboard/settings/website", ["system_website"])).toBe(true);
    expect(isRouteBlocked("/dashboard/settings/website/pages", ["system_website"])).toBe(true);
    expect(isRouteBlocked("/dashboard/settings", ["system_website"])).toBe(false);

    // Blocking only fundraising does NOT block finance's /dashboard/zakat/funds or /dashboard/zakat/reports
    expect(isRouteBlocked("/dashboard/zakat", ["fundraising"])).toBe(true);
    expect(isRouteBlocked("/dashboard/zakat/collection", ["fundraising"])).toBe(true);
    expect(isRouteBlocked("/dashboard/fundraising/donors", ["fundraising"])).toBe(true);
    expect(isRouteBlocked("/dashboard/zakat/funds", ["fundraising"])).toBe(false);
    expect(isRouteBlocked("/dashboard/zakat/reports", ["fundraising"])).toBe(false);

    // Notice page itself is never blocked (prevents redirect loops)
    const allModuleIds = MODULE_REGISTRY.map((m) => m.id);
    expect(isRouteBlocked(MODULE_BLOCKED_PATH, allModuleIds)).toBe(false);
  });

  it("hides blocked sidebar items and blocks corresponding writeGuard module keys", () => {
    expect(isNavItemBlocked({ blockId: "hifz", href: "/dashboard/hifz" }, ["hifz"])).toBe(true);
    expect(
      isNavItemBlocked({ blockId: "system_website", href: "/dashboard/settings/website" }, ["settings_general"])
    ).toBe(true);
    expect(isNavItemBlocked({ blockId: "students", href: "/dashboard/students" }, ["hifz"])).toBe(false);

    expect(isActionModuleKeyBlocked("hifz", ["hifz"])).toBe(true);
    expect(isActionModuleKeyBlocked("finance", ["finance"])).toBe(true);
    expect(isActionModuleKeyBlocked("financeRead", ["finance"])).toBe(true);
    expect(isActionModuleKeyBlocked("students", ["hifz"])).toBe(false);
    // Parent /dashboard/settings cascade blocks backup & automation actions too
    expect(isActionModuleKeyBlocked("backup", ["settings_general"])).toBe(true);
    expect(isActionModuleKeyBlocked("automation", ["settings_general"])).toBe(true);
    // Shared zakat key blocks when both finance and fundraising are blocked
    expect(isActionModuleKeyBlocked("zakat", ["fundraising"])).toBe(false);
    expect(isActionModuleKeyBlocked("zakat", ["finance", "fundraising"])).toBe(true);
    // Generic / sessions remain unmapped so cross-module actions don't break
    expect(isActionModuleKeyBlocked("generic", ["hifz"])).toBe(false);
    expect(isActionModuleKeyBlocked("sessions", ["academic"])).toBe(false);
  });

  it("finds the first allowed route when /dashboard home is blocked, or null when all modules are blocked", () => {
    // Super admin with dashboard blocked -> first allowed is /dashboard/students
    expect(
      findFirstAllowedRoute(["dashboard"], { roles: ["super_admin"], permissions: [] })
    ).toBe("/dashboard/students");

    // Accountant with dashboard + students + student_health + alumni + staff + academic + ... blocked
    expect(
      findFirstAllowedRoute(["dashboard"], {
        roles: ["accountant"],
        permissions: ["finance.view"],
      })
    ).toBe("/dashboard/accounting");

    // All modules blocked -> null (UI shows Bengali notice page)
    const allIds = MODULE_REGISTRY.map((m) => m.id);
    expect(findFirstAllowedRoute(allIds, { roles: ["super_admin"], permissions: [] })).toBeNull();
  });
});

describe("FOLLOWUP99 — Two-Layer Storage Separation & Self-Lockout Guard", () => {
  it("stores platform blocks strictly under platform_module_access and user blocks under user_module_access", async () => {
    const db = createMockSettingsDb();
    const audit = vi.fn(async () => ({ success: true }));

    const platRes = await setPlatformBlockedModulesForMadrasa(
      {
        actor: { userId: "platform-1", email: "owner@platform.app" },
        madrasaId: "m-1",
        blockedModules: ["hifz", "settings_general"],
      },
      { dbClient: db, auditWriter: audit }
    );
    expect(platRes.ok).toBe(true);
    expect(platRes.blockedModules).toEqual(["hifz", "settings_general"]);
    expect(db.upserts[0]?.namespace).toBe(PLATFORM_MODULE_ACCESS_NAMESPACE);
    expect(db.upserts[0]?.setting_key).toBe(MODULE_ACCESS_SETTING_KEY);

    // Madrasa admin attempts to update user blocks (and tries passing empty list to "unblock" platform blocks)
    const userRes = await setUserBlockedModulesForUser(
      {
        actor: { userId: "admin-1", role: "super_admin" },
        madrasaId: "m-1",
        targetUserId: "user-2",
        targetUserLabel: "Staff User",
        blockedModules: ["dashboard"],
      },
      { dbClient: db, auditWriter: audit }
    );
    expect(userRes.ok).toBe(true);
    expect(db.upserts[1]?.namespace).toBe(USER_MODULE_ACCESS_NAMESPACE);
    expect(userRes.tenantBlocked).toEqual(["hifz", "settings_general"]);
    expect(userRes.userBlocked).toEqual(["dashboard"]);
    expect(userRes.effectiveBlocked).toEqual(["dashboard", "hifz", "settings_general"]);

    // Verify platform namespace was untouched and effective blocks for user-2 contain union
    const resolved = await getEffectiveBlockedModulesForUser("m-1", "user-2", db);
    expect(resolved.tenantBlocked).toEqual(["hifz", "settings_general"]);
    expect(resolved.userBlocked).toEqual(["dashboard"]);
    expect(resolved.effectiveBlocked).toEqual(["dashboard", "hifz", "settings_general"]);

    // Another user in the same madrasa still inherits platform blocks
    const otherUser = await getEffectiveBlockedModulesForUser("m-1", "super-admin-1", db);
    expect(otherUser.effectiveBlocked).toEqual(["hifz", "settings_general"]);
  });

  it("refuses self-modification so an admin cannot lock themselves out", async () => {
    const db = createMockSettingsDb();
    const audit = vi.fn(async () => ({ success: true }));

    const selfRes = await setUserBlockedModulesForUser(
      {
        actor: { userId: "admin-1", role: "super_admin" },
        madrasaId: "m-1",
        targetUserId: "admin-1",
        blockedModules: ["system_users"],
      },
      { dbClient: db, auditWriter: audit }
    );

    expect(selfRes.ok).toBe(false);
    expect(selfRes.error).toContain("নিজের");
    expect(db.upserts).toHaveLength(0);
  });
});
