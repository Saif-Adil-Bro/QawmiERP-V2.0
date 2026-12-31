/**
 * ============================================================================
 * Batch 30 — Shared Upload Limits, Types & Target-Size Plan (Pure / Client-Safe)
 * ============================================================================
 *
 * Single source of truth imported by BOTH client (`lib/uploadHelper.ts`,
 * `components/ImageUploader.tsx`, `app/admission/page.tsx`) and server
 * (`lib/upload-server.ts`, `/api/upload-image`, `/api/mobile/upload`).
 * Strictly pure TypeScript — ZERO Node.js or server-only imports.
 */

export type UploadType = "logo" | "signature" | "profile" | "general";

export const UPLOAD_TYPES: readonly UploadType[] = [
  "logo",
  "signature",
  "profile",
  "general",
] as const;

export interface UploadTypeConfig {
  type: UploadType;
  /** Maximum final uploaded file size in bytes (1 KB = 1024 bytes). */
  maxBytes: number;
  maxWidth: number;
  maxHeight: number;
  /** Lower dimension bound for iterative downscaling so images stay legible. */
  minDimension: number;
  /** Keep alpha channel (logo / signature). */
  preserveAlpha: boolean;
  labelBn: string;
}

export const KB = 1024;
export const MB = 1024 * 1024;
export const GB = 1024 * 1024 * 1024;

/** Client-side hard cap on raw input file size before compression (protects browser memory). */
export const CLIENT_MAX_RAW_INPUT_BYTES = 25 * MB;

/** Server-side hard cap on incoming request payload before sharp re-encode. */
export const SERVER_MAX_INCOMING_BYTES = 8 * MB;

/** Sharp pixel-bomb guard (25 megapixels). */
export const SERVER_MAX_INPUT_PIXELS = 25_000_000;

/** Default per-madrasa total stored upload quota (2 GB). Override via UPLOAD_QUOTA_BYTES_PER_MADRASA. */
export const DEFAULT_UPLOAD_QUOTA_BYTES_PER_MADRASA = 2 * GB;

/** Client WhatsApp-style quality ladder & iterative dimension shrink constants (Spec §2). */
export const CLIENT_QUALITY_STEPS = [0.85, 0.78, 0.7, 0.62, 0.54, 0.46] as const;
export const CLIENT_DIMENSION_SHRINK_FACTOR = 0.8;
export const CLIENT_MAX_DIMENSION_SHRINK_PASSES = 4;

/** Server sharp re-encode retry budget (Spec §3.3). */
export const SERVER_MAX_REENCODE_STEPS = 3;
export const SERVER_REENCODE_QUALITY_STEPS = [82, 68, 54] as const;
export const SERVER_REENCODE_SCALE_STEPS = [1, 0.8, 0.64] as const;

/** Rate-limit thresholds (Spec §3.5 — best-effort per-instance sliding window). */
export const UPLOAD_RATE_LIMITS = {
  madrasaPerHour: 60,
  userPerHour: 30,
  publicAdmissionIpPerHour: 10,
  windowMs: 60 * 60 * 1000,
} as const;

/** Storage providers whose bytes count against madrasa storage quota (Spec §5). */
export const QUOTA_TRACKED_PROVIDERS: readonly string[] = ["r2", "supabase"] as const;

export const SVG_REJECT_MESSAGE_BN = "SVG দেওয়া যাবে না, PNG/WebP দিন।";
export const UNSUPPORTED_IMAGE_MESSAGE_BN =
  "শুধু বৈধ JPG, PNG, WebP বা GIF ছবি আপলোড করা যাবে।";
export const CLIENT_RAW_TOO_LARGE_MESSAGE_BN =
  "মূল ছবির সাইজ সর্বোচ্চ ২৫ MB হতে পারবে।";

export const UPLOAD_LIMITS: Readonly<Record<UploadType, UploadTypeConfig>> = {
  logo: {
    type: "logo",
    maxBytes: 500 * KB,
    maxWidth: 1024,
    maxHeight: 1024,
    minDimension: 256,
    preserveAlpha: true,
    labelBn: "লোগো",
  },
  signature: {
    type: "signature",
    maxBytes: 200 * KB,
    maxWidth: 800,
    maxHeight: 400,
    minDimension: 200,
    preserveAlpha: true,
    labelBn: "স্বাক্ষর",
  },
  profile: {
    type: "profile",
    maxBytes: 300 * KB,
    maxWidth: 800,
    maxHeight: 800,
    minDimension: 320,
    preserveAlpha: false,
    labelBn: "প্রোফাইল ছবি",
  },
  general: {
    type: "general",
    maxBytes: 400 * KB,
    maxWidth: 1600,
    maxHeight: 1600,
    minDimension: 320,
    preserveAlpha: false,
    labelBn: "ছবি",
  },
};

export function normalizeUploadType(
  raw: unknown,
  fallback: UploadType = "general"
): UploadType {
  const clean = String(raw || "").trim().toLowerCase();
  if (
    clean === "logo" ||
    clean === "signature" ||
    clean === "profile" ||
    clean === "general"
  ) {
    return clean;
  }
  return fallback;
}

export function getUploadTypeConfig(type: UploadType): UploadTypeConfig {
  return UPLOAD_LIMITS[type] || UPLOAD_LIMITS.general;
}

