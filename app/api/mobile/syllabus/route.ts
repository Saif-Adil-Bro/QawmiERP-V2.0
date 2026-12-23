import { createMobileMetadataHandlers } from "@/lib/mobile-api";
import {
  mobileSyllabusBeforeCreate,
  resolveMobileTeacherClassIds,
} from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileMetadataHandlers({
  storeKey: "syllabuses",
  module: "syllabusRead",
  writeModule: "syllabus",
  allowPortalRead: false,
  portalTeacher: { resolveAllowedIds: resolveMobileTeacherClassIds, field: "class_id" },
  idPrefix: "syl",
  searchFields: ["title", "book_name", "subject_name", "class_name"],
  requiredFields: ["title"],
  beforeCreate: mobileSyllabusBeforeCreate,
});

export { GET, POST };
