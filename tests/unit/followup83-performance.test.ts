import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockCreateAdminClient,
  mockCreateClient,
  mockGetAuthUser,
  mockGetWebAppSession,
  requestCacheScope,
} = vi.hoisted(() => ({
  mockCreateAdminClient: vi.fn(),
  mockCreateClient: vi.fn(),
  mockGetAuthUser: vi.fn(),
  mockGetWebAppSession: vi.fn(),
  requestCacheScope: {
    store: new Map<Function, Map<string, any>>(),
  },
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
        if (fnMap.has(key)) {
          return fnMap.get(key);
        }
        const val = fn(...args);
        fnMap.set(key, val);
        return val;
      }) as T;
    },
  };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mockCreateAdminClient,
}));

vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: mockCreateAdminClient,
  createClient: mockCreateClient,
  getAuthUser: mockGetAuthUser,
  getWebAppSession: mockGetWebAppSession,
}));

describe("FOLLOWUP83 — Non-structural data fetch & save memoisation and parallelisation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requestCacheScope.store.clear();
  });

  it("memoises loadServerPermissions per request and invalidates immediately when writeJsonStore updates the security store", async () => {
    let securityReads = 0;
    let currentSecurityStore: Record<string, any> = {
      custom_roles: [],
      user_security_profiles: {},
    };

    const adminDb = {
      from: vi.fn((table: string) => {
        if (table === "users") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: "u-perf-1",
                    madrasa_id: "m-perf-1",
                    role: "admin",
                    full_name: "অ্যাডমিন",
                    email: "admin@test.bd",
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "madrasas") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => {
                  securityReads++;
                  return {
                    data: {
                      id: "m-perf-1",
                      registration_no: "REG-101",
                      security_metadata: currentSecurityStore,
                    },
                    error: null,
                  };
                },
              }),
            }),
            update: (payload: any) => ({
              eq: () => ({
                select: () => ({
                  maybeSingle: async () => {
                    if (payload.security_metadata) {
                      currentSecurityStore = payload.security_metadata;
                    }
                    return { data: { id: "m-perf-1" }, error: null };
                  },
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table: ${table}`);
      }),
    };

    mockCreateAdminClient.mockResolvedValue(adminDb);

    const { loadServerPermissions } = await import("@/lib/permissions-server");
    const { writeJsonStore } = await import("@/lib/madrasa-store");

    const first = await loadServerPermissions("u-perf-1", "m-perf-1");
    const second = await loadServerPermissions("u-perf-1", "m-perf-1");

    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(securityReads).toBe(1);
    expect(first?.status).toBe("ACTIVE");

    // Writing to the security store increments the request revision and invalidates the permission cache
    await writeJsonStore("m-perf-1", "security", {
      custom_roles: [],
      user_security_profiles: {
        "u-perf-1": {
          userId: "u-perf-1",
          madrasaId: "m-perf-1",
          primaryRole: "admin",
          roles: ["admin"],
          status: "SUSPENDED",
        },
      },
    });

    const third = await loadServerPermissions("u-perf-1", "m-perf-1");
    expect(third).not.toBe(first);
    expect(third?.status).toBe("SUSPENDED");
  });

  it("cross-populates non-strict getMadrasaMetadata cache when strict getMadrasaMetadata(id, true) resolves first", async () => {
    let madrasaSelectCount = 0;
    const adminDb = {
      from: vi.fn(() => ({
        select: () => ({
          eq: () => ({
            single: async () => {
              madrasaSelectCount++;
              return {
                data: {
                  id: "m-meta-cross-1",
                  name: "জামিয়া টেস্ট",
                  metadata: { id_prefix: "JT" },
                  registration_no: "REG-JT-1",
                },
                error: null,
              };
            },
          }),
        }),
      })),
    };
    mockCreateAdminClient.mockResolvedValue(adminDb);

    const { getMadrasaMetadata } = await import("@/lib/sessions");

    const strictMeta = await getMadrasaMetadata("m-meta-cross-1", true);
    const nonStrictMeta = await getMadrasaMetadata("m-meta-cross-1", false);

    expect(strictMeta.id_prefix).toBe("JT");
    expect(nonStrictMeta.id_prefix).toBe("JT");
    expect(madrasaSelectCount).toBe(1);
  });

  it("memoises checkMadrasaPlatformAccess and checkPlatformAdminForUser per request and invalidates on updateMadrasaPlatformStatus", async () => {
    let madrasaStatusReads = 0;
    let userAdminReads = 0;
    let currentPlatformStatus = "active";

    const adminDb = {
      from: vi.fn((table: string) => {
        if (table === "madrasas") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => {
                  madrasaStatusReads++;
                  return {
                    data: {
                      id: "m-plat-1",
                      name: "টেস্ট মাদরাসা",
                      platform_status: currentPlatformStatus,
                    },
                    error: null,
                  };
                },
              }),
            }),
            update: (payload: any) => ({
              eq: async () => {
                if (payload.platform_status) {
                  currentPlatformStatus = payload.platform_status;
                }
                return { error: null };
              },
            }),
          };
        }
        if (table === "users") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => {
                  userAdminReads++;
                  return {
                    data: {
                      id: "u-plat-1",
                      email: "root@qawmierp.shop",
                      full_name: "Root Admin",
                      madrasa_id: "m-plat-1",
                      is_platform_admin: true,
                    },
                    error: null,
                  };
                },
              }),
            }),
          };
        }
        if (table === "madrasa_settings") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    order: () => ({
                      limit: () => ({
                        maybeSingle: async () => ({ data: null, error: null }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        return {};
      }),
    };

    mockCreateAdminClient.mockResolvedValue(adminDb);

    const {
      checkMadrasaPlatformAccess,
      isUserPlatformAdmin,
      setMadrasaPlatformStatus,
    } = await import("@/lib/platform-admin-server");

    const [access1, access2, isAdmin1, isAdmin2] = await Promise.all([
      checkMadrasaPlatformAccess("m-plat-1"),
      checkMadrasaPlatformAccess("m-plat-1"),
      isUserPlatformAdmin("u-plat-1"),
      isUserPlatformAdmin("u-plat-1"),
    ]);

    expect(access1.allowed).toBe(true);
    expect(access2.allowed).toBe(true);
    expect(isAdmin1).toBe(true);
    expect(isAdmin2).toBe(true);
    expect(madrasaStatusReads).toBe(1);
    expect(userAdminReads).toBe(1);

    // Status update invalidates the request cache for that madrasa
    const updateRes = await setMadrasaPlatformStatus(
      {
        madrasaId: "m-plat-1",
        nextStatus: "suspended",
        actor: {
          userId: "u-plat-1",
          email: "root@qawmierp.shop",
          fullName: "Root Admin",
          madrasaId: "m-plat-1",
        },
      },
      undefined,
      async () => {}
    );
    expect(updateRes.ok).toBe(true);

    const accessAfterSuspend = await checkMadrasaPlatformAccess("m-plat-1");
    expect(accessAfterSuspend.allowed).toBe(false);
    expect(accessAfterSuspend.status).toBe("suspended");
  });

  it("short-circuits webTeacher(false) for non-teacher admin roles without querying teachers or classes", async () => {
    let teacherTableQueries = 0;
    let classTableQueries = 0;

    mockGetWebAppSession.mockResolvedValue({
      user: { id: "u-admin-only", email: "admin@madrasa.bd" },
      session: { madrasa_id: "m-short-1", role: "super_admin" },
    });

    const adminDb = {
      from: vi.fn((table: string) => {
        if (table === "users") {
          return {
            select: () => ({
              eq: () => {
                const chain: any = {
                  eq: () => chain,
                  maybeSingle: async () => ({
                    data: {
                      id: "u-admin-only",
                      madrasa_id: "m-short-1",
                      role: "super_admin",
                      full_name: "প্রধান মুহতামিম",
                      email: "admin@madrasa.bd",
                    },
                    error: null,
                  }),
                };
                return chain;
              },
            }),
          };
        }
        if (table === "madrasas") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: "m-short-1",
                    platform_status: "active",
                    security_metadata: {},
                    metadata: {},
                  },
                  error: null,
                }),
                single: async () => ({
                  data: {
                    id: "m-short-1",
                    platform_status: "active",
                    metadata: {},
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "teachers") {
          teacherTableQueries++;
          return {
            select: () => ({
              eq: async () => ({ data: [], error: null }),
            }),
          };
        }
        if (table === "classes") {
          classTableQueries++;
          return {
            select: () => ({
              or: () => ({
                order: async () => ({ data: [], error: null }),
              }),
              eq: () => ({
                order: async () => ({ data: [], error: null }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table query: ${table}`);
      }),
    };

    mockCreateAdminClient.mockResolvedValue(adminDb);

    const { webTeacher } = await import("@/lib/portal/identity");
    const teacherCtx = await webTeacher(false);

    expect(teacherCtx).toBeNull();
    expect(teacherTableQueries).toBe(0);
    expect(classTableQueries).toBe(0);
  });

  it("executes all 7 getFeeMetadata reads in a single parallel wave instead of 3 sequential waves", async () => {
    const SIMULATED_LATENCY_MS = 25;
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

    const makeDelayedChain = (rowsData: any[]) => {
      const resultPromise = delay(SIMULATED_LATENCY_MS).then(() => ({
        data: rowsData,
        error: null,
      }));
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        range: () => resultPromise,
        limit: () => resultPromise,
        single: () =>
          delay(SIMULATED_LATENCY_MS).then(() => ({
            data: {
              id: "m-fee-wave-1",
              metadata: {
                student_fees: [
                  {
                    id: "sf-1",
                    student_id: "st-1",
                    payable_amount: 1000,
                    paid_amount: 0,
                    due_amount: 1000,
                    status: "UNPAID",
                  },
                ],
                discounts: [],
              },
            },
            error: null,
          })),
        then: resultPromise.then.bind(resultPromise),
      };
      return chain;
    };

    const adminDb = {
      from: vi.fn((table: string) => {
        if (table === "madrasas") return makeDelayedChain([]);
        if (table === "fee_types") return makeDelayedChain([]);
        if (table === "fee_structures") return makeDelayedChain([]);
        if (table === "student_fees") return makeDelayedChain([]);
        if (table === "fee_payments") return makeDelayedChain([]);
        if (table === "fee_audit_logs") return makeDelayedChain([]);
        if (table === "fee_discount_waivers") return makeDelayedChain([]);
        return makeDelayedChain([]);
      }),
    };

    mockCreateAdminClient.mockResolvedValue(adminDb);

    const { getFeeMetadata } = await import("@/lib/fee-store");
    const t0 = performance.now();
    const res = await getFeeMetadata("m-fee-wave-1");
    const elapsedMs = performance.now() - t0;

    expect(res.student_fees).toHaveLength(1);
    // 3 sequential waves of 25ms would take >= 75ms; 1 parallel wave completes well under 65ms
    expect(elapsedMs).toBeLessThan(68);
  });
});
