import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

// ---------------------------------------------------------------------------
// In-memory mock DB backing classes, students, and madrasa metadata
// ---------------------------------------------------------------------------

interface MockClassRow {
  id: string;
  madrasa_id: string;
  name: string;
  description: string | null;
  sections?: any;
}

interface MockStudentRow {
  id: string;
  madrasa_id: string;
  first_name: string;
  last_name?: string;
  roll_number?: string | null;
  class_id: string | null;
  class_name?: string | null;
  section_id?: string | null;
  section?: string | null;
  created_at: string;
}

let mockMadrasaId = "mad-1";
let mockSectionsColumnMissing = false;
let mockStudentSectionColumnsMissing = false;
let mockClasses: MockClassRow[] = [];
let mockStudents: MockStudentRow[] = [];
let mockMetadata: Record<string, any> = {};
let nextStudentSeq = 1;

function makeMissingColError(col: string) {
  return {
    code: "42703",
    message: `column "${col}" does not exist`,
  };
}

function createMockSupabaseClient() {
  return {
    from(table: string) {
      const filters: Array<{ op: "eq" | "not_null"; col: string; val?: any }> = [];
      let selectCols = "*";
      let selectOpts: any = undefined;
      let pendingUpdate: Record<string, any> | null = null;
      let pendingInsert: Record<string, any> | null = null;

      const applyFilters = <T extends Record<string, any>>(rows: T[]): T[] =>
        rows.filter((row) =>
          filters.every((f) => {
            if (f.op === "eq") return row[f.col] === f.val;
            if (f.op === "not_null") return row[f.col] !== null && row[f.col] !== undefined;
            return true;
          })
        );

      const execute = async (singleMode?: "single" | "maybeSingle") => {
        if (table === "classes") {
          if (pendingInsert) {
            if (mockSectionsColumnMissing && "sections" in pendingInsert) {
              return { data: null, error: makeMissingColError("classes.sections") };
            }
            const id = pendingInsert.id || `cls-${mockClasses.length + 1}`;
            const row: MockClassRow = {
              id,
              madrasa_id: pendingInsert.madrasa_id,
              name: pendingInsert.name,
              description: pendingInsert.description ?? null,
              ...(mockSectionsColumnMissing ? {} : { sections: pendingInsert.sections ?? [] }),
            };
            mockClasses.push(row);
            return { data: singleMode ? { id: row.id } : [row], error: null };
          }

          if (pendingUpdate) {
            if (mockSectionsColumnMissing && "sections" in pendingUpdate) {
              return { data: null, error: makeMissingColError("classes.sections") };
            }
            const matched = applyFilters(mockClasses);
            for (const row of matched) {
              Object.assign(row, pendingUpdate);
            }
            return { data: matched, error: null };
          }

          if (mockSectionsColumnMissing && selectCols.includes("sections")) {
            return { data: null, error: makeMissingColError("classes.sections") };
          }

          const matched = applyFilters(mockClasses).map((c) => {
            const copy: Record<string, any> = { ...c };
            if (mockSectionsColumnMissing) {
              delete copy.sections;
            }
            return copy;
          });

          if (singleMode === "single" || singleMode === "maybeSingle") {
            return { data: matched[0] ?? null, error: null };
          }
          return { data: matched, error: null };
        }

        if (table === "students") {
          if (pendingInsert) {
            if (
              mockStudentSectionColumnsMissing &&
              ("section_id" in pendingInsert || "section" in pendingInsert)
            ) {
              return { data: null, error: makeMissingColError("students.section_id") };
            }
            const id = `stu-${nextStudentSeq++}`;
            const row: MockStudentRow = {
              id,
              madrasa_id: pendingInsert.madrasa_id,
              first_name: pendingInsert.first_name,
              last_name: pendingInsert.last_name || "",
              roll_number: pendingInsert.roll_number ?? null,
              class_id: pendingInsert.class_id ?? null,
              class_name: pendingInsert.class_name ?? null,
              ...(mockStudentSectionColumnsMissing
                ? {}
                : {
                    section_id: pendingInsert.section_id ?? null,
                    section: pendingInsert.section ?? null,
                  }),
              created_at: new Date().toISOString(),
            };
            mockStudents.push(row);
            return { data: singleMode ? { id: row.id } : [row], error: null };
          }

          if (pendingUpdate) {
            if (
              mockStudentSectionColumnsMissing &&
              ("section_id" in pendingUpdate || "section" in pendingUpdate)
            ) {
              return { data: null, error: makeMissingColError("students.section_id") };
            }
            const matched = applyFilters(mockStudents);
            for (const row of matched) {
              Object.assign(row, pendingUpdate);
            }
            return { data: matched, error: null };
          }

          if (
            mockStudentSectionColumnsMissing &&
            (selectCols.includes("section_id") ||
              filters.some((f) => f.col === "section_id" || f.col === "section"))
          ) {
            return { data: null, count: null, error: makeMissingColError("students.section_id") };
          }

          const matched = applyFilters(mockStudents);
          if (selectOpts?.head && selectOpts?.count === "exact") {
            return { data: null, count: matched.length, error: null };
          }
          if (singleMode === "single" || singleMode === "maybeSingle") {
            return { data: matched[0] ?? null, error: null };
          }
          return { data: matched, error: null };
        }

        if (table === "teachers") {
          return { data: [], error: null };
        }

        return { data: singleMode ? null : [], error: null };
      };

      const chain: any = {
        select(cols = "*", opts?: any) {
          selectCols = cols;
          selectOpts = opts;
          return chain;
        },
        insert(payload: Record<string, any>) {
          pendingInsert = { ...payload };
          return chain;
        },
        update(payload: Record<string, any>) {
          pendingUpdate = { ...payload };
          return chain;
        },
        eq(col: string, val: any) {
          filters.push({ op: "eq", col, val });
          return chain;
        },
        not(col: string, op: string, val: any) {
          if (op === "is" && val === null) {
            filters.push({ op: "not_null", col });
          }
          return chain;
        },
        or() {
          return chain;
        },
        order() {
          return chain;
        },
        single() {
          return execute("single");
        },
        maybeSingle() {
          return execute("maybeSingle");
        },
        then(resolve: any, reject?: any) {
          return execute().then(resolve, reject);
        },
      };
      return chain;
    },
  };
}

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: async () => ({
    allowed: true,
    madrasaId: mockMadrasaId,
    user: { id: "user-admin-1", email: "admin@test.local" },
  }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => createMockSupabaseClient(),
  createAdminClient: async () => createMockSupabaseClient(),
  getAuthUser: async () => ({ id: "user-admin-1", email: "admin@test.local" }),
  getWebAppSession: async () => ({
    user: { id: "user-admin-1", email: "admin@test.local" },
    session: { madrasa_id: mockMadrasaId },
  }),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async () => {}),
}));

