import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";

describe("FOLLOWUP143+144 — Part A: Mobile dashboard review/ledger finance completeness", () => {
  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("exposes review_balance, review_count, and ledger_net_balance beside confirmed net_balance when all income is review-flagged", async () => {
    vi.resetModules();

    const mockAdmin = {
      from: (table: string) => {
        const makeResult = () => {
          if (table === "students") return { data: [{ id: "stu-1" }], count: 1, error: null };
          if (table === "teachers") return { data: null, count: 2, error: null };
          if (table === "classes") return { data: null, count: 1, error: null };
          return { data: [], count: 0, error: null };
        };
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          gte: () => chain,
          lte: () => chain,
          then: (resolve: any, reject: any) => Promise.resolve(makeResult()).then(resolve, reject),
        };
        return chain;
      },
    };

    vi.doMock("@/lib/mobile-api", async (orig) => {
      const actual = await orig<typeof import("@/lib/mobile-api")>();
      return {
        ...actual,
        authenticateMobileRequest: vi.fn(async () => ({
          ok: true as const,
          adminClient: mockAdmin,
          ctx: {
            userId: "admin-1",
            email: "admin@test.edu",
            madrasaId: TENANT_A,
            role: "admin",
            roles: ["admin"],
            permissions: ["finance.view"],
            isPortalUser: false,
            user: { id: "admin-1" },
            userRow: { role: "admin" },
            permCtx: null,
          },
        })),
      };
    });

    vi.doMock("@/lib/finance/read-books", () => ({
      readBooks: vi.fn(async () => ({
        funds: [{ id: "fund-general", name: "সাধারণ ফান্ড", category: "General" }],
        donations: [
          {
            id: "don-review-1",
            amount: 5000,
            donation_date: "2026-12-10",
            status: "COMPLETED",
            finance_review_reason: "missing_fund_match",
          },
        ],
        expenses: [],
        bazar: [],
        journals: [],
        payments: [],
        bills: [],
        feeTypes: [],
        meta: {},
      })),
    }));
    vi.doMock("@/lib/fee-store", () => ({ getFeeMetadata: vi.fn(async () => ({})) }));
    vi.doMock("@/lib/madrasa-store", () => ({ readJsonStore: vi.fn(async () => ({})) }));
    vi.doMock("@/lib/sessions", () => ({ getMadrasaMetadata: vi.fn(async () => ({})), saveMadrasaMetadata: vi.fn(async () => true) }));

    const { GET } = await import("@/app/api/mobile/dashboard/route");
    const res = await GET(
      new NextRequest("https://staging.qawmierp.shop/api/mobile/dashboard", {
        headers: { authorization: "Bearer admin-token" },
      })
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.stats.total_income).toBe(5000);
    expect(body.data.stats.net_balance).toBe(0);
    expect(body.data.stats.review_balance).toBe(5000);
    expect(body.data.stats.review_count).toBe(1);
    expect(body.data.stats.ledger_net_balance).toBe(5000);
  });
});

