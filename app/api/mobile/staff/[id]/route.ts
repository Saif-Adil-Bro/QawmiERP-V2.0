import { createMobileMetadataItemHandlers } from "@/lib/mobile-api";
import {
  mobileStaffBeforeDelete,
  mobileStaffBeforeUpdate,
  presentMobileStaffRow,
} from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileMetadataItemHandlers({
  storeKey: "staff_members",
  module: "staffRead",
  writeModule: "staff",
  updatePermissions: ["staff.edit"],
  deletePermissions: ["staff.archive"],
  presentRow: presentMobileStaffRow,
  beforeUpdate: mobileStaffBeforeUpdate,
  beforeDelete: mobileStaffBeforeDelete,
});

export { GET, PATCH, PUT, DELETE };
