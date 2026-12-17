import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ============================================================================
// Unified test harness for FOLLOWUP145+146 guard / invariant / store-honesty
// ============================================================================
type HarnessState = {
  madrasaId: string;
  userId: string;
  role: string;
  roles: string[];
  email: string;
  metadataByTenant: Record<string, Record<string, any>>;
  saveMetadataCalls: number;
  saveMetadataShouldFail: boolean;
  structuredSettings: Record<string, any>;
  tables: Record<string, Array<Record<string, any>>>;
  fundChoices: Array<{ id: string; name: string; code?: string; category?: string }>;
  postingFundCalls: Array<Record<string, any>>;
  voucherStatusCalls: Array<Record<string, any>>;
  glPostCalls: Array<Record<string, any>>;
  glReverseCalls: Array<Record<string, any>>;
  failGlOnCall?: number | null;
  donationRpcCalls: Array<Record<string, any>>;
  failDonationRpc?: string | null;
  audits: Array<Record<string, any>>;
};

const h: { current: HarnessState } = {
  current: makeFreshState(),
};

function makeFreshState(): HarnessState {
  return {
    madrasaId: "madrasa-145",
    userId: "user-admin-1",
    role: "admin",
    roles: ["admin"],
    email: "admin@test.local",
    metadataByTenant: { "madrasa-145": {} },
    saveMetadataCalls: 0,
    saveMetadataShouldFail: false,
    structuredSettings: {},
    tables: {
      users: [
        {
          id: "user-admin-1",
          madrasa_id: "madrasa-145",
          role: "admin",
          full_name: "Test Admin",
          email: "admin@test.local",
          status: "active",
        },
      ],
      students: [],
      classes: [],
      books: [],
      book_issues: [],
      exams: [],
      exam_subjects: [],
      exam_results: [],
      exam_routines: [],
      expenses: [],
      donations: [],
      gl_accounts: [],
      gl_journal_entries: [],
      gl_journal_lines: [],
      madrasas: [{ id: "madrasa-145", name: "টেস্ট মাদরাসা", metadata: {} }],
    },
    fundChoices: [
      { id: "fund-general", name: "সাধারণ ফান্ড", code: "GEN", category: "General" },
      { id: "fund-lillah", name: "লিল্লাহ বোর্ডিং ফান্ড", code: "LIL", category: "Lillah" },
      { id: "fund-zakat", name: "যাকাত ফান্ড", code: "ZKT", category: "Zakat" },
    ],
    postingFundCalls: [],
    voucherStatusCalls: [],
    glPostCalls: [],
    glReverseCalls: [],
    failGlOnCall: null,
    donationRpcCalls: [],
    failDonationRpc: null,
    audits: [],
  };
}

function createFakeDb() {
  let seq = 1;

  function queryTable(table: string) {
    const filters: Array<(row: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;
    let pendingDelete = false;
    let limitCount: number | null = null;
    let orderCol: string | null = null;
    let orderAsc = true;
    let headOnly = false;
    let wantCount = false;

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      const st = h.current;
      if (!st.tables[table]) st.tables[table] = [];
      const rows = st.tables[table];

      if (pendingInsert) {
        const items = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        const inserted: Array<Record<string, any>> = [];
        for (const item of items) {
          const row = {
            id: item.id || `${table}-${seq++}`,
            created_at: new Date().toISOString(),
            ...item,
          };
          rows.push(row);
          inserted.push(row);
        }
        return mode === "single" || mode === "maybeSingle"
          ? { data: inserted[0] ?? null, error: null }
          : { data: inserted, error: null };
      }

      let matched = rows.filter((r) => filters.every((fn) => fn(r)));

      if (pendingUpdate) {
        const updated: Array<Record<string, any>> = [];
        for (const row of matched) {
          Object.assign(row, pendingUpdate);
          updated.push({ ...row });
        }
        if (mode === "single") {
          return updated.length > 0
            ? { data: updated[0], error: null }
            : { data: null, error: { code: "PGRST116", message: "0 rows" } };
        }
        if (mode === "maybeSingle") {
          return { data: updated[0] ?? null, error: null };
        }
        return { data: updated, error: null };
      }

      if (pendingDelete) {
        const toDelete = new Set(matched);
        st.tables[table] = rows.filter((r) => !toDelete.has(r));
        if (mode === "single") {
          return matched.length > 0
            ? { data: matched[0], error: null }
            : { data: null, error: { code: "PGRST116", message: "0 rows" } };
        }
        if (mode === "maybeSingle") {
          return { data: matched[0] ?? null, error: null };
        }
        return { data: matched, error: null };
      }

      if (orderCol) {
        const col = orderCol;
        matched = [...matched].sort((a, b) => {
          const av = String(a[col] ?? "");
          const bv = String(b[col] ?? "");
          return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }

      const sliced = limitCount !== null ? matched.slice(0, limitCount) : matched;
      if (headOnly && wantCount) {
        return { data: null, count: matched.length, error: null };
      }
      if (mode === "single") {
        return sliced[0]
          ? { data: sliced[0], error: null }
          : { data: null, error: { code: "PGRST116", message: "No rows" } };
      }
      if (mode === "maybeSingle") {
        return { data: sliced[0] ?? null, error: null };
      }
      return { data: sliced, count: wantCount ? matched.length : undefined, error: null };
    };

    const builder: any = {
      select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
        if (opts?.count) wantCount = true;
        if (opts?.head) headOnly = true;
        return builder;
      },
      insert: (payload: any) => {
        pendingInsert = payload;
        return builder;
      },
      update: (payload: any) => {
        pendingUpdate = payload;
        return builder;
      },
      delete: () => {
        pendingDelete = true;
        return builder;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      neq: (col: string, val: any) => {
        filters.push((r) => r[col] !== val);
        return builder;
      },
      in: (col: string, vals: any[]) => {
        filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      gt: (col: string, val: any) => {
        filters.push((r) => Number(r[col]) > Number(val));
        return builder;
      },
      gte: (col: string, val: any) => {
        filters.push((r) => Number(r[col]) >= Number(val));
        return builder;
      },
      is: (col: string, val: any) => {
        filters.push((r) => (val === null ? r[col] == null : r[col] === val));
        return builder;
      },
      ilike: (col: string, pattern: string) => {
        const needle = String(pattern).replace(/%/g, "").toLowerCase();
        filters.push((r) => String(r[col] ?? "").toLowerCase().includes(needle));
        return builder;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      limit: (n: number) => {
        limitCount = n;
        return builder;
      },
      single: () => run("single"),
      maybeSingle: () => run("maybeSingle"),
      then: (resolve: any, reject: any) => run("many").then(resolve, reject),
    };

    return builder;
  }

  return {
    from: (table: string) => queryTable(table),
    rpc: async (name: string, args: Record<string, any>) => {
      if (name === "finance_receive_donation") {
        h.current.donationRpcCalls.push({ name, args });
        if (h.current.failDonationRpc) {
          return { data: null, error: { message: h.current.failDonationRpc } };
        }
        const receiptId = `don-${seq++}`;
        const receipt = args.p_receipt || {};
        const row = {
          id: receiptId,
          madrasa_id: args.t || h.current.madrasaId,
          amount: receipt.amount,
          fund_id: receipt.fund_id,
          fund_name: receipt.fund_name,
          receipt_no: receipt.receipt_no,
          notes: receipt.notes,
          status: "COMPLETED",
        };
        h.current.tables.donations.push(row);
        return { data: { receipt: { id: receiptId, receipt_no: receipt.receipt_no } }, error: null };
      }
      return { data: null, error: { code: "42883", message: "function does not exist" } };
    },
  };
}

// --- Mocks ---
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async (payload: any) => {
    h.current.audits.push(payload);
  }),
}));

