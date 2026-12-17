import { createMobileTableItemHandlers } from "@/lib/mobile-api";
import { auditMobileClassEvent, guardMobileClass } from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "classes",
  module: "classesRead",
  writeModule: "classes",
  deleteModule: "classesAdmin",
  allowPortalRead: false,
  beforeWrite: guardMobileClass,
  afterUpdate: async (row, ctx) => {
    await auditMobileClassEvent("CLASS_UPDATED", row.id, ctx, row);
  },
  afterDelete: async (deleted, ctx) => {
    await auditMobileClassEvent("CLASS_DELETED", deleted.id, ctx);
  },
  detailSelect:
    "id, madrasa_id, name, description, created_at, class_subjects(id, class_id, subject_id, subjects(id, name, code))",
});

export { GET, PATCH, PUT, DELETE };
