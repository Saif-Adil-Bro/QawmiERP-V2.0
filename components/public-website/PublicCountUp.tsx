"use client";

import { useEffect, useRef, useState } from "react";
import {
  computeCountUpValue,
  createOnceRevealController,
  formatBanglaCountStep,
} from "@/lib/public-website-motion";

/**
 * Animates a number from 0 to `target` over `durationMs` (ease-out) once `active`
 * becomes true. Initial render always returns the exact `target` (SEO & no-JS safe)
 * formatted in Bengali numerals. Skips animation under `prefers-reduced-motion`.
 */
export function useCountUp(
  target: number,
  options?: { durationMs?: number; active?: boolean }
): string {
  const safeTarget = Number.isFinite(target) && target > 0 ? Math.floor(target) : 0;
  const durationMs = options?.durationMs ?? 1200;
  const active = Boolean(options?.active);

  const [displayValue, setDisplayValue] = useState<number>(safeTarget);
  const hasAnimatedRef = useRef(false);

  useEffect(() => {
    if (!active || hasAnimatedRef.current || safeTarget <= 0) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReduced || typeof requestAnimationFrame === "undefined") {
      hasAnimatedRef.current = true;
      setDisplayValue(safeTarget);
      return;
    }

    hasAnimatedRef.current = true;
    setDisplayValue(0);

    let rafId = 0;
    const startTime = performance.now();

    const step = (now: number) => {
      const elapsed = now - startTime;
      const progress = durationMs > 0 ? elapsed / durationMs : 1;
      const nextVal = computeCountUpValue(safeTarget, progress);
      setDisplayValue(nextVal);
      if (progress < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        setDisplayValue(safeTarget);
      }
    };

    rafId = requestAnimationFrame(step);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [active, durationMs, safeTarget]);

  return formatBanglaCountStep(displayValue);
}

/**
 * Renders a Bengali-numeral stat value that shows the exact final value on SSR /
 * first paint, and counts up once from ০ to `value` when scrolled into view.
 * Static suffixes (e.g. "+", " টি", " জন") stay untouched beside the number.
 */
export function PublicCountUp({
  value,
  suffix = "",
  durationMs = 1200,
}: {
  value: number;
  suffix?: string;
  durationMs?: number;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    if (typeof IntersectionObserver === "undefined") {
      return;
    }

    const controller = createOnceRevealController(() => {
      setInView(true);
    });

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (controller.trigger(entry.isIntersecting)) {
            observer.unobserve(el);
            observer.disconnect();
            break;
          }
        }
      },
      { threshold: 0.2 }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const formatted = useCountUp(value, { durationMs, active: inView });

  return (
    <span ref={ref}>
      {formatted}
      {suffix}
    </span>
  );
}
