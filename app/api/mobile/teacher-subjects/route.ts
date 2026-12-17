import { createMobileTableHandlers } from "@/lib/mobile-api";
import { mobileTeacherSubjectsBeforeWrite } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "teacher_subjects",
  module: "teachersRead",
  writeModule: "teachers",
  createPermissions: ["teacher.edit"],
  select:
    "id, madrasa_id, teacher_id, class_id, subject_id, created_at, teachers(id, first_name, last_name), classes(id, name), subjects(id, name, code)",
  filterColumns: ["teacher_id", "class_id", "subject_id"],
  defaultSort: "created_at",
  requiredFields: ["teacher_id", "class_id", "subject_id"],
  beforeWrite: mobileTeacherSubjectsBeforeWrite,
});

export { GET, POST };