vi.mock("@/app/actions/activity-logs", () => ({
  recordActivityLog: vi.fn(async () => {}),
}));

vi.mock("@/lib/webhooks/dispatcher", () => ({
  dispatchWebhookEvent: vi.fn(async () => {}),
}));

vi.mock("@/lib/madrasa-prefix-server", () => ({
  getMadrasaPrefixById: async () => "QM",
  getDisplayMadrasaPrefixById: async () => "QM",
  getMadrasaShowStudentIdPrefixById: async () => true,
}));

vi.mock("@/lib/sessions", async () => {
  const actual = await vi.importActual<typeof import("@/lib/sessions")>("@/lib/sessions");
  return {
    ...actual,
    getMadrasaMetadata: async () => mockMetadata,
    saveMadrasaMetadata: async (_madrasaId: string, nextMeta: any) => {
      mockMetadata = nextMeta;
      return true;
    },
  };
});

// Import modules under test AFTER mocks
import {
  addSectionToList,
  renameSectionInList,
  removeSectionFromList,
  validateStudentSectionAssignment,
  formatClassWithSection,
  formatSectionLabel,
  parseClassSections,
  resolveStudentSectionName,
} from "@/lib/class-sections";
import { fetchClassWithSectionsFailSoft } from "@/lib/class-sections-server";
import {
  getClasses,
  addClassSection,
  renameClassSection,
  deleteClassSection,
} from "@/app/actions/classes";
import { createStudent, updateStudent } from "@/app/actions/students";
import { hydrateStudentWithMetadata } from "@/lib/sessions";

const REPO_ROOT = process.cwd();

function buildStudentFormData(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    fd.set(k, v);
  }
  return fd;
}

