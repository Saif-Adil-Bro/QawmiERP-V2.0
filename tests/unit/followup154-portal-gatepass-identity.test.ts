import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toDhakaDateString } from "@/lib/date-utils";
import {
  resetGatePassCheckoutRateLimitStore,
  GATE_PASS_CHECKOUT_MAX_FAILED_ATTEMPTS,
} from "@/lib/child-safety-utils";
import {
  matchTeacherSalaryRecordsById,
  matchTeacherLibraryLoansById,
} from "@/lib/teacher-identity";

// ---------------------------------------------------------------------------
// Shared controllable mock harness
// ---------------------------------------------------------------------------
const harness = vi.hoisted(() => {
  const defaultState = () => ({
    actor: {
      id: "user-teacher-1",
      email: "teacher1@madrasa.test",
      fullName: "মাওলানা আব্দুল্লাহ",
      phone: "01711000001",
      role: "teacher",
      roles: ["teacher"] as string[],
      permissions: ["attendance.view", "attendance.create", "syllabus.view"] as string[],
      deniedPermissions: [] as string[],
      tenant: "madrasa-1",
      studentId: null as string | null,
      linkedStudentIds: [] as string[],
    },
    teacherScope: {
      teacher: {
        id: "teacher-1",
        first_name: "মাওলানা",
        last_name: "আব্দুল্লাহ",
        designation: "সিনিয়র শিক্ষক",
        salary: 45000,
        nid_number: "1990123456789",
        bank_account: "AC-99887766",
        phone: "01711999999",
      } as Record<string, any> | null,
      staff: null as Record<string, any> | null,
      display: { name: "মাওলানা আব্দুল্লাহ", designation: "সিনিয়র শিক্ষক" },
      keys: ["teacher-1", "user-teacher-1"],
      classes: [{ id: "cls-1", name: "হিফজ বিভাগ" }] as Array<{ id: string; name: string }>,
      inCharge: [] as Array<{ id: string; name: string }>,
      assignments: [
        { class_id: "cls-1", subject_id: "sub-1", subjects: { name: "ফিকহ" } },
      ] as Array<Record<string, any>>,
      meta: {} as Record<string, any>,
    },
    webTeacherEnabled: true,
    guardOverrides: {} as Record<string, boolean>,
    meta: {} as Record<string, any>,
    students: [] as Array<Record<string, any>>,
    classes: [] as Array<Record<string, any>>,
    exams: [] as Array<Record<string, any>>,
    exam_subjects: [] as Array<Record<string, any>>,
    exam_results: [] as Array<Record<string, any>>,
    audit_logs: [] as Array<Record<string, any>>,
    auditLogsQueryError: null as string | null,
    syllabuses: [] as Array<Record<string, any>>,
    dailyClasses: [] as Array<Record<string, any>>,
    emittedAudits: [] as Array<Record<string, any>>,
  });

  const state = defaultState();
  return {
    state,
    reset() {
      Object.assign(state, defaultState());
    },
  };
});

function buildMockDb() {
  const getTable = (table: string): Array<Record<string, any>> => {
    const s = harness.state;
    if (table === "students") return s.students;
    if (table === "classes") return s.classes;
    if (table === "exams") return s.exams;
    if (table === "exam_subjects") return s.exam_subjects;
    if (table === "exam_results") return s.exam_results;
    if (table === "fee_audit_logs" || table === "audit_logs") return s.audit_logs;
    if (table === "users") {
      return [
        {
          id: s.actor.id,
          madrasa_id: s.actor.tenant,
          role: s.actor.role,
          full_name: s.actor.fullName,
          phone: s.actor.phone,
          email: s.actor.email,
          student_id: s.actor.studentId,
        },
      ];
    }
    return [];
  };

  return {
    from(table: string) {
      let mode: "select" | "insert" | "update" | "delete" | "upsert" = "select";
      let writePayload: any = null;
      let countMode = false;
      let headMode = false;
      const eqs: Array<[string, any]> = [];
      const ins: Array<[string, any[]]> = [];
      const likes: Array<[string, string]> = [];
      const gtes: Array<[string, any]> = [];

      const matches = (row: Record<string, any>) => {
        for (const [k, v] of eqs) {
          if (row[k] !== v) return false;
        }
        for (const [k, list] of ins) {
          if (!list.includes(row[k])) return false;
        }
        for (const [k, pat] of likes) {
          const prefix = pat.replace(/%$/, "");
          if (!String(row[k] || "").startsWith(prefix)) return false;
        }
        for (const [k, val] of gtes) {
          if (String(row[k] || "") < String(val)) return false;
        }
        return true;
      };

      const run = (singleMode: "all" | "single" | "maybeSingle") => {
        if (
          (table === "fee_audit_logs" || table === "audit_logs") &&
          mode === "select" &&
          harness.state.auditLogsQueryError
        ) {
          return { data: null, count: null, error: { message: harness.state.auditLogsQueryError } };
        }
        const rows = getTable(table);
        if (mode === "select") {
          const found = rows.filter(matches).map((r) => ({ ...r }));
          if (countMode && headMode) {
            return { data: null, count: found.length, error: null };
          }
          if (singleMode === "single" || singleMode === "maybeSingle") {
            return { data: found[0] || null, error: null };
          }
          return { data: found, count: countMode ? found.length : undefined, error: null };
        }
        if (mode === "insert") {
          const items = Array.isArray(writePayload) ? writePayload : [writePayload];
          const inserted = items.map((item, idx) => ({
            id: item.id || `${table}-${rows.length + idx + 1}`,
            created_at: item.created_at || new Date().toISOString(),
            ...item,
          }));
          rows.push(...inserted);
          if (singleMode === "single" || singleMode === "maybeSingle") {
            return { data: inserted[0] || null, error: null };
          }
          return { data: inserted, error: null };
        }
        if (mode === "upsert") {
          const items = Array.isArray(writePayload) ? writePayload : [writePayload];
          rows.push(...items);
          return { data: items, error: null };
        }
        if (mode === "update") {
          const updated: any[] = [];
          for (let i = 0; i < rows.length; i++) {
            if (matches(rows[i])) {
              rows[i] = { ...rows[i], ...writePayload };
              updated.push({ ...rows[i] });
            }
          }
          if (singleMode === "single" || singleMode === "maybeSingle") {
            return { data: updated[0] || null, error: null };
          }
          return { data: updated, error: null };
        }
        if (mode === "delete") {
          const kept = rows.filter((r) => !matches(r));
          rows.length = 0;
          rows.push(...kept);
          return { data: null, error: null };
        }
        return { data: [], error: null };
      };

      const chain: any = {
        select(_cols?: string, opts?: { count?: string; head?: boolean }) {
          if (mode === "select" || mode === "insert" || mode === "update") {
            if (opts?.count) countMode = true;
            if (opts?.head) headMode = true;
          }
          return chain;
        },
        insert(p: any) {
          mode = "insert";
          writePayload = p;
          return chain;
        },
        upsert(p: any) {
          mode = "upsert";
          writePayload = p;
          return chain;
        },
        update(p: any) {
          mode = "update";
          writePayload = p;
          return chain;
        },
        delete() {
          mode = "delete";
          return chain;
        },
        eq(k: string, v: any) {
          eqs.push([k, v]);
          return chain;
        },
        in(k: string, list: any[]) {
          ins.push([k, list]);
          return chain;
        },
        like(k: string, pat: string) {
          likes.push([k, pat]);
          return chain;
        },
        gte(k: string, v: any) {
          gtes.push([k, v]);
          return chain;
        },
        order() {
          return chain;
        },
        limit() {
          return chain;
        },
        single: async () => run("single"),
        maybeSingle: async () => run("maybeSingle"),
        then(resolve: any, reject: any) {
          return Promise.resolve(run("all")).then(resolve, reject);
        },
      };
      return chain;
    },
  };
}

