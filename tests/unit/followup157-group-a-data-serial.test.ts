import { describe, it, expect, vi, beforeEach } from "vitest";
import { toDhakaDateString } from "@/lib/date-utils";

const mocks = vi.hoisted(() => ({
  writeGuard: vi.fn(),
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
  getAuthUser: vi.fn(),
  getAuthMadrasaId: vi.fn(),
  getMadrasaMetadata: vi.fn(),
  getMadrasaMetadataUncached: vi.fn(),
  getMadrasaMetadataWithRevision: vi.fn(),
  saveMadrasaMetadata: vi.fn(),
  allocateLockedTenantSerial: vi.fn(),
  withTenantSerialLock: vi.fn(async (_k: string, fn: any) => fn()),
  postGlForShopSale: vi.fn(),
  postGlForLibraryFine: vi.fn(),
  reverseGlForSource: vi.fn(),
  changeVoucherStatus: vi.fn(),
  postingFund: vi.fn(),
  logAuditEvent: vi.fn(),
  getStructuredExamSetting: vi.fn(),
  saveStructuredExamSetting: vi.fn(),
  deleteStructuredExamSetting: vi.fn(),
  getStructuredMadrasaSetting: vi.fn(),
  saveStructuredMadrasaSetting: vi.fn(),
  getMadrasaSyllabuses: vi.fn(),
  getMadrasaSyllabusesWithRevision: vi.fn(),
  getMadrasaDailyClassesWithRevision: vi.fn(),
  getModuleClassScope: vi.fn(),
  webIdentity: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/action-authorization", () => ({
  writeGuard: mocks.writeGuard,
  readGuard: mocks.writeGuard,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
  createAdminClient: mocks.createAdminClient,
  getAuthUser: mocks.getAuthUser,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));
vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: mocks.getAuthMadrasaId,
}));
vi.mock("@/lib/sessions", async () => {
  const actual = await vi.importActual<typeof import("@/lib/sessions")>("@/lib/sessions");
  return {
    ...actual,
    getMadrasaMetadata: mocks.getMadrasaMetadata,
    getMadrasaMetadataUncached: mocks.getMadrasaMetadataUncached,
    getMadrasaMetadataWithRevision: mocks.getMadrasaMetadataWithRevision,
    saveMadrasaMetadata: mocks.saveMadrasaMetadata,
  };
});
vi.mock("@/lib/document-serials", async () => {
  const actual = await vi.importActual<typeof import("@/lib/document-serials")>(
    "@/lib/document-serials",
  );
  return {
    ...actual,
    allocateLockedTenantSerial: mocks.allocateLockedTenantSerial,
    withTenantSerialLock: mocks.withTenantSerialLock,
  };
});
vi.mock("@/lib/finance/double-entry-server", () => ({
  postGlForShopSale: mocks.postGlForShopSale,
  postGlForLibraryFine: mocks.postGlForLibraryFine,
  reverseGlForSource: mocks.reverseGlForSource,
}));
vi.mock("@/lib/finance/voucher-status", () => ({
  changeVoucherStatus: mocks.changeVoucherStatus,
}));
vi.mock("@/lib/finance/funds", () => ({
  postingFund: mocks.postingFund,
  postingError: vi.fn((e: any) => e?.message || "ফান্ড ত্রুটি"),
}));
vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: mocks.logAuditEvent,
}));
vi.mock("@/lib/structured-config", () => ({
  getStructuredExamSetting: mocks.getStructuredExamSetting,
  saveStructuredExamSetting: mocks.saveStructuredExamSetting,
  deleteStructuredExamSetting: mocks.deleteStructuredExamSetting,
  getStructuredMadrasaSetting: mocks.getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting: mocks.saveStructuredMadrasaSetting,
}));
vi.mock("@/lib/syllabus-server", () => ({
  getMadrasaSyllabuses: mocks.getMadrasaSyllabuses,
  getMadrasaSyllabusesWithRevision: mocks.getMadrasaSyllabusesWithRevision,
  getMadrasaDailyClassesWithRevision: mocks.getMadrasaDailyClassesWithRevision,
}));
vi.mock("@/lib/module-scope", () => ({
  getModuleClassScope: mocks.getModuleClassScope,
  filterStudentsByModuleScope: (s: any[]) => s,
  HIFZ_OUT_OF_SCOPE_ERROR_BN: "out of scope",
}));
vi.mock("@/lib/portal/identity", () => ({
  webIdentity: mocks.webIdentity,
  webTeacher: vi.fn(async () => null),
  teacherStudents: vi.fn(async () => []),
}));