describe("FOLLOWUP118 — Class Sections with Admission Assignment", () => {
  beforeEach(() => {
    mockMadrasaId = "mad-1";
    mockSectionsColumnMissing = false;
    mockStudentSectionColumnsMissing = false;
    nextStudentSeq = 1;
    mockClasses = [
      {
        id: "cls-hifz",
        madrasa_id: "mad-1",
        name: "হিফজ",
        description: "[SEQ:1] হিফজুল কুরআন",
        sections: [],
      },
      {
        id: "cls-kitab",
        madrasa_id: "mad-1",
        name: "মিযান",
        description: "[SEQ:2] কিতাব বিভাগ",
        sections: [],
      },
    ];
    mockStudents = [];
    mockMetadata = {
      sessions: [{ id: "sess-1", name: "১৪৪৭-৪৮ হিজরি", is_current: true, status: "ACTIVE" }],
      enrollments: [],
      student_profiles: {},
      class_teachers: {},
    };
  });

  // -------------------------------------------------------------------------
  // 1. Duplicate section rejection within same class, allowed in other class
  // -------------------------------------------------------------------------
  it("1. rejects duplicate section names in the same class while allowing the same name in a different class", async () => {
    const first = await addClassSection("cls-hifz", "ক");
    expect(first.success).toBe(true);
    expect(first.section?.name).toBe("ক");
    expect(first.sections).toHaveLength(1);

    // Duplicate in same class (even with surrounding spaces) is rejected
    const dup = await addClassSection("cls-hifz", "  ক  ");
    expect(dup.success).toBeUndefined();
    expect(dup.error).toContain("ইতিমধ্যে");
    expect(mockClasses[0].sections).toHaveLength(1);

    // Same section name "ক" in a DIFFERENT class is allowed
    const otherClass = await addClassSection("cls-kitab", "ক");
    expect(otherClass.success).toBe(true);
    expect(otherClass.section?.name).toBe("ক");
    expect(mockClasses[1].sections).toHaveLength(1);
    expect(otherClass.section?.id).not.toBe(first.section?.id);
  });

  // -------------------------------------------------------------------------
  // 2. Admission validation & saving for class WITH sections vs WITHOUT sections
  // -------------------------------------------------------------------------
  it("2. requires a valid section on admission for a sectioned class and writes section_id + section snapshot", async () => {
    const secA = await addClassSection("cls-hifz", "ক");
    const secB = await addClassSection("cls-hifz", "খ");
    expect(secA.success && secB.success).toBe(true);

    // Missing section_id -> rejected (no student inserted)
    const missingRes = await createStudent(
      null,
      buildStudentFormData({
        first_name: "আব্দুল্লাহ",
        class_id: "cls-hifz",
        roll_number: "1",
      })
    );
    expect(missingRes.error).toContain("শাখা");
    expect(mockStudents).toHaveLength(0);

    // Invalid / foreign section_id -> rejected
    const invalidRes = await createStudent(
      null,
      buildStudentFormData({
        first_name: "আব্দুল্লাহ",
        class_id: "cls-hifz",
        section_id: "nonexistent-section-id",
        roll_number: "1",
      })
    );
    expect(invalidRes.error).toContain("শাখা");
    expect(mockStudents).toHaveLength(0);

    // Valid section_id -> succeeds and stores BOTH section_id and section snapshot
    const validRes = await createStudent(
      null,
      buildStudentFormData({
        first_name: "আব্দুল্লাহ",
        class_id: "cls-hifz",
        section_id: secA.section!.id,
        roll_number: "1",
      })
    );
    expect(validRes.success).toBe(true);
    expect(mockStudents).toHaveLength(1);
    expect(mockStudents[0].section_id).toBe(secA.section!.id);
    expect(mockStudents[0].section).toBe("ক");
    expect(mockMetadata.student_profiles[mockStudents[0].id]?.section_id).toBe(secA.section!.id);
    expect(mockMetadata.student_profiles[mockStudents[0].id]?.section).toBe("ক");
  });

  it("3. allows normal admission without section for a sectionless class (unchanged behavior)", async () => {
    // cls-kitab has NO sections
    const res = await createStudent(
      null,
      buildStudentFormData({
        first_name: "ইউসুফ",
        class_id: "cls-kitab",
        roll_number: "1",
      })
    );
    expect(res.success).toBe(true);
    expect(mockStudents).toHaveLength(1);
    expect(mockStudents[0].class_id).toBe("cls-kitab");
    expect(mockStudents[0].section_id).toBeNull();
    expect(mockStudents[0].section).toBeNull();
  });

  // -------------------------------------------------------------------------
  // 4. Assigned section deletion rejected (with count) & rename updates snapshot
  // -------------------------------------------------------------------------
  it("4. blocks deleting a section with assigned students (reporting exact count), allows deleting an empty section, and updates student snapshots on rename", async () => {
    const secA = await addClassSection("cls-hifz", "ক");
    const secB = await addClassSection("cls-hifz", "খ");
    const secAId = secA.section!.id;
    const secBId = secB.section!.id;

    // Assign 2 students to section ক
    await createStudent(
      null,
      buildStudentFormData({
        first_name: "যায়িদ",
        class_id: "cls-hifz",
        section_id: secAId,
        roll_number: "1",
      })
    );
    await createStudent(
      null,
      buildStudentFormData({
        first_name: "উমর",
        class_id: "cls-hifz",
        section_id: secAId,
        roll_number: "2",
      })
    );

    // Deleting section ক with 2 assigned students is rejected with count
    const blockedDelete = await deleteClassSection("cls-hifz", secAId);
    expect(blockedDelete.success).toBeUndefined();
    expect(blockedDelete.assignedCount).toBe(2);
    expect(blockedDelete.error).toContain("2");
    expect(mockClasses[0].sections).toHaveLength(2);

    // Deleting empty section খ succeeds
    const emptyDelete = await deleteClassSection("cls-hifz", secBId);
    expect(emptyDelete.success).toBe(true);
    expect(mockClasses[0].sections).toHaveLength(1);

    // Renaming section ক -> "ক (প্রভাতী)" updates class jsonb AND every assigned student's section snapshot
    const renamed = await renameClassSection("cls-hifz", secAId, "ক (প্রভাতী)");
    expect(renamed.success).toBe(true);
    expect(renamed.section?.name).toBe("ক (প্রভাতী)");
    expect(mockClasses[0].sections[0].name).toBe("ক (প্রভাতী)");
    expect(mockStudents.every((s) => s.section === "ক (প্রভাতী)")).toBe(true);
    expect(mockMetadata.student_profiles[mockStudents[0].id]?.section).toBe("ক (প্রভাতী)");
    expect(mockMetadata.student_profiles[mockStudents[1].id]?.section).toBe("ক (প্রভাতী)");
  });

  // -------------------------------------------------------------------------
  // 5. Student edit: change section within class; drop section when changing class
  // -------------------------------------------------------------------------
  it("5. supports changing section in updateStudent and drops old section assignment when moving to a sectionless class", async () => {
    const secA = await addClassSection("cls-hifz", "ক");
    const secB = await addClassSection("cls-hifz", "খ");

    await createStudent(
      null,
      buildStudentFormData({
        first_name: "সাঈদ",
        class_id: "cls-hifz",
        section_id: secA.section!.id,
        roll_number: "1",
      })
    );
    const stuId = mockStudents[0].id;

    // Change section within same class: ক -> খ
    const changeSecRes = await updateStudent(
      null,
      buildStudentFormData({
        id: stuId,
        first_name: "সাঈদ",
        class_id: "cls-hifz",
        section_id: secB.section!.id,
        roll_number: "1",
      })
    );
    expect(changeSecRes.success).toBe(true);
    expect(mockStudents[0].section_id).toBe(secB.section!.id);
    expect(mockStudents[0].section).toBe("খ");

    // Move student from sectioned class (cls-hifz) to sectionless class (cls-kitab) -> old section drops cleanly
    const moveClassRes = await updateStudent(
      null,
      buildStudentFormData({
        id: stuId,
        first_name: "সাঈদ",
        class_id: "cls-kitab",
        section_id: "",
        roll_number: "1",
      })
    );
    expect(moveClassRes.success).toBe(true);
    expect(mockStudents[0].class_id).toBe("cls-kitab");
    expect(mockStudents[0].section_id).toBeNull();
    expect(mockStudents[0].section).toBeNull();
    expect(mockMetadata.student_profiles[stuId]?.section_id).toBeUndefined();
    expect(mockMetadata.student_profiles[stuId]?.section).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // 6. Fail-soft behavior when sections columns do NOT exist yet (pre-migration)
  // -------------------------------------------------------------------------
  it("6. fails soft when classes.sections and students.section_id columns are absent before migration", async () => {
    mockSectionsColumnMissing = true;
    mockStudentSectionColumnsMissing = true;

    // Direct lookup helper recovers cleanly from 42703 missing column error
    const lookup = await fetchClassWithSectionsFailSoft(createMockSupabaseClient(), "cls-hifz");
    expect(lookup.sectionsColumnMissing).toBe(true);
    expect(lookup.sections).toEqual([]);
    expect(lookup.row?.id).toBe("cls-hifz");

    // Class listing works normally with sections=[] and empty counts
    const listedClasses = await getClasses();
    expect(listedClasses).toHaveLength(2);
    expect(listedClasses[0].sections).toEqual([]);
    expect(listedClasses[0].section_student_counts).toEqual({});

    // Admission works normally without section when migration is not yet applied
    const admitRes = await createStudent(
      null,
      buildStudentFormData({
        first_name: "হামযা",
        class_id: "cls-hifz",
        roll_number: "1",
      })
    );
    expect(admitRes.success).toBe(true);
    expect(mockStudents).toHaveLength(1);
    expect(mockStudents[0].first_name).toBe("হামযা");

    // Trying to add a section pre-migration returns a clear Bengali error instead of throwing
    const addBeforeMig = await addClassSection("cls-hifz", "ক");
    expect(addBeforeMig.success).toBeUndefined();
    expect(addBeforeMig.error).toContain("মাইগ্রেশন");
  });

  // -------------------------------------------------------------------------
  // 7. Pure helper contracts, display formatting, profile hydration & migration SQL
  // -------------------------------------------------------------------------
  it("7. formats class+section labels, hydrates section/section_id, stays client-safe, and ships idempotent migration SQL", () => {
    expect(formatSectionLabel("ক")).toBe("ক শাখা");
    expect(formatSectionLabel("ক শাখা")).toBe("ক শাখা");
    expect(formatClassWithSection("হিফজ", "ক")).toBe("হিফজ — ক শাখা");
    expect(formatClassWithSection("হিফজ", "")).toBe("হিফজ");
    expect(formatClassWithSection("মিযান", null)).toBe("মিযান");

    // Pure helpers edge cases
    expect(parseClassSections(null)).toEqual([]);
    expect(parseClassSections("invalid-json")).toEqual([]);
    expect(addSectionToList([], "   ").ok).toBe(false);
    expect(renameSectionInList([{ id: "s1", name: "ক" }, { id: "s2", name: "খ" }], "s1", "খ").ok).toBe(false);
    expect(removeSectionFromList([{ id: "s1", name: "ক" }], "s1", 3).ok).toBe(false);
    expect(validateStudentSectionAssignment([], "stale-id")).toEqual({
      ok: true,
      section_id: null,
      section: null,
    });

    // Profile hydration preserves both section and section_id
    const hydrated = hydrateStudentWithMetadata(
      {
        id: "stu-1",
        first_name: "আব্দুল্লাহ",
        class_id: "cls-hifz",
        section_id: "sec-1",
        section: "ক",
      },
      {}
    );
    expect(hydrated.section).toBe("ক");
    expect(hydrated.section_id).toBe("sec-1");
    expect(
      resolveStudentSectionName(hydrated, [
        { id: "cls-hifz", sections: [{ id: "sec-1", name: "ক-নতুন" }] },
      ])
    ).toBe("ক-নতুন");

    // Client-safety check (F116 rule: pure lib/class-sections.ts has zero server imports)
    const pureSrc = fs.readFileSync(path.join(REPO_ROOT, "lib/class-sections.ts"), "utf8");
    expect(pureSrc).not.toContain("next/headers");
    expect(pureSrc).not.toContain("next/cache");
    expect(pureSrc).not.toContain("supabase/server");
    expect(pureSrc).not.toContain("audit-log");

    // Migration file exists and contains required idempotent DDL
    const sqlPath = path.join(REPO_ROOT, "supabase_followup118_class_sections_migration.sql");
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS sections jsonb NOT NULL DEFAULT '[]'::jsonb");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS section text");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS section_id text");
  });
});
