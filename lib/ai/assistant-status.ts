export type ChatStreamStatus =
  | "submitted"
  | "streaming"
  | "ready"
  | "error"
  | (string & {});

export type AssistantStageKind = "idle" | "thinking" | "working" | "responding";

export interface AssistantStatusInput {
  chatStatus: ChatStreamStatus;
  hasError?: boolean;
  /**
   * Parts of the latest message ONLY when that latest message is from the assistant
   * (pass null/undefined when the latest message is still the user's prompt).
   */
  latestAssistantParts?: readonly any[] | null;
  /** Milliseconds elapsed since the user submitted the current prompt. */
  elapsedMs: number;
  /** Milliseconds elapsed since answer text first began streaming in this turn. */
  respondingElapsedMs?: number;
}

export interface AssistantStatusResult {
  visible: boolean;
  stage: AssistantStageKind;
  /** Bengali stage label without trailing ellipsis (animated dots follow inline). */
  label: string;
  /** Changes whenever stage/label changes to trigger smooth text cross-fade. */
  stageKey: string;
  /** Active tool name when stage === "working". */
  toolName?: string;
  /** True only while no real tool, reasoning, or text signal has arrived yet. */
  isSignalFree: boolean;
  /** Optional patience note shown after ~15s of silent wait. */
  patienceNote?: string;
  /** Keep FOLLOWUP69 shimmer bars visible while thinking or working on tools. */
  showShimmer: boolean;
  /** True briefly before the "উত্তর লিখছে" status fades out as streaming text takes over. */
  fadingOut?: boolean;
}

export const THINKING_ROTATION_INTERVAL_MS = 4000;
export const PATIENCE_NOTE_THRESHOLD_MS = 15000;
export const RESPONDING_FADE_START_MS = 1200;
export const RESPONDING_HIDE_MS = 1800;

export const THINKING_ROTATION_LABELS = [
  "ভাবছে",
  "প্রসঙ্গ বুঝছে",
  "তথ্য সাজাচ্ছে",
] as const;

export const PATIENCE_NOTE_BN = "একটু সময় লাগছে…";
export const GENERIC_TOOL_LABEL_BN = "তথ্য যাচাই করছে";
export const POST_TOOL_SYNTHESIS_LABEL_BN = "তথ্য বিশ্লেষণ করছে";
export const RESPONDING_LABEL_BN = "উত্তর লিখছে";

export const TOOL_STATUS_LABELS_BN: Record<string, string> = {
  searchStudents: "শিক্ষার্থীর তথ্য খুঁজছে",
  getDashboardSummary: "ড্যাশবোর্ডের সারসংক্ষেপ আনছে",
  getFeeRecords: "ফি-র হিসাব দেখছে",
  getClassOverdueFees: "ফি-র হিসাব দেখছে",
  getTodayAbsentStudents: "আজকের হাজিরা দেখছে",
  searchTeachers: "শিক্ষকের তথ্য খুঁজছে",
  getExamResultsSummary: "পরীক্ষার ফলাফল দেখছে",
  getClasses: "তালিকা দেখছে",
  getExamsAndSubjects: "তালিকা দেখছে",
  navigateToPage: "পেজে নিয়ে যাচ্ছে",
  proposeWriteAction: "কাজটি সাজিয়ে দিচ্ছে",
  getEarlyWarningRisks: "ঝুঁকি বিশ্লেষণ দেখছে",
  getFinancialAnomalies: "আর্থিক অসঙ্গতি যাচাই করছে",
  getPendingApprovals: "অপেক্ষমাণ অনুমোদন দেখছে",
  getExecutiveBiSummary: "নির্বাহী বিশ্লেষণ আনছে",
};

const COMPLETED_TOOL_STATES = new Set([
  "output-available",
  "output-error",
  "output-denied",
  "result",
]);

export function getToolStatusLabel(toolName?: string | null): string {
  if (!toolName || typeof toolName !== "string") {
    return GENERIC_TOOL_LABEL_BN;
  }
  const trimmed = toolName.trim();
  return TOOL_STATUS_LABELS_BN[trimmed] || GENERIC_TOOL_LABEL_BN;
}

interface ParsedToolPart {
  toolName: string;
  inFlight: boolean;
}

function parseToolPart(part: any): ParsedToolPart | null {
  if (!part || typeof part !== "object" || typeof part.type !== "string") {
    return null;
  }

  if (part.type === "tool-invocation") {
    const inv = part.toolInvocation;
    const toolName = typeof inv?.toolName === "string" ? inv.toolName : "";
    const state = typeof inv?.state === "string" ? inv.state : "";
    return {
      toolName,
      inFlight: !COMPLETED_TOOL_STATES.has(state),
    };
  }

  if (part.type === "dynamic-tool") {
    const toolName = typeof part.toolName === "string" ? part.toolName : "";
    const state = typeof part.state === "string" ? part.state : "";
    return {
      toolName,
      inFlight: !COMPLETED_TOOL_STATES.has(state),
    };
  }

  if (part.type.startsWith("tool-")) {
    const toolName = part.type.slice("tool-".length);
    const state = typeof part.state === "string" ? part.state : "";
    return {
      toolName,
      inFlight: !COMPLETED_TOOL_STATES.has(state),
    };
  }

  return null;
}

