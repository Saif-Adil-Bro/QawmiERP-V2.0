import { createMobileTableItemHandlers } from "@/lib/mobile-api";
import { mobileMealsBeforeWrite } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "meal_entries",
  module: "boardingRead",
  writeModule: "boarding",
  deleteModule: "boardingDelete",
  updatePermissions: ["boarding.edit"],
  deletePermissions: ["boarding.delete"],
  allowPortalRead: false,
  detailSelect: "*, students(id, first_name, last_name, roll_number)",
  beforeWrite: mobileMealsBeforeWrite,
});

export { GET, PATCH, PUT, DELETE };
