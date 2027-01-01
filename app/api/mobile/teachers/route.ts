import { createMobileTableHandlers } from "@/lib/mobile-api";
import { mobileTeachersBeforeWrite } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "teachers",
  module: "teachersRead",
  writeModule: "teachers",
  createPermissions: ["teacher.create"],
  select: "id, madrasa_id, first_name, last_name, phone, email, designation, created_at",
  presentRow: (row) => ({
    ...row,
    full_name: [row.first_name, row.last_name].filter(Boolean).join(" ").trim(),
  }),
  searchColumns: ["first_name", "last_name", "phone", "email", "designation"],
  filterColumns: ["designation"],
  defaultSort: "created_at",
  requiredFields: ["first_name"],
  beforeWrite: mobileTeachersBeforeWrite,
});

export { GET, POST };
