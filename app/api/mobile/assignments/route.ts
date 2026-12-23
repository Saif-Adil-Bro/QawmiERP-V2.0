import { createMobileMetadataHandlers } from "@/lib/mobile-api";
import {
  mobileAssignmentsBeforeCreate,
  resolveMobileTeacherClassIds,
} from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileMetadataHandlers({
  storeKey: "assignments",
  module: "syllabusRead",
  writeModule: "syllabus",
  allowPortalRead: false,
  portalTeacher: { resolveAllowedIds: resolveMobileTeacherClassIds, field: "class_id" },
  idPrefix: "asg",
  searchFields: ["title", "description", "subject_name", "class_name"],
  requiredFields: ["title", "class_id"],
  beforeCreate: mobileAssignmentsBeforeCreate,
});

export { GET, POST };
