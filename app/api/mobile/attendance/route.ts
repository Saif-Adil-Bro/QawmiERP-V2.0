import { createMobileTableHandlers } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "attendance",
  module: "attendance",
  select: "*, students(id, first_name, last_name, roll_number, class_id)",
  filterColumns: ["student_id", "date", "status"],
  defaultSort: "date",
  requiredFields: ["student_id", "date", "status"],
});

export { GET, POST };
