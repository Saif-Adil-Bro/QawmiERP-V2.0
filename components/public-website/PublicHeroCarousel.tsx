"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import {
  ChevronLeft,
  ChevronRight,
  GraduationCap,
  HeartHandshake,
  ArrowRight,
} from "lucide-react";
import type {
  HeroCarouselEffect,
  PublicWebsiteHeroSlide,
  WebsiteThemePreset,
} from "@/lib/public-website";
import { SafePublicLogo } from "@/components/public-website/SafePublicImage";

export interface PublicHeroCarouselProps {
  slides: PublicWebsiteHeroSlide[];
  effect?: HeroCarouselEffect;
  autoplay?: boolean;
  intervalSec?: number;
  madrasaName: string;
  logoUrl?: string;
  theme: WebsiteThemePreset;
  admissionHref: string;
  donateHref: string;
  welcomeEyebrow?: string;
}

function SlideBackgroundImage({
  imageUrl,
  alt,
}: {
  imageUrl: string;
  alt: string;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <>
      <img
        src={imageUrl}
        alt={alt}
        onError={() => setFailed(true)}
        className="absolute inset-0 w-full h-full object-cover"
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-gradient-to-b from-slate-950/70 via-slate-950/55 to-slate-950/75"
      />
    </>
  );
}

function SlideCtaButton({
  label,
  href,
}: {
  label: string;
  href: string;
}) {
  const cls =
    "inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-white text-slate-900 hover:bg-slate-100 font-extrabold text-sm shadow-md transition";
  if (/^https?:\/\//i.test(href)) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={cls}>
        <span>{label}</span>
        <ArrowRight className="w-4 h-4" />
      </a>
    );
  }
  if (href.startsWith("#")) {
    return (
      <a href={href} className={cls}>
        <span>{label}</span>
        <ArrowRight className="w-4 h-4" />
      </a>
    );
  }
  return (
    <Link href={href} className={cls}>
      <span>{label}</span>
      <ArrowRight className="w-4 h-4" />
    </Link>
  );
}

