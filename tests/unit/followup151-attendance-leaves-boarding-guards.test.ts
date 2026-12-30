import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import {
  ALL_PERMISSION_IDS,
  DEFAULT_SYSTEM_ROLES,
  calculateEffectivePermissions,
} from "@/lib/permissions";
import { MODULE_POLICIES, PORTAL_ROLES } from "@/lib/action-authorization";
import {
  evaluatePermissionAndStepUp,
  type ServerPermissionContext,
} from "@/lib/permissions-server";
import { toDhakaDateString } from "@/lib/date-utils";
import { BOARDING_RESTRICTED_FUND_NOTE_BN } from "@/lib/fee-type-ui";
import { validateMobilePosting } from "@/lib/finance/mobile-posting";
import {
  mobileAttendanceBeforeWrite,
  mobileTeacherAttendanceBeforeWrite,
  presentMobileLeaveRow,
  mobileHolidaysBeforeCreate,
  mobileHolidaysBeforeUpdate,
  mobileMealsBeforeWrite,
  mobileChildSafetyBeforeCreate,
  presentMobileChildSafetyRow,
} from "@/lib/mobile-hr-guard";
import type { MobileAuthContext } from "@/lib/mobile-api";

type Harness = {
  madrasaId: string;
  authUser: { id: string; email: string } | null;
  users: Array<Record<string, any>>;
  students: Array<Record<string, any>>;
  teachers: Array<Record<string, any>>;
  classes: Array<Record<string, any>>;
  attendance: Array<Record<string, any>>;
  teacher_attendance: Array<Record<string, any>>;
  prayer_attendance: Array<Record<string, any>>;
  meal_entries: Array<Record<string, any>>;
  bazar_expenses: Array<Record<string, any>>;
  notices: Array<Record<string, any>>;
  parent_feedbacks: Array<Record<string, any>>;
  fee_audit_logs: Array<Record<string, any>>;
  biometric_punch_events: Array<Record<string, any>>;
  meta: Record<string, any>;
  feeMeta: Record<string, any>;
  securityStore: Record<string, any>;
  stepUpTokenValid: boolean;
  teacherAssignedClassIds: string[];
  auditLogs: Array<Record<string, any>>;
  verifyRosterResult: boolean;
  verifyRosterCalls: number;
  deletedAttendanceCalls: Array<Record<string, any>>;
};

