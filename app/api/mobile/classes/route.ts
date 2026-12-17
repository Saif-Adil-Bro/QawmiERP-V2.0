import { createMobileTableHandlers } from "@/lib/mobile-api";
import { auditMobileClassEvent, guardMobileClass } from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "classes",
  module: "classesRead",
  writeModule: "classes",
  allowPortalRead: false,
  beforeWrite: guardMobileClass,
  afterCreate: async (row, ctx) => {
    await auditMobileClassEvent("CLASS_CREATED", row.id, ctx, row);
  },
  select: "id, madrasa_id, name, description, created_at",
  searchColumns: ["name", "description"],
  filterColumns: [],
  defaultSort: "created_at",
  requiredFields: ["name"],
});

export { GET, POST };
