import { z } from "zod";

/**
 * ============================================================================
 * Batch 31C — AI Question Builder (Pure, Client-Safe Schema, Prompt & Mapper)
 * ============================================================================
 *
 * Strictly pure TypeScript + Zod — ZERO server-only imports.
 * Enforces Spec §6 invariants:
 * - Max 20 questions per generation request.
 * - Types: MCQ (exact 4 options + marked correct answer), Short, Broad, TrueFalse.
 * - Languages: bn (বাংলা), ar (আরবি), en (ইংরেজি).
 * - Prompt contains ONLY academic subject/chapter/topic context — ZERO student data.
 * - Broken/malformed AI JSON fails cleanly in Bengali with ZERO partial drafts or saves.
 */

export const AI_QUESTION_BUILDER_MAX_COUNT = 20;
export const AI_QUESTION_BUILDER_MAX_TOPIC_LENGTH = 1500;

export const AI_QUESTION_BUILDER_TYPES = [
  "MCQ",
  "Short",
  "Broad",
  "TrueFalse",
] as const;
export type AiQuestionBuilderType = (typeof AI_QUESTION_BUILDER_TYPES)[number];

export const AI_QUESTION_BUILDER_DIFFICULTIES = [
  "easy",
  "medium",
  "hard",
] as const;
export type AiQuestionBuilderDifficulty =
  (typeof AI_QUESTION_BUILDER_DIFFICULTIES)[number];

export const AI_QUESTION_BUILDER_LANGUAGES = ["bn", "ar", "en"] as const;
export type AiQuestionBuilderLanguage =
  (typeof AI_QUESTION_BUILDER_LANGUAGES)[number];

export const AI_QUESTION_TYPE_LABELS_BN: Readonly<
  Record<AiQuestionBuilderType, string>
> = {
  MCQ: "বহুনির্বাচনী (MCQ)",
  Short: "সংক্ষিপ্ত প্রশ্ন",
  Broad: "রচনামূলক প্রশ্ন",
  TrueFalse: "সত্য-মিথ্যা",
};

export const AI_DIFFICULTY_LABELS_BN: Readonly<
  Record<AiQuestionBuilderDifficulty, string>
> = {
  easy: "সহজ",
  medium: "মধ্যম",
  hard: "কঠিন",
};

export const AI_LANGUAGE_LABELS_BN: Readonly<
  Record<AiQuestionBuilderLanguage, string>
> = {
  bn: "বাংলা",
  ar: "আরবি (العربية)",
  en: "ইংরেজি (English)",
};

export const AI_DEFAULT_MARKS_BY_TYPE: Readonly<
  Record<AiQuestionBuilderType, number>
> = {
  MCQ: 1,
  TrueFalse: 1,
  Short: 5,
  Broad: 10,
};

// =============================================================================
// 1. Input Request Schema (Zod)
// =============================================================================

export const aiQuestionBuilderRequestSchema = z.object({
  classId: z
    .string()
    .trim()
    .min(1, "জামাত নির্বাচন আবশ্যক।")
    .max(120, "জামাত আইডি সঠিক নয়।"),
  subjectId: z
    .string()
    .trim()
    .min(1, "বিষয় নির্বাচন আবশ্যক।")
    .max(120, "বিষয় আইডি সঠিক নয়।"),
  chapterOrTopic: z
    .string()
    .trim()
    .min(2, "অধ্যায় বা বিষয়বস্তু কমপক্ষে ২ অক্ষরের হতে হবে।")
    .max(
      AI_QUESTION_BUILDER_MAX_TOPIC_LENGTH,
      `অধ্যায় বা বিষয়বস্তু সর্বোচ্চ ${AI_QUESTION_BUILDER_MAX_TOPIC_LENGTH} অক্ষরের মধ্যে রাখুন।`
    ),
  questionType: z.enum(AI_QUESTION_BUILDER_TYPES, {
    message: "প্রশ্নের ধরন সঠিক নয় (MCQ, সংক্ষিপ্ত, রচনামূলক বা সত্য-মিথ্যা বাছাই করুন)।",
  }),
  count: z
    .number({ message: "প্রশ্নের সংখ্যা পূর্ণসংখ্যা হতে হবে।" })
    .int("প্রশ্নের সংখ্যা পূর্ণসংখ্যা হতে হবে।")
    .min(1, "কমপক্ষে ১টি প্রশ্ন নির্বাচন করুন।")
    .max(
      AI_QUESTION_BUILDER_MAX_COUNT,
      "একবারে সর্বোচ্চ ২০টি প্রশ্ন তৈরি করা যাবে।"
    ),
  difficulty: z.enum(AI_QUESTION_BUILDER_DIFFICULTIES, {
    message: "কঠিনতার স্তর সঠিক নয় (সহজ, মধ্যম বা কঠিন বাছাই করুন)।",
  }),
  language: z.enum(AI_QUESTION_BUILDER_LANGUAGES, {
    message: "ভাষা সঠিক নয় (বাংলা, আরবি বা ইংরেজি বাছাই করুন)।",
  }),
  marksPerQuestion: z
    .number()
    .finite("প্রশ্নের নম্বর সঠিক নয়।")
    .min(1, "প্রশ্নের নম্বর কমপক্ষে ১ হতে হবে।")
    .max(100, "প্রতি প্রশ্নের নম্বর সর্বোচ্চ ১০০ হতে পারে।")
    .optional(),
});