function makeHarness(): Harness {
  const today = toDhakaDateString();
  return {
    madrasaId: "m-1",
    authUser: { id: "u-admin", email: "admin@test.edu" },
    users: [
      {
        id: "u-super",
        madrasa_id: "m-1",
        role: "super_admin",
        full_name: "Super Admin",
        email: "super@test.edu",
      },
      {
        id: "u-admin",
        madrasa_id: "m-1",
        role: "admin",
        full_name: "General Admin",
        email: "admin@test.edu",
      },
      {
        id: "u-teacher",
        madrasa_id: "m-1",
        role: "teacher",
        full_name: "Teacher One",
        email: "teacher@test.edu",
        teacher_id: "t-1",
      },
      {
        id: "u-staff",
        madrasa_id: "m-1",
        role: "office_staff",
        full_name: "Office Staff",
        email: "staff@test.edu",
      },
      {
        id: "u-att-create-only",
        madrasa_id: "m-1",
        role: "office_staff",
        full_name: "Attendance Taker",
        email: "taker@test.edu",
      },
      {
        id: "u-guardian",
        madrasa_id: "m-1",
        role: "parent",
        full_name: "Parent One",
        email: "parent@test.edu",
      },
      {
        id: "u-admin-denied",
        madrasa_id: "m-1",
        role: "admin",
        full_name: "Denied Admin",
        email: "denied-admin@test.edu",
      },
    ],
    students: [
      {
        id: "stu-1",
        madrasa_id: "m-1",
        first_name: "আহমদ",
        last_name: "আলী",
        roll_number: "1",
        class_id: "cls-1",
        class_name: "হিফজ",
        parent_phone: "01711223344",
      },
      {
        id: "stu-2",
        madrasa_id: "m-1",
        first_name: "হাসান",
        last_name: "মাহমুদ",
        roll_number: "2",
        class_id: "cls-2",
        class_name: "কিতাব",
        parent_phone: "01811223344",
      },
      {
        id: "stu-other",
        madrasa_id: "m-2",
        first_name: "অন্য",
        last_name: "ছাত্র",
        roll_number: "99",
        class_id: "cls-other",
        parent_phone: "01911223344",
      },
    ],
    teachers: [
      {
        id: "t-1",
        madrasa_id: "m-1",
        first_name: "মাওলানা",
        last_name: "করিম",
        phone: "01755667788",
        designation: "উস্তাদ",
        auth_user_id: "u-teacher",
      },
      {
        id: "t-other",
        madrasa_id: "m-2",
        first_name: "অন্য",
        last_name: "শিক্ষক",
        phone: "01799999999",
        designation: "উস্তাদ",
      },
    ],
    classes: [
      { id: "cls-1", madrasa_id: "m-1", name: "হিফজ" },
      { id: "cls-2", madrasa_id: "m-1", name: "কিতাব" },
    ],
    attendance: [
      {
        id: "att-leave-1",
        madrasa_id: "m-1",
        student_id: "stu-1",
        date: today,
        status: "Leave",
        leave_request_id: "lv-101",
        notes: "অনুমোদিত ছুটি",
      },
      {
        id: "att-holiday-auto",
        madrasa_id: "m-1",
        student_id: "stu-1",
        date: "2026-03-01",
        status: "Leave",
        leave_request_id: null,
        notes: "স্বয়ংক্রিয় ছুটি (ঈদ)",
      },
      {
        id: "att-human-protected",
        madrasa_id: "m-1",
        student_id: "stu-2",
        date: "2026-03-01",
        status: "Present",
        leave_request_id: null,
        notes: "ম্যানুয়াল হাজিরা",
      },
      {
        id: "att-yesterday",
        madrasa_id: "m-1",
        student_id: "stu-2",
        date: "2026-01-10",
        status: "Present",
        leave_request_id: null,
        notes: null,
      },
    ],
    teacher_attendance: [
      {
        id: "tatt-1",
        madrasa_id: "m-1",
        teacher_id: "t-1",
        date: "2026-03-01",
        status: "Leave",
        leave_request_id: "tlv-1",
        notes: "স্বয়ংক্রিয় ছুটি",
      },
    ],
    prayer_attendance: [
      {
        id: "pray-cls2",
        madrasa_id: "m-1",
        student_id: "stu-2",
        class_id: "cls-2",
        date: today,
        waqt: "fajr",
        status: "Present",
      },
    ],
    meal_entries: [
      {
        id: "meal-1",
        madrasa_id: "m-1",
        student_id: "stu-1",
        entry_date: "2026-01-10",
        meal_status: "On",
      },
      {
        id: "meal-may-1",
        madrasa_id: "m-1",
        student_id: "stu-1",
        entry_date: "2026-05-01",
        meal_status: "On",
      },
    ],
    bazar_expenses: [],
    notices: [
      {
        id: "n-1",
        madrasa_id: "m-1",
        title: "Holiday 1",
        content: "বন্ধ [HOLIDAY_REF:hol-1]",
      },
      {
        id: "n-10",
        madrasa_id: "m-1",
        title: "Holiday 10",
        content: "বন্ধ [HOLIDAY_REF:hol-10]",
      },
    ],
    parent_feedbacks: [
      {
        id: "fb-1",
        madrasa_id: "m-1",
        student_id: "stu-1",
        student_name: "আহমদ আলী",
        guardian_name: "মোঃ করিম",
        guardian_phone: "01711223344",
        category: "ছুটির আবেদন",
        action_type: "LEAVE_APPLICATION",
        subject: "সাধারণ ছুটি - 2026-05-01 হতে 2026-05-02",
        message: "পারিবারিক কাজ",
        status: "OPEN",
        created_at: "2026-05-01T00:00:00Z",
      },
    ],
    fee_audit_logs: [
      {
        id: "fb-1",
        madrasa_id: "m-1",
        action: "PARENT_FEEDBACK_CREATED",
        user_name: "মোঃ করিম",
        created_at: "2026-05-01T00:00:00Z",
        details: JSON.stringify({
          action_type: "LEAVE_APPLICATION",
          category: "ছুটির আবেদন",
          subject: "সাধারণ ছুটি - 2026-05-01 হতে 2026-05-02",
          description: "পারিবারিক কাজ",
          student_id: "stu-1",
          student_name: "আহমদ আলী",
          guardian_name: "মোঃ করিম",
          guardian_phone: "01711223344",
          status: "OPEN",
        }),
      },
    ],
    biometric_punch_events: [],
    meta: {
      student_profiles: {
        "stu-1": { is_boarding: true, residential_status: "আবাসিক" },
        "stu-2": { is_boarding: false, residential_status: "অনাবাসিক" },
      },
      academic_holidays: [
        {
          id: "hol-1",
          title: "ঈদের ছুটি",
          category: "eid_vacation",
          start_date: "2026-03-01",
          end_date: "2026-03-02",
          total_days: 2,
          created_at: "2026-02-01T00:00:00Z",
        },
      ],
      biometric_devices: [
        {
          id: "dev-1",
          madrasa_id: "m-1",
          name: "Main Gate ZKTeco",
          serial_number: "ZK-1001",
          secret_token: "super-secret-device-token-9876",
          status: "active",
          target_audience: "all",
          protocol: "cloud_push",
        },
      ],
      biometric_mappings: [],
      biometric_logs: [],
      authorized_pickups: {
        "stu-1": [{ id: "pk-1", name: "মোঃ করিম", relation: "পিতা", phone: "01711223344" }],
      },
      gate_passes: [],
      visitors: [],
      staff_members: [],
      staff_leave_requests: [],
      student_leave_requests: [],
      leave_applications: [],
      child_safety_reports: [],
      holidays: [],
      sessions: [{ id: "ses-1", name: "১৪৪৭", is_current: true }],
    },
    feeMeta: {
      fee_types: [
        {
          id: "ft-khoraki",
          name: "খোরাকি ফি",
          category: "BOARDING",
          code: "HOSTEL",
          fund_id: "fund-lillah",
          fund_name: "লিল্লাহ বোর্ডিং ফান্ড",
          is_active: true,
        },
      ],
      student_fees: [
        {
          id: "fee_bdr_1",
          madrasa_id: "m-1",
          session_id: "ses-1",
          student_id: "stu-1",
          fee_type_id: "ft-khoraki",
          fee_type_name: "খোরাকি ফি",
          billing_period: "2026-05",
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড",
          payable_amount: 1500,
          due_amount: 1500,
          paid_amount: 0,
          status: "UNPAID",
        },
      ],
      payments: [],
    },
    securityStore: {
      custom_roles: [],
      user_security_profiles: {
        "u-att-create-only": {
          userId: "u-att-create-only",
          madrasaId: "m-1",
          primaryRole: "office_staff",
          roles: ["office_staff"],
          status: "ACTIVE",
          directPermissions: ["attendance.create", "boarding.create"],
          deniedPermissions: ["attendance.edit", "attendance.approve", "boarding.edit"],
          temporaryPermissions: [],
        },
        "u-admin-denied": {
          userId: "u-admin-denied",
          madrasaId: "m-1",
          primaryRole: "admin",
          roles: ["admin"],
          status: "ACTIVE",
          directPermissions: [],
          deniedPermissions: ["attendance.delete"],
          temporaryPermissions: [],
        },
      },
      security_audit_logs: [],
    },
    stepUpTokenValid: true,
    teacherAssignedClassIds: ["cls-1"],
    auditLogs: [],
    verifyRosterResult: true,
    verifyRosterCalls: 0,
    deletedAttendanceCalls: [],
  };
}

const harness = { current: makeHarness() };