export function formatKbBn(bytes: number): string {
  const kb = Math.max(1, Math.round(bytes / KB));
  const digits = "০১২৩৪৫৬৭৮৯";
  return String(kb).replace(/\d/g, (d) => digits[Number(d)] ?? d);
}

export function formatUploadLimitErrorBn(type: UploadType): string {
  const cfg = getUploadTypeConfig(type);
  return `${cfg.labelBn}-এর চূড়ান্ত সাইজ সর্বোচ্চ ${formatKbBn(cfg.maxBytes)} KB হতে পারবে। অনুগ্রহ করে অপেক্ষাকৃত সহজ বা ছোট ছবি দিন।`;
}

export function isSvgFilenameOrMime(
  filename?: string | null,
  mimeType?: string | null
): boolean {
  const mime = String(mimeType || "").trim().toLowerCase();
  const name = String(filename || "").trim().toLowerCase();
  return mime.includes("svg") || name.endsWith(".svg") || name.endsWith(".svgz");
}

/**
 * Computes aspect-ratio-preserving dimensions fitted inside `(maxWidth, maxHeight)`
 * without ever enlarging a smaller source image.
 */
export function fitDimensionsWithinBox(
  sourceWidth: number,
  sourceHeight: number,
  maxWidth: number,
  maxHeight: number
): { width: number; height: number } {
  const w = Math.max(1, Math.round(sourceWidth || 1));
  const h = Math.max(1, Math.round(sourceHeight || 1));
  const scale = Math.min(1, maxWidth / w, maxHeight / h);
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

export interface CompressionPassPlan {
  pass: number;
  width: number;
  height: number;
  qualities: readonly number[];
}

/**
 * Pure planner for the WhatsApp-style client target-size compression loop (Spec §2):
 * - Pass 0 starts at `fitDimensionsWithinBox(srcW, srcH, cfg.maxWidth, cfg.maxHeight)`.
 * - Subsequent passes (up to `CLIENT_MAX_DIMENSION_SHRINK_PASSES` total) scale both
 *   dimensions by `0.8×` while respecting `cfg.minDimension` (never shrinking the
 *   longest edge below `minDimension` if the source was at least that large).
 * - Deduplicates consecutive identical dimensions so we never waste canvas work.
 */
export function planClientCompressionPasses(
  sourceWidth: number,
  sourceHeight: number,
  type: UploadType
): CompressionPassPlan[] {
  const cfg = getUploadTypeConfig(type);
  const initial = fitDimensionsWithinBox(
    sourceWidth,
    sourceHeight,
    cfg.maxWidth,
    cfg.maxHeight
  );
  const passes: CompressionPassPlan[] = [];
  let curW = initial.width;
  let curH = initial.height;

  for (let pass = 0; pass < CLIENT_MAX_DIMENSION_SHRINK_PASSES; pass++) {
    if (pass > 0) {
      const scaledW = Math.max(1, Math.round(curW * CLIENT_DIMENSION_SHRINK_FACTOR));
      const scaledH = Math.max(1, Math.round(curH * CLIENT_DIMENSION_SHRINK_FACTOR));
      const maxEdge = Math.max(scaledW, scaledH);
      const initialMaxEdge = Math.max(initial.width, initial.height);
      const floor = Math.min(cfg.minDimension, initialMaxEdge);

      if (maxEdge < floor) {
        const clampScale = floor / Math.max(1, Math.max(curW, curH));
        const nextW = Math.max(1, Math.round(curW * clampScale));
        const nextH = Math.max(1, Math.round(curH * clampScale));
        if (nextW === curW && nextH === curH) {
          break;
        }
        curW = nextW;
        curH = nextH;
      } else {
        if (scaledW === curW && scaledH === curH) {
          break;
        }
        curW = scaledW;
        curH = scaledH;
      }
    }

    passes.push({
      pass,
      width: curW,
      height: curH,
      qualities: CLIENT_QUALITY_STEPS,
    });
  }

  return passes;
}

/**
 * Pure server re-encode step plan (up to 3 steps, Spec §3.3).
 */
export function planServerReencodeSteps(
  sourceWidth: number,
  sourceHeight: number,
  type: UploadType
): Array<{ step: number; width: number; height: number; quality: number }> {
  const cfg = getUploadTypeConfig(type);
  const base = fitDimensionsWithinBox(
    sourceWidth,
    sourceHeight,
    cfg.maxWidth,
    cfg.maxHeight
  );
  const initialMaxEdge = Math.max(base.width, base.height);
  const floor = Math.min(cfg.minDimension, initialMaxEdge);

  const steps: Array<{ step: number; width: number; height: number; quality: number }> = [];
  for (let i = 0; i < SERVER_MAX_REENCODE_STEPS; i++) {
    const scale = SERVER_REENCODE_SCALE_STEPS[i] ?? 0.64;
    const quality = SERVER_REENCODE_QUALITY_STEPS[i] ?? 54;
    let w = Math.max(1, Math.round(base.width * scale));
    let h = Math.max(1, Math.round(base.height * scale));
    const edge = Math.max(w, h);
    if (edge < floor && edge > 0) {
      const clamp = floor / edge;
      w = Math.max(1, Math.round(w * clamp));
      h = Math.max(1, Math.round(h * clamp));
    }
    steps.push({ step: i + 1, width: w, height: h, quality });
  }
  return steps;
}
