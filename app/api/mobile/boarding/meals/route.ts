import { createMobileTableHandlers } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "meal_entries",
  module: "boarding",
  select: "*, students(id, first_name, last_name, roll_number)",
  filterColumns: ["student_id", "entry_date", "meal_status"],
  defaultSort: "entry_date",
  requiredFields: ["student_id", "entry_date"],
});

export { GET, POST };
