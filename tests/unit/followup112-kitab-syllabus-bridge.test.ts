import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

import {
  SyllabusProgressEngine,
  KITAB_SYLLABUS_ALREADY_RECORDED_NOTICE_BN,
  KITAB_NO_ACTIVE_SYLLABUS_NOTICE_BN,
  ASSIGNMENTS_ROLE_SUBTITLE_BN,
  KITAB_ROLE_SUBTITLE_BN,
  ASSIGNMENT_AUTOSYNC_LABEL_BN,
  buildKitabSyllabusSessionKey,
  deriveCommonSessionPageRange,
  deriveCommonSessionNote,
  findActiveSyllabusForKitab,
  parseKitabPageRange,
  resolveTopicsCoveredByPageRange,
  reconcileSyllabusProgressAfterRecordChange,
  type Syllabus,
  type DailyClassRecord,
} from "@/lib/syllabus";
import { INITIAL_NAV_BLOCKS } from "@/components/mode/defaultNavData";
import { ALL_BASIC_TILES } from "@/components/mode/menuCatalog";

// ---------------------------------------------------------------------------
// In-memory store mocks for end-to-end tests of both Kitab entry paths
// ---------------------------------------------------------------------------
let storeSyllabuses: Syllabus[] = [];
let storeDailyClasses: DailyClassRecord[] = [];
let storeKitabLogs: Array<Record<string, any>> = [];
let storeStudents: Array<Record<string, any>> = [];
let storeAttendance: Array<Record<string, any>> = [];
let nextLogSeq = 1;

let mockRole: "admin" | "teacher" = "teacher";
let mockSyllabusGuardAllowed = true;
let mockKitabGuardAllowed = true;
let mockTeacherClasses = [{ id: "cls-1", name: "হেদায়া আউয়াল" }];

function createQueryBuilder(table: string) {
  let mode: "select" | "insert" | "update" | "delete" = "select";
  let payload: any = null;
  const eqFilters: Array<[string, any]> = [];
  const inFilters: Array<[string, any[]]> = [];
  const isFilters: Array<[string, any]> = [];

  const getRows = () => {
    if (table === "kitab_logs") return storeKitabLogs;
    if (table === "students") return storeStudents;
    if (table === "attendance") return storeAttendance;
    return [];
  };

  const matches = (row: Record<string, any>) => {
    for (const [k, v] of eqFilters) {
      if (row[k] !== v) return false;
    }
    for (const [k, list] of inFilters) {
      if (!list.includes(row[k])) return false;
    }
    for (const [k, v] of isFilters) {
      if (v === null ? row[k] !== null && row[k] !== undefined : row[k] !== v) {
        return false;
      }
    }
    return true;
  };

  const execute = (singleMode: "all" | "single" | "maybeSingle") => {
    if (mode === "select") {
      const found = getRows().filter(matches);
      if (singleMode === "single" || singleMode === "maybeSingle") {
        return { data: found[0] ? { ...found[0] } : null, error: null };
      }
      return { data: found.map((r) => ({ ...r })), error: null };
    }

    if (mode === "insert") {
      const id = payload.id || `klog-${nextLogSeq++}`;
      const row = { ...payload, id, created_at: new Date().toISOString() };
      if (table === "kitab_logs") {
        storeKitabLogs.push(row);
      }
      if (singleMode === "single" || singleMode === "maybeSingle") {
        return { data: { ...row }, error: null };
      }
      return { data: [{ ...row }], error: null };
    }

    if (mode === "update") {
      const rowsRef = getRows();
      const updated: any[] = [];
      for (let i = 0; i < rowsRef.length; i++) {
        if (matches(rowsRef[i])) {
          rowsRef[i] = { ...rowsRef[i], ...payload };
          updated.push({ ...rowsRef[i] });
        }
      }
      if (singleMode === "single" || singleMode === "maybeSingle") {
        return { data: updated[0] || null, error: null };
      }
      return { data: updated, error: null };
    }

    if (mode === "delete") {
      if (table === "kitab_logs") {
        storeKitabLogs = storeKitabLogs.filter((r) => !matches(r));
      }
      return { data: null, error: null };
    }

    return { data: null, error: null };
  };

  const builder: any = {
    select: () => builder,
    insert: (data: any) => {
      mode = "insert";
      payload = data;
      return builder;
    },
    update: (data: any) => {
      mode = "update";
      payload = data;
      return builder;
    },
    delete: () => {
      mode = "delete";
      return builder;
    },
    eq: (k: string, v: any) => {
      eqFilters.push([k, v]);
      return builder;
    },
    in: (k: string, list: any[]) => {
      inFilters.push([k, list]);
      return builder;
    },
    is: (k: string, v: any) => {
      isFilters.push([k, v]);
      return builder;
    },
    order: () => builder,
    limit: () => builder,
    maybeSingle: () => Promise.resolve(execute("maybeSingle")),
    single: () => Promise.resolve(execute("single")),
    then: (resolve: any, reject?: any) =>
      Promise.resolve(execute("all")).then(resolve, reject),
  };

  return builder;
}

