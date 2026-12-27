"use client";

import { useEffect, useRef, useCallback, Suspense } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import {
  ROUTE_LOADING_SELECTOR,
  TOP_PROGRESS_FAST_PAGE_SETTLE_MS,
  TOP_PROGRESS_NOOP_SETTLE_MS,
  TOP_PROGRESS_SAFETY_TIMEOUT_MS,
  TOP_PROGRESS_SURGE_DURATION_MS,
  TOP_PROGRESS_TAIL_HOLD_PCT,
  computeTwoPhaseProgressWidth,
  shouldFinishTopProgress,
  shouldStartTopProgressForHref,
  shouldStartTopProgressForPopState,
} from "@/lib/top-progress";

function TopProgressBarContent() {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // DOM refs
  const containerRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);

  // Timers, animation frame & observer refs
  const fadeTimeoutsRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const glideRafRef = useRef<number | null>(null);
  const fastSettleTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noopSettleTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const safetyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const observerRef = useRef<MutationObserver | null>(null);

  // State machine refs
  const isActiveRef = useRef(false);
  const widthRef = useRef(0);
  const startedAtRef = useRef(0);
  const lastRafAtRef = useRef(0);
  const tailElapsedMsRef = useRef(0);
  const urlChangedRef = useRef(false);
  const urlChangedAtRef = useRef(0);
  const sawSkeletonAfterUrlChangeRef = useRef(false);

  // Route tracking refs (kept outside listener effect deps so URL changes never tear down timers)
  const prevPathnameRef = useRef(pathname);
  const prevSearchRef = useRef(searchParams?.toString() ?? "");

  /* ─── helpers ─── */
  const hasRouteLoadingElement = useCallback((): boolean => {
    if (typeof document === "undefined") return false;
    return document.querySelector(ROUTE_LOADING_SELECTOR) !== null;
  }, []);

  const clearFadeTimeouts = useCallback(() => {
    fadeTimeoutsRef.current.forEach(clearTimeout);
    fadeTimeoutsRef.current = [];
  }, []);

  const stopActiveTracking = useCallback(() => {
    if (glideRafRef.current !== null) {
      if (typeof cancelAnimationFrame !== "undefined") {
        cancelAnimationFrame(glideRafRef.current);
      }
      glideRafRef.current = null;
    }
    if (fastSettleTimeoutRef.current !== null) {
      clearTimeout(fastSettleTimeoutRef.current);
      fastSettleTimeoutRef.current = null;
    }
    if (noopSettleTimeoutRef.current !== null) {
      clearTimeout(noopSettleTimeoutRef.current);
      noopSettleTimeoutRef.current = null;
    }
    if (safetyTimeoutRef.current !== null) {
      clearTimeout(safetyTimeoutRef.current);
      safetyTimeoutRef.current = null;
    }
    if (observerRef.current) {
      observerRef.current.disconnect();
      observerRef.current = null;
    }
  }, []);

  const setBarWidth = useCallback((pct: number) => {
    widthRef.current = pct;
    if (barRef.current) barRef.current.style.width = `${pct}%`;
  }, []);

  /* ─── loader functions ─── */
  const finishLoader = useCallback(
    (reason?: string) => {
      if (!isActiveRef.current) return;
      if (reason === "safety_timeout") {
        console.warn(
          "[TopProgressBar] Safety timeout (60s) reached — forcing progress bar completion."
        );
      }

      isActiveRef.current = false;
      urlChangedRef.current = false;
      sawSkeletonAfterUrlChangeRef.current = false;
      stopActiveTracking();
      clearFadeTimeouts();

      if (barRef.current) {
        // Flush current rAF width before gliding smoothly over the final ~20% to 100%
        void barRef.current.offsetWidth;
        barRef.current.style.transition = "width 220ms cubic-bezier(0.22, 1, 0.36, 1)";
      }
      setBarWidth(100);

      // 220ms পরে fade-out শুরু
      const tFade = setTimeout(() => {
        if (containerRef.current) containerRef.current.style.opacity = "0";

        // 350ms fade শেষে hide করুন
        const tHide = setTimeout(() => {
          if (containerRef.current) {
            containerRef.current.style.display = "none";
            containerRef.current.style.opacity = "1";
          }
          if (barRef.current) {
            barRef.current.style.transition = "none";
          }
          setBarWidth(0);
        }, 350);
        fadeTimeoutsRef.current.push(tHide);
      }, 220);

      fadeTimeoutsRef.current.push(tFade);
    },
    [stopActiveTracking, clearFadeTimeouts, setBarWidth]
  );

  const evaluateFinish = useCallback(
    (opts?: { manualFinish?: boolean }) => {
      if (!isActiveRef.current) return;

      const skeletonPresent = hasRouteLoadingElement();
      if (urlChangedRef.current && skeletonPresent) {
        sawSkeletonAfterUrlChangeRef.current = true;
      }

      const now = Date.now();
      const decision = shouldFinishTopProgress({
        active: isActiveRef.current,
        urlChanged: urlChangedRef.current,
        skeletonPresent,
        sawSkeletonAfterUrlChange: sawSkeletonAfterUrlChangeRef.current,
        elapsedSinceStartMs: now - startedAtRef.current,
        elapsedSinceUrlChangeMs: urlChangedRef.current
          ? now - urlChangedAtRef.current
          : 0,
        manualFinish: opts?.manualFinish,
        noopSettleMs: TOP_PROGRESS_NOOP_SETTLE_MS,
      });

      if (decision.finish) {
        finishLoader(decision.reason);
      }
    },
    [hasRouteLoadingElement, finishLoader]
  );

  const startLoader = useCallback(() => {
    stopActiveTracking();
    clearFadeTimeouts();

    const now = Date.now();
    isActiveRef.current = true;
    startedAtRef.current = now;
    lastRafAtRef.current = now;
    tailElapsedMsRef.current = 0;
    urlChangedRef.current = false;
    urlChangedAtRef.current = 0;
    sawSkeletonAfterUrlChangeRef.current = false;

    // Bar দেখান
    if (containerRef.current) {
      containerRef.current.style.display = "block";
      containerRef.current.style.opacity = "1";
    }
    if (barRef.current) {
      barRef.current.style.transition = "none";
    }

    // Two-phase rAF motion: Phase 1 fast surge 0->75% (~700ms), Phase 2 dynamic tail ->95% hold only while skeleton is mounted
    setBarWidth(0);

    if (typeof requestAnimationFrame !== "undefined") {
      const tick = () => {
        if (!isActiveRef.current) {
          glideRafRef.current = null;
          return;
        }
        const frameNow = Date.now();
        const dt = Math.max(0, frameNow - lastRafAtRef.current);
        lastRafAtRef.current = frameNow;

        const elapsed = frameNow - startedAtRef.current;
        const skeletonPresent = hasRouteLoadingElement();

        if (elapsed >= TOP_PROGRESS_SURGE_DURATION_MS && skeletonPresent) {
          tailElapsedMsRef.current += dt;
        }

        const nextWidth = computeTwoPhaseProgressWidth({
          elapsedSinceStartMs: elapsed,
          skeletonPresent,
          tailElapsedMs: tailElapsedMsRef.current,
        });

        setBarWidth(Math.max(widthRef.current, nextWidth));

        if (widthRef.current < TOP_PROGRESS_TAIL_HOLD_PCT) {
          glideRafRef.current = requestAnimationFrame(tick);
        } else {
          glideRafRef.current = null;
        }
      };
      glideRafRef.current = requestAnimationFrame(tick);
    }

    // Observe document.body for [data-route-loading] mounting/unmounting
    if (typeof MutationObserver !== "undefined" && document.body) {
      const observer = new MutationObserver(() => {
        evaluateFinish();
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-route-loading"],
      });
      observerRef.current = observer;
    }

    // No-op settle insurance: evaluate at 1500ms even on static pages where MutationObserver never fires
    noopSettleTimeoutRef.current = setTimeout(() => {
      evaluateFinish();
    }, TOP_PROGRESS_NOOP_SETTLE_MS);

    // Last-resort 60s safety timeout so a bug can never trap the bar forever
    safetyTimeoutRef.current = setTimeout(() => {
      evaluateFinish();
    }, TOP_PROGRESS_SAFETY_TIMEOUT_MS);
  }, [stopActiveTracking, clearFadeTimeouts, setBarWidth, evaluateFinish]);

  /* ─── URL change → mark urlChanged and check real loading state ─── */
  useEffect(() => {
    const currentSearch = searchParams?.toString() ?? "";
    const urlChanged =
      pathname !== prevPathnameRef.current ||
      currentSearch !== prevSearchRef.current;

    prevPathnameRef.current = pathname;
    prevSearchRef.current = currentSearch;

    if (isActiveRef.current && urlChanged) {
      urlChangedRef.current = true;
      urlChangedAtRef.current = Date.now();

      if (noopSettleTimeoutRef.current !== null) {
        clearTimeout(noopSettleTimeoutRef.current);
        noopSettleTimeoutRef.current = null;
      }

      if (hasRouteLoadingElement()) {
        sawSkeletonAfterUrlChangeRef.current = true;
      }

      evaluateFinish();

      // If no skeleton appears within ~400ms (fast page that never streams a skeleton), finish then
      if (fastSettleTimeoutRef.current !== null) {
        clearTimeout(fastSettleTimeoutRef.current);
      }
      fastSettleTimeoutRef.current = setTimeout(() => {
        evaluateFinish();
      }, TOP_PROGRESS_FAST_PAGE_SETTLE_MS);
    } else if (!isActiveRef.current && urlChanged && hasRouteLoadingElement()) {
      // Programmatic navigation (e.g., router.push) mounted a [data-route-loading] skeleton:
      // attach progress bar immediately and finish as soon as the skeleton unmounts.
      startLoader();
      urlChangedRef.current = true;
      urlChangedAtRef.current = Date.now();
      sawSkeletonAfterUrlChangeRef.current = true;
      if (noopSettleTimeoutRef.current !== null) {
        clearTimeout(noopSettleTimeoutRef.current);
        noopSettleTimeoutRef.current = null;
      }
      evaluateFinish();
    }
  }, [pathname, searchParams, hasRouteLoadingElement, startLoader, evaluateFinish]);

  /* ─── click, popstate & custom event listeners ─── */
  useEffect(() => {
    const handleClick = (event: MouseEvent) => {
      // Ignore prevented clicks (e.g., unsaved-changes guard), right clicks, or modifier-key clicks
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }

      const target = event.target as HTMLElement | null;
      if (!target) return;

      const anchor = target.closest("a");
      if (!anchor) return;

      const href = anchor.getAttribute("href");
      const targetAttr = anchor.getAttribute("target");

      if (targetAttr === "_blank" || anchor.hasAttribute("download")) {
        return;
      }

      if (
        shouldStartTopProgressForHref(
          href,
          prevPathnameRef.current,
          prevSearchRef.current
        )
      ) {
        startLoader();
      }
    };

    const handlePopState = () => {
      if (
        shouldStartTopProgressForPopState(
          window.location.pathname,
          window.location.search,
          prevPathnameRef.current,
          prevSearchRef.current
        )
      ) {
        startLoader();
      }
    };

    // Supported manual start/finish signals
    const handleCustomStart = () => startLoader();
    const handleCustomFinish = () => evaluateFinish({ manualFinish: true });

    document.addEventListener("click", handleClick);
    window.addEventListener("popstate", handlePopState);
    window.addEventListener("toploader:start", handleCustomStart);
    window.addEventListener("toploader:finish", handleCustomFinish);

    return () => {
      document.removeEventListener("click", handleClick);
      window.removeEventListener("popstate", handlePopState);
      window.removeEventListener("toploader:start", handleCustomStart);
      window.removeEventListener("toploader:finish", handleCustomFinish);
      stopActiveTracking();
      clearFadeTimeouts();
    };
  }, [startLoader, evaluateFinish, stopActiveTracking, clearFadeTimeouts]);

  return (
    <div
      ref={containerRef}
      id="top-progress-bar-container"
      style={{
        display: "none",
        position: "fixed",
        top: 0,
        left: 0,
        width: "100vw",
        height: "3.5px",
        zIndex: 2147483647,
        pointerEvents: "none",
      }}
    >
      {/* Progress bar */}
      <div
        ref={barRef}
        style={{
          width: "0%",
          height: "100%",
          background:
            "linear-gradient(90deg, #10b981 0%, #06b6d4 30%, #3b82f6 70%, #ec4899 100%)",
          backgroundSize: "200% 100%",
          animation: "neonShimmer 1.5s linear infinite",
          boxShadow:
            "0 0 10px #06b6d4, 0 0 20px #3b82f6, 0 0 35px #06b6d4, 0 1px 3px rgba(0,0,0,0.3)",
          transition: "none",
          position: "relative",
        }}
      >
        {/* Glowing leading tip */}
        <div
          style={{
            position: "absolute",
            right: "-4px",
            top: "-3px",
            bottom: "-3px",
            width: "30px",
            background: "#ffffff",
            borderRadius: "50%",
            filter: "blur(2px)",
            boxShadow:
              "0 0 15px #ffffff, 0 0 25px #06b6d4, 0 0 45px #3b82f6",
          }}
        />
      </div>
    </div>
  );
}

export default function TopProgressBar() {
  return (
    <Suspense fallback={null}>
      <TopProgressBarContent />
    </Suspense>
  );
}
