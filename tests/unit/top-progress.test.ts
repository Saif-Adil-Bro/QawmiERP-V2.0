import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  TOP_PROGRESS_CAP_PCT,
  TOP_PROGRESS_FAST_PAGE_SETTLE_MS,
  TOP_PROGRESS_INITIAL_PCT,
  TOP_PROGRESS_NOOP_SETTLE_MS,
  TOP_PROGRESS_SAFETY_TIMEOUT_MS,
  TOP_PROGRESS_SURGE_DURATION_MS,
  TOP_PROGRESS_SURGE_TARGET_PCT,
  TOP_PROGRESS_TAIL_HOLD_PCT,
  computeNextCreepWidth,
  computeTwoPhaseProgressWidth,
  shouldFinishTopProgress,
  shouldStartTopProgressForHref,
  shouldStartTopProgressForPopState,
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

describe("FOLLOWUP68 — No-op navigation guards, no-op settle & smooth glide motion", () => {
  it("1. href classifier ignores hash-only, identical, and non-internal URLs; starts on pathname or search change", () => {
    // Hash-only on current public website route -> no start
    expect(shouldStartTopProgressForHref("/s/demo#gallery", "/s/demo", "")).toBe(false);
    expect(shouldStartTopProgressForHref("/s/demo#contact", "/s/demo", "")).toBe(false);
    expect(shouldStartTopProgressForHref("/s/demo?tab=about#gallery", "/s/demo", "tab=about")).toBe(false);
    expect(shouldStartTopProgressForHref("/#features", "/", "")).toBe(false);

    // Identical URL (with or without leading '?') -> no start
    expect(shouldStartTopProgressForHref("/dashboard/students", "/dashboard/students", "")).toBe(false);
    expect(
      shouldStartTopProgressForHref("/dashboard/students?fee=WAIVED", "/dashboard/students", "fee=WAIVED")
    ).toBe(false);
    expect(
      shouldStartTopProgressForHref("/dashboard/students?fee=WAIVED", "/dashboard/students", "?fee=WAIVED")
    ).toBe(false);

    // Non-internal / non-"/" / protocol-relative -> no start
    expect(shouldStartTopProgressForHref("#gallery", "/s/demo", "")).toBe(false);
    expect(shouldStartTopProgressForHref("https://example.com/s/demo", "/s/demo", "")).toBe(false);
    expect(shouldStartTopProgressForHref("//example.com/s/demo", "/s/demo", "")).toBe(false);
    expect(shouldStartTopProgressForHref("mailto:info@example.com", "/s/demo", "")).toBe(false);
    expect(shouldStartTopProgressForHref("", "/s/demo", "")).toBe(false);
    expect(shouldStartTopProgressForHref(null, "/s/demo", "")).toBe(false);

    // Different pathname -> start (even with hash attached)
    expect(shouldStartTopProgressForHref("/dashboard/students", "/dashboard", "")).toBe(true);
    expect(shouldStartTopProgressForHref("/s/demo/admissions#form", "/s/demo", "")).toBe(true);
    expect(shouldStartTopProgressForHref("/#top", "/s/demo", "")).toBe(true);

    // Same pathname + different search -> start
    expect(shouldStartTopProgressForHref("/dashboard/students?page=2", "/dashboard/students", "")).toBe(true);
    expect(
      shouldStartTopProgressForHref("/dashboard/students?page=2#top", "/dashboard/students", "page=1")
    ).toBe(true);
  });

  it("2. popstate guard starts only when pathname or search actually differs", () => {
    // Stepping back/forward across hash-only entries -> no start
    expect(shouldStartTopProgressForPopState("/s/demo", "", "/s/demo", "")).toBe(false);
    expect(shouldStartTopProgressForPopState("/s/demo", "?tab=1", "/s/demo", "tab=1")).toBe(false);

    // Real pathname or search change on browser back/forward -> start
    expect(shouldStartTopProgressForPopState("/dashboard", "", "/dashboard/students", "")).toBe(true);
    expect(shouldStartTopProgressForPopState("/dashboard/students", "?page=1", "/dashboard/students", "page=2")).toBe(true);
  });

  it("3. no-op settle fires only with no urlChanged + no skeleton + elapsed >= 1500ms, and is blocked while skeleton is present", () => {
    expect(TOP_PROGRESS_NOOP_SETTLE_MS).toBe(1500);

    // Below threshold -> stay active
    expect(
      shouldFinishTopProgress({
        active: true,
        urlChanged: false,
        skeletonPresent: false,
        sawSkeletonAfterUrlChange: false,
        elapsedSinceStartMs: TOP_PROGRESS_NOOP_SETTLE_MS - 1,
        elapsedSinceUrlChangeMs: 0,
        noopSettleMs: TOP_PROGRESS_NOOP_SETTLE_MS,
      })
    ).toEqual({ finish: false, reason: "none" });

    // At/above threshold with no urlChanged & no skeleton -> noop_settled
    expect(
      shouldFinishTopProgress({
        active: true,
        urlChanged: false,
        skeletonPresent: false,
        sawSkeletonAfterUrlChange: false,
        elapsedSinceStartMs: TOP_PROGRESS_NOOP_SETTLE_MS,
        elapsedSinceUrlChangeMs: 0,
        noopSettleMs: TOP_PROGRESS_NOOP_SETTLE_MS,
      })
    ).toEqual({ finish: true, reason: "noop_settled" });

    // Blocked while a [data-route-loading] skeleton is present (real load in progress)
    expect(
      shouldFinishTopProgress({
        active: true,
        urlChanged: false,
        skeletonPresent: true,
        sawSkeletonAfterUrlChange: false,
        elapsedSinceStartMs: 10_000,
        elapsedSinceUrlChangeMs: 0,
        noopSettleMs: TOP_PROGRESS_NOOP_SETTLE_MS,
      })
    ).toEqual({ finish: false, reason: "none" });

    // Once URL changes, follows existing content_ready / fast_page_settled rules (not noop_settled)
    expect(
      shouldFinishTopProgress({
        active: true,
        urlChanged: true,
        skeletonPresent: false,
        sawSkeletonAfterUrlChange: false,
        elapsedSinceStartMs: 2_000,
        elapsedSinceUrlChangeMs: 100,
        noopSettleMs: TOP_PROGRESS_NOOP_SETTLE_MS,
      })
    ).toEqual({ finish: false, reason: "none" });
  });

  it("4. Phase 1 fast surge glides smoothly 0 -> 75% by ~700ms and never overshoots", () => {
    expect(TOP_PROGRESS_SURGE_TARGET_PCT).toBe(75);
    expect(TOP_PROGRESS_SURGE_DURATION_MS).toBe(700);
    expect(
      computeTwoPhaseProgressWidth({ elapsedSinceStartMs: 0, skeletonPresent: false })
    ).toBe(0);
    expect(
      computeTwoPhaseProgressWidth({ elapsedSinceStartMs: -50, skeletonPresent: false })
    ).toBe(0);

    // Sample across the 700ms surge: monotonic ease-out, never exceeds 75%
    let prev = 0;
    let prevDelta = Number.POSITIVE_INFINITY;
    for (let ms = 50; ms <= TOP_PROGRESS_SURGE_DURATION_MS; ms += 50) {
      const next = computeTwoPhaseProgressWidth({
        elapsedSinceStartMs: ms,
        skeletonPresent: false,
      });
      const delta = next - prev;
      expect(next).toBeGreaterThanOrEqual(prev);
      expect(next).toBeLessThanOrEqual(TOP_PROGRESS_SURGE_TARGET_PCT);
      expect(delta).toBeLessThanOrEqual(prevDelta + 0.05);
      prevDelta = delta;
      prev = next;
    }

    // Reaches 75% cleanly at the surge duration and holds at 75% when no skeleton is present
    expect(prev).toBe(TOP_PROGRESS_SURGE_TARGET_PCT);
    expect(
      computeTwoPhaseProgressWidth({ elapsedSinceStartMs: 5_000, skeletonPresent: false })
    ).toBe(TOP_PROGRESS_SURGE_TARGET_PCT);
  });

  it("5. Phase 2 dynamic tail creeps slowly toward <=95% hold only while a skeleton is present and never reaches 100% on its own", () => {
    expect(TOP_PROGRESS_TAIL_HOLD_PCT).toBe(95);

    // At surge completion (700ms), handoff to tail is continuous at 75%
    expect(
      computeTwoPhaseProgressWidth({
        elapsedSinceStartMs: TOP_PROGRESS_SURGE_DURATION_MS,
        skeletonPresent: true,
        tailElapsedMs: 0,
      })
    ).toBe(TOP_PROGRESS_SURGE_TARGET_PCT);

    // While skeleton is present, advances slowly past 75% toward 95% hold
    const after1s = computeTwoPhaseProgressWidth({
      elapsedSinceStartMs: TOP_PROGRESS_SURGE_DURATION_MS + 1_000,
      skeletonPresent: true,
      tailElapsedMs: 1_000,
    });
    const after5s = computeTwoPhaseProgressWidth({
      elapsedSinceStartMs: TOP_PROGRESS_SURGE_DURATION_MS + 5_000,
      skeletonPresent: true,
      tailElapsedMs: 5_000,
    });
    const after120s = computeTwoPhaseProgressWidth({
      elapsedSinceStartMs: TOP_PROGRESS_SURGE_DURATION_MS + 120_000,
      skeletonPresent: true,
      tailElapsedMs: 120_000,
    });

    expect(after1s).toBeGreaterThan(TOP_PROGRESS_SURGE_TARGET_PCT);
    expect(after5s).toBeGreaterThan(after1s);
    expect(after120s).toBeGreaterThanOrEqual(after5s);
    expect(after120s).toBeLessThanOrEqual(TOP_PROGRESS_TAIL_HOLD_PCT);
    expect(after120s).toBeLessThan(100);

    // Completion to 100% still requires an explicit finish condition (never reached by motion alone)
    expect(
      shouldFinishTopProgress({
        active: true,
        urlChanged: true,
        skeletonPresent: true,
        sawSkeletonAfterUrlChange: true,
        elapsedSinceStartMs: 25_000,
        elapsedSinceUrlChangeMs: 24_500,
        noopSettleMs: TOP_PROGRESS_NOOP_SETTLE_MS,
      })
    ).toEqual({ finish: false, reason: "none" });
    expect(
      shouldFinishTopProgress({
        active: true,
        urlChanged: true,
        skeletonPresent: false,
        sawSkeletonAfterUrlChange: true,
        elapsedSinceStartMs: 25_000,
        elapsedSinceUrlChangeMs: 24_500,
        noopSettleMs: TOP_PROGRESS_NOOP_SETTLE_MS,
      })
    ).toEqual({ finish: true, reason: "content_ready" });
  });

  it("6. TopProgressBar wires two-phase rAF motion, unified href/popstate guards, and noop settle timer", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "components/TopProgressBar.tsx"),
      "utf8"
    );
    expect(src).toContain("shouldStartTopProgressForHref");
    expect(src).toContain("shouldStartTopProgressForPopState");
    expect(src).toContain("computeTwoPhaseProgressWidth");
    expect(src).toContain("requestAnimationFrame");
    expect(src).toContain("TOP_PROGRESS_NOOP_SETTLE_MS");
    expect(src).not.toContain("setInterval(");
  });

  it("7. Facebook-style skeleton shimmer CSS and all four route loading.tsx skeletons use shimmer with reduced-motion support", () => {
    const css = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");
    expect(css).toContain("@keyframes skeletonShimmer");
    expect(css).toContain(".skeleton-shimmer");
    expect(css).toContain("prefers-reduced-motion: reduce");

    const loadingFiles = [
      "app/loading.tsx",
      "app/dashboard/loading.tsx",
      "app/portal/loading.tsx",
      "app/teacher-portal/loading.tsx",
    ];
    for (const rel of loadingFiles) {
      const src = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
      expect(src).toContain("data-route-loading");
      expect(src).toContain("skeleton-shimmer");
      expect(src).not.toContain("animate-pulse");
    }
  });
});

