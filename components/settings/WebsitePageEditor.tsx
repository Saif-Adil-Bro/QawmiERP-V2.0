"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Bold,
  Italic,
  Underline,
  Heading2,
  Heading3,
  Pilcrow,
  AlignLeft,
  AlignCenter,
  AlignRight,
  List,
  ListOrdered,
  Quote,
  Link2,
  RemoveFormatting,
  Code2,
  Eye,
  FileText,
  Palette,
  Highlighter,
} from "lucide-react";
import type { PublicPageContentFormat } from "@/lib/public-website";
import {
  plainTextToSafeHtml,
  sanitizeAndScopeCss,
  sanitizePublicLinkHref,
  splitStyleBlocksFromHtml,
} from "@/lib/public-website-sanitizer";

interface WebsitePageEditorProps {
  value: string;
  format: PublicPageContentFormat;
  onChange: (nextValue: string) => void;
  onFormatChange: (nextFormat: PublicPageContentFormat) => void;
}

type EditorTab = "visual" | "code" | "text";

const EDITOR_PREVIEW_SCOPE = "qawmi-cms-editor-preview";

const EDITOR_PREVIEW_BASE_CSS = `
.${EDITOR_PREVIEW_SCOPE} { color: #334155; font-size: 0.875rem; line-height: 1.7; word-break: break-word; }
.${EDITOR_PREVIEW_SCOPE} h2 { font-size: 1.3rem; font-weight: 800; color: #0f172a; margin: 0.9rem 0 0.45rem; }
.${EDITOR_PREVIEW_SCOPE} h3 { font-size: 1.08rem; font-weight: 700; color: #0f172a; margin: 0.75rem 0 0.4rem; }
.${EDITOR_PREVIEW_SCOPE} p { margin: 0.5rem 0; }
.${EDITOR_PREVIEW_SCOPE} ul { list-style-type: disc; padding-left: 1.4rem; margin: 0.5rem 0; }
.${EDITOR_PREVIEW_SCOPE} ol { list-style-type: decimal; padding-left: 1.4rem; margin: 0.5rem 0; }
.${EDITOR_PREVIEW_SCOPE} blockquote { border-left: 3px solid #94a3b8; padding: 0.35rem 0.75rem; margin: 0.6rem 0; color: #475569; background: #f8fafc; }
.${EDITOR_PREVIEW_SCOPE} a { color: #047857; text-decoration: underline; }
.${EDITOR_PREVIEW_SCOPE} table { width: 100%; border-collapse: collapse; margin: 0.6rem 0; }
.${EDITOR_PREVIEW_SCOPE} th, .${EDITOR_PREVIEW_SCOPE} td { border: 1px solid #cbd5e1; padding: 0.35rem 0.55rem; }
`.trim();

function combineStyleAndBody(styleBlocks: string, bodyHtml: string): string {
  const s = styleBlocks.trim();
  const b = bodyHtml.trim();
  if (s && b) return `${s}\n${b}`;
  return s || b;
}

export function clampColorChannel(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function hsvToRgb(
  h: number,
  s: number,
  v: number
): { r: number; g: number; b: number } {
  const hh = ((Number.isFinite(h) ? h : 0) % 360 + 360) % 360;
  const ss = clampColorChannel(s, 0, 100) / 100;
  const vv = clampColorChannel(v, 0, 100) / 100;
  const c = vv * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = vv - c;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hh < 60) [r1, g1, b1] = [c, x, 0];
  else if (hh < 120) [r1, g1, b1] = [x, c, 0];
  else if (hh < 180) [r1, g1, b1] = [0, c, x];
  else if (hh < 240) [r1, g1, b1] = [0, x, c];
  else if (hh < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255),
  };
}

export function rgbToHsv(
  r: number,
  g: number,
  b: number
): { h: number; s: number; v: number } {
  const rn = clampColorChannel(r, 0, 255) / 255;
  const gn = clampColorChannel(g, 0, 255) / 255;
  const bn = clampColorChannel(b, 0, 255) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
  }
  if (h < 0) h += 360;
  const s = max === 0 ? 0 : (d / max) * 100;
  const v = max * 100;
  return { h, s, v };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) =>
    Math.round(clampColorChannel(n, 0, 255))
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const clean = String(hex || "")
    .trim()
    .replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return {
      r: parseInt(clean[0] + clean[0], 16),
      g: parseInt(clean[1] + clean[1], 16),
      b: parseInt(clean[2] + clean[2], 16),
    };
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16),
    };
  }
  return null;
}

const TEXT_COLOR_PRESETS = [
  "#0f172a",
  "#334155",
  "#64748b",
  "#047857",
  "#059669",
  "#0284c7",
  "#1d4ed8",
  "#7c3aed",
  "#b91c1c",
  "#e11d48",
  "#d97706",
  "#ffffff",
] as const;

