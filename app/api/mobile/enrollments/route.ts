import { createMobileTableHandlers } from "@/lib/mobile-api";
import { guardMobileEnrollmentWrite } from "@/lib/mobile-student-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "student_enrollments",
  module: "studentsRead",
  writeModule: "students",
  select: "*, students(id, first_name, last_name, roll_number), classes(id, name), academic_sessions(id, name)",
  filterColumns: ["student_id", "class_id", "session_id", "status"],
  defaultSort: "created_at",
  requiredFields: ["student_id", "class_id", "session_id"],
  beforeWrite: guardMobileEnrollmentWrite,
});

export { GET, POST };
