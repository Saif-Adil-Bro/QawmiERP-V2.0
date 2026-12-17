import { createMobileMetadataItemHandlers } from "@/lib/mobile-api";
import {
  mobileLeavesBeforeDelete,
  mobileLeavesBeforeUpdate,
  presentMobileLeaveRow,
} from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileMetadataItemHandlers({
  storeKey: "leave_applications",
  module: "leavesRead",
  writeModule: "leaves",
  deleteModule: "leavesDelete",
  deletePermissions: ["leave.delete"],
  allowPortalRead: false,
  presentRow: presentMobileLeaveRow,
  beforeUpdate: mobileLeavesBeforeUpdate,
  beforeDelete: mobileLeavesBeforeDelete,
});

export { GET, PATCH, PUT, DELETE };
