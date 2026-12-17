import { createMobileTableItemHandlers } from "@/lib/mobile-api";
import { auditMobileRoutineEvent, guardMobileRoutine } from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "routines",
  module: "routineRead",
  writeModule: "routine",
  deleteModule: "routineDelete",
  allowPortalRead: false,
  beforeWrite: guardMobileRoutine,
  afterUpdate: async (row, ctx) => {
    await auditMobileRoutineEvent("ROUTINE_UPDATED", row.id, ctx, row);
  },
  afterDelete: async (deleted, ctx) => {
    await auditMobileRoutineEvent("ROUTINE_DELETED", deleted.id, ctx);
  },
  detailSelect:
    "id, madrasa_id, class_id, subject_id, teacher_id, day_of_week, start_time, end_time, room_number, routine_type, created_at, classes(id, name), subjects(id, name), teachers(id, first_name, last_name)",
});

export { GET, PATCH, PUT, DELETE };
