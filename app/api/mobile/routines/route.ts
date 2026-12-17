import { createMobileTableHandlers } from "@/lib/mobile-api";
import { auditMobileRoutineEvent, guardMobileRoutine } from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "routines",
  module: "routineRead",
  writeModule: "routine",
  allowPortalRead: false,
  beforeWrite: guardMobileRoutine,
  afterCreate: async (row, ctx) => {
    await auditMobileRoutineEvent("ROUTINE_CREATED", row.id, ctx, row);
  },
  select:
    "id, madrasa_id, class_id, subject_id, teacher_id, day_of_week, start_time, end_time, room_number, routine_type, created_at, classes(id, name), subjects(id, name), teachers(id, first_name, last_name)",
  filterColumns: ["class_id", "teacher_id", "day_of_week"],
  defaultSort: "created_at",
  requiredFields: ["class_id", "day_of_week", "start_time", "end_time"],
});

export { GET, POST };
