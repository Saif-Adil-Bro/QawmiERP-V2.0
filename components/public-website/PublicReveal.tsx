"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createOnceRevealController } from "@/lib/public-website-motion";

export interface PublicRevealProps {
  children: ReactNode;
  className?: string;
  /** Optional stagger delay in ms (capped by caller). */
  delayMs?: number;
  /** "scroll" reveals when entering viewport; "hero" fades in softly on initial load. */
  variant?: "scroll" | "hero";
}

/**
 * Progressive-enhancement scroll reveal wrapper:
 * - Server-rendered & initial paint has NO hidden class (100% visible without JS).
 * - Client-side effect hides only below-the-fold elements (or hero briefly) and
 *   transitions smoothly once when observed, then disconnects so it never re-hides.
 * - Automatically disabled under `prefers-reduced-motion: reduce`.
 */
export function PublicReveal({
  children,
  className = "",
  delayMs = 0,
  variant = "scroll",
}: PublicRevealProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  // "idle" = SSR/no-JS visible; "hidden" = JS armed below fold; "shown" = revealed
  const [phase, setPhase] = useState<"idle" | "hidden" | "shown">("idle");

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReduced) {
      setPhase("shown");
      return;
    }

    if (variant === "hero") {
      setPhase("hidden");
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          setPhase("shown");
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2) cancelAnimationFrame(raf2);
      };
    }

    if (typeof IntersectionObserver === "undefined") {
      setPhase("shown");
      return;
    }

    // If element is already visible in viewport on mount, don't hide it
    const rect = el.getBoundingClientRect();
    const viewportHeight =
      window.innerHeight || document.documentElement.clientHeight || 0;
    if (rect.top < viewportHeight * 0.96 && rect.bottom > 0) {
      setPhase("shown");
      return;
    }

    setPhase("hidden");

    const controller = createOnceRevealController(() => {
      setPhase("shown");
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
      { threshold: 0.08, rootMargin: "0px 0px -24px 0px" }
    );

    observer.observe(el);

    return () => {
      observer.disconnect();
    };
  }, [variant]);

  const motionClass =
    phase === "hidden"
      ? variant === "hero"
        ? "opacity-0 translate-y-2"
        : "opacity-0 translate-y-4"
      : phase === "shown"
        ? "opacity-100 translate-y-0 transition-[opacity,transform] duration-[600ms] ease-out motion-reduce:transition-none"
        : "";

  const style =
    phase === "shown" && delayMs > 0
      ? { transitionDelay: `${delayMs}ms` }
      : undefined;

  return (
    <div
      ref={ref}
      style={style}
      className={`${motionClass} ${className}`.trim()}
    >
      {children}
    </div>
  );
}
