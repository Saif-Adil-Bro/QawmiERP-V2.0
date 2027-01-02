import { createMobileTableHandlers } from "@/lib/mobile-api";
import { auditMobileRoutineEvent, guardMobileRoutine } from "@/lib/mobile-academic-guard";
import { parseRoutineItem } from "@/lib/routine-helper";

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
  presentRow: (row: any) => {
    const item = parseRoutineItem(row);
    const teacher = Array.isArray(row.teachers) ? row.teachers[0] : row.teachers;
    return {
      ...item,
      class_name: row.classes?.name ?? null,
      subject_name: row.subjects?.name ?? item.display_title ?? null,
      teacher_name: teacher
        ? [teacher.first_name, teacher.last_name].filter(Boolean).join(" ").trim() || null
        : null,
      room: item.clean_room || null,
    };
  },
});

export { GET, POST };