const HIGHLIGHT_COLOR_PRESETS = [
  "#fef08a",
  "#fde68a",
  "#fed7aa",
  "#fecdd3",
  "#bbf7d0",
  "#a7f3d0",
  "#bae6fd",
  "#ddd6fe",
  "#e2e8f0",
  "#ffffff",
] as const;

interface VisualColorPickerPopoverProps {
  label: string;
  color: string;
  presets: readonly string[];
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  onApply: (hex: string) => void;
  onClose: () => void;
}

function VisualColorPickerPopover({
  label,
  color,
  presets,
  triggerRef,
  onApply,
  onClose,
}: VisualColorPickerPopoverProps) {
  const initialRgb = hexToRgb(color) ?? { r: 15, g: 23, b: 42 };
  const initialHex = rgbToHex(initialRgb.r, initialRgb.g, initialRgb.b);
  const [hsv, setHsv] = useState(() =>
    rgbToHsv(initialRgb.r, initialRgb.g, initialRgb.b)
  );
  const [rgbDraft, setRgbDraft] = useState({
    r: String(initialRgb.r),
    g: String(initialRgb.g),
    b: String(initialRgb.b),
  });
  const [hexDraft, setHexDraft] = useState(initialHex);

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const svRef = useRef<HTMLDivElement | null>(null);
  const hueRef = useRef<HTMLDivElement | null>(null);
  const draggingKindRef = useRef<"sv" | "hue" | null>(null);
  const hsvRef = useRef(hsv);
  hsvRef.current = hsv;
  const dirtyRef = useRef(false);
  const latestHexRef = useRef(initialHex);
  const onApplyRef = useRef(onApply);
  onApplyRef.current = onApply;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const commitHsv = (nextH: number, nextS: number, nextV: number) => {
    const h = clampColorChannel(nextH, 0, 360);
    const s = clampColorChannel(nextS, 0, 100);
    const v = clampColorChannel(nextV, 0, 100);
    const rgb = hsvToRgb(h, s, v);
    const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
    hsvRef.current = { h, s, v };
    dirtyRef.current = true;
    latestHexRef.current = hex;
    setHsv({ h, s, v });
    setRgbDraft({ r: String(rgb.r), g: String(rgb.g), b: String(rgb.b) });
    setHexDraft(hex);
  };

  const updateSvFromPointer = (clientX: number, clientY: number) => {
    const el = svRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const s = clampColorChannel(((clientX - rect.left) / rect.width) * 100, 0, 100);
    const v = clampColorChannel(
      (1 - (clientY - rect.top) / rect.height) * 100,
      0,
      100
    );
    commitHsv(hsvRef.current.h, s, v);
  };

  const updateHueFromPointer = (clientX: number) => {
    const el = hueRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const h = clampColorChannel(((clientX - rect.left) / rect.width) * 360, 0, 360);
    commitHsv(h, hsvRef.current.s, hsvRef.current.v);
  };

  // Close ONLY on pointerdown truly outside the popover & its trigger button.
  // Never closes when interacting with SV pad, hue slider, or RGB/Hex fields.
  useEffect(() => {
    const handleOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      if (dirtyRef.current) {
        onApplyRef.current(latestHexRef.current);
      }
      onCloseRef.current();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
      }
    };

    const handleWindowPointerMove = (e: PointerEvent) => {
      if (draggingKindRef.current === "sv") {
        updateSvFromPointer(e.clientX, e.clientY);
      } else if (draggingKindRef.current === "hue") {
        updateHueFromPointer(e.clientX);
      }
    };

    const handleWindowPointerUp = () => {
      draggingKindRef.current = null;
    };

    document.addEventListener("pointerdown", handleOutsidePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("pointermove", handleWindowPointerMove);
    window.addEventListener("pointerup", handleWindowPointerUp);
    window.addEventListener("pointercancel", handleWindowPointerUp);
    return () => {
      document.removeEventListener("pointerdown", handleOutsidePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("pointermove", handleWindowPointerMove);
      window.removeEventListener("pointerup", handleWindowPointerUp);
      window.removeEventListener("pointercancel", handleWindowPointerUp);
    };
  }, [triggerRef]);

  const handleRgbChannelChange = (channel: "r" | "g" | "b", rawValue: string) => {
    const nextDraft = { ...rgbDraft, [channel]: rawValue };
    setRgbDraft(nextDraft);
    const trimmed = rawValue.trim();
    if (trimmed === "") return;
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return;

    const currentRgb = hsvToRgb(hsv.h, hsv.s, hsv.v);
    const nextRgb = {
      r: channel === "r" ? Math.round(clampColorChannel(parsed, 0, 255)) : currentRgb.r,
      g: channel === "g" ? Math.round(clampColorChannel(parsed, 0, 255)) : currentRgb.g,
      b: channel === "b" ? Math.round(clampColorChannel(parsed, 0, 255)) : currentRgb.b,
    };
    const nextHsv = rgbToHsv(nextRgb.r, nextRgb.g, nextRgb.b);
    const nextHex = rgbToHex(nextRgb.r, nextRgb.g, nextRgb.b);
    hsvRef.current = nextHsv;
    dirtyRef.current = true;
    latestHexRef.current = nextHex;
    setHsv(nextHsv);
    setHexDraft(nextHex);
  };

  const normalizeRgbDraftOnBlur = () => {
    const currentRgb = hsvToRgb(hsv.h, hsv.s, hsv.v);
    setRgbDraft({
      r: String(currentRgb.r),
      g: String(currentRgb.g),
      b: String(currentRgb.b),
    });
  };

  const handleHexInputChange = (rawValue: string) => {
    setHexDraft(rawValue);
    const parsed = hexToRgb(rawValue);
    if (!parsed) return;
    const nextHsv = rgbToHsv(parsed.r, parsed.g, parsed.b);
    const nextHex = rgbToHex(parsed.r, parsed.g, parsed.b);
    hsvRef.current = nextHsv;
    dirtyRef.current = true;
    latestHexRef.current = nextHex;
    setHsv(nextHsv);
    setRgbDraft({
      r: String(parsed.r),
      g: String(parsed.g),
      b: String(parsed.b),
    });
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      onApply(latestHexRef.current);
      onClose();
    }
  };

  const currentRgb = hsvToRgb(hsv.h, hsv.s, hsv.v);
  const currentHex = rgbToHex(currentRgb.r, currentRgb.g, currentRgb.b);

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={`${label} বাছাই করুন`}
      data-testid="color-picker-popover"
      className="absolute left-0 top-full mt-1.5 z-30 w-64 rounded-xl border border-slate-300 bg-white p-3 shadow-xl space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold text-slate-700">{label}</span>
        <span className="inline-flex items-center gap-1.5 text-[11px] font-mono text-slate-600">
          <span
            className="w-4 h-4 rounded border border-slate-300 inline-block shrink-0"
            style={{ backgroundColor: currentHex }}
          />
          <span>{currentHex.toUpperCase()}</span>
        </span>
      </div>

      {/* 2D Saturation / Brightness canvas */}
      <div
        ref={svRef}
        data-testid="color-picker-sv"
        role="slider"
        tabIndex={0}
        aria-label="রঙের গাঢ়ত্ব ও উজ্জ্বলতা"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(hsv.s)}
        onPointerDown={(e) => {
          e.preventDefault();
          draggingKindRef.current = "sv";
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Synthetic or unsupported pointer capture — window listener handles drag
          }
          updateSvFromPointer(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (draggingKindRef.current !== "sv") return;
          updateSvFromPointer(e.clientX, e.clientY);
        }}
        onPointerUp={() => {
          draggingKindRef.current = null;
        }}
        onPointerCancel={() => {
          draggingKindRef.current = null;
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") {
            e.preventDefault();
            commitHsv(hsv.h, hsv.s + 5, hsv.v);
          } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            commitHsv(hsv.h, hsv.s - 5, hsv.v);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            commitHsv(hsv.h, hsv.s, hsv.v + 5);
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            commitHsv(hsv.h, hsv.s, hsv.v - 5);
          } else if (e.key === "Enter") {
            e.preventDefault();
            onApply(latestHexRef.current);
            onClose();
          }
        }}
        className="relative h-32 w-full rounded-lg border border-slate-200 cursor-crosshair select-none touch-none overflow-hidden focus:outline-none focus:ring-2 focus:ring-emerald-500"
        style={{ backgroundColor: `hsl(${Math.round(hsv.h)}, 100%, 50%)` }}
      >
        <div
          className="absolute inset-0 pointer-events-none"
          style={{ background: "linear-gradient(to right, #ffffff, transparent)" }}
        />
        <div
          className="absolute inset-0 pointer-events-none"
          style={{ background: "linear-gradient(to top, #000000, transparent)" }}
        />
        <div
          className="absolute w-3.5 h-3.5 -ml-[7px] -mt-[7px] rounded-full border-2 border-white shadow-md pointer-events-none"
          style={{
            left: `${hsv.s}%`,
            top: `${100 - hsv.v}%`,
            backgroundColor: currentHex,
            boxShadow: "0 0 0 1px rgba(15,23,42,0.45), 0 1px 3px rgba(0,0,0,0.35)",
          }}
        />
      </div>

      {/* Hue slider */}
      <div
        ref={hueRef}
        data-testid="color-picker-hue"
        role="slider"
        tabIndex={0}
        aria-label="হিউ স্লাইডার (Hue)"
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(hsv.h)}
        onPointerDown={(e) => {
          e.preventDefault();
          draggingKindRef.current = "hue";
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Synthetic or unsupported pointer capture — window listener handles drag
          }
          updateHueFromPointer(e.clientX);
        }}
        onPointerMove={(e) => {
          if (draggingKindRef.current !== "hue") return;
          updateHueFromPointer(e.clientX);
        }}
        onPointerUp={() => {
          draggingKindRef.current = null;
        }}
        onPointerCancel={() => {
          draggingKindRef.current = null;
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowUp") {
            e.preventDefault();
            commitHsv(hsv.h + 5, hsv.s, hsv.v);
          } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
            e.preventDefault();
            commitHsv(hsv.h - 5, hsv.s, hsv.v);
          } else if (e.key === "Enter") {
            e.preventDefault();
            onApply(latestHexRef.current);
            onClose();
          }
        }}
        className="relative h-3.5 w-full rounded-full border border-slate-200 cursor-ew-resize select-none touch-none focus:outline-none focus:ring-2 focus:ring-emerald-500"
        style={{
          background:
            "linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)",
        }}
      >
        <div
          className="absolute top-1/2 w-3.5 h-3.5 -ml-[7px] -translate-y-1/2 rounded-full border-2 border-white bg-white shadow pointer-events-none"
          style={{
            left: `${(hsv.h / 360) * 100}%`,
            boxShadow: "0 0 0 1px rgba(15,23,42,0.45), 0 1px 2px rgba(0,0,0,0.3)",
          }}
        />
      </div>

      {/* RGB + Hex inputs (mouse-clickable AND keyboard-Tabbable without closing popover) */}
      <div className="grid grid-cols-4 gap-1.5">
        <label className="space-y-0.5">
          <span className="block text-[10px] font-bold text-slate-500 text-center">R</span>
          <input
            type="number"
            inputMode="numeric"
            min={0}
            max={255}
            aria-label="লাল (R)"
            data-testid="color-picker-r"
            value={rgbDraft.r}
            onChange={(e) => handleRgbChannelChange("r", e.target.value)}
            onBlur={normalizeRgbDraftOnBlur}
            onKeyDown={handleInputKeyDown}
            className="w-full rounded-md border border-slate-300 bg-white px-1 py-1 text-center text-[11px] font-mono text-slate-800 focus:border-emerald-500 focus:outline-none"
          />
        </label>
        <label className="space-y-0.5">
          <span className="block text-[10px] font-bold text-slate-500 text-center">G</span>
          <input
            type="number"
            inputMode="numeric"
            min={0}
            max={255}
            aria-label="সবুজ (G)"
            data-testid="color-picker-g"
            value={rgbDraft.g}
            onChange={(e) => handleRgbChannelChange("g", e.target.value)}
            onBlur={normalizeRgbDraftOnBlur}
            onKeyDown={handleInputKeyDown}
            className="w-full rounded-md border border-slate-300 bg-white px-1 py-1 text-center text-[11px] font-mono text-slate-800 focus:border-emerald-500 focus:outline-none"
          />
        </label>
        <label className="space-y-0.5">
          <span className="block text-[10px] font-bold text-slate-500 text-center">B</span>
          <input
            type="number"
            inputMode="numeric"
            min={0}
            max={255}
            aria-label="নীল (B)"
            data-testid="color-picker-b"
            value={rgbDraft.b}
            onChange={(e) => handleRgbChannelChange("b", e.target.value)}
            onBlur={normalizeRgbDraftOnBlur}
            onKeyDown={handleInputKeyDown}
            className="w-full rounded-md border border-slate-300 bg-white px-1 py-1 text-center text-[11px] font-mono text-slate-800 focus:border-emerald-500 focus:outline-none"
          />
        </label>
        <label className="space-y-0.5">
          <span className="block text-[10px] font-bold text-slate-500 text-center">HEX</span>
          <input
            type="text"
            aria-label="হেক্স কোড"
            data-testid="color-picker-hex"
            value={hexDraft}
            onChange={(e) => handleHexInputChange(e.target.value)}
            onBlur={() => setHexDraft(currentHex)}
            onKeyDown={handleInputKeyDown}
            className="w-full rounded-md border border-slate-300 bg-white px-1 py-1 text-center text-[10px] font-mono text-slate-800 focus:border-emerald-500 focus:outline-none"
          />
        </label>
      </div>

      {/* Quick preset swatches */}
      <div className="flex flex-wrap gap-1.5 pt-0.5">
        {presets.map((swatch) => (
          <button
            key={swatch}
            type="button"
            aria-label={`রঙ ${swatch}`}
            onClick={() => {
              onApply(swatch);
              onClose();
            }}
            className={`w-5 h-5 rounded-md border cursor-pointer transition hover:scale-110 ${
              currentHex.toLowerCase() === swatch.toLowerCase()
                ? "border-emerald-600 ring-2 ring-emerald-500/40"
                : "border-slate-300"
            }`}
            style={{ backgroundColor: swatch }}
            title={swatch}
          />
        ))}
      </div>

      {/* Apply / Cancel actions */}
      <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-slate-100">
        <button
          type="button"
          data-testid="color-picker-cancel"
          onClick={onClose}
          className="px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-600 cursor-pointer"
        >
          বাতিল
        </button>
        <button
          type="button"
          data-testid="color-picker-apply"
          onClick={() => {
            onApply(latestHexRef.current);
            onClose();
          }}
          className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-[11px] font-bold text-white cursor-pointer"
        >
          প্রয়োগ করুন
        </button>
      </div>
    </div>
  );
}

