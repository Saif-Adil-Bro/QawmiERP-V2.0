"use client";

import React from "react";
import { encodeCode128B } from "@/lib/library/barcode-svg";

interface BarcodeSvgProps {
  value: string;
  height?: number;
  showText?: boolean;
  className?: string;
}

export default function BarcodeSvg({
  value,
  height = 36,
  showText = true,
  className = "",
}: BarcodeSvgProps) {
  const encoded = encodeCode128B(value);
  if (!encoded.text || encoded.totalModules === 0) {
    return null;
  }

  return (
    <div className={`inline-flex flex-col items-center ${className}`}>
      <svg
        viewBox={`0 0 ${encoded.totalModules} ${height}`}
        className="w-full max-w-[180px] h-auto"
        role="img"
        aria-label={`Barcode ${encoded.text}`}
        preserveAspectRatio="none"
      >
        <rect x="0" y="0" width={encoded.totalModules} height={height} fill="#ffffff" />
        {encoded.bars.map((bar, idx) => (
          <rect
            key={idx}
            x={bar.x}
            y={0}
            width={bar.width}
            height={height}
            fill="#0f172a"
          />
        ))}
      </svg>
      {showText && (
        <span className="font-mono text-[11px] font-bold tracking-widest text-slate-800 mt-0.5">
          {encoded.text}
        </span>
      )}
    </div>
  );
}
