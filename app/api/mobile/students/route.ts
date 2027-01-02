import { createMobileTableHandlers } from "@/lib/mobile-api";
import { canViewUnmaskedField, maskStudentSensitiveFields } from "@/lib/data-access-guards";
import {
  guardMobileStudentWrite,
  hydrateMobileStudentAfterCreate,
} from "@/lib/mobile-student-guard";

export const dynamic = "force-dynamic";

const MOBILE_STUDENTS_SELECT =
  "id, madrasa_id, first_name, last_name, roll_number, class_id, class_name, section_id, section, parent_phone, father_name, address, photo_url, created_at, classes(id, name)";

const { GET, POST } = createMobileTableHandlers({
  table: "students",
  module: "studentsRead",
  writeModule: "students",
  select: MOBILE_STUDENTS_SELECT,
  detailSelect: MOBILE_STUDENTS_SELECT,
  searchColumns: ["first_name", "last_name", "roll_number", "father_name", "parent_phone"],
  filterColumns: ["class_id", "section_id"],
  defaultSort: "created_at",
  requiredFields: ["first_name", "class_id"],
  presentRow: (row, ctx) => {
    const allowUnmasked = canViewUnmaskedField(
      ctx.permCtx?.summary,
      "students",
      "phone",
    );
    const presented = {
      ...row,
      full_name: [row.first_name, row.last_name].filter(Boolean).join(" ").trim(),
      // classes join is the source of truth; the denormalized
      // students.class_name column goes stale after a class rename/move.
      class_name:
        (Array.isArray(row.classes) ? row.classes[0]?.name : row.classes?.name) ??
        row.class_name ??
        null,
    };
    return allowUnmasked ? presented : maskStudentSensitiveFields(presented, false);
  },
  beforeWrite: guardMobileStudentWrite,
  afterCreate: async (row, ctx, db) => {
    await hydrateMobileStudentAfterCreate(row, ctx.madrasaId, db);
  },
});

export { GET, POST };