vi.mock("@/lib/action-authorization", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/action-authorization")>();
  return {
    ...actual,
    writeGuard: vi.fn(async (moduleKey: keyof typeof actual.MODULE_POLICIES) => {
      const policy = actual.MODULE_POLICIES[moduleKey];
      const userRoles = h.current.roles.length ? h.current.roles : [h.current.role];
      const denied = policy?.denyRoles?.some((r) => userRoles.includes(r));
      const allowedRole =
        !policy?.roles ||
        policy.roles.length === 0 ||
        policy.roles.some((r) => userRoles.includes(r));
      if (denied || !allowedRole) {
        const error = `এই মডিউলে (${String(moduleKey)}) অনুমতি নেই।`;
        return {
          allowed: false as const,
          error,
          fallback: { error },
        };
      }
      return {
        allowed: true as const,
        userId: h.current.userId,
        madrasaId: h.current.madrasaId,
        role: h.current.role,
        roles: userRoles,
        email: h.current.email,
        actorEmail: h.current.email,
        actorName: "Test Actor",
        logAudit: vi.fn(async (p: any) => {
          h.current.audits.push({ module: moduleKey, ...p });
        }),
      };
    }),
  };
});

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async (madrasaId: string) => {
    const raw = h.current.metadataByTenant[madrasaId] || {};
    return JSON.parse(JSON.stringify(raw));
  }),
  getMadrasaMetadataUncached: vi.fn(async (madrasaId: string) => {
    const raw = h.current.metadataByTenant[madrasaId] || {};
    return JSON.parse(JSON.stringify(raw));
  }),
  saveMadrasaMetadata: vi.fn(async (madrasaId: string, nextMeta: Record<string, any>) => {
    h.current.saveMetadataCalls += 1;
    if (h.current.saveMetadataShouldFail) return false;
    h.current.metadataByTenant[madrasaId] = JSON.parse(JSON.stringify(nextMeta));
    return true;
  }),
  hydrateStudentWithMetadata: vi.fn((s: any) => s),
}));

vi.mock("@/lib/madrasa-store", () => ({
  readJsonStore: vi.fn(async (madrasaId: string) => {
    const raw = h.current.metadataByTenant[madrasaId] || {};
    return JSON.parse(JSON.stringify(raw));
  }),
  writeJsonStore: vi.fn(async (madrasaId: string, _kind: string, nextMeta: Record<string, any>) => {
    h.current.saveMetadataCalls += 1;
    if (h.current.saveMetadataShouldFail) {
      return false;
    }
    h.current.metadataByTenant[madrasaId] = JSON.parse(JSON.stringify(nextMeta));
    return true;
  }),
}));

vi.mock("@/lib/tenant-json-patch", () => ({
  patchTenantJson: vi.fn(
    async (
      madrasaId: string,
      plan: (meta: Record<string, any>) => { patch?: Record<string, unknown>; result: any }
    ) => {
      const cur = JSON.parse(JSON.stringify(h.current.metadataByTenant[madrasaId] || {}));
      const { patch, result } = plan(cur);
      if (!patch || !Object.keys(patch).length) return result;
      if (h.current.saveMetadataShouldFail) {
        throw new Error("তথ্য সংরক্ষণ করা যায়নি।");
      }
      h.current.metadataByTenant[madrasaId] = JSON.parse(
        JSON.stringify({ ...cur, ...patch })
      );
      return result;
    }
  ),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => createFakeDb()),
  createAdminClient: vi.fn(async () => createFakeDb()),
  getAuthUser: vi.fn(async () => ({ id: h.current.userId, email: h.current.email })),
  getWebAppSession: vi.fn(async () => ({
    userId: h.current.userId,
    madrasaId: h.current.madrasaId,
    role: h.current.role,
    roles: h.current.roles,
    email: h.current.email,
  })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(async () => createFakeDb()),
}));

vi.mock("@/lib/supabase/stateless", () => ({
  createStatelessSupabaseClient: vi.fn(() => ({
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: { id: h.current.userId, email: h.current.email } },
        error: null,
      })),
    },
  })),
}));

