import { createMobileMetadataHandlers } from "@/lib/mobile-api";
import { mobileLeavesBeforeCreate } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileMetadataHandlers({
  storeKey: "leave_applications",
  module: "leaves",
  writeModule: "leaves",
  idPrefix: "lv",
  searchFields: ["applicant_name", "reason", "status", "type"],
  requiredFields: ["from_date", "to_date"],
  beforeCreate: mobileLeavesBeforeCreate,
});

export { GET, POST };