function buildIdentity() {
  const s = harness.state;
  return {
    db: buildMockDb() as any,
    tenant: s.actor.tenant,
    user: { id: s.actor.id, email: s.actor.email },
    userRow: {
      id: s.actor.id,
      madrasa_id: s.actor.tenant,
      role: s.actor.role,
      full_name: s.actor.fullName,
      phone: s.actor.phone,
      email: s.actor.email,
      student_id: s.actor.studentId,
    },
    perms: {
      profile: {
        primaryRole: s.actor.role,
        linkedStudentIds: s.actor.linkedStudentIds,
        assignedSubjectIds: [],
      },
      summary: {
        effectivePermissions: s.actor.permissions,
        deniedPermissions: s.actor.deniedPermissions,
      },
      roles: s.actor.roles,
      status: "ACTIVE",
    },
  };
}

// ---------------------------------------------------------------------------
// Module Mocks
// ---------------------------------------------------------------------------
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => buildMockDb()),
  createAdminClient: vi.fn(async () => buildMockDb()),
  getAuthUser: vi.fn(async () => ({
    id: harness.state.actor.id,
    email: harness.state.actor.email,
  })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => buildMockDb()),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async (payload: any) => {
    harness.state.emittedAudits.push(payload);
    return { success: true, storage: "sql", id: `audit-${harness.state.emittedAudits.length}` };
  }),
}));

vi.mock("@/lib/action-authorization", async (orig) => {
  const actual = await orig<typeof import("@/lib/action-authorization")>();
  return {
    ...actual,
    writeGuard: vi.fn(async (moduleKey: string) => {
      const s = harness.state;
      const role = s.actor.role.toLowerCase();
      let allowed: boolean;
      if (moduleKey in s.guardOverrides) {
        allowed = s.guardOverrides[moduleKey];
      } else {
        const policy = (actual.MODULE_POLICIES as Record<string, any>)[moduleKey] || {};
        const denied = (policy.denyRoles || []).includes(role);
        const byRole = (policy.roles || []).includes(role);
        const byPerm = (policy.permissions || []).some(
          (p: string) => s.actor.permissions.includes(p) && !s.actor.deniedPermissions.includes(p)
        );
        allowed = !denied && (byRole || byPerm);
      }

      if (!allowed) {
        return {
          allowed: false,
          error: "অনুমতি নেই।",
          fallback: { error: "অনুমতি নেই।" },
          errorCode: "FORBIDDEN",
        };
      }
      return {
        allowed: true,
        userId: s.actor.id,
        user: { id: s.actor.id, email: s.actor.email },
        madrasaId: s.actor.tenant,
        actorName: s.actor.fullName,
        actorEmail: s.actor.email,
        actorRole: s.actor.role,
        roles: s.actor.roles,
        permissions: s.actor.permissions,
        deniedPermissions: s.actor.deniedPermissions,
        logAudit: async (payload: any) => {
          harness.state.emittedAudits.push(payload);
          return { success: true, storage: "sql" as const, id: `audit-${harness.state.emittedAudits.length}` };
        },
      };
    }),
  };
});

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async () => harness.state.meta),
  getMadrasaMetadataWithRevision: vi.fn(async () => ({
    meta: harness.state.meta,
    revision: 1,
  })),
  saveMadrasaMetadata: vi.fn(async (_madrasaId: string, meta: any) => {
    harness.state.meta = meta;
    return true;
  }),
}));

