import { createMobileTableHandlers } from "@/lib/mobile-api";
import { auditMobileSessionEvent, guardMobileSession } from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "academic_sessions",
  module: "sessionsRead",
  writeModule: "sessions",
  allowPortalRead: false,
  beforeWrite: guardMobileSession,
  afterCreate: async (row, ctx) => {
    await auditMobileSessionEvent("SESSION_CREATED", row.id, ctx, row);
  },
  select: "id, madrasa_id, name, code, hijri_year, start_date, end_date, status, is_active, created_at, updated_at",
  searchColumns: ["name"],
  filterColumns: ["is_active", "status"],
  defaultSort: "created_at",
  requiredFields: ["name"],
});

export { GET, POST };
