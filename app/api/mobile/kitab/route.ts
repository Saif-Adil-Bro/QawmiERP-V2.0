import { createMobileTableHandlers } from "@/lib/mobile-api";
import {
  guardMobileKitab,
  resolveMobileKitabTeacherStudentIds,
  syncMobileKitabToSyllabus,
} from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "kitab_logs",
  module: "kitabRead",
  writeModule: "kitab",
  allowPortalRead: false,
  portalTeacher: { resolveStudentIds: resolveMobileKitabTeacherStudentIds, column: "student_id" },
  filterAliases: { date: "log_date" },
  beforeWrite: guardMobileKitab,
  afterCreate: async (row, ctx, db) => {
    if (db && row?.student_id && row?.log_date && row?.kitab_name) {
      return await syncMobileKitabToSyllabus(db, ctx, row, "upsert");
    }
    return true;
  },
  select:
    "id, madrasa_id, student_id, teacher_id, log_date, kitab_name, page_from, page_to, performance_rating, notes, created_at, students(id, first_name, last_name, roll_number)",
  filterColumns: ["student_id", "log_date"],
  defaultSort: "log_date",
  requiredFields: ["student_id", "kitab_name"],
});

export { GET, POST };
