import { auditMobileExamEvent, guardMobileExam } from "@/lib/mobile-exam-guard";
import { createMobileTableHandlers } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "exams",
  module: "exams",
  writeModule: "examsAdmin",
  allowPortalRead: false,
  beforeWrite: guardMobileExam,
  afterCreate: async (row, ctx) => {
    await auditMobileExamEvent("EXAM_CREATED", row.id, ctx, row);
  },
  select: "*",
  searchColumns: ["title", "year"],
  filterColumns: ["year", "status"],
  defaultSort: "created_at",
  requiredFields: ["title"],
});

export { GET, POST };
