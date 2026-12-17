import { createMobileMetadataHandlers } from "@/lib/mobile-api";
import { mobileSyllabusBeforeCreate } from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileMetadataHandlers({
  storeKey: "syllabuses",
  module: "syllabusRead",
  writeModule: "syllabus",
  allowPortalRead: false,
  idPrefix: "syl",
  searchFields: ["title", "book_name", "subject_name", "class_name"],
  requiredFields: ["title"],
  beforeCreate: mobileSyllabusBeforeCreate,
});

export { GET, POST };
