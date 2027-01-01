import { describe, it } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  GENERIC_PAGE_HELP,
  PAGE_HELP_MAP,
  buildPageAwareGreeting,
  formatPageContextForPrompt,
  normalizeRoutePath,
  resolvePageHelp,
} from "@/lib/ai/page-help";
import {
  MAX_AI_CONVERSATIONS,
  MAX_AI_MESSAGES_PER_CONVERSATION,
  MAX_AI_TEXT_PART_LENGTH,
  MAX_AI_TITLE_LENGTH,
  deriveConversationTitle,
  mergeConversationLists,
  normalizeConversation,
  removeConversationFromList,
  sanitizeActionStates,
  sanitizeStoredMessages,
  toConversationSummary,
  upsertConversationInList,
  type AiChatConversation,
} from "@/lib/ai/chat-history";
import {
  ERP_KNOWLEDGE_BASE,
  buildSystemPrompt,
} from "@/lib/ai/erp-knowledge-base";

describe("FOLLOWUP70: Page-help resolver & page-context awareness", () => {
  it("normalizes query strings, hashes, trailing slashes, and full URLs", () => {
    assert.equal(
      normalizeRoutePath("/dashboard/accounting/structure/?tab=types#top"),
      "/dashboard/accounting/structure"
    );
    assert.equal(
      normalizeRoutePath("https://qawmierp.com/dashboard/ifta?status=open#q1"),
      "/dashboard/ifta"
    );
    assert.equal(normalizeRoutePath("/dashboard//students///"), "/dashboard/students");
    assert.equal(normalizeRoutePath("/"), "/");
    assert.equal(normalizeRoutePath("javascript:alert(1)"), "");
    assert.equal(normalizeRoutePath(""), "");
  });

  it("resolves exact routes, parent-module routes, and generic fallback cleanly", () => {
    const exact = resolvePageHelp("/dashboard/accounting/structure?tab=types");
    assert.equal(exact.matchType, "exact");
    assert.equal(exact.entry.route, "/dashboard/accounting/structure");
    assert.ok(exact.entry.commonTasks.length >= 3);

    const parent = resolvePageHelp("/dashboard/students/stu-991/edit");
    assert.equal(parent.matchType, "parent");
    assert.equal(parent.entry.route, "/dashboard/students");

    const examParent = resolvePageHelp("/dashboard/exams/exam-2026/marks");
    assert.equal(examParent.matchType, "parent");
    assert.equal(examParent.entry.route, "/dashboard/exams");

    // Unknown dashboard sub-route should NOT falsely claim to be the home dashboard
    const unknownDashboard = resolvePageHelp("/dashboard/unknown-feature-xyz");
    assert.equal(unknownDashboard.matchType, "fallback");
    assert.equal(unknownDashboard.entry.titleBn, GENERIC_PAGE_HELP.titleBn);

    const emptyFallback = resolvePageHelp(null);
    assert.equal(emptyFallback.matchType, "fallback");

    // Dashboard home itself is an exact match
    const home = resolvePageHelp("/dashboard");
    assert.equal(home.matchType, "exact");
    assert.equal(home.entry.route, "/dashboard");
  });

  it("builds Bengali page-aware greeting and compact prompt context", () => {
    const greeting = buildPageAwareGreeting("/dashboard/accounting/structure");
    assert.ok(greeting.includes(PAGE_HELP_MAP["/dashboard/accounting/structure"].titleBn));
    assert.ok(greeting.includes("আপনি বর্তমানে"));
    assert.ok(greeting.includes("কোনো সহযোগিতা লাগবে?"));

    const fallbackGreeting = buildPageAwareGreeting("/nonexistent-route");
    assert.ok(fallbackGreeting.includes("QawmiERP"));

    const ctx = formatPageContextForPrompt("/dashboard/ifta");
    assert.ok(ctx.includes("/dashboard/ifta"));
    assert.ok(ctx.includes("দারুল ইফতা"));
    assert.ok(ctx.includes("এটা কীভাবে করব?"));
  });
});