export default function WebsitePageEditor({
  value,
  format,
  onChange,
  onFormatChange,
}: WebsitePageEditorProps) {
  const [activeTab, setActiveTab] = useState<EditorTab>(
    format === "html" ? "visual" : "text"
  );
  const [textColor, setTextColor] = useState("#0f172a");
  const [highlightColor, setHighlightColor] = useState("#fef08a");
  const [activeColorPopover, setActiveColorPopover] = useState<
    "foreColor" | "hiliteColor" | null
  >(null);
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("https://");
  const [linkError, setLinkError] = useState<string | null>(null);

  const editorRef = useRef<HTMLDivElement | null>(null);
  const textColorBtnRef = useRef<HTMLButtonElement | null>(null);
  const highlightColorBtnRef = useRef<HTMLButtonElement | null>(null);
  const preservedStylesRef = useRef<string>("");
  const savedSelectionRef = useRef<Range | null>(null);
  const internalEditRef = useRef(false);

  // Sync tab when parent switches which page is being edited
  useEffect(() => {
    setActiveTab((prev) => {
      if (format === "text" && prev !== "text") return "text";
      if (format === "html" && prev === "text") return "visual";
      return prev;
    });
  }, [format]);

  // Keep contentEditable synced when entering visual mode or loading a different page
  useEffect(() => {
    if (activeTab !== "visual") return;
    if (internalEditRef.current) {
      internalEditRef.current = false;
      return;
    }
    const { styleBlocks, bodyHtml } = splitStyleBlocksFromHtml(value);
    preservedStylesRef.current = styleBlocks;
    if (editorRef.current && editorRef.current.innerHTML !== bodyHtml) {
      editorRef.current.innerHTML = bodyHtml;
    }
  }, [activeTab, value]);

  const flushVisualToParent = () => {
    if (!editorRef.current) return;
    internalEditRef.current = true;
    const combined = combineStyleAndBody(
      preservedStylesRef.current,
      editorRef.current.innerHTML
    );
    onChange(combined);
  };

  const switchToTab = (nextTab: EditorTab) => {
    if (nextTab === activeTab) return;

    // Flush latest contentEditable DOM before leaving Visual mode
    let currentValue = value;
    if (activeTab === "visual" && editorRef.current) {
      currentValue = combineStyleAndBody(
        preservedStylesRef.current,
        editorRef.current.innerHTML
      );
      onChange(currentValue);
    }

    if (nextTab === "text") {
      onFormatChange("text");
      setActiveTab("text");
      setLinkPopoverOpen(false);
      setActiveColorPopover(null);
      return;
    }

    // Upgrading from legacy plain text -> HTML without losing content
    if (format === "text") {
      const converted = plainTextToSafeHtml(currentValue);
      onFormatChange("html");
      onChange(converted);
      preservedStylesRef.current = "";
      setActiveTab(nextTab);
      setLinkPopoverOpen(false);
      setActiveColorPopover(null);
      return;
    }

    if (nextTab === "visual") {
      const { styleBlocks } = splitStyleBlocksFromHtml(currentValue);
      preservedStylesRef.current = styleBlocks;
    }
    setActiveTab(nextTab);
    setLinkPopoverOpen(false);
    setActiveColorPopover(null);
  };

  const saveCurrentEditorSelection = () => {
    const sel = window.getSelection();
    if (
      sel &&
      sel.rangeCount > 0 &&
      editorRef.current &&
      editorRef.current.contains(sel.getRangeAt(0).commonAncestorContainer)
    ) {
      savedSelectionRef.current = sel.getRangeAt(0).cloneRange();
    } else {
      savedSelectionRef.current = null;
    }
  };

  const restoreSavedEditorSelection = () => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    const sel = window.getSelection();
    if (sel && savedSelectionRef.current) {
      try {
        if (editorRef.current.contains(savedSelectionRef.current.commonAncestorContainer)) {
          sel.removeAllRanges();
          sel.addRange(savedSelectionRef.current);
        }
      } catch {
        // Ignore detached range
      }
    }
  };

  const execCmd = (command: string, commandValue?: string) => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    try {
      document.execCommand("styleWithCSS", false, "true");
    } catch {
      // Some browsers ignore styleWithCSS; execCommand still works
    }
    try {
      document.execCommand(command, false, commandValue);
    } catch {
      // Ignore unsupported command gracefully
    }
    flushVisualToParent();
  };

  const handleToggleColorPopover = (mode: "foreColor" | "hiliteColor") => {
    setLinkPopoverOpen(false);
    if (activeColorPopover === mode) {
      setActiveColorPopover(null);
      return;
    }
    saveCurrentEditorSelection();
    setActiveColorPopover(mode);
  };

  const handleApplyColor = (mode: "foreColor" | "hiliteColor", hex: string) => {
    if (mode === "foreColor") {
      setTextColor(hex);
    } else {
      setHighlightColor(hex);
    }
    restoreSavedEditorSelection();
    execCmd(mode, hex);
  };

  const handleOpenLinkPopover = () => {
    setLinkError(null);
    setActiveColorPopover(null);
    saveCurrentEditorSelection();
    setLinkUrl("https://");
    setLinkPopoverOpen((prev) => !prev);
  };

  const handleInsertLink = () => {
    const safeHref = sanitizePublicLinkHref(linkUrl);
    if (!safeHref) {
      setLinkError(
        "সঠিক লিংক দিন (https://, http://, mailto:, tel:, /পাথ বা #সেকশন)।"
      );
      return;
    }
    setLinkError(null);
    if (editorRef.current) {
      editorRef.current.focus();
      const sel = window.getSelection();
      if (sel && savedSelectionRef.current) {
        sel.removeAllRanges();
        sel.addRange(savedSelectionRef.current);
      }
      if (!sel || sel.isCollapsed) {
        document.execCommand(
          "insertHTML",
          false,
          `<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${safeHref}</a>`
        );
      } else {
        document.execCommand("createLink", false, safeHref);
      }
      flushVisualToParent();
    }
    setLinkPopoverOpen(false);
  };

  const handleClearFormatting = () => {
    execCmd("removeFormat");
    execCmd("formatBlock", "P");
  };

  // Live preview CSS (strictly scoped to the editor preview canvas so it cannot affect dashboard UI)
  const previewScopedCss = (() => {
    const { styleBlocks } = splitStyleBlocksFromHtml(value);
    if (!styleBlocks) return "";
    const innerCss = styleBlocks
      .replace(/<\/?style\b[^>]*>/gi, "\n")
      .trim();
    return sanitizeAndScopeCss(innerCss, EDITOR_PREVIEW_SCOPE);
  })();

  const toolBtnCls =
    "p-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 cursor-pointer transition inline-flex items-center justify-center";

  return (
    <div className="space-y-2">
      {/* Mode selector header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="block text-xs font-bold text-slate-700">
          পেজের বিষয়বস্তু
        </label>
        <div
          role="tablist"
          aria-label="এডিটর মোড"
          className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-[11px] font-bold"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "visual"}
            onClick={() => switchToTab("visual")}
            className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer transition ${
              activeTab === "visual"
                ? "bg-white text-emerald-700 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Eye className="w-3.5 h-3.5" />
            <span>ভিজ্যুয়াল</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "code"}
            onClick={() => switchToTab("code")}
            className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer transition ${
              activeTab === "code"
                ? "bg-white text-emerald-700 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>কোড (HTML/CSS)</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "text"}
            onClick={() => switchToTab("text")}
            className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer transition ${
              activeTab === "text"
                ? "bg-white text-slate-900 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>সাধারণ টেক্সট</span>
          </button>
        </div>
      </div>

      {/* Visual Rich-Text Mode */}
      {activeTab === "visual" && (
        <div className="rounded-xl border border-slate-300 bg-white">
          <div className="flex flex-wrap items-center gap-1 p-2 bg-slate-50 border-b border-slate-200 rounded-t-xl">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("bold")}
              className={toolBtnCls}
              title="বোল্ড (Bold)"
              aria-label="বোল্ড"
            >
              <Bold className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("italic")}
              className={toolBtnCls}
              title="ইটালিক (Italic)"
              aria-label="ইটালিক"
            >
              <Italic className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("underline")}
              className={toolBtnCls}
              title="আন্ডারলাইন (Underline)"
              aria-label="আন্ডারলাইন"
            >
              <Underline className="w-3.5 h-3.5" />
            </button>

            <span className="w-px h-5 bg-slate-200 mx-0.5" aria-hidden="true" />

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("formatBlock", "H2")}
              className={toolBtnCls}
              title="বড় শিরোনাম (H2)"
              aria-label="H2 শিরোনাম"
            >
              <Heading2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("formatBlock", "H3")}
              className={toolBtnCls}
              title="উপ-শিরোনাম (H3)"
              aria-label="H3 শিরোনাম"
            >
              <Heading3 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("formatBlock", "P")}
              className={toolBtnCls}
              title="সাধারণ প্যারাগ্রাফ"
              aria-label="প্যারাগ্রাফ"
            >
              <Pilcrow className="w-3.5 h-3.5" />
            </button>

            <span className="w-px h-5 bg-slate-200 mx-0.5" aria-hidden="true" />

            <div className="relative inline-flex">
              <button
                ref={textColorBtnRef}
                type="button"
                data-testid="text-color-trigger"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleToggleColorPopover("foreColor")}
                className={`${toolBtnCls} gap-1.5 px-1.5 ${
                  activeColorPopover === "foreColor"
                    ? "border-emerald-500 ring-2 ring-emerald-500/20"
                    : ""
                }`}
                title="লেখার রঙ (Text Color)"
                aria-label="লেখার রঙ"
                aria-expanded={activeColorPopover === "foreColor"}
                aria-haspopup="dialog"
              >
                <Palette className="w-3.5 h-3.5" />
                <span
                  className="w-3.5 h-3.5 rounded-sm border border-slate-300 shrink-0"
                  style={{ backgroundColor: textColor }}
                />
              </button>
              {activeColorPopover === "foreColor" && (
                <VisualColorPickerPopover
                  label="লেখার রঙ"
                  color={textColor}
                  presets={TEXT_COLOR_PRESETS}
                  triggerRef={textColorBtnRef}
                  onApply={(hex) => handleApplyColor("foreColor", hex)}
                  onClose={() => setActiveColorPopover(null)}
                />
              )}
            </div>

            <div className="relative inline-flex">
              <button
                ref={highlightColorBtnRef}
                type="button"
                data-testid="highlight-color-trigger"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleToggleColorPopover("hiliteColor")}
                className={`${toolBtnCls} gap-1.5 px-1.5 ${
                  activeColorPopover === "hiliteColor"
                    ? "border-emerald-500 ring-2 ring-emerald-500/20"
                    : ""
                }`}
                title="হাইলাইট রঙ (Highlight Color)"
                aria-label="হাইলাইট রঙ"
                aria-expanded={activeColorPopover === "hiliteColor"}
                aria-haspopup="dialog"
              >
                <Highlighter className="w-3.5 h-3.5" />
                <span
                  className="w-3.5 h-3.5 rounded-sm border border-slate-300 shrink-0"
                  style={{ backgroundColor: highlightColor }}
                />
              </button>
              {activeColorPopover === "hiliteColor" && (
                <VisualColorPickerPopover
                  label="হাইলাইট রঙ"
                  color={highlightColor}
                  presets={HIGHLIGHT_COLOR_PRESETS}
                  triggerRef={highlightColorBtnRef}
                  onApply={(hex) => handleApplyColor("hiliteColor", hex)}
                  onClose={() => setActiveColorPopover(null)}
                />
              )}
            </div>

            <span className="w-px h-5 bg-slate-200 mx-0.5" aria-hidden="true" />

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("justifyLeft")}
              className={toolBtnCls}
              title="বামে অ্যালাইন"
              aria-label="বামে অ্যালাইন"
            >
              <AlignLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("justifyCenter")}
              className={toolBtnCls}
              title="মাঝখানে অ্যালাইন"
              aria-label="মাঝখানে অ্যালাইন"
            >
              <AlignCenter className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("justifyRight")}
              className={toolBtnCls}
              title="ডানে অ্যালাইন"
              aria-label="ডানে অ্যালাইন"
            >
              <AlignRight className="w-3.5 h-3.5" />
            </button>

            <span className="w-px h-5 bg-slate-200 mx-0.5" aria-hidden="true" />

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("insertUnorderedList")}
              className={toolBtnCls}
              title="বুলেট তালিকা"
              aria-label="বুলেট তালিকা"
            >
              <List className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("insertOrderedList")}
              className={toolBtnCls}
              title="নম্বর তালিকা"
              aria-label="নম্বর তালিকা"
            >
              <ListOrdered className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("formatBlock", "BLOCKQUOTE")}
              className={toolBtnCls}
              title="উদ্ধৃতি (Blockquote)"
              aria-label="উদ্ধৃতি"
            >
              <Quote className="w-3.5 h-3.5" />
            </button>

            <span className="w-px h-5 bg-slate-200 mx-0.5" aria-hidden="true" />

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleOpenLinkPopover}
              className={toolBtnCls}
              title="লিংক যোগ করুন"
              aria-label="লিংক যোগ করুন"
            >
              <Link2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleClearFormatting}
              className={toolBtnCls}
              title="ফরম্যাটিং মুছুন"
              aria-label="ফরম্যাটিং মুছুন"
            >
              <RemoveFormatting className="w-3.5 h-3.5" />
            </button>
          </div>

          {linkPopoverOpen && (
            <div className="px-3 py-2 bg-emerald-50/70 border-b border-emerald-200 flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
                placeholder="https://example.com অথবা /admission"
                className="flex-1 min-w-[180px] px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-mono"
              />
              <button
                type="button"
                onClick={handleInsertLink}
                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
              >
                লিংক বসান
              </button>
              <button
                type="button"
                onClick={() => setLinkPopoverOpen(false)}
                className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-[11px] font-semibold text-slate-600 cursor-pointer"
              >
                বাতিল
              </button>
              {linkError && (
                <p className="w-full text-[11px] font-semibold text-rose-600">
                  {linkError}
                </p>
              )}
            </div>
          )}

          <style
            dangerouslySetInnerHTML={{
              __html: previewScopedCss
                ? `${EDITOR_PREVIEW_BASE_CSS}\n${previewScopedCss}`
                : EDITOR_PREVIEW_BASE_CSS,
            }}
          />
          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            onInput={flushVisualToParent}
            onBlur={flushVisualToParent}
            aria-label="ভিজ্যুয়াল পেজ এডিটর"
            className={`${EDITOR_PREVIEW_SCOPE} min-h-[180px] max-h-[420px] overflow-y-auto px-3.5 py-3 focus:outline-none`}
          />
          <div className="px-3 py-1.5 bg-slate-50 border-t border-slate-200 rounded-b-xl text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
            <span>
              সুরক্ষিত HTML হিসেবে সংরক্ষিত হবে। কাস্টম CSS লিখতে ‘কোড (HTML/CSS)’ ট্যাবে যান।
            </span>
            {preservedStylesRef.current && (
              <span className="font-semibold text-emerald-700">
                কাস্টম &lt;style&gt; সংরক্ষিত আছে
              </span>
            )}
          </div>
        </div>
      )}

      {/* Raw HTML + Scoped CSS Code Mode */}
      {activeTab === "code" && (
        <div className="space-y-1.5">
          <textarea
            rows={9}
            value={value}
            onChange={(e) => {
              if (format !== "html") onFormatChange("html");
              onChange(e.target.value);
            }}
            placeholder={`<style>\n.notice-box { background: #ecfdf5; padding: 14px; border-radius: 10px; }\n</style>\n<div class="notice-box">\n  <h2>শিরোনাম</h2>\n  <p>এখানে বিস্তারিত লিখুন...</p>\n</div>`}
            className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-950 text-emerald-100 font-mono text-xs leading-relaxed focus:outline-none focus:ring-2 focus:ring-emerald-500"
            spellCheck={false}
          />
          <p className="text-[11px] text-slate-500">
            ইনলাইন <code className="font-mono">style</code> ও <code className="font-mono">&lt;style&gt;</code> ব্লক সমর্থিত (সব স্টাইল স্বয়ংক্রিয়ভাবে এই পেজের ভেতরে সীমাবদ্ধ থাকবে; অনিরাপদ স্ক্রিপ্ট ও ইভেন্ট স্বয়ংক্রিয়ভাবে বাদ যাবে)।
          </p>
        </div>
      )}

      {/* Legacy Plain-Text Mode */}
      {activeTab === "text" && (
        <div className="space-y-1.5">
          <textarea
            rows={5}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder="পেজের বিষয়বস্তু লিখুন... (প্যারাগ্রাফ আলাদা করতে ফাঁকা লাইন দিন)"
            className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs"
          />
          <p className="text-[11px] text-slate-500">
            সাধারণ টেক্সট মোড — প্যারাগ্রাফ আলাদা করতে ফাঁকা লাইন দিন। ফরম্যাটিং বা কাস্টম ডিজাইনের জন্য উপরের ‘ভিজ্যুয়াল’ বা ‘কোড’ ট্যাবে ক্লিক করুন।
          </p>
        </div>
      )}
    </div>
  );
}
