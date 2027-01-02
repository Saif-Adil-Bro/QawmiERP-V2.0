import { createMobileMetadataHandlers } from "@/lib/mobile-api";
import { mobileHolidaysBeforeCreate } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileMetadataHandlers({
  // Web holidays live under meta.academic_holidays (app/actions/holidays.ts).
  storeKey: "academic_holidays",
  module: "holidaysRead",
  writeModule: "holidays",
  createPermissions: ["holiday.manage"],
  allowPortalRead: false,
  idPrefix: "hol",
  searchFields: ["title", "type"],
  requiredFields: ["title", "start_date"],
  filterRow: (row: any) => !row?.is_archived,
  beforeCreate: mobileHolidaysBeforeCreate,
});

export { GET, POST };
