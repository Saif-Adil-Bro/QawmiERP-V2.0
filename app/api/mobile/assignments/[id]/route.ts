import { createMobileMetadataItemHandlers } from "@/lib/mobile-api";
import {
  mobileAssignmentsBeforeDelete,
  mobileAssignmentsBeforeUpdate,
} from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileMetadataItemHandlers({
  storeKey: "assignments",
  module: "syllabusRead",
  writeModule: "syllabus",
  deleteModule: "syllabus",
  allowPortalRead: false,
  beforeUpdate: mobileAssignmentsBeforeUpdate,
  beforeDelete: mobileAssignmentsBeforeDelete,
});

export { GET, PATCH, PUT, DELETE };
