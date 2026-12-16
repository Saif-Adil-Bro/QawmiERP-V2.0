import { guardMobileExam } from "@/lib/mobile-exam-guard";
import { createMobileTableItemHandlers } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "exams",
  module: "exams",
  allowPortalRead: false,
  beforeWrite: guardMobileExam,
  detailSelect: "*, exam_results(*, students(id, first_name, last_name, roll_number))",
});

export { GET, PATCH, PUT, DELETE };
