import { createMobileMetadataHandlers } from "@/lib/mobile-api";
import { mobileStaffBeforeCreate, presentMobileStaffRow } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileMetadataHandlers({
  storeKey: "staff_members",
  module: "staffRead",
  writeModule: "staff",
  createPermissions: ["staff.create"],
  idPrefix: "stf",
  searchFields: ["full_name", "name", "phone", "designation", "category"],
  requiredFields: ["full_name"],
  presentRow: presentMobileStaffRow,
  beforeCreate: mobileStaffBeforeCreate,
});

export { GET, POST };