describe("FOLLOWUP70: Chat conversation history shaping & capping", () => {
  it("caps messages to MAX_AI_MESSAGES_PER_CONVERSATION, trims long text, and strips sensitive keys", () => {
    const oversized = Array.from({ length: MAX_AI_MESSAGES_PER_CONVERSATION + 15 }, (_, idx) => ({
      id: `m-${idx}`,
      role: idx % 2 === 0 ? "user" : "assistant",
      parts: [
        {
          type: "text",
          text: idx === 54 ? "ক".repeat(MAX_AI_TEXT_PART_LENGTH + 500) : `বার্তা ${idx}`,
        },
        {
          type: "tool-proposeWriteAction",
          state: "output-available",
          output: {
            actionId: "a1",
            stepUpToken: "secret-should-be-stripped",
            otpCode: "123456",
            safeField: "ok",
          },
        },
      ],
    }));

    const cleaned = sanitizeStoredMessages([null, { role: "invalid" }, ...oversized]);
    assert.equal(cleaned.length, MAX_AI_MESSAGES_PER_CONVERSATION);
    assert.equal(cleaned[0].id, "m-15");
    assert.equal(cleaned[cleaned.length - 1].id, "m-54");
    assert.equal(cleaned[cleaned.length - 1].parts[0].text.length, MAX_AI_TEXT_PART_LENGTH);

    const toolOut = cleaned[cleaned.length - 1].parts[1].output;
    assert.equal(toolOut.safeField, "ok");
    assert.equal("stepUpToken" in toolOut, false);
    assert.equal("otpCode" in toolOut, false);
  });

  it("sanitizes action states and resets persisted loading states back to pending", () => {
    const clean = sanitizeActionStates({
      a1: { status: "loading", message: "চলছে" },
      a2: { status: "confirmed", message: "সফল" },
      a3: { status: "weird-status" },
    });
    assert.equal(clean.a1.status, "pending");
    assert.equal(clean.a2.status, "confirmed");
    assert.equal(clean.a3.status, "pending");
  });

  it("derives titles cleanly and caps to MAX_AI_TITLE_LENGTH", () => {
    const longQuestion = "এই মাসের সকল শিক্ষার্থীর বকেয়া ফি তালিকা এবং অভিভাবকদের কাছে তাগাদা পাঠানোর নিয়ম বিস্তারিত বলুন দয়া করে";
    const title = deriveConversationTitle([
      { role: "assistant", parts: [{ type: "text", text: "স্বাগতম" }] },
      { role: "user", parts: [{ type: "text", text: longQuestion }] },
    ]);
    assert.ok(title.length <= MAX_AI_TITLE_LENGTH);
    assert.ok(title.endsWith("…"));

    const fallback = deriveConversationTitle([], "ফি কাঠামো");
    assert.equal(fallback, "ফি কাঠামো — আলোচনা");
  });

  it("upserts, sorts newest-first, caps at MAX_AI_CONVERSATIONS, merges, and deletes immutably", () => {
    const baseList: AiChatConversation[] = [];
    let list = baseList;

    for (let i = 0; i < MAX_AI_CONVERSATIONS + 8; i++) {
      const iso = new Date(Date.UTC(2026, 0, 1, 0, i, 0)).toISOString();
      list = upsertConversationInList(list, {
        id: `conv-${i}`,
        title: `কথোপকথন ${i}`,
        pagePath: "/dashboard",
        messages: [{ id: `u-${i}`, role: "user", parts: [{ type: "text", text: `প্রশ্ন ${i}` }] }],
        actionStates: {},
        messageCount: 1,
        createdAt: iso,
        updatedAt: iso,
      });
    }

    assert.equal(baseList.length, 0, "upsertConversationInList must not mutate original list");
    assert.equal(list.length, MAX_AI_CONVERSATIONS);
    assert.equal(list[0].id, `conv-${MAX_AI_CONVERSATIONS + 7}`, "newest conversation must be first");

    // Re-updating an older conversation moves it to the top without duplicating
    const newerIso = new Date(Date.UTC(2026, 5, 1, 0, 0, 0)).toISOString();
    const updated = upsertConversationInList(list, {
      ...list[5],
      title: "আপডেটেড শিরোনাম",
      updatedAt: newerIso,
    });
    assert.equal(updated.length, MAX_AI_CONVERSATIONS);
    assert.equal(updated[0].title, "আপডেটেড শিরোনাম");

    // Summary preview works
    const summary = toConversationSummary(updated[0]);
    assert.equal(summary.title, "আপডেটেড শিরোনাম");
    assert.ok(summary.previewText.length > 0);

    // Delete works
    const afterDelete = removeConversationFromList(updated, updated[0].id);
    assert.equal(afterDelete.length, MAX_AI_CONVERSATIONS - 1);

    // Merge keeps newer updatedAt per id
    const merged = mergeConversationLists(
      [{ ...updated[0], title: "নতুন সার্ভার ভার্সন", updatedAt: "2026-07-01T00:00:00.000Z" }],
      [{ ...updated[0], title: "পুরোনো লোকাল ভার্সন", updatedAt: "2026-06-01T00:00:00.000Z" }]
    );
    assert.equal(merged.length, 1);
    assert.equal(merged[0].title, "নতুন সার্ভার ভার্সন");

    // Malformed payload returns null safely
    assert.equal(normalizeConversation(null), null);
    assert.equal(normalizeConversation({ id: "" }), null);
  });
});