function createFakeDb() {
  function queryTable(table: string) {
    const eqFilters: Array<{ col: string; val: any }> = [];
    const inFilters: Array<{ col: string; vals: any[] }> = [];
    const isFilters: Array<{ col: string; val: any }> = [];
    const likeFilters: Array<{ col: string; val: string }> = [];
    const ilikeFilters: Array<{ col: string; val: string }> = [];
    const cmpFilters: Array<{ col: string; op: "gt" | "gte" | "lt" | "lte"; val: any }> = [];
    let pendingUpdate: Record<string, any> | null = null;
    let pendingInsert: any = null;
    let pendingUpsert: any = null;
    let pendingDelete = false;
    let limitN: number | null = null;

    const matchesLikePattern = (actual: string, pattern: string, caseInsensitive: boolean) => {
      const a = caseInsensitive ? actual.toLowerCase() : actual;
      const p = caseInsensitive ? pattern.toLowerCase() : pattern;
      const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*");
      return new RegExp(`^${escaped}$`).test(a);
    };

    const matches = (row: Record<string, any>) => {
      for (const f of eqFilters) {
        if (row[f.col] !== f.val) return false;
      }
      for (const f of inFilters) {
        if (!f.vals.includes(row[f.col])) return false;
      }
      for (const f of isFilters) {
        if (f.val === null && row[f.col] !== null && row[f.col] !== undefined) return false;
      }
      for (const f of likeFilters) {
        if (!matchesLikePattern(String(row[f.col] || ""), f.val, false)) return false;
      }
      for (const f of ilikeFilters) {
        if (!matchesLikePattern(String(row[f.col] || ""), f.val, true)) return false;
      }
      for (const f of cmpFilters) {
        const v = row[f.col];
        if (v === undefined || v === null) return false;
        if (f.op === "gte" && !(v >= f.val)) return false;
        if (f.op === "gt" && !(v > f.val)) return false;
        if (f.op === "lte" && !(v <= f.val)) return false;
        if (f.op === "lt" && !(v < f.val)) return false;
      }
      return true;
    };

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      const st = harness.current;
      if (table === "madrasa_module_access") return { data: [], error: null };
      if (table === "madrasas") {
        const m = {
          id: st.madrasaId,
          name: "টেস্ট মাদ্রাসা",
          contact_email: "info@test.edu",
          registration_no: JSON.stringify(st.meta),
        };
        return { data: mode === "many" ? [m] : m, error: null };
      }

      const rows: Array<Record<string, any>> = ((st as any)[table] ||= []);

      if (pendingUpsert) {
        const list = Array.isArray(pendingUpsert) ? pendingUpsert : [pendingUpsert];
        for (const item of list) {
          rows.push({ id: item.id || `${table}-ups-${rows.length + 1}`, ...item });
        }
        return mode === "many"
          ? { data: list, error: null }
          : { data: list[0] ?? null, error: null };
      }

      if (pendingInsert) {
        const list = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        const inserted = list.map((item, idx) => {
          const row = { id: item.id || `${table}-ins-${idx + 1}`, ...item };
          rows.push(row);
          return row;
        });
        return mode === "many"
          ? { data: inserted, error: null }
          : { data: inserted[0] ?? null, error: null };
      }

      if (pendingUpdate) {
        const matched = rows.filter(matches);
        for (const row of matched) Object.assign(row, pendingUpdate);
        return mode === "many"
          ? { data: matched, error: null }
          : { data: matched[0] ?? null, error: null };
      }

      if (pendingDelete) {
        if (table === "attendance" || table === "teacher_attendance") {
          st.deletedAttendanceCalls.push({
            table,
            eqFilters: [...eqFilters],
            inFilters: [...inFilters],
            isFilters: [...isFilters],
            ilikeFilters: [...ilikeFilters],
          });
        }
        const removed: Array<Record<string, any>> = [];
        for (let i = rows.length - 1; i >= 0; i--) {
          if (matches(rows[i])) {
            removed.push(rows[i]);
            rows.splice(i, 1);
          }
        }
        return mode === "many"
          ? { data: removed, error: null }
          : { data: removed[0] ?? null, error: null };
      }

      const matched = rows.filter(matches);
      const out = limitN !== null ? matched.slice(0, limitN) : matched;
      return mode === "many"
        ? { data: out, error: null, count: matched.length }
        : { data: out[0] ?? null, error: null };
    };

    const builder: any = {
      select: () => builder,
      insert: (payload: any) => {
        pendingInsert = payload;
        return builder;
      },
      upsert: (payload: any) => {
        pendingUpsert = payload;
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
        eqFilters.push({ col, val });
        return builder;
      },
      neq: () => builder,
      in: (col: string, vals: any[]) => {
        inFilters.push({ col, vals });
        return builder;
      },
      is: (col: string, val: any) => {
        isFilters.push({ col, val });
        return builder;
      },
      like: (col: string, val: string) => {
        likeFilters.push({ col, val });
        return builder;
      },
      ilike: (col: string, val: string) => {
        ilikeFilters.push({ col, val });
        return builder;
      },
      gt: (col: string, val: any) => {
        cmpFilters.push({ col, op: "gt", val });
        return builder;
      },
      gte: (col: string, val: any) => {
        cmpFilters.push({ col, op: "gte", val });
        return builder;
      },
      lt: (col: string, val: any) => {
        cmpFilters.push({ col, op: "lt", val });
        return builder;
      },
      lte: (col: string, val: any) => {
        cmpFilters.push({ col, op: "lte", val });
        return builder;
      },
      or: () => builder,
      order: () => builder,
      range: () => builder,
      limit: (n: number) => {
        limitN = n;
        return builder;
      },
      single: () => run("single"),
      maybeSingle: () => run("maybeSingle"),
      then: (res: any, rej: any) => run("many").then(res, rej),
    };
    return builder;
  }

  return {
    from: (table: string) => queryTable(table),
    rpc: vi.fn(async (fnName: string) => {
      if (fnName === "finance_billing_session") {
        return { data: "ses-1", error: null };
      }
      if (fnName === "finance_boarding_months") {
        return { data: ["2026-05", "2026-01"], error: null };
      }
      if (fnName === "round7_patch_registry") {
        return {
          data: null,
          error: { code: "42883", message: "function round7_patch_registry does not exist" },
        };
      }
      return { data: null, error: null };
    }),
  };
}

const fakeDb = createFakeDb();

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: (fn: any) => fn,
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: () => (harness.current.stepUpTokenValid ? { value: "valid-stepup" } : undefined),
  })),
  headers: vi.fn(async () => ({
    get: () => (harness.current.stepUpTokenValid ? "valid-stepup" : null),
  })),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => fakeDb),
  createAdminClient: vi.fn(async () => fakeDb),
  getAuthUser: vi.fn(async () => harness.current.authUser),
  getWebAppSession: vi.fn(async () => {
    const u = harness.current.authUser;
    if (!u) return null;
    const row = harness.current.users.find((r) => r.id === u.id);
    return {
      user: u,
      session: {
        madrasa_id: row?.madrasa_id || harness.current.madrasaId,
        role: row?.role || "staff",
      },
    };
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(async () => fakeDb),
}));

vi.mock("@/lib/supabase/stateless", () => ({
  createStatelessSupabaseClient: vi.fn(() => ({
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: harness.current.authUser },
        error: null,
      })),
    },
    rpc: vi.fn(async () => ({ data: null, error: null })),
  })),
}));

vi.mock("@/lib/current-app-session", async (importOriginal) => {
  const orig: any = await importOriginal();
  return {
    ...orig,
    currentAppSession: vi.fn(async () => {
      const u = harness.current.authUser;
      if (!u) return null;
      const row = harness.current.users.find((r) => r.id === u.id);
      return {
        id: "sess-1",
        user_id: u.id,
        madrasa_id: row?.madrasa_id || harness.current.madrasaId,
      };
    }),
  };
});

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: vi.fn(async () => harness.current.madrasaId),
  getStudents: vi.fn(async () =>
    harness.current.students.filter((s) => s.madrasa_id === harness.current.madrasaId)
  ),
  getClasses: vi.fn(async () =>
    harness.current.classes.filter((c) => c.madrasa_id === harness.current.madrasaId)
  ),
}));

