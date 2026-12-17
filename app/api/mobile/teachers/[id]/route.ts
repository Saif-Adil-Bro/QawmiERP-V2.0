import { createMobileTableItemHandlers } from "@/lib/mobile-api";
import { mobileTeachersBeforeWrite } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "teachers",
  module: "teachersRead",
  writeModule: "teachers",
  updatePermissions: ["teacher.edit"],
  deletePermissions: ["teacher.archive"],
  detailSelect:
    "id, madrasa_id, first_name, last_name, phone, email, designation, created_at, teacher_subjects(id, teacher_id, class_id, subject_id, classes(id, name), subjects(id, name))",
  beforeWrite: mobileTeachersBeforeWrite,
});

export { GET, PATCH, PUT, DELETE };