vi.mock("@/lib/current-app-session", () => ({
  authUnavailable: () => false,
  SessionUnavailableError: class SessionUnavailableError extends Error {},
  currentAppSession: vi.fn(async () => ({
    user_id: h.current.userId,
    madrasa_id: h.current.madrasaId,
  })),
}));

vi.mock("@/lib/permissions-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/permissions-server")>();
  return {
    ...actual,
    assertActiveAccount: vi.fn(async () => ({
      allowed: true,
      context: {
        role: h.current.role,
        roles: h.current.roles,
        summary: { effectivePermissions: ["*"] },
      },
    })),
  };
});

vi.mock("@/lib/platform-admin-server", () => ({
  checkMadrasaPlatformAccess: vi.fn(async () => ({ allowed: true })),
}));

vi.mock("@/lib/lock-guards", () => ({
  assertExamUnlocked: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/app/actions/students", () => ({
  getStudents: vi.fn(async () => h.current.tables.students),
  getAuthUser: vi.fn(async () => ({ id: h.current.userId, email: h.current.email })),
  getAuthMadrasaId: vi.fn(async () => h.current.madrasaId),
}));

vi.mock("@/app/actions/zakat", () => ({
  getFundChoices: vi.fn(async () => h.current.fundChoices),
}));

vi.mock("@/lib/getMadrasaInfo", () => ({
  getMadrasaInfo: vi.fn(async () => ({ id: h.current.madrasaId, name: "টেস্ট মাদরাসা" })),
  toPublicMadrasaInfo: vi.fn((m: any) => m),
}));

vi.mock("@/lib/madrasa-prefix-server", () => ({
  getMadrasaPrefixById: vi.fn(async () => "TST"),
}));

vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: vi.fn(async (madrasaId: string, ns: string, key: string) => {
    const val = h.current.structuredSettings[`${madrasaId}:${ns}:${key}`];
    return val !== undefined
      ? { found: true, value: val, source: "table" as const }
      : { found: false, value: null, source: "fallback" as const };
  }),
  saveStructuredMadrasaSetting: vi.fn(async (madrasaId: string, ns: string, key: string, value: any) => {
    if (h.current.saveMetadataShouldFail) return { ok: false, error: "save failed" };
    h.current.structuredSettings[`${madrasaId}:${ns}:${key}`] = value;
    return { ok: true };
  }),
  getStructuredExamGradingConfig: vi.fn(async () => null),
  saveStructuredExamGradingConfig: vi.fn(async () => ({ ok: true })),
  getStructuredExamSetting: vi.fn(async () => null),
  saveStructuredExamSetting: vi.fn(async () => ({ ok: true })),
  getExamSettingsBundle: vi.fn(async () => ({})),
}));

vi.mock("@/lib/finance/funds", () => ({
  postingFund: vi.fn(async (_madrasaId: string, fundId?: string | null) => {
    h.current.postingFundCalls.push({ fundId });
    const found = h.current.fundChoices.find((f) => f.id === fundId);
    if (!found) {
      throw new Error("নির্বাচিত ফান্ডটি সক্রিয় নয় বা খুঁজে পাওয়া যায়নি।");
    }
    return {
      id: found.id,
      name: found.name,
      code: found.code || "GEN",
      category: (found.category || "General") as any,
    };
  }),
  postingError: vi.fn((err: any) => String(err?.message || err || "Fund error")),
}));

vi.mock("@/lib/finance/voucher-status", () => ({
  changeVoucherStatus: vi.fn(async (...args: any[]) => {
    h.current.voucherStatusCalls.push({ args });
    return { ok: true };
  }),
}));

vi.mock("@/lib/finance/double-entry-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/finance/double-entry-server")>();
  const postHelper = async (args: any) => {
    h.current.glPostCalls.push(args);
    if (
      h.current.failGlOnCall !== null &&
      h.current.failGlOnCall !== undefined &&
      h.current.glPostCalls.length === h.current.failGlOnCall
    ) {
      return { ok: false, error: "Simulated GL failure" };
    }
    return { ok: true, entryId: `gl-${h.current.glPostCalls.length}` };
  };
  return {
    ...actual,
    postGlForLibraryFine: vi.fn(postHelper),
    postGlForShopSale: vi.fn(postHelper),
    reverseGlForSource: vi.fn(async (args: any) => {
      h.current.glReverseCalls.push(args);
      return { ok: true };
    }),
  };
});

vi.mock("@/lib/portal/identity", () => ({
  webIdentity: vi.fn(async () => ({
    userId: h.current.userId,
    madrasaId: h.current.madrasaId,
    role: h.current.role,
    roles: h.current.roles,
  })),
  hasRole: vi.fn((id: any, roles: string[]) => {
    const userRoles = id?.roles || [id?.role];
    return userRoles.some((r: string) => roles.includes(r));
  }),
  webTeacher: vi.fn(async () => null),
  teacherStudents: vi.fn(async () => []),
  teacherScope: vi.fn(async () => null),
}));

// --- Imports under test ---
import { MODULE_POLICIES } from "@/lib/action-authorization";
import {
  getTransportOverview,
  saveTransportVehicle,
  deleteTransportVehicle,
  assignStudentToVehicle,
  removeStudentFromVehicle,
} from "@/app/actions/transport";
import { issueLibraryBookAtomic, collectLibraryFine } from "@/app/actions/library";
import { PATCH as mobileBookPatch } from "@/app/api/mobile/library/books/[id]/route";
import { PATCH as mobileIssuePatch } from "@/app/api/mobile/library/issues/[id]/route";
import { guardMobileExam, guardMobileResult } from "@/lib/mobile-exam-guard";
import { createExam, updateExamDetails, deleteExam, saveExamSubjects } from "@/app/actions/exams";
import { saveExamRoutine, deleteExamRoutine } from "@/app/actions/exam-routines";
import {
  registerStudentsForBoardExamAction,
  saveBoardRegistrationNamesAction,
  deleteBoardCentreAction,
  updateBoardRegistrationStatusAction,
} from "@/app/actions/board-exam";
import {
  computeDashboardExamPassRates,
  computeStudentExamSummary,
} from "@/lib/exam-grading";
import {
  isRestrictedFund,
  isFeeTypeRestrictedFundBlocked,
} from "@/lib/fund-utils";
import { resolveShopSaleFund } from "@/lib/shop-pos";
import {
  saveShopPosSettings,
  recordShopSale,
} from "@/app/actions/shop-pos";
import {
  getInventoryData,
  deleteAssetItem,
  returnAssetAllocation,
  recordMaintenance,
} from "@/app/actions/inventory";
import { generateNextAssetCode } from "@/lib/inventory";
import {
  GET as mobileInventoryGet,
  POST as mobileInventoryPost,
} from "@/app/api/mobile/inventory/route";
import {
  DELETE as mobileInventoryDelete,
} from "@/app/api/mobile/inventory/[id]/route";

