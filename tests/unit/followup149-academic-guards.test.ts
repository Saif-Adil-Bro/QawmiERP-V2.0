import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MODULE_POLICIES } from "@/lib/action-authorization";
import { isActionModuleKeyBlocked } from "@/lib/module-access";
import {
  guardMobileClass,
  guardMobileKitab,
  guardMobileQuestion,
  guardMobileRoutine,
  guardMobileSession,
  mobileAssignmentsBeforeCreate,
  mobileSyllabusBeforeCreate,
  mobileSyllabusBeforeDelete,
} from "@/lib/mobile-academic-guard";
import { guardMobileExamRoutine } from "@/lib/mobile-exam-guard";
import { generatePaperFromBlueprint } from "@/lib/autoPaperEngine";

const REPO_ROOT = process.cwd();
const TENANT_A = "11111111-1111-4111-8111-111111111111";
const USER_A = "22222222-2222-4222-8222-222222222222";
const CLASS_A = "33333333-3333-4333-8333-333333333333";
const CLASS_B = "44444444-4444-4444-8444-444444444444";
const SUBJECT_A = "55555555-5555-4555-8555-555555555555";
const TEACHER_A = "66666666-6666-4666-8666-666666666666";
const STUDENT_A = "77777777-7777-4777-8777-777777777777";
const EXAM_A = "88888888-8888-4888-8888-888888888888";

type QueryState = {
  table: string;
  op: "select" | "insert" | "update" | "delete";
  eqs: Record<string, any>;
  neqs: Record<string, any>;
  payload?: any;
  head?: boolean;
};

function createQueryBuilder(
  table: string,
  resolver: (st: QueryState) => Promise<{ data?: any; count?: number | null; error: any }>
) {
  const st: QueryState = { table, op: "select", eqs: {}, neqs: {} };
  const builder: any = {
    select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
      if (opts?.head) st.head = true;
      return builder;
    },
    insert: (payload: any) => {
      st.op = "insert";
      st.payload = payload;
      return builder;
    },
    update: (payload: any) => {
      st.op = "update";
      st.payload = payload;
      return builder;
    },
    delete: () => {
      st.op = "delete";
      return builder;
    },
    eq: (col: string, val: any) => {
      st.eqs[col] = val;
      return builder;
    },
    neq: (col: string, val: any) => {
      st.neqs[col] = val;
      return builder;
    },
    in: () => builder,
    order: () => builder,
    limit: () => builder,
    range: () => builder,
    maybeSingle: async () => resolver(st),
    single: async () => resolver(st),
    then: (resolve: any, reject: any) => resolver(st).then(resolve, reject),
  };
  return builder;
}