vi.mock("@/lib/platform-admin-server", () => ({
  checkMadrasaPlatformAccess: vi.fn(async () => ({ allowed: true })),
  isUserPlatformAdmin: vi.fn(async () => false),
}));

vi.mock("@/lib/step-up-auth", () => ({
  STEP_UP_COOKIE_NAME: "madrasa_step_up",
  STEP_UP_HEADER_NAME: "x-step-up-token",
  getTenantStepUpPolicy: vi.fn(async () => ({
    enabled: true,
    enforcedRiskLevels: ["CRITICAL"],
    graceWindowMinutes: 15,
  })),
  verifyStepUpToken: vi.fn(
    async (params: {
      token: string | null | undefined;
      userId: string;
      madrasaId: string;
      actionScope?: string;
    }) => ({
      valid: Boolean(params?.token && harness.current.stepUpTokenValid),
      reason: params?.token && harness.current.stepUpTokenValid ? undefined : "INVALID_TOKEN",
    })
  ),
}));

vi.mock("@/lib/madrasa-store", () => ({
  getRequestJsonStoreRevision: vi.fn(() => 1),
  readJsonStore: vi.fn(async (_id: string, kind: string) => {
    if (kind === "security") return structuredClone(harness.current.securityStore);
    return structuredClone(harness.current.meta);
  }),
  writeJsonStore: vi.fn(async (_id: string, kind: string, next: any) => {
    if (kind === "security") {
      harness.current.securityStore = structuredClone(next);
      return true;
    }
    harness.current.meta = structuredClone(next);
    return true;
  }),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async () => structuredClone(harness.current.meta)),
  getMadrasaMetadataUncached: vi.fn(async () => structuredClone(harness.current.meta)),
  saveMadrasaMetadata: vi.fn(async (_id: string, next: any) => {
    harness.current.meta = structuredClone(next);
    return true;
  }),
  patchMadrasaMetadata: vi.fn(async (_id: string, patch: any) => {
    harness.current.meta = { ...harness.current.meta, ...structuredClone(patch) };
    return true;
  }),
  invalidateMadrasaMetadataCache: vi.fn(),
  getActiveSessionId: vi.fn(async () => "ses-1"),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async (ev: any) => {
    harness.current.auditLogs.push(ev);
    return { success: true };
  }),
}));

vi.mock("@/lib/portal/teacher-entry", () => ({
  verifyRoster: vi.fn(async () => {
    harness.current.verifyRosterCalls += 1;
    return harness.current.verifyRosterResult;
  }),
}));

vi.mock("@/lib/portal/identity", async (importOriginal) => {
  const orig: any = await importOriginal();
  return {
    ...orig,
    webTeacher: vi.fn(async () => {
      const u = harness.current.authUser;
      const row = harness.current.users.find((r) => r.id === u?.id);
      if (!row || !["teacher", "ustad", "hifz_teacher", "hifz_supervisor"].includes(row.role)) {
        return null;
      }
      return {
        i: {
          db: fakeDb,
          user: u,
          userRow: row,
          tenant: harness.current.madrasaId,
          perms: {
            role: row.role,
            roles: [row.role],
            profile: { primaryRole: row.role, fullName: row.full_name },
          },
        },
        scope: {
          classes: harness.current.teacherAssignedClassIds.map((id) => ({ id, name: id })),
          teacher: { id: row.teacher_id || "t-1", branch_id: null },
          assignments: [],
          inCharge: [],
          meta: harness.current.meta,
        },
      };
    }),
  };
});

vi.mock("@/lib/fee-store", () => ({
  getFeeMetadata: vi.fn(async () => structuredClone(harness.current.feeMeta)),
  saveBillChanges: vi.fn(async () => true),
}));

vi.mock("@/lib/finance/funds", async (importOriginal) => {
  const orig: any = await importOriginal();
  return {
    ...orig,
    postingFund: vi.fn(async (_m: string, fundId?: string, _t?: string, _a?: string, _b?: string, fundName?: string) => ({
      id: fundId || "fund-lillah",
      name: fundName || "লিল্লাহ বোর্ডিং ফান্ড",
      category: String(fundId || "").includes("lillah") || String(fundName || "").includes("লিল্লাহ") ? "Lillah" : "General",
    })),
  };
});

vi.mock("@/lib/automation/attendance-cron-service", () => ({
  autoMarkHolidayAttendanceForDate: vi.fn(async () => ({ ok: true })),
  ensureAutoHolidayAttendanceForRange: vi.fn(async () => ({ ok: true })),
}));

function makeMobileCtx(overrides: Partial<MobileAuthContext> = {}): MobileAuthContext {
  const role = overrides.role || "admin";
  const roles = overrides.roles || [role];
  const permissions = overrides.permissions || ["attendance.view", "attendance.create"];
  const profile: ServerPermissionContext["profile"] = {
    userId: overrides.userId || "u-admin",
    madrasaId: overrides.madrasaId || "m-1",
    fullName: "Admin",
    email: "admin@test.edu",
    primaryRole: role,
    roles,
    status: "ACTIVE",
    directPermissions: permissions,
    deniedPermissions: [],
    temporaryPermissions: [],
    dataScopeOverrides: {},
  };
  const summary = calculateEffectivePermissions(profile, DEFAULT_SYSTEM_ROLES);
  return {
    userId: profile.userId,
    email: profile.email,
    madrasaId: "m-1",
    role,
    roles,
    permissions,
    isPortalUser: false,
    user: { id: profile.userId, email: profile.email },
    userRow: { id: profile.userId, role, full_name: "Admin", madrasa_id: "m-1" },
    permCtx: {
      userId: profile.userId,
      madrasaId: "m-1",
      role,
      roles,
      status: "ACTIVE",
      summary,
      profile,
      allRoles: DEFAULT_SYSTEM_ROLES,
    },
    ...overrides,
  };
}