vi.mock("@/lib/syllabus-server", () => ({
  getMadrasaSyllabuses: vi.fn(async () => harness.state.syllabuses),
  getMadrasaSyllabusesWithRevision: vi.fn(async () => ({
    syllabuses: harness.state.syllabuses,
    revision: 1,
  })),
  saveMadrasaSyllabuses: vi.fn(async (_madrasaId: string, list: any[]) => {
    harness.state.syllabuses = list;
    return true;
  }),
  getMadrasaDailyClasses: vi.fn(async () => harness.state.dailyClasses),
  getMadrasaDailyClassesWithRevision: vi.fn(async () => ({
    dailyClasses: harness.state.dailyClasses,
    revision: 1,
  })),
  saveMadrasaDailyClasses: vi.fn(async (_madrasaId: string, list: any[]) => {
    harness.state.dailyClasses = list;
    return true;
  }),
  getMadrasaSyllabusStateWithRevision: vi.fn(async () => ({
    syllabuses: harness.state.syllabuses,
    dailyClasses: harness.state.dailyClasses,
    revision: 1,
  })),
  saveMadrasaSyllabusState: vi.fn(
    async (_madrasaId: string, state: { syllabuses?: any[]; daily_classes?: any[] }) => {
      if (Array.isArray(state.syllabuses)) harness.state.syllabuses = state.syllabuses;
      if (Array.isArray(state.daily_classes)) harness.state.dailyClasses = state.daily_classes;
      return true;
    }
  ),
}));

vi.mock("@/lib/portal/identity", async (orig) => {
  const actual = await orig<typeof import("@/lib/portal/identity")>();
  return {
    ...actual,
    webIdentity: vi.fn(async () => buildIdentity()),
    webTeacher: vi.fn(async () => {
      if (!harness.state.webTeacherEnabled) return null;
      const i = buildIdentity();
      if (!actual.hasRole(i as any, ["teacher", "hifz_teacher", "hifz_supervisor", "ustad"])) {
        return null;
      }
      return {
        i,
        scope: { ...harness.state.teacherScope, meta: harness.state.meta },
      };
    }),
    teacherScope: vi.fn(async () => ({ ...harness.state.teacherScope, meta: harness.state.meta })),
    teacherSchedule: vi.fn(async () => ({
      teacherId: harness.state.teacherScope.teacher?.id || "",
      assignedSubjects: [],
      inChargeClasses: [],
      routines: [],
      routineUnavailable: false,
    })),
    teacherStudents: vi.fn(async (_i: any, scope: any, classIds?: string[]) => {
      const allowed = new Set(
        (classIds || scope.classes.map((c: any) => c.id)).filter((id: string) =>
          scope.classes.some((c: any) => c.id === id)
        )
      );
      return harness.state.students.filter(
        (st) => st.madrasa_id === harness.state.actor.tenant && allowed.has(st.class_id)
      );
    }),
    linkedStudents: vi.fn(async (_i: any, requested?: string | null) => {
      const linked = new Set(
        [harness.state.actor.studentId, ...harness.state.actor.linkedStudentIds].filter(Boolean)
      );
      const students = harness.state.students.filter(
        (st) => st.madrasa_id === harness.state.actor.tenant && linked.has(st.id)
      );
      const child = requested
        ? students.find((st) => st.id === requested) || null
        : students[0] || null;
      return { students, child, meta: harness.state.meta };
    }),
  };
});

vi.mock("@/lib/portal/queries", async (orig) => {
  const actual = await orig<typeof import("@/lib/portal/queries")>();
  return {
    ...actual,
    rows: vi.fn(async (fn: any) => {
      const res = await fn();
      return res?.data || [];
    }),
    childLogs: vi.fn(async () => []),
    notices: vi.fn(async () => []),
    routines: vi.fn(async () => []),
  };
});

vi.mock("@/lib/portal/cohort", () => ({
  examCohort: vi.fn(async () => (s: any) => ({ class_id: s.class_id })),
}));

vi.mock("@/lib/portal/exams", () => ({
  examCohort: vi.fn(async () => (s: any) => ({ class_id: s.class_id })),
  portalExams: vi.fn(async () => []),
  studentExam: vi.fn(async () => ({ summary: {}, merit: {}, rawResults: [] })),
  examReport: vi.fn(async () => []),
  published: vi.fn(() => false),
}));

vi.mock("@/lib/portal/ledger", () => ({
  studentLedger: vi.fn(async () => ({
    fees: [],
    payments: [],
    discounts: [],
    total_paid: 0,
    total_due: 0,
  })),
}));

vi.mock("@/lib/hifz/read", () => ({
  readHifz: vi.fn(async () => ({
    hifz_logs: [],
    hifz_profiles: [],
    hifz_weekly_sabina: [],
    hifz_special_sabina: [],
  })),
}));

vi.mock("@/lib/student-health/portal", () => ({
  familyHealth: vi.fn(async () => ({ health_records: [], emergency_phone: "" })),
}));

vi.mock("@/lib/lock-guards", () => ({
  assertExamUnlocked: vi.fn(async () => ({ locked: false })),
  withExamLocks: vi.fn(async (_tenant: string, exams: any[]) => exams),
}));

vi.mock("@/lib/structured-config", () => ({
  getStructuredExamSetting: vi.fn(async () => ({ value: null })),
  saveStructuredExamSetting: vi.fn(async () => ({ success: true })),
  getExamSettingsBundle: vi.fn(async () => ({ subjectSubParts: {}, resultSubPartMarks: {} })),
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: vi.fn(async () => harness.state.actor.tenant),
  getClasses: vi.fn(async () => harness.state.classes),
}));

