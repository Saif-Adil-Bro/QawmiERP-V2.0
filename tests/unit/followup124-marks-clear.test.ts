import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

type ExamFakeState = {
  exams: Array<Record<string, any>>;
  students: Array<Record<string, any>>;
  exam_subjects: Array<Record<string, any>>;
  exam_results: Array<Record<string, any>>;
  subPartMarksSetting: Record<string, Record<string, number>>;
  auditLogs: Array<Record<string, any>>;
};

let state: ExamFakeState;

function createExamFakeDb() {
  function queryTable(table: keyof Pick<ExamFakeState, "exams" | "students" | "exam_subjects" | "exam_results">) {
    const filters: Array<(row: any) => boolean> = [];
    let pendingUpsert: any[] | null = null;
    let pendingDelete = false;
    let pendingUpdate: Record<string, any> | null = null;

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      const rows = (state as any)[table] || [];

      if (pendingUpsert) {
        for (const item of pendingUpsert) {
          const idx = rows.findIndex(
            (r: any) =>
              r.exam_id === item.exam_id &&
              r.student_id === item.student_id &&
              r.subject_name === item.subject_name
          );
          if (idx >= 0) {
            rows[idx] = { ...rows[idx], ...item };
          } else {
            rows.push({ ...item });
          }
        }
        return { data: pendingUpsert, error: null };
      }

      const matched = rows.filter((r: any) => filters.every((fn) => fn(r)));

      if (pendingDelete) {
        for (let i = rows.length - 1; i >= 0; i--) {
          if (filters.every((fn) => fn(rows[i]))) {
            rows.splice(i, 1);
          }
        }
        return { data: matched, error: null };
      }

      if (pendingUpdate) {
        for (const row of matched) {
          Object.assign(row, pendingUpdate);
        }
        return { data: matched, error: null };
      }

      if (mode === "single" || mode === "maybeSingle") {
        return { data: matched[0] ?? null, error: null };
      }
      return { data: matched, error: null };
    };

    const builder: any = {
      select: () => builder,
      upsert: (payload: any[]) => {
        pendingUpsert = payload;
        return builder;
      },
      delete: () => {
        pendingDelete = true;
        return builder;
      },
      update: (payload: Record<string, any>) => {
        pendingUpdate = payload;
        return builder;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      in: (col: string, vals: any[]) => {
        filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      order: () => builder,
      range: () => builder,
      limit: () => builder,
      single: () => run("single"),
      maybeSingle: () => run("maybeSingle"),
      then: (resolve: any, reject: any) => run("many").then(resolve, reject),
    };
    return builder;
  }

  return {
    from(table: string) {
      return queryTable(table as any);
    },
  };
}

const mockSaveStructuredExamSetting = vi.fn(
  async (_madrasaId: string, _examId: string, key: string, value: any) => {
    if (key === "result_sub_part_marks") {
      state.subPartMarksSetting = value;
    }
    return { ok: true };
  }
);

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: vi.fn(async () => ({
    allowed: true,
    userId: "admin-1",
    madrasaId: "madrasa-1",
    logAudit: vi.fn(async (entry: any) => {
      state.auditLogs.push(entry);
    }),
  })),
}));

vi.mock("@/lib/portal/identity", () => ({
  webIdentity: vi.fn(async () => ({
    tenant: "madrasa-1",
    user: { id: "admin-1", email: "admin@test.com" },
    roles: ["admin"],
    db: createExamFakeDb(),
    perms: { summary: { effectivePermissions: ["exam.edit", "exam.view"] } },
  })),
  hasRole: vi.fn(() => false),
  studentRoles: ["student", "guardian"],
  teacherRoles: ["teacher"],
  rows: vi.fn(async (fn: () => Promise<any>) => {
    const res = await fn();
    return Array.isArray(res?.data) ? res.data : [];
  }),
  teacherScope: vi.fn(),
  teacherStudents: vi.fn(),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async () => ({})),
}));

vi.mock("@/lib/portal/exams", () => ({
  examCohort: vi.fn(async () => (s: any) => ({ class_id: s.class_id })),
  teacherExamData: vi.fn(),
  examReport: vi.fn(),
  published: vi.fn(),
}));

vi.mock("@/lib/lock-guards", () => ({
  assertExamUnlocked: vi.fn(async () => ({ locked: false })),
}));