/**
 * Check whether the latest assistant parts currently contain visible streamed
 * answer text (after any tool call steps, so pre-tool filler text doesn't mask a tool).
 */
export function hasStreamingAnswerText(parts?: readonly any[] | null): boolean {
  if (!Array.isArray(parts) || parts.length === 0) return false;

  let lastToolIdx = -1;
  for (let i = 0; i < parts.length; i++) {
    const parsed = parseToolPart(parts[i]);
    if (parsed) {
      if (parsed.inFlight) return false;
      lastToolIdx = i;
    }
  }

  for (let i = lastToolIdx + 1; i < parts.length; i++) {
    const p = parts[i];
    if (p?.type === "text" && typeof p.text === "string" && p.text.trim().length > 0) {
      return true;
    }
  }
  return false;
}

const IDLE_RESULT: AssistantStatusResult = {
  visible: false,
  stage: "idle",
  label: "",
  stageKey: "idle",
  isSignalFree: false,
  showShimmer: false,
};

/**
 * Pure resolver mapping live chat stream state + latest assistant parts + elapsed time
 * into the visible staged status indicator.
 */
export function resolveAssistantStatus(
  input: AssistantStatusInput
): AssistantStatusResult {
  const { chatStatus, hasError = false, latestAssistantParts } = input;
  const elapsedMs = Math.max(0, Number.isFinite(input.elapsedMs) ? input.elapsedMs : 0);
  const respondingElapsedMs = Math.max(
    0,
    Number.isFinite(input.respondingElapsedMs ?? 0)
      ? (input.respondingElapsedMs ?? 0)
      : 0
  );

  // Clean exit: never render when finished, idle, or errored.
  if (hasError || (chatStatus !== "submitted" && chatStatus !== "streaming")) {
    return IDLE_RESULT;
  }

  const parts = Array.isArray(latestAssistantParts) ? latestAssistantParts : [];

  // 1. Working: find the latest in-flight tool call (supports sequential multi-step tools).
  let activeTool: ParsedToolPart | null = null;
  let lastCompletedToolIdx = -1;
  let hasReasoningSignal = false;

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const toolPart = parseToolPart(p);
    if (toolPart) {
      if (toolPart.inFlight) {
        activeTool = toolPart;
      } else {
        lastCompletedToolIdx = i;
      }
      continue;
    }
    if (
      p?.type === "reasoning" &&
      ((typeof p.text === "string" && p.text.trim().length > 0) ||
        p.state === "streaming")
    ) {
      hasReasoningSignal = true;
    }
  }

  if (activeTool) {
    const label = getToolStatusLabel(activeTool.toolName);
    return {
      visible: true,
      stage: "working",
      label,
      stageKey: `working:${activeTool.toolName || "generic"}`,
      toolName: activeTool.toolName || undefined,
      isSignalFree: false,
      showShimmer: true,
    };
  }

  // 2. Responding: answer text is streaming after any completed tool steps.
  let hasAnswerText = false;
  for (let i = lastCompletedToolIdx + 1; i < parts.length; i++) {
    const p = parts[i];
    if (p?.type === "text" && typeof p.text === "string" && p.text.trim().length > 0) {
      hasAnswerText = true;
      break;
    }
  }

  if (hasAnswerText) {
    if (respondingElapsedMs >= RESPONDING_HIDE_MS) {
      return {
        visible: false,
        stage: "responding",
        label: RESPONDING_LABEL_BN,
        stageKey: "responding:done",
        isSignalFree: false,
        showShimmer: false,
      };
    }
    return {
      visible: true,
      stage: "responding",
      label: RESPONDING_LABEL_BN,
      stageKey: "responding",
      isSignalFree: false,
      showShimmer: false,
      fadingOut: respondingElapsedMs >= RESPONDING_FADE_START_MS,
    };
  }

  // 2b. Tool(s) completed, synthesizing answer (real signal arrived — no silent rotation).
  if (lastCompletedToolIdx !== -1) {
    return {
      visible: true,
      stage: "working",
      label: POST_TOOL_SYNTHESIS_LABEL_BN,
      stageKey: "working:synthesis",
      isSignalFree: false,
      showShimmer: true,
    };
  }

  // 2c. Active model reasoning tokens streaming (real signal — no silent rotation).
  if (hasReasoningSignal) {
    return {
      visible: true,
      stage: "thinking",
      label: THINKING_ROTATION_LABELS[0],
      stageKey: "thinking:reasoning",
      isSignalFree: false,
      showShimmer: true,
    };
  }

  // 3. Thinking (signal-free wait): gently rotate every ~4s and add patience note after ~15s.
  const rotationIdx =
    Math.floor(elapsedMs / THINKING_ROTATION_INTERVAL_MS) %
    THINKING_ROTATION_LABELS.length;
  const label = THINKING_ROTATION_LABELS[rotationIdx];
  const patienceNote =
    elapsedMs >= PATIENCE_NOTE_THRESHOLD_MS ? PATIENCE_NOTE_BN : undefined;

  return {
    visible: true,
    stage: "thinking",
    label,
    stageKey: `thinking:${rotationIdx}`,
    isSignalFree: true,
    patienceNote,
    showShimmer: true,
  };
}
