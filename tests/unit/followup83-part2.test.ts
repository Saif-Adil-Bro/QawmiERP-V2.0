import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockCreateAdminClient,
  mockCreateClient,
  mockGetAuthUser,
  mockGetWebAppSession,
  mockWriteGuard,
  requestCacheScope,
} = vi.hoisted(() => ({
  mockCreateAdminClient: vi.fn(),
  mockCreateClient: vi.fn(),
  mockGetAuthUser: vi.fn(),
  mockGetWebAppSession: vi.fn(),
  mockWriteGuard: vi.fn(),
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

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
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

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: mockWriteGuard,
}));

describe("FOLLOWUP83 Part 2 — Item 1 (/dashboard/notifications root cause) & Item 2 (getAllMadrasasWithPrefixes cache)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requestCacheScope.store.clear();
    mockWriteGuard.mockResolvedValue({
      allowed: true,
      madrasaId: "1a61e28a-0935-4b77-a478-23cdb2bfb3be",
      userId: "u-admin-1",
      role: "super_admin",
    });
  });

  describe("ITEM 1 — Notifications & Activity Logs root causes", () => {
    it("normalizes sendInAppNotification records in meta.system_notifications so link/title/description/timestamp are never undefined", async () => {
      const tenantId = "1a61e28a-0935-4b77-a478-23cdb2bfb3be";
      let madrasaUpdateCalls = 0;

      // Realistic metadata containing raw sendInAppNotification items (which previously lacked `link`, `title`, `description`, `timestamp`, `category`, `status`, `sourceModule`)
      const realisticMetadata = {
        id_prefix: "MUSE",
        system_notifications: [
          {
            id: "inapp-ew-1",
            event: "early_warning_alert",
            subject: "ঝুঁকিপূর্ণ শিক্ষার্থী সতর্কতা",
            body: "আবদুল্লাহ আল আমিন (MUSE-480004) এর বকেয়া ও উপস্থিতি ঝুঁকি চিহ্নিত হয়েছে।",
            read: false,
            created_at: "2026-12-05T05:00:00.000Z",
            metadata: {
              severity: "CRITICAL",
            },
          },
          {
            id: 987654,
            event: "fee_payment_received",
            subject: "অনলাইন ফি পরিশোধ সম্পন্ন",
            body: "ডিসেম্বর ২০২৬ এর ফি ৳১,০০০ পরিশোধিত হয়েছে।",
            read: true,
            created_at: "not-a-valid-date",
          },
        ],
        admissions: [],
        student_leave_applications: [],
        teacher_leave_applications: [],
        zakat_donations: [
          {
            id: "don-101",
            donor_name: "আব্দুর রহমান",
            amount: 5000,
            status: "PENDING",
            date: "2026-12-05T04:00:00.000Z",
          },
        ],
      };

      const makeEmptyQueryChain = () => {
        const resolved = Promise.resolve({ data: [], error: null });
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          or: () => chain,
          in: () => chain,
          like: () => chain,
          ilike: () => chain,
          gte: () => chain,
          lte: () => chain,
          order: () => chain,
          range: () => resolved,
          limit: () => resolved,
          maybeSingle: () => Promise.resolve({ data: null, error: null }),
          single: () => Promise.resolve({ data: null, error: null }),
          then: resolved.then.bind(resolved),
        };
        return chain;
      };

      mockGetWebAppSession.mockResolvedValue({
        user: { id: "u-admin-1", email: "admin@muse.bd" },
        session: { madrasa_id: tenantId, role: "super_admin" },
      });
      mockGetAuthUser.mockResolvedValue({ id: "u-admin-1", email: "admin@muse.bd" });

      const adminDb = {
        from: vi.fn((table: string) => {
          if (table === "madrasas") {
            return {
              select: () => ({
                eq: () => ({
                  single: async () => ({
                    data: {
                      id: tenantId,
                      name: "মাদরাসাতুল মুসলিমীন",
                      platform_status: "active",
                      metadata: realisticMetadata,
                      registration_no: JSON.stringify(realisticMetadata),
                    },
                    error: null,
                  }),
                  maybeSingle: async () => ({
                    data: {
                      id: tenantId,
                      name: "মাদরাসাতুল মুসলিমীন",
                      platform_status: "active",
                      security_metadata: {},
                      metadata: realisticMetadata,
                    },
                    error: null,
                  }),
                }),
              }),
              update: () => {
                madrasaUpdateCalls++;
                return {
                  eq: async () => ({ error: null }),
                };
              },
            };
          }
          if (table === "users") {
            return {
              select: () => ({
                eq: () => {
                  const chain: any = {
                    eq: () => chain,
                    maybeSingle: async () => ({
                      data: {
                        id: "u-admin-1",
                        madrasa_id: tenantId,
                        role: "super_admin",
                        full_name: "মুহতামিম",
                        email: "admin@muse.bd",
                      },
                      error: null,
                    }),
                    single: async () => ({
                      data: {
                        id: "u-admin-1",
                        madrasa_id: tenantId,
                        role: "super_admin",
                        full_name: "মুহতামিম",
                        email: "admin@muse.bd",
                      },
                      error: null,
                    }),
                  };
                  return chain;
                },
              }),
            };
          }
          return makeEmptyQueryChain();
        }),
      };

      mockCreateAdminClient.mockResolvedValue(adminDb);
      mockCreateClient.mockResolvedValue(adminDb);

      const { getGlobalNotifications } = await import("@/app/actions/notifications");
      const res = await getGlobalNotifications(100);

      expect(res.notifications.length).toBeGreaterThanOrEqual(3);

      // Every notification item MUST have a non-empty string `link` (prevents Next.js <Link href={undefined}> crash)
      for (const item of res.notifications) {
        expect(typeof item.id).toBe("string");
        expect(item.id.length).toBeGreaterThan(0);
        expect(typeof item.link).toBe("string");
        expect(item.link.startsWith("/")).toBe(true);
        expect(typeof item.title).toBe("string");
        expect(item.title.length).toBeGreaterThan(0);
        expect(typeof item.description).toBe("string");
        expect(typeof item.timestamp).toBe("string");
        expect(Number.isNaN(new Date(item.timestamp).getTime())).toBe(false);
        expect(typeof item.category).toBe("string");
        expect(typeof item.severity).toBe("string");
        expect(typeof item.status).toBe("string");
        expect(typeof item.sourceModule).toBe("string");
      }

      const earlyWarningItem = res.notifications.find((i) => i.id === "inapp-ew-1");
      expect(earlyWarningItem).toBeDefined();
      expect(earlyWarningItem?.title).toBe("ঝুঁকিপূর্ণ শিক্ষার্থী সতর্কতা");
      expect(earlyWarningItem?.description).toContain("আবদুল্লাহ আল আমিন");
      expect(earlyWarningItem?.severity).toBe("WARNING");
      expect(earlyWarningItem?.status).toBe("PENDING");
      expect(earlyWarningItem?.link).toBe("/dashboard/notifications");

      const numericIdItem = res.notifications.find((i) => i.id === "987654");
      expect(numericIdItem).toBeDefined();
      expect(numericIdItem?.status).toBe("RESOLVED");
      expect(numericIdItem?.link).toBe("/dashboard/notifications");

      // Stats must be finite numbers
      expect(Number.isFinite(res.stats.total)).toBe(true);
      expect(Number.isFinite(res.stats.unread)).toBe(true);
      expect(Number.isFinite(res.stats.pendingAlerts)).toBe(true);
      expect(Number.isFinite(res.stats.pendingDonations)).toBe(true);

      // Reading notifications must NEVER trigger a madrasas UPDATE (even when meta.admissions is empty)
      expect(madrasaUpdateCalls).toBe(0);
    });

    it("returns a complete shape from getActivityLogs when writeGuard denies access and never mutates metadata or writes on read", async () => {
      const tenantId = "1a61e28a-0935-4b77-a478-23cdb2bfb3be";
      const { getActivityLogs } = await import("@/app/actions/activity-logs");

      // 1. Unauthorized writeGuard fallback must return complete { success: false, logs: [], stats: ... } shape
      mockWriteGuard.mockResolvedValueOnce({
        allowed: false,
        fallback: { error: "অনুমতি নেই" },
      });

      const deniedRes = await getActivityLogs({ limit: 150 });
      expect(deniedRes.success).toBe(false);
      expect(Array.isArray(deniedRes.logs)).toBe(true);
      expect(deniedRes.logs).toHaveLength(0);
      expect(deniedRes.stats).toEqual({
        totalLogs: 0,
        todayCount: 0,
        weekCount: 0,
        successCount: 0,
        moduleCounts: {},
      });

      // 2. Authorized call with mixed legacy seed logs, partial runtime logs, object audit details, and array st.classes
      let madrasaUpdateCalls = 0;
      const sourceMetadata = {
        activity_logs: [
          {
            id: "act_seed_1",
            actor_name: "মাওলানা আব্দুল্লাহ আল-মামুন",
            title: "দৈনিক শ্রেণি হাজিরা গ্রহণ সম্পন্ন",
          },
          {
            id: "act_real_1",
            module: "FINANCE",
            action_type: "PAYMENT",
            title: "অনলাইন ফি গ্রহণ",
            // Intentionally missing description, module_name_bn, actor_name, severity, and valid timestamp
            timestamp: "invalid-timestamp",
          },
        ],
        audit_logs: [
          {
            id: "aud_obj_1",
            action: " FEE_WAIVER_APPROVED ",
            user: "মুহতামিম",
            role: " প্রিন্সিপাল ",
            details: { student: "MUSE-480004", amount: 500 },
            timestamp: "2026-12-05T04:30:00.000Z",
          },
        ],
        zakat_donations: [
          {
            id: "zd-1",
            donor_name: "হাজী করিম",
            amount: 2000,
            status: "APPROVED",
            date: "2026-12-05T03:00:00.000Z",
          },
        ],
      };

      const makeTableChain = (rows: any[]) => {
        const resolved = Promise.resolve({ data: rows, error: null });
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: () => resolved,
          then: resolved.then.bind(resolved),
        };
        return chain;
      };

      mockGetAuthUser.mockResolvedValue({ id: "u-admin-1", email: "admin@muse.bd" });

      const adminDb = {
        from: vi.fn((table: string) => {
          if (table === "users") {
            return {
              select: () => ({
                eq: () => ({
                  single: async () => ({
                    data: { id: "u-admin-1", madrasa_id: tenantId, role: "super_admin" },
                    error: null,
                  }),
                  maybeSingle: async () => ({
                    data: { id: "u-admin-1", madrasa_id: tenantId, role: "super_admin" },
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
                  single: async () => ({
                    data: {
                      id: tenantId,
                      name: "মাদরাসাতুল মুসলিমীন",
                      metadata: sourceMetadata,
                    },
                    error: null,
                  }),
                }),
              }),
              update: () => {
                madrasaUpdateCalls++;
                return {
                  eq: async () => ({ error: null }),
                };
              },
            };
          }
          if (table === "fee_audit_logs") {
            return makeTableChain([
              {
                id: "fal-1",
                action: "ONLINE_PAYMENT_SETTLED",
                details: { txn: "SSL-1001" },
                performed_by: "সিস্টেম",
                created_at: "2026-12-05T05:10:00.000Z",
              },
            ]);
          }
          if (table === "students") {
            return makeTableChain([
              {
                id: "st-1",
                first_name: "আবদুল্লাহ",
                last_name: "আল আমিন",
                roll_number: "4",
                created_at: "2026-12-01T10:00:00.000Z",
                classes: [{ name: "হিফজ বিভাগ" }],
              },
            ]);
          }
          return makeTableChain([]);
        }),
      };

      mockCreateAdminClient.mockResolvedValue(adminDb);
      mockCreateClient.mockResolvedValue(adminDb);

      const okRes = await getActivityLogs({ limit: 150 });
      expect(okRes.success).toBe(true);
      expect(okRes.logs.length).toBeGreaterThanOrEqual(4);

      // Fake seed log must be filtered out without mutating sourceMetadata.activity_logs
      expect(okRes.logs.some((l) => l.id === "act_seed_1")).toBe(false);
      expect(sourceMetadata.activity_logs).toHaveLength(2);
      expect(madrasaUpdateCalls).toBe(0);

      // Every returned log must have safe string fields and valid timestamps
      for (const log of okRes.logs) {
        expect(typeof log.id).toBe("string");
        expect(typeof log.title).toBe("string");
        expect(typeof log.description).toBe("string");
        expect(typeof log.actor_name).toBe("string");
        expect(typeof log.actor_role).toBe("string");
        expect(typeof log.module_name_bn).toBe("string");
        expect(Number.isNaN(new Date(log.timestamp).getTime())).toBe(false);
      }

      const studentLog = okRes.logs.find((l) => l.id === "std_reg_st-1");
      expect(studentLog?.description).toContain("হিফজ বিভাগ");
    });
  });

  describe("ITEM 2 — getAllMadrasasWithPrefixes fixtures, TTL cache, and invalidation", () => {
    it("produces identical { id, name, prefix, raw } output for metadata prefix, registration_no JSON prefix, and name-derived prefix with collision disambiguation", async () => {
      const fixtureRows = [
        // (a) Tenant with short_code / id_prefix in metadata
        {
          id: "1a61e28a-0935-4b77-a478-23cdb2bfb3be",
          name: "মাদরাসাতুল মুসলিমীন",
          metadata: { short_code: "muse", id_prefix: "MUSE" },
          registration_no: null,
          created_at: "2026-01-01T00:00:00.000Z",
        },
        // (b) Tenant with prefix in registration_no JSON
        {
          id: "2b72f39b-1046-4c88-b589-34dec3cfc4cf",
          name: "আলহাজ্ব আবুল হোসেন মাদরাসা",
          metadata: {},
          registration_no: JSON.stringify({ prefix: "AHM", reg_no: "REG-2026" }),
          created_at: "2026-01-02T00:00:00.000Z",
        },
        // (c1) Tenant with neither (derived from Bengali name "দারুল উলুম মাদরাসা" -> "DU")
        {
          id: "3c83a40c-2157-4d99-c690-45efd4dfd5df",
          name: "দারুল উলুম মাদরাসা",
          metadata: {},
          registration_no: "PLAIN-REG-NO",
          created_at: "2026-01-03T00:00:00.000Z",
        },
        // (c2) Second tenant whose name derives to the same base ("দারুল উলুম" -> disambiguated to "DUA")
        {
          id: "4d94b51d-3268-4e00-d701-56f0e5e0e6e0",
          name: "দারুল উলুম",
          metadata: null,
          registration_no: null,
          created_at: "2026-01-04T00:00:00.000Z",
        },
      ];

      let dbSelectCount = 0;
      const adminDb = {
        from: vi.fn((table: string) => {
          expect(table).toBe("madrasas");
          return {
            select: () => ({
              order: async () => {
                dbSelectCount++;
                return { data: fixtureRows, error: null };
              },
            }),
          };
        }),
      };

      mockCreateAdminClient.mockResolvedValue(adminDb);

      const {
        getAllMadrasasWithPrefixes,
        invalidateMadrasaPrefixDirectoryCache,
      } = await import("@/lib/madrasa-prefix-server");

      invalidateMadrasaPrefixDirectoryCache();

      // Call concurrently and sequentially within TTL window
      const [res1, res2] = await Promise.all([
        getAllMadrasasWithPrefixes(),
        getAllMadrasasWithPrefixes(),
      ]);
      const res3 = await getAllMadrasasWithPrefixes();

      expect(dbSelectCount).toBe(1);
      expect(res1).toEqual([
        {
          id: "1a61e28a-0935-4b77-a478-23cdb2bfb3be",
          name: "মাদরাসাতুল মুসলিমীন",
          prefix: "MUSE",
          raw: fixtureRows[0],
        },
        {
          id: "2b72f39b-1046-4c88-b589-34dec3cfc4cf",
          name: "আলহাজ্ব আবুল হোসেন মাদরাসা",
          prefix: "AHM",
          raw: fixtureRows[1],
        },
        {
          id: "3c83a40c-2157-4d99-c690-45efd4dfd5df",
          name: "দারুল উলুম মাদরাসা",
          prefix: "DU",
          raw: fixtureRows[2],
        },
        {
          id: "4d94b51d-3268-4e00-d701-56f0e5e0e6e0",
          name: "দারুল উলুম",
          prefix: "DUA",
          raw: fixtureRows[3],
        },
      ]);
      expect(res2).toEqual(res1);
      expect(res3).toEqual(res1);

      // Mutating a returned array must not corrupt the cached directory
      res1.pop();
      const res4 = await getAllMadrasasWithPrefixes();
      expect(res4).toHaveLength(4);
      expect(dbSelectCount).toBe(1);

      // Explicit invalidation forces a fresh DB read on the next call
      invalidateMadrasaPrefixDirectoryCache();
      const res5 = await getAllMadrasasWithPrefixes();
      expect(res5).toHaveLength(4);
      expect(dbSelectCount).toBe(2);
    });
  });
});
