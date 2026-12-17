import { auditMobileExamEvent, guardMobileExam } from "@/lib/mobile-exam-guard";
import { createMobileTableItemHandlers } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "exams",
  module: "exams",
  writeModule: "examsAdmin",
  allowPortalRead: false,
  beforeWrite: guardMobileExam,
  afterUpdate: async (row, ctx) => {
    await auditMobileExamEvent("EXAM_UPDATED", row.id, ctx, row);
  },
  afterDelete: async (deleted, ctx) => {
    await auditMobileExamEvent("EXAM_DELETED", deleted.id, ctx);
  },
  detailSelect: "*, exam_results(*, students(id, first_name, last_name, roll_number))",
});

export { GET, PATCH, PUT, DELETE };
