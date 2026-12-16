"use client";

import { useState } from "react";

/**
 * Renders a gallery card with graceful broken-image resilience:
 * if the image fails to load, the entire card hides cleanly (`return null`)
 * rather than leaving a broken-image placeholder.
 */
export function SafePublicGalleryCard({
  imageUrl,
  caption,
}: {
  imageUrl: string;
  caption?: string;
}) {
  const [failed, setFailed] = useState(false);

  if (failed || !imageUrl) return null;

  return (
    <figure className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs hover:-translate-y-0.5 hover:shadow-md transition duration-200 flex flex-col">
      <div className="aspect-[4/3] bg-slate-100 overflow-hidden">
        <img
          src={imageUrl}
          alt={caption || "গ্যালারি ছবি"}
          loading="lazy"
          onError={() => setFailed(true)}
          className="w-full h-full object-cover"
        />
      </div>
      {caption && (
        <figcaption className="px-3.5 py-2.5 text-xs font-semibold text-slate-700">
          {caption}
        </figcaption>
      )}
    </figure>
  );
}

/**
 * Renders a public student avatar with graceful broken-image resilience:
 * shows the student's uploaded photo when available and valid, falling back
 * to a themed initials badge when absent or if the image fails to load.
 */
export function SafePublicStudentAvatar({
  imageUrl,
  name,
  swatchClass,
}: {
  imageUrl?: string | null;
  name: string;
  swatchClass: string;
}) {
  const [failed, setFailed] = useState(false);
  const initial = String(name || "শ").trim().charAt(0) || "শ";

  if (!imageUrl || failed) {
    return (
      <div
        aria-hidden="true"
        className={`w-11 h-11 rounded-xl flex items-center justify-center font-extrabold text-white shrink-0 ${swatchClass}`}
      >
        {initial}
      </div>
    );
  }

  return (
    <img
      src={imageUrl}
      alt={name}
      loading="lazy"
      onError={() => setFailed(true)}
      className="w-11 h-11 rounded-xl object-cover border border-slate-200 bg-slate-100 shrink-0"
    />
  );
}

export function isValidPublicImageUrl(raw?: string | null): boolean {
  const s = String(raw || "").trim();
  if (!s) return false;
  if (s.startsWith("/") && !s.startsWith("//")) return true;
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Renders a public madrasa logo with broken-image resilience:
 * - Rejects empty/malformed/non-http(s) URLs upfront.
 * - Falls back on `onError` to either a themed initials badge (`fallbackClassName`)
 *   or `null` (`hideOnError`), never leaving a broken-image icon in the header or hero.
 */
export function SafePublicLogo({
  imageUrl,
  madrasaName,
  className = "w-9 h-9 sm:w-10 sm:h-10 rounded-xl object-cover border border-slate-200 bg-white shrink-0",
  fallbackClassName,
  hideOnError = false,
}: {
  imageUrl?: string | null;
  madrasaName: string;
  className?: string;
  fallbackClassName?: string;
  hideOnError?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const validSrc = isValidPublicImageUrl(imageUrl) ? String(imageUrl).trim() : "";

  if (!validSrc || failed) {
    if (hideOnError) return null;
    const initial = String(madrasaName || "ম").trim().charAt(0) || "ম";
    return (
      <div
        aria-hidden="true"
        data-testid="public-logo-fallback"
        className={
          fallbackClassName ||
          "w-9 h-9 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center font-black text-white bg-emerald-700 shrink-0"
        }
      >
        {initial}
      </div>
    );
  }

  return (
    <img
      src={validSrc}
      alt={madrasaName}
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

