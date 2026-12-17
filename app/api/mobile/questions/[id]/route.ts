import { createMobileTableItemHandlers } from "@/lib/mobile-api";
import { auditMobileQuestionEvent, guardMobileQuestion } from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

/**
 * Unified with Web SQL `question_bank` table (replaces legacy metadata `questions_bank` dual-store).
 */
const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "question_bank",
  module: "questionsRead",
  writeModule: "questions",
  deleteModule: "questionsAdmin",
  allowPortalRead: false,
  beforeWrite: guardMobileQuestion,
  afterUpdate: async (row, ctx) => {
    await auditMobileQuestionEvent("QUESTION_UPDATED", row.id, ctx, row);
  },
  afterDelete: async (deleted, ctx) => {
    await auditMobileQuestionEvent("QUESTION_DELETED", deleted.id, ctx);
  },
  detailSelect:
    "id, madrasa_id, class_id, subject_id, question_type, question_text, options, marks, chapter, difficulty, created_at, class:classes(id, name), subject:subjects(id, name)",
});

export { GET, PATCH, PUT, DELETE };