vi.mock("@/lib/structured-config", () => ({
  getStructuredExamSetting: vi.fn(async (_m: string, _e: string, key: string) => {
    if (key === "result_sub_part_marks") {
      return { value: { ...state.subPartMarksSetting } };
    }
    return { value: null };
  }),
  saveStructuredExamSetting: (...args: any[]) =>
    (mockSaveStructuredExamSetting as any)(...args),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import { saveExamMarks } from "@/app/actions/exams";

describe("FOLLOWUP124 — Blanking a saved mark deletes it while keeping 0 as a real mark", () => {
  beforeEach(() => {
    mockSaveStructuredExamSetting.mockClear();
    state = {
      exams: [{ id: "exam-1", madrasa_id: "madrasa-1", title: "বার্ষিক পরীক্ষা" }],
      students: [
        { id: "stu-1", madrasa_id: "madrasa-1", class_id: "cls-1" },
        { id: "stu-2", madrasa_id: "madrasa-1", class_id: "cls-1" },
        { id: "stu-3", madrasa_id: "madrasa-1", class_id: "cls-1" },
      ],
      exam_subjects: [
        {
          id: "es-1",
          madrasa_id: "madrasa-1",
          exam_id: "exam-1",
          class_id: "cls-1",
          subject_name: "হিদায়া",
          total_marks: 100,
        },
      ],
      exam_results: [
        {
          madrasa_id: "madrasa-1",
          exam_id: "exam-1",
          student_id: "stu-1",
          subject_name: "হিদায়া",
          marks_obtained: 82,
          total_marks: 100,
          written_marks: 60,
          oral_marks: 22,
          tutorial_marks: null,
          attendance_marks: null,
        },
        {
          madrasa_id: "madrasa-1",
          exam_id: "exam-1",
          student_id: "stu-2",
          subject_name: "হিদায়া",
          marks_obtained: 75,
          total_marks: 100,
          written_marks: null,
          oral_marks: null,
          tutorial_marks: null,
          attendance_marks: null,
        },
        {
          madrasa_id: "madrasa-1",
          exam_id: "exam-1",
          student_id: "stu-1",
          subject_name: "মিশকাত",
          marks_obtained: 90,
          total_marks: 100,
          written_marks: null,
          oral_marks: null,
          tutorial_marks: null,
          attendance_marks: null,
        },
      ],
      subPartMarksSetting: {
        "stu-1:হিদায়া": { written: 60, oral: 22 },
        "stu-1:মিশকাত": { written: 70, oral: 20 },
      },
      auditLogs: [],
    };
  });

  it("deletes exam_results row and clears result_sub_part_marks when a saved mark is blanked, leaving untouched rows intact", async () => {
    const res = await saveExamMarks(
      "exam-1",
      "হিদায়া",
      [
        {
          student_id: "stu-1",
          marks_obtained: null,
          total_marks: 100,
          clear: true,
        },
      ],
      "cls-1"
    );

    expect(res).toEqual({ success: true, clearedCount: 1 });

    // stu-1's হিদায়া row is soft-deleted (FOLLOWUP171C: removed from active rows, deleted_at stamped)
    expect(
      state.exam_results.find(
        (r) => r.student_id === "stu-1" && r.subject_name === "হিদায়া" && !(r as any).deleted_at
      )
    ).toBeUndefined();
    expect(
      typeof (
        state.exam_results.find(
          (r) => r.student_id === "stu-1" && r.subject_name === "হিদায়া"
        ) as any
      )?.deleted_at
    ).toBe("string");

    // Untouched student (stu-2) and other subject (stu-1 মিশকাত) remain active and unaffected
    const stu2Row = state.exam_results.find(
      (r) => r.student_id === "stu-2" && r.subject_name === "হিদায়া" && !(r as any).deleted_at
    );
    expect(stu2Row?.marks_obtained).toBe(75);
    const stu1OtherRow = state.exam_results.find(
      (r) => r.student_id === "stu-1" && r.subject_name === "মিশকাত" && !(r as any).deleted_at
    );
    expect(stu1OtherRow?.marks_obtained).toBe(90);

    // Stored result_sub_part_marks cleared for stu-1:হিদায়া, preserved for stu-1:মিশকাত
    expect(state.subPartMarksSetting["stu-1:হিদায়া"]).toBeUndefined();
    expect(state.subPartMarksSetting["stu-1:মিশকাত"]).toEqual({ written: 70, oral: 20 });

    // Audit entry recorded in the same shape as marks update
    expect(state.auditLogs).toHaveLength(1);
    expect(state.auditLogs[0]).toMatchObject({
      action: "EXAM_MARKS_UPDATED",
      entityType: "exam_marks",
      entityId: "exam-1",
      oldValue: [expect.objectContaining({ student_id: "stu-1", marks_obtained: 82 })],
      newValue: [expect.objectContaining({ student_id: "stu-1", marks_obtained: null })],
      metadata: expect.objectContaining({
        subject_name: "হিদায়া",
        total_changed: 1,
        cleared_count: 1,
      }),
    });
  });

  it("saves 0 as a real mark (blank !== 0) and preserves marks_obtained <= total_marks guard", async () => {
    const resZero = await saveExamMarks(
      "exam-1",
      "হিদায়া",
      [
        {
          student_id: "stu-3",
          marks_obtained: 0,
          total_marks: 100,
        },
      ],
      "cls-1"
    );
    expect(resZero).toEqual({ success: true, clearedCount: 0 });
    const stu3Row = state.exam_results.find(
      (r) => r.student_id === "stu-3" && r.subject_name === "হিদায়া"
    );
    expect(stu3Row).toBeDefined();
    expect(stu3Row?.marks_obtained).toBe(0);

    // Existing marks_obtained <= total_marks guard remains enforced
    const resOver = await saveExamMarks(
      "exam-1",
      "হিদায়া",
      [
        {
          student_id: "stu-3",
          marks_obtained: 101,
          total_marks: 100,
        },
      ],
      "cls-1"
    );
    expect(resOver).toHaveProperty("error");
    expect(
      state.exam_results.find(
        (r) => r.student_id === "stu-3" && r.subject_name === "হিদায়া"
      )?.marks_obtained
    ).toBe(0);
  });

  it("verifies both dashboard MarksEntryClient and teacher-portal ExamMarksForm emit clear payloads for blanked saved marks", () => {
    const dashboardSrc = fs.readFileSync(
      path.join(process.cwd(), "app/dashboard/exams/[id]/marks/MarksEntryClient.tsx"),
      "utf8"
    );
    const teacherSrc = fs.readFileSync(
      path.join(process.cwd(), "app/teacher-portal/exams/ExamMarksForm.tsx"),
      "utf8"
    );

    expect(dashboardSrc).toContain("previouslySavedIds");
    expect(dashboardSrc).toContain("marks_obtained: null");
    expect(dashboardSrc).toContain("clear: true");

    expect(teacherSrc).toContain("saved.has(s.id)");
    expect(teacherSrc).toContain("marks_obtained: null");
    expect(teacherSrc).toContain("clear: true");
  });
});