const mockSupabaseClient = {
  from: (table: string) => createQueryBuilder(table),
};

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => mockSupabaseClient,
  createAdminClient: async () => mockSupabaseClient,
  getAuthUser: async () => ({ id: "user-1" }),
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: async (mod: string) => {
    if (mod === "syllabus" && !mockSyllabusGuardAllowed) {
      return { allowed: false, fallback: { success: false, error: "অনুমতি নেই।" } };
    }
    if (mod === "kitab" && !mockKitabGuardAllowed) {
      return { allowed: false, fallback: { success: false, error: "অনুমতি নেই।" } };
    }
    return {
      allowed: true,
      userId: "user-1",
      madrasaId: "mad-1",
      actorName: "মাওলানা আহমদ",
      actorEmail: "teacher@test.local",
      actorRole: mockRole,
      roles: [mockRole],
      permissions: [],
      logAudit: async () => {},
    };
  },
}));

vi.mock("@/lib/api-auth", () => ({
  authorizeApi: async () => ({
    ok: true,
    ctx: { madrasaId: "mad-1", userId: "user-1", role: mockRole },
  }),
  getOwnedStudentIds: async () => storeStudents.map((s) => s.id),
}));

vi.mock("@/lib/portal/identity", () => ({
  webIdentity: async () => ({
    db: mockSupabaseClient,
    user: { id: "user-1" },
    userRow: { id: "user-1", full_name: "মাওলানা আহমদ", madrasa_id: "mad-1", role: mockRole },
    tenant: "mad-1",
    perms: { profile: { primaryRole: mockRole }, roles: [mockRole], status: "ACTIVE" },
  }),
  hasRole: () => false,
  webTeacher: async () =>
    mockRole === "teacher"
      ? {
          i: {
            db: mockSupabaseClient,
            user: { id: "user-1" },
            userRow: { id: "user-1", full_name: "মাওলানা আহমদ", madrasa_id: "mad-1", role: "teacher" },
            tenant: "mad-1",
          },
          scope: {
            teacher: { id: "teacher-1", first_name: "আহমদ" },
            keys: ["teacher-1", "user-1"],
            classes: mockTeacherClasses,
            assignments: [{ class_id: "cls-1", subject_id: "sub-1" }],
            meta: {},
          },
        }
      : null,
  teacherSchedule: async () => ({ routines: [] }),
  teacherStudents: async (_i: any, _scope: any, classIds: string[]) =>
    storeStudents.filter((s) => classIds.includes(s.class_id)),
}));

vi.mock("@/lib/portal/teacher-entry", () => ({
  matchesSyncOwner: async () => true,
  verifyRoster: async (_madrasaId: string, records: any[], classId: string) => {
    const allowedIds = new Set(
      storeStudents.filter((s) => s.class_id === classId).map((s) => s.id)
    );
    return records.every((r) => allowedIds.has(r.student_id));
  },
}));

vi.mock("@/lib/portal/queries", () => ({
  rows: async (fn: any) => {
    const res = await fn();
    return res?.data || [];
  },
  childLogs: async (_admin: any, madrasaId: string, table: string, ids: string[], date: string) => {
    if (table === "attendance") {
      return storeAttendance.filter(
        (a) => a.madrasa_id === madrasaId && ids.includes(a.student_id) && a.date === date
      );
    }
    return [];
  },
}));

vi.mock("@/lib/syllabus-server", () => ({
  getMadrasaSyllabuses: async (madrasaId: string) =>
    storeSyllabuses
      .filter((s) => s.madrasa_id === madrasaId)
      .map((s) => structuredClone(s)),
  getMadrasaSyllabusesWithRevision: async (madrasaId: string) => ({
    syllabuses: storeSyllabuses
      .filter((s) => s.madrasa_id === madrasaId)
      .map((s) => structuredClone(s)),
    revision: 1,
  }),
  saveMadrasaSyllabuses: async (madrasaId: string, list: Syllabus[]) => {
    storeSyllabuses = [
      ...storeSyllabuses.filter((s) => s.madrasa_id !== madrasaId),
      ...list.map((s) => structuredClone(s)),
    ];
    return true;
  },
  getMadrasaDailyClasses: async (madrasaId: string) =>
    storeDailyClasses
      .filter((d) => d.madrasa_id === madrasaId)
      .map((d) => structuredClone(d)),
  getMadrasaDailyClassesWithRevision: async (madrasaId: string) => ({
    dailyClasses: storeDailyClasses
      .filter((d) => d.madrasa_id === madrasaId)
      .map((d) => structuredClone(d)),
    revision: 1,
  }),
  saveMadrasaDailyClasses: async (madrasaId: string, list: DailyClassRecord[]) => {
    storeDailyClasses = [
      ...storeDailyClasses.filter((d) => d.madrasa_id !== madrasaId),
      ...list.map((d) => structuredClone(d)),
    ];
    return true;
  },
  getMadrasaSyllabusStateWithRevision: async (madrasaId: string) => ({
    syllabuses: storeSyllabuses
      .filter((s) => s.madrasa_id === madrasaId)
      .map((s) => structuredClone(s)),
    dailyClasses: storeDailyClasses
      .filter((d) => d.madrasa_id === madrasaId)
      .map((d) => structuredClone(d)),
    revision: 1,
  }),
  saveMadrasaSyllabusState: async (
    madrasaId: string,
    state: { syllabuses?: Syllabus[]; daily_classes?: DailyClassRecord[] }
  ) => {
    if (Array.isArray(state.syllabuses)) {
      storeSyllabuses = [
        ...storeSyllabuses.filter((s) => s.madrasa_id !== madrasaId),
        ...state.syllabuses.map((s) => structuredClone(s)),
      ];
    }
    if (Array.isArray(state.daily_classes)) {
      storeDailyClasses = [
        ...storeDailyClasses.filter((d) => d.madrasa_id !== madrasaId),
        ...state.daily_classes.map((d) => structuredClone(d)),
      ];
    }
    return true;
  },
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: async () => "mad-1",
  getStudents: async () => storeStudents,
}));

