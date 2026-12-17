import { createMobileTableHandlers } from "@/lib/mobile-api";
import {
  mobileTeacherAttendanceBeforeWrite,
  presentMobileTeacherAttendanceRow,
} from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "teacher_attendance",
  module: "attendanceRead",
  writeModule: "attendance",
  allowPortalRead: false,
  select: "*, teachers(id, first_name, last_name, phone, designation)",
  filterColumns: ["teacher_id", "date", "status"],
  defaultSort: "date",
  requiredFields: ["teacher_id", "date", "status"],
  presentRow: presentMobileTeacherAttendanceRow,
  beforeWrite: mobileTeacherAttendanceBeforeWrite,
});

export { GET, POST };
