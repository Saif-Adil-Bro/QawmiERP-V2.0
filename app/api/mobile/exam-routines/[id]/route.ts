import {
  auditMobileExamRoutineEvent,
  guardMobileExamRoutine,
  promoteLegacyExamRoutines,
} from "@/lib/mobile-exam-guard";
import { createMobileTableItemHandlers, mobileError } from "@/lib/mobile-api";
import { resolveMobileTeacherClassIds } from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "exam_routines",
  module: "exams",
  writeModule: "examsAdmin",
  allowPortalRead: false,
  portalTeacher: {
    resolveStudentIds: async (input) => {
      const ids = await resolveMobileTeacherClassIds(input);
      return ids ? [...ids] : null;
    },
    column: "class_id",
  },
  beforeRead: async ({ db, tenant }) => {
    await promoteLegacyExamRoutines(tenant, db);
    return undefined;
  },
  beforeWrite: async (input) => {
    // portalTeacher above is read-only intent: exam routine writes stay
    // with exam admins, never portal teachers.
    if ((input as any).ctx?.isPortalUser) {
      return mobileError("পরীক্ষার রুটিন পরিবর্তনের অনুমতি নেই।", 403, "FORBIDDEN");
    }
    await promoteLegacyExamRoutines(input.tenant, input.db);
    return guardMobileExamRoutine(input);
  },
  afterUpdate: async (row, ctx) => {
    await auditMobileExamRoutineEvent("EXAM_ROUTINE_UPDATED", row.id, ctx, row);
  },
  afterDelete: async (deleted, ctx) => {
    await auditMobileExamRoutineEvent("EXAM_ROUTINE_DELETED", deleted.id, ctx);
  },
  detailSelect: "*, subject:subjects(id, name), class:classes(id, name), exam:exams(id, title, year)",
});

export { GET, PATCH, PUT, DELETE };
