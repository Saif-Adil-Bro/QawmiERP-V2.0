import { createMobileTableHandlers } from "@/lib/mobile-api";
import { auditMobileQuestionEvent, guardMobileQuestion } from "@/lib/mobile-academic-guard";

export const dynamic = "force-dynamic";

/**
 * Unified with Web SQL `question_bank` table (replaces legacy metadata `questions_bank` dual-store).
 */
const { GET, POST } = createMobileTableHandlers({
  table: "question_bank",
  module: "questionsRead",
  writeModule: "questions",
  allowPortalRead: false,
  beforeWrite: guardMobileQuestion,
  afterCreate: async (row, ctx) => {
    await auditMobileQuestionEvent("QUESTION_CREATED", row.id, ctx, row);
  },
  select:
    "id, madrasa_id, class_id, subject_id, question_type, question_text, options, marks, chapter, difficulty, created_at, class:classes(id, name), subject:subjects(id, name)",
  searchColumns: ["question_text", "chapter", "question_type"],
  filterColumns: ["class_id", "subject_id", "question_type", "difficulty"],
  defaultSort: "created_at",
  requiredFields: ["class_id", "subject_id", "question_text"],
});

export { GET, POST };