export function PublicHeroCarousel({
  slides,
  effect = "fade",
  autoplay = true,
  intervalSec = 5,
  madrasaName,
  logoUrl,
  theme,
  admissionHref,
  donateHref,
  welcomeEyebrow,
}: PublicHeroCarouselProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  const count = slides.length;
  const safeIndex = count > 0 ? activeIndex % count : 0;

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setPrefersReducedMotion(mq.matches);
    sync();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", sync);
      return () => mq.removeEventListener("change", sync);
    }
    return undefined;
  }, []);

  const goPrev = useCallback(() => {
    if (count <= 1) return;
    setActiveIndex((prev) => (prev - 1 + count) % count);
  }, [count]);

  const goNext = useCallback(() => {
    if (count <= 1) return;
    setActiveIndex((prev) => (prev + 1) % count);
  }, [count]);

  useEffect(() => {
    if (!autoplay || count <= 1 || isPaused || prefersReducedMotion) return;
    const clampedMs = Math.max(2, Math.min(15, Math.round(intervalSec))) * 1000;
    const timer = window.setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % count);
    }, clampedMs);
    return () => window.clearInterval(timer);
  }, [autoplay, count, intervalSec, isPaused, prefersReducedMotion]);

  if (count === 0) return null;

  const renderSlideBody = (slide: PublicWebsiteHeroSlide, idx: number) => {
    const isCurrent = idx === safeIndex;
    const HeadingTag = isCurrent ? "h1" : "h2";

    return (
      <div
        className={`relative w-full min-h-[340px] sm:min-h-[420px] flex items-center justify-center overflow-hidden bg-gradient-to-br ${theme.heroBgClass} text-white`}
      >
        {slide.image_url && (
          <SlideBackgroundImage imageUrl={slide.image_url} alt={slide.title} />
        )}
        <div className="relative z-10 max-w-4xl mx-auto px-12 sm:px-16 py-16 sm:py-24 text-center space-y-5">
          <SafePublicLogo
            imageUrl={logoUrl}
            madrasaName={madrasaName}
            hideOnError
            className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl object-cover border-2 border-white/30 shadow-lg mx-auto bg-white"
          />
          {welcomeEyebrow && (
            <p className="text-xs sm:text-sm font-bold tracking-wide text-white/90 uppercase">
              {welcomeEyebrow}
            </p>
          )}
          <HeadingTag className="text-3xl sm:text-5xl font-black tracking-tight leading-tight drop-shadow-xs">
            {slide.title}
          </HeadingTag>
          {slide.subtitle && (
            <p className="text-base sm:text-lg text-white/90 max-w-2xl mx-auto font-medium leading-relaxed">
              {slide.subtitle}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            {slide.cta_label && slide.cta_href ? (
              <SlideCtaButton label={slide.cta_label} href={slide.cta_href} />
            ) : (
              <>
                <Link
                  href={admissionHref}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-white text-slate-900 hover:bg-slate-100 font-extrabold text-sm shadow-md transition"
                >
                  <GraduationCap className="w-4 h-4" />
                  <span>অনলাইন ভর্তি</span>
                </Link>
                <Link
                  href={donateHref}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-white/15 hover:bg-white/25 text-white border border-white/30 font-extrabold text-sm backdrop-blur transition"
                >
                  <HeartHandshake className="w-4 h-4" />
                  <span>দান করুন</span>
                </Link>
              </>
            )}
          </div>
        </div>
      </div>
    );
  };

  const transitionClass = prefersReducedMotion
    ? ""
    : "transition-all duration-700 ease-out";

  return (
    <section
      id="home"
      aria-roledescription="carousel"
      aria-label={`${madrasaName} হিরো স্লাইডার`}
      tabIndex={0}
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      onFocus={() => setIsPaused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsPaused(false);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          goPrev();
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          goNext();
        }
      }}
      className="relative overflow-hidden focus:outline-none"
    >
      {effect === "slide" ? (
        <div className="overflow-hidden">
          <div
            className={`flex ${prefersReducedMotion ? "" : "transition-transform duration-700 ease-out"}`}
            style={{ transform: `translateX(-${safeIndex * 100}%)` }}
          >
            {slides.map((slide, idx) => (
              <div
                key={`${slide.title}-${idx}`}
                className="w-full shrink-0"
                aria-hidden={idx !== safeIndex}
              >
                {renderSlideBody(slide, idx)}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="relative">
          {slides.map((slide, idx) => {
            const isActive = idx === safeIndex;
            return (
              <div
                key={`${slide.title}-${idx}`}
                aria-hidden={!isActive}
                className={`${
                  isActive
                    ? "relative opacity-100 z-10 pointer-events-auto"
                    : "absolute inset-0 opacity-0 z-0 pointer-events-none"
                } ${transitionClass}`}
              >
                {renderSlideBody(slide, idx)}
              </div>
            );
          })}
        </div>
      )}

      {count > 1 && (
        <>
          <button
            type="button"
            onClick={goPrev}
            aria-label="আগের স্লাইড"
            className="absolute left-3 sm:left-5 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-slate-950/45 hover:bg-slate-950/70 text-white border border-white/25 backdrop-blur flex items-center justify-center cursor-pointer transition"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={goNext}
            aria-label="পরের স্লাইড"
            className="absolute right-3 sm:right-5 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-slate-950/45 hover:bg-slate-950/70 text-white border border-white/25 backdrop-blur flex items-center justify-center cursor-pointer transition"
          >
            <ChevronRight className="w-5 h-5" />
          </button>

          <div
            role="tablist"
            aria-label="স্লাইড বাছাই"
            className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 bg-slate-950/35 backdrop-blur px-3 py-1.5 rounded-full"
          >
            {slides.map((slide, idx) => {
              const isActive = idx === safeIndex;
              return (
                <button
                  key={`dot-${idx}`}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-label={`স্লাইড ${idx + 1}: ${slide.title}`}
                  onClick={() => setActiveIndex(idx)}
                  className={`h-2.5 rounded-full transition-all cursor-pointer ${
                    isActive
                      ? "w-7 bg-white"
                      : "w-2.5 bg-white/50 hover:bg-white/80"
                  }`}
                />
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