describe("FOLLOWUP143+144 — Parts B & C: Communication guards, SSRF, key masking & SMS honesty", () => {
  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("denies portal role on all SMS gateway actions BEFORE dispatch and never leaks apiKey", async () => {
    vi.resetModules();

    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const guardState = {
      allowed: false,
      error: "পোর্টাল থেকে অনুমতি নেই।",
    };

    const metaStore: Record<string, any> = {
      [TENANT_A]: {
        sms_gateway: {
          provider: "mram",
          isEnabled: true,
          apiEndpoint: "https://sms.mram.com.bd/smsapi",
          apiKey: "SUPER_SECRET_LIVE_KEY_9999",
          senderId: "MADRASA",
          httpMethod: "GET",
        },
      },
    };

    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn(async () =>
        guardState.allowed
          ? { allowed: true, madrasaId: TENANT_A, userId: "admin-1", actorEmail: "admin@test.edu" }
          : { allowed: false, error: guardState.error, fallback: { error: guardState.error } }
      ),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: vi.fn(async () => ({})),
      getAuthUser: vi.fn(async () => ({ id: "portal-1" })),
    }));
    vi.doMock("@/app/actions/students", () => ({ getAuthMadrasaId: vi.fn(async () => TENANT_A) }));
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async (id: string) => structuredClone(metaStore[id] || {})),
      patchMadrasaMetadata: vi.fn(async (id: string, patch: Record<string, any>) => {
        metaStore[id] = { ...(metaStore[id] || {}), ...patch };
        return true;
      }),
    }));

    const comm = await import("@/app/actions/communication");

    // Portal role denied on every SMS gateway action
    const cfgDenied = await comm.getSMSGatewayConfig();
    expect(cfgDenied.error).toBeTruthy();
    expect(cfgDenied.apiKey).toBe("");
    expect(JSON.stringify(cfgDenied)).not.toContain("SUPER_SECRET_LIVE_KEY_9999");

    const testDenied = await comm.testSMSGateway({ apiEndpoint: "https://sms.mram.com.bd/smsapi" });
    expect(testDenied.success).toBe(false);
    expect(testDenied.statusCode).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();

    const balDenied = await comm.checkSMSBalance();
    expect(balDenied.error).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();

    const keyDenied = await comm.retrieveMramApiKey("user", "pass");
    expect(keyDenied.error).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();

    const dlrDenied = await comm.getMramDeliveryReport();
    expect(dlrDenied.error).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();

    const ipDenied = await comm.getServerOutboundIP();
    expect(ipDenied).toBe("");
    expect(fetchSpy).not.toHaveBeenCalled();

    // Even when authorized admin reads/saves config, raw apiKey never reaches client response
    guardState.allowed = true;
    const cfgAllowed = await comm.getSMSGatewayConfig();
    expect(cfgAllowed.apiKey).toBe("");
    expect(cfgAllowed.hasApiKey).toBe(true);
    expect(cfgAllowed.apiKeyMasked).toContain("****");
    expect(JSON.stringify(cfgAllowed)).not.toContain("SUPER_SECRET_LIVE_KEY_9999");

    // Saving blank apiKey preserves stored server key and strips customHeaders
    const saveRes = await comm.saveSMSGatewayConfig({
      senderId: "NEW_SENDER",
      apiKey: "",
      customHeaders: { "X-Evil": "1" },
    });
    expect(saveRes.success).toBe(true);
    expect(metaStore[TENANT_A].sms_gateway.apiKey).toBe("SUPER_SECRET_LIVE_KEY_9999");
    expect(metaStore[TENANT_A].sms_gateway.customHeaders).toBeUndefined();
    expect(JSON.stringify(saveRes)).not.toContain("SUPER_SECRET_LIVE_KEY_9999");

    // SSRF blocked on custom endpoint
    const ssrfRes = await comm.saveSMSGatewayConfig({
      provider: "custom",
      apiEndpoint: "http://169.254.169.254/latest/meta-data/",
    });
    expect(ssrfRes.error).toBeTruthy();
    const ssrfTest = await comm.testSMSGateway({
      provider: "custom",
      apiEndpoint: "https://127.0.0.1/internal",
    });
    expect(ssrfTest.success).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("denies portal role on getAbsenceAlertData and getFeeAlertStudentsData", async () => {
    vi.resetModules();

    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn(async () => ({
        allowed: false,
        error: "অনুমতি নেই।",
        fallback: { error: "অনুমতি নেই।" },
      })),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createAdminClient: vi.fn(async () => {
        throw new Error("DB must not be queried when guard denies");
      }),
      createClient: vi.fn(async () => ({})),
      getAuthUser: vi.fn(async () => ({ id: "portal-user" })),
    }));
    vi.doMock("@/app/actions/students", () => ({ getAuthMadrasaId: vi.fn(async () => TENANT_A) }));

    const parentComm = await import("@/app/actions/parent-communication");
    const absenceRes = await parentComm.getAbsenceAlertData();
    expect(absenceRes.absentStudents).toEqual([]);
    expect((absenceRes as any).error).toBeTruthy();

    const feeRes = await parentComm.getFeeAlertStudentsData();
    expect(feeRes.feeStudents).toEqual([]);
    expect(feeRes.totalDueOverall).toBe(0);
    expect((feeRes as any).error).toBeTruthy();
  });

  it("logs Simulated (never Sent) for unconfigured SMS, falls back templates to metadata, and rejects provider HTTP 200 error codes", async () => {
    vi.resetModules();

    const smsLogsInserted: any[] = [];
    const metaStore: Record<string, any> = {
      [TENANT_A]: {},
    };
    let templateSqlError: any = {
      code: "42P01",
      message: 'relation "public.sms_templates" does not exist',
    };

    const fakeSupabase = {
      from: (table: string) => {
        if (table === "sms_logs") {
          return {
            insert: async (payload: any) => {
              if (Array.isArray(payload)) smsLogsInserted.push(...payload);
              else smsLogsInserted.push(payload);
              return { error: null };
            },
          };
        }
        if (table === "sms_templates") {
          return {
            select: () => ({
              eq: () => ({
                order: async () => ({ data: null, error: templateSqlError }),
              }),
            }),
            insert: async () => ({ error: templateSqlError }),
            update: () => ({ eq: () => ({ eq: async () => ({ error: templateSqlError }) }) }),
            delete: () => ({ eq: () => ({ eq: async () => ({ error: templateSqlError }) }) }),
          };
        }
        return {};
      },
    };

    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn(async () => ({
        allowed: true,
        madrasaId: TENANT_A,
        userId: "admin-1",
      })),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: vi.fn(async () => fakeSupabase),
      getAuthUser: vi.fn(async () => ({ id: "admin-1" })),
    }));
    vi.doMock("@/app/actions/students", () => ({ getAuthMadrasaId: vi.fn(async () => TENANT_A) }));
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async (id: string) => structuredClone(metaStore[id] || {})),
      patchMadrasaMetadata: vi.fn(async (id: string, patch: Record<string, any>) => {
        metaStore[id] = { ...(metaStore[id] || {}), ...patch };
        return true;
      }),
    }));

    const comm = await import("@/app/actions/communication");

    // 1. Single unconfigured SMS logs Simulated and returns success: false, simulated: true
    const fd = new FormData();
    fd.set("recipient_name", "অভিভাবক");
    fd.set("recipient_phone", "01711111111");
    fd.set("message", "টেস্ট মেসেজ");
    const singleRes = await comm.sendSMS(fd);
    expect(singleRes.success).toBe(false);
    expect(singleRes.simulated).toBe(true);
    expect(singleRes.status).toBe("Simulated");
    expect(smsLogsInserted[0].status).toBe("Simulated");

    // 2. Bulk unconfigured SMS does NOT count simulated items as sent
    const bulkRes = await comm.sendBulkSMS([
      { recipient_name: "ক", recipient_phone: "01711111111", message: "ম১" },
      { recipient_name: "খ", recipient_phone: "01722222222", message: "ম২" },
    ]);
    expect(bulkRes.success).toBe(false);
    expect(bulkRes.simulated).toBe(true);
    expect(bulkRes.successCount).toBe(0);
    expect(bulkRes.simulatedCount).toBe(2);
    expect(smsLogsInserted.slice(1).every((r) => r.status === "Simulated")).toBe(true);

    // 3. sms_templates missing-table fallback persists in metadata & deletes honestly
    const tplFd = new FormData();
    tplFd.set("title", "কাস্টম নোটিশ");
    tplFd.set("category", "Notice");
    tplFd.set("message_template", "আসসালামু আলাইকুম [ছাত্রের নাম]");
    const savedTpl = await comm.saveSMSTemplate(tplFd);
    expect(savedTpl.success).toBe(true);
    expect(metaStore[TENANT_A].sms_templates).toHaveLength(1);

    const listed = await comm.getSMSTemplates();
    expect(listed.some((t) => t.title === "কাস্টম নোটিশ")).toBe(true);

    const delTpl = await comm.deleteSMSTemplate(metaStore[TENANT_A].sms_templates[0].id);
    expect(delTpl.success).toBe(true);
    expect(metaStore[TENANT_A].sms_templates).toHaveLength(0);

    // Non-missing SQL error surfaces failure (never fakes success)
    templateSqlError = { code: "42501", message: "permission denied for table sms_templates" };
    const failSave = await comm.saveSMSTemplate(tplFd);
    expect(failSave.error).toContain("permission denied");

    // 4. Provider HTTP 200 error-code parsing honesty
    const smsLib = await import("@/lib/sms-gateway");
    expect(smsLib.validateSMSGatewayUrl("http://sms.mram.com.bd/smsapi", { provider: "mram" }).valid).toBe(false);
    expect(smsLib.validateSMSGatewayUrl("https://evil.example.com/smsapi", { provider: "mram" }).valid).toBe(false);
    expect(smsLib.validateSMSGatewayUrl("https://192.168.1.5/api", { provider: "custom" }).valid).toBe(false);
    expect(smsLib.validateSMSGatewayUrl("https://api.example.com/sms", { provider: "custom" }).valid).toBe(true);

    const mockFetch200 = (body: string) =>
      vi.fn(async () => new Response(body, { status: 200 }));

    // BulkSMSBD HTTP 200 with error response_code 1007 -> MUST fail
    vi.stubGlobal("fetch", mockFetch200(JSON.stringify({ response_code: 1007, error_message: "Insufficient balance" })));
    const bulkErr = await smsLib.dispatchSMSGatewayRequest(
      {
        provider: "bulksmsbd",
        isEnabled: true,
        apiEndpoint: "https://bulksmsbd.net/api/smsapi",
        apiKey: "key",
        senderId: "SID",
        httpMethod: "GET",
        unicode: true,
      },
      "01711111111",
      "Hello"
    );
    expect(bulkErr.success).toBe(false);

    // AlphaSMS HTTP 200 with error: 405 -> MUST fail
    vi.stubGlobal("fetch", mockFetch200(JSON.stringify({ error: 405, msg: "Invalid API Key" })));
    const alphaErr = await smsLib.dispatchSMSGatewayRequest(
      {
        provider: "alphasms",
        isEnabled: true,
        apiEndpoint: "https://api.sms.net.bd/sendsms",
        apiKey: "key",
        senderId: "SID",
        httpMethod: "POST_JSON",
        unicode: true,
      },
      "01711111111",
      "Hello"
    );
    expect(alphaErr.success).toBe(false);

    // Custom API HTTP 200 with {"success":false} -> MUST fail
    vi.stubGlobal("fetch", mockFetch200(JSON.stringify({ success: false, error: "Rejected" })));
    const customErr = await smsLib.dispatchSMSGatewayRequest(
      {
        provider: "custom",
        isEnabled: true,
        apiEndpoint: "https://gateway.example.org/send",
        apiKey: "key",
        senderId: "SID",
        httpMethod: "POST_JSON",
        unicode: true,
      },
      "01711111111",
      "Hello"
    );
    expect(customErr.success).toBe(false);
  });
});