describe("FOLLOWUP151 — Attendance, Leaves, Holidays, Biometric, Child Safety & Boarding Hardening", () => {
  beforeEach(() => {
    harness.current = makeHarness();
  });

  it("1. defines op-level permissions, splits MODULE_POLICIES view vs write/approve/delete, and makes deniedPermissions beat role matches", async () => {
    for (const perm of [
      "attendance.delete",
      "leave.view",
      "leave.create",
      "leave.approve",
      "leave.delete",
      "holiday.view",
      "holiday.manage",
      "biometric.view",
      "biometric.manage",
      "boarding.view",
      "boarding.create",
      "boarding.edit",
      "boarding.delete",
    ]) {
      expect(ALL_PERMISSION_IDS).toContain(perm);
    }

    expect(MODULE_POLICIES.attendanceRead.permissions).toContain("attendance.view");
    expect(MODULE_POLICIES.attendance.permissions).not.toContain("attendance.view");
    expect(MODULE_POLICIES.attendance.permissions).not.toContain("attendance.delete");
    expect(MODULE_POLICIES.attendanceDelete.permissions).toEqual(["attendance.delete"]);
    expect(MODULE_POLICIES.attendanceApprove.permissions).toEqual(["attendance.approve"]);
    expect(MODULE_POLICIES.holidays.roles).not.toContain("teacher");
    expect(MODULE_POLICIES.biometric.roles).not.toContain("teacher");
    expect(MODULE_POLICIES.boarding.permissions).not.toContain("finance.create");
    expect(MODULE_POLICIES.attendanceRead.denyRoles).toEqual(expect.arrayContaining(PORTAL_ROLES));

    // Web evaluatePermissionAndStepUp: explicit deny defeats role match
    const profile: ServerPermissionContext["profile"] = {
      userId: "u-admin",
      madrasaId: "m-1",
      fullName: "Admin",
      email: "admin@test.edu",
      primaryRole: "admin",
      roles: ["admin"],
      status: "ACTIVE",
      directPermissions: [],
      deniedPermissions: ["attendance.delete"],
      temporaryPermissions: [],
      dataScopeOverrides: {},
    };
    const summary = calculateEffectivePermissions(profile, DEFAULT_SYSTEM_ROLES);
    const res = await evaluatePermissionAndStepUp(
      {
        userId: "u-admin",
        madrasaId: "m-1",
        role: "admin",
        roles: ["admin"],
        status: "ACTIVE",
        summary,
        profile,
        allRoles: DEFAULT_SYSTEM_ROLES,
      },
      {
        userId: "u-admin",
        madrasaId: "m-1",
        permissions: ["attendance.delete"],
        roles: ["admin"],
      },
      false
    );
    expect(res.allowed).toBe(false);
    expect(res.errorCode).toBe("FORBIDDEN");
  });

  it("2. saveAttendance ignores client rosterVerifiedForTenant, always runs verifyRoster, blocks >7d backdate and leave_request_id overwrite without attendance.approve", async () => {
    harness.current.authUser = { id: "u-att-create-only", email: "taker@test.edu" };
    harness.current.verifyRosterResult = false;
    const { saveAttendance } = await import("@/app/actions/attendance");
    const today = toDhakaDateString();

    // Even when client claims rosterVerifiedForTenant, server verifyRoster runs and fails
    const spoofedRes = await saveAttendance(
      today,
      [{ student_id: "stu-other", status: "Present" }],
      { rosterVerifiedForTenant: "m-1" }
    );
    expect(harness.current.verifyRosterCalls).toBe(1);
    expect((spoofedRes as any).error).toBeTruthy();

    // >7d backdate rejected for create-only actor
    harness.current.verifyRosterResult = true;
    const oldRes = await saveAttendance("2025-01-01", [{ student_id: "stu-1", status: "Present" }]);
    expect((oldRes as any).error).toContain("attendance.approve");

    // Overwriting existing Leave (with leave_request_id) rejected without attendance.approve
    const leaveOverrideRes = await saveAttendance(today, [{ student_id: "stu-1", status: "Absent" }]);
    expect((leaveOverrideRes as any).error).toContain("attendance.approve");

    // Past-date overwrite rejected when attendance.edit is denied
    const pastEditRes = await saveAttendance("2026-01-10", [{ student_id: "stu-2", status: "Absent" }]);
    // Either rejected for >7d backdate or past attendance edit
    expect((pastEditRes as any).error).toBeTruthy();
  });

  it("3. prayer attendance enforces auth + restricted teacher class scope on reads and blocks future dates on save", async () => {
    const {
      getPrayerAttendanceForDate,
      getAdminPrayerDashboardData,
      savePrayerAttendance,
    } = await import("@/app/actions/prayer-attendance");

    // Unauthenticated read denied cleanly (safe empty fallback)
    harness.current.authUser = null;
    const unauth = await getPrayerAttendanceForDate({ date: toDhakaDateString(), waqt: "fajr" });
    expect(unauth.rows).toEqual([]);
    const unauthAdmin = await getAdminPrayerDashboardData();
    expect(unauthAdmin.madrasaId).toBe("");
    expect(unauthAdmin.rangeRows).toEqual([]);

    // Teacher querying unassigned class cls-2 is filtered/denied
    harness.current.authUser = { id: "u-teacher", email: "teacher@test.edu" };
    const scopedOut = await getPrayerAttendanceForDate({
      date: toDhakaDateString(),
      waqt: "fajr",
      classId: "cls-2",
    });
    expect(scopedOut.rows).toEqual([]);
    const scopedDashboard = await getAdminPrayerDashboardData();
    expect(scopedDashboard.classes.every((c) => c.id === "cls-1")).toBe(true);
    expect(scopedDashboard.rangeRows.some((r) => r.class_id === "cls-2")).toBe(false);

    // Future date save rejected
    const futureRes = await savePrayerAttendance({
      date: "2099-12-31",
      waqt: "fajr",
      entries: [{ studentId: "stu-1", status: "Present" }],
    });
    expect((futureRes as any).error).toBeTruthy();
  });

  it("4. holidays enforce tenant match on cleanupHolidayAttendanceRecords, guard reads, allowlist updates, and match exact [HOLIDAY_REF] tag", async () => {
    harness.current.authUser = { id: "u-admin", email: "admin@test.edu" };
    const {
      cleanupHolidayAttendanceRecords,
      getAcademicHolidays,
      updateAcademicHoliday,
      deleteAcademicHoliday,
    } = await import("@/app/actions/holidays");

    // Cross-tenant cleanup denied
    const crossCleanup = await cleanupHolidayAttendanceRecords({
      madrasaId: "m-2",
      startDate: "2026-03-01",
      endDate: "2026-03-02",
    });
    expect((crossCleanup as any).error).toBeTruthy();

    // Cleanup only deletes leave_request_id IS NULL & auto-holiday note; human rows remain untouched
    const cleanupOk = await cleanupHolidayAttendanceRecords({
      madrasaId: "m-1",
      startDate: "2026-03-01",
      endDate: "2026-03-02",
    });
    expect((cleanupOk as any).success).toBe(true);
    expect(harness.current.attendance.some((r) => r.id === "att-holiday-auto" && !r.deleted_at)).toBe(false);
    expect(typeof harness.current.attendance.find((r) => r.id === "att-holiday-auto")?.deleted_at).toBe("string");
    expect(harness.current.attendance.some((r) => r.id === "att-human-protected" && !r.deleted_at)).toBe(true);

    // Update validates dates
    const badUpd = await updateAcademicHoliday("hol-1", {
      start_date: "2026-05-10",
      end_date: "2026-05-01",
    });
    expect((badUpd as any).error).toBeTruthy();

    // Delete hol-1 soft-deletes ONLY n-1 ([HOLIDAY_REF:hol-1]), NOT n-10 ([HOLIDAY_REF:hol-10])
    const delRes = await deleteAcademicHoliday("hol-1");
    expect((delRes as any).success).toBe(true);
    expect(harness.current.notices.some((n) => n.id === "n-1" && !n.deleted_at)).toBe(false);
    expect(typeof harness.current.notices.find((n) => n.id === "n-1")?.deleted_at).toBe("string");
    expect(harness.current.notices.some((n) => n.id === "n-10" && !n.deleted_at)).toBe(true);

    // Unauthenticated getAcademicHolidays returns empty
    harness.current.authUser = null;
    expect(await getAcademicHolidays()).toEqual([]);
  });

  it("5. leaves mask phone PII without data.unmask, project directory cleanly, and split approve vs delete permissions", async () => {
    harness.current.authUser = { id: "u-staff", email: "staff@test.edu" };
    const {
      getAllLeaveData,
      reviewStudentLeaveRequest,
      deleteLeaveApplication,
    } = await import("@/app/actions/leaves");

    const listRes = await getAllLeaveData({ includeDirectory: true });
    expect("studentLeaves" in listRes && Array.isArray(listRes.studentLeaves)).toBe(true);
    if (!("studentLeaves" in listRes) || !listRes.studentLeaves) {
      throw new Error("Expected studentLeaves array");
    }
    expect(listRes.studentLeaves.length).toBeGreaterThan(0);
    expect(listRes.studentLeaves[0].guardian_phone).not.toBe("01711223344");
    expect(listRes.studentLeaves[0].guardian_phone).toContain("*");
    // Directory teachers exclude phone
    expect(listRes.teachers?.length).toBeGreaterThan(0);
    expect((listRes.teachers?.[0] as any).phone).toBeUndefined();

    // office_staff without leave.approve cannot approve student leave
    const revDenied = await reviewStudentLeaveRequest({
      requestId: "portal_fb_fb-1",
      status: "APPROVED",
    });
    expect((revDenied as any).error).toBeTruthy();

    // office_staff without leave.delete cannot delete leave
    const delDenied = await deleteLeaveApplication("portal_fb_fb-1", "STUDENT");
    expect((delDenied as any).error).toBeTruthy();
  });

  it("6. biometric redacts secrets in snapshot & mobile, enforces admin+Step-Up reveal, enforces 12-char secret & push 2000 cap", async () => {
    harness.current.authUser = { id: "u-admin", email: "admin@test.edu" };
    const { getBiometricSnapshot, revealBiometricDeviceSecret } = await import(
      "@/app/actions/biometric"
    );
    const { storeDevice } = await import("@/lib/biometric-registry");

    const snap = await getBiometricSnapshot();
    expect(snap.devices[0].secret_token).toBe("");
    expect(snap.devices[0].has_secret).toBe(true);
    expect(snap.devices[0].secret_masked).toContain("••••••••");

    // Step-Up required for revealBiometricDeviceSecret
    harness.current.stepUpTokenValid = false;
    const stepUpBlocked = await revealBiometricDeviceSecret("dev-1");
    expect("stepUpRequired" in stepUpBlocked && stepUpBlocked.stepUpRequired).toBe(true);
    expect("secret_token" in stepUpBlocked ? stepUpBlocked.secret_token : undefined).toBeUndefined();

    // Valid Step-Up reveals secret for admin & logs audit
    harness.current.stepUpTokenValid = true;
    const revealed = await revealBiometricDeviceSecret("dev-1", "valid-stepup");
    expect(revealed.success).toBe(true);
    expect(revealed.secret_token).toBe("super-secret-device-token-9876");
    expect(
      harness.current.auditLogs.some((a) => a.action === "BIOMETRIC_DEVICE_SECRET_REVEALED")
    ).toBe(true);

    // Short secret rejected
    await expect(
      storeDevice("m-1", {
        name: "Short Secret Device",
        serial_number: "ZK-SHORT",
        secret_token: "abc123",
      })
    ).rejects.toThrow();

    // Preserved secret when saving masked token / empty token on update
    const updatedDev = await storeDevice("m-1", {
      id: "dev-1",
      name: "Main Gate Updated",
      serial_number: "ZK-1001",
      secret_token: "supe••••••••9876",
    });
    expect(updatedDev.secret_token).toBe("super-secret-device-token-9876");

    // /api/biometric/push enforces 2000-punch batch cap (422)
    const { POST: pushPost } = await import("@/app/api/biometric/push/route");
    const overBatch = Array.from({ length: 2001 }, (_, i) => ({
      user_id: String(i + 1),
      timestamp: "2026-05-01T08:00:00Z",
    }));
    const pushReq = new NextRequest("https://test.edu/api/biometric/push", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer super-secret-device-token-9876",
      },
      body: JSON.stringify({
        device_sn: "ZK-1001",
        punches: overBatch,
      }),
    });
    const pushRes = await pushPost(pushReq);
    expect(pushRes.status).toBe(422);
  });

  it("7. child-safety blocks restricted teacher out-of-class gate pass and enforces admin+Step-Up on unauthorized pickup override", async () => {
    const { generateDailyGatePass } = await import("@/app/actions/child-safety");

    // Teacher assigned to cls-1 cannot issue gate pass for stu-2 in cls-2
    harness.current.authUser = { id: "u-teacher", email: "teacher@test.edu" };
    const teacherScopedOut = await generateDailyGatePass({
      studentId: "stu-2",
      studentName: "হাসান",
      studentRoll: "2",
      className: "কিতাব",
      pickupPerson: { name: "চাচা", relation: "চাচা", phone: "01700000000" },
    });
    expect(teacherScopedOut.success).toBe(false);

    // Admin attempting unauthorized pickup override requires Step-Up CRITICAL
    harness.current.authUser = { id: "u-admin", email: "admin@test.edu" };
    harness.current.stepUpTokenValid = false;
    const overrideNoStepUp = await generateDailyGatePass({
      studentId: "stu-1",
      studentName: "আহমদ",
      studentRoll: "1",
      className: "হিফজ",
      pickupPerson: { name: "অন্য ব্যক্তি", relation: "মামা", phone: "01600000000" },
      override: { allowUnauthorized: true, reason: "পিতার অনুমতি ফোনে নেওয়া হয়েছে" },
    });
    expect(overrideNoStepUp.success).toBe(false);
    expect(overrideNoStepUp.stepUpRequired).toBe(true);

    // With valid Step-Up, override succeeds & logs audit
    harness.current.stepUpTokenValid = true;
    const overrideOk = await generateDailyGatePass({
      studentId: "stu-1",
      studentName: "আহমদ",
      studentRoll: "1",
      className: "হিফজ",
      pickupPerson: { name: "অন্য ব্যক্তি", relation: "মামা", phone: "01600000000" },
      override: { allowUnauthorized: true, reason: "পিতার অনুমতি ফোনে নেওয়া হয়েছে" },
      stepUpToken: "valid-stepup",
    });
    expect(overrideOk.success).toBe(true);
    expect(
      harness.current.auditLogs.some((a) => a.action === "GATE_PASS_PICKUP_OVERRIDE")
    ).toBe(true);
  });

  it("8. boarding/meals/bazar: saveMealEntries verifies tenant+boarding+dates, boarding never routes to Lillah, and bazar mobile posting uses allowlist", async () => {
    harness.current.authUser = { id: "u-admin", email: "admin@test.edu" };
    const {
      saveMealEntries,
      syncBoardingBillsToAccounting,
      addBoardingMealPayment,
    } = await import("@/app/actions/boarding");

    const today = toDhakaDateString();

    // Cross-tenant student rejected
    const crossMeal = await saveMealEntries(today, [{ student_id: "stu-other", meal_status: "On" }]);
    expect((crossMeal as any).error).toBeTruthy();

    // Non-boarding student (stu-2) rejected
    const nonBoardMeal = await saveMealEntries(today, [{ student_id: "stu-2", meal_status: "On" }]);
    expect((nonBoardMeal as any).error).toContain("আবাসিক");

    // Future date rejected
    const futureMeal = await saveMealEntries("2099-01-01", [{ student_id: "stu-1", meal_status: "On" }]);
    expect((futureMeal as any).error).toBeTruthy();

    // Restricted create-only caller cannot modify past date meals
    harness.current.authUser = { id: "u-att-create-only", email: "taker@test.edu" };
    const pastMealBlocked = await saveMealEntries("2026-01-10", [{ student_id: "stu-1", meal_status: "Off" }]);
    expect((pastMealBlocked as any).error).toContain("boarding.edit");

    // Boarding fee sync & meal payment block Lillah fund
    harness.current.authUser = { id: "u-admin", email: "admin@test.edu" };
    const syncRes = await syncBoardingBillsToAccounting("2026", "05");
    expect((syncRes as any).error).toBe(BOARDING_RESTRICTED_FUND_NOTE_BN);

    const payRes = await addBoardingMealPayment({
      student_id: "stu-1",
      amount: 500,
      payment_date: "2026-05-05",
      billing_period: "2026-05",
      fund_id: "fund-lillah",
      fund_name: "লিল্লাহ ফান্ড",
    });
    expect((payRes as any).error).toBe(BOARDING_RESTRICTED_FUND_NOTE_BN);

    // Bazar mobile-posting strips unexpected keys & blocks future dates
    const bazarCheck = validateMobilePosting("bazar");
    const badBazarDate = await bazarCheck({
      db: fakeDb as any,
      tenant: "m-1",
      actor: "u-admin",
      operation: "create",
      payload: {
        fund_id: "fund-general",
        items_details: "চাল",
        amount: 500,
        expense_date: "2099-12-31",
      },
    });
    expect(badBazarDate).toBeDefined();
    expect(badBazarDate!.status).toBe(400);

    const bazarPayload: Record<string, unknown> = {
      madrasa_id: "m-1",
      fund_id: "fund-general",
      items_details: "চাল ডাল",
      amount: 1200,
      expense_date: today,
      injected_evil: "drop",
    };
    const okBazar = await bazarCheck({
      db: fakeDb as any,
      tenant: "m-1",
      actor: "u-admin",
      operation: "create",
      payload: bazarPayload,
    });
    expect(okBazar).toBeUndefined();
    expect("injected_evil" in bazarPayload).toBe(false);
  });

  it("9. mobile HR/domain guards enforce allowlists, op permissions, tenant FKs, PII masking, and boarding/child-safety invariants", async () => {
    const today = toDhakaDateString();
    const createOnlyCtx = makeMobileCtx({
      userId: "u-taker",
      role: "office_staff",
      permissions: ["attendance.create", "boarding.create", "leave.view"],
    });
    const adminCtx = makeMobileCtx({
      role: "admin",
      permissions: [
        "attendance.create",
        "attendance.edit",
        "attendance.approve",
        "boarding.create",
        "boarding.edit",
      ],
    });

    // Mobile attendance blocks unknown fields & cross-tenant student & past leave overwrite
    const attBadField = await mobileAttendanceBeforeWrite({
      db: fakeDb as any,
      tenant: "m-1",
      actor: "u-admin",
      ctx: adminCtx,
      operation: "create",
      payload: { student_id: "stu-1", date: today, status: "Present", leave_request_id: "spoof" },
    });
    expect(attBadField?.status).toBe(403);

    const attCrossTenant = await mobileAttendanceBeforeWrite({
      db: fakeDb as any,
      tenant: "m-1",
      actor: "u-admin",
      ctx: adminCtx,
      operation: "create",
      payload: { student_id: "stu-other", date: today, status: "Present" },
    });
    expect(attCrossTenant?.status).toBe(404);

    const attLeaveBlock = await mobileAttendanceBeforeWrite({
      db: fakeDb as any,
      tenant: "m-1",
      actor: "u-taker",
      ctx: createOnlyCtx,
      operation: "create",
      payload: { student_id: "stu-1", date: today, status: "Absent" },
    });
    expect(attLeaveBlock?.status).toBe(403);

    // Mobile teacher attendance blocks non-permitted user & unknown fields
    const teacherAttDenied = await mobileTeacherAttendanceBeforeWrite({
      db: fakeDb as any,
      tenant: "m-1",
      actor: "u-taker",
      ctx: createOnlyCtx,
      operation: "create",
      payload: { teacher_id: "t-1", date: today, status: "Present" },
    });
    expect(teacherAttDenied?.status).toBe(403);

    // Mobile leave projection masks reason & phone for non-HR non-owner
    const maskedLeave = presentMobileLeaveRow(
      {
        id: "lv-9",
        applicant_id: "t-other",
        applicant_user_id: "u-someone-else",
        phone: "01711223344",
        reason: "ব্যক্তিগত চিকিৎসা",
      },
      createOnlyCtx
    );
    expect(maskedLeave.phone).toContain("*");
    expect(maskedLeave.reason).toBe("");

    // Mobile holidays allowlist & ISO range
    const holBad = await mobileHolidaysBeforeCreate({
      body: { title: "Test", start_date: "2026-06-10", end_date: "2026-06-01" },
    });
    expect(holBad.error?.status).toBe(400);
    const holFieldBad = await mobileHolidaysBeforeUpdate({
      body: { madrasa_id: "m-other", title: "Hack" },
      existing: { start_date: "2026-06-01", end_date: "2026-06-02" },
    });
    expect(holFieldBad.error?.status).toBe(403);

    // Mobile meals rejects non-boarding student & past edit without boarding.edit
    const mealNonBoarding = await mobileMealsBeforeWrite({
      db: fakeDb as any,
      tenant: "m-1",
      actor: "u-admin",
      ctx: adminCtx,
      operation: "create",
      payload: { student_id: "stu-2", entry_date: today, meal_status: "On" },
    });
    expect(mealNonBoarding?.status).toBe(400);

    const mealPastDenied = await mobileMealsBeforeWrite({
      db: fakeDb as any,
      tenant: "m-1",
      actor: "u-taker",
      ctx: createOnlyCtx,
      id: "meal-1",
      operation: "update",
      payload: { meal_status: "Off" },
    });
    expect(mealPastDenied?.status).toBe(403);

    // Mobile child safety masks pickup phones & blocks invalid override without Step-Up
    const csfMasked = presentMobileChildSafetyRow(
      { id: "csf-1", title: "Incident", pickup_phone: "01711223344" },
      createOnlyCtx
    );
    expect(csfMasked.pickup_phone).toContain("*");

    harness.current.stepUpTokenValid = false;
    const csfOverrideBlocked = await mobileChildSafetyBeforeCreate({
      db: fakeDb as any,
      body: { title: "Override", is_override: true, override_reason: "test" },
      ctx: adminCtx,
    });
    expect(csfOverrideBlocked.error?.status).toBe(403);

    harness.current.stepUpTokenValid = true;
    const { verifyStepUpToken } = await import("@/lib/step-up-auth");
    const csfOverrideOk = await mobileChildSafetyBeforeCreate({
      db: fakeDb as any,
      body: {
        title: "Override",
        is_override: true,
        override_reason: "guardian phone confirmation",
        stepUpToken: "valid-stepup",
      },
      ctx: adminCtx,
    });
    expect(csfOverrideOk.error).toBeUndefined();
    expect(verifyStepUpToken).toHaveBeenLastCalledWith({
      token: "valid-stepup",
      userId: adminCtx.userId,
      madrasaId: adminCtx.madrasaId,
      actionScope: "gate_pass.override",
    });
  });

  it("10. authenticateMobileRequest lets deniedPermissions beat admin role fallback, and POST /api/mobile/attendance/bulk enforces tenant, date, backdate, and leave-override rules", async () => {
    const { authenticateMobileRequest } = await import("@/lib/mobile-api");
    const { POST: bulkPost } = await import("@/app/api/mobile/attendance/bulk/route");
    const today = toDhakaDateString();

    // Admin with attendance.delete explicitly denied gets 403 PERMISSION_DENIED on mobile delete module
    harness.current.authUser = { id: "u-admin-denied", email: "denied-admin@test.edu" };
    const deniedAuth = await authenticateMobileRequest(
      new NextRequest("https://test.edu/api/mobile/attendance/att-1", {
        method: "DELETE",
        headers: { authorization: "Bearer test-jwt" },
      }),
      {
        module: "attendanceDelete",
        requireWrite: true,
        allowPortalRoles: false,
        requiredPermissions: ["attendance.delete"],
      }
    );
    expect(deniedAuth.ok).toBe(false);
    if (!deniedAuth.ok) {
      expect(deniedAuth.response.status).toBe(403);
    }

    // Create-only taker on /api/mobile/attendance/bulk:
    harness.current.authUser = { id: "u-att-create-only", email: "taker@test.edu" };

    // 1) Cross-tenant student -> 403 TENANT_MISMATCH
    const crossBulk = await bulkPost(
      new NextRequest("https://test.edu/api/mobile/attendance/bulk", {
        method: "POST",
        headers: {
          authorization: "Bearer test-jwt",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          date: today,
          records: [{ student_id: "stu-other", status: "Present" }],
        }),
      })
    );
    expect(crossBulk.status).toBe(403);

    // 2) Future date -> 400 FUTURE_DATE_FORBIDDEN
    const futureBulk = await bulkPost(
      new NextRequest("https://test.edu/api/mobile/attendance/bulk", {
        method: "POST",
        headers: {
          authorization: "Bearer test-jwt",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          date: "2099-12-31",
          records: [{ student_id: "stu-1", status: "Present" }],
        }),
      })
    );
    expect(futureBulk.status).toBe(400);

    // 3) >7d backdate without attendance.approve -> 403
    const oldBulk = await bulkPost(
      new NextRequest("https://test.edu/api/mobile/attendance/bulk", {
        method: "POST",
        headers: {
          authorization: "Bearer test-jwt",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          date: "2025-01-01",
          records: [{ student_id: "stu-1", status: "Present" }],
        }),
      })
    );
    expect(oldBulk.status).toBe(403);

    // 4) Overwriting approved Leave (stu-1 today) -> 403
    const leaveBulk = await bulkPost(
      new NextRequest("https://test.edu/api/mobile/attendance/bulk", {
        method: "POST",
        headers: {
          authorization: "Bearer test-jwt",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          date: today,
          records: [{ student_id: "stu-1", status: "Absent" }],
        }),
      })
    );
    expect(leaveBulk.status).toBe(403);

    // 5) Valid own-tenant non-leave student today -> 201
    const okBulk = await bulkPost(
      new NextRequest("https://test.edu/api/mobile/attendance/bulk", {
        method: "POST",
        headers: {
          authorization: "Bearer test-jwt",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          date: today,
          records: [{ student_id: "stu-2", status: "Present", remarks: "হাজির" }],
        }),
      })
    );
    expect(okBulk.status).toBe(201);
  });
});
