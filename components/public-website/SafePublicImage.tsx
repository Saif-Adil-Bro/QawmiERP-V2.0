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