// Import modules under test after mocks
import { POST as saveKitabApiPost } from "@/app/api/teacher/save-kitab/route";
import {
  createKitabLog,
  updateKitabLog,
  deleteKitabLog,
} from "@/app/actions/kitab";

const REPO_ROOT = process.cwd();
function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function makeActiveSyllabus(overrides: Partial<Syllabus> = {}): Syllabus {
  return {
    id: "syl-1",
    madrasa_id: "mad-1",
    class_id: "cls-1",
    class_name: "হেদায়া আউয়াল",
    subject_id: "sub-1",
    subject_name: "ফিকহ (হেদায়া)",
    book_name: "হেদায়া",
    total_pages: 50,
    start_page: 1,
    end_page: 50,
    current_page: 1,
    teacher_id: "teacher-1",
    teacher_name: "মাওলানা আহমদ",
    start_date: "2026-04-01",
    end_date: "2026-09-30",
    chapters: [
      {
        id: "ch-1",
        name: "কিতাবুত তাহারাত",
        order: 1,
        topics: [
          {
            id: "t-1",
            name: "ওযুর ফরজসমূহ",
            progress_percentage: 0,
            status: "NOT_STARTED",
            revision_count: 0,
            revision_history: [],
          },
          {
            id: "t-2",
            name: "ওযু ভঙ্গের কারণ",
            progress_percentage: 0,
            status: "NOT_STARTED",
            revision_count: 0,
            revision_history: [],
          },
          {
            id: "t-3",
            name: "গোসলের বিবরণ",
            progress_percentage: 0,
            status: "NOT_STARTED",
            revision_count: 0,
            revision_history: [],
          },
          {
            id: "t-4",
            name: "তায়াম্মুমের অধ্যায়",
            progress_percentage: 0,
            status: "NOT_STARTED",
            revision_count: 0,
            revision_history: [],
          },
          {
            id: "t-5",
            name: "মোজার উপর মাসেহ",
            progress_percentage: 0,
            status: "NOT_STARTED",
            revision_count: 0,
            revision_history: [],
          },
        ],
      },
    ],
    revision_interval_days: 7,
    status: "ACTIVE",
    created_at: "2026-04-01T00:00:00.000Z",
    updated_at: "2026-04-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeFormData(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) {
    fd.set(k, v);
  }
  return fd;
}

