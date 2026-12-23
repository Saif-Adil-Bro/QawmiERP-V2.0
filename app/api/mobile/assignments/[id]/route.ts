import { createMobileMetadataItemHandlers } from "@/lib/mobile-api";
import {
  mobileAssignmentsBeforeDelete,
  mobileAssignmentsBeforeUpdate,
  resolveMobileTeacherClassIds,
} from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileMetadataItemHandlers({
  storeKey: "assignments",
  module: "syllabusRead",
  writeModule: "syllabus",
  deleteModule: "syllabus",
  allowPortalRead: false,
  portalTeacher: { resolveAllowedIds: resolveMobileTeacherClassIds, field: "class_id" },
  beforeUpdate: mobileAssignmentsBeforeUpdate,
  beforeDelete: mobileAssignmentsBeforeDelete,
});

export { GET, PATCH, PUT, DELETE };
