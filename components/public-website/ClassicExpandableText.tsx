"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

/**
 * Plain-text expandable paragraph for Classic layout "সম্পর্কে" and "পরিচালকদের বাণী".
 * Renders strictly as React text nodes (never HTML) so any raw HTML is escaped as literal text.
 */
export function ClassicExpandableText({
  text,
  maxChars = 240,
  expandLabel = "আরো পড়ুন",
  collapseLabel = "সংক্ষিপ্ত করুন",
  accentTextClass = "text-emerald-700",
}: {
  text: string;
  maxChars?: number;
  expandLabel?: string;
  collapseLabel?: string;
  accentTextClass?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const cleaned = String(text || "").trim();
  const codePoints = Array.from(cleaned);
  const isLong = codePoints.length > maxChars;

  const displayText =
    expanded || !isLong
      ? cleaned
      : `${codePoints.slice(0, maxChars).join("").trimEnd()}…`;

  return (
    <div className="space-y-2.5">
      <p className="text-sm sm:text-[15px] text-slate-700 leading-relaxed whitespace-pre-line break-words">
        {displayText}
      </p>
      {isLong && (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className={`inline-flex items-center gap-1 text-xs font-bold hover:underline focus:outline-none ${accentTextClass}`}
        >
          <span>{expanded ? collapseLabel : expandLabel}</span>
          {expanded ? (
            <ChevronUp className="w-3.5 h-3.5" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" />
          )}
        </button>
      )}
    </div>
  );
}

/**
 * Safe photo or Bengali/Latin initials avatar for Leader Messages (মুহতামিমের বাণী).
 */
export function ClassicLeaderAvatar({
  name,
  photoUrl,
  swatchClass,
}: {
  name: string;
  photoUrl?: string;
  swatchClass: string;
}) {
  const [failed, setFailed] = useState(false);
  const words = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const initials =
    words.length >= 2
      ? `${Array.from(words[0])[0] || ""}${Array.from(words[words.length - 1])[0] || ""}`
      : Array.from(words[0] || "ম")[0] || "ম";

  if (photoUrl && !failed) {
    return (
      <img
        src={photoUrl}
        alt={name}
        onError={() => setFailed(true)}
        className="w-20 h-20 sm:w-24 sm:h-24 rounded-xl object-cover border border-slate-200 shrink-0 bg-slate-100"
      />
    );
  }

  return (
    <div
      data-leader-initials-avatar="true"
      aria-label={name}
      className={`w-20 h-20 sm:w-24 sm:h-24 rounded-xl flex items-center justify-center font-extrabold text-xl sm:text-2xl text-white shrink-0 border border-slate-200 ${swatchClass}`}
    >
      {initials}
    </div>
  );
}
