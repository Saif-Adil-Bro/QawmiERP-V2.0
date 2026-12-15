import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  requestCacheScope,
  mockCreateAdminClient,
  mockCreateClient,
  mockGetAuthUser,
  mockGetWebAppSession,
} = vi.hoisted(() => ({
  requestCacheScope: { store: new Map<Function, Map<string, any>>() },
  mockCreateAdminClient: vi.fn(),
  mockCreateClient: vi.fn(),
  mockGetAuthUser: vi.fn(),
  mockGetWebAppSession: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    cache: <T extends (...args: any[]) => any>(fn: T): T => {
      return ((...args: any[]) => {
        let fnMap = requestCacheScope.store.get(fn);
        if (!fnMap) {
          fnMap = new Map<string, any>();
          requestCacheScope.store.set(fn, fnMap);
        }
        const key = JSON.stringify(args);
        if (fnMap.has(key)) return fnMap.get(key);
        const val = fn(...args);
        fnMap.set(key, val);
        return val;
      }) as T;
    },
  };
});

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({ get: () => null })),
  cookies: vi.fn(async () => ({ get: () => undefined, getAll: () => [] })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mockCreateAdminClient,
}));

vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: mockCreateAdminClient,
  createClient: mockCreateClient,
  getAuthUser: mockGetAuthUser,
  getWebAppSession: mockGetWebAppSession,
}));

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("FOLLOWUP139 — Page-load performance, cache compliance, and parallelization", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    requestCacheScope.store.clear();
    const { resetJsonStoreServerCacheForTests } = await import("@/lib/madrasa-store");
    resetJsonStoreServerCacheForTests();
  });

  it("1. getMadrasaInfo and prefix helpers avoid SELECT * full-blob reads on warm FOLLOWUP84 cache", async () => {
    const MADRASA_ID = "m-f139-1";
    const metaPayload = {
      id_prefix: "AHM",
      prefix: "AHM",
      logo_url: "https://example.com/logo.png",
      reg_no: "REG-77",
      established_year: "1995",
      principal_name: "মাওলানা আব্দুল করিম",
    };

    const selectedMadrasaCols: string[] = [];
    let fullBlobReads = 0;
    let probeReads = 0;
    let usersTableQueries = 0;

    const adminDb = {
      from: vi.fn((table: string) => {
        if (table === "users") {
          return {
            select: () => ({
              eq: () => ({
                single: async () => {
                  usersTableQueries++;
                  return { data: { madrasa_id: MADRASA_ID }, error: null };
                },
              }),
            }),
          };
        }
        if (table === "madrasas") {
          return {
            select: (cols: string) => ({
              eq: () => {
                const exec = async () => {
                  selectedMadrasaCols.push(cols);
                  const isProbe =
                    cols.includes("meta_revision") &&
                    cols.includes("security_revision") &&
                    !cols.includes("metadata") &&
                    !cols.includes("registration_no") &&
                    !cols.includes("*");
                  const isFullBlob =
                    cols.trim() === "*" ||
                    cols.includes("metadata") ||
                    cols.includes("security_metadata") ||
                    cols.includes("registration_no");
                  if (isProbe) {
                    probeReads++;
                    return {
                      data: { id: MADRASA_ID, meta_revision: 4, security_revision: 1 },
                      error: null,
                    };
                  }
                  if (isFullBlob) fullBlobReads++;
                  return {
                    data: {
                      id: MADRASA_ID,
                      name: "জামিয়া ইসলামিয়া",
                      address: "ঢাকা",
                      phone: "01711000000",
                      contact_email: "info@jamia.bd",
                      reg_no: "REG-77",
                      meta_revision: 4,
                      security_revision: 1,
                      metadata: structuredClone(metaPayload),
                      registration_no: JSON.stringify(metaPayload),
                    },
                    error: null,
                  };
                };
                return { single: exec, maybeSingle: exec };
              },
            }),
          };
        }
        throw new Error(`Unexpected table: ${table}`);
      }),
    };

    mockCreateAdminClient.mockResolvedValue(adminDb);
    mockGetWebAppSession.mockResolvedValue({
      user: { id: "u-1", email: "admin@jamia.bd" },
      session: { user_id: "u-1", madrasa_id: MADRASA_ID, role: "admin" },
    });

    const { getMadrasaMetadata } = await import("@/lib/sessions");
    const { getMadrasaInfo } = await import("@/lib/getMadrasaInfo");
    const {
      getDisplayMadrasaPrefixById,
      getMadrasaShowStudentIdPrefixById,
    } = await import("@/lib/madrasa-prefix-server");

    // Cold warmup
    await getMadrasaMetadata(MADRASA_ID);
    expect(fullBlobReads).toBe(1);

    // Warm next request
    requestCacheScope.store.clear();
    selectedMadrasaCols.length = 0;
    fullBlobReads = 0;
    probeReads = 0;
    usersTableQueries = 0;

    const meta = await getMadrasaMetadata(MADRASA_ID);
    const [info, prefix, showPrefix] = await Promise.all([
      getMadrasaInfo(),
      getDisplayMadrasaPrefixById(MADRASA_ID, meta),
      getMadrasaShowStudentIdPrefixById(MADRASA_ID, meta),
    ]);

    expect(info.id).toBe(MADRASA_ID);
    expect(info.name).toBe("জামিয়া ইসলামিয়া");
    expect(info.prefix).toBe("AHM");
    expect(info.logo_url).toBe("https://example.com/logo.png");
    expect(info.reg_no).toBe("REG-77");
    expect(info.principal_name).toBe("মাওলানা আব্দুল করিম");
    expect(prefix).toBe("AHM");
    expect(showPrefix).toBe(true);
    expect(probeReads).toBe(1);
    expect(fullBlobReads).toBe(0);
    expect(usersTableQueries).toBe(0);
    expect(selectedMadrasaCols.some((c) => c.trim() === "*")).toBe(false);
  });

  it("2. resolveWebIdentity runs users, permissions, and platform-access queries in parallel while preserving suspended-tenant and platform-admin rules", async () => {
    const RTT = 30;
    let platformStatus = "active";
    let isPlatformAdmin = false;

    const adminDb = {
      from: vi.fn((table: string) => ({
        select: () => ({
          eq: () => {
            const chain: any = {
              eq: () => chain,
              maybeSingle: async () => {
                await delay(RTT);
                if (table === "users") {
                  return {
                    data: {
                      id: "u-par-1",
                      madrasa_id: "m-par-1",
                      role: "admin",
                      full_name: "অ্যাডমিন",
                      email: "admin@test.bd",
                      is_platform_admin: isPlatformAdmin,
                    },
                    error: null,
                  };
                }
                if (table === "madrasas") {
                  return {
                    data: {
                      id: "m-par-1",
                      platform_status: platformStatus,
                      security_metadata: { custom_roles: [], user_security_profiles: {} },
                      metadata: {},
                      meta_revision: 1,
                      security_revision: 1,
                    },
                    error: null,
                  };
                }
                return { data: null, error: null };
              },
            };
            return chain;
          },
        }),
      })),
    };

    mockCreateAdminClient.mockResolvedValue(adminDb);
    mockGetWebAppSession.mockResolvedValue({
      user: { id: "u-par-1", email: "admin@test.bd" },
      session: { user_id: "u-par-1", madrasa_id: "m-par-1", role: "admin" },
    });

    const { webIdentity } = await import("@/lib/portal/identity");

    // Active tenant: 3 formerly-sequential 30ms queries should complete in ~1 wave (< 75ms, well below 90ms)
    const t0 = performance.now();
    const id = await webIdentity();
    const elapsed = performance.now() - t0;
    expect(id?.tenant).toBe("m-par-1");
    expect(elapsed).toBeLessThan(78);

    // Suspended tenant blocks regular admin
    requestCacheScope.store.clear();
    platformStatus = "suspended";
    isPlatformAdmin = false;
    expect(await webIdentity()).toBeNull();

    // Suspended tenant still allows platform admin
    requestCacheScope.store.clear();
    platformStatus = "suspended";
    isPlatformAdmin = true;
    const platformId = await webIdentity();
    expect(platformId?.tenant).toBe("m-par-1");
  });

  it("3. getFeeMetadata deduplicates within a request, isolates caller mutations, and invalidates on write", async () => {
    let feeTypesQueries = 0;
    let currentAmount = 1000;

    const makeChain = (rowsFn: () => any[]) => {
      const exec = async () => ({ data: rowsFn(), error: null });
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        in: () => chain,
        order: () => chain,
        range: () => exec(),
        limit: () => exec(),
        single: () =>
          Promise.resolve({
            data: { id: "m-fee-dedup", metadata: {}, registration_no: null },
            error: null,
          }),
        maybeSingle: () =>
          Promise.resolve({
            data: { id: "m-fee-dedup", metadata: {}, registration_no: null },
            error: null,
          }),
        upsert: async () => ({ error: null }),
        then: (res: any, rej?: any) => exec().then(res, rej),
      };
      return chain;
    };

    const adminDb = {
      rpc: vi.fn(async () => {
        currentAmount = 1500;
        return { error: null };
      }),
      from: vi.fn((table: string) => {
        if (table === "fee_types") {
          return {
            select: () => {
              feeTypesQueries++;
              return makeChain(() => [
                {
                  id: "ft_custom_1",
                  madrasa_id: "m-fee-dedup",
                  name: "মাসিক বেতন",
                  code: "MONTHLY",
                  category: "TUITION",
                  frequency: "MONTHLY",
                  default_amount: currentAmount,
                  fund_id: "fund-general",
                  fund_name: "সাধারণ ফান্ড",
                  is_active: true,
                  is_system: false,
                },
              ]);
            },
            upsert: async () => ({ error: null }),
          };
        }
        if (table === "fee_structures") {
          return makeChain(() => [
            {
              id: "fs-1",
              madrasa_id: "m-fee-dedup",
              session_id: "s-1",
              class_id: "c-1",
              class_name: "হিফজ",
              student_category: "ALL",
              name: "কাঠামো",
              total_monthly_amount: 1000,
              total_onetime_amount: 0,
              fee_structure_items: [],
            },
          ]);
        }
        return makeChain(() => []);
      }),
    };

    mockCreateAdminClient.mockResolvedValue(adminDb);

    const { getFeeMetadata, saveFeeMetadata } = await import("@/lib/fee-store");

    const [first, second] = await Promise.all([
      getFeeMetadata("m-fee-dedup"),
      getFeeMetadata("m-fee-dedup"),
    ]);
    const firstTypes = first.fee_types || [];
    const secondTypes = second.fee_types || [];
    expect(feeTypesQueries).toBe(1);
    expect(firstTypes.find((f) => f.id === "ft_custom_1")?.default_amount).toBe(1000);
    expect(secondTypes.find((f) => f.id === "ft_custom_1")?.default_amount).toBe(1000);

    // Mutating first result must not poison subsequent callers in same request
    firstTypes.push({
      id: "mutated-local",
      name: "Mutated",
      code: "MUT",
      category: "OTHER",
      frequency: "ONETIME",
      default_amount: 999,
      fund_id: "fund-general",
      fund_name: "সাধারণ ফান্ড",
      is_active: true,
      is_system: false,
    });
    const third = await getFeeMetadata("m-fee-dedup");
    const thirdTypes = third.fee_types || [];
    expect(feeTypesQueries).toBe(1);
    expect(thirdTypes.some((f) => f.id === "mutated-local")).toBe(false);

    // Writing invalidates the request cache immediately
    const beforeTypes = thirdTypes;
    const afterTypes = beforeTypes.map((f) =>
      f.id === "ft_custom_1" ? { ...f, default_amount: 1500 } : f
    );
    await saveFeeMetadata("m-fee-dedup", "fee_types", beforeTypes, afterTypes);

    const afterWrite = await getFeeMetadata("m-fee-dedup");
    expect(feeTypesQueries).toBeGreaterThanOrEqual(2);
    expect((afterWrite.fee_types || []).find((f) => f.id === "ft_custom_1")?.default_amount).toBe(1500);
  });

  it("4. writeGuard skips isUserPlatformAdmin query for active madrasas and enforces it when suspended", async () => {
    let platformAdminChecks = 0;
    let platformStatus = "active";
    let userIsPlatformAdmin = false;

    const adminDb = {
      from: vi.fn((table: string) => ({
        select: (cols: string) => ({
          eq: () => {
            const chain: any = {
              eq: () => chain,
              in: () => chain,
              maybeSingle: async () => {
                if (table === "users") {
                  if (cols.includes("is_platform_admin")) {
                    platformAdminChecks++;
                  }
                  return {
                    data: {
                      id: "u-wg-1",
                      madrasa_id: "m-wg-1",
                      role: "super_admin",
                      full_name: "অ্যাডমিন",
                      email: "admin@test.bd",
                      is_platform_admin: userIsPlatformAdmin,
                    },
                    error: null,
                  };
                }
                if (table === "madrasas") {
                  return {
                    data: {
                      id: "m-wg-1",
                      platform_status: platformStatus,
                      security_metadata: { custom_roles: [], user_security_profiles: {} },
                      metadata: {},
                      meta_revision: 1,
                      security_revision: 1,
                    },
                    error: null,
                  };
                }
                return { data: null, error: null };
              },
              then: (res: any, rej?: any) =>
                Promise.resolve({ data: [], error: null }).then(res, rej),
            };
            return chain;
          },
        }),
      })),
    };

    mockCreateAdminClient.mockResolvedValue(adminDb);
    mockGetWebAppSession.mockResolvedValue({
      user: { id: "u-wg-1", email: "admin@test.bd" },
      session: { user_id: "u-wg-1", madrasa_id: "m-wg-1", role: "super_admin" },
    });

    const { writeGuard } = await import("@/lib/action-authorization");

    // Active madrasa -> allowed without querying is_platform_admin
    const activeRes = await writeGuard("financeRead");
    expect(activeRes.allowed).toBe(true);
    expect(platformAdminChecks).toBe(0);

    // Suspended madrasa + non-platform-admin -> checks is_platform_admin and blocks
    requestCacheScope.store.clear();
    platformStatus = "suspended";
    userIsPlatformAdmin = false;
    const blockedRes = await writeGuard("financeRead");
    expect(blockedRes.allowed).toBe(false);
    expect(platformAdminChecks).toBe(1);

    // Suspended madrasa + platform-admin -> checks is_platform_admin and allows
    requestCacheScope.store.clear();
    platformStatus = "suspended";
    userIsPlatformAdmin = true;
    const bypassRes = await writeGuard("financeRead");
    expect(bypassRes.allowed).toBe(true);
    expect(platformAdminChecks).toBe(2);
  });

  it("5. getGlOverviewStatus runs schema readiness and journal entries lookup in parallel", async () => {
    const RTT = 30;
    const fakeDb = {
      from: vi.fn((table: string) => ({
        select: () => ({
          limit: async () => {
            await delay(RTT);
            return { data: [{ id: "acc-1" }], error: null };
          },
          eq: async () => {
            await delay(RTT);
            if (table === "gl_journal_entries") {
              return {
                data: [
                  { id: "je-1", source_type: "OPENING", entry_date: "2026-01-01" },
                  { id: "je-2", source_type: "FEE_PAYMENT", entry_date: "2026-01-02" },
                ],
                error: null,
              };
            }
            return { data: [], error: null };
          },
        }),
      })),
    };

    const { getGlOverviewStatus } = await import("@/lib/finance/double-entry-server");
    const t0 = performance.now();
    const res = await getGlOverviewStatus("m-gl-1", fakeDb);
    const elapsed = performance.now() - t0;

    expect(res).toEqual({
      schemaReady: true,
      openingPosted: true,
      openingDate: "2026-01-01",
      journalCount: 2,
    });
    expect(elapsed).toBeLessThan(55);
  });

  it("6. dashboard page streams secondary widgets via Suspense and retains F138 head counts", () => {
    const dashSrc = readFileSync(
      resolve(process.cwd(), "app/dashboard/page.tsx"),
      "utf8"
    );
    expect(dashSrc).toContain("<Suspense fallback={null}>");
    expect(dashSrc).toContain("<SetupGuideCard />");
    expect(dashSrc).toContain("DashboardEarlyWarningSection");
    expect(dashSrc).toContain("DashboardAnomalyBannerSection");
    expect(dashSrc).toContain("DashboardHifzSummarySection");
    expect(dashSrc).toContain("DashboardSickStudentsSection");
    expect(dashSrc).toContain("DashboardSchedulerAlertsSection");
    expect(dashSrc).toContain('select("id", { count: "exact", head: true })');
  });
});
