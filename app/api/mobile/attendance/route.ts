import { createMobileTableHandlers } from "@/lib/mobile-api";
import { mobileAttendanceBeforeWrite } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "attendance",
  module: "attendanceRead",
  writeModule: "attendance",
  createPermissions: ["attendance.create"],
  allowPortalRead: false,
  select: "*, students(id, first_name, last_name, roll_number, class_id)",
  filterColumns: ["student_id", "date", "status"],
  defaultSort: "date",
  requiredFields: ["student_id", "date", "status"],
  beforeWrite: mobileAttendanceBeforeWrite,
});

export { GET, POST };