export type AiQuestionBuilderRequest = z.infer<
  typeof aiQuestionBuilderRequestSchema
>;

// =============================================================================
// 2. Draft Structure & Strict Output Schema (Zod)
// =============================================================================

export interface AiQuestionDraftItem {
  draftId: string;
  question_type: AiQuestionBuilderType;
  question_text: string;
  marks: number;
  chapter: string;
  difficulty: AiQuestionBuilderDifficulty;
  language: AiQuestionBuilderLanguage;
  /** Strictly 4 options for MCQ */
  mcq_options?: [string, string, string, string];
  /** 0..3 index pointing into `mcq_options` for MCQ */
  correct_option_index?: 0 | 1 | 2 | 3;
  /** Required for TrueFalse */
  correct_boolean?: boolean;
  /** Human-readable correct answer text (MCQ / TrueFalse / optional brief key) */
  correct_answer?: string;
  /** Optional brief teacher reference / grading hint */
  answer_note?: string;
}

const rawMcqItemSchema = z.object({
  question_text: z.string().trim().min(3).max(2000),
  marks: z.number().finite().min(1).max(500).optional(),
  chapter: z.string().trim().max(200).optional(),
  options: z
    .array(z.string().trim().min(1).max(400))
    .length(4, "MCQ প্রশ্নে অবশ্যই ৪টি অপশন থাকতে হবে।"),
  correct_option_index: z.number().int().min(0).max(3).optional(),
  correct_answer: z.string().trim().min(1).max(400).optional(),
  answer_note: z.string().trim().max(600).optional(),
});

const rawTrueFalseItemSchema = z.object({
  question_text: z.string().trim().min(3).max(2000),
  marks: z.number().finite().min(1).max(500).optional(),
  chapter: z.string().trim().max(200).optional(),
  correct_boolean: z.union([z.boolean(), z.string()]).optional(),
  correct_answer: z.union([z.boolean(), z.string()]).optional(),
  answer_note: z.string().trim().max(600).optional(),
});

const rawTextQuestionItemSchema = z.object({
  question_text: z.string().trim().min(3).max(2000),
  marks: z.number().finite().min(1).max(500).optional(),
  chapter: z.string().trim().max(200).optional(),
  answer_note: z.string().trim().max(600).optional(),
});

export function formatTrueFalseLabel(
  value: boolean,
  language: AiQuestionBuilderLanguage
): string {
  if (language === "ar") return value ? "صحيح" : "خطأ";
  if (language === "en") return value ? "True" : "False";
  return value ? "সত্য" : "মিথ্যা";
}

function parseStrictBooleanAnswer(raw: unknown): boolean | null {
  if (typeof raw === "boolean") return raw;
  if (typeof raw !== "string") return null;
  const clean = raw.trim().toLowerCase();
  if (
    clean === "true" ||
    clean === "t" ||
    clean === "yes" ||
    clean === "সত্য" ||
    clean === "ঠিক" ||
    clean === "صحيح" ||
    clean === "صح"
  ) {
    return true;
  }
  if (
    clean === "false" ||
    clean === "f" ||
    clean === "no" ||
    clean === "মিথ্যা" ||
    clean === "ভুল" ||
    clean === "خطأ" ||
    clean === "غلط"
  ) {
    return false;
  }
  return null;
}

/**
 * Extracts a JSON object or array string from raw LLM text, tolerating optional
 * markdown ```json fences or brief leading/trailing text.
 */
