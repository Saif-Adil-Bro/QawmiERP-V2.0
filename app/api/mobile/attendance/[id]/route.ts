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
  capturePreviousRow: true,
  // Guardian push on status change only — fail-soft, never blocks the save.
  afterUpdate: async (row, ctx, _db, previousRow) => {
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
            previousStatus: previousRow?.status ?? null,
          },
        ],
      });
    } catch {
      // push is best-effort; attendance is already saved
    }
  },
});

export { GET, PATCH, PUT, DELETE };
