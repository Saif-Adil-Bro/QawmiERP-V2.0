import { describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  GENERIC_TOOL_LABEL_BN,
  PATIENCE_NOTE_BN,
  PATIENCE_NOTE_THRESHOLD_MS,
  POST_TOOL_SYNTHESIS_LABEL_BN,
  RESPONDING_FADE_START_MS,
  RESPONDING_HIDE_MS,
  RESPONDING_LABEL_BN,
  THINKING_ROTATION_INTERVAL_MS,
  THINKING_ROTATION_LABELS,
  getToolStatusLabel,
  hasStreamingAnswerText,
  resolveAssistantStatus,
} from "@/lib/ai/assistant-status";

describe("FOLLOWUP71: AI assistant staged status resolver", () => {
  it("resolves submitted with no parts to thinking stage", () => {
    const res = resolveAssistantStatus({
      chatStatus: "submitted",
      latestAssistantParts: null,
      elapsedMs: 0,
    });

    assert.equal(res.visible, true);
    assert.equal(res.stage, "thinking");
    assert.equal(res.label, THINKING_ROTATION_LABELS[0]);
    assert.equal(res.isSignalFree, true);
    assert.equal(res.showShimmer, true);
    assert.equal(res.patienceNote, undefined);
  });

  it("maps known in-flight tool parts to their specific Bengali labels", () => {
    const cases: Array<[string, string]> = [
      ["searchStudents", "শিক্ষার্থীর তথ্য খুঁজছে"],
      ["getDashboardSummary", "ড্যাশবোর্ডের সারসংক্ষেপ আনছে"],
      ["getFeeRecords", "ফি-র হিসাব দেখছে"],
      ["getClassOverdueFees", "ফি-র হিসাব দেখছে"],
      ["getTodayAbsentStudents", "আজকের হাজিরা দেখছে"],
      ["searchTeachers", "শিক্ষকের তথ্য খুঁজছে"],
      ["getExamResultsSummary", "পরীক্ষার ফলাফল দেখছে"],
      ["getClasses", "তালিকা দেখছে"],
      ["getExamsAndSubjects", "তালিকা দেখছে"],
      ["navigateToPage", "পেজে নিয়ে যাচ্ছে"],
      ["proposeWriteAction", "কাজটি সাজিয়ে দিচ্ছে"],
    ];

    for (const [toolName, expectedLabel] of cases) {
      const res = resolveAssistantStatus({
        chatStatus: "streaming",
        latestAssistantParts: [
          { type: `tool-${toolName}`, state: "input-available", toolCallId: "tc-1" },
        ],
        elapsedMs: 2000,
      });

      assert.equal(res.visible, true);
      assert.equal(res.stage, "working");
      assert.equal(res.label, expectedLabel);
      assert.equal(res.toolName, toolName);
      assert.equal(res.isSignalFree, false);
      assert.equal(res.showShimmer, true);
    }
  });

  it("updates label per tool during sequential multi-step tool execution", () => {
    const step1 = resolveAssistantStatus({
      chatStatus: "streaming",
      latestAssistantParts: [
        { type: "tool-getClasses", state: "input-streaming" },
      ],
      elapsedMs: 1200,
    });
    assert.equal(step1.stage, "working");
    assert.equal(step1.label, "তালিকা দেখছে");

    const step2 = resolveAssistantStatus({
      chatStatus: "streaming",
      latestAssistantParts: [
        { type: "tool-getClasses", state: "output-available", output: [] },
        { type: "tool-getClassOverdueFees", state: "input-available" },
      ],
      elapsedMs: 3200,
    });
    assert.equal(step2.stage, "working");
    assert.equal(step2.label, "ফি-র হিসাব দেখছে");
    assert.notEqual(step2.stageKey, step1.stageKey);

    // Between tool completion and first text token: post-tool synthesis, not silent rotation
    const between = resolveAssistantStatus({
      chatStatus: "streaming",
      latestAssistantParts: [
        { type: "tool-getClasses", state: "output-available", output: [] },
        { type: "tool-getClassOverdueFees", state: "output-available", output: {} },
      ],
      elapsedMs: 18000,
    });
    assert.equal(between.visible, true);
    assert.equal(between.stage, "working");
    assert.equal(between.label, POST_TOOL_SYNTHESIS_LABEL_BN);
    assert.equal(between.isSignalFree, false);
    assert.equal(between.patienceNote, undefined);
  });

  it("maps unknown tools to the generic Bengali fallback label", () => {
    assert.equal(getToolStatusLabel("someFutureCustomTool"), GENERIC_TOOL_LABEL_BN);

    const res = resolveAssistantStatus({
      chatStatus: "streaming",
      latestAssistantParts: [
        { type: "dynamic-tool", toolName: "mysteryTool", state: "input-available" },
      ],
      elapsedMs: 500,
    });

    assert.equal(res.visible, true);
    assert.equal(res.stage, "working");
    assert.equal(res.label, GENERIC_TOOL_LABEL_BN);
    assert.equal(res.isSignalFree, false);
  });

  it("shows responding stage briefly when answer text streams, then fades out cleanly", () => {
    const parts = [
      { type: "tool-getTodayAbsentStudents", state: "output-available", output: { count: 3 } },
      { type: "text", text: "আজ মোট ৩ জন শিক্ষার্থী অনুপস্থিত।" },
    ];

    assert.equal(hasStreamingAnswerText(parts), true);

    const initial = resolveAssistantStatus({
      chatStatus: "streaming",
      latestAssistantParts: parts,
      elapsedMs: 6000,
      respondingElapsedMs: 200,
    });
    assert.equal(initial.visible, true);
    assert.equal(initial.stage, "responding");
    assert.equal(initial.label, RESPONDING_LABEL_BN);
    assert.equal(initial.isSignalFree, false);
    assert.equal(initial.showShimmer, false);
    assert.equal(initial.fadingOut, false);

    const fading = resolveAssistantStatus({
      chatStatus: "streaming",
      latestAssistantParts: parts,
      elapsedMs: 7300,
      respondingElapsedMs: RESPONDING_FADE_START_MS + 50,
    });
    assert.equal(fading.visible, true);
    assert.equal(fading.fadingOut, true);

    const gone = resolveAssistantStatus({
      chatStatus: "streaming",
      latestAssistantParts: parts,
      elapsedMs: 8000,
      respondingElapsedMs: RESPONDING_HIDE_MS,
    });
    assert.equal(gone.visible, false);
  });

  it("hides the indicator cleanly when finished or errored", () => {
    const readyRes = resolveAssistantStatus({
      chatStatus: "ready",
      latestAssistantParts: [{ type: "text", text: "সম্পন্ন উত্তর।" }],
      elapsedMs: 5000,
    });
    assert.equal(readyRes.visible, false);
    assert.equal(readyRes.stage, "idle");

    const errorStatusRes = resolveAssistantStatus({
      chatStatus: "error",
      latestAssistantParts: null,
      elapsedMs: 5000,
    });
    assert.equal(errorStatusRes.visible, false);
    assert.equal(errorStatusRes.stage, "idle");

    const hasErrorFlagRes = resolveAssistantStatus({
      chatStatus: "streaming",
      hasError: true,
      latestAssistantParts: [{ type: "tool-searchStudents", state: "input-available" }],
      elapsedMs: 20000,
    });
    assert.equal(hasErrorFlagRes.visible, false);
    assert.equal(hasErrorFlagRes.stage, "idle");
  });

  it("rotates thinking labels and adds patience note ONLY while signal-free", () => {
    const t0 = resolveAssistantStatus({
      chatStatus: "submitted",
      latestAssistantParts: null,
      elapsedMs: 0,
    });
    const t1 = resolveAssistantStatus({
      chatStatus: "submitted",
      latestAssistantParts: null,
      elapsedMs: THINKING_ROTATION_INTERVAL_MS,
    });
    const t2 = resolveAssistantStatus({
      chatStatus: "submitted",
      latestAssistantParts: null,
      elapsedMs: THINKING_ROTATION_INTERVAL_MS * 2,
    });
    const tSlow = resolveAssistantStatus({
      chatStatus: "submitted",
      latestAssistantParts: [],
      elapsedMs: PATIENCE_NOTE_THRESHOLD_MS + 500,
    });

    assert.equal(t0.label, THINKING_ROTATION_LABELS[0]);
    assert.equal(t1.label, THINKING_ROTATION_LABELS[1]);
    assert.equal(t2.label, THINKING_ROTATION_LABELS[2]);
    assert.equal(tSlow.isSignalFree, true);
    assert.equal(tSlow.patienceNote, PATIENCE_NOTE_BN);

    // Once a real tool signal arrives at 20s, silent rotation and patience note stop immediately
    const withToolSignal = resolveAssistantStatus({
      chatStatus: "streaming",
      latestAssistantParts: [
        { type: "tool-getTodayAbsentStudents", state: "input-available" },
      ],
      elapsedMs: 20000,
    });
    assert.equal(withToolSignal.isSignalFree, false);
    assert.equal(withToolSignal.stage, "working");
    assert.equal(withToolSignal.label, "আজকের হাজিরা দেখছে");
    assert.equal(withToolSignal.patienceNote, undefined);

    // Once real reasoning signal arrives at 20s, rotation stops too
    const withReasoningSignal = resolveAssistantStatus({
      chatStatus: "streaming",
      latestAssistantParts: [{ type: "reasoning", text: "checking...", state: "streaming" }],
      elapsedMs: 20000,
    });
    assert.equal(withReasoningSignal.isSignalFree, false);
    assert.equal(withReasoningSignal.stage, "thinking");
    assert.equal(withReasoningSignal.label, THINKING_ROTATION_LABELS[0]);
    assert.equal(withReasoningSignal.patienceNote, undefined);
  });

  it("does not treat pre-tool text as final streaming text while a later tool is in flight", () => {
    const parts = [
      { type: "text", text: "একটু অপেক্ষা করুন..." },
      { type: "tool-searchStudents", state: "input-available" },
    ];
    assert.equal(hasStreamingAnswerText(parts), false);

    const res = resolveAssistantStatus({
      chatStatus: "streaming",
      latestAssistantParts: parts,
      elapsedMs: 2500,
    });
    assert.equal(res.stage, "working");
    assert.equal(res.label, "শিক্ষার্থীর তথ্য খুঁজছে");
  });
});
