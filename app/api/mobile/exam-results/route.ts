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
  presentRow: (row: any) => {
    const obtained =
      row.marks_obtained === null || row.marks_obtained === undefined
        ? null
        : Number(row.marks_obtained);
    const total = Number(row.total_marks) > 0 ? Number(row.total_marks) : null;
    const student = Array.isArray(row.students) ? row.students[0] : row.students;
    const exam = Array.isArray(row.exams) ? row.exams[0] : row.exams;
    return {
      ...row,
      exam_name: exam?.title ?? null,
      student_name: student
        ? [student.first_name, student.last_name].filter(Boolean).join(" ").trim() || null
        : null,
      roll_number: student?.roll_number ?? null,
      percentage:
        obtained !== null && Number.isFinite(obtained) && total
          ? Number(((obtained / total) * 100).toFixed(2))
          : null,
    };
  },
});

export { GET, POST };
