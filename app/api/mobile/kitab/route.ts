import { createMobileTableHandlers } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "kitab_logs",
  module: "kitab",
  select: "*, students(id, first_name, last_name, roll_number)",
  filterColumns: ["student_id", "log_date"],
  defaultSort: "log_date",
  requiredFields: ["student_id"],
});

export { GET, POST };
