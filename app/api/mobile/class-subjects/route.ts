import { createMobileTableHandlers } from "@/lib/mobile-api";
import { guardMobileClassSubject } from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "class_subjects",
  module: "classesRead",
  writeModule: "classes",
  allowPortalRead: false,
  beforeWrite: guardMobileClassSubject,
  select: "id, madrasa_id, class_id, subject_id, created_at, classes(id, name), subjects(id, name, code)",
  filterColumns: ["class_id", "subject_id"],
  defaultSort: "created_at",
  requiredFields: ["class_id", "subject_id"],
});

export { GET, POST };
