import { createMobileTableHandlers } from "@/lib/mobile-api";
import { mobileMealsBeforeWrite } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "meal_entries",
  module: "boardingRead",
  writeModule: "boarding",
  createPermissions: ["boarding.create"],
  allowPortalRead: false,
  select: "*, students(id, first_name, last_name, roll_number)",
  filterColumns: ["student_id", "entry_date", "meal_status"],
  defaultSort: "entry_date",
  requiredFields: ["student_id", "entry_date"],
  beforeWrite: mobileMealsBeforeWrite,
});

export { GET, POST };
