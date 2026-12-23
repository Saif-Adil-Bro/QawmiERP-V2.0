import { createMobileMetadataHandlers } from "@/lib/mobile-api";
import { resolvePortalLinkedStudentIds } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileMetadataHandlers({
  storeKey: "issued_certificates",
  module: "certificates",
  idPrefix: "cert",
  // Portal READ only, limited to linked children / own roster. Writes stay portal-closed.
  portalRead: { resolveStudentIds: resolvePortalLinkedStudentIds, studentField: "student_id" },
  searchFields: ["student_name", "certificate_no", "type"],
  requiredFields: ["student_id", "type"],
});

export { GET, POST };
