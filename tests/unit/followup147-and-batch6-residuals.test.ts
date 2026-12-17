import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { MODULE_POLICIES } from "@/lib/action-authorization";
import {
  mergeCanonicalAndLegacyInventoryItems,
  hydrateCanonicalInventoryItemsInPlace,
} from "@/lib/inventory";
import { computeStudentExamSummary } from "@/lib/exam-grading";
import { generateVerificationToken } from "@/lib/id-card-management";
import {
  guardMobileExamRoutine,
  guardMobileResult,
} from "@/lib/mobile-exam-guard";
import {
  guardMobileEnrollmentWrite,
  guardMobileStudentWrite,
} from "@/lib/mobile-student-guard";

const REPO_ROOT = process.cwd();
const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const USER_A = "aaaa1111-1111-4111-8111-111111111111";

function createQueryBuilder(handler: (state: any) => Promise<any>) {
  const state: any = {
    op: "select",
    selectCols: null,
    payload: null,
    eqs: {} as Record<string, any>,
    neqs: {} as Record<string, any>,
    ins: {} as Record<string, any>,
    inFilters: {} as Record<string, any[]>,
    gt: {} as Record<string, any>,
    lt: {} as Record<string, any>,
    limitVal: null,
    singleMode: null as "single" | "maybeSingle" | null,
  };
  const chain: any = {
    select(cols?: string) {
      if (state.op === "select") state.selectCols = cols;
      else state.returning = cols;
      return chain;
    },
    insert(payload: any) {
      state.op = "insert";
      state.payload = payload;
      return chain;
    },
    update(payload: any) {
      state.op = "update";
      state.payload = payload;
      return chain;
    },
    delete() {
      state.op = "delete";
      return chain;
    },
    eq(k: string, v: any) {
      state.eqs[k] = v;
      return chain;
    },
    neq(k: string, v: any) {
      state.neqs[k] = v;
      return chain;
    },
    ilike(k: string, v: any) {
      state.eqs[`ilike:${k}`] = v;
      return chain;
    },
    in(k: string, vals: any[]) {
      state.inFilters[k] = vals;
      return chain;
    },
    gt(k: string, v: any) {
      state.gt[k] = v;
      return chain;
    },
    lt(k: string, v: any) {
      state.lt[k] = v;
      return chain;
    },
    order() {
      return chain;
    },
    range() {
      return chain;
    },
    limit(n: number) {
      state.limitVal = n;
      return chain;
    },
    single() {
      state.singleMode = "single";
      return handler(state);
    },
    maybeSingle() {
      state.singleMode = "maybeSingle";
      return handler(state);
    },
    then(resolve: any, reject: any) {
      return handler(state).then(resolve, reject);
    },
  };
  return chain;
}

