import { auditMobileExamResultEvent, guardMobileResult } from "@/lib/mobile-exam-guard";
import { resolveMobileKitabTeacherStudentIds } from "@/lib/mobile-academic-guard";
import { createMobileTableHandlers } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "exam_results",
  module: "exams",
  allowPortalRead: false,
  portalTeacher: { resolveStudentIds: resolveMobileKitabTeacherStudentIds, column: "student_id" },
  beforeWrite: guardMobileResult,
  afterCreate: async (row, ctx) => {
    await auditMobileExamResultEvent("EXAM_MARKS_ENTERED", row.id, ctx, row);
  },
  select: "*, exams(id, title), students(id, first_name, last_name, roll_number)",
  filterColumns: ["exam_id", "student_id", "subject_name"],
  defaultSort: "created_at",
  requiredFields: ["exam_id", "student_id", "subject_name", "marks_obtained", "total_marks"],
});

export { GET, POST };
