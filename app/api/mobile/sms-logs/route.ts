import { createMobileTableHandlers } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "sms_logs",
  module: "communication",
  select: "*",
  searchColumns: ["recipient_phone", "recipient_name", "message", "status"],
  filterColumns: ["status"],
  defaultSort: "sent_at",
  requiredFields: ["recipient_phone", "message"],
});

export { GET, POST };