describe("FOLLOWUP143+144 — Part D: Store unification, backup keys & mobile generic policy/validation", () => {
  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("unifies mobile alumni with web meta.alumni and migrates legacy alumni_records without data loss", async () => {
    vi.resetModules();

    const metaStore: Record<string, any> = {
      [TENANT_A]: {
        alumni: [
          {
            id: "alm_web_1",
            madrasa_id: TENANT_A,
            name_bn: "মাওলানা জায়েদ",
            graduation_type: "DAWRA_HADITH",
            graduation_year_ce: "২০২৩",
            phone: "01711111111",
            present_address: "",
            permanent_address: "",
            current_occupation_type: "IMAM_KHATIB",
            designation_title: "ইমাম",
            institution_or_org: "",
            is_active_donor: false,
            mahfil_invite_preferred: false,
            willing_to_mentor: false,
            created_at: "2026-01-02T00:00:00.000Z",
            updated_at: "2026-01-02T00:00:00.000Z",
          },
        ],
        alumni_records: [
          {
            id: "alm_legacy_1",
            full_name: "হাফেজ সাদিক",
            batch: "২০২০",
            phone: "01822222222",
            occupation: "শিক্ষক",
            created_at: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
    };

    let deletedKeys: string[] = [];

    vi.doMock("@/lib/mobile-api", async (orig) => {
      const actual = await orig<typeof import("@/lib/mobile-api")>();
      return {
        ...actual,
        authenticateMobileRequest: vi.fn(async () => ({
          ok: true as const,
          adminClient: {},
          ctx: {
            userId: "admin-1",
            email: "admin@test.edu",
            madrasaId: TENANT_A,
            role: "admin",
            roles: ["admin"],
            permissions: ["student.edit"],
            isPortalUser: false,
            user: { id: "admin-1" },
            userRow: { role: "admin" },
            permCtx: null,
          },
        })),
      };
    });
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async (id: string) => structuredClone(metaStore[id] || {})),
      patchMadrasaMetadata: vi.fn(async (id: string, patch: Record<string, any>, opts?: any) => {
        metaStore[id] = { ...(metaStore[id] || {}), ...patch };
        if (opts?.deleteKeys) {
          deletedKeys.push(...opts.deleteKeys);
          for (const k of opts.deleteKeys) delete metaStore[id][k];
        }
        return true;
      }),
    }));

    const route = await import("@/app/api/mobile/alumni/route");

    // GET reads BOTH web meta.alumni AND legacy meta.alumni_records
    const getRes = await route.GET(
      new NextRequest("https://staging.qawmierp.shop/api/mobile/alumni")
    );
    const getJson = await getRes.json();
    expect(getRes.status).toBe(200);
    expect(getJson.data).toHaveLength(2);
    expect(getJson.data.map((m: any) => m.name_bn)).toContain("মাওলানা জায়েদ");
    expect(getJson.data.map((m: any) => m.name_bn)).toContain("হাফেজ সাদিক");

    // POST writes to canonical meta.alumni and migrates legacy alumni_records cleanly
    const postRes = await route.POST(
      new NextRequest("https://staging.qawmierp.shop/api/mobile/alumni", {
        method: "POST",
        body: JSON.stringify({
          name_bn: "মাওলানা উমর",
          phone: "01933333333",
          graduation_type: "HIFZ_COMPLETION",
        }),
      })
    );
    const postJson = await postRes.json();
    expect(postRes.status).toBe(201);
    expect(postJson.data.name_bn).toBe("মাওলানা উমর");
    expect(metaStore[TENANT_A].alumni).toHaveLength(3);
    expect(deletedKeys).toContain("alumni_records");
    expect(metaStore[TENANT_A].alumni_records).toBeUndefined();
  });

  it("unifies mobile parent-communication with web fee_audit_logs store and preserves legacy reads", async () => {
    vi.resetModules();

    const auditRows: any[] = [
      {
        id: "fb-sql-1",
        madrasa_id: TENANT_A,
        action: "PARENT_FEEDBACK_SUGGESTION",
        user_name: "আব্দুল করিম",
        user_role: "Parent",
        record_id: "fb_1",
        details: JSON.stringify({
          action_type: "SUGGESTION",
          subject: "পড়াশোনা",
          description: "সাপ্তাহিক পরীক্ষা হলে ভালো হয়",
          guardian_name: "আব্দুল করিম",
          status: "PENDING",
        }),
        created_at: "2026-12-10T10:00:00.000Z",
      },
    ];

    const fakeAdmin = {
      from: (table: string) => {
        if (table !== "fee_audit_logs") throw new Error(`Unexpected table ${table}`);
        return {
          select: () => ({
            eq: () => ({
              like: () => ({
                order: async () => ({ data: auditRows, error: null }),
              }),
            }),
          }),
          insert: (payload: any) => ({
            select: () => ({
              single: async () => {
                const row = {
                  id: "fb-sql-new",
                  created_at: "2026-12-16T10:00:00.000Z",
                  ...payload,
                };
                auditRows.unshift(row);
                return { data: row, error: null };
              },
            }),
          }),
        };
      },
    };

    vi.doMock("@/lib/mobile-api", async (orig) => {
      const actual = await orig<typeof import("@/lib/mobile-api")>();
      return {
        ...actual,
        authenticateMobileRequest: vi.fn(async () => ({
          ok: true as const,
          adminClient: fakeAdmin,
          ctx: {
            userId: "admin-1",
            email: "admin@test.edu",
            madrasaId: TENANT_A,
            role: "admin",
            roles: ["admin"],
            permissions: ["communication.manage"],
            isPortalUser: false,
            user: { id: "admin-1" },
            userRow: { role: "admin", full_name: "মুহতামিম" },
            permCtx: null,
          },
        })),
      };
    });
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async () => ({
        parent_feedbacks: [
          {
            id: "pfb-legacy-1",
            parent_name: "পুরনো অভিভাবক",
            message: "লিগ্যাসি মন্তব্য",
            created_at: "2026-11-01T10:00:00.000Z",
          },
        ],
      })),
    }));

    const route = await import("@/app/api/mobile/parent-communication/route");
    const getRes = await route.GET(
      new NextRequest("https://staging.qawmierp.shop/api/mobile/parent-communication")
    );
    const getJson = await getRes.json();
    expect(getRes.status).toBe(200);
    expect(getJson.data).toHaveLength(2);
    expect(getJson.data.map((i: any) => i.id)).toEqual(["fb-sql-1", "pfb-legacy-1"]);

    const postRes = await route.POST(
      new NextRequest("https://staging.qawmierp.shop/api/mobile/parent-communication", {
        method: "POST",
        body: JSON.stringify({
          action_type: "COMPLAINT",
          subject: "বোর্ডিং",
          description: "খাবারের মান উন্নত করুন",
          guardian_name: "মোঃ রফিক",
        }),
      })
    );
    const postJson = await postRes.json();
    expect(postRes.status).toBe(201);
    expect(postJson.data.id).toBe("fb-sql-new");
    expect(auditRows[0].action).toBe("PARENT_FEEDBACK_COMPLAINT");
  });

  it("enforces module policy on mobile generic GET reads while keeping finance exception, blocks fabricated mobile sms-logs Sent, and validates mobile notices", async () => {
    vi.resetModules();

    // 1. Mobile generic GET policy enforcement (librarian denied communication/users reads)
    const callAsRole = async (role: string, permissions: string[], moduleKey: any) => {
      vi.resetModules();
      vi.doUnmock("@/lib/mobile-api");
      vi.doUnmock("@/lib/action-authorization");
      vi.doMock("@/lib/supabase/stateless", () => ({
        createStatelessSupabaseClient: vi.fn(() => ({
          auth: {
            getUser: vi.fn(async () => ({
              data: { user: { id: "u-1", email: `${role}@test.edu` } },
              error: null,
            })),
          },
        })),
      }));
      vi.doMock("@/lib/supabase/admin", () => ({
        createAdminClient: vi.fn(async () => ({
          from: () => ({
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { id: "u-1", madrasa_id: TENANT_A, role },
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        })),
      }));
      vi.doMock("@/lib/permissions-server", () => ({
        assertActiveAccount: vi.fn(async () => ({
          allowed: true,
          context: {
            role,
            roles: [role],
            summary: { effectivePermissions: permissions },
          },
        })),
      }));
      vi.doMock("@/lib/current-app-session", () => ({
        authUnavailable: vi.fn(() => false),
        currentAppSession: vi.fn(async () => ({ user_id: "u-1", madrasa_id: TENANT_A })),
        SessionUnavailableError: class SessionUnavailableError extends Error {},
      }));
      vi.doMock("@/lib/platform-admin-server", () => ({
        checkMadrasaPlatformAccess: vi.fn(async () => ({ allowed: true })),
      }));

      const { authenticateMobileRequest } = await import("@/lib/mobile-api");
      return authenticateMobileRequest(
        new NextRequest("https://staging.qawmierp.shop/api/mobile/test", {
          headers: { authorization: "Bearer tok" },
        }),
        { module: moduleKey, requireWrite: false }
      );
    };

    const libUsersRead = await callAsRole("librarian", ["library.manage"], "users");
    expect(libUsersRead.ok).toBe(false);
    if (!libUsersRead.ok) expect(libUsersRead.response.status).toBe(403);

    const libLibraryRead = await callAsRole("librarian", ["library.manage"], "library");
    expect(libLibraryRead.ok).toBe(true);

    const acctFinanceRead = await callAsRole("accountant", ["finance.view"], "finance");
    expect(acctFinanceRead.ok).toBe(true);

    // 2. Mobile sms-logs POST never fabricates Sent when gateway is unconfigured
    vi.resetModules();
    const insertedSms: any[] = [];
    vi.doMock("@/lib/mobile-api", async (orig) => {
      const actual = await orig<typeof import("@/lib/mobile-api")>();
      return {
        ...actual,
        authenticateMobileRequest: vi.fn(async () => ({
          ok: true as const,
          adminClient: {
            from: () => ({
              insert: (row: any) => ({
                select: () => ({
                  single: async () => {
                    insertedSms.push(row);
                    return { data: { id: "log-1", ...row }, error: null };
                  },
                }),
              }),
            }),
          },
          ctx: {
            userId: "admin-1",
            email: "admin@test.edu",
            madrasaId: TENANT_A,
            role: "admin",
            roles: ["admin"],
            permissions: ["communication.send"],
            isPortalUser: false,
            user: { id: "admin-1" },
            userRow: { role: "admin" },
            permCtx: null,
          },
        })),
      };
    });
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async () => ({})),
    }));

    const smsLogsRoute = await import("@/app/api/mobile/sms-logs/route");
    const smsPostRes = await smsLogsRoute.POST(
      new NextRequest("https://staging.qawmierp.shop/api/mobile/sms-logs", {
        method: "POST",
        body: JSON.stringify({
          recipient_phone: "01711111111",
          message: "হ্যালো",
          status: "Sent", // Caller attempts to spoof Sent
        }),
      })
    );
    const smsPostJson = await smsPostRes.json();
    expect(smsPostJson.success).toBe(false);
    expect(smsPostJson.simulated).toBe(true);
    expect(insertedSms[0].status).toBe("Simulated");

    // 3. Mobile notices POST validates target_audience and tenant-owned class_id
    vi.resetModules();
    vi.doUnmock("@/lib/mobile-api");
    vi.doUnmock("@/lib/action-authorization");
    vi.doMock("@/lib/supabase/stateless", () => ({
      createStatelessSupabaseClient: vi.fn(() => ({
        auth: {
          getUser: vi.fn(async () => ({
            data: { user: { id: "admin-1", email: "admin@test.edu" } },
            error: null,
          })),
        },
      })),
    }));
    vi.doMock("@/lib/supabase/admin", () => ({
      createAdminClient: vi.fn(async () => ({
        from: (table: string) => ({
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () =>
                  table === "users"
                    ? { data: { id: "admin-1", madrasa_id: TENANT_A, role: "admin" }, error: null }
                    : { data: null, error: null },
              }),
            }),
          }),
          insert: () => ({
            select: () => ({
              single: async () => ({ data: { id: "n-1" }, error: null }),
            }),
          }),
        }),
      })),
    }));
    vi.doMock("@/lib/permissions-server", () => ({
      assertActiveAccount: vi.fn(async () => ({
        allowed: true,
        context: {
          role: "admin",
          roles: ["admin"],
          summary: { effectivePermissions: ["communication.manage"] },
        },
      })),
    }));
    vi.doMock("@/lib/current-app-session", () => ({
      authUnavailable: vi.fn(() => false),
      currentAppSession: vi.fn(async () => ({ user_id: "admin-1", madrasa_id: TENANT_A })),
      SessionUnavailableError: class SessionUnavailableError extends Error {},
    }));
    vi.doMock("@/lib/platform-admin-server", () => ({
      checkMadrasaPlatformAccess: vi.fn(async () => ({ allowed: true })),
    }));

    const noticesRoute = await import("@/app/api/mobile/notices/route");
    const badAudience = await noticesRoute.POST(
      new NextRequest("https://staging.qawmierp.shop/api/mobile/notices", {
        method: "POST",
        headers: { authorization: "Bearer admin-tok" },
        body: JSON.stringify({ title: "নোটিশ", content: "বিবরণ", target_audience: "PublicHackers" }),
      })
    );
    expect(badAudience.status).toBe(400);

    const foreignClass = await noticesRoute.POST(
      new NextRequest("https://staging.qawmierp.shop/api/mobile/notices", {
        method: "POST",
        headers: { authorization: "Bearer admin-tok" },
        body: JSON.stringify({
          title: "নোটিশ",
          content: "বিবরণ",
          target_audience: "Students",
          class_id: "foreign-class-id",
        }),
      })
    );
    expect(foreignClass.status).toBe(400);

    // 4. Absence-alert & committees backup keys aligned
    const backupSrc = fs.readFileSync(path.join(process.cwd(), "app/actions/backup.ts"), "utf8");
    expect(backupSrc).not.toContain('"absence_alert_settings"');
    expect(backupSrc).toContain('"absence_alerts"');
    expect(backupSrc).toContain('"committees"');

    const { resolveBackupSelection, isMetadataKeySelected } = await import("@/lib/backup-modules");
    expect(isMetadataKeySelected("absence_alerts", resolveBackupSelection(["communication"]))).toBe(true);
    expect(isMetadataKeySelected("committees", resolveBackupSelection(["settings"]))).toBe(true);
  });
});

