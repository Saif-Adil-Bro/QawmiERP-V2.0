import { createMobileMetadataHandlers } from "@/lib/mobile-api";
import { mobileHolidaysBeforeCreate } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileMetadataHandlers({
  storeKey: "holidays",
  module: "holidaysRead",
  writeModule: "holidays",
  createPermissions: ["holiday.manage"],
  allowPortalRead: false,
  idPrefix: "hol",
  searchFields: ["title", "type"],
  requiredFields: ["title", "start_date"],
  beforeCreate: mobileHolidaysBeforeCreate,
});

export { GET, POST };