export function extractJsonPayloadFromAiText(rawText: string): string | null {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return null;

  // 1. Prefer fenced ```json ... ``` or ``` ... ``` block
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]?.trim()) {
    return fenceMatch[1].trim();
  }

  // 2. Direct JSON object or array
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    return trimmed;
  }

  // 3. Extract outermost {...} or [...]
  const firstObj = trimmed.indexOf("{");
  const lastObj = trimmed.lastIndexOf("}");
  const firstArr = trimmed.indexOf("[");
  const lastArr = trimmed.lastIndexOf("]");

  const objValid = firstObj !== -1 && lastObj > firstObj;
  const arrValid = firstArr !== -1 && lastArr > firstArr;

  if (objValid && (!arrValid || firstObj < firstArr)) {
    return trimmed.slice(firstObj, lastObj + 1);
  }
  if (arrValid) {
    return trimmed.slice(firstArr, lastArr + 1);
  }
  return null;
}

function summarizeChapterTitle(chapterOrTopic: string): string {
  const firstLine = String(chapterOrTopic || "")
    .split(/\r?\n/)[0]
    ?.trim();
  if (!firstLine) return "";
  return firstLine.length > 100 ? `${firstLine.slice(0, 99).trimEnd()}…` : firstLine;
}

export type ParseAiDraftsResult =
  | {
      ok: true;
      drafts: AiQuestionDraftItem[];
    }
  | {
      ok: false;
      code: "INVALID_AI_OUTPUT";
      error: string;
    };

/**
 * Strictly parses and Zod-validates raw AI output into typed question drafts.
 * - Rejects malformed JSON, empty lists, or ANY invalid item (e.g., MCQ without 4 options
 *   or without a valid correct answer index 0..3) so broken or partial outputs are NEVER accepted.
 */