describe("FOLLOWUP143+144 — Part E: Child-safety / gate-pass guards, pickup verification, uniqueness & save checks", () => {
  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("denies portal role on all gate-pass/health/visitor actions, verifies tenant student & authorized pickup with override audit, guarantees unique daily GP- code, and surfaces save failures", async () => {
    vi.resetModules();

    const state = {
      guardAllowed: false,
      studentExists: true,
      saveResult: true,
      meta: {} as Record<string, any>,
      audits: [] as any[],
    };

    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn(async () =>
        state.guardAllowed
          ? { allowed: true, madrasaId: TENANT_A, userId: "staff-1", actorEmail: "staff@test.edu" }
          : { allowed: false, error: "পোর্টাল থেকে অনুমতি নেই।", fallback: { error: "পোর্টাল থেকে অনুমতি নেই।" } }
      ),
    }));
    vi.doMock("@/lib/supabase/admin", () => ({
      createAdminClient: vi.fn(async () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () =>
                  state.studentExists
                    ? { data: { id: "stu-1", parent_phone: "01711111111" }, error: null }
                    : { data: null, error: null },
              }),
            }),
          }),
        }),
      })),
    }));
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async () => structuredClone(state.meta)),
      saveMadrasaMetadata: vi.fn(async (_id: string, nextMeta: any) => {
        if (!state.saveResult) return false;
        state.meta = structuredClone(nextMeta);
        return true;
      }),
    }));
    vi.doMock("@/lib/audit-log", () => ({
      logAuditEvent: vi.fn(async (evt: any) => {
        state.audits.push(evt);
        return { success: true };
      }),
    }));
    vi.doMock("@/lib/notifications/orchestrator", () => ({
      dispatchNotification: vi.fn(async () => ({ ok: true })),
    }));
    vi.doMock("@/lib/portal/identity", () => ({
      webTeacher: vi.fn(async () => null),
    }));

    const childSafety = await import("@/app/actions/child-safety");

    // 1. Portal role denied on every action
    expect(
      (
        await childSafety.generateDailyGatePass({
          studentId: "stu-1",
          studentName: "আবদুল্লাহ",
          className: "নূরানী",
          pickupPerson: { name: "পিতা", relation: "পিতা", phone: "01711111111" },
        })
      ).success
    ).toBe(false);
    expect((await childSafety.verifyAndCheckoutGatePass("GP-1234")).success).toBe(false);
    expect(
      (
        await childSafety.saveStudentHealthProfile("stu-1", {
          foodAllergies: [],
          chronicConditions: [],
          regularMedications: "",
          emergencyDoctorPhone: "",
          dietaryRestrictions: "",
        })
      ).success
    ).toBe(false);
    expect((await childSafety.saveAuthorizedPickups("stu-1", [])).success).toBe(false);
    expect(await childSafety.getTodayGatePasses()).toEqual([]);
    expect(await childSafety.getVisitors()).toEqual([]);

    // 2. Authorized staff: student not in tenant is rejected
    state.guardAllowed = true;
    state.studentExists = false;
    const wrongTenant = await childSafety.generateDailyGatePass({
      studentId: "foreign-student",
      studentName: "অন্য ছাত্র",
      className: "নূরানী",
      pickupPerson: { name: "পিতা", relation: "পিতা", phone: "01711111111" },
    });
    expect(wrongTenant.success).toBe(false);
    expect(wrongTenant.error).toContain("পাওয়া যায়নি");

    // 3. Unauthorized pickup person rejected without override, allowed WITH override + WARNING audit
    state.studentExists = true;
    state.meta = {
      authorized_pickups: {
        "stu-1": [{ id: "ap-1", name: "মোঃ করিম", relation: "পিতা", phone: "01711111111", isPrimary: true }],
      },
      gate_passes: [],
    };
    const unauthorized = await childSafety.generateDailyGatePass({
      studentId: "stu-1",
      studentName: "আবদুল্লাহ",
      className: "নূরানী",
      pickupPerson: { name: "অপরিচিত ব্যক্তি", relation: "বন্ধু", phone: "01999999999" },
    });
    expect(unauthorized.success).toBe(false);
    expect(unauthorized.error).toContain("অনুমোদিত পিক-আপ তালিকায় নেই");

    const overridden = await childSafety.generateDailyGatePass({
      studentId: "stu-1",
      studentName: "আবদুল্লাহ",
      className: "নূরানী",
      pickupPerson: { name: "মামা জামাল", relation: "মামা", phone: "01988888888" },
      override: { allowUnauthorized: true, reason: "পিতার ফোনে অনুমতি নেওয়া হয়েছে" },
    });
    expect(overridden.success).toBe(true);
    expect(overridden.data?.passCode).toMatch(/^GP-\d{4}$/);
    expect(state.audits.some((a) => a.action === "GATE_PASS_PICKUP_OVERRIDE")).toBe(true);

    // 4. Failed saveMadrasaMetadata surfaces failure instead of returning success
    state.saveResult = false;
    const failedSave = await childSafety.saveAuthorizedPickups("stu-1", []);
    expect(failedSave.success).toBe(false);
    expect(failedSave.error).toBeTruthy();

    // 5. Same-day gate pass code collision retries and guarantees unique GP- code
    const { allocateUniqueDailyGatePassCode } = await import("@/lib/child-safety-utils");
    const today = "2026-12-16";
    const existing = [
      {
        id: "p1",
        studentId: "s1",
        studentName: "স১",
        className: "ক",
        date: today,
        passCode: "GP-1000",
        pickupPersonName: "পিতা",
        pickupPersonRelation: "পিতা",
        pickupPersonPhone: "01711111111",
        status: "WAITING" as const,
      },
    ];
    let calls = 0;
    const deterministicRng = () => {
      calls++;
      // First 2 attempts collide with GP-1000, 3rd returns GP-1009
      return calls <= 2 ? 0 : 9 / 9000;
    };
    const nextCode = allocateUniqueDailyGatePassCode(existing, today, deterministicRng);
    expect(nextCode).toBe("GP-1009");
    expect(nextCode?.startsWith("GP-")).toBe(true);
    expect(nextCode).not.toBe("GP-1000");
  });
});

