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
  // beforeCreate accepts start_date/end_date aliases, so require either name.
  requiredAnyOf: [
    ["from_date", "start_date"],
    ["to_date", "end_date"],
  ],
  presentRow: presentMobileLeaveRow,
  beforeCreate: mobileLeavesBeforeCreate,
});

export { GET, POST };
