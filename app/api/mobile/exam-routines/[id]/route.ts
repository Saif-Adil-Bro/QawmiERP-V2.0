import {
  auditMobileExamRoutineEvent,
  guardMobileExamRoutine,
  promoteLegacyExamRoutines,
} from "@/lib/mobile-exam-guard";
import { createMobileTableItemHandlers } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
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
  afterUpdate: async (row, ctx) => {
    await auditMobileExamRoutineEvent("EXAM_ROUTINE_UPDATED", row.id, ctx, row);
  },
  afterDelete: async (deleted, ctx) => {
    await auditMobileExamRoutineEvent("EXAM_ROUTINE_DELETED", deleted.id, ctx);
  },
  detailSelect: "*, subject:subjects(id, name), class:classes(id, name), exam:exams(id, title, year)",
});

export { GET, PATCH, PUT, DELETE };
