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
  // Guardian push for the new entry — fail-soft, never blocks the save.
  afterCreate: async (row, ctx) => {
    try {
      const { notifyAttendanceGuardians } = await import(
        "@/lib/notifications/attendance-push"
      );
      await notifyAttendanceGuardians({
        madrasaId: ctx.madrasaId,
        date: String(row?.date || ""),
        actorId: ctx.userId || null,
        entries: [
          {
            studentId: String(row?.student_id || ""),
            status: String(row?.status || ""),
            previousStatus: null,
          },
        ],
      });
    } catch {
      // push is best-effort; attendance is already saved
    }
  },
});

export { GET, POST };