describe("FOLLOWUP149 — Academic Guards, Tenant Isolation, Invariants & Mobile Parity", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("1. Narrowed academic admin policies exclude ordinary teachers/ustads/hifz_teachers & map sessions in module-access", () => {
    const adminOnlyKeys = [
      "sessions",
      "classesAdmin",
      "subjectsAdmin",
      "syllabusAdmin",
      "questionsAdmin",
      "routineDelete",
      "kitabDelete",
    ] as const;

    for (const key of adminOnlyKeys) {
      const policy = MODULE_POLICIES[key];
      expect(policy).toBeDefined();
      expect(policy.roles).not.toContain("teacher");
      expect(policy.roles).not.toContain("ustad");
      expect(policy.roles).not.toContain("hifz_teacher");
      expect(policy.roles).not.toContain("attendance_manager");
      expect(policy.denyRoles).toEqual(expect.arrayContaining(["student", "parent", "guardian"]));
    }

    // Sessions mapped via allOf(academic, students) so blocking both blocks sessions while preserving FOLLOWUP99 contract
    expect(isActionModuleKeyBlocked("sessions", ["academic"])).toBe(false);
    expect(isActionModuleKeyBlocked("sessions", ["academic", "students"])).toBe(true);
    expect(isActionModuleKeyBlocked("classesAdmin", ["academic"])).toBe(true);
    expect(isActionModuleKeyBlocked("routineDelete", ["academic"])).toBe(true);
    expect(isActionModuleKeyBlocked("kitabDelete", ["academic"])).toBe(true);
  });

  it("2. Unauthenticated or guardian callers are denied on getSubjects / getSubjectById / getQuestions (no seed/cross-tenant leak)", async () => {
    vi.resetModules();
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn().mockResolvedValue({
        allowed: false,
        error: "অনুমতি নেই।",
        fallback: { error: "অনুমতি নেই।" },
      }),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: vi.fn().mockRejectedValue(new Error("Should not query DB when denied")),
      createAdminClient: vi.fn().mockRejectedValue(new Error("Should not query DB when denied")),
    }));

    const { getSubjects, getSubjectById } = await import("@/app/actions/subjects");
    const { getQuestions } = await import("@/app/actions/questions");

    expect(await getSubjects()).toEqual([]);
    expect(await getSubjectById(SUBJECT_A)).toBeNull();
    expect(await getQuestions()).toEqual([]);
  });

  it("3. Cross-tenant updateSubject fails honestly when 0 rows are affected", async () => {
    vi.resetModules();
    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn().mockResolvedValue({
        allowed: true,
        userId: USER_A,
        madrasaId: TENANT_A,
        logAudit: vi.fn(),
      }),
    }));
    const mockDb = {
      from: (table: string) =>
        createQueryBuilder(table, async (st) => {
          if (table === "subjects" && st.op === "select") {
            return { data: [], error: null };
          }
          if (table === "subjects" && st.op === "update") {
            // 0 rows matched (cross-tenant ID)
            return { data: [], error: null };
          }
          return { data: null, error: null };
        }),
    };
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: vi.fn().mockResolvedValue(mockDb),
      createAdminClient: vi.fn().mockResolvedValue(mockDb),
    }));

    const { updateSubject } = await import("@/app/actions/subjects");
    const fd = new FormData();
    fd.set("name", "Fiqh");
    const res = await updateSubject("foreign-subject-id", null, fd);
    expect(res).toHaveProperty("error");
    expect((res as any).success).not.toBe(true);
  });

  it("4. Linked class delete is blocked with clear conflict error (mobile guard + SQL counts)", async () => {
    const db = {
      from: (table: string) =>
        createQueryBuilder(table, async (st) => {
          if (table === "classes") return { data: { id: CLASS_A }, error: null };
          if (table === "students" && st.head) return { count: 4, error: null };
          return { count: 0, error: null };
        }),
    } as any;

    const blocked = await guardMobileClass({
      db,
      tenant: TENANT_A,
      actor: USER_A,
      id: CLASS_A,
      operation: "delete",
      payload: {},
    });
    expect(blocked?.status).toBe(409);
    const json = await blocked!.json();
    expect(json.code).toBe("CLASS_HAS_LINKED_RECORDS");
  });

  it("5. Mobile routine guard blocks teacher out-of-scope edits, non-create/edit permission cross-use, and class/teacher/room time overlap", async () => {
    // 5a. Teacher assigned ONLY to CLASS_A cannot edit/delete CLASS_B routine
    const teacherCtx = {
      userId: USER_A,
      email: "ustad@example.com",
      madrasaId: TENANT_A,
      role: "teacher",
      roles: ["teacher"],
      permissions: ["routine.view"],
      isPortalUser: false,
      user: { id: USER_A },
      userRow: { role: "teacher", full_name: "Ustad Karim" },
      permCtx: null,
    } as any;

    const teacherDb = {
      from: (table: string) =>
        createQueryBuilder(table, async () => {
          if (table === "teachers") return { data: { id: TEACHER_A }, error: null };
          if (table === "classes") return { data: [{ id: CLASS_A }], error: null };
          if (table === "teacher_subjects") return { data: [], error: null };
          if (table === "routines") return { data: { id: "rt-1", class_id: CLASS_B }, error: null };
          return { data: null, error: null };
        }),
    } as any;

    const scopeBlocked = await guardMobileRoutine({
      db: teacherDb,
      tenant: TENANT_A,
      actor: USER_A,
      ctx: teacherCtx,
      id: "rt-1",
      operation: "delete",
      payload: {},
    });
    expect(scopeBlocked?.status).toBe(403);

    // 5b. Custom role with ONLY routine.create cannot PATCH
    const createOnlyCtx = {
      ...teacherCtx,
      role: "custom_scheduler",
      roles: ["custom_scheduler"],
      permissions: ["routine.create"],
      userRow: { role: "custom_scheduler" },
    };
    const permSplitBlocked = await guardMobileRoutine({
      db: teacherDb,
      tenant: TENANT_A,
      actor: USER_A,
      ctx: createOnlyCtx,
      id: "rt-1",
      operation: "update",
      payload: { start_time: "09:00", end_time: "10:00" },
    });
    expect(permSplitBlocked?.status).toBe(403);

    // 5c. Overlapping routine for same class / teacher / room returns 409
    const adminCtx = {
      ...teacherCtx,
      role: "admin",
      roles: ["admin"],
      permissions: ["academic.manage"],
      userRow: { role: "admin" },
    };
    const overlapDb = {
      from: (table: string) =>
        createQueryBuilder(table, async () => {
          if (table === "classes") return { data: { id: CLASS_A }, error: null };
          if (table === "teachers") return { data: { id: TEACHER_A }, error: null };
          if (table === "routines") {
            return {
              data: [
                {
                  id: "existing-rt",
                  class_id: CLASS_B,
                  teacher_id: TEACHER_A,
                  start_time: "09:00:00",
                  end_time: "10:00:00",
                  room_number: "Room-101",
                },
              ],
              error: null,
            };
          }
          return { data: null, error: null };
        }),
    } as any;

    const teacherConflict = await guardMobileRoutine({
      db: overlapDb,
      tenant: TENANT_A,
      actor: USER_A,
      ctx: adminCtx,
      operation: "create",
      payload: {
        class_id: CLASS_A,
        teacher_id: TEACHER_A,
        day_of_week: "Saturday",
        start_time: "09:30",
        end_time: "10:30",
        room_number: "Room-202",
        routine_type: "Class",
      },
    });
    expect(teacherConflict?.status).toBe(409);
    expect((await teacherConflict!.json()).code).toBe("ROUTINE_TEACHER_CONFLICT");

    const roomConflict = await guardMobileRoutine({
      db: overlapDb,
      tenant: TENANT_A,
      actor: USER_A,
      ctx: adminCtx,
      operation: "create",
      payload: {
        class_id: CLASS_A,
        day_of_week: "Saturday",
        start_time: "09:30",
        end_time: "10:30",
        room_number: "Room-101",
        routine_type: "Class",
      },
    });
    expect(roomConflict?.status).toBe(409);
    expect((await roomConflict!.json()).code).toBe("ROUTINE_ROOM_CONFLICT");
  });

  it("6. Mobile exam routine guard blocks same-date class or room time overlap", async () => {
    vi.resetModules();
    vi.doMock("@/lib/lock-guards", () => ({
      assertExamUnlocked: vi.fn().mockResolvedValue({ locked: false }),
    }));
    const { guardMobileExamRoutine: freshGuard } = await import("@/lib/mobile-exam-guard");

    const db = {
      from: (table: string) =>
        createQueryBuilder(table, async (st) => {
          if (table === "exams") return { data: { id: EXAM_A }, error: null };
          if (table === "classes") return { data: { id: CLASS_A }, error: null };
          if (table === "subjects") return { data: { id: SUBJECT_A }, error: null };
          if (table === "exam_routines") {
            // First query checks exact duplicate (subject_id eq), second query checks same-date overlap
            if (st.eqs.subject_id) return { data: [], error: null };
            return {
              data: [
                {
                  id: "er-existing",
                  class_id: CLASS_A,
                  start_time: "10:00:00",
                  end_time: "12:00:00",
                  room_number: "Hall-1",
                },
              ],
              error: null,
            };
          }
          return { data: null, error: null };
        }),
    } as any;

    const overlapRes = await freshGuard({
      db,
      tenant: TENANT_A,
      actor: USER_A,
      operation: "create",
      payload: {
        exam_id: EXAM_A,
        class_id: CLASS_A,
        subject_id: SUBJECT_A,
        exam_date: "2026-12-25",
        start_time: "11:00",
        end_time: "13:00",
        room_number: "Hall-2",
      },
    });
    expect(overlapRes?.status).toBe(409);
    expect((await overlapRes!.json()).code).toBe("EXAM_ROUTINE_CLASS_CONFLICT");
  });

  it("7. Mobile kitab guard blocks student_id repointing on PATCH and future log_date", async () => {
    const adminCtx = {
      userId: USER_A,
      email: "admin@example.com",
      madrasaId: TENANT_A,
      role: "admin",
      roles: ["admin"],
      permissions: ["academic.manage"],
      isPortalUser: false,
      user: { id: USER_A },
      userRow: { role: "admin" },
      permCtx: null,
    } as any;

    const db = {
      from: (table: string) =>
        createQueryBuilder(table, async () => {
          if (table === "kitab_logs") {
            return {
              data: {
                id: "klog-1",
                student_id: STUDENT_A,
                teacher_id: TEACHER_A,
                log_date: "2026-05-01",
                kitab_name: "হিদায়া",
              },
              error: null,
            };
          }
          return { data: null, error: null };
        }),
    } as any;

    const repointRes = await guardMobileKitab({
      db,
      tenant: TENANT_A,
      actor: USER_A,
      ctx: adminCtx,
      id: "klog-1",
      operation: "update",
      payload: {
        student_id: "99999999-9999-4999-8999-999999999999",
        kitab_name: "হিদায়া",
      },
    });
    expect(repointRes?.status).toBe(403);
    expect((await repointRes!.json()).code).toBe("IMMUTABLE_STUDENT_ID");

    const futureRes = await guardMobileKitab({
      db,
      tenant: TENANT_A,
      actor: USER_A,
      ctx: adminCtx,
      operation: "create",
      payload: {
        student_id: STUDENT_A,
        kitab_name: "হিদায়া",
        log_date: "2099-01-01",
      },
    });
    expect(futureRes?.status).toBe(400);
    expect((await futureRes!.json()).code).toBe("FUTURE_DATE_FORBIDDEN");
  });

  it("8. Mobile session guard prevents deleting active session & clears old active flag to prevent two active sessions", async () => {
    const clearSpy = vi.fn();
    const db = {
      from: (table: string) =>
        createQueryBuilder(table, async (st) => {
          if (table === "academic_sessions" && st.op === "select") {
            if (st.eqs.id === "sess-active") {
              return { data: { id: "sess-active", name: "2025-26", is_active: true, status: "ACTIVE" }, error: null };
            }
            return { data: [{ id: "sess-old", name: "2024-25" }], error: null };
          }
          if (table === "academic_sessions" && st.op === "update") {
            clearSpy(st.payload);
            return { data: [], error: null };
          }
          return { data: null, error: null };
        }),
    } as any;

    const delBlocked = await guardMobileSession({
      db,
      tenant: TENANT_A,
      actor: USER_A,
      id: "sess-active",
      operation: "delete",
      payload: {},
    });
    expect(delBlocked?.status).toBe(409);
    expect((await delBlocked!.json()).code).toBe("ACTIVE_SESSION_DELETE_BLOCKED");

    const archivedActive = await guardMobileSession({
      db,
      tenant: TENANT_A,
      actor: USER_A,
      operation: "create",
      payload: { name: "2027-28", status: "ARCHIVED", is_active: true },
    });
    expect(archivedActive?.status).toBe(400);

    const activateNew = await guardMobileSession({
      db,
      tenant: TENANT_A,
      actor: USER_A,
      operation: "create",
      payload: { name: "2026-27", status: "ACTIVE", is_active: true },
    });
    expect(activateNew).toBeUndefined();
    expect(clearSpy).toHaveBeenCalledWith({ is_active: false });
  });

  it("9. Mobile assignment & syllabus guards reject bogus class_id/student_id, ignore client teacher_name, and block syllabus delete when daily_classes linked", async () => {
    const adminCtx = {
      userId: USER_A,
      email: "admin@example.com",
      madrasaId: TENANT_A,
      role: "admin",
      roles: ["admin"],
      permissions: ["academic.manage"],
      isPortalUser: false,
      user: { id: USER_A },
      userRow: { role: "admin", full_name: "Server Real Name" },
      permCtx: null,
    } as any;

    const bogusDb = {
      from: (table: string) =>
        createQueryBuilder(table, async () => {
          if (table === "classes") return { data: null, error: null };
          return { data: null, error: null };
        }),
    } as any;

    const bogusClass = await mobileAssignmentsBeforeCreate({
      db: bogusDb,
      ctx: adminCtx,
      body: { title: "HW 1", class_id: "non-existent-class", teacher_name: "Spoofed Name" },
    });
    expect(bogusClass.error?.status).toBe(404);

    const validDb = {
      from: (table: string) =>
        createQueryBuilder(table, async () => {
          if (table === "classes") return { data: { id: CLASS_A, name: "Hidayatun Nahw" }, error: null };
          if (table === "students") return { data: null, error: null };
          return { data: null, error: null };
        }),
    } as any;

    const bogusStudent = await mobileAssignmentsBeforeCreate({
      db: validDb,
      ctx: adminCtx,
      body: {
        title: "HW 2",
        class_id: CLASS_A,
        target_type: "STUDENT",
        student_id: "foreign-student",
      },
    });
    expect(bogusStudent.error?.status).toBe(404);

    const okAssignment = await mobileAssignmentsBeforeCreate({
      db: validDb,
      ctx: adminCtx,
      body: {
        title: "HW 3",
        class_id: CLASS_A,
        teacher_name: "Spoofed Client Name",
      },
    });
    expect(okAssignment.error).toBeUndefined();
    expect(okAssignment.item?.teacher_name).toBe("Server Real Name");

    // Duplicate ACTIVE syllabus blocked
    const dupSyl = await mobileSyllabusBeforeCreate({
      db: {
        from: (t: string) =>
          createQueryBuilder(t, async () => ({ data: { id: t === "classes" ? CLASS_A : SUBJECT_A }, error: null })),
      } as any,
      ctx: adminCtx,
      body: { title: "Nahw Syllabus", class_id: CLASS_A, subject_id: SUBJECT_A, session_id: "s1", status: "ACTIVE" },
      items: [{ id: "syl-1", class_id: CLASS_A, subject_id: SUBJECT_A, session_id: "s1", status: "ACTIVE" }],
    });
    expect(dupSyl.error?.status).toBe(409);

    // Linked daily_classes blocks syllabus delete
    const delSyl = await mobileSyllabusBeforeDelete({
      id: "syl-1",
      store: { daily_classes: [{ id: "dc-1", syllabus_id: "syl-1" }] },
    });
    expect(delSyl?.status).toBe(409);
  });

  it("10. Mobile questions unified on SQL question_bank & guard rejects non-positive marks or foreign refs", async () => {
    const mobileQuestionsRoute = fs.readFileSync(
      path.join(REPO_ROOT, "app/api/mobile/questions/route.ts"),
      "utf8"
    );
    const mobileQuestionsItemRoute = fs.readFileSync(
      path.join(REPO_ROOT, "app/api/mobile/questions/[id]/route.ts"),
      "utf8"
    );
    expect(mobileQuestionsRoute).toContain('table: "question_bank"');
    expect(mobileQuestionsRoute).not.toContain('storeKey: "questions_bank"');
    expect(mobileQuestionsItemRoute).toContain('deleteModule: "questionsAdmin"');

    const db = {
      from: (table: string) =>
        createQueryBuilder(table, async () => ({ data: null, error: null })),
    } as any;

    const badMarks = await guardMobileQuestion({
      db,
      tenant: TENANT_A,
      actor: USER_A,
      operation: "create",
      payload: {
        class_id: CLASS_A,
        subject_id: SUBJECT_A,
        question_text: "কুরআন শরীফের প্রথম সূরা কোনটি?",
        marks: -5,
      },
    });
    expect(badMarks?.status).toBe(400);

    const missingRef = await guardMobileQuestion({
      db,
      tenant: TENANT_A,
      actor: USER_A,
      operation: "create",
      payload: {
        class_id: CLASS_A,
        subject_id: SUBJECT_A,
        question_text: "কুরআন শরীফের প্রথম সূরা কোনটি?",
        marks: 10,
      },
    });
    expect(missingRef?.status).toBe(404);
  });

  it("11. Metadata save failure (saveMadrasaMetadata / writeJsonStore false) returns honest error — never fake success", async () => {
    vi.resetModules();
    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/lib/portal/identity", () => ({
      webIdentity: vi.fn().mockResolvedValue({
        tenant: TENANT_A,
        user: { id: USER_A },
        userRow: { role: "admin" },
      }),
      webTeacher: vi.fn().mockResolvedValue(null),
      hasRole: vi.fn().mockReturnValue(false),
    }));
    vi.doMock("@/lib/permissions-server", () => ({
      requirePermission: vi.fn().mockResolvedValue({ allowed: true }),
    }));
    vi.doMock("@/lib/module-scope", () => ({
      getModuleClassScope: vi.fn().mockResolvedValue(null),
      isClassInModuleScope: vi.fn().mockReturnValue(true),
      NOORANI_OUT_OF_SCOPE_ERROR_BN: "out of scope",
    }));
    vi.doMock("@/lib/sessions", () => ({
      getMadrasaMetadata: vi.fn().mockResolvedValue({ noorani_progress: {} }),
      saveMadrasaMetadata: vi.fn().mockResolvedValue(false),
    }));
    vi.doMock("@/lib/supabase/server", () => ({
      createAdminClient: vi.fn().mockResolvedValue({
        from: () => createQueryBuilder("students", async () => ({ data: { id: STUDENT_A, class_id: CLASS_A }, error: null })),
      }),
    }));

    const { saveStudentNooraniProgress } = await import("@/app/actions/noorani");
    const webRes = await saveStudentNooraniProgress(STUDENT_A, { currentTakhtiId: 2 });
    expect(webRes.success).toBe(false);
    expect(webRes.error).toBeTruthy();

    // Mobile noorani POST also returns 500 when writeJsonStore returns false
    vi.resetModules();
    vi.doMock("@/lib/mobile-api", async (importOriginal) => {
      const orig: any = await importOriginal();
      return {
        ...orig,
        authenticateMobileRequest: vi.fn().mockResolvedValue({
          ok: true,
          adminClient: {
            from: () => createQueryBuilder("students", async () => ({ data: { id: STUDENT_A, class_id: CLASS_A }, error: null })),
          },
          ctx: {
            userId: USER_A,
            email: "admin@example.com",
            madrasaId: TENANT_A,
            role: "admin",
            roles: ["admin"],
            permissions: ["hifz.edit"],
            isPortalUser: false,
            user: { id: USER_A },
            userRow: { role: "admin" },
            permCtx: null,
          },
        }),
      };
    });
    vi.doMock("@/lib/madrasa-store", () => ({
      readJsonStore: vi.fn().mockResolvedValue({ noorani_progress: {} }),
      writeJsonStore: vi.fn().mockResolvedValue(false),
    }));
    vi.doMock("@/lib/module-scope", () => ({
      getModuleClassScope: vi.fn().mockResolvedValue(null),
      isClassInModuleScope: vi.fn().mockReturnValue(true),
      NOORANI_OUT_OF_SCOPE_ERROR_BN: "out of scope",
    }));

    const { POST: nooraniPost } = await import("@/app/api/mobile/noorani/route");
    const req = new NextRequest("http://localhost:3000/api/mobile/noorani", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ student_id: STUDENT_A, currentTakhtiId: 3 }),
    });
    const mobRes = await nooraniPost(req);
    expect(mobRes.status).toBe(500);
    expect((await mobRes.json()).code).toBe("STORE_WRITE_FAILED");
  });

  it("12. Question scanner & OCR enforce staff guard (403), MIME/size checks, sanitized errors & autoPaperEngine never fabricates synthetic questions", async () => {
    vi.resetModules();
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn().mockResolvedValue({
        allowed: false,
        errorCode: "FORBIDDEN",
        error: "প্রশ্নব্যাংক ব্যবহারের অনুমতি নেই।",
        fallback: { error: "প্রশ্নব্যাংক ব্যবহারের অনুমতি নেই।" },
      }),
    }));

    const { POST: scanPost } = await import("@/app/api/gemini/scan-question/route");
    const { POST: ocrPost } = await import("@/app/api/ocr/paddle/route");

    const scanDenied = await scanPost(
      new NextRequest("http://localhost:3000/api/gemini/scan-question", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ imageBase64: "abc", mimeType: "image/png" }),
      })
    );
    expect(scanDenied.status).toBe(403);

    const ocrDenied = await ocrPost(
      new NextRequest("http://localhost:3000/api/ocr/paddle", { method: "POST" })
    );
    expect(ocrDenied.status).toBe(403);

    // Check MIME validation & no API key env name leak
    vi.resetModules();
    vi.doMock("@/lib/action-authorization", () => ({
      writeGuard: vi.fn().mockResolvedValue({
        allowed: true,
        userId: USER_A,
        madrasaId: TENANT_A,
        logAudit: vi.fn(),
      }),
    }));
    const { POST: scanPostAllowed } = await import("@/app/api/gemini/scan-question/route");
    const badMime = await scanPostAllowed(
      new NextRequest("http://localhost:3000/api/gemini/scan-question", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ imageBase64: "AAAA", mimeType: "text/html" }),
      })
    );
    expect(badMime.status).toBe(400);

    const scanSrc = fs.readFileSync(path.join(REPO_ROOT, "app/api/gemini/scan-question/route.ts"), "utf8");
    const ocrSrc = fs.readFileSync(path.join(REPO_ROOT, "app/api/ocr/paddle/route.ts"), "utf8");
    expect(scanSrc).not.toContain("env.local এ OPENROUTER_API_KEY");
    expect(ocrSrc).not.toContain("PADDLE_OCR_API_URL সেট করুন");

    // No runtime DDL / raw postgres import in questions.ts & SQL migration exists
    const questionsActionSrc = fs.readFileSync(path.join(REPO_ROOT, "app/actions/questions.ts"), "utf8");
    expect(questionsActionSrc).not.toContain('from "postgres"');
    expect(questionsActionSrc).not.toContain("ALTER TABLE");
    expect(questionsActionSrc).not.toContain("CREATE TABLE");
    expect(fs.existsSync(path.join(REPO_ROOT, "supabase_followup149_question_bank_exam_papers.sql"))).toBe(true);

    // Auto-paper engine does NOT invent synthetic questions when bank is short
    const generated = generatePaperFromBlueprint(
      {
        id: "test-bp",
        name: "Test Blueprint",
        description: "Test",
        totalMarks: 25,
        time: "1 hour",
        paperInstructions: "Answer all",
        isSectioned: false,
        items: [
          {
            id: "i1",
            category: "short",
            label: "সংক্ষিপ্ত প্রশ্ন",
            count: 5,
            marksPerQuestion: 5,
            totalMarks: 25,
          },
        ],
      },
      [
        {
          id: "real-q-1",
          question_text: "বাস্তব প্রশ্ন ১",
          question_type: "short",
          marks: 5,
          chapter: "অধ্যায় ১",
          difficulty: "medium",
        },
      ]
    );
    expect(generated.flatQuestions.length).toBe(1);
    expect(generated.flatQuestions[0].id).toContain("real-q-1");
    expect(generated.flatQuestions[0].question_text).toBe("বাস্তব প্রশ্ন ১");
    expect(generated.warnings.length).toBeGreaterThan(0);
  });
});
