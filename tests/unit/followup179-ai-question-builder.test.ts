import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  writeGuardMock,
  createClientMock,
  createAdminClientMock,
  generateTextMock,
  revalidatePathMock,
  dbState,
} = vi.hoisted(() => ({
  writeGuardMock: vi.fn(),
  createClientMock: vi.fn(),
  createAdminClientMock: vi.fn(),
  generateTextMock: vi.fn(),
  revalidatePathMock: vi.fn(),
  dbState: {
    tables: {} as Record<string, any[]>,
    queriedTables: [] as string[],
    inserts: [] as Array<{ table: string; payload: any }>,
    rpcResults: {} as Record<string, { data: any; error: any }>,
  },
}));

function buildMockDb() {
  return {
    rpc: vi.fn(async (name: string) => {
      if (name in dbState.rpcResults) {
        return dbState.rpcResults[name];
      }
      return {
        data: null,
        error: { code: "42883", message: "function does not exist" },
      };
    }),
    from(table: string) {
      dbState.queriedTables.push(table);
      const filters: Record<string, any> = {};
      const inFilters: Record<string, any[]> = {};
      let op: "select" | "insert" | "update" | "delete" = "select";
      let payload: any = null;
      let isHead = false;
      let isSingle = false;
      let isMaybeSingle = false;

      const exec = async () => {
        const rows = dbState.tables[table] || [];
        const matchRow = (r: any) => {
          for (const [k, v] of Object.entries(filters)) {
            if (r[k] !== v) return false;
          }
          for (const [k, arr] of Object.entries(inFilters)) {
            if (!arr.includes(r[k])) return false;
          }
          return true;
        };

        if (op === "insert") {
          dbState.inserts.push({ table, payload });
          const next = (Array.isArray(payload) ? payload : [payload]).map(
            (r, idx) => ({ id: r.id || `ins-${idx + 1}`, ...r })
          );
          dbState.tables[table] = [...rows, ...next];
          return {
            data: isSingle || isMaybeSingle ? next[0] : next,
            error: null,
          };
        }

        const matched = rows.filter(matchRow);
        if (isHead) return { data: null, count: matched.length, error: null };
        if (isSingle || isMaybeSingle) {
          return { data: matched[0] ?? null, error: null };
        }
        return { data: matched, count: matched.length, error: null };
      };

      const builder: any = {
        select(_cols?: string, opts?: any) {
          if (opts?.head) isHead = true;
          return builder;
        },
        insert(p: any) {
          op = "insert";
          payload = p;
          return builder;
        },
        eq(col: string, val: any) {
          filters[col] = val;
          return builder;
        },
        in(col: string, vals: any[]) {
          inFilters[col] = vals;
          return builder;
        },
        gte() {
          return builder;
        },
        lte() {
          return builder;
        },
        order() {
          return builder;
        },
        single() {
          isSingle = true;
          return exec();
        },
        maybeSingle() {
          isMaybeSingle = true;
          return exec();
        },
        then(onFulfilled: any, onRejected: any) {
          return exec().then(onFulfilled, onRejected);
        },
      };
      return builder;
    },
  };
}

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: (...args: any[]) => writeGuardMock(...args),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: (...args: any[]) => createClientMock(...args),
  createAdminClient: (...args: any[]) => createAdminClientMock(...args),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: (...args: any[]) => createAdminClientMock(...args),
}));

vi.mock("next/cache", () => ({
  revalidatePath: (...args: any[]) => revalidatePathMock(...args),
}));

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateText: (...args: any[]) => generateTextMock(...args),
  };
});

import {
  AI_QUESTION_BUILDER_MAX_COUNT,
  aiQuestionBuilderRequestSchema,
  buildAiQuestionBuilderPrompts,
  draftsToBulkSavePayload,
  parseAndValidateAiQuestionDrafts,
} from "@/lib/ai/question-builder";
import {
  encryptMadrasaAiApiKey,
  generateAiQuestionDrafts,
  invalidateAiPlatformSettingsCache,
} from "@/lib/ai/provider-server";
import {
  bulkSaveQuestions,
  generateAiQuestionDraftsAction,
} from "@/app/actions/questions";