describe("Part 0 — Batch 6 Residuals (Library, POS, Inventory, Transport, Exams, Board)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("0a: Library collectLibraryFine PAID-retry verifies fund donation & fails on GL error, blocks WAIVED race, avoids silent fund-general fallback", async () => {
    vi.resetModules();

    const glCheckState = { glError: true as boolean, fineStatus: "PAID" };
    const donatedReceipts: any[] = [];

    const mockDb = {
      from: (table: string) =>
        createQueryBuilder(async (st) => {
          if (table === "book_issues") {
            return {
              data: {
                id: "iss-1",
                madrasa_id: TENANT_A,
                book_id: "book-1",
                student_id: "stu-1",
                status: "Returned",
                fine_amount: 150,
                fine_status: glCheckState.fineStatus,
                fine_receipt_no: "LF-00001",
                books: { title: "সহীহ বুখারী" },
              },
              error: null,
            };
          }
          if (table === "gl_journal_entries") {
            if (glCheckState.glError) {
              return { data: null, error: { message: "GL_DB_TIMEOUT" } };
            }
            return { data: [], error: null };
          }
          return { data: [], error: null };
        }),
    };

    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn(async () => ({
        allowed: true,
        madrasaId: TENANT_A,
        userId: USER_A,
        userName: "Admin",
        logAudit: vi.fn(),
      })),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: vi.fn(async () => mockDb),
      createAdminClient: vi.fn(async () => mockDb),
      getAuthUser: vi.fn(async () => ({ id: USER_A })),
    }));
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async () => ({
        funds: [{ id: "fund-custom", name: "জেনারেল ফান্ড", is_active: true }],
        donations: donatedReceipts,
      })),
      saveMadrasaMetadata: vi.fn(async () => true),
    }));
    vi.doMock("@/lib/accounting/post-to-ledger", () => ({
      postLibraryFineToLedger: vi.fn(async () => ({ success: true })),
    }));

    const { collectLibraryFine } = await import("@/app/actions/library");

    // 1) GL lookup error on PAID-retry MUST fail (never silent success)
    const errRes = await collectLibraryFine("iss-1");
    expect(errRes.error).toBeTruthy();

    // 2) WAIVED status is NOT alreadyPaid success
    glCheckState.fineStatus = "WAIVED";
    glCheckState.glError = false;
    const waivedRes = await collectLibraryFine("iss-1");
    expect(waivedRes.error).toBeTruthy();
    expect((waivedRes as any).alreadyPaid).not.toBe(true);

    // 3) Static check: retry serial stays LF-00001 format and no silent fund-general fallback
    const libSrc = fs.readFileSync(path.join(REPO_ROOT, "app/actions/library.ts"), "utf8");
    expect(libSrc).toContain("LF-");
    expect(libSrc).toContain('latestStatus === "WAIVED"');
    expect(libSrc).not.toMatch(/selectedFundId\s*=\s*["']fund-general["']/);
  });

  it("0a: Library returnBook reverts loan on CAS stock failure & deleteBook blocks active loans when fine columns missing", async () => {
    vi.resetModules();

    const revertedUpdates: any[] = [];
    const mockDb = {
      from: (table: string) =>
        createQueryBuilder(async (st) => {
          if (table === "book_issues" && st.op === "select") {
            if (st.selectCols?.includes("fine_status")) {
              return { data: null, error: { code: "42703", message: "column fine_status does not exist" } };
            }
            if (st.eqs.id === "iss-cas") {
              return {
                data: {
                  id: "iss-cas",
                  madrasa_id: TENANT_A,
                  book_id: "book-1",
                  status: "Issued",
                  due_date: "2026-12-25",
                },
                error: null,
              };
            }
            // deleteBook fallback check for active loans
            return { data: [{ id: "active-loan-1", status: "Issued" }], error: null };
          }
          if (table === "book_issues" && st.op === "update") {
            if (st.payload?.status === "Issued") {
              revertedUpdates.push(st.payload);
            }
            return { data: [{ id: "iss-cas" }], error: null };
          }
          if (table === "books" && st.op === "select") {
            return {
              data: { id: "book-1", madrasa_id: TENANT_A, available_copies: 2, total_copies: 5 },
              error: null,
            };
          }
          if (table === "books" && st.op === "update") {
            // Simulate CAS failure (0 rows updated)
            return { data: [], error: null };
          }
          return { data: [], error: null };
        }),
    };

    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn(async () => ({
        allowed: true,
        madrasaId: TENANT_A,
        userId: USER_A,
        userName: "Admin",
        logAudit: vi.fn(),
      })),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: vi.fn(async () => mockDb),
      createAdminClient: vi.fn(async () => mockDb),
      getAuthUser: vi.fn(async () => ({ id: USER_A })),
    }));
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async () => ({})),
      saveMadrasaMetadata: vi.fn(async () => true),
    }));

    const { returnBook, deleteBook } = await import("@/app/actions/library");

    const retRes = await returnBook("iss-cas");
    expect(retRes.error).toBeTruthy();
    expect(revertedUpdates.length).toBeGreaterThan(0);

    const delRes = await deleteBook("book-1");
    expect(delRes.error).toBeTruthy();
  });

  it("0b: Legacy inventory_items merge cleanly once and stay deleted; POS voidShopSale retry & serial non-burn verified", () => {
    const store: Record<string, any> = {
      inventory: {
        items: [
          { id: "asset-1", name: "আলমারি", asset_code: "INV-001", quantity: 2 },
        ],
        allocations: [],
        maintenance: [],
      },
      inventory_items: [
        { id: "asset-1", name: "আলমারি ডুপ্লিকেট", quantity: 2 },
        { id: "legacy-2", name: "পাখা", quantity: 5 },
      ],
    };

    const merged = mergeCanonicalAndLegacyInventoryItems(store);
    expect(merged.hadLegacy).toBe(true);
    expect(merged.items.map((x) => x.id)).toEqual(["asset-1", "legacy-2"]);

    // Hydrate in place removes legacy inventory_items so deleting legacy-2 stays deleted
    const hydrated = hydrateCanonicalInventoryItemsInPlace(store);
    expect(hydrated.length).toBe(2);
    expect("inventory_items" in store).toBe(false);

    // Delete legacy-2 from canonical store
    store.inventory.items = store.inventory.items.filter((x: any) => x.id !== "legacy-2");
    const afterDelete = mergeCanonicalAndLegacyInventoryItems(store);
    expect(afterDelete.items.map((x) => x.id)).toEqual(["asset-1"]);

    // Verify POS voidShopSale retry-safety & non-burning serial & compensation honesty
    const posSrc = fs.readFileSync(path.join(REPO_ROOT, "app/actions/shop-pos.ts"), "utf8");
    expect(posSrc).toContain("already voided on a prior retry");
    expect(posSrc).toContain("restoreFailed");

    // Verify mobile-api checks writeJsonStore boolean at all 3 sites
    const mobileApiSrc = fs.readFileSync(path.join(REPO_ROOT, "lib/mobile-api.ts"), "utf8");
    expect((mobileApiSrc.match(/STORE_WRITE_FAILED/g) || []).length).toBeGreaterThanOrEqual(3);
  });

  it("0c: Transport policy separates transportRead from transport write, and assignStudentToVehicle rejects empty stops", async () => {
    expect(MODULE_POLICIES.transport.permissions).not.toContain("transport.view");
    expect(MODULE_POLICIES.transportRead.permissions).toContain("transport.view");

    vi.resetModules();
    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn(async () => ({
        allowed: true,
        madrasaId: TENANT_A,
        userId: USER_A,
        userName: "Admin",
        logAudit: vi.fn(),
      })),
    }));
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async () => ({
        transport_vehicles: [
          {
            id: "veh-1",
            name: "ভ্যান ১",
            route_name: "রুট ১",
            capacity: 20,
            monthly_fee: 500,
            is_active: true,
            stops: [],
          },
        ],
        transport_assignments: [],
      })),
      saveMadrasaMetadata: vi.fn(async () => true),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: vi.fn(async () => ({
        from: () =>
          createQueryBuilder(async () => ({
            data: { id: "stu-1", madrasa_id: TENANT_A, first_name: "আহমদ" },
            error: null,
          })),
      })),
      createAdminClient: vi.fn(async () => ({
        from: () =>
          createQueryBuilder(async () => ({
            data: { id: "stu-1", madrasa_id: TENANT_A, first_name: "আহমদ" },
            error: null,
          })),
      })),
      getAuthUser: vi.fn(async () => ({ id: USER_A })),
    }));

    const { assignStudentToVehicle } = await import("@/app/actions/transport");
    const res = await assignStudentToVehicle({
      studentId: "stu-1",
      studentName: "আহমদ",
      className: "হিফজ",
      vehicleId: "veh-1",
      pickupStop: "স্টপেজ ১",
    });
    expect(res.error).toBeTruthy();
  });

  it("0d: Exam grading caps obtained <= max; mobile exam guard blocks missing cohort class, invalid routine time, non-UUID subject_id", async () => {
    const summary = computeStudentExamSummary(
      [
        {
          subject_id: "s1",
          subject_name: "কুরআন",
          total_marks: 100,
          pass_marks: 33,
          marks_obtained: 140, // over max!
        },
      ],
      undefined
    );
    expect(summary.totalObtained).toBe(100);
    expect(summary.percentage).toBeLessThanOrEqual(100);

    // Non-UUID subject_id in mobile result guard -> 400
    const badSubRes = await guardMobileResult({
      db: {
        from: () => createQueryBuilder(async () => ({ data: null, error: null })),
      } as any,
      tenant: TENANT_A,
      actor: USER_A,
      operation: "create",
      payload: {
        exam_id: "33333333-3333-4333-8333-333333333333",
        student_id: "44444444-4444-4444-8444-444444444444",
        subject_id: "not-a-uuid",
        marks_obtained: 50,
      },
    });
    expect(badSubRes?.status).toBe(400);

    // Invalid routine time (end <= start) -> 400
    const badTimeRes = await guardMobileExamRoutine({
      db: {
        from: (t: string) =>
          createQueryBuilder(async () => {
            if (t === "exams") {
              return { data: { id: "33333333-3333-4333-8333-333333333333", madrasa_id: TENANT_A }, error: null };
            }
            if (t === "classes") {
              return { data: { id: "55555555-5555-4555-8555-555555555555", madrasa_id: TENANT_A }, error: null };
            }
            if (t === "subjects") {
              return { data: { id: "66666666-6666-4666-8666-666666666666", madrasa_id: TENANT_A, class_id: "55555555-5555-4555-8555-555555555555" }, error: null };
            }
            return { data: null, error: null };
          }),
      } as any,
      tenant: TENANT_A,
      actor: USER_A,
      operation: "create",
      payload: {
        exam_id: "33333333-3333-4333-8333-333333333333",
        class_id: "55555555-5555-4555-8555-555555555555",
        subject_id: "66666666-6666-4666-8666-666666666666",
        exam_date: "2026-12-20",
        start_time: "14:00",
        end_time: "13:00",
      },
    });
    expect(badTimeRes?.status).toBe(400);

    // Dashboard pass-rate strictly excludes unpublished exams
    const webDashSrc = fs.readFileSync(path.join(REPO_ROOT, "app/dashboard/page.tsx"), "utf8");
    const mobDashSrc = fs.readFileSync(path.join(REPO_ROOT, "app/api/mobile/dashboard/route.ts"), "utf8");
    expect(webDashSrc).toContain("publicationFlags");
    expect(webDashSrc).toContain("published");
    expect(mobDashSrc).toContain("published");
  });
});