describe("FOLLOWUP70: Rebuilt ERP knowledge base, prompt grounding, and model default", () => {
  it("covers all newer ERP modules and numbered Bengali task procedures", () => {
    const requiredNewRoutes = [
      "/dashboard/accounting/general-ledger",
      "/dashboard/accounting/chart-of-accounts",
      "/dashboard/accounting/trial-balance",
      "/dashboard/accounting/cashbook",
      "/dashboard/accounting/daybook",
      "/dashboard/accounting/journals",
      "/dashboard/accounting/expense-heads",
      "/dashboard/accounting/loans",
      "/dashboard/accounting/structure",
      "/dashboard/ifta",
      "/dashboard/attendance/gate",
      "/dashboard/attendance/prayer",
      "/dashboard/fundraising/sponsors",
      "/dashboard/committees",
      "/dashboard/inventory/shop",
      "/dashboard/library/fines",
      "/dashboard/exams/board",
      "/dashboard/academic/sessions",
      "/dashboard/students/promotion",
      "/dashboard/settings/website",
      "/dashboard/settings/branches",
      "/dashboard/ai-assistant",
      "/platform",
    ];

    for (const route of requiredNewRoutes) {
      assert.ok(
        ERP_KNOWLEDGE_BASE.includes(route),
        `ERP_KNOWLEDGE_BASE must include route ${route}`
      );
    }

    // Verify ~20 numbered How-To procedures
    assert.ok(ERP_KNOWLEDGE_BASE.includes("## খ. সাধারণ কাজের ধাপ"));
    assert.ok(ERP_KNOWLEDGE_BASE.includes("২০."));
  });

  it("includes grounding rules, few-shot examples, page context, and stays economical for openrouter/free", () => {
    const prompt = buildSystemPrompt({
      userName: "মুহতামিম",
      role: "muhtamim",
      madrasaName: "জামিয়া ইসলামিয়া",
      currentPath: "/dashboard/accounting/structure",
    });

    // Grounding rules
    assert.ok(prompt.includes("তথ্য ও সংখ্যা শুধু টুল থেকে"));
    assert.ok(prompt.includes("বাংলা অঙ্ক (০-৯)"));
    assert.ok(prompt.includes("কখনোই অনুমান করবেন না"));

    // Few-shot examples
    assert.ok(prompt.includes("## উদাহরণ (Few-Shot)"));
    assert.ok(prompt.includes("getDashboardSummary"));
    assert.ok(prompt.includes("proposeWriteAction"));
    assert.ok(prompt.includes("navigateToPage"));

    // Page context injected
    assert.ok(prompt.includes("## ব্যবহারকারীর বর্তমান পেজ কনটেক্সট"));
    assert.ok(prompt.includes("ফি কাঠামো ও ফি'র খাত"));

    // Economical prompt size budget for free-tier models
    assert.ok(
      prompt.length < 18000,
      `System prompt should stay compact for openrouter/free (got ${prompt.length} chars)`
    );
  });

  it("preserves openrouter/free default via provider abstraction and wires currentPath in /api/ai/chat/route.ts", async () => {
    const chatRoutePath = path.join(process.cwd(), "app/api/ai/chat/route.ts");
    const source = fs.readFileSync(chatRoutePath, "utf8");
    assert.ok(
      source.includes("resolveEffectiveAiProvider"),
      "Chat route must resolve models via Batch 31A/31B provider abstraction"
    );
    assert.ok(
      source.includes("currentPath"),
      "Chat route must extract and forward currentPath to buildSystemPrompt"
    );
    assert.ok(
      !source.includes("err?.responseBody"),
      "Chat route must NEVER return raw upstream responseBody to clients"
    );

    const { AI_DEFAULT_MODELS, DEFAULT_AI_PLATFORM_SETTINGS, resolveAiProviderPlan } =
      await import("@/lib/ai/providers");
    assert.equal(
      AI_DEFAULT_MODELS.openrouter,
      "openrouter/free",
      "Default OpenRouter model MUST remain openrouter/free"
    );
    const orPlan = resolveAiProviderPlan({
      platformSettings: { ...DEFAULT_AI_PLATFORM_SETTINGS, defaultProvider: "openrouter" },
      madrasaSetting: null,
      env: { OPENROUTER_API_KEY: "sk-or-test-key-1234" },
    });
    assert.equal(orPlan.ok, true);
    if (orPlan.ok) {
      assert.equal(orPlan.primary.model, "openrouter/free");
    }
  });
});
