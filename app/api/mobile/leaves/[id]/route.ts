import { createMobileMetadataItemHandlers } from "@/lib/mobile-api";
import { mobileLeavesBeforeDelete, mobileLeavesBeforeUpdate } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileMetadataItemHandlers({
  storeKey: "leave_applications",
  module: "leaves",
  writeModule: "leaves",
  beforeUpdate: mobileLeavesBeforeUpdate,
  beforeDelete: mobileLeavesBeforeDelete,
});

export { GET, PATCH, PUT, DELETE };