describe("FOLLOWUP143+144 — Part F: Fatwa, live-sessions, committees & alumni hardening", () => {
  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("denies portal role on getFatwaWorkspaceData (zero asker_contact leaked) and rate-limits submitPublicFatwaQuestion", async () => {
    vi.resetModules();

    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn(async () => ({
        allowed: false,
        error: "অনুমতি নেই।",
        fallback: { error: "অনুমতি নেই।" },
      })),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: vi.fn(async () => ({})),
      createAdminClient: vi.fn(async () => ({
        from: () => ({
          insert: async () => ({ error: null }),
        }),
      })),
      getAuthUser: vi.fn(async () => ({ id: "portal-user" })),
    }));
    vi.doMock("@/app/actions/students", () => ({ getAuthMadrasaId: vi.fn(async () => TENANT_A) }));
    vi.doMock("@/lib/public-website-server", () => ({
      getMadrasaWebsiteConfig: vi.fn(async () => null),
      resolvePublicWebsiteBySlug: vi.fn(async (slug: string) => ({
        madrasaId: TENANT_A,
        madrasaName: "টেস্ট মাদরাসা",
        config: { slug, enabled: true },
      })),
    }));

    const fatwa = await import("@/app/actions/fatwa");
    const ws = await fatwa.getFatwaWorkspaceData();
    expect(ws.questions).toEqual([]);
    expect(ws.error).toBeTruthy();

    // Public fatwa rate limit: 5 succeed, 6th blocked for same slug
    const uniqueSlug = `rate-limit-test-${Date.now()}`;
    for (let i = 1; i <= 5; i++) {
      const ok = await fatwa.submitPublicFatwaQuestion({
        slug: uniqueSlug,
        askerName: "প্রশ্নকারী",
        question: `এই একটি বৈধ ফতোয়ার প্রশ্ন নম্বর ${i} বিস্তারিতভাবে জানতে চাই?`,
      });
      expect(ok.success).toBe(true);
    }
    const sixth = await fatwa.submitPublicFatwaQuestion({
      slug: uniqueSlug,
      askerName: "প্রশ্নকারী",
      question: "ষষ্ঠ দ্রুত ফতোয়ার প্রশ্ন যা রেট লিমিটে আটকাবে?",
    });
    expect(sixth.success).toBeUndefined();
    expect(sixth.error).toContain("অল্প সময়ে");
  });

  it("blocks unassigned teachers, validates jamaat/teacher/date, auth-guards getPortalLiveSessionsForJamaat, and checks save results in live-sessions & committees", async () => {
    vi.resetModules();

    const state = {
      guardAllowed: false,
      teacherClasses: [] as string[],
      identity: null as any,
      validClasses: new Set(["cls-a"]),
      validTeachers: new Set(["tch-a"]),
      saveOk: true,
      meta: {
        live_sessions: [
          {
            id: "ls-1",
            title: "মিশকাত",
            jamaat_id: "cls-a",
            jamaat_name: "মিশকাত",
            teacher_name: "উস্তাদ",
            date: "2026-12-20",
            start_time: "10:00",
            end_time: "11:00",
            url: "https://meet.google.com/abc-defg-hij",
            provider: "meet",
            is_active: true,
            created_at: "2026-12-16T00:00:00.000Z",
          },
        ],
      } as Record<string, any>,
    };

    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn(async () =>
        state.guardAllowed
          ? { allowed: true, madrasaId: TENANT_A, userId: "admin-1", actorEmail: "a@t.com", actorName: "Admin" }
          : { allowed: false, error: "Forbidden", fallback: { error: "Forbidden" } }
      ),
    }));
    vi.doMock("@/lib/portal/identity", () => ({
      webIdentity: vi.fn(async () => state.identity),
      hasRole: vi.fn((id: any, roles: string[]) => roles.includes(String(id?.role || "").toLowerCase())),
      linkedStudents: vi.fn(async () => ({ students: [{ id: "s1", class_id: "cls-other" }] })),
      webTeacher: vi.fn(async () => ({
        i: { tenant: TENANT_A, user: { id: "tch-u-1", email: "t@t.com" } },
        scope: {
          display: { name: "উস্তাদ" },
          teacher: { id: "tch-a" },
          classes: state.teacherClasses.map((id) => ({ id, name: id })),
        },
      })),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createAdminClient: vi.fn(async () => ({
        from: (table: string) => ({
          select: () => ({
            eq: (_c1: string, v1: string) => ({
              eq: (_c2: string, v2: string) => ({
                maybeSingle: async () => {
                  if (table === "classes" && v2 === TENANT_A && state.validClasses.has(v1)) {
                    return { data: { id: v1 }, error: null };
                  }
                  if (table === "teachers" && v2 === TENANT_A && state.validTeachers.has(v1)) {
                    return { data: { id: v1 }, error: null };
                  }
                  return { data: null, error: null };
                },
              }),
            }),
          }),
        }),
      })),
    }));
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async () => structuredClone(state.meta)),
      saveMadrasaMetadata: vi.fn(async (_id: string, nextMeta: any) => {
        if (!state.saveOk) return false;
        state.meta = structuredClone(nextMeta);
        return true;
      }),
    }));
    vi.doMock("@/lib/audit-log", () => ({ logAuditEvent: vi.fn(async () => ({ success: true })) }));

    const live = await import("@/app/actions/live-sessions");

    // Unauthenticated caller gets [] from getPortalLiveSessionsForJamaat
    expect(await live.getPortalLiveSessionsForJamaat(TENANT_A, "cls-a")).toEqual([]);
    // Student linked only to cls-other cannot read cls-a
    state.identity = { tenant: TENANT_A, user: { id: "stu-u-1" }, role: "student" };
    expect(await live.getPortalLiveSessionsForJamaat(TENANT_A, "cls-a")).toEqual([]);

    // Teacher with ZERO assigned jamaats is strictly blocked (fail-closed)
    state.teacherClasses = [];
    const unassignedRes = await live.createLiveSession({
      title: "অননুমোদিত ক্লাস",
      jamaat_id: "cls-a",
      jamaat_name: "মিশকাত",
      date: "2026-12-20",
      start_time: "10:00",
      end_time: "11:00",
      url: "https://meet.google.com/aaa-bbbb-ccc",
    });
    expect(unassignedRes.error).toContain("নির্ধারিত জামাত");

    // Admin checks: invalid calendar date, invalid jamaat_id, foreign teacher_id, and save failure
    state.guardAllowed = true;
    const badDate = await live.createLiveSession({
      title: "টেস্ট",
      jamaat_id: "cls-a",
      jamaat_name: "মিশকাত",
      date: "2026-02-31",
      start_time: "10:00",
      end_time: "11:00",
      url: "https://meet.google.com/aaa-bbbb-ccc",
    });
    expect(badDate.error).toContain("YYYY-MM-DD");

    const badJamaat = await live.createLiveSession({
      title: "টেস্ট",
      jamaat_id: "foreign-cls",
      jamaat_name: "অন্য",
      date: "2026-12-20",
      start_time: "10:00",
      end_time: "11:00",
      url: "https://meet.google.com/aaa-bbbb-ccc",
    });
    expect(badJamaat.error).toContain("জামাত");

    const badTeacher = await live.createLiveSession({
      title: "টেস্ট",
      jamaat_id: "cls-a",
      jamaat_name: "মিশকাত",
      teacher_id: "foreign-teacher",
      date: "2026-12-20",
      start_time: "10:00",
      end_time: "11:00",
      url: "https://meet.google.com/aaa-bbbb-ccc",
    });
    expect(badTeacher.error).toContain("শিক্ষক");

    state.saveOk = false;
    const saveFail = await live.createLiveSession({
      title: "টেস্ট",
      jamaat_id: "cls-a",
      jamaat_name: "মিশকাত",
      date: "2026-12-20",
      start_time: "10:00",
      end_time: "11:00",
      url: "https://meet.google.com/aaa-bbbb-ccc",
    });
    expect(saveFail.error).toBeTruthy();

    // Committees also surfaces saveMadrasaMetadata failure
    vi.doMock("@/lib/getMadrasaInfo", () => ({ getMadrasaInfo: vi.fn(async () => ({})) }));
    const committees = await import("@/app/actions/committees");
    const cmtFail = await committees.createCommittee({
      name: "শুরা কমিটি",
      type: "shura",
      formed_date: "2026-12-16",
    });
    expect(cmtFail.error).toBeTruthy();
  });

  it("tightens alumni guard to 'students', validates graduation_type & phone, and whitelists bulkUpdateAlumni fields", async () => {
    vi.resetModules();

    const guardModules: string[] = [];
    const metaStore: Record<string, any> = {
      [TENANT_A]: {
        alumni: [
          {
            id: "alm-1",
            madrasa_id: TENANT_A,
            name_bn: "মাওলানা আহমদ",
            graduation_type: "DAWRA_HADITH",
            graduation_year_ce: "২০২২",
            phone: "01711111111",
            present_address: "",
            permanent_address: "",
            current_occupation_type: "OTHER",
            designation_title: "",
            institution_or_org: "",
            is_active_donor: false,
            mahfil_invite_preferred: false,
            willing_to_mentor: false,
            created_at: "2026-01-01T00:00:00.000Z",
            updated_at: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
    };

    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn(async (mod: string) => {
        guardModules.push(mod);
        return { allowed: true, madrasaId: TENANT_A, userId: "admin-1" };
      }),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: vi.fn(async () => ({})),
      getAuthUser: vi.fn(async () => ({ id: "admin-1" })),
    }));
    vi.doMock("@/app/actions/students", () => ({ getAuthMadrasaId: vi.fn(async () => TENANT_A) }));
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async (id: string) => structuredClone(metaStore[id] || {})),
      saveMadrasaMetadata: vi.fn(async (id: string, meta: any) => {
        metaStore[id] = structuredClone(meta);
        return true;
      }),
    }));

    const alumni = await import("@/app/actions/alumni");

    // Invalid phone rejected
    const badPhone = await alumni.saveAlumniMember({
      name_bn: "টেস্ট",
      phone: "not-a-phone",
      graduation_type: "DAWRA_HADITH",
    });
    expect(badPhone.error).toContain("মোবাইল নম্বর");

    // Invalid graduation_type rejected
    const badGrad = await alumni.saveAlumniMember({
      name_bn: "টেস্ট",
      phone: "01711111111",
      graduation_type: "FAKE_DEGREE" as any,
    });
    expect(badGrad.error).toContain("ফারেগীন বিভাগ");

    // bulkUpdateAlumni rejects non-whitelisted fields
    const badBulk = await alumni.bulkUpdateAlumni(["alm-1"], {
      name_bn: "হ্যাকড নাম",
      is_archived: true,
    });
    expect(badBulk.error).toContain("অনুমোদিত নয়");
    expect(metaStore[TENANT_A].alumni[0].name_bn).toBe("মাওলানা আহমদ");

    // bulkUpdateAlumni accepts whitelisted boolean fields
    const okBulk = await alumni.bulkUpdateAlumni(["alm-1"], {
      mahfil_invite_preferred: true,
    });
    expect(okBulk.success).toBe(true);
    expect(metaStore[TENANT_A].alumni[0].mahfil_invite_preferred).toBe(true);

    // Guard tightened beyond generic -> students
    await alumni.deleteAlumniMember("alm-1");
    expect(guardModules.every((m) => m === "students")).toBe(true);
  });
});