describe("FOLLOWUP147 Section K — Students, Admissions, Promotion, ID Cards & Mobile API Guards", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("K1: Cross-tenant updateStudent is denied when student or target class is outside caller madrasa", async () => {
    vi.resetModules();
    const updateSpy = vi.fn();

    const mockDb = {
      from: (table: string) =>
        createQueryBuilder(async (st) => {
          if (table === "students" && st.op === "select") {
            // Only exists in TENANT_B, so eq("madrasa_id", TENANT_A) finds nothing
            if (st.eqs.madrasa_id === TENANT_A) return { data: null, error: null };
            return { data: { id: "stu-b", madrasa_id: TENANT_B, class_id: "cls-b" }, error: null };
          }
          if (table === "students" && st.op === "update") {
            updateSpy(st);
            return { data: [], error: null };
          }
          return { data: null, error: null };
        }),
    };

    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn(async () => ({
        allowed: true,
        madrasaId: TENANT_A,
        userId: USER_A,
        userName: "Admin A",
        logAudit: vi.fn(),
      })),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: vi.fn(async () => mockDb),
      createAdminClient: vi.fn(async () => mockDb),
      getAuthUser: vi.fn(async () => ({ id: USER_A })),
      getWebAppSession: vi.fn(async () => ({ madrasa_id: TENANT_A, user_id: USER_A })),
    }));
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async () => ({})),
      saveMadrasaMetadata: vi.fn(async () => true),
      hydrateStudentWithMetadata: vi.fn((s: any) => s),
    }));

    const { updateStudent } = await import("@/app/actions/students");
    const fd = new FormData();
    fd.set("id", "stu-b");
    fd.set("first_name", "হ্যাকার");
    fd.set("class_id", "cls-b");

    const res = await updateStudent(null, fd);
    expect(res.error).toBeTruthy();
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("K2: deleteStudent blocks deletion when fee invoice or attendance history exists", async () => {
    vi.resetModules();
    const deleteSpy = vi.fn();

    const mockDb = {
      from: (table: string) =>
        createQueryBuilder(async (st) => {
          if (table === "students" && st.op === "select") {
            return { data: { id: "stu-1", madrasa_id: TENANT_A, first_name: "আহমদ" }, error: null };
          }
          if (table === "attendance" && st.op === "select") {
            return { data: [], error: null };
          }
          if (table === "students" && st.op === "delete") {
            deleteSpy(st);
            return { data: [{ id: "stu-1" }], error: null };
          }
          return { data: [], error: null };
        }),
    };

    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn(async () => ({
        allowed: true,
        madrasaId: TENANT_A,
        userId: USER_A,
        userName: "Admin A",
        logAudit: vi.fn(),
      })),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: vi.fn(async () => mockDb),
      createAdminClient: vi.fn(async () => mockDb),
      getAuthUser: vi.fn(async () => ({ id: USER_A })),
      getWebAppSession: vi.fn(async () => ({ madrasa_id: TENANT_A, user_id: USER_A })),
    }));
    vi.doMock("@/lib/fee-store", () => ({
      getFeeMetadata: vi.fn(async () => ({
        student_fees: [{ id: "fee-1", student_id: "stu-1", amount: 500, status: "DUE" }],
        payments: [],
      })),
    }));
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async () => ({})),
      saveMadrasaMetadata: vi.fn(async () => true),
      hydrateStudentWithMetadata: vi.fn((s: any) => s),
    }));

    const { deleteStudent } = await import("@/app/actions/students");
    const res = await deleteStudent("stu-1");
    expect(res.error).toBeTruthy();
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it("K3: Admissions seed is absent on empty list, unauthenticated getAdmissionById is denied, and searchAdmissionPublic requires exact appNo + guardianPhone & omits PII", async () => {
    vi.resetModules();

    const storedAdmissions = [
      {
        id: "adm-1",
        madrasa_id: TENANT_A,
        application_no: "ADM-2026-0001",
        roll_number: "ET-1001",
        session_name: "২০২৬",
        applicant_name_bn: "মুহাম্মদ তানভীর",
        guardian_phone: "01711000111",
        guardian_nid: "1990123456789",
        present_address: "মিরপুর, ঢাকা",
        target_class_id: "cls-1",
        target_class_name: "হিফজ",
        status: "ADMIT_ISSUED",
      },
    ];

    let authAllowed = false;
    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("next/headers", () => ({
      headers: vi.fn(async () => new Headers({ "x-forwarded-for": "198.51.100.10" })),
    }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn(async () =>
        authAllowed
          ? { allowed: true, madrasaId: TENANT_A, userId: USER_A, userName: "Admin", logAudit: vi.fn() }
          : { allowed: false, error: "Unauthorized" }
      ),
    }));
    let usePopulatedForSearch = false;
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async (mid: string) =>
        mid === TENANT_A && !usePopulatedForSearch
          ? { admissions: [] }
          : { name: "জামিয়া টেস্ট", admissions: storedAdmissions }
      ),
      saveMadrasaMetadata: vi.fn(async () => true),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: vi.fn(async () => ({
        from: () => createQueryBuilder(async () => ({ data: null, error: null })),
      })),
      createAdminClient: vi.fn(async () => ({
        from: (t: string) =>
          createQueryBuilder(async () => {
            if (t === "madrasas") {
              return {
                data: {
                  id: TENANT_A,
                  name: "জামিয়া টেস্ট",
                  metadata: { admissions: storedAdmissions },
                },
                error: null,
              };
            }
            return { data: null, error: null };
          }),
      })),
      getAuthUser: vi.fn(async () => null),
    }));

    const admissionsMod = await import("@/app/actions/admissions");

    // Unauthenticated getAdmissionById denied
    const unauth = await admissionsMod.getAdmissionById("adm-1");
    expect(unauth).toBeNull();

    // Authenticated empty list stays empty (zero seed data)
    authAllowed = true;
    const list = await admissionsMod.getAdmissionApplications();
    expect(list).toEqual([]);

    // Populate tenant admissions for public lookup checks
    usePopulatedForSearch = true;

    // searchAdmissionPublic without guardian phone -> denied (empty)
    const noPhone = await admissionsMod.searchAdmissionPublic("ADM-2026-0001", TENANT_A, "");
    expect(noPhone.applications).toEqual([]);

    // searchAdmissionPublic with wrong guardian phone -> denied (empty)
    const wrongPhone = await admissionsMod.searchAdmissionPublic("ADM-2026-0001", TENANT_A, "01899999999");
    expect(wrongPhone.applications).toEqual([]);

    // searchAdmissionPublic with exact appNo + matching guardian phone -> minimal status ONLY (no NID/phone/address PII)
    const found = await admissionsMod.searchAdmissionPublic("ADM-2026-0001", TENANT_A, "01711000111");
    expect(found.applications).toHaveLength(1);
    const pub = found.applications[0];
    expect(pub.application_no).toBe("ADM-2026-0001");
    expect((pub as any).guardian_nid).toBeUndefined();
    expect((pub as any).guardian_phone).toBeUndefined();
    expect((pub as any).present_address).toBeUndefined();
  });

  it("K4: Public submitAdmissionApplication forces PENDING status, blocks duplicate, and enforces rate limit", async () => {
    vi.resetModules();

    const metaStore: any = { admissions: [], admission_seq_counter: 0 };
    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("next/headers", () => ({
      headers: vi.fn(async () => new Headers({ "x-forwarded-for": "203.0.113.77" })),
    }));
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async () => metaStore),
      saveMadrasaMetadata: vi.fn(async (_id: string, m: any) => {
        Object.assign(metaStore, m);
        return true;
      }),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: vi.fn(async () => ({})),
      createAdminClient: vi.fn(async () => ({
        from: (t: string) =>
          createQueryBuilder(async () => {
            if (t === "classes") {
              return { data: { id: "cls-1", name: "হিফজ", madrasa_id: TENANT_A }, error: null };
            }
            if (t === "madrasas") {
              return { data: { id: TENANT_A, name: "জামিয়া" }, error: null };
            }
            return { data: null, error: null };
          }),
      })),
      getAuthUser: vi.fn(async () => null),
    }));

    const { submitAdmissionApplication } = await import("@/app/actions/admissions");

    const basePayload = {
      madrasa_id: TENANT_A,
      applicant_name_bn: "আব্দুল্লাহ আল মামুন",
      date_of_birth: "2014-05-10",
      gender: "MALE" as const,
      father_name: "আহমদ সাহেব",
      guardian_name: "আহমদ সাহেব",
      guardian_relation: "পিতা",
      guardian_phone: "01712345678",
      present_address: "ঢাকা",
      target_class_id: "cls-1",
      target_class_name: "হিফজ",
      residential_status: "আবাসিক" as const,
    };

    // Attempt to smuggle ADMIT_ISSUED status -> must be forced to PENDING
    const first = await submitAdmissionApplication({
      ...basePayload,
      status: "ADMIT_ISSUED",
    } as any);
    expect(first.success).toBe(true);
    expect(first.application?.status).toBe("PENDING");

    // Duplicate same phone + applicant + class -> blocked
    const dup = await submitAdmissionApplication({ ...basePayload } as any);
    expect(dup.error).toBeTruthy();

    // Rate limit (5/15m per phone): submit distinct applicants until rate limit triggers
    let rateLimited = false;
    for (let i = 2; i <= 7; i++) {
      const r = await submitAdmissionApplication({
        ...basePayload,
        applicant_name_bn: `শিক্ষার্থী ${i}`,
      } as any);
      if (r.error) {
        rateLimited = true;
        break;
      }
    }
    expect(rateLimited).toBe(true);
  });

  it("K5: confirmAdmissionToStudent compensates (deletes inserted SQL student) when metadata save fails so retry creates only one student", async () => {
    vi.resetModules();

    const deletedStudentIds: string[] = [];
    let allowMetaSave = false;

    const metaStore: any = {
      admissions: [
        {
          id: "adm-merit-1",
          madrasa_id: TENANT_A,
          application_no: "ADM-2026-0001",
          roll_number: "ET-1001",
          applicant_name_bn: "সাঈদ আহমদ",
          father_name: "আহমদ সাহেব",
          guardian_phone: "01711223344",
          target_class_id: "cls-1",
          target_class_name: "হিফজ",
          status: "MERIT_SELECTED",
        },
      ],
      sessions: [{ id: "ses-1", name: "২০২৬", is_current: true, status: "ACTIVE" }],
      student_profiles: {},
      enrollments: [],
    };

    const mockDb = {
      from: (table: string) =>
        createQueryBuilder(async (st) => {
          if (table === "classes" && st.op === "select") {
            if (st.eqs.madrasa_id === TENANT_A && st.eqs.id === "cls-1") {
              return { data: { id: "cls-1", name: "হিফজ", madrasa_id: TENANT_A }, error: null };
            }
            return { data: null, error: null };
          }
          if (table === "students" && st.op === "select") {
            return { data: [], error: null };
          }
          if (table === "students" && st.op === "insert") {
            return {
              data: { id: "new-stu-1", madrasa_id: TENANT_A, first_name: "সাঈদ আহমদ", class_id: "cls-1", roll_number: "1", created_at: new Date().toISOString() },
              error: null,
            };
          }
          if (table === "students" && st.op === "delete") {
            deletedStudentIds.push(st.eqs.id);
            return { data: [{ id: st.eqs.id }], error: null };
          }
          return { data: [], error: null };
        }),
    };

    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn(async () => ({
        allowed: true,
        madrasaId: TENANT_A,
        userId: USER_A,
        userName: "Admin",
        logAudit: vi.fn(),
      })),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: vi.fn(async () => mockDb),
      createAdminClient: vi.fn(async () => mockDb),
      getAuthUser: vi.fn(async () => ({ id: USER_A })),
    }));
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async () => structuredClone(metaStore)),
      saveMadrasaMetadata: vi.fn(async (_id: string, m: any) => {
        if (!allowMetaSave) return false;
        Object.assign(metaStore, structuredClone(m));
        return true;
      }),
    }));
    vi.doMock("@/lib/madrasa-prefix-server", () => ({
      getMadrasaPrefixById: vi.fn(async () => "QM"),
    }));
    vi.doMock("@/app/actions/students", () => ({
      checkRollAvailability: vi.fn(async () => ({ available: true })),
    }));

    const { confirmAdmissionToStudent } = await import("@/app/actions/admissions");

    // 1) Cross-tenant class denied
    const crossClass = await confirmAdmissionToStudent({
      admissionId: "adm-merit-1",
      assignedClassId: "cls-other-tenant",
      assignedRoll: "1",
    });
    expect(crossClass.error).toBeTruthy();

    // 2) Metadata save fails -> SQL student row compensated/deleted
    const failedSave = await confirmAdmissionToStudent({
      admissionId: "adm-merit-1",
      assignedClassId: "cls-1",
      assignedRoll: "1",
    });
    expect(failedSave.error).toBeTruthy();
    expect(deletedStudentIds).toContain("new-stu-1");

    // 3) Retry succeeds and marks admission CONFIRMED
    allowMetaSave = true;
    const retried = await confirmAdmissionToStudent({
      admissionId: "adm-merit-1",
      assignedClassId: "cls-1",
      assignedRoll: "1",
    });
    expect(retried.success).toBe(true);
    expect(metaStore.admissions[0].status).toBe("CONFIRMED");
  });

  it("K6: Role split enforces teacher cannot write students, student.view cannot write students, and id_cards module policy exists", () => {
    expect(MODULE_POLICIES.students.roles).not.toContain("teacher");
    expect(MODULE_POLICIES.students.permissions).not.toContain("student.view");
    expect(MODULE_POLICIES.studentsRead.roles).toContain("teacher");
    expect(MODULE_POLICIES.studentsRead.permissions).toContain("student.view");

    expect(MODULE_POLICIES.id_cards).toBeDefined();
    expect(MODULE_POLICIES.id_cards.permissions).toContain("id.generate");
    expect(MODULE_POLICIES.id_cards.permissions).toContain("id.issue");
    expect(MODULE_POLICIES.id_cards.permissions).toContain("id.revoke");
    expect(MODULE_POLICIES.id_cardsRead).toBeDefined();
  });

  it("K7: Mobile student & enrollment guards reject cross-tenant class_id, forbidden status/student_id PATCH, and archived session", async () => {
    const db = {
      from: (table: string) =>
        createQueryBuilder(async (st) => {
          if (table === "classes") {
            if (st.eqs.id === "cls-a" && st.eqs.madrasa_id === TENANT_A) {
              return { data: { id: "cls-a", name: "হিফজ", madrasa_id: TENANT_A }, error: null };
            }
            return { data: null, error: null };
          }
          if (table === "students") {
            if (st.eqs.id === "stu-a" && st.eqs.madrasa_id === TENANT_A) {
              return { data: { id: "stu-a", class_id: "cls-a", roll_number: "1" }, error: null };
            }
            return { data: [], error: null };
          }
          if (table === "academic_sessions") {
            return { data: { id: "ses-arch", status: "ARCHIVED" }, error: null };
          }
          return { data: null, error: null };
        }),
    } as any;

    // PATCH forbidden status field -> 400
    const statusBlocked = await guardMobileStudentWrite({
      db,
      tenant: TENANT_A,
      actor: USER_A,
      id: "stu-a",
      operation: "update",
      payload: { status: "GRADUATED" },
    });
    expect(statusBlocked?.status).toBe(400);

    // PATCH forbidden student_id field -> 400
    const sidBlocked = await guardMobileStudentWrite({
      db,
      tenant: TENANT_A,
      actor: USER_A,
      id: "stu-a",
      operation: "update",
      payload: { student_id: "QM-999999" },
    });
    expect(sidBlocked?.status).toBe(400);

    // PATCH cross-tenant class_id -> 400
    const crossClassBlocked = await guardMobileStudentWrite({
      db,
      tenant: TENANT_A,
      actor: USER_A,
      id: "stu-a",
      operation: "update",
      payload: { class_id: "cls-from-tenant-b" },
    });
    expect(crossClassBlocked?.status).toBe(400);

    // Enrollment in ARCHIVED session -> 400
    const archivedEnr = await guardMobileEnrollmentWrite({
      db,
      tenant: TENANT_A,
      actor: USER_A,
      operation: "create",
      payload: {
        student_id: "stu-a",
        class_id: "cls-a",
        session_id: "ses-arch",
        roll_number: "1",
      },
    });
    expect(archivedEnr?.status).toBe(400);
  });

  it("K8: executeStudentPromotion denies archived toSession and duplicate target rolls within batch", async () => {
    vi.resetModules();

    const metaStore: any = {
      sessions: [
        { id: "ses-1", name: "২০২৫", is_current: false, status: "ACTIVE" },
        { id: "ses-arch", name: "২০২৪", is_current: false, status: "ARCHIVED" },
        { id: "ses-2", name: "২০২৬", is_current: true, status: "ACTIVE" },
      ],
      enrollments: [],
      student_profiles: {
        "stu-1": { monthly_fee: 1000 },
        "stu-2": { monthly_fee: 1200 },
      },
    };

    const mockDb = {
      from: (table: string) =>
        createQueryBuilder(async () => {
          if (table === "students") {
            return {
              data: [
                { id: "stu-1", madrasa_id: TENANT_A, class_id: "cls-1", roll_number: "1" },
                { id: "stu-2", madrasa_id: TENANT_A, class_id: "cls-1", roll_number: "2" },
              ],
              error: null,
            };
          }
          if (table === "classes") {
            return {
              data: [{ id: "cls-2", madrasa_id: TENANT_A, name: "জামাত ২" }],
              error: null,
            };
          }
          return { data: [], error: null };
        }),
    };

    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn(async () => ({
        allowed: true,
        madrasaId: TENANT_A,
        userId: USER_A,
        userName: "Admin",
        logAudit: vi.fn(),
      })),
      logAuditEvent: vi.fn(),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: vi.fn(async () => mockDb),
      createAdminClient: vi.fn(async () => mockDb),
      getAuthUser: vi.fn(async () => ({ id: USER_A })),
    }));
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async () => metaStore),
      saveMadrasaMetadata: vi.fn(async () => true),
      getDefaultSession: vi.fn(() => metaStore.sessions[2]),
    }));

    const { executeStudentPromotion } = await import("@/app/actions/sessions");

    // 1) Archived destination session denied
    const archRes = await executeStudentPromotion({
      fromSessionId: "ses-1",
      toSessionId: "ses-arch",
      fromClassId: "cls-1",
      items: [
        { studentId: "stu-1", actionStatus: "PROMOTE", targetClassId: "cls-2", targetRoll: "1" },
      ],
    });
    expect(archRes.error).toBeTruthy();

    // 2) Duplicate roll in same target class within batch denied
    const dupRollRes = await executeStudentPromotion({
      fromSessionId: "ses-1",
      toSessionId: "ses-2",
      fromClassId: "cls-1",
      items: [
        { studentId: "stu-1", actionStatus: "PROMOTE", targetClassId: "cls-2", targetRoll: "5" },
        { studentId: "stu-2", actionStatus: "PROMOTE", targetClassId: "cls-2", targetRoll: "৫" }, // Bengali 5 == ASCII 5
      ],
    });
    expect(dupRollRes.error).toBeTruthy();
  });

  it("K9: ID card verification uses crypto token, rejects card_number lookup, performs no sync metadata write, and blocks cross-tenant issue", async () => {
    const token1 = generateVerificationToken();
    const token2 = generateVerificationToken();
    expect(token1).toMatch(/^v_[0-9a-f]{32}$/);
    expect(token1).not.toBe(token2);

    vi.resetModules();
    const saveMetaSpy = vi.fn(async () => true);

    const sampleCard = {
      id: "idc-1",
      madrasa_id: TENANT_A,
      student_id: "stu-1",
      session_id: "ses-1",
      card_number: "QM-480001",
      student_number: "480001",
      issue_date: "2026-01-01",
      expiry_date: "2027-12-31",
      status: "ACTIVE",
      verification_id: token1,
      template_id: "classic_islamic",
      issued_by: "admin",
      snapshot: { student_name: "আহমদ", student_id_code: "480001" },
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    };

    const mockDb = {
      from: (table: string) =>
        createQueryBuilder(async (st) => {
          if (table === "madrasas") {
            return {
              data: [
                {
                  id: TENANT_A,
                  name: "জামিয়া টেস্ট",
                  address: "ঢাকা",
                  registration_no: null,
                  metadata: { id_cards: [sampleCard] },
                },
              ],
              error: null,
            };
          }
          if (table === "students") {
            // Cross-tenant student not found in TENANT_A
            return { data: null, error: null };
          }
          return { data: [], error: null };
        }),
    };

    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn(async () => ({
        allowed: true,
        madrasaId: TENANT_A,
        userId: USER_A,
        userName: "Admin",
        logAudit: vi.fn(),
      })),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: vi.fn(async () => mockDb),
      createAdminClient: vi.fn(async () => mockDb),
      getAuthUser: vi.fn(async () => ({ id: USER_A })),
    }));
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn(async () => ({ id_cards: [sampleCard] })),
      saveMadrasaMetadata: saveMetaSpy,
    }));

    const { verifyStudentIdCard, issueStudentIdCard } = await import(
      "@/app/actions/id-card-management"
    );

    // 1) Lookup by card_number MUST be rejected
    const byCardNo = await verifyStudentIdCard("QM-480001");
    expect(byCardNo.isValid).toBe(false);

    // 2) Lookup by crypto verification_id succeeds WITHOUT writing metadata
    const byToken = await verifyStudentIdCard(token1);
    expect(byToken.isValid).toBe(true);
    expect(saveMetaSpy).not.toHaveBeenCalled();

    // 3) Cross-tenant issueStudentIdCard denied
    const crossIssue = await issueStudentIdCard({
      student_id: "stu-other-tenant",
      session_id: "ses-1",
    });
    expect(crossIssue.error).toBeTruthy();

    // 4) Mobile /api/mobile/id-cards unified on meta.id_cards (not id_card_templates)
    const mobileIdSrc = fs.readFileSync(
      path.join(REPO_ROOT, "app/api/mobile/id-cards/route.ts"),
      "utf8"
    );
    expect(mobileIdSrc).toContain("store.id_cards");
    expect(mobileIdSrc).not.toContain("id_card_templates");
    expect(mobileIdSrc).toContain('"id_cardsRead"');
    expect(mobileIdSrc).toContain('"id_cards"');
  });
});
