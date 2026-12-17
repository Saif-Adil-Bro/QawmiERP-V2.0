import { createMobileTableItemHandlers } from "@/lib/mobile-api";
import { auditMobileSubjectEvent, guardMobileSubject } from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "subjects",
  module: "subjectsRead",
  writeModule: "subjects",
  deleteModule: "subjectsAdmin",
  allowPortalRead: false,
  beforeWrite: guardMobileSubject,
  afterUpdate: async (row, ctx) => {
    await auditMobileSubjectEvent("SUBJECT_UPDATED", row.id, ctx, row);
  },
  afterDelete: async (deleted, ctx) => {
    await auditMobileSubjectEvent("SUBJECT_DELETED", deleted.id, ctx);
  },
  detailSelect: "id, madrasa_id, name, code, description, created_at",
});

export { GET, PATCH, PUT, DELETE };
