import { createMobileTableItemHandlers } from "@/lib/mobile-api";
import { mobileAttendanceBeforeWrite } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "attendance",
  module: "attendanceRead",
  writeModule: "attendance",
  deleteModule: "attendanceDelete",
  updatePermissions: ["attendance.edit", "attendance.approve"],
  deletePermissions: ["attendance.delete"],
  allowPortalRead: false,
  detailSelect: "*, students(id, first_name, last_name, roll_number, class_id)",
  beforeWrite: mobileAttendanceBeforeWrite,
});

export { GET, PATCH, PUT, DELETE };
