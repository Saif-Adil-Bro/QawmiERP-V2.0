import { createMobileTableItemHandlers } from "@/lib/mobile-api";
import {
  afterMobileKitabDelete,
  guardMobileKitab,
  syncMobileKitabToSyllabus,
} from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "kitab_logs",
  module: "kitabRead",
  writeModule: "kitab",
  deleteModule: "kitabDelete",
  allowPortalRead: false,
  beforeWrite: guardMobileKitab,
  afterUpdate: async (row, ctx, db) => {
    if (db && row?.student_id && row?.log_date && row?.kitab_name) {
      return await syncMobileKitabToSyllabus(db, ctx, row, "upsert");
    }
    return true;
  },
  afterDelete: afterMobileKitabDelete,
  detailSelect:
    "id, madrasa_id, student_id, teacher_id, log_date, kitab_name, page_from, page_to, performance_rating, notes, created_at, students(id, first_name, last_name, roll_number)",
});

export { GET, PATCH, PUT, DELETE };