const VALID_MCQ_JSON = JSON.stringify({
  questions: [
    {
      question_text: "নামাজের ফরজ কয়টি?",
      options: ["৫টি", "৭টি", "১৩টি", "১৭টি"],
      correct_option_index: 2,
      marks: 1,
      chapter: "কিতাবুছ সালাত",
      answer_note: "আহকাম ৭টি ও আরকান ৬টি — মোট ১৩টি।",
    },
    {
      question_text: "তাকবীরে তাহরীমা বলা কী?",
      options: ["সুন্নত", "নফল", "ফরজ", "মুস্তাহাব"],
      correct_option_index: 2,
      marks: 1,
      chapter: "কিতাবুছ সালাত",
    },
  ],
});

describe("Batch 31C (FOLLOWUP179) — AI Question Builder (Schema, Quota, Permission, Zero Auto-Save)", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    invalidateAiPlatformSettingsCache();
    process.env = { ...originalEnv };
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.AI_CUSTOM_API_KEY;
    delete process.env.AI_SETTINGS_SECRET;

    dbState.tables = {
      classes: [{ id: "cls-1", madrasa_id: "m-1", name: "মিজান জামাত" }],
      subjects: [{ id: "sub-1", madrasa_id: "m-1", name: "ফিকহ" }],
      question_bank: [],
      platform_settings: [],
      madrasa_ai_settings: [],
      ai_usage_log: [],
    };
    dbState.queriedTables = [];
    dbState.inserts = [];
    dbState.rpcResults = {};

    const db = buildMockDb();
    createClientMock.mockResolvedValue(db);
    createAdminClientMock.mockResolvedValue(db);
    writeGuardMock.mockResolvedValue({
      allowed: true,
      madrasaId: "m-1",
      userId: "teacher-1",
      actorRole: "teacher",
    });
  });

  // =========================================================================
  // 1. Pure Schema, Strict Output Validation & Academic-Only Prompt
  // =========================================================================

  it("enforces max 20 questions, valid types/difficulties/languages, and academic-only prompts (zero student info)", () => {
    const overLimit = aiQuestionBuilderRequestSchema.safeParse({
      classId: "cls-1",
      subjectId: "sub-1",
      chapterOrTopic: "কিতাবুছ সালাত",
      questionType: "MCQ",
      count: AI_QUESTION_BUILDER_MAX_COUNT + 1,
      difficulty: "medium",
      language: "bn",
    });
    expect(overLimit.success).toBe(false);

    const zeroCount = aiQuestionBuilderRequestSchema.safeParse({
      classId: "cls-1",
      subjectId: "sub-1",
      chapterOrTopic: "কিতাবুছ সালাত",
      questionType: "Short",
      count: 0,
      difficulty: "easy",
      language: "bn",
    });
    expect(zeroCount.success).toBe(false);

    const valid = aiQuestionBuilderRequestSchema.safeParse({
      classId: "cls-1",
      subjectId: "sub-1",
      chapterOrTopic: "কিতাবুছ সালাত — নামাজের ফরজ ও ওয়াজিব",
      questionType: "MCQ",
      count: 20,
      difficulty: "hard",
      language: "ar",
    });
    expect(valid.success).toBe(true);

    const { systemPrompt, userPrompt } = buildAiQuestionBuilderPrompts({
      className: "মিজান জামাত",
      subjectName: "ফিকহ",
      chapterOrTopic: "কিতাবুছ সালাত",
      questionType: "MCQ",
      count: 5,
      difficulty: "medium",
      language: "bn",
      defaultMarks: 1,
    });
    expect(userPrompt).toContain("মিজান জামাত");
    expect(userPrompt).toContain("ফিকহ");
    expect(userPrompt).toContain("কিতাবুছ সালাত");
    expect(systemPrompt).toContain("JSON");
    // Prompt never mentions student PII keys
    expect(userPrompt.toLowerCase()).not.toContain("parent_phone");
    expect(userPrompt.toLowerCase()).not.toContain("student_id");
  });

  it("strictly Zod-validates MCQ (4 options + marked correct answer), TrueFalse, Short/Broad, and rejects broken/partial JSON cleanly", () => {
    // 1. Valid fenced MCQ JSON passes
    const okMcq = parseAndValidateAiQuestionDrafts(
      `\`\`\`json\n${VALID_MCQ_JSON}\n\`\`\``,
      {
        questionType: "MCQ",
        count: 5,
        difficulty: "medium",
        language: "bn",
        chapterOrTopic: "কিতাবুছ সালাত",
        defaultMarks: 1,
      }
    );
    expect(okMcq.ok).toBe(true);
    if (okMcq.ok) {
      expect(okMcq.drafts).toHaveLength(2);
      expect(okMcq.drafts[0].mcq_options).toHaveLength(4);
      expect(okMcq.drafts[0].correct_option_index).toBe(2);
      expect(okMcq.drafts[0].correct_answer).toBe("১৩টি");
    }

    // 2. MCQ with only 3 options in item 2 -> rejects ENTIRE batch (no partial drafts)
    const badMcq3Opts = parseAndValidateAiQuestionDrafts(
      JSON.stringify({
        questions: [
          {
            question_text: "বৈধ প্রশ্ন ১?",
            options: ["ক", "খ", "গ", "ঘ"],
            correct_option_index: 1,
          },
          {
            question_text: "ভাঙা প্রশ্ন ২?",
            options: ["ক", "খ", "গ"],
            correct_option_index: 0,
          },
        ],
      }),
      {
        questionType: "MCQ",
        count: 5,
        difficulty: "easy",
        language: "bn",
        chapterOrTopic: "অধ্যায় ১",
      }
    );
    expect(badMcq3Opts.ok).toBe(false);
    if (!badMcq3Opts.ok) {
      expect(badMcq3Opts.code).toBe("INVALID_AI_OUTPUT");
      expect(badMcq3Opts.error).toContain("৪টি");
    }

    // 3. MCQ without valid correct answer -> rejected
    const missingAnswer = parseAndValidateAiQuestionDrafts(
      JSON.stringify({
        questions: [
          {
            question_text: "সঠিক উত্তর ছাড়া প্রশ্ন?",
            options: ["১", "২", "৩", "৪"],
          },
        ],
      }),
      {
        questionType: "MCQ",
        count: 2,
        difficulty: "easy",
        language: "bn",
        chapterOrTopic: "অধ্যায় ১",
      }
    );
    expect(missingAnswer.ok).toBe(false);

    // 4. Broken/non-JSON output -> Bengali error, zero partial output
    const broken = parseAndValidateAiQuestionDrafts(
      "দুঃখিত, আমি JSON দিতে পারছি না { broken",
      {
        questionType: "Short",
        count: 3,
        difficulty: "medium",
        language: "bn",
        chapterOrTopic: "নাহু",
      }
    );
    expect(broken.ok).toBe(false);
    if (!broken.ok) {
      expect(broken.code).toBe("INVALID_AI_OUTPUT");
      expect(broken.error).toContain("কোনো প্রশ্ন সেভ করা হয়নি");
    }

    // 5. TrueFalse accepts boolean & localized Arabic/Bengali answers, rejects nonsense
    const okTf = parseAndValidateAiQuestionDrafts(
      JSON.stringify({
        questions: [
          {
            question_text: "الفاعل مرفوع دائماً.",
            correct_boolean: "صحيح",
            marks: 1,
          },
        ],
      }),
      {
        questionType: "TrueFalse",
        count: 3,
        difficulty: "easy",
        language: "ar",
        chapterOrTopic: "النحو",
      }
    );
    expect(okTf.ok).toBe(true);
    if (okTf.ok) {
      expect(okTf.drafts[0].correct_boolean).toBe(true);
      expect(okTf.drafts[0].correct_answer).toBe("صحيح");
    }

    const badTf = parseAndValidateAiQuestionDrafts(
      JSON.stringify({
        questions: [{ question_text: "একটি বিবৃতি", correct_answer: "হয়তো" }],
      }),
      {
        questionType: "TrueFalse",
        count: 1,
        difficulty: "easy",
        language: "bn",
        chapterOrTopic: "ফিকহ",
      }
    );
    expect(badTf.ok).toBe(false);
  });

  it("draftsToBulkSavePayload validates edited drafts all-or-nothing and maps MCQ/TrueFalse cleanly", () => {
    const validMap = draftsToBulkSavePayload({
      classId: "cls-1",
      subjectId: "sub-1",
      drafts: [
        {
          draftId: "d1",
          question_type: "MCQ",
          question_text: "নামাজের ফরজ কয়টি?",
          marks: 1,
          chapter: "সালাত",
          difficulty: "easy",
          language: "bn",
          mcq_options: ["৫টি", "৭টি", "১৩টি", "১৭টি"],
          correct_option_index: 2,
          correct_answer: "১৩টি",
        },
        {
          draftId: "d2",
          question_type: "TrueFalse",
          question_text: "অযুর ফরজ চারটি।",
          marks: 1,
          chapter: "তাহারাত",
          difficulty: "easy",
          language: "bn",
          correct_boolean: true,
        },
      ],
    });
    expect(validMap.ok).toBe(true);
    if (validMap.ok) {
      expect(validMap.rows).toHaveLength(2);
      expect(validMap.rows[0].options).toMatchObject({
        mcq_options: ["৫টি", "৭টি", "১৩টি", "১৭টি"],
        correct_option_index: 2,
        correct_answer: "১৩টি",
        ai_generated: true,
      });
      expect(validMap.rows[1].options).toMatchObject({
        correct_boolean: true,
        correct_answer: "সত্য",
        ai_generated: true,
      });
    }

    // Blank MCQ option blocks whole batch (zero partial save)
    const invalidMap = draftsToBulkSavePayload({
      classId: "cls-1",
      subjectId: "sub-1",
      drafts: [
        {
          draftId: "d1",
          question_type: "MCQ",
          question_text: "বৈধ প্রশ্ন",
          marks: 1,
          chapter: "সালাত",
          difficulty: "easy",
          language: "bn",
          mcq_options: ["ক", "খ", "", "ঘ"],
          correct_option_index: 0,
        },
      ],
    });
    expect(invalidMap.ok).toBe(false);
  });

  // =========================================================================
  // 2. Quota (feature=question_builder), Fallback & Usage Metering
  // =========================================================================

  it("enforces dedicated feature=question_builder daily quota (20/day) before calling LLM", async () => {
    process.env.GEMINI_API_KEY = "AQ.platform-gemini-key-1234";
    dbState.rpcResults.get_ai_daily_usage_counts = {
      data: {
        madrasa_total: 20,
        madrasa_builder: 20, // Builder limit (20) reached even though madrasa_total (100) is not
        user_total: 5,
        user_own_key_total: 0,
      },
      error: null,
    };

    const genSpy = vi.fn();
    const res = await generateAiQuestionDrafts(
      {
        madrasaId: "m-1",
        userId: "teacher-1",
        className: "মিজান জামাত",
        subjectName: "ফিকহ",
        request: {
          classId: "cls-1",
          subjectId: "sub-1",
          chapterOrTopic: "কিতাবুছ সালাত",
          questionType: "MCQ",
          count: 5,
          difficulty: "medium",
          language: "bn",
        },
      },
      {
        dbClient: buildMockDb(),
        env: process.env,
        generateTextFn: genSpy,
      }
    );

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("AI_BUILDER_QUOTA_EXCEEDED");
      expect(res.error).toContain("প্রশ্ন বিল্ডার কোটা");
    }
    expect(genSpy).not.toHaveBeenCalled();
  });

  it("falls back once for platform key on failure/bad JSON, NEVER falls back for own key, and logs metadata-only usage", async () => {
    process.env.GEMINI_API_KEY = "AQ.platform-gemini-key-9999";
    process.env.OPENROUTER_API_KEY = "sk-or-platform-fallback-8888";

    const attempts: string[] = [];
    const usageLogs: any[] = [];

    const fallbackRes = await generateAiQuestionDrafts(
      {
        madrasaId: "m-1",
        userId: "teacher-1",
        className: "মিজান জামাত",
        subjectName: "ফিকহ",
        request: {
          classId: "cls-1",
          subjectId: "sub-1",
          chapterOrTopic: "গোপন-টপিক-বাক্য",
          questionType: "MCQ",
          count: 2,
          difficulty: "medium",
          language: "bn",
        },
      },
      {
        dbClient: buildMockDb(),
        env: process.env,
        createModel: async (ep) => {
          attempts.push(ep.provider);
          return { provider: ep.provider };
        },
        generateTextFn: async ({ model }) => {
          if (model.provider === "gemini") {
            const err: any = new Error("upstream 500");
            err.statusCode = 500;
            err.responseBody = "RAW_SECRET_BODY_AQ.platform";
            throw err;
          }
          return {
            text: VALID_MCQ_JSON,
            totalUsage: { inputTokens: 80, outputTokens: 120 },
          };
        },
        recordUsage: async (entry) => {
          usageLogs.push(entry);
        },
        logger: { warn: vi.fn(), error: vi.fn() },
      }
    );

    expect(fallbackRes.ok).toBe(true);
    expect(attempts).toEqual(["gemini", "openrouter"]);
    expect(usageLogs).toHaveLength(1);
    expect(usageLogs[0]).toMatchObject({
      feature: "question_builder",
      provider: "openrouter",
      usesOwnKey: false,
      inputTokens: 80,
      outputTokens: 120,
      success: true,
    });
    // Usage log MUST NOT contain prompt topic or question text
    expect(JSON.stringify(usageLogs[0])).not.toContain("গোপন-টপিক-বাক্য");
    expect(JSON.stringify(usageLogs[0])).not.toContain("নামাজের ফরজ");

    // Own madrasa key fails -> NEVER falls back to platform key & never leaks key/responseBody
    process.env.AI_SETTINGS_SECRET = "test-32-byte-secret-for-batch31c!!";
    dbState.tables.madrasa_ai_settings = [
      {
        madrasa_id: "m-1",
        provider: "gemini",
        model: "gemini-2.5-flash",
        base_url: null,
        api_key_encrypted: encryptMadrasaAiApiKey(
          "AQ.madrasa-own-secret-7777",
          process.env
        ),
        api_key_last4: "7777",
      },
    ];
    const ownAttempts: string[] = [];
    const ownUsageLogs: any[] = [];
    const ownFail = await generateAiQuestionDrafts(
      {
        madrasaId: "m-1",
        userId: "teacher-1",
        className: "মিজান জামাত",
        subjectName: "ফিকহ",
        request: {
          classId: "cls-1",
          subjectId: "sub-1",
          chapterOrTopic: "কিতাবুছ সালাত",
          questionType: "MCQ",
          count: 2,
          difficulty: "easy",
          language: "bn",
        },
      },
      {
        dbClient: buildMockDb(),
        env: process.env,
        createModel: async (ep) => {
          ownAttempts.push(ep.provider);
          return { provider: ep.provider };
        },
        generateTextFn: async () => {
          const err: any = new Error("bad key");
          err.statusCode = 401;
          err.responseBody = "LEAK_AQ.madrasa-own-secret-7777";
          throw err;
        },
        recordUsage: async (entry) => {
          ownUsageLogs.push(entry);
        },
        logger: { warn: vi.fn(), error: vi.fn() },
      }
    );

    expect(ownFail.ok).toBe(false);
    expect(ownAttempts).toEqual(["gemini"]); // NO fallback to openrouter!
    if (!ownFail.ok) {
      expect(ownFail.error).toContain("অবৈধ");
      expect(ownFail.error).not.toContain("LEAK_");
      expect(ownFail.error).not.toContain("7777");
    }
    expect(ownUsageLogs).toHaveLength(1);
    expect(ownUsageLogs[0]).toMatchObject({
      feature: "question_builder",
      provider: "gemini",
      usesOwnKey: true,
      success: false,
      errorCode: "HTTP_401",
    });
  });

  // =========================================================================
  // 3. Server Action Permission, Read-Only Subscription, Tenant & Zero Auto-Save
  // =========================================================================

  it("blocks unauthorized users/portal roles and subscription read-only madrasas via writeGuard('questions')", async () => {
    process.env.GEMINI_API_KEY = "AQ.platform-gemini-key-1234";

    // Portal / unauthorized role denied
    writeGuardMock.mockResolvedValueOnce({
      allowed: false,
      error: "প্রশ্নব্যাংক বা প্রশ্নপত্র সংরক্ষণের অনুমতি আপনার নেই।",
      fallback: { error: "প্রশ্নব্যাংক বা প্রশ্নপত্র সংরক্ষণের অনুমতি আপনার নেই।" },
    });
    const denied = await generateAiQuestionDraftsAction({
      classId: "cls-1",
      subjectId: "sub-1",
      chapterOrTopic: "কিতাবুছ সালাত",
      questionType: "MCQ",
      count: 3,
      difficulty: "easy",
      language: "bn",
    });
    expect(writeGuardMock).toHaveBeenCalledWith("questions");
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain("অনুমতি");
    expect(generateTextMock).not.toHaveBeenCalled();

    // Subscription read-only madrasa denied
    writeGuardMock.mockResolvedValueOnce({
      allowed: false,
      errorCode: "SUBSCRIPTION_READ_ONLY",
      error: "আপনার সাবস্ক্রিপশনের মেয়াদ শেষ হয়েছে — বর্তমানে শুধু দেখার মোড চালু আছে।",
      fallback: {
        error: "আপনার সাবস্ক্রিপশনের মেয়াদ শেষ হয়েছে — বর্তমানে শুধু দেখার মোড চালু আছে।",
      },
    });
    const readOnly = await generateAiQuestionDraftsAction({
      classId: "cls-1",
      subjectId: "sub-1",
      chapterOrTopic: "কিতাবুছ সালাত",
      questionType: "Short",
      count: 3,
      difficulty: "medium",
      language: "bn",
    });
    expect(readOnly.ok).toBe(false);
    expect(readOnly.code).toBe("SUBSCRIPTION_READ_ONLY");
    expect(generateTextMock).not.toHaveBeenCalled();
  });

  it("rejects cross-tenant class/subject, NEVER auto-saves or reads students during generation, and saves only via bulkSaveQuestions", async () => {
    process.env.GEMINI_API_KEY = "AQ.platform-gemini-key-1234";

    // Cross-tenant classId rejected before LLM
    const crossTenant = await generateAiQuestionDraftsAction({
      classId: "cls-other-madrasa",
      subjectId: "sub-1",
      chapterOrTopic: "কিতাবুছ সালাত",
      questionType: "MCQ",
      count: 2,
      difficulty: "easy",
      language: "bn",
    });
    expect(crossTenant.ok).toBe(false);
    expect(crossTenant.code).toBe("NOT_FOUND");
    expect(generateTextMock).not.toHaveBeenCalled();

    // Valid generation returns drafts in memory ONLY — zero question_bank inserts, zero student reads
    generateTextMock.mockResolvedValueOnce({
      text: VALID_MCQ_JSON,
      totalUsage: { inputTokens: 50, outputTokens: 90 },
    });

    const genRes = await generateAiQuestionDraftsAction({
      classId: "cls-1",
      subjectId: "sub-1",
      chapterOrTopic: "কিতাবুছ সালাত",
      questionType: "MCQ",
      count: 2,
      difficulty: "medium",
      language: "bn",
    });

    expect(genRes.ok).toBe(true);
    expect(genRes.drafts).toHaveLength(2);
    expect(dbState.queriedTables).not.toContain("students");
    // ZERO writes to question_bank before teacher explicitly clicks Save!
    const bankInsertsBeforeSave = dbState.inserts.filter(
      (i) => i.table === "question_bank"
    );
    expect(bankInsertsBeforeSave).toHaveLength(0);

    // Teacher edits draft 1, drops draft 2, and saves explicitly via existing bulkSaveQuestions
    const edited = {
      ...genRes.drafts![0],
      question_text: "শিক্ষক সম্পাদিত: নামাজের মোট ফরজ কয়টি?",
    };
    const prepared = draftsToBulkSavePayload({
      classId: "cls-1",
      subjectId: "sub-1",
      drafts: [edited],
    });
    expect(prepared.ok).toBe(true);
    if (prepared.ok) {
      const saveRes: any = await bulkSaveQuestions(prepared.rows);
      expect(saveRes.success).toBe(true);
      expect(saveRes.count).toBe(1);
      const bankInsertsAfterSave = dbState.inserts.filter(
        (i) => i.table === "question_bank"
      );
      expect(bankInsertsAfterSave).toHaveLength(1);
      expect(bankInsertsAfterSave[0].payload[0].question_text).toBe(
        "শিক্ষক সম্পাদিত: নামাজের মোট ফরজ কয়টি?"
      );
      expect(bankInsertsAfterSave[0].payload[0].options.correct_option_index).toBe(2);
    }
  });
});
