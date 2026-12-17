import { createMobileMetadataHandlers } from "@/lib/mobile-api";
import {
  mobileChildSafetyBeforeCreate,
  presentMobileChildSafetyRow,
} from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileMetadataHandlers({
  storeKey: "child_safety_reports",
  module: "attendanceRead",
  writeModule: "attendance",
  createPermissions: ["attendance.create"],
  allowPortalRead: false,
  idPrefix: "csf",
  searchFields: ["title", "description", "status"],
  requiredFields: ["title"],
  presentRow: presentMobileChildSafetyRow,
  beforeCreate: mobileChildSafetyBeforeCreate,
});

export { GET, POST };
