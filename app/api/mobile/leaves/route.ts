import { createMobileMetadataHandlers } from "@/lib/mobile-api";
import { mobileLeavesBeforeCreate, presentMobileLeaveRow } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileMetadataHandlers({
  storeKey: "leave_applications",
  module: "leavesRead",
  writeModule: "leaves",
  createPermissions: ["leave.create", "staff.leave"],
  allowPortalRead: false,
  idPrefix: "lv",
  searchFields: ["applicant_name", "reason", "status", "type"],
  requiredFields: ["from_date", "to_date"],
  presentRow: presentMobileLeaveRow,
  beforeCreate: mobileLeavesBeforeCreate,
});

export { GET, POST };
