import { createMobileTableHandlers } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "teachers",
  module: "teachers",
  select: "*",
  searchColumns: ["first_name", "last_name", "phone", "email", "designation"],
  filterColumns: ["designation"],
  defaultSort: "created_at",
  requiredFields: ["first_name"],
});

export { GET, POST };