export function parseAndValidateAiQuestionDrafts(
  rawText: string,
  spec: {
    questionType: AiQuestionBuilderType;
    count: number;
    difficulty: AiQuestionBuilderDifficulty;
    language: AiQuestionBuilderLanguage;
    chapterOrTopic: string;
    defaultMarks?: number;
  }
): ParseAiDraftsResult {
  const jsonText = extractJsonPayloadFromAiText(rawText);
  if (!jsonText) {
    return {
      ok: false,
      code: "INVALID_AI_OUTPUT",
      error:
        "AI থেকে বৈধ JSON আউটপুট পাওয়া যায়নি। কোনো প্রশ্ন সেভ করা হয়নি — অনুগ্রহ করে আবার চেষ্টা করুন।",
    };
  }

  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(jsonText);
  } catch {
    return {
      ok: false,
      code: "INVALID_AI_OUTPUT",
      error:
        "AI-এর উত্তর ভেঙে গেছে (JSON পার্স করা যায়নি)। কোনো প্রশ্ন সেভ করা হয়নি — অনুগ্রহ করে আবার চেষ্টা করুন।",
    };
  }

  const rawList: unknown = Array.isArray(parsedUnknown)
    ? parsedUnknown
    : parsedUnknown &&
        typeof parsedUnknown === "object" &&
        Array.isArray((parsedUnknown as any).questions)
      ? (parsedUnknown as any).questions
      : null;

  if (!Array.isArray(rawList) || rawList.length === 0) {
    return {
      ok: false,
      code: "INVALID_AI_OUTPUT",
      error:
        "AI কোনো প্রশ্ন তালিকা তৈরি করতে পারেনি। অনুগ্রহ করে অধ্যায় বা বিষয়বস্তু আরেকটু স্পষ্ট করে আবার চেষ্টা করুন।",
    };
  }

  const maxAllowed = Math.min(
    AI_QUESTION_BUILDER_MAX_COUNT,
    Math.max(1, Math.trunc(spec.count))
  );
  const candidateItems = rawList.slice(0, maxAllowed);
  const fallbackMarks =
    spec.defaultMarks ?? AI_DEFAULT_MARKS_BY_TYPE[spec.questionType];
  const fallbackChapter = summarizeChapterTitle(spec.chapterOrTopic);

  const drafts: AiQuestionDraftItem[] = [];

  for (let i = 0; i < candidateItems.length; i++) {
    const rawItem = candidateItems[i];
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      return {
        ok: false,
        code: "INVALID_AI_OUTPUT",
        error: `AI-এর ${i + 1} নম্বর প্রশ্নের কাঠামো সঠিক নয়। কোনো প্রশ্ন সেভ করা হয়নি — আবার চেষ্টা করুন।`,
      };
    }

    // Normalize common alias field `mcq_options` -> `options` before strict Zod validation
    const normalizedItem: Record<string, unknown> = { ...(rawItem as Record<string, unknown>) };
    if (
      normalizedItem.options === undefined &&
      Array.isArray(normalizedItem.mcq_options)
    ) {
      normalizedItem.options = normalizedItem.mcq_options;
    }

    if (spec.questionType === "MCQ") {
      const check = rawMcqItemSchema.safeParse(normalizedItem);
      if (!check.success) {
        return {
          ok: false,
          code: "INVALID_AI_OUTPUT",
          error: `MCQ প্রশ্নে অবশ্যই ৪টি বৈধ অপশন ও স্পষ্ট প্রশ্ন থাকতে হবে (${i + 1} নম্বর প্রশ্নে ত্রুটি)। কোনো প্রশ্ন সেভ করা হয়নি — আবার চেষ্টা করুন।`,
        };
      }

      const opts = check.data.options as [string, string, string, string];
      let correctIdx: 0 | 1 | 2 | 3 | null =
        check.data.correct_option_index !== undefined
          ? (check.data.correct_option_index as 0 | 1 | 2 | 3)
          : null;

      if (correctIdx === null && check.data.correct_answer) {
        const target = check.data.correct_answer.trim().toLowerCase();
        const foundIdx = opts.findIndex((o) => o.trim().toLowerCase() === target);
        if (foundIdx >= 0 && foundIdx <= 3) {
          correctIdx = foundIdx as 0 | 1 | 2 | 3;
        }
      }

      if (correctIdx === null) {
        return {
          ok: false,
          code: "INVALID_AI_OUTPUT",
          error: `MCQ-র ${i + 1} নম্বর প্রশ্নে সঠিক উত্তর (১–৪) চিহ্নিত নেই। কোনো প্রশ্ন সেভ করা হয়নি — আবার চেষ্টা করুন।`,
        };
      }

      drafts.push({
        draftId: `ai-draft-${i + 1}`,
        question_type: "MCQ",
        question_text: check.data.question_text,
        marks: check.data.marks ?? fallbackMarks,
        chapter: check.data.chapter || fallbackChapter,
        difficulty: spec.difficulty,
        language: spec.language,
        mcq_options: opts,
        correct_option_index: correctIdx,
        correct_answer: opts[correctIdx],
        answer_note: check.data.answer_note || "",
      });
    } else if (spec.questionType === "TrueFalse") {
      const check = rawTrueFalseItemSchema.safeParse(normalizedItem);
      if (!check.success) {
        return {
          ok: false,
          code: "INVALID_AI_OUTPUT",
          error: `সত্য-মিথ্যা ${i + 1} নম্বর প্রশ্নের ফরম্যাট সঠিক নয়। কোনো প্রশ্ন সেভ করা হয়নি — আবার চেষ্টা করুন।`,
        };
      }

      const parsedBool =
        parseStrictBooleanAnswer(check.data.correct_boolean) ??
        parseStrictBooleanAnswer(check.data.correct_answer);
      if (parsedBool === null) {
        return {
          ok: false,
          code: "INVALID_AI_OUTPUT",
          error: `সত্য-মিথ্যা ${i + 1} নম্বর প্রশ্নে সঠিক উত্তর (সত্য/মিথ্যা) চিহ্নিত নেই। কোনো প্রশ্ন সেভ করা হয়নি — আবার চেষ্টা করুন।`,
        };
      }

      drafts.push({
        draftId: `ai-draft-${i + 1}`,
        question_type: "TrueFalse",
        question_text: check.data.question_text,
        marks: check.data.marks ?? fallbackMarks,
        chapter: check.data.chapter || fallbackChapter,
        difficulty: spec.difficulty,
        language: spec.language,
        correct_boolean: parsedBool,
        correct_answer: formatTrueFalseLabel(parsedBool, spec.language),
        answer_note: check.data.answer_note || "",
      });
    } else {
      const check = rawTextQuestionItemSchema.safeParse(normalizedItem);
      if (!check.success) {
        return {
          ok: false,
          code: "INVALID_AI_OUTPUT",
          error: `${i + 1} নম্বর প্রশ্নের লেখা বা ফরম্যাট সঠিক নয়। কোনো প্রশ্ন সেভ করা হয়নি — আবার চেষ্টা করুন।`,
        };
      }

      drafts.push({
        draftId: `ai-draft-${i + 1}`,
        question_type: spec.questionType,
        question_text: check.data.question_text,
        marks: check.data.marks ?? fallbackMarks,
        chapter: check.data.chapter || fallbackChapter,
        difficulty: spec.difficulty,
        language: spec.language,
        answer_note: check.data.answer_note || "",
      });
    }
  }

  return { ok: true, drafts };
}

