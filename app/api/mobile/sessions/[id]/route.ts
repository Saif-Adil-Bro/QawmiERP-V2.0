import { createMobileTableItemHandlers } from "@/lib/mobile-api";
import { auditMobileSessionEvent, guardMobileSession } from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "academic_sessions",
  module: "sessionsRead",
  writeModule: "sessions",
  deleteModule: "sessions",
  allowPortalRead: false,
  beforeWrite: guardMobileSession,
  afterUpdate: async (row, ctx) => {
    await auditMobileSessionEvent("SESSION_UPDATED", row.id, ctx, row);
  },
  afterDelete: async (deleted, ctx) => {
    await auditMobileSessionEvent("SESSION_DELETED", deleted.id, ctx);
  },
  detailSelect: "id, madrasa_id, name, code, hijri_year, start_date, end_date, status, is_active, created_at, updated_at",
});

export { GET, PATCH, PUT, DELETE };
