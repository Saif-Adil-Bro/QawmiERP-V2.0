import { createMobileTableHandlers } from "@/lib/mobile-api";
import { auditMobileSubjectEvent, guardMobileSubject } from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "subjects",
  module: "subjectsRead",
  writeModule: "subjects",
  allowPortalRead: false,
  beforeWrite: guardMobileSubject,
  afterCreate: async (row, ctx) => {
    await auditMobileSubjectEvent("SUBJECT_CREATED", row.id, ctx, row);
  },
  select: "id, madrasa_id, name, code, description, created_at",
  searchColumns: ["name", "code", "description"],
  defaultSort: "created_at",
  requiredFields: ["name"],
});

export { GET, POST };
