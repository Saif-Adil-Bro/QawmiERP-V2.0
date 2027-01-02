import { createMobileMetadataItemHandlers } from "@/lib/mobile-api";
import { mobileHolidaysBeforeUpdate } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileMetadataItemHandlers({
  storeKey: "academic_holidays",
  module: "holidaysRead",
  writeModule: "holidays",
  deleteModule: "holidays",
  updatePermissions: ["holiday.manage"],
  deletePermissions: ["holiday.manage"],
  allowPortalRead: false,
  beforeUpdate: mobileHolidaysBeforeUpdate,
});

export { GET, PATCH, PUT, DELETE };