describe("FOLLOWUP145+146 — Guards, Invariants, and Store Honesty", () => {
  beforeEach(() => {
    h.current = makeFreshState();
    vi.clearAllMocks();
  });

  // 1. Portal transport read & write denied
  it("1. denies portal roles (student/parent) on transport reads and writes", async () => {
    h.current.role = "student";
    h.current.roles = ["student"];

    const overview = await getTransportOverview();
    expect(overview.error).toBeTruthy();
    expect(overview.vehicles).toEqual([]);

    const saveRes = await saveTransportVehicle({
      vehicleNo: "BUS-1",
      driverName: "Karim",
      driverPhone: "01711000000",
      routeName: "Route A",
      stops: ["Stop 1"],
      capacity: 10,
      defaultMonthlyFee: 500,
    });
    expect(saveRes.success).toBe(false);
    expect(saveRes.error).toBeTruthy();
    expect(h.current.saveMetadataCalls).toBe(0);
  });

  // 2. Capacity & inactive vehicle assign denied
  it("2. blocks assigning students to an inactive vehicle or beyond vehicle capacity", async () => {
    h.current.tables.students = [
      { id: "stu-1", madrasa_id: "madrasa-145", first_name: "আহমদ", last_name: "হোসাইন" },
      { id: "stu-2", madrasa_id: "madrasa-145", first_name: "উমর", last_name: "ফারুক" },
    ];
    h.current.metadataByTenant["madrasa-145"] = {
      transport_vehicles: [
        {
          id: "veh-inactive",
          vehicleNo: "V-OFF",
          driverName: "D1",
          driverPhone: "01700000001",
          routeName: "R1",
          stops: ["Gate"],
          capacity: 5,
          defaultMonthlyFee: 600,
          isActive: false,
        },
        {
          id: "veh-full",
          vehicleNo: "V-FULL",
          driverName: "D2",
          driverPhone: "01700000002",
          routeName: "R2",
          stops: ["Gate"],
          capacity: 1,
          defaultMonthlyFee: 600,
          isActive: true,
        },
      ],
      transport_assignments: [
        {
          studentId: "stu-1",
          studentName: "আহমদ হোসাইন",
          className: "মিশকাত",
          vehicleId: "veh-full",
          vehicleNo: "V-FULL",
          routeName: "R2",
          pickupStop: "Gate",
          monthlyFee: 600,
          assignedAt: new Date().toISOString(),
        },
      ],
    };

    const inactiveRes = await assignStudentToVehicle({
      studentId: "stu-2",
      studentName: "উমর ফারুক",
      className: "মিশকাত",
      vehicleId: "veh-inactive",
      pickupStop: "Gate",
    });
    expect(inactiveRes.success).toBe(false);
    expect(inactiveRes.error).toContain("নিষ্ক্রিয়");

    const fullRes = await assignStudentToVehicle({
      studentId: "stu-2",
      studentName: "উমর ফারুক",
      className: "মিশকাত",
      vehicleId: "veh-full",
      pickupStop: "Gate",
    });
    expect(fullRes.success).toBe(false);
    expect(fullRes.error).toContain("পূর্ণ");
  });

  // 3. Vehicle delete zeroes student transport_fee
  it("3. zeroes assigned students' transport_fee and recalculates total_monthly_fee when a vehicle is deleted", async () => {
    h.current.metadataByTenant["madrasa-145"] = {
      transport_vehicles: [
        {
          id: "veh-del",
          vehicleNo: "V-DEL",
          driverName: "Driver",
          driverPhone: "01700000003",
          routeName: "North",
          stops: ["Bazar"],
          capacity: 10,
          defaultMonthlyFee: 700,
          isActive: true,
        },
      ],
      transport_assignments: [
        {
          studentId: "stu-9",
          studentName: "হাসান",
          className: "হিফজ",
          vehicleId: "veh-del",
          vehicleNo: "V-DEL",
          routeName: "North",
          pickupStop: "Bazar",
          monthlyFee: 700,
          assignedAt: new Date().toISOString(),
        },
      ],
      student_profiles: {
        "stu-9": {
          monthly_fee: 1000,
          khoraki_fee: 500,
          transport_fee: 700,
          total_monthly_fee: 2200,
        },
      },
    };

    const delRes = await deleteTransportVehicle("veh-del");
    expect(delRes.success).toBe(true);
    const meta = h.current.metadataByTenant["madrasa-145"];
    expect(meta.transport_vehicles).toHaveLength(0);
    expect(meta.transport_assignments).toHaveLength(0);
    expect(meta.student_profiles["stu-9"].transport_fee).toBe(0);
    expect(meta.student_profiles["stu-9"].total_monthly_fee).toBe(1500);
  });

  // 4. Mobile library PATCH available_copies / fine_* denied
  it("4. blocks mobile library PATCH attempts to overwrite available_copies or fine/status fields", async () => {
    h.current.tables.books = [
      {
        id: "book-1",
        madrasa_id: "madrasa-145",
        title: "বুখারী শরীফ",
        total_copies: 5,
        available_copies: 3,
      },
    ];
    h.current.tables.book_issues = [
      {
        id: "issue-1",
        madrasa_id: "madrasa-145",
        book_id: "book-1",
        student_id: "stu-1",
        status: "Issued",
        fine_amount: 50,
        fine_status: "DUE",
      },
    ];

    const bookReq = new NextRequest("http://localhost/api/mobile/library/books/book-1", {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer test-token",
      },
      body: JSON.stringify({ available_copies: 99 }),
    });
    const bookRes = await mobileBookPatch(bookReq, {
      params: Promise.resolve({ id: "book-1" }),
    });
    expect(bookRes.status).toBe(400);

    const issueReq = new NextRequest("http://localhost/api/mobile/library/issues/issue-1", {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer test-token",
      },
      body: JSON.stringify({ fine_status: "PAID", fine_amount: 0 }),
    });
    const issueRes = await mobileIssuePatch(issueReq, {
      params: Promise.resolve({ id: "issue-1" }),
    });
    expect(issueRes.status).toBe(400);
  });

  // 5. Concurrent issueBook stock never goes negative
  it("5. prevents concurrent issueBook calls from driving available_copies below zero", async () => {
    h.current.tables.books = [
      {
        id: "book-last-copy",
        madrasa_id: "madrasa-145",
        title: "মুসলিম শরীফ",
        total_copies: 1,
        available_copies: 1,
      },
    ];
    h.current.tables.students = [
      { id: "stu-a", madrasa_id: "madrasa-145", first_name: "A" },
      { id: "stu-b", madrasa_id: "madrasa-145", first_name: "B" },
    ];

    const db = createFakeDb();
    const [r1, r2] = await Promise.all([
      issueLibraryBookAtomic({
        db,
        madrasaId: "madrasa-145",
        bookId: "book-last-copy",
        studentId: "stu-a",
        actorId: "user-admin-1",
      }),
      issueLibraryBookAtomic({
        db,
        madrasaId: "madrasa-145",
        bookId: "book-last-copy",
        studentId: "stu-b",
        actorId: "user-admin-1",
      }),
    ]);

    const successes = [r1, r2].filter((r) => !r.error);
    const failures = [r1, r2].filter((r) => !!r.error);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(h.current.tables.books[0].available_copies).toBe(0);
    expect(h.current.tables.book_issues).toHaveLength(1);
  });

  // 6. Fine collect retry posts fund once and completes pending GL
  it("6. fine collect retry completes pending GL without posting a duplicate fund donation", async () => {
    h.current.tables.books = [
      { id: "book-f", madrasa_id: "madrasa-145", title: "মিশকাত", total_copies: 2, available_copies: 2 },
    ];
    h.current.tables.book_issues = [
      {
        id: "issue-fine-1",
        madrasa_id: "madrasa-145",
        book_id: "book-f",
        student_id: "stu-1",
        status: "Returned",
        fine_amount: 120,
        fine_status: "DUE",
      },
    ];
    // Fail GL on the first attempt so fund succeeds and fine_status stays PAID with pending GL
    h.current.failGlOnCall = 1;
    const first = await collectLibraryFine("issue-fine-1", "Cash");
    expect((first as any).error).toBeTruthy();
    expect(h.current.donationRpcCalls).toHaveLength(1);
    expect(h.current.glPostCalls).toHaveLength(1);

    // Retry: GL succeeds now; fund donation must NOT be posted a second time
    h.current.failGlOnCall = null;
    const second = await collectLibraryFine("issue-fine-1", "Cash");
    expect((second as any).success).toBe(true);
    expect(h.current.donationRpcCalls).toHaveLength(1);
    expect(h.current.glPostCalls).toHaveLength(2);
  });

  // 7. Mobile marks range & exam publish/status bypass denied
  it("7. rejects out-of-range marks and exam publish/status bypass in mobile exam guards", async () => {
    const db = createFakeDb();
    h.current.tables.exams = [
      { id: "exam-1", madrasa_id: "madrasa-145", name: "বার্ষিক", class_id: "cls-1", status: "DRAFT" },
    ];
    h.current.tables.students = [
      { id: "stu-1", madrasa_id: "madrasa-145", class_id: "cls-1" },
    ];
    h.current.tables.exam_subjects = [
      { id: "sub-1", madrasa_id: "madrasa-145", exam_id: "exam-1", subject_name: "ফিকহ", total_marks: 100 },
    ];

    // Publish/status bypass on exam PATCH/POST (rejected with 403 Forbidden)
    const bypassStatus = await guardMobileExam({
      db: db as any,
      tenant: "madrasa-145",
      actor: "user-admin-1",
      id: "exam-1",
      operation: "update",
      payload: { status: "PUBLISHED", is_published: true },
    });
    expect(bypassStatus?.status).toBe(403);

    // Negative marks
    const negRes = await guardMobileResult({
      db: db as any,
      tenant: "madrasa-145",
      actor: "user-admin-1",
      operation: "create",
      payload: {
        exam_id: "exam-1",
        student_id: "stu-1",
        subject_name: "ফিকহ",
        marks_obtained: -5,
        total_marks: 100,
      },
    });
    expect(negRes?.status).toBe(400);

    // Marks exceeding total_marks
    const overRes = await guardMobileResult({
      db: db as any,
      tenant: "madrasa-145",
      actor: "user-admin-1",
      operation: "create",
      payload: {
        exam_id: "exam-1",
        student_id: "stu-1",
        subject_name: "ফিকহ",
        marks_obtained: 105,
        total_marks: 100,
      },
    });
    expect(overRes?.status).toBe(400);
  });

  // 8. Teacher and office_staff exam-admin denied
  it("8. denies teacher and office_staff on examsAdmin policy and exam/routine/board admin writes", async () => {
    expect(MODULE_POLICIES.examsAdmin.denyRoles).toContain("teacher");
    expect(MODULE_POLICIES.examsAdmin.denyRoles).toContain("office_staff");

    for (const blockedRole of ["teacher", "office_staff"]) {
      h.current.role = blockedRole;
      h.current.roles = [blockedRole];

      const fd = new FormData();
      fd.set("name", "পরীক্ষা ১");
      const examRes = await createExam(null, fd);
      expect((examRes as any).error).toBeTruthy();

      const subjRes = await saveExamSubjects("exam-1", "cls-1", [
        { subject_name: "কুরআন", total_marks: 100 },
      ]);
      expect(subjRes.error).toBeTruthy();

      const routineRes = await saveExamRoutine({
        exam_id: "exam-1",
        class_id: "cls-1",
        subject_name: "কুরআন",
        exam_date: "2026-06-01",
        start_time: "09:00",
        end_time: "11:00",
        room_number: "101",
      });
      expect(routineRes.error).toBeTruthy();

      const boardRes = await deleteBoardCentreAction("centre-1");
      expect(boardRes.error).toBeTruthy();
    }
  });

  // 9. Fake-success 0-row errors across modules
  it("9. returns explicit error instead of fake success when deleting/updating non-existent records", async () => {
    const updExam = await updateExamDetails("missing-exam", { title: "X" });
    expect(updExam.error).toBeTruthy();

    const delExam = await deleteExam("missing-exam");
    expect(delExam.error).toBeTruthy();

    const delRoutine = await deleteExamRoutine("missing-routine", "exam-1");
    expect(delRoutine.error).toBeTruthy();

    const delVeh = await deleteTransportVehicle("missing-veh");
    expect(delVeh.success).toBe(false);
    expect(delVeh.error).toBeTruthy();

    const remStu = await removeStudentFromVehicle("missing-stu");
    expect(remStu.success).toBe(false);
    expect(remStu.error).toBeTruthy();

    const delCentre = await deleteBoardCentreAction("missing-centre");
    expect(delCentre.error).toBeTruthy();

    const updRegStatus = await updateBoardRegistrationStatusAction({
      registration_ids: ["missing-reg"],
      status: "submitted",
    });
    expect(updRegStatus.error).toBeTruthy();

    const delAsset = await deleteAssetItem("missing-asset");
    expect(delAsset.error).toBeTruthy();
  });

  // 10. Board duplicate registration dedupe & duplicate roll/reg rejection
  it("10. deduplicates board student registrations and rejects duplicate board_roll_no / board_reg_no", async () => {
    h.current.tables.students = [
      { id: "s1", madrasa_id: "madrasa-145", first_name: "জাইদ", last_name: "আহমদ" },
      { id: "s2", madrasa_id: "madrasa-145", first_name: "বকর", last_name: "আলী" },
    ];
    h.current.metadataByTenant["madrasa-145"] = {
      board_exam: {
        boards: [{ id: "b1", name: "বেফাক", code: "BEFAQ", created_at: "2026-01-01" }],
        marhalas: [{ id: "mar1", board_id: "b1", name: "ফযীলত", created_at: "2026-01-01" }],
        exams: [
          {
            id: "bex1",
            board_id: "b1",
            marhala_id: "mar1",
            title: "বেফাক ১৪৪৭",
            exam_year: "2026",
            status: "open",
            created_at: "2026-01-01",
          },
        ],
        centres: [],
        markaz_configs: [],
        registrations: [],
        payments: [],
      },
    };

    const regRes = await registerStudentsForBoardExamAction({
      exam_id: "bex1",
      marhala_id: "mar1",
      student_ids: ["s1", "s1", "s2"],
      examinee_type: "REGULAR",
    });
    expect(regRes.success).toBe(true);
    expect(regRes.addedCount).toBe(2);

    const regs = h.current.metadataByTenant["madrasa-145"].board_exam.registrations;
    expect(regs).toHaveLength(2);

    const baseNames = {
      student_name_en: "Student",
      student_name_ar: "",
      father_name_bn: "পিতা",
      father_name_en: "",
      father_name_ar: "",
      mother_name_bn: "মাতা",
      mother_name_en: "",
      mother_name_ar: "",
      date_of_birth: "2010-01-01",
      birth_reg_no: "",
      bdris_verified_manually: false,
    };

    // Assign roll 1001 & reg REG-99 to first student
    const okRoll = await saveBoardRegistrationNamesAction({
      ...baseNames,
      registration_id: regs[0].id,
      student_name_bn: "জাইদ আহমদ",
      board_roll_no: "1001",
      board_reg_no: "REG-99",
    });
    expect(okRoll.success).toBe(true);

    // Duplicate roll on second student must be rejected
    const dupRoll = await saveBoardRegistrationNamesAction({
      ...baseNames,
      registration_id: regs[1].id,
      student_name_bn: "বকর আলী",
      board_roll_no: "1001",
    });
    expect(dupRoll.error).toBeTruthy();

    // Duplicate reg no on second student must be rejected
    const dupReg = await saveBoardRegistrationNamesAction({
      ...baseNames,
      registration_id: regs[1].id,
      student_name_bn: "বকর আলী",
      board_reg_no: "REG-99",
    });
    expect(dupReg.error).toBeTruthy();
  });

  // 11. Dashboard pass-rate matches tabulation (per-student, drops invalid rows)
  it("11. computes dashboard exam pass-rate per student matching computeStudentExamSummary and ignores invalid rows", () => {
    const examResults = [
      // Student 1: passes 2 subjects, FAILS 1 subject -> overall FAIL in tabulation!
      { exam_id: "ex-1", student_id: "s1", subject_name: "Sub1", marks_obtained: 80, total_marks: 100 },
      { exam_id: "ex-1", student_id: "s1", subject_name: "Sub2", marks_obtained: 75, total_marks: 100 },
      { exam_id: "ex-1", student_id: "s1", subject_name: "Sub3", marks_obtained: 15, total_marks: 100 },
      // Student 2: passes all 3 subjects -> overall PASS!
      { exam_id: "ex-1", student_id: "s2", subject_name: "Sub1", marks_obtained: 70, total_marks: 100 },
      { exam_id: "ex-1", student_id: "s2", subject_name: "Sub2", marks_obtained: 65, total_marks: 100 },
      { exam_id: "ex-1", student_id: "s2", subject_name: "Sub3", marks_obtained: 60, total_marks: 100 },
      // Corrupted/invalid rows must be dropped, not counted as pass or fail
      { exam_id: "ex-1", student_id: "s3", subject_name: "Sub1", marks_obtained: -10, total_marks: 100 },
      { exam_id: "ex-1", student_id: "s4", subject_name: "Sub1", marks_obtained: 50, total_marks: 0 },
    ];

    const s1Summary = computeStudentExamSummary(
      examResults.filter((r) => r.student_id === "s1")
    );
    const s2Summary = computeStudentExamSummary(
      examResults.filter((r) => r.student_id === "s2")
    );
    expect(s1Summary.isPassed).toBe(false);
    expect(s2Summary.isPassed).toBe(true);

    const rates = computeDashboardExamPassRates(examResults);
    // 1 passed out of 2 valid students = 50% (NOT 5/6 = 83% row-level!)
    expect(rates).toHaveLength(1);
    expect(rates[0].passRate).toBe(50);
    expect(rates[0].evaluatedStudents).toBe(2);
    expect(rates[0].passedStudents).toBe(1);
  });

  // 12. Seed does NOT return after delete / empty read
  it("12. returns empty lists without auto-seeding or writing metadata on empty transport and inventory reads", async () => {
    const transport = await getTransportOverview();
    expect(transport.vehicles).toEqual([]);
    expect(transport.assignments).toEqual([]);

    const inv = await getInventoryData();
    expect(inv.items).toEqual([]);
    expect(inv.allocations).toEqual([]);
    expect(inv.maintenance).toEqual([]);

    expect(h.current.saveMetadataCalls).toBe(0);
  });

  // 13. Restricted fund (including Lillah) rejected in POS, fee-type, and maintenance
  it("13. blocks restricted funds (including Lillah) in POS settings, resolveShopSaleFund, fee-type save, and maintenance", async () => {
    expect(isRestrictedFund({ id: "fund-lillah", name: "লিল্লাহ ফান্ড", code: "LIL", category: "Lillah" })).toBe(true);
    expect(isRestrictedFund({ id: "fund-zakat", name: "যাকাত ফান্ড", code: "ZKT", category: "Zakat" })).toBe(true);
    expect(isRestrictedFund({ id: "fund-general", name: "সাধারণ ফান্ড", code: "GEN", category: "General" })).toBe(false);

    // POS settings rejects Lillah and Zakat
    const posLillah = await saveShopPosSettings({ income_fund_id: "fund-lillah" });
    expect(posLillah.error).toBeTruthy();

    // resolveShopSaleFund rejects restricted or invalid/archived configured fund (no silent fallback)
    await expect(
      resolveShopSaleFund("madrasa-145", "fund-lillah", async (_t, id) => {
        const f = h.current.fundChoices.find((x) => x.id === id);
        if (!f) throw new Error("Fund missing");
        return f as any;
      })
    ).rejects.toThrow();
    await expect(
      resolveShopSaleFund("madrasa-145", "fund-archived-missing", async () => {
        throw new Error("Fund missing");
      })
    ).rejects.toThrow();

    // Fee-type restricted fund check uses server-side existing category/code even if client spoofs category
    expect(
      isFeeTypeRestrictedFundBlocked(
        { category: "BOARDING", code: "HOSTEL", name: "আবাসিক" },
        { category: "ACADEMIC", code: "OTHER", name: "অন্যান্য" },
        { id: "fund-lillah", name: "লিল্লাহ", code: "LIL", category: "Lillah" }
      )
    ).toBe(true);
    expect(
      isFeeTypeRestrictedFundBlocked(
        null,
        { category: "OTHER", code: "CUSTOM", name: "মাসিক খাবার ও পরিবহন" },
        { id: "fund-zakat", name: "যাকাত", code: "ZKT", category: "Zakat" }
      )
    ).toBe(true);

    // Maintenance rejects Lillah/Zakat server-side
    h.current.metadataByTenant["madrasa-145"] = {
      inventory: {
        items: [
          {
            id: "ast-1",
            asset_code: "AST-ELE-001",
            name: "সিলিং ফ্যান",
            category: "ELECTRICAL",
            category_name: "বৈদ্যুতিক ও ফ্যান-লাইট",
            total_qty: 2,
            in_stock_qty: 2,
            allocated_qty: 0,
            damaged_qty: 0,
            purchase_date: "2026-01-01",
            purchase_price_per_unit: 3000,
            total_value: 6000,
            condition: "GOOD",
            created_at: "2026-01-01",
            updated_at: "2026-01-01",
          },
        ],
        allocations: [],
        maintenance: [],
      },
    };
    const maintRes = await recordMaintenance({
      asset_id: "ast-1",
      issue_description: "ক্যাপাসিটর পরিবর্তন",
      work_done: "নতুন ক্যাপাসিটর বসানো হয়েছে",
      cost: 250,
      technician_or_shop: "ইলেকট্রিশিয়ান",
      maintenance_date: "2026-05-01",
      auto_add_to_expense: true,
      fund_id: "fund-lillah",
    });
    expect(maintRes.error).toBeTruthy();
  });

  // 14. Save-failure fake success absent + POS compensation on metadata save failure
  it("14. never returns success when saveMadrasaMetadata fails, and compensates fund + GL in recordShopSale", async () => {
    h.current.metadataByTenant["madrasa-145"] = {
      inventory: {
        shop_products: [
          {
            id: "prod-1",
            name: "খাতা",
            category: "স্টেশনারি",
            unit: "পিস",
            sale_price: 50,
            stock_qty: 10,
            is_active: true,
            created_at: "2026-01-01",
          },
        ],
        shop_sales: [],
      },
    };
    h.current.saveMetadataShouldFail = true;

    const saleRes = await recordShopSale({
      lines: [{ product_id: "prod-1", qty: 2 }],
      paymentMethod: "Cash",
    });
    expect(saleRes.error).toBeTruthy();
    expect(saleRes.success).toBeFalsy();
    // Compensation MUST void the donation voucher and reverse the GL entry
    expect(h.current.voucherStatusCalls.length).toBeGreaterThanOrEqual(1);
    expect(h.current.glReverseCalls.length).toBeGreaterThanOrEqual(1);
  });

  // 15. Partial allocation return keeps ACTIVE with reduced quantity
  it("15. keeps allocation ACTIVE with reduced quantity on partial return", async () => {
    h.current.metadataByTenant["madrasa-145"] = {
      inventory: {
        items: [
          {
            id: "ast-chair",
            asset_code: "AST-FRN-001",
            name: "চেয়ার",
            category: "FURNITURE",
            category_name: "আসবাবপত্র",
            total_qty: 10,
            in_stock_qty: 5,
            allocated_qty: 5,
            damaged_qty: 0,
            purchase_date: "2026-01-01",
            purchase_price_per_unit: 800,
            total_value: 8000,
            condition: "GOOD",
            created_at: "2026-01-01",
            updated_at: "2026-01-01",
          },
        ],
        allocations: [
          {
            id: "alloc-1",
            asset_id: "ast-chair",
            asset_name: "চেয়ার",
            asset_code: "AST-FRN-001",
            quantity: 5,
            location_or_room: "ক্লাসরুম ১",
            assigned_to_person: "উস্তাদ করিম",
            allocation_date: "2026-05-01",
            status: "ACTIVE",
          },
        ],
        maintenance: [],
      },
    };

    const res = await returnAssetAllocation("alloc-1", 2);
    expect(res.success).toBe(true);
    const inv = h.current.metadataByTenant["madrasa-145"].inventory;
    expect(inv.items[0].in_stock_qty).toBe(7);
    expect(inv.items[0].allocated_qty).toBe(3);
    expect(inv.allocations[0].status).toBe("ACTIVE");
    expect(inv.allocations[0].quantity).toBe(3);
  });

  // 16. asset_code uniqueness after deletions
  it("16. generates unique category-scoped asset_code using max + 1 even after deletions", () => {
    const existing = [
      { category: "FURNITURE", asset_code: "AST-FRN-001" },
      { category: "FURNITURE", asset_code: "AST-FRN-004" },
      { category: "ELECTRICAL", asset_code: "AST-ELE-009" },
    ] as any[];

    expect(generateNextAssetCode(existing, "FURNITURE")).toBe("AST-FRN-005");
    expect(generateNextAssetCode(existing, "ELECTRICAL")).toBe("AST-ELE-010");
    expect(generateNextAssetCode(existing, "KITCHEN")).toBe("AST-KIT-001");
  });

  // 17. Voided saleId reuse in recordShopSale returns error
  it("17. rejects reusing a previously voided saleId instead of returning success", async () => {
    h.current.metadataByTenant["madrasa-145"] = {
      inventory: {
        shop_products: [
          {
            id: "prod-1",
            name: "কলম",
            category: "স্টেশনারি",
            unit: "পিস",
            sale_price: 20,
            stock_qty: 10,
            is_active: true,
            created_at: "2026-01-01",
          },
        ],
        shop_sales: [
          {
            id: "sale-voided-1",
            receipt_no: "POS-00001",
            date: "2026-05-01",
            payment_method: "Cash",
            lines: [],
            total: 20,
            voided: {
              at: "2026-05-01T00:00:00Z",
              by: "user-admin-1",
              reason: "ভুল এন্ট্রি",
            },
          },
        ],
      },
    };

    const res = await recordShopSale({
      saleId: "sale-voided-1",
      lines: [{ product_id: "prod-1", qty: 1 }],
      paymentMethod: "Cash",
    });
    expect(res.error).toBeTruthy();
    expect(res.success).toBeFalsy();
    expect(h.current.donationRpcCalls).toHaveLength(0);
  });

  // 18. Mobile & web use the same inventory store (meta.inventory.items)
  it("18. unifies mobile and web inventory on meta.inventory.items and blocks deleting allocated items", async () => {
    const postReq = new NextRequest("http://localhost/api/mobile/inventory", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer test-token",
      },
      body: JSON.stringify({
        name: "মাইক্রোফোন",
        category: "AUDIO_OFFICE",
        total_qty: 3,
        unit_price: 1500,
        condition: "EXCELLENT",
        room_location: "মসজিদ",
      }),
    });
    const postRes = await mobileInventoryPost(postReq);
    expect(postRes.status).toBe(201);
    const postBody = await postRes.json();
    const createdId = postBody.data.id;

    // Web getInventoryData MUST see the exact item created via mobile API
    const webData = await getInventoryData();
    expect(webData.items).toHaveLength(1);
    expect(webData.items[0].id).toBe(createdId);
    expect(webData.items[0].asset_code).toBe("AST-AUD-001");

    // Mobile GET also sees it
    const getRes = await mobileInventoryGet(
      new NextRequest("http://localhost/api/mobile/inventory", {
        headers: { authorization: "Bearer test-token" },
      })
    );
    const getBody = await getRes.json();
    expect(getBody.data).toHaveLength(1);

    // Attach an active allocation and confirm mobile DELETE blocks it
    h.current.metadataByTenant["madrasa-145"].inventory.allocations = [
      {
        id: "alloc-active",
        asset_id: createdId,
        asset_name: "মাইক্রোফোন",
        asset_code: "AST-AUD-001",
        quantity: 1,
        location_or_room: "মসজিদ",
        assigned_to_person: "মুয়াজ্জিন",
        allocation_date: "2026-05-01",
        status: "ACTIVE",
      },
    ];
    const delReq = new NextRequest(`http://localhost/api/mobile/inventory/${createdId}`, {
      method: "DELETE",
      headers: { authorization: "Bearer test-token" },
    });
    const delRes = await mobileInventoryDelete(delReq, {
      params: Promise.resolve({ id: createdId }),
    });
    expect(delRes.status).toBe(409);
  });
});