const MADRASA = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const S1 = "33333333-3333-4333-8333-333333333331";
const S2 = "33333333-3333-4333-8333-333333333332";
const CLASS_ID = "44444444-4444-4444-8444-444444444444";
const EXAM_ID = "55555555-5555-4555-8555-555555555555";

describe("FOLLOWUP157 Group A — Data Integrity, Serials & Atomicity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.writeGuard.mockResolvedValue({
      allowed: true,
      madrasaId: MADRASA,
      userId: USER,
      actorEmail: "admin@test.com",
      role: "admin",
      roles: ["admin"],
      permissions: ["*"],
      deniedPermissions: [],
      logAudit: vi.fn(async () => ({ success: true })),
    });
    mocks.getAuthUser.mockResolvedValue({ id: USER, email: "admin@test.com" });
    mocks.getAuthMadrasaId.mockResolvedValue(MADRASA);
    mocks.logAuditEvent.mockResolvedValue({ success: true });
    mocks.getModuleClassScope.mockResolvedValue(null);
    mocks.getStructuredMadrasaSetting.mockResolvedValue({ found: false, value: null });
    mocks.saveStructuredMadrasaSetting.mockResolvedValue({ ok: true });
    mocks.postingFund.mockResolvedValue({ id: "fund-general", name: "জেনারেল ফান্ড" });
  });

  it("A1: deleteAssetItem hydrates legacy inventory_items and passes deleteKeys: ['inventory_items'] so deleted legacy items never return", async () => {
    const legacyItem = {
      id: "legacy-asset-1",
      asset_code: "AST-00001",
      name: "পুরোনো মাইক",
      category: "ELECTRONICS",
      total_qty: 2,
      allocated_qty: 0,
      condition: "GOOD",
      status: "ACTIVE",
    };
    mocks.getMadrasaMetadata.mockResolvedValue({
      inventory_items: [legacyItem],
    });
    mocks.saveMadrasaMetadata.mockResolvedValue(true);
    mocks.createClient.mockResolvedValue({});

    const { deleteAssetItem } = await import("@/app/actions/inventory");
    const res = await deleteAssetItem("legacy-asset-1");

    expect(res).toMatchObject({ success: true });
    expect(mocks.saveMadrasaMetadata).toHaveBeenCalledWith(
      MADRASA,
      expect.objectContaining({
        inventory: expect.objectContaining({
          items: [],
        }),
      }),
      expect.objectContaining({
        deleteKeys: expect.arrayContaining(["inventory_items"]),
      }),
    );
    const savedPatch = mocks.saveMadrasaMetadata.mock.calls[0][1];
    expect(savedPatch.inventory_items).toBeUndefined();
  });

  it("A2: recordShopSale allocates monotonic serial scanning voided POS donations and never reuses voided receipt numbers", async () => {
    const product = {
      id: "prod-1",
      sku: "SHP-001",
      name: "কিতাব",
      category: "BOOKS",
      sale_price: 200,
      stock_qty: 5,
      is_active: true,
    };
    const meta = {
      inventory: {
        items: [],
        allocations: [],
        maintenance: [],
        shop_products: [product],
        shop_sales: [],
        shop_sale_counter: 1,
      },
      document_counters: { POS: 1 },
    };
    mocks.getMadrasaMetadata.mockResolvedValue(meta);
    mocks.saveMadrasaMetadata.mockResolvedValue(true);
    mocks.allocateLockedTenantSerial.mockImplementation(
      async ({ localFloor }: { localFloor?: number }) => {
        const next = Math.max(localFloor || 0, 1) + 1;
        return {
          nextCounter: next,
          number: `POS-${String(next).padStart(5, "0")}`,
          source: "rpc",
        };
      },
    );
    mocks.postGlForShopSale.mockResolvedValue({ ok: true, entryId: "gl-1" });

    const fakeDb: any = {
      rpc: vi.fn(async () => ({ data: { id: "don-5" }, error: null })),
      from: (table: string) => {
        if (table === "donations") {
          const q: any = {
            select: () => q,
            eq: () => q,
            ilike: () => q,
            order: () => q,
            limit: () => q,
            // Includes VOIDED donation POS-00004 -> observedMax MUST be >= 4
            then: (resolve: any) =>
              resolve({
                data: [{ receipt_no: "POS-00004", status: "VOIDED" }],
                error: null,
              }),
          };
          return q;
        }
        const q: any = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({ data: null, error: null }),
          then: (resolve: any) => resolve({ data: [], error: null }),
        };
        return q;
      },
    };
    mocks.createAdminClient.mockResolvedValue(fakeDb);
    mocks.createClient.mockResolvedValue(fakeDb);

    const { recordShopSale } = await import("@/app/actions/shop-pos");
    const res = await recordShopSale({
      lines: [{ product_id: "prod-1", qty: 1 }],
      paymentMethod: "Cash",
    });

    expect(res).toMatchObject({ success: true });
    expect(mocks.allocateLockedTenantSerial).toHaveBeenCalledWith(
      expect.objectContaining({
        localFloor: 4,
      }),
    );
    expect(res.sale?.receipt_no).toBe("POS-00005");
  });

  it("A3: collectLibraryFine retry rejects PAID issue when donation amount or fund_id mismatches, and does not allocate a new receipt when valid donation already exists", async () => {
    const issueRow = {
      id: "issue-1",
      madrasa_id: MADRASA,
      book_id: "book-1",
      fine_amount: 100,
      fine_status: "PAID",
      fine_paid_at: "2026-04-10T09:00:00Z",
      fine_receipt_no: "LIB-00001",
      student_id: S1,
      books: { title: "হিদায়া" },
      students: { first_name: "আলী", last_name: "" },
    };

    let donationRow: any = {
      id: "don-lib-1",
      madrasa_id: MADRASA,
      amount: 50, // WRONG amount! Must fail verification
      fund_id: "fund-general",
      receipt_no: "LIB-00001",
      status: "POSTED",
      notes: "কিতাব বিলম্ব জরিমানা (ইস্যু: issue-1)",
    };

    const fakeDb: any = {
      from: (table: string) => {
        const q: any = {
          select: () => q,
          eq: () => q,
          in: () => q,
          ilike: () => q,
          order: () => q,
          limit: () => q,
          update: () => q,
          single: async () => {
            if (table === "book_issues") return { data: issueRow, error: null };
            return { data: null, error: null };
          },
          maybeSingle: async () => {
            if (table === "book_issues") return { data: issueRow, error: null };
            if (table === "gl_journal_entries") return { data: null, error: null };
            return { data: null, error: null };
          },
          then: (resolve: any) => {
            if (table === "donations") return resolve({ data: [donationRow], error: null });
            return resolve({ data: [], error: null });
          },
        };
        return q;
      },
    };
    mocks.createAdminClient.mockResolvedValue(fakeDb);
    mocks.createClient.mockResolvedValue(fakeDb);

    const { collectLibraryFine } = await import("@/app/actions/library");

    // 1) Amount mismatch must be rejected
    const badAmt = await collectLibraryFine("issue-1", "Cash");
    expect((badAmt as any).error).toBeDefined();
    expect(mocks.allocateLockedTenantSerial).not.toHaveBeenCalled();

    // 2) Restricted fund (LILLAH) mismatch must be rejected
    donationRow = { ...donationRow, amount: 100, fund_id: "lillah" };
    const badFund = await collectLibraryFine("issue-1", "Cash");
    expect((badFund as any).error).toBeDefined();
    expect(mocks.allocateLockedTenantSerial).not.toHaveBeenCalled();

    // 3) Valid donation missing GL: completes GL reusing existing receipt_no without allocating a new serial!
    donationRow = { ...donationRow, amount: 100, fund_id: "fund-general" };
    mocks.postGlForLibraryFine.mockResolvedValue({ ok: true, entryId: "gl-retry-1" });
    const okRetry = await collectLibraryFine("issue-1", "Cash");
    expect((okRetry as any).success).toBe(true);
    expect((okRetry as any).receiptNo).toBe("LIB-00001");
    expect(mocks.allocateLockedTenantSerial).not.toHaveBeenCalled();
    expect(mocks.postGlForLibraryFine).toHaveBeenCalledTimes(1);
  });

  it("A4: voidShopSale is retry-safe when donation was already voided on a prior failed attempt", async () => {
    const sale = {
      id: "sale-1",
      receipt_no: "POS-00010",
      voided: false,
      total_amount: 300,
      fund_id: "fund-general",
      fund_name: "জেনারেল ফান্ড",
      fund_receipt_id: "don-pos-10",
      gl_entry_id: "gl-pos-10",
      payment_method: "Cash",
      sale_date: "2026-04-10",
      created_at: "2026-04-10T10:00:00Z",
      lines: [
        {
          product_id: "prod-1",
          product_name: "খাতা",
          sku: "SHP-001",
          quantity: 2,
          unit_price: 150,
          line_total: 300,
        },
      ],
    };
    const meta = {
      inventory: {
        items: [],
        allocations: [],
        maintenance: [],
        shop_products: [
          {
            id: "prod-1",
            sku: "SHP-001",
            name: "খাতা",
            category: "STATIONERY",
            unit_price: 150,
            stock_qty: 8,
            is_active: true,
          },
        ],
        shop_sales: [sale],
      },
    };
    mocks.getMadrasaMetadata.mockResolvedValue(meta);
    mocks.saveMadrasaMetadata.mockResolvedValue(true);

    // Simulate race/retry: preCheck sees POSTED, then changeVoucherStatus throws because concurrent retry voided it, and postCheck sees VOID
    let donationChecks = 0;
    mocks.changeVoucherStatus.mockRejectedValueOnce(new Error("Already voided"));
    mocks.reverseGlForSource.mockResolvedValue({ ok: true });

    const fakeDb: any = {
      from: (table: string) => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => {
                if (table === "donations") {
                  donationChecks++;
                  return {
                    data: {
                      id: "don-pos-10",
                      status: donationChecks === 1 ? "ACTIVE" : "VOID",
                      notes: donationChecks === 1 ? "" : "[VOID: prior retry]",
                    },
                    error: null,
                  };
                }
                return { data: null, error: null };
              },
            }),
          }),
        }),
      }),
    };
    mocks.createAdminClient.mockResolvedValue(fakeDb);
    mocks.createClient.mockResolvedValue(fakeDb);

    const { voidShopSale } = await import("@/app/actions/shop-pos");
    const res = await voidShopSale("sale-1", "ডুপ্লিকেট এন্ট্রি");

    expect(res).toMatchObject({ success: true });
    expect(mocks.reverseGlForSource).toHaveBeenCalledTimes(1);
    expect(mocks.saveMadrasaMetadata).toHaveBeenCalled();

    // Subsequent retry on already-voided sale returns idempotent success
    mocks.getMadrasaMetadata.mockResolvedValue({
      inventory: {
        ...meta.inventory,
        shop_sales: [
          {
            ...sale,
            voided: {
              at: "2026-04-10T11:00:00Z",
              by: USER,
              reason: "ডুপ্লিকেট এন্ট্রি",
            },
          },
        ],
      },
    });
    const res2 = await voidShopSale("sale-1", "ডুপ্লিকেট এন্ট্রি");
    expect(res2).toMatchObject({ success: true, alreadyVoided: true });
  });

  it("A5: saveExamSubjects rolls back newly created exam setting & SQL rows on non-missing-column sub_part error", async () => {
    mocks.getMadrasaMetadata.mockResolvedValue({});
    mocks.getStructuredExamSetting.mockResolvedValue({ found: false, value: null });
    mocks.saveStructuredExamSetting.mockResolvedValue({ ok: true });
    mocks.deleteStructuredExamSetting.mockResolvedValue({ ok: true });

    let deleteCount = 0;
    const fakeDb: any = {
      from: (table: string) => {
        if (table === "exams") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { id: EXAM_ID, status: "DRAFT", is_locked: false },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "classes") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { id: CLASS_ID }, error: null }),
                }),
              }),
            }),
          };
        }
        if (table === "exam_subjects") {
          const q: any = {
            select: () => q,
            eq: () => q,
            order: () => q,
            delete: () => {
              deleteCount++;
              return {
                eq: () => ({
                  eq: () => ({
                    eq: async () => ({ error: null }),
                  }),
                }),
              };
            },
            insert: () =>
              Promise.resolve({
                data: [{ id: "es-1", subject_name: "নাহু", full_marks: 100 }],
                error: null,
              }),
            update: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    eq: async () => ({
                      error: { code: "23514", message: "check constraint failed" },
                    }),
                  }),
                }),
              }),
            }),
            then: (resolve: any) => resolve({ data: [], error: null }),
          };
          return q;
        }
        const q: any = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({ data: null, error: null }),
          then: (resolve: any) => resolve({ data: [], error: null }),
        };
        return q;
      },
    };
    mocks.createAdminClient.mockResolvedValue(fakeDb);
    mocks.createClient.mockResolvedValue(fakeDb);

    const { saveExamSubjects } = await import("@/app/actions/exams");
    const res = await saveExamSubjects(EXAM_ID, CLASS_ID, [
      {
        subject_name: "নাহু",
        total_marks: 100,
        pass_marks: 33,
        sub_parts: [{ name: "লিখিত", max_marks: 100 }],
      },
    ]);

    expect((res as any).error).toBeDefined();
    expect(mocks.deleteStructuredExamSetting).toHaveBeenCalled();
    expect(deleteCount).toBeGreaterThanOrEqual(2);
  });

  it("A6: promoteLegacyExamRoutines promotes legacy metadata exam_routines to SQL and deletes legacy key", async () => {
    mocks.getMadrasaMetadata.mockResolvedValue({
      exam_routines: [
        {
          id: "66666666-6666-4666-8666-666666666666",
          exam_id: EXAM_ID,
          class_id: CLASS_ID,
          subject_id: "77777777-7777-4777-8777-777777777777",
          exam_date: "2026-05-10",
          start_time: "09:00",
          end_time: "12:00",
          room_number: "১০১",
        },
      ],
    });
    mocks.saveMadrasaMetadata.mockResolvedValue(true);

    const inserted: any[] = [];
    const fakeDb: any = {
      from: (table: string) => {
        if (table === "exam_routines") {
          return {
            select: () => ({
              eq: async () => ({ data: [], error: null }),
            }),
            insert: (row: any) => {
              inserted.push(row);
              return Promise.resolve({ error: null });
            },
          };
        }
        return {
          select: () => ({ eq: async () => ({ data: [], error: null }) }),
        };
      },
    };

    const { promoteLegacyExamRoutines } = await import("@/lib/mobile-exam-guard");
    const res = await promoteLegacyExamRoutines(MADRASA, fakeDb);

    expect(res.promoted).toBe(1);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      madrasa_id: MADRASA,
      exam_id: EXAM_ID,
      class_id: CLASS_ID,
    });
    expect(mocks.saveMadrasaMetadata).toHaveBeenCalledWith(
      MADRASA,
      expect.any(Object),
      expect.objectContaining({
        deleteKeys: expect.arrayContaining(["exam_routines"]),
      }),
    );
  });

  it("A7: writeHifz saveDaily rolls back both newly inserted AND previously updated rows when a batch item fails", async () => {
    const today = toDhakaDateString();
    const originalS1 = {
      id: "log-s1-orig",
      madrasa_id: MADRASA,
      student_id: S1,
      log_date: today,
      sabak_para: 1,
      sabak_page: 2,
      notes: "পুরোনো নোট",
    };
    const restoredUpdates: any[] = [];

    const fakeDb: any = {
      from: (table: string) => {
        if (table === "hifz_logs") {
          return {
            select: () => {
              const q: any = {
                eq: () => q,
                in: () => q,
                order: () => q,
                range: async () => ({ data: [originalS1], error: null }),
                then: (resolve: any) => resolve({ data: [originalS1], error: null }),
              };
              return q;
            },
            update: (payload: any) => {
              const q: any = {
                eq: () => q,
                like: () => q,
                is: () => q,
                not: () => q,
                select: () => ({
                  maybeSingle: async () => {
                    return { data: { id: originalS1.id, ...payload }, error: null };
                  },
                }),
                then: (resolve: any) => {
                  if (
                    payload.notes === originalS1.notes &&
                    payload.sabak_para === originalS1.sabak_para
                  ) {
                    restoredUpdates.push(payload);
                  }
                  return resolve({ data: [{ id: originalS1.id }], error: null });
                },
              };
              return q;
            },
            insert: () => ({
              select: () => ({
                maybeSingle: async () => ({
                  data: null,
                  error: { code: "23505", message: "forced failure on S2 insert" },
                }),
                then: (resolve: any) =>
                  resolve({
                    data: null,
                    error: { code: "23505", message: "forced failure on S2 insert" },
                  }),
              }),
            }),
            delete: () => ({
              eq: () => ({
                in: async () => ({ error: null }),
              }),
            }),
          };
        }
        const q: any = {
          select: () => q,
          eq: () => q,
          in: () => q,
          order: () => q,
          range: async () => ({ data: [], error: null }),
        };
        return q;
      },
    };

    const { writeHifz } = await import("@/lib/hifz/write");
    await expect(
      writeHifz(
        {
          db: fakeDb,
          tenant: MADRASA,
          actor: USER,
          isAdminTier: true,
          roles: ["admin"],
          permissions: ["hifz.create", "hifz.edit"],
          roster: [
            { id: S1, first_name: "আহমদ", class_id: CLASS_ID },
            { id: S2, first_name: "মাহমুদ", class_id: CLASS_ID },
          ],
        },
        {
          kind: "daily",
          current_date: today,
          records: [
            { student_id: S1, existing_id: originalS1.id, sabak_para: 2, notes: "নতুন নোট" },
            { student_id: S2, sabak_para: 3, notes: "দ্বিতীয় ছাত্র" },
          ],
        },
      ),
    ).rejects.toBeTruthy();

    expect(restoredUpdates.length).toBeGreaterThanOrEqual(1);
    expect(restoredUpdates[0].sabak_para).toBe(1);
    expect(restoredUpdates[0].notes).toBe("পুরোনো নোট");
  });

  it("A8: saveAssignment uses expectedRevision CAS and returns conflict error when concurrent write advances metadata", async () => {
    const fakeDb: any = {
      from: (table: string) => {
        const q: any = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => {
            if (table === "classes") return { data: { id: CLASS_ID, name: "মীযান" }, error: null };
            if (table === "users") return { data: { role: "admin", full_name: "Admin" }, error: null };
            return { data: null, error: null };
          },
        };
        return q;
      },
    };
    mocks.createClient.mockResolvedValue(fakeDb);
    mocks.createAdminClient.mockResolvedValue(fakeDb);
    mocks.webIdentity.mockResolvedValue({
      db: fakeDb,
      tenant: MADRASA,
      user: { id: USER, email: "admin@test.com" },
      userRow: { id: USER, role: "admin", full_name: "Admin" },
      perms: {
        role: "admin",
        roles: ["admin"],
        profile: { primaryRole: "admin" },
        summary: {
          effectivePermissions: ["academic.manage", "assignment.manage"],
          deniedPermissions: [],
        },
      },
    });
    mocks.getMadrasaMetadataWithRevision.mockResolvedValue({
      meta: { assignments: [] },
      revision: "2026-04-01T10:00:00.000Z",
    });
    // Simulate CAS conflict: saveMadrasaMetadata returns false because revision changed
    mocks.saveMadrasaMetadata.mockResolvedValue(false);

    const { saveAssignment } = await import("@/app/actions/assignments");
    const res = await saveAssignment({
      title: "নাহু বাড়ির কাজ",
      type: "HOMEWORK",
      target_type: "CLASS",
      class_id: CLASS_ID,
      class_name: "মীযান",
      subject_name: "নাহু",
      assigned_date: "2026-04-10",
      due_date: "2026-05-20",
      description: "অনুশীলনী ১",
    });

    expect(mocks.saveMadrasaMetadata).toHaveBeenCalledWith(
      MADRASA,
      expect.any(Object),
      expect.objectContaining({
        expectedRevision: "2026-04-01T10:00:00.000Z",
      }),
    );
    expect((res as any).error).toBeDefined();
  });
});
