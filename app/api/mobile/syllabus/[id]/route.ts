import { createMobileMetadataItemHandlers } from "@/lib/mobile-api";
import {
  mobileSyllabusBeforeDelete,
  mobileSyllabusBeforeUpdate,
  resolveMobileTeacherClassIds,
} from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileMetadataItemHandlers({
  storeKey: "syllabuses",
  module: "syllabusRead",
  writeModule: "syllabus",
  deleteModule: "syllabusAdmin",
  allowPortalRead: false,
  portalTeacher: { resolveAllowedIds: resolveMobileTeacherClassIds, field: "class_id" },
  beforeUpdate: mobileSyllabusBeforeUpdate,
  beforeDelete: mobileSyllabusBeforeDelete,
});

export { GET, PATCH, PUT, DELETE };
