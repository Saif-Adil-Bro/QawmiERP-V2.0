import {
  auditMobileExamRoutineEvent,
  guardMobileExamRoutine,
  promoteLegacyExamRoutines,
} from "@/lib/mobile-exam-guard";
import { createMobileTableHandlers } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "exam_routines",
  module: "exams",
  writeModule: "examsAdmin",
  allowPortalRead: false,
  beforeRead: async ({ db, tenant }) => {
    await promoteLegacyExamRoutines(tenant, db);
    return undefined;
  },
  beforeWrite: async (input) => {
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
