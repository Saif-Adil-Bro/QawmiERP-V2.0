import { auditMobileExamEvent, guardMobileExam } from "@/lib/mobile-exam-guard";
import { createMobileTableItemHandlers } from "@/lib/mobile-api";
import { softDeleteRows } from "@/lib/soft-delete";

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
  afterDelete: async (deleted, ctx, db) => {
    if (db && deleted?.id) {
      await softDeleteRows(db, "exam_results", (q) =>
        q.eq("exam_id", deleted.id).eq("madrasa_id", ctx.madrasaId),
      );
    }
    await auditMobileExamEvent("EXAM_DELETED", deleted.id, ctx);
  },
  detailSelect: "*, exam_results(*, students(id, first_name, last_name, roll_number))",
});

export { GET, PATCH, PUT, DELETE };
