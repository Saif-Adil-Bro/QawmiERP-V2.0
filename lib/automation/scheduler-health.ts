import type { PersistedSchedulerHeartbeat } from "./in-app-scheduler";

export const SCHEDULER_STALE_THRESHOLD_MS = 30 * 60 * 1000; // 30 minutes

export interface SchedulerDeadManStatus {
  isAlert: boolean;
  isStale: boolean;
  isMissing: boolean;
  hasError: boolean;
  staleMinutes: number | null;
  severity: "ok" | "stale" | "missing" | "error";
  lastTickAt: string | null;
  lastSuccessAt: string | null;
  lastTriggerSource: "in-app" | "cron" | "manual" | null;
  lastError: string | null;
  titleBn: string;
  messageBn: string;
}

/**
 * Dead-man evaluator for persisted scheduler heartbeats.
 * Flags a loud alert whenever the persisted heartbeat is missing or stale
 * by more than 30 minutes (or records a failure on the latest tick).
 */
export function evaluateSchedulerHeartbeatHealth(
  heartbeat: PersistedSchedulerHeartbeat | null | undefined,
  nowMs: number = Date.now(),
  thresholdMs: number = SCHEDULER_STALE_THRESHOLD_MS
): SchedulerDeadManStatus {
  if (!heartbeat || !heartbeat.lastTickAt) {
    return {
      isAlert: true,
      isStale: false,
      isMissing: true,
      hasError: false,
      staleMinutes: null,
      severity: "missing",
      lastTickAt: null,
      lastSuccessAt: heartbeat?.lastSuccessAt || null,
      lastTriggerSource: heartbeat?.lastTriggerSource || null,
      lastError: heartbeat?.lastError || null,
      titleBn: "সতর্কতা: শিডিউলার হার্টবিট পাওয়া যাচ্ছে না",
      messageBn:
        "অটোমেশন ডিসপ্যাচার চলার কোনো সংরক্ষিত প্রমাণ নেই। নির্ধারিত জব (মাসিক ফি, কিউ প্রসেসিং, অ্যালার্ট) নাও চলতে পারে — অটোমেশন পেজে গিয়ে শিডিউলার ও বাহ্যিক cron ট্রিগার যাচাই করুন।",
    };
  }

  const parsedTick = Date.parse(heartbeat.lastTickAt);
  if (Number.isNaN(parsedTick)) {
    return {
      isAlert: true,
      isStale: true,
      isMissing: false,
      hasError: Boolean(heartbeat.lastError),
      staleMinutes: null,
      severity: "stale",
      lastTickAt: heartbeat.lastTickAt,
      lastSuccessAt: heartbeat.lastSuccessAt || null,
      lastTriggerSource: heartbeat.lastTriggerSource || null,
      lastError: heartbeat.lastError || null,
      titleBn: "সতর্কতা: শিডিউলার হার্টবিট তারিখ অবৈধ",
      messageBn: "শিডিউলার হার্টবিটের সময় পড়া যায়নি। অটোমেশন পেজে গিয়ে ডিসপ্যাচার যাচাই করুন।",
    };
  }

  const elapsedMs = Math.max(0, nowMs - parsedTick);
  const staleMinutes = Math.floor(elapsedMs / 60_000);
  const isStale = elapsedMs > thresholdMs;
  const hasError = Boolean(heartbeat.lastError);

  if (isStale) {
    return {
      isAlert: true,
      isStale: true,
      isMissing: false,
      hasError,
      staleMinutes,
      severity: "stale",
      lastTickAt: heartbeat.lastTickAt,
      lastSuccessAt: heartbeat.lastSuccessAt || null,
      lastTriggerSource: heartbeat.lastTriggerSource || null,
      lastError: heartbeat.lastError || null,
      titleBn: `সতর্কতা: শিডিউলার ${staleMinutes} মিনিট ধরে বন্ধ রয়েছে`,
      messageBn:
        "৩০ মিনিটের বেশি সময় ধরে কোনো নতুন হার্টবিট আসেনি। সার্ভার প্রসেস স্লিপ/রিস্টার্ট বা cron ট্রিগার বন্ধ থাকতে পারে — অবিলম্বে অটোমেশন পেজ ও হোস্ট লগ যাচাই করুন।",
    };
  }

  if (hasError) {
    return {
      isAlert: true,
      isStale: false,
      isMissing: false,
      hasError: true,
      staleMinutes,
      severity: "error",
      lastTickAt: heartbeat.lastTickAt,
      lastSuccessAt: heartbeat.lastSuccessAt || null,
      lastTriggerSource: heartbeat.lastTriggerSource || null,
      lastError: heartbeat.lastError || null,
      titleBn: "সতর্কতা: শেষ শিডিউলার রানে ত্রুটি হয়েছে",
      messageBn: heartbeat.lastError || "এক বা একাধিক শিডিউলড জব ব্যর্থ হয়েছে।",
    };
  }

  return {
    isAlert: false,
    isStale: false,
    isMissing: false,
    hasError: false,
    staleMinutes,
    severity: "ok",
    lastTickAt: heartbeat.lastTickAt,
    lastSuccessAt: heartbeat.lastSuccessAt || null,
    lastTriggerSource: heartbeat.lastTriggerSource || null,
    lastError: null,
    titleBn: "শিডিউলার সচল রয়েছে",
    messageBn: "ডিসপ্যাচার নিয়মিত হার্টবিট পাঠাচ্ছে।",
  };
}
