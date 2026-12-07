import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildStudentIdContext,
  getStudentIdNumber,
} from "@/lib/student-utils";
import {
  buildNonCurrentSessionBadgeContext,
  getStudentNonCurrentSessionBadge,
} from "@/lib/admission-session";
import { hydrateStudentWithMetadata } from "@/lib/sessions";

const mocks = vi.hoisted(() => ({
  webIdentity: vi.fn(),
  webTeacher: vi.fn(),
  hasRole: vi.fn(),
  linkedStudents: vi.fn(),
  teacherStudents: vi.fn(),
  rows: vi.fn(),
  getUserDataAccessScope: vi.fn(),
  getCurrentUserMaskingContext: vi.fn(),
  maskStudentSensitiveFields: vi.fn((s: any) => s),
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
  getAuthUser: vi.fn(),
  getWebAppSession: vi.fn(),
  getMadrasaMetadata: vi.fn(),
  saveMadrasaMetadata: vi.fn(),
  getDisplayMadrasaPrefixById: vi.fn(),
  getMadrasaShowStudentIdPrefixById: vi.fn(),
  getModuleClassScope: vi.fn(),
  requirePermission: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/portal/identity", () => ({
  webIdentity: mocks.webIdentity,
  webTeacher: mocks.webTeacher,
  hasRole: mocks.hasRole,
  linkedStudents: mocks.linkedStudents,
  teacherStudents: mocks.teacherStudents,
}));

vi.mock("@/lib/portal/queries", () => ({
  rows: mocks.rows,
}));

vi.mock("@/lib/data-access-guards", () => ({
  getUserDataAccessScope: mocks.getUserDataAccessScope,
  getCurrentUserMaskingContext: mocks.getCurrentUserMaskingContext,
  maskStudentSensitiveFields: mocks.maskStudentSensitiveFields,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
  createAdminClient: mocks.createAdminClient,
  getAuthUser: mocks.getAuthUser,
  getWebAppSession: mocks.getWebAppSession,
}));

vi.mock("@/lib/sessions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessions")>();
  return {
    ...actual,
    getMadrasaMetadata: mocks.getMadrasaMetadata,
    saveMadrasaMetadata: mocks.saveMadrasaMetadata,
  };
});

vi.mock("@/lib/madrasa-prefix-server", () => ({
  getMadrasaPrefixById: mocks.getDisplayMadrasaPrefixById,
  getDisplayMadrasaPrefixById: mocks.getDisplayMadrasaPrefixById,
  getMadrasaShowStudentIdPrefixById: mocks.getMadrasaShowStudentIdPrefixById,
}));

vi.mock("@/lib/module-scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/module-scope")>();
  return {
    ...actual,
    getModuleClassScope: mocks.getModuleClassScope,
  };
});