// =============================================================================
// 3. Academic-Only Prompt Builder (ZERO Student Info — Spec §6)
// =============================================================================

export interface QuestionBuilderPromptInput {
  className: string;
  subjectName: string;
  chapterOrTopic: string;
  questionType: AiQuestionBuilderType;
  count: number;
  difficulty: AiQuestionBuilderDifficulty;
  language: AiQuestionBuilderLanguage;
  defaultMarks: number;
}

/**
 * Constructs strictly academic system + user prompts for question drafting.
 * Accepts ONLY class/subject/chapter/topic parameters — NEVER student data.
 */
export function buildAiQuestionBuilderPrompts(
  input: QuestionBuilderPromptInput
): { systemPrompt: string; userPrompt: string } {
  const languageDirective =
    input.language === "ar"
      ? "Write every question, option, and answer strictly in classical/academic Arabic (العربية الفصحى)."
      : input.language === "en"
        ? "Write every question, option, and answer strictly in clear academic English."
        : "Write every question, option, and answer strictly in natural, scholarly Bengali (বাংলা), keeping Islamic/Arabic technical terms accurate where appropriate.";

  const difficultyDirective =
    input.difficulty === "easy"
      ? "Easy (foundational recall and direct understanding)"
      : input.difficulty === "hard"
        ? "Hard (analytical, comparative, deep reasoning or textual mastery)"
        : "Medium (balanced conceptual understanding and application)";

  let schemaDescription = "";
  if (input.questionType === "MCQ") {
    schemaDescription = `{
  "questions": [
    {
      "question_text": "string (clear MCQ stem)",
      "options": ["option 1", "option 2", "option 3", "option 4"],
      "correct_option_index": 0,
      "marks": ${input.defaultMarks},
      "chapter": "string",
      "answer_note": "optional 1-sentence teacher grading note"
    }
  ]
}
STRICT MCQ RULES:
- "options" MUST contain EXACTLY 4 distinct non-empty strings.
- "correct_option_index" MUST be an integer 0, 1, 2, or 3 pointing to the exact correct option.`;
  } else if (input.questionType === "TrueFalse") {
    schemaDescription = `{
  "questions": [
    {
      "question_text": "string (clear factual statement to judge True or False)",
      "correct_boolean": true,
      "marks": ${input.defaultMarks},
      "chapter": "string",
      "answer_note": "optional 1-sentence explanation for teacher"
    }
  ]
}
STRICT TRUE/FALSE RULES:
- "correct_boolean" MUST be a JSON boolean (true or false).`;
  } else if (input.questionType === "Short") {
    schemaDescription = `{
  "questions": [
    {
      "question_text": "string (focused short-answer exam question)",
      "marks": ${input.defaultMarks},
      "chapter": "string",
      "answer_note": "optional brief key points for teacher"
    }
  ]
}`;
  } else {
    schemaDescription = `{
  "questions": [
    {
      "question_text": "string (comprehensive descriptive/broad exam question)",
      "marks": ${input.defaultMarks},
      "chapter": "string",
      "answer_note": "optional brief rubric points for teacher"
    }
  ]
}`;
  }

  const systemPrompt = [
    "You are an experienced Qawmi Madrasa academic question-setter assisting a teacher with DRAFT exam questions.",
    "Output ONLY valid JSON matching the exact schema requested. Do NOT include any markdown explanation, preamble, or trailing text outside the JSON.",
    "Ensure all questions are academically sound, original, non-duplicate, respectful of traditional Islamic/Qawmi curriculum conventions, and appropriate for the specified Jamaat/Class level.",
    languageDirective,
  ].join("\n");

  const userPrompt = [
    `Generate EXACTLY ${input.count} DRAFT exam questions for teacher review.`,
    `Jamaat / Class: ${input.className}`,
    `Subject / Kitab: ${input.subjectName}`,
    `Question Type: ${input.questionType}`,
    `Difficulty: ${difficultyDirective}`,
    `Default Marks per Question: ${input.defaultMarks}`,
    `Chapter / Topic / Source Material:`,
    input.chapterOrTopic.trim(),
    "",
    "Return ONLY raw JSON following this exact schema:",
    schemaDescription,
  ].join("\n");

  return { systemPrompt, userPrompt };
}

// =============================================================================
// 4. Draft-to-Question-Bank Save Mapper (All-or-Nothing Validation)
// =============================================================================