describe("FOLLOWUP143+144 — Part G: BI cancelled bills exclusion & student-health empty jamaat merge", () => {
  it("excludes CANCELLED/VOID/VOIDED bills from BI payable/due and zeroes WAIVED due", async () => {
    const { classDues, isCancelledFeeBill } = await import("@/lib/bi/executive-bi-service");

    expect(isCancelledFeeBill({ status: "CANCELLED" })).toBe(true);
    expect(isCancelledFeeBill({ status: "void" })).toBe(true);
    expect(isCancelledFeeBill({ status: "UNPAID" })).toBe(false);

    const dues = classDues([
      {
        student_id: "s1",
        class_id: "c1",
        class_name: "হিফজ",
        payable_amount: 1000,
        paid_amount: 400,
        due_amount: 600,
        status: "PARTIAL",
      },
      {
        student_id: "s2",
        class_id: "c1",
        class_name: "হিফজ",
        payable_amount: 5000,
        paid_amount: 0,
        due_amount: 5000,
        status: "CANCELLED",
      },
      {
        student_id: "s3",
        class_id: "c1",
        class_name: "হিফজ",
        payable_amount: 2000,
        paid_amount: 0,
        due_amount: 2000,
        status: "VOIDED",
      },
      {
        student_id: "s4",
        class_id: "c1",
        class_name: "হিফজ",
        payable_amount: 800,
        paid_amount: 0,
        due_amount: 800,
        status: "WAIVED",
      },
    ]);

    expect(dues).toHaveLength(1);
    expect(dues[0].total_payable).toBe(1800);
    expect(dues[0].total_paid).toBe(400);
    expect(dues[0].total_due).toBe(600);
    expect(dues[0].student_count).toBe(2);
  });

  it("merges tenant class list with roster classes in student-health classChoices so empty jamaats appear consistently", async () => {
    const { classChoices } = await import("@/app/dashboard/students/health/HealthForms");

    const choices = classChoices(
      [
        {
          id: "s1",
          name: "আহমদ",
          class_id: "c-hifz",
          class_name: "হিফজ",
          roll_number: "1",
          student_id_code: "101",
          photo_url: "",
          guardian_name: "",
          parent_phone: "",
        },
        {
          id: "s2",
          name: "বেলাল",
          class_id: "c-legacy",
          class_name: "পুরনো জামাত",
          roll_number: "2",
          student_id_code: "102",
          photo_url: "",
          guardian_name: "",
          parent_phone: "",
        },
      ],
      [
        { id: "c-hifz", name: "হিফজ" },
        { id: "c-empty", name: "দাওরায়ে হাদিস" },
      ]
    );

    const byId = new Map(choices);
    expect(byId.get("c-hifz")).toBe("হিফজ");
    expect(byId.get("c-empty")).toBe("দাওরায়ে হাদিস");
    expect(byId.get("c-legacy")).toBe("পুরনো জামাত");
    expect(choices).toHaveLength(3);
  });
});
