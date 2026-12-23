import { auditMobileExamResultEvent, guardMobileResult } from "@/lib/mobile-exam-guard";
import { resolveMobileKitabTeacherStudentIds } from "@/lib/mobile-academic-guard";
import { createMobileTableItemHandlers } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "exam_results",
  module: "exams",
  allowPortalRead: false,
  portalTeacher: { resolveStudentIds: resolveMobileKitabTeacherStudentIds, column: "student_id" },
  beforeWrite: guardMobileResult,
  afterUpdate: async (row, ctx) => {
    await auditMobileExamResultEvent("EXAM_MARKS_UPDATED", row.id, ctx, row);
  },
  afterDelete: async (deleted, ctx) => {
    await auditMobileExamResultEvent("EXAM_MARKS_DELETED", deleted.id, ctx);
  },
  detailSelect: "*, exams(id, title), students(id, first_name, last_name, roll_number)",
});

export { GET, PATCH, PUT, DELETE };