export interface QuestionBankBulkRowInput {
  class_id: string;
  subject_id: string;
  question_type: string;
  question_text: string;
  marks: number;
  chapter?: string;
  difficulty?: "easy" | "medium" | "hard" | string;
  options?: Record<string, unknown>;
}

/**
 * Validates all teacher-selected/edited drafts and transforms them into the exact
 * payload accepted by existing `bulkSaveQuestions` in `app/actions/questions.ts`.
 * Fails cleanly (zero partial save) if any selected draft is incomplete/invalid.
 */
export function draftsToBulkSavePayload(params: {
  classId: string;
  subjectId: string;
  drafts: AiQuestionDraftItem[];
}):
  | { ok: true; rows: QuestionBankBulkRowInput[] }
  | { ok: false; error: string } {
  const classId = String(params.classId || "").trim();
  const subjectId = String(params.subjectId || "").trim();
  if (!classId || !subjectId) {
    return { ok: false, error: "জামাত ও বিষয় নির্বাচন আবশ্যক।" };
  }
  if (!Array.isArray(params.drafts) || params.drafts.length === 0) {
    return { ok: false, error: "সংরক্ষণের জন্য কমপক্ষে ১টি প্রশ্ন নির্বাচন করুন।" };
  }
  if (params.drafts.length > AI_QUESTION_BUILDER_MAX_COUNT) {
    return {
      ok: false,
      error: `একবারে সর্বোচ্চ ${AI_QUESTION_BUILDER_MAX_COUNT}টি AI খসড়া সংরক্ষণ করা যাবে।`,
    };
  }

  const rows: QuestionBankBulkRowInput[] = [];

  for (let i = 0; i < params.drafts.length; i++) {
    const d = params.drafts[i];
    const qText = String(d?.question_text || "").trim();
    const marks = Number(d?.marks);
    if (!qText || qText.length < 3) {
      return {
        ok: false,
        error: `${i + 1} নম্বর প্রশ্নের লেখা খালি বা অতি সংক্ষিপ্ত। সম্পাদনা করে আবার চেষ্টা করুন।`,
      };
    }
    if (!Number.isFinite(marks) || marks < 1 || marks > 500) {
      return {
        ok: false,
        error: `${i + 1} নম্বর প্রশ্নের নম্বর ১ থেকে ৫০০-এর মধ্যে হতে হবে।`,
      };
    }

    const chapter = String(d.chapter || "").trim();
    const difficulty: AiQuestionBuilderDifficulty =
      d.difficulty === "easy" || d.difficulty === "hard" ? d.difficulty : "medium";
    const language: AiQuestionBuilderLanguage =
      d.language === "ar" || d.language === "en" ? d.language : "bn";
    const answerNote = String(d.answer_note || "").trim();

    const options: Record<string, unknown> = {
      chapter,
      difficulty,
      language,
      ai_generated: true,
      ...(answerNote ? { answer_note: answerNote } : {}),
    };

    if (d.question_type === "MCQ") {
      const opts = Array.isArray(d.mcq_options)
        ? d.mcq_options.map((o) => String(o || "").trim())
        : [];
      if (opts.length !== 4 || opts.some((o) => !o)) {
        return {
          ok: false,
          error: `${i + 1} নম্বর MCQ প্রশ্নে অবশ্যই ৪টি অপশন পূরণ করতে হবে।`,
        };
      }
      const idx = Number(d.correct_option_index);
      if (!Number.isInteger(idx) || idx < 0 || idx > 3) {
        return {
          ok: false,
          error: `${i + 1} নম্বর MCQ প্রশ্নে সঠিক উত্তর (ক–ঘ) চিহ্নিত করুন।`,
        };
      }
      options.mcq_options = opts;
      options.correct_option_index = idx;
      options.correct_answer = opts[idx];
    } else if (d.question_type === "TrueFalse") {
      if (typeof d.correct_boolean !== "boolean") {
        return {
          ok: false,
          error: `${i + 1} নম্বর সত্য-মিথ্যা প্রশ্নে সঠিক উত্তর (সত্য বা মিথ্যা) বাছাই করুন।`,
        };
      }
      options.correct_boolean = d.correct_boolean;
      options.correct_answer = formatTrueFalseLabel(d.correct_boolean, language);
    }

    rows.push({
      class_id: classId,
      subject_id: subjectId,
      question_type: d.question_type,
      question_text: qText,
      marks,
      chapter,
      difficulty,
      options,
    });
  }

  return { ok: true, rows };
}
