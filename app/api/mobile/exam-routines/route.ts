import {
  auditMobileExamRoutineEvent,
  guardMobileExamRoutine,
  promoteLegacyExamRoutines,
} from "@/lib/mobile-exam-guard";
import { createMobileTableHandlers, mobileError } from "@/lib/mobile-api";
import { resolveMobileTeacherClassIds } from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "exam_routines",
  module: "exams",
  writeModule: "examsAdmin",
  allowPortalRead: false,
  // Portal teachers read their own classes' exam routine (was 403 for
  // every portal user, so the app exam-routine screen could never load).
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
  afterCreate: async (row, ctx) => {
    await auditMobileExamRoutineEvent("EXAM_ROUTINE_CREATED", row.id, ctx, row);
  },
  select: "*, subject:subjects(id, name), class:classes(id, name), exam:exams(id, title, year)",
  filterColumns: ["exam_id", "class_id", "subject_id", "exam_date"],
  defaultSort: "exam_date",
  requiredFields: ["exam_id", "class_id", "exam_date", "start_time", "end_time"],
});

export { GET, POST };