vi.mock("@/app/actions/sms", () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Imports under test (after mocks)
// ---------------------------------------------------------------------------
import {
  getTeacherTodayGatePasses,
  getTodayGatePasses,
  verifyAndCheckoutGatePassAsTeacher,
  saveAuthorizedPickups,
  saveStudentHealthProfile,
  getStudentSafetyAndHealth,
} from "@/app/actions/child-safety";
import {
  createParentFeedback,
  updateParentFeedbackStatus,
  deleteParentFeedback,
} from "@/app/actions/parent-communication";
import { verifyRoster } from "@/lib/portal/teacher-entry";
import { saveExamMarks } from "@/app/actions/exams";
import { saveAssignment, deleteAssignment } from "@/app/actions/assignments";
import {
  saveSyllabusAction,
  updateSyllabusSettingsAction,
  deleteDailyClassRecordAction,
} from "@/app/actions/syllabus";
import { portalSnapshot } from "@/lib/portal/snapshot";
import { GET as portalSnapshotGet } from "@/app/api/portal/snapshot/route";

const REPO_ROOT = process.cwd();
function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

describe("FOLLOWUP154 — Portal Scope, Gate-Pass, Identity, Operations & Projections", () => {
  beforeEach(() => {
    harness.reset();
    resetGatePassCheckoutRateLimitStore();
    const today = toDhakaDateString();

    harness.state.classes = [
      { id: "cls-1", madrasa_id: "madrasa-1", name: "হিফজ বিভাগ" },
      { id: "cls-2", madrasa_id: "madrasa-1", name: "কিতাব বিভাগ" },
    ];
    harness.state.students = [
      {
        id: "stu-c1",
        madrasa_id: "madrasa-1",
        class_id: "cls-1",
        first_name: "আহমদ",
        last_name: "হোসাইন",
        roll_number: "1",
        guardian_name: "আব্দুর রহমান",
        guardian_phone: "01711223344",
        internal_notes: "SECRET_ADMIN_NOTE",
        portal_password: "plaintext-should-never-leak",
      },
      {
        id: "stu-c2",
        madrasa_id: "madrasa-1",
        class_id: "cls-2",
        first_name: "বকর",
        last_name: "আলী",
        roll_number: "2",
        guardian_name: "করিম উদ্দিন",
        guardian_phone: "01899887766",
      },
    ];
    harness.state.meta = {
      gate_passes: [
        {
          id: "gp-1",
          studentId: "stu-c1",
          studentName: "আহমদ হোসাইন",
          className: "হিফজ বিভাগ",
          date: today,
          passCode: "GP-1234",
          pickupPersonName: "আব্দুর রহমান",
          pickupPersonRelation: "পিতা",
          pickupPersonPhone: "01711223344",
          studentPhoto: "https://cdn.example/stu-c1.jpg",
          status: "WAITING",
          createdAt: new Date().toISOString(),
        },
        {
          id: "gp-2",
          studentId: "stu-c2",
          studentName: "বকর আলী",
          className: "কিতাব বিভাগ",
          date: today,
          passCode: "GP-9876",
          pickupPersonName: "করিম উদ্দিন",
          pickupPersonRelation: "পিতা",
          pickupPersonPhone: "01899887766",
          studentPhoto: "https://cdn.example/stu-c2.jpg",
          status: "WAITING",
          createdAt: new Date().toISOString(),
        },
      ],
      authorized_pickups: {
        "stu-c1": [
          { id: "pk-1", name: "আব্দুর রহমান", relation: "পিতা", phone: "01711223344", isPrimary: true },
        ],
        "stu-c2": [
          { id: "pk-2", name: "করিম উদ্দিন", relation: "পিতা", phone: "01899887766", isPrimary: true },
        ],
      },
      kids_health_profiles: {
        "stu-c1": {
          bloodGroup: "O+",
          foodAllergies: ["চিংড়ি"],
          chronicConditions: [],
          regularMedications: "",
          emergencyDoctorPhone: "01711000999",
          specialInstructions: "",
        },
        "stu-c2": {
          bloodGroup: "A+",
          foodAllergies: [],
          chronicConditions: [],
          regularMedications: "",
          emergencyDoctorPhone: "01899000111",
          specialInstructions: "",
        },
      },
      assignments: [],
    };
  });

  // =========================================================================
  // PART A — Gate Pass Scope, Checkout & Brute-Force Lockout
  // =========================================================================
  describe("Part A — Gate pass scope, checkout guard, masked audit & lockout", () => {
    it("restricted teacher never sees another jamaat's gate pass code, phone, or photo via getTeacherTodayGatePasses or getTodayGatePasses", async () => {
      const teacherPasses = await getTeacherTodayGatePasses();
      expect(teacherPasses.map((p) => p.id)).toEqual(["gp-1"]);
      expect(JSON.stringify(teacherPasses)).not.toContain("GP-9876");
      expect(JSON.stringify(teacherPasses)).not.toContain("01899887766");
      expect(JSON.stringify(teacherPasses)).not.toContain("stu-c2.jpg");

      const dashboardPasses = await getTodayGatePasses();
      expect(dashboardPasses.map((p) => p.id)).toEqual(["gp-1"]);
      expect(JSON.stringify(dashboardPasses)).not.toContain("GP-9876");
    });

    it("blocks restricted teacher from checking out another jamaat's pass, allows own jamaat with masked phone audit, and locks out after 5 failed attempts", async () => {
      // Attempt checkout of other jamaat pass -> denied
      const crossClassRes = await verifyAndCheckoutGatePassAsTeacher("GP-9876");
      expect(crossClassRes.success).toBe(false);
      expect(harness.state.meta.gate_passes.find((p: any) => p.id === "gp-2").status).toBe("WAITING");

      // Checkout own jamaat pass -> succeeds + audit masks phone
      const ownRes = await verifyAndCheckoutGatePassAsTeacher("GP-1234");
      expect(ownRes.success).toBe(true);
      const checkoutAudit = harness.state.emittedAudits.find((a) => a.action === "GATE_PASS_CHECKED_OUT");
      expect(checkoutAudit).toBeTruthy();
      expect(JSON.stringify(checkoutAudit)).not.toContain("01711223344");

      // Brute-force lockout after GATE_PASS_CHECKOUT_MAX_FAILED_ATTEMPTS invalid codes
      resetGatePassCheckoutRateLimitStore();
      harness.state.meta.gate_passes[0].status = "WAITING";
      for (let attempt = 1; attempt <= GATE_PASS_CHECKOUT_MAX_FAILED_ATTEMPTS; attempt++) {
        const failRes = await verifyAndCheckoutGatePassAsTeacher(`GP-000${attempt}`);
        expect(failRes.success).toBe(false);
      }
      const lockAudit = harness.state.emittedAudits.find((a) => a.action === "GATE_PASS_CHECKOUT_LOCKED");
      expect(lockAudit).toBeTruthy();

      // Even a valid pass code is rejected while locked out
      const lockedRes = await verifyAndCheckoutGatePassAsTeacher("GP-1234");
      expect(lockedRes.success).toBe(false);
      expect(lockedRes.error).toContain("লক করা হয়েছে");
    });

    it("TeacherGateDutyPage delegates to getTeacherTodayGatePasses instead of raw meta.gate_passes", () => {
      const gatePageSrc = readRepoFile("app/teacher-portal/gate/page.tsx");
      expect(gatePageSrc).toContain("getTeacherTodayGatePasses");
      expect(gatePageSrc).not.toContain("meta.gate_passes");
    });
  });

  // =========================================================================
  // PART B — Authorized Pickups & Student Health Profile
  // =========================================================================
  describe("Part B — Pickup & health approve/manage tier, validation, audit & read-only teacher scope", () => {
    it("blocks regular teacher from mutating authorized pickups or health profile, while allowing read-only own-jamaat access", async () => {
      const pickupMut = await saveAuthorizedPickups("stu-c1", [
        { id: "p-x", name: "হ্যাকার", relation: "অজানা", phone: "01711223344" },
      ]);
      expect(pickupMut.success).toBe(false);

      const healthMut = await saveStudentHealthProfile("stu-c1", {
        bloodGroup: "O+",
        foodAllergies: [],
        chronicConditions: [],
        regularMedications: "",
        emergencyDoctorPhone: "01711223344",
        dietaryRestrictions: "",
      });
      expect(healthMut.success).toBe(false);

      // Own jamaat read-only succeeds
      const ownRead = await getStudentSafetyAndHealth("stu-c1");
      expect(ownRead.authorizedPickups.length).toBe(1);
      expect(ownRead.healthProfile.bloodGroup).toBe("O+");

      // Other jamaat read denied (returns empty default)
      const otherRead = await getStudentSafetyAndHealth("stu-c2");
      expect(otherRead.authorizedPickups).toEqual([]);
      expect(otherRead.healthProfile.bloodGroup).toBeUndefined();
    });

    it("approve/manage tier validates allowlist, rejects dangerous URLs, and writes masked-phone audit logs", async () => {
      harness.state.actor.role = "admin";
      harness.state.actor.roles = ["admin"];
      harness.state.actor.permissions = ["attendance.approve"];

      const badUrlRes = await saveAuthorizedPickups("stu-c1", [
        {
          id: "pk-bad",
          name: "মামা",
          relation: "মামা",
          phone: "01755667788",
          photoUrl: "javascript:alert(1)",
        },
      ]);
      expect(badUrlRes.success).toBe(false);

      const goodPickupRes = await saveAuthorizedPickups("stu-c1", [
        {
          id: "pk-ok",
          name: "মামা করিম",
          relation: "মামা",
          phone: "01755667788",
          photoUrl: "https://cdn.example/mama.jpg",
          ...({ injectedField: "drop-me" } as any),
        },
      ]);
      expect(goodPickupRes.success).toBe(true);
      expect((goodPickupRes.data?.[0] as any)?.injectedField).toBeUndefined();
      const pickupAudit = harness.state.emittedAudits.find(
        (a) => a.action === "AUTHORIZED_PICKUPS_UPDATED"
      );
      expect(pickupAudit).toBeTruthy();
      expect(JSON.stringify(pickupAudit)).not.toContain("01755667788");

      const badBloodRes = await saveStudentHealthProfile("stu-c1", {
        bloodGroup: "INVALID-BG",
        foodAllergies: [],
        chronicConditions: [],
        regularMedications: "",
        emergencyDoctorPhone: "01799001122",
        dietaryRestrictions: "",
      });
      expect(badBloodRes.success).toBe(false);

      const goodHealthRes = await saveStudentHealthProfile("stu-c1", {
        bloodGroup: "B+",
        foodAllergies: ["বাদাম"],
        chronicConditions: [],
        regularMedications: "ইনহেলার",
        emergencyDoctorPhone: "01799001122",
        dietaryRestrictions: "জরুরি যোগাযোগ",
      });
      expect(goodHealthRes.success).toBe(true);
      const healthAudit = harness.state.emittedAudits.find(
        (a) => a.action === "STUDENT_HEALTH_PROFILE_UPDATED"
      );
      expect(healthAudit).toBeTruthy();
      expect(JSON.stringify(healthAudit)).not.toContain("01799001122");
    });
  });

  // =========================================================================
  // PART C — Strict ID-Only Teacher Identity Matching
  // =========================================================================
  describe("Part C — Same-name teachers never see each other's salary or library records", () => {
    it("matches salary and library loans strictly by ID and never falls back to name equality", () => {
      const salaryRecords = [
        { id: "sal-1", staff_id: "teacher-1", staff_name: "মাওলানা আব্দুল্লাহ", net_salary: 25000 },
        { id: "sal-2", staff_id: "teacher-2", staff_name: "মাওলানা আব্দুল্লাহ", net_salary: 40000 },
        { id: "sal-name-only", staff_name: "মাওলানা আব্দুল্লাহ", net_salary: 35000 },
      ];
      const matchedSalaries = matchTeacherSalaryRecordsById(salaryRecords, ["teacher-1", "user-teacher-1"]);
      expect(matchedSalaries.map((r) => r.id)).toEqual(["sal-1"]);

      const libraryLoans = [
        { id: "loan-1", borrower_id: "teacher-1", borrower_name: "মাওলানা আব্দুল্লাহ", book_title: "বুখারী" },
        { id: "loan-2", borrower_id: "teacher-2", borrower_name: "মাওলানা আব্দুল্লাহ", book_title: "মুসলিম" },
        { id: "loan-name-only", borrower_name: "মাওলানা আব্দুল্লাহ", book_title: "তিরমিযী" },
      ];
      const matchedLoans = matchTeacherLibraryLoansById(libraryLoans, ["teacher-1", "user-teacher-1"]);
      expect(matchedLoans.map((l) => l.id)).toEqual(["loan-1"]);

      // Verify profile page uses strict ID helpers and no name-fallback
      const profileSrc = readRepoFile("app/teacher-portal/profile/page.tsx");
      expect(profileSrc).toContain("matchTeacherSalaryRecordsById");
      expect(profileSrc).toContain("matchTeacherLibraryLoansById");
      expect(profileSrc).not.toContain("staff_name === teacherName");
      expect(profileSrc).not.toContain("borrower_name === teacherName");
    });
  });

  // =========================================================================
  // PART D — Parent Feedback Hardening
  // =========================================================================
  describe("Part D — Feedback scope, staff recording, fail-closed rate limit, delete & status audit", () => {
    it("blocks portal user from submitting for unlinked child and derives student/guardian fields from server", async () => {
      harness.state.actor.id = "parent-1";
      harness.state.actor.role = "parent";
      harness.state.actor.roles = ["parent"];
      harness.state.actor.fullName = "আব্দুর রহমান";
      harness.state.actor.phone = "01711223344";
      harness.state.actor.studentId = "stu-c1";
      harness.state.actor.linkedStudentIds = ["stu-c1"];

      // Unlinked child rejected
      const unlinkedRes = await createParentFeedback({
        action_type: "COMPLAINT",
        category: "সাধারণ",
        subject: "অন্য ছাত্র",
        description: "চেষ্টা",
        student_id: "stu-c2",
        guardian_name: "আব্দুর রহমান",
        guardian_phone: "01711223344",
      });
      expect(unlinkedRes.error).toBeTruthy();

      // Linked child succeeds, ignores spoofed student_name / guardian_name / guardian_phone
      const linkedRes = await createParentFeedback({
        action_type: "SUGGESTION",
        category: "শিক্ষা",
        subject: "দরস পরামর্শ",
        description: "নিয়মিত তদারকি চাই",
        student_id: "stu-c1",
        student_name: "নকল ছাত্র",
        guardian_name: "নকল অভিভাবক",
        guardian_phone: "01999999999",
      });
      expect(linkedRes.success).toBe(true);
      const saved = harness.state.audit_logs[0];
      const savedDetails = JSON.parse(saved.details);
      expect(savedDetails.student_id).toBe("stu-c1");
      expect(savedDetails.student_name).toBe("আহমদ হোসাইন");
      expect(savedDetails.guardian_name).toBe("আব্দুর রহমান");
      expect(savedDetails.guardian_phone).toBe("01711223344");
      expect(savedDetails.created_by_user_id).toBe("parent-1");
    });

    it("records staff feedback as staff (never Parent), rejects invalid enum/length, and fails closed on rate-limit DB error", async () => {
      harness.state.actor.id = "staff-1";
      harness.state.actor.role = "office_staff";
      harness.state.actor.roles = ["office_staff"];
      harness.state.actor.fullName = "অফিস সেক্রেটারি";

      // Invalid action_type rejected
      const badEnum = await createParentFeedback({
        action_type: "HACKED" as any,
        category: "সাধারণ",
        subject: "টেস্ট",
        description: "বর্ণনা",
        guardian_name: "অভিভাবক",
        guardian_phone: "01711223344",
      });
      expect(badEnum.error).toBeTruthy();

      // Oversized description rejected
      const tooLong = await createParentFeedback({
        action_type: "GENERAL",
        category: "সাধারণ",
        subject: "টেস্ট",
        description: "ক".repeat(2500),
        guardian_name: "অভিভাবক",
        guardian_phone: "01711223344",
      });
      expect(tooLong.error).toBeTruthy();

      // Rate-limit DB error fails closed
      harness.state.auditLogsQueryError = "db timeout";
      const rateErr = await createParentFeedback({
        action_type: "GENERAL",
        category: "সাধারণ",
        subject: "টেস্ট",
        description: "বর্ণনা",
        guardian_name: "অভিভাবক",
        guardian_phone: "01711223344",
      });
      expect(rateErr.error).toBeTruthy();
      harness.state.auditLogsQueryError = null;

      // Valid staff submission recorded as staff, NEVER "Parent"
      const staffRes = await createParentFeedback({
        action_type: "GENERAL",
        category: "অফিস",
        subject: "অফিস নোট",
        description: "অভিভাবকের কল রেকর্ড",
        student_id: "stu-c1",
        guardian_name: "অভিভাবক",
        guardian_phone: "01711223344",
      });
      expect(staffRes.success).toBe(true);
      const saved = harness.state.audit_logs[harness.state.audit_logs.length - 1];
      const savedDetails = JSON.parse(saved.details);
      expect(savedDetails.is_staff_submission).toBe(true);
      expect(savedDetails.submitted_by_role).toBe("office_staff");
      expect(saved.user_role).toBe("office_staff");
      expect(saved.user_role).not.toBe("Parent");
    });

    it("deleteParentFeedback rejects same-phone non-creator portal user and updateParentFeedbackStatus derives responded_by from server with audit", async () => {
      harness.state.audit_logs.push({
        id: "fb-1",
        madrasa_id: "madrasa-1",
        action: "PARENT_FEEDBACK_COMPLAINT",
        details: JSON.stringify({
          subject: "অভিযোগ",
          description: "বিবরণ",
          student_id: "stu-c1",
          guardian_phone: "01711223344",
          created_by_user_id: "parent-owner",
          status: "PENDING",
        }),
        created_at: new Date().toISOString(),
      });

      // Another parent with the SAME phone cannot delete (phone-matching fallback removed)
      harness.state.actor.id = "parent-other";
      harness.state.actor.role = "parent";
      harness.state.actor.roles = ["parent"];
      harness.state.actor.phone = "01711223344";
      const badDelete = await deleteParentFeedback("fb-1");
      expect(badDelete.error).toBeTruthy();
      expect(harness.state.audit_logs.length).toBe(1);

      // Staff status update derives responded_by from server (ignores spoofed client responded_by) + audits
      harness.state.actor.id = "admin-1";
      harness.state.actor.role = "admin";
      harness.state.actor.roles = ["admin"];
      harness.state.actor.fullName = "মুহতামিম সাহেব";
      const statusRes = await updateParentFeedbackStatus({
        id: "fb-1",
        status: "RESOLVED",
        official_response: "সমাধান করা হয়েছে",
        responded_by: "স্পুফড নাম",
      });
      expect(statusRes.success).toBe(true);
      const updatedDetails = JSON.parse(harness.state.audit_logs[0].details);
      expect(updatedDetails.responded_by).toBe("মুহতামিম সাহেব");
      expect(updatedDetails.responded_by_user_id).toBe("admin-1");
      const statusAudit = harness.state.emittedAudits.find(
        (a) => a.action === "PARENT_FEEDBACK_STATUS_UPDATED"
      );
      expect(statusAudit).toBeTruthy();
      expect(JSON.stringify(statusAudit)).not.toContain("01711223344");

      // Creator CAN delete own feedback
      harness.state.actor.id = "parent-owner";
      harness.state.actor.role = "parent";
      harness.state.actor.roles = ["parent"];
      const okDelete = await deleteParentFeedback("fb-1");
      expect(okDelete.success).toBe(true);
      expect(harness.state.audit_logs.length).toBe(0);
    });
  });

  // =========================================================================
  // PART E — Operations (verifyRoster, saveExamMarks, Assignments & Syllabus)
  // =========================================================================
  describe("Part E — Operations scope & permissions", () => {
    it("verifyRoster denies tenant-wide check for non-staff roles and unlinked teachers, allows staff tier", async () => {
      // Librarian (non-staff academic role) denied tenant-wide
      harness.state.actor.role = "librarian";
      harness.state.actor.roles = ["librarian"];
      harness.state.actor.permissions = ["library.manage"];
      expect(await verifyRoster("madrasa-1", [{ student_id: "stu-c2" }])).toBe(false);

      // Unlinked teacher (webTeacher returns null) NEVER falls through to tenant-wide
      harness.state.actor.role = "teacher";
      harness.state.actor.roles = ["teacher"];
      harness.state.webTeacherEnabled = false;
      expect(await verifyRoster("madrasa-1", [{ student_id: "stu-c2" }])).toBe(false);

      // Linked teacher limited strictly to assigned class cls-1 (cannot verify cls-2 student)
      harness.state.webTeacherEnabled = true;
      expect(await verifyRoster("madrasa-1", [{ student_id: "stu-c1" }])).toBe(true);
      expect(await verifyRoster("madrasa-1", [{ student_id: "stu-c2" }])).toBe(false);

      // Admin staff tier allowed tenant-wide
      harness.state.actor.role = "admin";
      harness.state.actor.roles = ["admin"];
      expect(await verifyRoster("madrasa-1", [{ student_id: "stu-c1" }, { student_id: "stu-c2" }])).toBe(true);
    });

    it("saveExamMarks requires exam_subjects setup for ALL callers including admin", async () => {
      harness.state.actor.role = "admin";
      harness.state.actor.roles = ["admin"];
      harness.state.exams = [{ id: "exam-1", madrasa_id: "madrasa-1", title: "সাময়িক" }];
      harness.state.exam_subjects = []; // no setup!

      const res = await saveExamMarks(
        "exam-1",
        "হিদায়া",
        [{ student_id: "stu-c1", marks_obtained: 80, total_marks: 100 }],
        "cls-1"
      );
      expect("error" in res && res.error).toBeTruthy();
      expect(harness.state.exam_results.length).toBe(0);

      // Once exam_subjects is configured, admin save succeeds
      harness.state.exam_subjects = [
        { id: "es-1", madrasa_id: "madrasa-1", exam_id: "exam-1", class_id: "cls-1", subject_name: "হিদায়া", total_marks: 100 },
      ];
      const okRes = await saveExamMarks(
        "exam-1",
        "হিদায়া",
        [{ student_id: "stu-c1", marks_obtained: 80, total_marks: 100 }],
        "cls-1"
      );
      expect(okRes).toEqual({ success: true, clearedCount: 0 });
    });

    it("assignments enforce teacher subject scope, ownership on delete, and safe image URLs; syllabus admin writes block office_staff/teacher", async () => {
      // Teacher assigned only "ফিকহ" in cls-1 cannot create assignment for "হাদীস"
      const wrongSubRes = await saveAssignment({
        title: "হাদীস পড়া",
        type: "HOMEWORK",
        target_type: "CLASS",
        class_id: "cls-1",
        class_name: "হিফজ বিভাগ",
        subject_name: "হাদীস",
        description: "মুখস্থ",
        assigned_date: toDhakaDateString(),
      });
      expect(wrongSubRes.error).toBeTruthy();

      // Dangerous image URL rejected
      const badImgRes = await saveAssignment({
        title: "ফিকহ পড়া",
        type: "HOMEWORK",
        target_type: "CLASS",
        class_id: "cls-1",
        class_name: "হিফজ বিভাগ",
        subject_name: "ফিকহ",
        description: "মুখস্থ",
        image_urls: ["javascript:alert(1)"],
        assigned_date: toDhakaDateString(),
      });
      expect(badImgRes.error).toBeTruthy();

      // Teacher cannot delete another teacher's assignment in same class
      harness.state.meta.assignments = [
        {
          id: "asg-other",
          madrasa_id: "madrasa-1",
          title: "অন্য শিক্ষকের পড়া",
          type: "HOMEWORK",
          target_type: "CLASS",
          class_id: "cls-1",
          class_name: "হিফজ বিভাগ",
          teacher_id: "teacher-other",
          teacher_name: "অন্য শিক্ষক",
          status: "ACTIVE",
          created_at: new Date().toISOString(),
          assigned_date: toDhakaDateString(),
          description: "",
        },
      ];
      const delOther = await deleteAssignment("asg-other");
      expect(delOther.error).toBeTruthy();
      expect(harness.state.meta.assignments.length).toBe(1);

      // Syllabus admin mutations require syllabusAdmin (office_staff denied!)
      harness.state.actor.role = "office_staff";
      harness.state.actor.roles = ["office_staff"];
      harness.state.actor.permissions = [];
      harness.state.syllabuses = [
        { id: "syl-1", madrasa_id: "madrasa-1", class_id: "cls-1", subject_id: "sub-1", revision_interval_days: 7 },
      ];
      harness.state.dailyClasses = [
        { id: "dc-1", madrasa_id: "madrasa-1", class_id: "cls-1", date: toDhakaDateString() },
      ];

      expect((await saveSyllabusAction({ class_id: "cls-1", subject_name: "ফিকহ" })).success).toBe(false);
      expect((await updateSyllabusSettingsAction("syl-1", 10)).success).toBe(false);
      expect((await deleteDailyClassRecordAction("dc-1")).success).toBe(false);
    });
  });

  // =========================================================================
  // PART F — Portal Projections & Out-of-Scope 403 Enforcement
  // =========================================================================
  describe("Part F — Portal payload projections and 403 on out-of-scope requests", () => {
    it("returns HTTP 403 on out-of-scope student_id or class_id in /api/portal/snapshot and strips sensitive fields", async () => {
      // Student requesting unlinked child -> 403
      harness.state.actor.id = "parent-1";
      harness.state.actor.role = "parent";
      harness.state.actor.roles = ["parent"];
      harness.state.actor.studentId = "stu-c1";
      harness.state.actor.linkedStudentIds = ["stu-c1"];

      const unlinkedRes = await portalSnapshotGet(
        new Request("https://stage.example.test/api/portal/snapshot?portal=student&student_id=stu-c2")
      );
      expect(unlinkedRes.status).toBe(403);
      expect(unlinkedRes.headers.get("cache-control")).toBe("private, no-store");

      // Linked child succeeds and strips internal/credential keys
      const linkedRes = await portalSnapshotGet(
        new Request("https://stage.example.test/api/portal/snapshot?portal=student&student_id=stu-c1")
      );
      expect(linkedRes.status).toBe(200);
      const linkedBody = await linkedRes.json();
      expect(linkedBody.data.active_student.id).toBe("stu-c1");
      expect(linkedBody.data.active_student.internal_notes).toBeUndefined();
      expect(linkedBody.data.active_student.portal_password).toBeUndefined();

      // Teacher requesting unassigned class_id -> 403
      harness.state.actor.id = "user-teacher-1";
      harness.state.actor.role = "teacher";
      harness.state.actor.roles = ["teacher"];
      const badClassRes = await portalSnapshotGet(
        new Request("https://stage.example.test/api/portal/snapshot?portal=teacher&class_id=cls-2")
      );
      expect(badClassRes.status).toBe(403);

      // Teacher snapshot strips salary, NID, bank_account, and personal phone from teacher object
      const teacherSnap = await portalSnapshot(buildIdentity() as any, "teacher");
      expect(teacherSnap).toBeTruthy();
      expect((teacherSnap as any).teacher.salary).toBeUndefined();
      expect((teacherSnap as any).teacher.nid_number).toBeUndefined();
      expect((teacherSnap as any).teacher.bank_account).toBeUndefined();
      expect((teacherSnap as any).teacher.phone).toBeUndefined();
      expect((teacherSnap as any).profile.teacher.salary).toBeUndefined();
    });

    it("portal and teacher-portal layouts project minimal user/userData instead of forwarding raw identity.user or ...identity.userRow", () => {
      const portalLayout = readRepoFile("app/portal/layout.tsx");
      const teacherLayout = readRepoFile("app/teacher-portal/layout.tsx");
      expect(portalLayout).not.toContain("user={identity.user}");
      expect(portalLayout).not.toContain("...identity.userRow");
      expect(teacherLayout).not.toContain("user={identity.user}");
      expect(teacherLayout).not.toContain("...identity.userRow");
    });
  });
});
