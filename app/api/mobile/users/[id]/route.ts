import { createMobileTableItemHandlers } from "@/lib/mobile-api";
import { mobileUsersAfterUpdate, mobileUsersBeforeWrite } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "users",
  module: "users",
  updatePermissions: ["user.edit"],
  deletePermissions: ["user.disable", "user.delete"],
  detailSelect: "id, madrasa_id, role, full_name, phone, email, created_at",
  beforeWrite: mobileUsersBeforeWrite,
  afterUpdate: mobileUsersAfterUpdate,
});

export { GET, PATCH, PUT, DELETE };