vi.mock("@/lib/permissions-server", () => ({
  requirePermission: mocks.requirePermission,
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

import { getStudents } from "@/app/actions/students";
import * as nooraniActions from "@/app/actions/noorani";
import { getNooraniPageData } from "@/app/actions/noorani";

function createStudentQueryRecorder(allRows: any[]) {
  const calls: Array<{
    table: string;
    selectClause: string;
    eqFilters: Record<string, any>;
    inFilters: Record<string, any[]>;
  }> = [];

  const client = {
    from(table: string) {
      const record = {
        table,
        selectClause: "",
        eqFilters: {} as Record<string, any>,
        inFilters: {} as Record<string, any[]>,
      };
      calls.push(record);

      const builder: any = {
        select(cols: string) {
          record.selectClause = cols;
          return builder;
        },
        eq(col: string, val: any) {
          record.eqFilters[col] = val;
          return builder;
        },
        in(col: string, vals: any[]) {
          record.inFilters[col] = vals;
          return builder;
        },
        order() {
          return builder;
        },
        then(resolve: any, reject: any) {
          const filtered = allRows.filter((row) => {
            for (const [col, val] of Object.entries(record.eqFilters)) {
              if (row[col] !== val) return false;
            }
            for (const [col, vals] of Object.entries(record.inFilters)) {
              if (!vals.includes(row[col])) return false;
            }
            return true;
          });
          return Promise.resolve({ data: filtered, error: null }).then(
            resolve,
            reject,
          );
        },
      };
      return builder;
    },
  };

  return { client, calls };
}

describe("FOLLOWUP111 — Noorani tracker student loading performance", () => {
  const sampleDbStudents = [
    {
      id: "st-noorani-1",
      madrasa_id: "madrasa-1",
      class_id: "cls-noorani",
      class_name: "নূরানী ১ম",
      classes: { id: "cls-noorani", name: "নূরানী ১ম" },
      first_name: "আব্দুল্লাহ",
      last_name: "হাসান",
      roll_number: "1",
      parent_phone: "01711111111",
      father_name: "আব্দুর রহিম",
      address: "ঢাকা",
      photo_url: "data:image/png;base64,HUGE",
      created_at: "2026-01-10T00:00:00.000Z",
    },
    {
      id: "st-hifz-1",
      madrasa_id: "madrasa-1",
      class_id: "cls-hifz",
      class_name: "হিফজ",
      classes: { id: "cls-hifz", name: "হিফজ" },
      first_name: "ইউসুফ",
      last_name: "আলী",
      roll_number: "2",
      parent_phone: "01722222222",
      father_name: "আব্দুল করিম",
      address: "কুমিল্লা",
      photo_url: "data:image/png;base64,HUGE2",
      created_at: "2026-01-11T00:00:00.000Z",
    },
    {
      id: "st-kitab-1",
      madrasa_id: "madrasa-1",
      class_id: "cls-kitab",
      class_name: "দাওরায়ে হাদিস",
      classes: { id: "cls-kitab", name: "দাওরায়ে হাদিস" },
      first_name: "উমর",
      last_name: "ফারুক",
      roll_number: "3",
      parent_phone: "01733333333",
      father_name: "আব্দুল জব্বার",
      address: "ফেনী",
      photo_url: "data:image/png;base64,HUGE3",
      created_at: "2026-01-12T00:00:00.000Z",
    },
  ];

  const sampleClasses = [
    { id: "cls-noorani", name: "নূরানী ১ম", madrasa_id: "madrasa-1" },
    { id: "cls-hifz", name: "হিফজ", madrasa_id: "madrasa-1" },
    { id: "cls-kitab", name: "দাওরায়ে হাদিস", madrasa_id: "madrasa-1" },
  ];

  let recorder: ReturnType<typeof createStudentQueryRecorder>;

  beforeEach(() => {
    vi.clearAllMocks();
    recorder = createStudentQueryRecorder(sampleDbStudents);

    mocks.webIdentity.mockResolvedValue({
      db: recorder.client,
      user: { id: "admin-1" },
      userRow: { id: "admin-1", role: "admin", madrasa_id: "madrasa-1" },
      tenant: "madrasa-1",
      perms: {
        role: "admin",
        roles: ["admin"],
        profile: { primaryRole: "admin" },
        summary: { effectivePermissions: ["student.view_all", "settings.edit"] },
      },
    });
    mocks.hasRole.mockReturnValue(false);
    mocks.webTeacher.mockResolvedValue(null);
    mocks.rows.mockResolvedValue(sampleClasses);
    mocks.getUserDataAccessScope.mockResolvedValue({
      isUnrestricted: true,
      allowedStudentIds: [],
      allowedClassIds: [],
      userRole: "admin",
      userId: "admin-1",
      madrasaId: "madrasa-1",
    });
    mocks.getCurrentUserMaskingContext.mockResolvedValue({
      authenticated: true,
      userId: "admin-1",
      madrasaId: "madrasa-1",
      allowUnmasked: true,
      permissionContext: null,
    });
    mocks.createClient.mockResolvedValue(recorder.client);
    mocks.createAdminClient.mockResolvedValue(recorder.client);
    mocks.getMadrasaMetadata.mockResolvedValue({
      noorani_progress: {
        "st-noorani-1": {
          studentId: "st-noorani-1",
          currentTakhtiId: 5,
          completedTakhtis: [1, 2, 3, 4],
          makhrajWeaknesses: ["m1"],
          evaluationStatus: "GOOD",
          teacherNotes: "",
          updatedAt: "2026-02-01T00:00:00.000Z",
        },
      },
      sessions: [],
      enrollments: [],
      admissions: [],
      student_profiles: {},
    });
    mocks.getDisplayMadrasaPrefixById.mockResolvedValue("AHM");
    mocks.getMadrasaShowStudentIdPrefixById.mockResolvedValue(true);
    mocks.getModuleClassScope.mockResolvedValue(["cls-noorani"]);
    mocks.requirePermission.mockResolvedValue({ allowed: true });
  });

  describe("PART A — Scoped + lightweight getStudents", () => {
    it("(1a) scoped getStudents({ classIds }) applies .in('class_id', ...) and lightweight select, returning only requested classes", async () => {
      const result = await getStudents({ classIds: ["cls-noorani"] });
      expect(result.map((s: any) => s.id)).toEqual(["st-noorani-1"]);

      const studentCall = recorder.calls.find((c) => c.table === "students");
      expect(studentCall).toBeDefined();
      expect(studentCall?.inFilters.class_id).toEqual(["cls-noorani"]);
      expect(studentCall?.selectClause).toContain("classes(id, name)");
      expect(studentCall?.selectClause).not.toContain("*");
      expect(studentCall?.selectClause).not.toContain("photo_url");
      expect(studentCall?.selectClause).not.toContain("parent_phone");
      expect(studentCall?.selectClause).not.toContain("address");
    });

    it("(1b) empty classIds: [] returns [] immediately with zero DB query", async () => {
      const result = await getStudents({ classIds: [] });
      expect(result).toEqual([]);
      expect(recorder.calls).toHaveLength(0);
    });

    it("(1c) default getStudents() with no args keeps exact original select('*, classes(*)') and returns all tenant students", async () => {
      const result = await getStudents();
      expect(result.map((s: any) => s.id)).toEqual([
        "st-noorani-1",
        "st-hifz-1",
        "st-kitab-1",
      ]);

      const studentCall = recorder.calls.find((c) => c.table === "students");
      expect(studentCall).toBeDefined();
      expect(studentCall?.selectClause).toBe("*, classes(*)");
      expect(studentCall?.inFilters.class_id).toBeUndefined();
    });
  });

  describe("PART B — O(N) precomputed context exact parity with legacy O(N²) path", () => {
    it("(2a) getStudentIdNumber produces byte-identical IDs with and without precomputed context across duplicates, tie-breakers, hijri/gregorian/auto, and prefix modes", () => {
      const fixture = [
        // Earlier student with explicit ID 480001
        {
          id: "s-01",
          created_at: "2026-01-01T10:00:00.000Z",
          student_id_code: "AHM-480001",
          roll_number: "1",
        },
        // Later student duplicating the same explicit ID (normalized form differs in prefix!)
        {
          id: "s-02",
          created_at: "2026-01-02T10:00:00.000Z",
          admission_no: "480001",
          roll_number: "2",
        },
        // Same timestamp tie-breaker: "s-03a" < "s-03b"
        {
          id: "s-03b",
          created_at: "2026-01-03T10:00:00.000Z",
          roll_number: "3",
        },
        {
          id: "s-03a",
          created_at: "2026-01-03T10:00:00.000Z",
          roll_number: "4",
        },
        // Student with UUID in student_id (must be ignored and auto-generated)
        {
          id: "s-04",
          created_at: "2026-01-04T10:00:00.000Z",
          student_id: "550e8400-e29b-41d4-a716-446655440000",
          roll_number: "5",
        },
        // Student whose auto-seq would collide with an earlier student's explicit ID
        {
          id: "s-05",
          created_at: "2025-01-05T10:00:00.000Z",
          student_code: "AHM-460002",
          roll_number: "1",
        },
        {
          id: "s-06",
          created_at: "2025-01-06T10:00:00.000Z",
          roll_number: "2",
        },
        // Student with explicit English session name (tests "auto" format)
        {
          id: "s-07",
          created_at: "2026-02-01T10:00:00.000Z",
          session_name: "2026-27",
          roll_number: "7",
        },
      ];

      // Check with prefix "AHM" across all 3 year formats
      for (const idYearFormat of ["hijri", "gregorian", "auto"] as const) {
        const ctx = buildStudentIdContext(fixture, "AHM");
        for (const st of fixture) {
          const legacy = getStudentIdNumber(st, fixture, "AHM", { idYearFormat });
          const fast = getStudentIdNumber(st, fixture, "AHM", {
            idYearFormat,
            precomputed: ctx,
          });
          expect(fast).toBe(legacy);
        }

        // Also test a student NOT present in `fixture`
        const externalStudent = {
          id: "s-external",
          created_at: "2026-03-01T10:00:00.000Z",
          admission_no: "480001",
        };
        expect(
          getStudentIdNumber(externalStudent, fixture, "AHM", {
            idYearFormat,
            precomputed: ctx,
          }),
        ).toBe(
          getStudentIdNumber(externalStudent, fixture, "AHM", { idYearFormat }),
        );
      }

      // Check with prefix disabled ("")
      const bareCtx = buildStudentIdContext(fixture, "", { showPrefix: false });
      for (const st of fixture) {
        const legacy = getStudentIdNumber(st, fixture, "", { showPrefix: false });
        const fast = getStudentIdNumber(st, fixture, "", {
          showPrefix: false,
          precomputed: bareCtx,
        });
        expect(fast).toBe(legacy);
      }

      // Check duplicate count map is populated once in context
      const ctxAhm = buildStudentIdContext(fixture, "AHM");
      expect(ctxAhm.explicitIdCounts.get("AHM-480001")).toBe(2);
    });

    it("(2b) getStudentNonCurrentSessionBadge produces identical badges with and without precomputed context", () => {
      const meta: any = {
        sessions: [
          {
            id: "sess-old",
            madrasa_id: "m1",
            name: "১৪৪৫-৪৬ হিজরি",
            academic_year: "২০২৪-২৫",
            hijri_year: "১৪৪৫-৪৬",
            start_date: "2024-04-01",
            end_date: "2025-03-31",
            status: "ARCHIVED",
            is_current: false,
            created_at: "2024-04-01T00:00:00Z",
            updated_at: "2024-04-01T00:00:00Z",
          },
          {
            id: "sess-cur",
            madrasa_id: "m1",
            name: "১৪৪৬-৪৭ হিজরি",
            academic_year: "২০২৫-২৬",
            hijri_year: "১৪৪৬-৪৭",
            start_date: "2025-04-01",
            end_date: "2026-03-31",
            status: "ACTIVE",
            is_current: true,
            created_at: "2025-04-01T00:00:00Z",
            updated_at: "2025-04-01T00:00:00Z",
          },
          {
            id: "sess-future",
            madrasa_id: "m1",
            name: "১৪৪৭-৪৮ হিজরি",
            academic_year: "২০২৬-২৭",
            hijri_year: "১৪৪৭-৪৮",
            start_date: "2026-04-01",
            end_date: "2027-03-31",
            status: "ACTIVE",
            is_current: false,
            created_at: "2026-04-01T00:00:00Z",
            updated_at: "2026-04-01T00:00:00Z",
          },
        ],
        enrollments: [
          // Active in current session
          {
            id: "e1",
            student_id: "st-active",
            session_id: "sess-cur",
            status: "ACTIVE",
            class_id: "c1",
            class_name: "নূরানী",
          },
          // Active in current AND staged for future -> should return null
          {
            id: "e2",
            student_id: "st-active-and-staged",
            session_id: "sess-cur",
            status: "ACTIVE",
            class_id: "c1",
            class_name: "নূরানী",
          },
          // Enrolled ONLY in future active session -> FUTURE_ENROLLED
          {
            id: "e3",
            student_id: "st-future-enrolled",
            session_id: "sess-future",
            status: "ACTIVE",
            class_id: "c2",
            class_name: "নাযেরা",
            roll_number: "12",
          },
          // Enrolled in BOTH archived and future active -> future active (rank 3) wins
          {
            id: "e4a",
            student_id: "st-multi-outside",
            session_id: "sess-old",
            status: "PROMOTED",
            class_id: "c1",
            class_name: "নূরানী",
          },
          {
            id: "e4b",
            student_id: "st-multi-outside",
            session_id: "sess-future",
            status: "ACTIVE",
            class_id: "c2",
            class_name: "হিফজ",
            roll_number: "5",
          },
          // Enrolled ONLY in archived session -> OTHER_SESSION (isArchived: true)
          {
            id: "e5",
            student_id: "st-archived-only",
            session_id: "sess-old",
            status: "GRADUATED",
            class_id: "c3",
            class_name: "দাওরা",
          },
          // Non-ACTIVE enrollment in current session -> OTHER_SESSION
          {
            id: "e6",
            student_id: "st-withdrawn-cur",
            session_id: "sess-cur",
            status: "WITHDRAWN",
            class_id: "c1",
            class_name: "নূরানী",
          },
        ],
        pending_portal_promotions: {
          "sess-future": {
            "st-staged-only": {
              class_id: "c2",
              class_name: "নূরানী ২য়",
              roll_number: "9",
            },
            "st-active-and-staged": {
              class_id: "c2",
              class_name: "নূরানী ২য়",
              roll_number: "10",
            },
          },
        },
      };

      const ctx = buildNonCurrentSessionBadgeContext(meta);
      expect(ctx.activeInCurrentSessionStudentIds.has("st-active")).toBe(true);
      expect(ctx.activeInCurrentSessionStudentIds.has("st-staged-only")).toBe(false);

      const ids = [
        "st-active",
        "st-legacy-no-enrollment",
        "st-staged-only",
        "st-active-and-staged",
        "st-future-enrolled",
        "st-multi-outside",
        "st-archived-only",
        "st-withdrawn-cur",
        "",
      ];

      for (const sid of ids) {
        const legacy = getStudentNonCurrentSessionBadge(sid, meta);
        const fast = getStudentNonCurrentSessionBadge(sid, meta, ctx);
        expect(fast).toEqual(legacy);
      }

      // Spot-check expected badge kinds
      expect(getStudentNonCurrentSessionBadge("st-active", meta, ctx)).toBeNull();
      expect(getStudentNonCurrentSessionBadge("st-legacy-no-enrollment", meta, ctx)).toBeNull();
      expect(getStudentNonCurrentSessionBadge("st-staged-only", meta, ctx)?.kind).toBe("FUTURE_STAGED");
      expect(getStudentNonCurrentSessionBadge("st-future-enrolled", meta, ctx)?.kind).toBe("FUTURE_ENROLLED");
      expect(getStudentNonCurrentSessionBadge("st-archived-only", meta, ctx)?.kind).toBe("OTHER_SESSION");
      expect(getStudentNonCurrentSessionBadge("st-archived-only", meta, ctx)?.isArchived).toBe(true);
    });

    it("(2c) hydrateStudentWithMetadata with precomputed admission Map matches legacy .find() identically", () => {
      const meta = {
        student_profiles: {
          "st-1": { first_name: "আহমদ", last_name: "আলী", residential_status: "আবাসিক" },
        },
        admissions: [
          {
            confirmed_student_id: "st-1",
            mother_name: "ফাতেমা বেগম",
            student_id: "ADM-101",
            previous_institution: "মক্তব",
          },
        ],
      };
      const raw = {
        id: "st-1",
        class_id: "cls-1",
        classes: { id: "cls-1", name: "নূরানী" },
        first_name: "আহমদ",
        last_name: "আলী",
        roll_number: "1",
      };
      const admissionMap = new Map<string, any>([["st-1", meta.admissions[0]]]);
      expect(hydrateStudentWithMetadata(raw, meta, admissionMap)).toEqual(
        hydrateStudentWithMetadata(raw, meta),
      );
    });
  });

  describe("PART C — Combined getNooraniPageData action", () => {
    it("(3a) returns classes, scoped lightweight students, full nooraniMap, and scope with canEdit in one combined action", async () => {
      const data = await getNooraniPageData();

      expect(data.classes).toEqual(sampleClasses);
      expect(data.students.map((s: any) => s.id)).toEqual(["st-noorani-1"]);
      expect(data.nooraniMap["st-noorani-1"]?.currentTakhtiId).toBe(5);
      expect(data.scope).toEqual({
        classIds: ["cls-noorani"],
        canEdit: true,
      });

      const studentCall = recorder.calls.find((c) => c.table === "students");
      expect(studentCall?.inFilters.class_id).toEqual(["cls-noorani"]);
      expect(studentCall?.selectClause).toContain("classes(id, name)");
      expect(studentCall?.selectClause).not.toContain("*");
    });

    it("(3b) when scope is empty [], returns students: [] without querying students table", async () => {
      mocks.getModuleClassScope.mockResolvedValue([]);
      const data = await getNooraniPageData();

      expect(data.classes).toEqual(sampleClasses);
      expect(data.students).toEqual([]);
      expect(data.scope).toEqual({ classIds: [], canEdit: true });
      expect(recorder.calls.filter((c) => c.table === "students")).toHaveLength(0);
    });

    it("(3c) when scope is null ('all' classes), loads all classes' students with lightweight select", async () => {
      mocks.getModuleClassScope.mockResolvedValue(null);
      const data = await getNooraniPageData();

      expect(data.students.map((s: any) => s.id)).toEqual([
        "st-noorani-1",
        "st-hifz-1",
        "st-kitab-1",
      ]);
      expect(data.scope).toEqual({ classIds: null, canEdit: true });
      const studentCall = recorder.calls.find((c) => c.table === "students");
      expect(studentCall?.inFilters.class_id).toBeUndefined();
      expect(studentCall?.selectClause).toContain("classes(id, name)");
      expect(studentCall?.selectClause).not.toContain("*");
    });

    it("(3d) unauthenticated caller gets safe empty page data without hitting metadata or students", async () => {
      mocks.webIdentity.mockResolvedValue(null);
      const data = await getNooraniPageData();

      expect(data).toEqual({
        classes: [],
        students: [],
        nooraniMap: {},
        scope: { classIds: null, canEdit: false },
      });
      expect(mocks.getMadrasaMetadata).not.toHaveBeenCalled();
      expect(recorder.calls).toHaveLength(0);
    });

    it("(3e) keeps legacy Noorani exports intact and wires app/dashboard/noorani/page.tsx to getNooraniPageData", () => {
      expect(typeof nooraniActions.getAllNooraniProgressMap).toBe("function");
      expect(typeof nooraniActions.getStudentNooraniProgress).toBe("function");
      expect(typeof nooraniActions.saveStudentNooraniProgress).toBe("function");
      expect(typeof nooraniActions.getNooraniCurriculum).toBe("function");
      expect(typeof nooraniActions.getNooraniPageData).toBe("function");

      const pageSrc = fs.readFileSync(
        path.join(process.cwd(), "app/dashboard/noorani/page.tsx"),
        "utf8",
      );
      expect(pageSrc).toContain("getNooraniPageData()");
      expect(pageSrc).not.toContain("getAllNooraniProgressMap");
      expect(pageSrc).not.toContain("getModuleClassScopeAction");
    });
  });
});
