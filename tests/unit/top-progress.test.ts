import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  TOP_PROGRESS_CAP_PCT,
  TOP_PROGRESS_FAST_PAGE_SETTLE_MS,
  TOP_PROGRESS_INITIAL_PCT,
  TOP_PROGRESS_SAFETY_TIMEOUT_MS,
  computeNextCreepWidth,
  shouldFinishTopProgress,
} from "@/lib/top-progress";

describe("FOLLOWUP65 — TopProgressBar Real-Content Sync State Machine", () => {
  it("1. asymptotic creep shrinks increments as it approaches 90% and never exceeds the cap", () => {
    let pct = TOP_PROGRESS_INITIAL_PCT;
    expect(pct).toBe(30);

    const firstStep = computeNextCreepWidth(pct) - pct;
    expect(firstStep).toBeGreaterThan(0);

    // Simulate 200 ticks (80s of creeping)
    let prevStep = firstStep;
    for (let i = 0; i < 200; i++) {
      const next = computeNextCreepWidth(pct);
      const step = next - pct;
      expect(next).toBeGreaterThanOrEqual(pct);
      expect(next).toBeLessThanOrEqual(TOP_PROGRESS_CAP_PCT);
      expect(step).toBeLessThanOrEqual(prevStep + 0.01);
      prevStep = step;
      pct = next;
    }

    expect(pct).toBe(TOP_PROGRESS_CAP_PCT);
    // Calling again at cap stays at cap (never reaches 100% on a timer)
    expect(computeNextCreepWidth(TOP_PROGRESS_CAP_PCT)).toBe(TOP_PROGRESS_CAP_PCT);
    expect(computeNextCreepWidth(95)).toBe(TOP_PROGRESS_CAP_PCT);
  });

  it("2. shouldFinishTopProgress stays false while skeleton is present (even after URL change & 30s elapsed)", () => {
    // URL changed, skeleton mounted, 30s elapsed (slow streaming page like Students list)
    const res = shouldFinishTopProgress({
      active: true,
      urlChanged: true,
      skeletonPresent: true,
      sawSkeletonAfterUrlChange: true,
      elapsedSinceStartMs: 30_000,
      elapsedSinceUrlChangeMs: 29_500,
    });
    expect(res).toEqual({ finish: false, reason: "none" });

    // Before URL change at 10s (old 2.5s fake timer is gone!)
    const beforeUrl = shouldFinishTopProgress({
      active: true,
      urlChanged: false,
      skeletonPresent: false,
      sawSkeletonAfterUrlChange: false,
      elapsedSinceStartMs: 10_000,
      elapsedSinceUrlChangeMs: 0,
    });
    expect(beforeUrl).toEqual({ finish: false, reason: "none" });
  });

  it("3. finishes immediately when skeleton unmounts after URL change, or after 400ms settle window on fast pages", () => {
    // Slow page: skeleton appeared, then unmounted -> immediate content_ready finish
    const afterSkeletonGone = shouldFinishTopProgress({
      active: true,
      urlChanged: true,
      skeletonPresent: false,
      sawSkeletonAfterUrlChange: true,
      elapsedSinceStartMs: 25_000,
      elapsedSinceUrlChangeMs: 24_800,
    });
    expect(afterSkeletonGone).toEqual({ finish: true, reason: "content_ready" });

    // Fast page: URL changed, no skeleton yet, within 400ms settle window -> wait
    const fastWaiting = shouldFinishTopProgress({
      active: true,
      urlChanged: true,
      skeletonPresent: false,
      sawSkeletonAfterUrlChange: false,
      elapsedSinceStartMs: 150,
      elapsedSinceUrlChangeMs: TOP_PROGRESS_FAST_PAGE_SETTLE_MS - 50,
    });
    expect(fastWaiting).toEqual({ finish: false, reason: "none" });

    // Fast page: URL changed, no skeleton after 400ms -> fast_page_settled
    const fastDone = shouldFinishTopProgress({
      active: true,
      urlChanged: true,
      skeletonPresent: false,
      sawSkeletonAfterUrlChange: false,
      elapsedSinceStartMs: 500,
      elapsedSinceUrlChangeMs: TOP_PROGRESS_FAST_PAGE_SETTLE_MS,
    });
    expect(fastDone).toEqual({ finish: true, reason: "fast_page_settled" });
  });

  it("4. supports manual toploader:finish and 60s last-resort safety timeout (only timer-based finish)", () => {
    // Manual finish event
    expect(
      shouldFinishTopProgress({
        active: true,
        urlChanged: false,
        skeletonPresent: true,
        sawSkeletonAfterUrlChange: false,
        elapsedSinceStartMs: 500,
        elapsedSinceUrlChangeMs: 0,
        manualFinish: true,
      }),
    ).toEqual({ finish: true, reason: "manual" });

    // 59.9s -> still active, not timed out
    expect(
      shouldFinishTopProgress({
        active: true,
        urlChanged: true,
        skeletonPresent: true,
        sawSkeletonAfterUrlChange: true,
        elapsedSinceStartMs: TOP_PROGRESS_SAFETY_TIMEOUT_MS - 100,
        elapsedSinceUrlChangeMs: 59_000,
      }),
    ).toEqual({ finish: false, reason: "none" });

    // 60s -> last-resort safety_timeout
    expect(
      shouldFinishTopProgress({
        active: true,
        urlChanged: true,
        skeletonPresent: true,
        sawSkeletonAfterUrlChange: true,
        elapsedSinceStartMs: TOP_PROGRESS_SAFETY_TIMEOUT_MS,
        elapsedSinceUrlChangeMs: 59_500,
      }),
    ).toEqual({ finish: true, reason: "safety_timeout" });

    // Inactive bar never finishes
    expect(
      shouldFinishTopProgress({
        active: false,
        urlChanged: true,
        skeletonPresent: false,
        sawSkeletonAfterUrlChange: true,
        elapsedSinceStartMs: 99_999,
        elapsedSinceUrlChangeMs: 99_999,
      }),
    ).toEqual({ finish: false, reason: "none" });
  });

  it("5. all route loading.tsx skeletons carry data-route-loading attribute", () => {
    const loadingFiles = [
      "app/loading.tsx",
      "app/dashboard/loading.tsx",
      "app/portal/loading.tsx",
      "app/teacher-portal/loading.tsx",
    ];
    for (const rel of loadingFiles) {
      const src = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
      expect(src).toContain("data-route-loading");
    }
  });
});