describe("FOLLOWUP112 — Kitab <-> Syllabus two-way bridge & module role clarity", () => {
  beforeEach(() => {
    mockRole = "teacher";
    mockSyllabusGuardAllowed = true;
    mockKitabGuardAllowed = true;
    mockTeacherClasses = [{ id: "cls-1", name: "হেদায়া আউয়াল" }];
    nextLogSeq = 1;
    storeSyllabuses = [makeActiveSyllabus()];
    storeDailyClasses = [];
    storeKitabLogs = [];
    storeStudents = [
      { id: "st-1", madrasa_id: "mad-1", class_id: "cls-1", class_name: "হেদায়া আউয়াল", first_name: "আব্দুল্লাহ", last_name: "মাহমুদ", roll_number: "1" },
      { id: "st-2", madrasa_id: "mad-1", class_id: "cls-1", class_name: "হেদায়া আউয়াল", first_name: "আব্দুর রহমান", last_name: "হাসান", roll_number: "2" },
      { id: "st-3", madrasa_id: "mad-1", class_id: "cls-1", class_name: "হেদায়া আউয়াল", first_name: "ওমর", last_name: "ফারুক", roll_number: "3" },
      { id: "st-4", madrasa_id: "mad-1", class_id: "cls-1", class_name: "হেদায়া আউয়াল", first_name: "উসমান", last_name: "গণি", roll_number: "4" },
    ];
    storeAttendance = [
      { madrasa_id: "mad-1", student_id: "st-1", date: "2026-05-10", status: "Present" },
      { madrasa_id: "mad-1", student_id: "st-2", date: "2026-05-10", status: "Present" },
      { madrasa_id: "mad-1", student_id: "st-3", date: "2026-05-10", status: "Absent" },
      { madrasa_id: "mad-1", student_id: "st-4", date: "2026-05-10", status: "Present" },
    ];
  });

  // -------------------------------------------------------------------------
  // Pure helpers
  // -------------------------------------------------------------------------
  describe("Pure helpers in lib/syllabus.ts", () => {
    it("parses English and Bengali page ranges accurately", () => {
      expect(parseKitabPageRange("1", "10")).toEqual({ from: 1, to: 10 });
      expect(parseKitabPageRange("১২", "১৫")).toEqual({ from: 12, to: 15 });
      expect(parseKitabPageRange("১১ - ২০", null)).toEqual({ from: 11, to: 20 });
      expect(parseKitabPageRange("20", "10")).toEqual({ from: 10, to: 20 });
      expect(parseKitabPageRange("পৃ. ৭", "")).toEqual({ from: 7, to: 7 });
      expect(parseKitabPageRange("ভূমিকা", "")).toBeNull();
    });

    it("matches only ACTIVE syllabuses for the exact class and book/subject", () => {
      const archived = makeActiveSyllabus({ id: "syl-arch", book_name: "কাফিয়া", status: "ARCHIVED" });
      const active = makeActiveSyllabus({ id: "syl-act", book_name: "হেদায়া", status: "ACTIVE" });
      const otherClass = makeActiveSyllabus({ id: "syl-other", class_id: "cls-2", book_name: "হেদায়া", status: "ACTIVE" });

      expect(findActiveSyllabusForKitab([archived, active, otherClass], "cls-1", "হেদায়া")?.id).toBe("syl-act");
      expect(findActiveSyllabusForKitab([archived, active], "cls-1", "কাফিয়া")).toBeNull();
      expect(findActiveSyllabusForKitab([active], "cls-2", "হেদায়া")).toBeNull();
    });

    it("derives the class-session common page range via mode so outlier student pages do not distort it", () => {
      const common = deriveCommonSessionPageRange([
        { page_from: "1", page_to: "10" },
        { page_from: "১", page_to: "১০" },
        { page_from: "1", page_to: "10" },
        { page_from: "1", page_to: "4" }, // individual weak student difference
      ]);
      expect(common).toEqual({ page_from: "1", page_to: "10", from: 1, to: 10 });
    });

    it("maps page ranges to topics using proportional slices or explicit topic page bounds", () => {
      const syl = makeActiveSyllabus(); // pages 1..50, 5 topics -> 1-10, 11-20, 21-30, 31-40, 41-50
      expect(resolveTopicsCoveredByPageRange(syl, "1", "20").topicIds).toEqual(["t-1", "t-2"]);
      expect(resolveTopicsCoveredByPageRange(syl, "21", "30").topicIds).toEqual(["t-3"]);

      const explicitSyl = makeActiveSyllabus();
      explicitSyl.chapters[0].topics[0].start_page = 1;
      explicitSyl.chapters[0].topics[0].end_page = 15;
      explicitSyl.chapters[0].topics[1].start_page = 16;
      explicitSyl.chapters[0].topics[1].end_page = 35;
      expect(resolveTopicsCoveredByPageRange(explicitSyl, "14", "18").topicIds).toEqual(["t-1", "t-2"]);
    });

    it("omits unique per-student remarks when deriving common session note", () => {
      expect(
        deriveCommonSessionNote([{ notes: "কিতাবুত তাহারাত" }, { notes: "কিতাবুত তাহারাত" }])
      ).toBe("কিতাবুত তাহারাত");
      expect(
        deriveCommonSessionNote([{ notes: "ছাত্র ১ দুর্বল" }, { notes: "ছাত্র ২ ভালো" }])
      ).toBeUndefined();
    });
  });

  // -------------------------------------------------------------------------
  // Case 1: Kitab session entry -> Syllabus progress advances (both paths)
  // -------------------------------------------------------------------------
  describe("Case 1 — Kitab entry advances Syllabus progress via recordDailyClassAction", () => {
    it("Entry Path 1 (teacher-portal /api/teacher/save-kitab): creates 1 linked DailyClassRecord and advances topic + page progress", async () => {
      const req = new NextRequest("http://localhost/api/teacher/save-kitab", {
        method: "POST",
        body: JSON.stringify({
          current_date: "2026-05-10",
          current_class_id: "cls-1",
          records: [
            { student_id: "st-1", kitab_name: "হেদায়া", page_from: "1", page_to: "20", performance_rating: "Excellent", notes: "ওযু অধ্যায়" },
            { student_id: "st-2", kitab_name: "হেদায়া", page_from: "1", page_to: "20", performance_rating: "Good", notes: "ওযু অধ্যায়" },
            { student_id: "st-4", kitab_name: "হেদায়া", page_from: "1", page_to: "20", performance_rating: "Average", notes: "ওযু অধ্যায়" },
          ],
        }),
      });

      const response = await saveKitabApiPost(req);
      const json = await response.json();

      expect(response.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.count).toBe(3);
      expect(json.syllabusNotice).toBeNull();
      expect(json.syllabusSync).toHaveLength(1);
      expect(json.syllabusSync[0]).toMatchObject({
        synced: true,
        status: "created",
        syllabusId: "syl-1",
        coveredTopicIds: ["t-1", "t-2"],
      });

      // Exactly 1 DailyClassRecord created for the class session (not 3 per student!)
      expect(storeDailyClasses).toHaveLength(1);
      const record = storeDailyClasses[0];
      expect(record.source).toBe("kitab");
      expect(record.kitab_session_key).toBe(
        buildKitabSyllabusSessionKey("mad-1", "cls-1", "syl-1", "2026-05-10")
      );
      expect(record.kitab_log_ids).toHaveLength(3);
      expect(record.new_topic_ids).toEqual(["t-1", "t-2"]);
      expect(record.page_from).toBe("1");
      expect(record.page_to).toBe("20");
      // No circular mirror into kitab_logs (still exact 3 rows, ratings preserved)
      expect(storeKitabLogs).toHaveLength(3);

      // Syllabus progress advanced accurately via SyllabusProgressEngine
      const metrics = SyllabusProgressEngine.calculateMetrics(
        storeSyllabuses[0],
        storeDailyClasses,
        [],
        [],
        "2026-05-10"
      );
      expect(metrics.completed_topics).toBe(2);
      expect(metrics.actual_progress_percentage).toBe(40); // 2 of 5 topics
      expect(metrics.completed_pages).toBe(20);
      expect(metrics.pages_progress_percentage).toBe(40); // 20 of 50 pages
      expect(storeSyllabuses[0].current_page).toBe(21);
    });

    it("Entry Path 2 (dashboard app/actions/kitab.ts createKitabLog): creates 1 linked DailyClassRecord and advances syllabus progress", async () => {
      mockRole = "admin";
      const res: any = await createKitabLog(
        null,
        makeFormData({
          student_id: "st-1",
          log_date: "2026-05-12",
          kitab_name: "হেদায়া",
          page_from: "১",
          page_to: "১০",
          performance_rating: "Excellent",
          notes: "প্রথম দরস",
        })
      );

      expect(res.success).toBe(true);
      expect(res.syllabusNotice).toBeNull();
      expect(res.syllabusSync).toMatchObject({
        synced: true,
        status: "created",
        syllabusId: "syl-1",
        coveredTopicIds: ["t-1"],
      });
      expect(storeDailyClasses).toHaveLength(1);
      expect(storeDailyClasses[0].source).toBe("kitab");
      expect(storeDailyClasses[0].page_from).toBe("1");
      expect(storeDailyClasses[0].page_to).toBe("10");
      expect(storeSyllabuses[0].chapters[0].topics[0].status).toBe("COMPLETED");
      expect(storeSyllabuses[0].current_page).toBe(11);
    });
  });

  // -------------------------------------------------------------------------
  // Case 2: Same key edit (idempotent) + shrink + delete reconciliation
  // -------------------------------------------------------------------------
  describe("Case 2 — Idempotent edit and delete reconciliation", () => {
    it("re-entering/editing same (class, kitab, date) updates the SAME DailyClassRecord without creating a duplicate and reconciles shrunk pages", async () => {
      mockRole = "admin";
      // Initial create: pages 1-20 (topics t-1, t-2)
      await createKitabLog(
        null,
        makeFormData({
          student_id: "st-1",
          log_date: "2026-05-10",
          kitab_name: "হেদায়া",
          page_from: "1",
          page_to: "20",
          performance_rating: "Good",
        })
      );
      expect(storeDailyClasses).toHaveLength(1);
      const originalRecordId = storeDailyClasses[0].id;
      const originalCreatedAt = storeDailyClasses[0].created_at;
      expect(storeSyllabuses[0].chapters[0].topics[0].status).toBe("COMPLETED");
      expect(storeSyllabuses[0].chapters[0].topics[1].status).toBe("COMPLETED");
      expect(storeSyllabuses[0].current_page).toBe(21);

      const logId = storeKitabLogs[0].id;

      // Edit same log down to pages 1-10 (only topic t-1)
      const editRes: any = await updateKitabLog(
        null,
        makeFormData({
          log_id: logId,
          student_id: "st-1",
          log_date: "2026-05-10",
          kitab_name: "হেদায়া",
          page_from: "1",
          page_to: "10",
          performance_rating: "Excellent",
        })
      );

      expect(editRes.success).toBe(true);
      expect(editRes.syllabusSync?.status).toBe("updated");
      // Still 1 record, exact same id and preserved created_at
      expect(storeDailyClasses).toHaveLength(1);
      expect(storeDailyClasses[0].id).toBe(originalRecordId);
      expect(storeDailyClasses[0].created_at).toBe(originalCreatedAt);
      expect(storeDailyClasses[0].new_topic_ids).toEqual(["t-1"]);

      // Topic t-2 reverted cleanly and current_page adjusted back to 11
      expect(storeSyllabuses[0].chapters[0].topics[0].status).toBe("COMPLETED");
      expect(storeSyllabuses[0].chapters[0].topics[1].status).toBe("NOT_STARTED");
      expect(storeSyllabuses[0].chapters[0].topics[1].progress_percentage).toBe(0);
      expect(storeSyllabuses[0].current_page).toBe(11);
    });

    it("deleting 1 of 2 logs keeps & updates linked record; deleting the last log removes linked DailyClassRecord and reverts progress", async () => {
      mockRole = "admin";
      await createKitabLog(
        null,
        makeFormData({
          student_id: "st-1",
          log_date: "2026-05-10",
          kitab_name: "হেদায়া",
          page_from: "1",
          page_to: "20",
        })
      );
      await createKitabLog(
        null,
        makeFormData({
          student_id: "st-2",
          log_date: "2026-05-10",
          kitab_name: "হেদায়া",
          page_from: "1",
          page_to: "10",
        })
      );
      expect(storeKitabLogs).toHaveLength(2);
      expect(storeDailyClasses).toHaveLength(1);
      const firstLogId = storeKitabLogs[0].id;
      const secondLogId = storeKitabLogs[1].id;

      // Delete first log (1-20) -> remaining log (1-10) drives updated linked record
      const del1: any = await deleteKitabLog(firstLogId, "st-1");
      expect(del1.success).toBe(true);
      expect(del1.syllabusSync?.status).toBe("updated");
      expect(storeDailyClasses).toHaveLength(1);
      expect(storeDailyClasses[0].page_to).toBe("10");
      expect(storeDailyClasses[0].kitab_log_ids).toEqual([secondLogId]);
      expect(storeSyllabuses[0].chapters[0].topics[0].status).toBe("COMPLETED");
      expect(storeSyllabuses[0].chapters[0].topics[1].status).toBe("NOT_STARTED");
      expect(storeSyllabuses[0].current_page).toBe(11);

      // Delete second (last) log -> linked DailyClassRecord removed & progress reverted to 0%
      const del2: any = await deleteKitabLog(secondLogId, "st-2");
      expect(del2.success).toBe(true);
      expect(del2.syllabusSync?.status).toBe("deleted");
      expect(storeDailyClasses).toHaveLength(0);
      expect(storeSyllabuses[0].chapters[0].topics[0].status).toBe("NOT_STARTED");
      expect(storeSyllabuses[0].chapters[0].topics[0].progress_percentage).toBe(0);
      expect(storeSyllabuses[0].current_page).toBe(1);
    });

    it("reconcileSyllabusProgressAfterRecordChange preserves topics covered by other daily records", () => {
      const syl = makeActiveSyllabus();
      syl.chapters[0].topics[0].status = "COMPLETED";
      syl.chapters[0].topics[0].progress_percentage = 100;
      syl.chapters[0].topics[1].status = "COMPLETED";
      syl.chapters[0].topics[1].progress_percentage = 100;
      syl.current_page = 21;

      const earlierManualRecord: DailyClassRecord = {
        id: "dc-manual-1",
        madrasa_id: "mad-1",
        syllabus_id: "syl-1",
        source: "syllabus",
        date: "2026-05-09",
        class_id: "cls-1",
        class_name: "হেদায়া আউয়াল",
        subject_id: "sub-1",
        subject_name: "হেদায়া",
        class_type: "NEW_LESSON",
        new_topic_ids: ["t-1"],
        new_topic_names: ["ওযুর ফরজসমূহ"],
        revision_topic_ids: [],
        revision_topic_names: [],
        page_from: "1",
        page_to: "10",
        created_at: "2026-05-09T00:00:00.000Z",
        updated_at: "2026-05-09T00:00:00.000Z",
      };

      reconcileSyllabusProgressAfterRecordChange(syl, [earlierManualRecord], ["t-1", "t-2"], {
        recomputeCurrentPage: true,
      });

      expect(syl.chapters[0].topics[0].status).toBe("COMPLETED");
      expect(syl.chapters[0].topics[1].status).toBe("NOT_STARTED");
      expect(syl.current_page).toBe(11);
    });
  });

  // -------------------------------------------------------------------------
  // Case 3: Existing syllabus diary record -> no duplicate + exact notice
  // -------------------------------------------------------------------------
  describe("Case 3 — Existing syllabus diary record prevents double-counting", () => {
    it("does NOT create a second DailyClassRecord and returns exact Bengali notice when syllabus diary already recorded today's lesson", async () => {
      storeDailyClasses = [
        {
          id: "dc-manual-existing",
          madrasa_id: "mad-1",
          syllabus_id: "syl-1",
          source: "syllabus",
          date: "2026-05-10",
          class_id: "cls-1",
          class_name: "হেদায়া আউয়াল",
          subject_id: "sub-1",
          subject_name: "হেদায়া",
          class_type: "NEW_LESSON",
          new_topic_ids: ["t-1"],
          new_topic_names: ["ওযুর ফরজসমূহ"],
          revision_topic_ids: [],
          revision_topic_names: [],
          page_from: "1",
          page_to: "10",
          created_at: "2026-05-10T08:00:00.000Z",
          updated_at: "2026-05-10T08:00:00.000Z",
        },
      ];

      // Teacher portal path
      const req = new NextRequest("http://localhost/api/teacher/save-kitab", {
        method: "POST",
        body: JSON.stringify({
          current_date: "2026-05-10",
          current_class_id: "cls-1",
          records: [
            { student_id: "st-1", kitab_name: "হেদায়া", page_from: "1", page_to: "10", performance_rating: "Good" },
          ],
        }),
      });
      const res = await saveKitabApiPost(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.syllabusNotice).toBe(KITAB_SYLLABUS_ALREADY_RECORDED_NOTICE_BN);
      expect(json.syllabusSync[0].status).toBe("already_recorded_in_syllabus");
      // Still only the original manual record; kitab_logs saved normally
      expect(storeDailyClasses).toHaveLength(1);
      expect(storeDailyClasses[0].id).toBe("dc-manual-existing");
      expect(storeKitabLogs).toHaveLength(1);

      // Deleting that kitab log MUST NOT delete the manual syllabus record!
      const delRes: any = await deleteKitabLog(storeKitabLogs[0].id, "st-1");
      expect(delRes.success).toBe(true);
      expect(storeDailyClasses).toHaveLength(1);
      expect(storeDailyClasses[0].id).toBe("dc-manual-existing");
    });
  });

  // -------------------------------------------------------------------------
  // Case 4: No ACTIVE syllabus -> kitab_logs only, no fabricated syllabus + exact note
  // -------------------------------------------------------------------------
  describe("Case 4 — No ACTIVE syllabus keeps entry in kitab_logs only with exact notice", () => {
    it("does NOT fabricate a syllabus when none is ACTIVE (or only ARCHIVED) and returns exact Bengali note", async () => {
      storeSyllabuses = [
        makeActiveSyllabus({ id: "syl-archived", book_name: "নূরুল আনওয়ার", status: "ARCHIVED" }),
      ];

      const req = new NextRequest("http://localhost/api/teacher/save-kitab", {
        method: "POST",
        body: JSON.stringify({
          current_date: "2026-05-10",
          current_class_id: "cls-1",
          records: [
            { student_id: "st-1", kitab_name: "নূরুল আনওয়ার", page_from: "1", page_to: "10", performance_rating: "Good" },
          ],
        }),
      });
      const res = await saveKitabApiPost(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.syllabusNotice).toBe(KITAB_NO_ACTIVE_SYLLABUS_NOTICE_BN);
      expect(json.syllabusSync[0].status).toBe("no_active_syllabus");

      // Stored in kitab_logs, ZERO fabricated syllabuses, ZERO daily records
      expect(storeKitabLogs).toHaveLength(1);
      expect(storeSyllabuses).toHaveLength(1);
      expect(storeSyllabuses[0].id).toBe("syl-archived");
      expect(storeDailyClasses).toHaveLength(0);

      // Dashboard createKitabLog path behaves identically
      mockRole = "admin";
      const dashRes: any = await createKitabLog(
        null,
        makeFormData({
          student_id: "st-2",
          log_date: "2026-05-10",
          kitab_name: "অজানা কিতাব",
          page_from: "5",
          page_to: "8",
        })
      );
      expect(dashRes.success).toBe(true);
      expect(dashRes.syllabusNotice).toBe(KITAB_NO_ACTIVE_SYLLABUS_NOTICE_BN);
      expect(storeSyllabuses).toHaveLength(1);
      expect(storeDailyClasses).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // Case 5: Per-student ratings & page differences stay ONLY in kitab_logs
  // -------------------------------------------------------------------------
  describe("Case 5 — Per-student ratings and page differences stay strictly in kitab_logs", () => {
    it("isolates individual performance_rating and outlier student pages from the syllabus DailyClassRecord", async () => {
      const req = new NextRequest("http://localhost/api/teacher/save-kitab", {
        method: "POST",
        body: JSON.stringify({
          current_date: "2026-05-10",
          current_class_id: "cls-1",
          records: [
            { student_id: "st-1", kitab_name: "হেদায়া", page_from: "1", page_to: "10", performance_rating: "Excellent", notes: "ওযু" },
            { student_id: "st-2", kitab_name: "হেদায়া", page_from: "1", page_to: "10", performance_rating: "Good", notes: "ওযু" },
            { student_id: "st-3", kitab_name: "হেদায়া", page_from: "1", page_to: "10", performance_rating: "Average", notes: "ওযু" },
            { student_id: "st-4", kitab_name: "হেদায়া", page_from: "1", page_to: "4", performance_rating: "Poor", notes: "আলাদাভাবে পিছিয়ে" },
          ],
        }),
      });

      const res = await saveKitabApiPost(req);
      const json = await res.json();
      expect(res.status).toBe(200);
      expect(json.success).toBe(true);

      // Per-student records in kitab_logs retain individual ratings & outlier pages
      expect(storeKitabLogs).toHaveLength(4);
      const st1Log = storeKitabLogs.find((l) => l.student_id === "st-1");
      const st4Log = storeKitabLogs.find((l) => l.student_id === "st-4");
      expect(st1Log?.performance_rating).toBe("Excellent");
      expect(st4Log?.performance_rating).toBe("Poor");
      expect(st4Log?.page_to).toBe("4");

      // Syllabus DailyClassRecord stores ONLY the class-session common range (1-10) & NO student evaluations
      expect(storeDailyClasses).toHaveLength(1);
      const record = storeDailyClasses[0];
      expect(record.page_from).toBe("1");
      expect(record.page_to).toBe("10");
      expect(record.student_evaluations).toBeUndefined();
      expect(record.notes).toBe("ওযু");
      expect(JSON.stringify(record)).not.toContain("Excellent");
      expect(JSON.stringify(record)).not.toContain("Poor");
      expect(JSON.stringify(record)).not.toContain("আলাদাভাবে পিছিয়ে");
    });
  });

  // -------------------------------------------------------------------------
  // Part B: Role clarity copy, Nav subtitles, Auto-sync toggle, Kitab -> Syllabus links
  // -------------------------------------------------------------------------
  describe("Part B — Role clarity copy, nav subtitles, auto-sync toggle, and Kitab -> Syllabus links", () => {
    it("matches exact Bengali role explanations in assignments and kitab headers (delegated to ModuleIntro + page-help on dashboard per F113)", async () => {
      const { PAGE_HELP_MAP } = await import("@/lib/ai/page-help");
      const dashAssign = readRepoFile("app/dashboard/assignments/AssignmentsClient.tsx");
      const teacherAssign = readRepoFile("app/teacher-portal/assignments/TeacherAssignmentsClient.tsx");
      const dashKitab = readRepoFile("components/kitab/KitabDashboardClient.tsx");
      const teacherKitab = readRepoFile("app/teacher-portal/kitab/KitabEntryClient.tsx");

      // Dashboard pages serve the exact F112 role line through <ModuleIntro /> backed by PAGE_HELP_MAP (no duplication)
      expect(dashAssign).toContain("<ModuleIntro");
      expect(PAGE_HELP_MAP["/dashboard/assignments"].purposeBn).toBe(ASSIGNMENTS_ROLE_SUBTITLE_BN);
      expect(dashKitab).toContain("<ModuleIntro");
      expect(PAGE_HELP_MAP["/dashboard/kitab"].purposeBn).toBe(KITAB_ROLE_SUBTITLE_BN);

      // Teacher portal pages (outside F113 scope) retain the exact F112 strings directly
      expect(teacherAssign).toContain(ASSIGNMENTS_ROLE_SUBTITLE_BN);
      expect(teacherKitab).toContain("KITAB_ROLE_SUBTITLE_BN");
      expect(KITAB_ROLE_SUBTITLE_BN).toBe(
        "কে কতটুকু পড়ল — দৈনিক পাঠের খাতা। এখানে entry দিলে সিলেবাসের অগ্রগতিও আপডেট হয়।"
      );
    });

    it("updates AssignmentFormModal auto-sync toggle label to exact clarified text", () => {
      const modalSrc = readRepoFile("components/assignments/AssignmentFormModal.tsx");
      expect(modalSrc).toContain(ASSIGNMENT_AUTOSYNC_LABEL_BN);
      expect(ASSIGNMENT_AUTOSYNC_LABEL_BN).toBe(
        "সিলেবাসে অটো-সিঙ্ক (পাঠ সম্পন্ন ধরে অগ্রগতি আপডেট হবে)"
      );
    });

    it("updates nav subtitles consistently across defaultNavData, DashboardNav, and menuCatalog", () => {
      const academicBlock = INITIAL_NAV_BLOCKS.find(
        (b) => b.kind === "group" && b.id === "academic"
      );
      expect(academicBlock && academicBlock.kind === "group").toBe(true);
      if (academicBlock && academicBlock.kind === "group") {
        const assignNav = academicBlock.items.find((i) => i.id === "assignments");
        const kitabNav = academicBlock.items.find((i) => i.id === "kitab");
        expect(assignNav?.subtitle).toBe(ASSIGNMENTS_ROLE_SUBTITLE_BN);
        expect(kitabNav?.subtitle).toBe(KITAB_ROLE_SUBTITLE_BN);
      }

      const assignTile = ALL_BASIC_TILES.find((t) => t.id === "assignments");
      const kitabTile = ALL_BASIC_TILES.find((t) => t.id === "kitab");
      expect(assignTile?.subtitle).toBe(ASSIGNMENTS_ROLE_SUBTITLE_BN);
      expect(kitabTile?.subtitle).toBe(KITAB_ROLE_SUBTITLE_BN);

      const dashNavSrc = readRepoFile("app/dashboard/DashboardNav.tsx");
      expect(dashNavSrc).toContain(ASSIGNMENTS_ROLE_SUBTITLE_BN);
      expect(dashNavSrc).toContain(KITAB_ROLE_SUBTITLE_BN);
    });

    it("links from Kitab entry screens to matching syllabus with syllabus_id deep-link support", () => {
      const teacherKitab = readRepoFile("app/teacher-portal/kitab/KitabEntryClient.tsx");
      const dashKitab = readRepoFile("components/kitab/KitabDashboardClient.tsx");
      const kitabActions = readRepoFile("components/kitab/kitab-actions.tsx");
      const teacherSylPage = readRepoFile("app/teacher-portal/syllabus/page.tsx");
      const dashSylPage = readRepoFile("app/dashboard/academic/syllabus/page.tsx");

      expect(teacherKitab).toContain("/teacher-portal/syllabus?syllabus_id=");
      expect(dashKitab).toContain("/dashboard/academic/syllabus?syllabus_id=");
      expect(kitabActions).toContain("/dashboard/academic/syllabus?syllabus_id=");
      expect(teacherSylPage).toContain("initialSyllabusId");
      expect(dashSylPage).toContain("initialSyllabusId");
    });
  });
});
