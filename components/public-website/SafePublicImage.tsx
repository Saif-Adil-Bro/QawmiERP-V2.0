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
    <figure className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs flex flex-col">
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
