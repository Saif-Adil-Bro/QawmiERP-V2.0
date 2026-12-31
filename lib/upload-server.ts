import crypto from "node:crypto";
import sharp, { type Metadata, type OutputInfo } from "sharp";
import { createAdminClient } from "@/lib/supabase/admin";
import { isMissingTableError } from "@/lib/audit-log";
import {
  DEFAULT_UPLOAD_QUOTA_BYTES_PER_MADRASA,
  formatUploadLimitErrorBn,
  getUploadTypeConfig,
  normalizeUploadType,
  planServerReencodeSteps,
  QUOTA_TRACKED_PROVIDERS,
  SERVER_MAX_INCOMING_BYTES,
  SERVER_MAX_INPUT_PIXELS,
  SERVER_MAX_REENCODE_STEPS,
  SERVER_REENCODE_QUALITY_STEPS,
  SERVER_REENCODE_SCALE_STEPS,
  SVG_REJECT_MESSAGE_BN,
  UNSUPPORTED_IMAGE_MESSAGE_BN,
  UPLOAD_RATE_LIMITS,
  type UploadType,
} from "@/lib/upload-limits";

/**
 * ============================================================================
 * Batch 30 — Server-Only Upload Security, Sharp Sanitization, Quota, Rate Limit & R2
 * ============================================================================
 *
 * Shared core used by BOTH `/api/upload-image` (web + public admission) and
 * `/api/mobile/upload` (mobile app). Never import this module from client components.
 */

export type DetectedMagicFormat = "jpeg" | "png" | "webp" | "gif" | "svg";

export interface MagicFormatResult {
  format: DetectedMagicFormat;
  mime: string;
  ext: string;
}

/**
 * Inspects leading magic bytes (completely ignoring client-declared MIME/filename).
 * - JPEG: FF D8 FF
 * - PNG : 89 50 4E 47 0D 0A 1A 0A
 * - WebP: RIFF....WEBP
 * - GIF : GIF87a / GIF89a
 * - SVG : leading `<svg` or `<?xml...<svg` (explicitly recognized so we return a clear 415 Bengali error)
 */
export function detectImageMagicFormat(input: Buffer | Uint8Array): MagicFormatResult | null {
  if (!input || input.length < 4) return null;
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { format: "jpeg", mime: "image/jpeg", ext: "jpg" };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { format: "png", mime: "image/png", ext: "png" };
  }

  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return { format: "webp", mime: "image/webp", ext: "webp" };
  }

  // GIF: GIF87a or GIF89a
  if (
    buf.length >= 6 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return { format: "gif", mime: "image/gif", ext: "gif" };
  }

  // Explicit SVG sniff so callers receive the exact Bengali SVG rejection message
  const headText = buf
    .subarray(0, Math.min(buf.length, 512))
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .trimStart()
    .toLowerCase();
  if (headText.startsWith("<svg") || (headText.startsWith("<?xml") && headText.includes("<svg"))) {
    return { format: "svg", mime: "image/svg+xml", ext: "svg" };
  }

  return null;
}

/**
 * Safely decodes a raw or data-URL base64 image payload with an upfront size guard.
 */
export function decodeBase64ImagePayload(
  rawInput: string
):
  | { ok: true; buffer: Buffer }
  | { ok: false; status: number; code: string; error: string } {
  const trimmed = String(rawInput || "").trim();
  if (!trimmed) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_ERROR",
      error: "কোনো ছবি পাওয়া যায়নি।",
    };
  }

  const dataUrlMatch = trimmed.match(/^data:([^;,\s]+);base64,/i);
  if (dataUrlMatch) {
    const declaredMime = dataUrlMatch[1].toLowerCase();
    if (declaredMime.includes("svg")) {
      return {
        ok: false,
        status: 415,
        code: "UNSUPPORTED_MEDIA_TYPE",
        error: SVG_REJECT_MESSAGE_BN,
      };
    }
  }

  const base64Body = trimmed.replace(/^data:[^,]+;base64,/i, "").replace(/\s+/g, "");
  if (!base64Body) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_ERROR",
      error: "ছবির ডেটা খালি বা অবৈধ।",
    };
  }

  // Reject oversized base64 payloads BEFORE allocating a full decoded Buffer
  const estimatedBytes = Math.floor((base64Body.length * 3) / 4);
  if (estimatedBytes > SERVER_MAX_INCOMING_BYTES) {
    return {
      ok: false,
      status: 413,
      code: "FILE_TOO_LARGE",
      error: "ইনকামিং ছবির সাইজ সর্বোচ্চ ৮ MB হতে পারবে।",
    };
  }

  const buffer = Buffer.from(base64Body, "base64");
  if (buffer.length === 0) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_ERROR",
      error: "ছবির ডেটা ডিকোড করা যায়নি।",
    };
  }
  if (buffer.length > SERVER_MAX_INCOMING_BYTES) {
    return {
      ok: false,
      status: 413,
      code: "FILE_TOO_LARGE",
      error: "ইনকামিং ছবির সাইজ সর্বোচ্চ ৮ MB হতে পারবে।",
    };
  }

  return { ok: true, buffer };
}

export interface SanitizedImageResult {
  ok: true;
  buffer: Buffer;
  mimeType: string;
  ext: string;
  width: number;
  height: number;
  bytes: number;
}

export interface UploadFailureResult {
  ok: false;
  status: number;
  code: string;
  error: string;
}

/**
 * Validates magic bytes, strips all EXIF/GPS metadata, re-encodes via sharp
 * (`limitInputPixels: 25_000_000`, `failOn: "error"`, `.rotate()`), preserves
 * existing logo trim + circular mask semantics, and enforces exact per-type
 * byte limits (up to 3 server shrink steps, else 413).
 */
export async function processAndSanitizeImage(
  rawBuffer: Buffer,
  rawType: UploadType = "general"
): Promise<SanitizedImageResult | UploadFailureResult> {
  if (!rawBuffer || rawBuffer.length === 0) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_ERROR",
      error: "কোনো ছবি পাওয়া যায়নি।",
    };
  }

  if (rawBuffer.length > SERVER_MAX_INCOMING_BYTES) {
    return {
      ok: false,
      status: 413,
      code: "FILE_TOO_LARGE",
      error: "ইনকামিং ছবির সাইজ সর্বোচ্চ ৮ MB হতে পারবে।",
    };
  }

  const magic = detectImageMagicFormat(rawBuffer);
  if (!magic) {
    return {
      ok: false,
      status: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      error: UNSUPPORTED_IMAGE_MESSAGE_BN,
    };
  }
  if (magic.format === "svg") {
    return {
      ok: false,
      status: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      error: SVG_REJECT_MESSAGE_BN,
    };
  }

  const type = normalizeUploadType(rawType, "general");
  const cfg = getUploadTypeConfig(type);

  let meta: Metadata;
  try {
    meta = await sharp(rawBuffer, {
      limitInputPixels: SERVER_MAX_INPUT_PIXELS,
      failOn: "error",
    }).metadata();
  } catch {
    return {
      ok: false,
      status: 422,
      code: "INVALID_IMAGE",
      error: "ছবিটি পড়া যায়নি। অনুগ্রহ করে বৈধ, স্থির ছবি দিন।",
    };
  }

  const allowedSharpFormats = new Set(["jpeg", "png", "webp", "gif"]);
  if (!meta.format || !allowedSharpFormats.has(meta.format)) {
    return {
      ok: false,
      status: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      error: UNSUPPORTED_IMAGE_MESSAGE_BN,
    };
  }

  if ((meta.pages || 1) > 1) {
    return {
      ok: false,
      status: 422,
      code: "ANIMATED_IMAGE_NOT_ALLOWED",
      error: "অ্যানিমেটেড ছবি নয়, স্থির (single-frame) ছবি আপলোড করুন।",
    };
  }

  const orientedWidth =
    meta.orientation && meta.orientation >= 5 && meta.orientation <= 8
      ? meta.height || 1
      : meta.width || 1;
  const orientedHeight =
    meta.orientation && meta.orientation >= 5 && meta.orientation <= 8
      ? meta.width || 1
      : meta.height || 1;

  // Logo path: preserve existing trim + square cover + circular seal mask (strictly <= 500 KB)
  if (type === "logo") {
    try {
      const rotatedBuf = await sharp(rawBuffer, {
        limitInputPixels: SERVER_MAX_INPUT_PIXELS,
        failOn: "error",
      })
        .rotate()
        .png()
        .toBuffer();

      let trimmedBuf = rotatedBuf;
      try {
        trimmedBuf = await sharp(rotatedBuf, {
          limitInputPixels: SERVER_MAX_INPUT_PIXELS,
          failOn: "error",
        })
          .trim({ threshold: 15 })
          .png()
          .toBuffer();
      } catch {
        // Solid-color or edge-to-edge logos can fail trim; keep rotated image intact
        trimmedBuf = rotatedBuf;
      }

      const trimMeta = await sharp(trimmedBuf, {
        limitInputPixels: SERVER_MAX_INPUT_PIXELS,
        failOn: "error",
      }).metadata();

      const baseSide = Math.min(
        cfg.maxWidth,
        Math.max(trimMeta.width || 512, trimMeta.height || 512, 512)
      );

      for (let i = 0; i < SERVER_MAX_REENCODE_STEPS; i++) {
        const scale = SERVER_REENCODE_SCALE_STEPS[i] ?? 0.64;
        const quality = SERVER_REENCODE_QUALITY_STEPS[i] ?? 54;
        const side = Math.max(cfg.minDimension, Math.round(baseSide * scale));
        const r = side / 2;

        const squareBuf = await sharp(trimmedBuf, {
          limitInputPixels: SERVER_MAX_INPUT_PIXELS,
          failOn: "error",
        })
          .resize(side, side, { fit: "cover" })
          .ensureAlpha()
          .png()
          .toBuffer();

        const circleMask = await sharp(
          Buffer.from(
            `<svg width="${side}" height="${side}" xmlns="http://www.w3.org/2000/svg"><circle cx="${r}" cy="${r}" r="${r}" fill="#fff" /></svg>`
          )
        )
          .resize(side, side)
          .png()
          .toBuffer();

        // No `.withMetadata()` -> EXIF/GPS/camera metadata stripped by sharp default
        const encoded = await sharp(squareBuf, {
          limitInputPixels: SERVER_MAX_INPUT_PIXELS,
          failOn: "error",
        })
          .composite([{ input: circleMask, blend: "dest-in" }])
          .webp({
            quality,
            alphaQuality: Math.min(100, quality + 8),
            effort: 4,
          })
          .toBuffer();

        if (encoded.length <= cfg.maxBytes) {
          return {
            ok: true,
            buffer: encoded,
            mimeType: "image/webp",
            ext: "webp",
            width: side,
            height: side,
            bytes: encoded.length,
          };
        }
      }

      return {
        ok: false,
        status: 413,
        code: "FILE_TOO_LARGE",
        error: formatUploadLimitErrorBn("logo"),
      };
    } catch {
      return {
        ok: false,
        status: 422,
        code: "INVALID_IMAGE",
        error: "লোগো ছবিটি প্রক্রিয়া করা যায়নি। অনুগ্রহ করে বৈধ PNG বা WebP ছবি দিন।",
      };
    }
  }

  // Standard path: signature (alpha preserved), profile, general (up to 3 steps, no metadata)
  try {
    const steps = planServerReencodeSteps(orientedWidth, orientedHeight, type);

    for (const step of steps) {
      let pipeline = sharp(rawBuffer, {
        limitInputPixels: SERVER_MAX_INPUT_PIXELS,
        failOn: "error",
      })
        .rotate()
        .resize({
          width: step.width,
          height: step.height,
          fit: "inside",
          withoutEnlargement: true,
        });

      if (!cfg.preserveAlpha) {
        pipeline = pipeline.flatten({ background: "#ffffff" });
      } else {
        pipeline = pipeline.ensureAlpha();
      }

      // Never call `.withMetadata()` -> guarantees all EXIF/GPS/IPTC metadata is removed
      const out: { data: Buffer; info: OutputInfo } = await pipeline
        .webp({
          quality: step.quality,
          alphaQuality: cfg.preserveAlpha ? Math.min(100, step.quality + 8) : undefined,
          effort: 4,
        })
        .toBuffer({ resolveWithObject: true });

      if (out.data.length <= cfg.maxBytes) {
        return {
          ok: true,
          buffer: out.data,
          mimeType: "image/webp",
          ext: "webp",
          width: out.info.width,
          height: out.info.height,
          bytes: out.data.length,
        };
      }
    }

    return {
      ok: false,
      status: 413,
      code: "FILE_TOO_LARGE",
      error: formatUploadLimitErrorBn(type),
    };
  } catch {
    return {
      ok: false,
      status: 422,
      code: "INVALID_IMAGE",
      error: "ছবিটি পড়া যায়নি। অনুগ্রহ করে বৈধ, স্থির ছবি দিন।",
    };
  }
}

// =============================================================================
// Canonical Object Path (`{madrasaId}/{type}/{yyyy}/{mm}/{uuid}.{ext}`)
// =============================================================================

export function buildUploadObjectPath(
  scopeId: string,
  type: UploadType,
  ext: string,
  now: Date = new Date(),
  uuid?: string
): string {
  const safeScope =
    String(scopeId || "platform")
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, "") || "platform";
  const safeType = normalizeUploadType(type, "general");
  const safeExt =
    String(ext || "webp")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "") || "webp";
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const id = (uuid || crypto.randomUUID()).replace(/[^a-zA-Z0-9-]/g, "");
  return `${safeScope}/${safeType}/${yyyy}/${mm}/${id}.${safeExt}`;
}

// =============================================================================
// In-Memory Sliding-Window Rate Limiting (Spec §3.5)
// Note: Best-effort per-instance rate limiter (matches `app/api/payments/initiate/route.ts`).
// In multi-instance or serverless deployments, limits apply per warm runtime instance.
// =============================================================================

const uploadRateBuckets = new Map<string, number[]>();
const MAX_RATE_BUCKETS = 5000;

function pruneRateBuckets(nowMs: number, windowMs: number) {
  if (uploadRateBuckets.size <= MAX_RATE_BUCKETS) return;
  for (const [key, timestamps] of uploadRateBuckets.entries()) {
    const fresh = timestamps.filter((t) => nowMs - t < windowMs);
    if (fresh.length === 0) uploadRateBuckets.delete(key);
    else uploadRateBuckets.set(key, fresh);
  }
}

export interface UploadRateLimitCheckInput {
  madrasaId?: string | null;
  userId?: string | null;
  clientIp?: string | null;
  isPublicAdmission?: boolean;
  isPlatformAdmin?: boolean;
  nowMs?: number;
}

export interface UploadRateLimitCheckResult {
  allowed: boolean;
  retryAfterSeconds?: number;
  bucket?: "madrasa" | "user" | "public_ip";
  error?: string;
}

/**
 * Checks & records per-madrasa (60/hr), per-user (30/hr), and public-admission
 * per-IP (10/hr) upload rate limits. Platform admins bypass rate limits.
 * Evaluates all applicable buckets BEFORE recording timestamps so denied
 * requests never consume quota in another bucket.
 */
export function checkUploadRateLimit(
  input: UploadRateLimitCheckInput
): UploadRateLimitCheckResult {
  if (input.isPlatformAdmin) {
    return { allowed: true };
  }

  const nowMs = typeof input.nowMs === "number" ? input.nowMs : Date.now();
  const windowMs = UPLOAD_RATE_LIMITS.windowMs;
  pruneRateBuckets(nowMs, windowMs);

  const checks: Array<{
    key: string;
    limit: number;
    bucket: "madrasa" | "user" | "public_ip";
  }> = [];

  if (input.isPublicAdmission) {
    const ip = String(input.clientIp || "unknown").trim() || "unknown";
    checks.push({
      key: `pub_ip:${ip}`,
      limit: UPLOAD_RATE_LIMITS.publicAdmissionIpPerHour,
      bucket: "public_ip",
    });
  } else if (input.userId) {
    checks.push({
      key: `user:${input.userId}`,
      limit: UPLOAD_RATE_LIMITS.userPerHour,
      bucket: "user",
    });
  }

  if (input.madrasaId) {
    checks.push({
      key: `madrasa:${input.madrasaId}`,
      limit: UPLOAD_RATE_LIMITS.madrasaPerHour,
      bucket: "madrasa",
    });
  }

  // Pass 1: validate all buckets before recording
  const freshByKey = new Map<string, number[]>();
  for (const c of checks) {
    const recent = (uploadRateBuckets.get(c.key) || []).filter(
      (t) => nowMs - t < windowMs
    );
    if (recent.length >= c.limit) {
      const oldest = recent[0] ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
      return {
        allowed: false,
        retryAfterSeconds,
        bucket: c.bucket,
        error:
          "অতিরিক্ত ছবি আপলোডের অনুরোধ পাঠানো হয়েছে। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।",
      };
    }
    freshByKey.set(c.key, recent);
  }

  // Pass 2: record current hit
  for (const [key, recent] of freshByKey.entries()) {
    recent.push(nowMs);
    uploadRateBuckets.set(key, recent);
  }

  return { allowed: true };
}

export function resetUploadRateLimitForTests(): void {
  uploadRateBuckets.clear();
}

export function extractClientIpFromHeaders(headers: Headers): string {
  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const cfIp = headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  return "unknown";
}

// =============================================================================
// Per-Madrasa Storage Quota (`upload_usage` table, strictly fail-soft — Spec §5)
// =============================================================================

export function getUploadQuotaBytesPerMadrasa(
  env: Record<string, string | undefined> = process.env
): number {
  const raw = env.UPLOAD_QUOTA_BYTES_PER_MADRASA;
  if (!raw || !String(raw).trim()) {
    return DEFAULT_UPLOAD_QUOTA_BYTES_PER_MADRASA;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_UPLOAD_QUOTA_BYTES_PER_MADRASA;
  }
  return Math.trunc(parsed);
}

export interface UploadQuotaCheckResult {
  allowed: boolean;
  usedBytes: number;
  quotaBytes: number;
  failSoft?: boolean;
  error?: string;
}

/**
 * Checks per-madrasa total stored bytes in `upload_usage` (providers `r2` and `supabase`
 * only — external hosts do not consume our storage quota).
 * Strictly fail-soft: if `upload_usage` is not yet migrated or DB errors, allows upload
 * and logs a warning so storage accounting never blocks madrasa operations.
 */
export async function checkMadrasaUploadQuota(
  madrasaId: string | null | undefined,
  incomingBytes: number,
  deps?: {
    dbClient?: any;
    env?: Record<string, string | undefined>;
    isPlatformAdmin?: boolean;
  }
): Promise<UploadQuotaCheckResult> {
  const quotaBytes = getUploadQuotaBytesPerMadrasa(deps?.env);
  if (deps?.isPlatformAdmin || !madrasaId) {
    return { allowed: true, usedBytes: 0, quotaBytes };
  }

  try {
    const db = deps?.dbClient || (await createAdminClient());
    const { data, error } = await db
      .from("upload_usage")
      .select("bytes")
      .eq("madrasa_id", madrasaId)
      .in("provider", [...QUOTA_TRACKED_PROVIDERS]);

    if (error) {
      if (!isMissingTableError(error)) {
        console.warn("[upload-server] upload_usage quota query failed (fail-soft):", error.message);
      }
      return { allowed: true, usedBytes: 0, quotaBytes, failSoft: true };
    }

    let usedBytes = 0;
    for (const row of Array.isArray(data) ? data : []) {
      const b = Number((row as any)?.bytes || 0);
      if (Number.isFinite(b) && b > 0) usedBytes += b;
    }

    if (usedBytes + Math.max(0, incomingBytes) > quotaBytes) {
      return {
        allowed: false,
        usedBytes,
        quotaBytes,
        error:
          "আপনার প্রতিষ্ঠানের ছবি সংরক্ষণের কোটা পূর্ণ হয়ে গেছে। সীমা বাড়াতে কর্তৃপক্ষের সাথে যোগাযোগ করুন।",
      };
    }

    return { allowed: true, usedBytes, quotaBytes };
  } catch (err: any) {
    console.warn("[upload-server] checkMadrasaUploadQuota exception (fail-soft):", err?.message);
    return { allowed: true, usedBytes: 0, quotaBytes, failSoft: true };
  }
}

export async function recordUploadUsage(
  entry: {
    madrasaId?: string | null;
    userId?: string | null;
    uploadType: UploadType;
    path: string;
    bytes: number;
    provider: string;
  },
  deps?: { dbClient?: any }
): Promise<void> {
  if (!entry.madrasaId) return;
  try {
    const db = deps?.dbClient || (await createAdminClient());
    const { error } = await db.from("upload_usage").insert({
      madrasa_id: entry.madrasaId,
      user_id: entry.userId || null,
      upload_type: entry.uploadType,
      path: entry.path,
      bytes: Math.max(0, Math.trunc(entry.bytes)),
      provider: entry.provider,
    });
    if (error && !isMissingTableError(error)) {
      console.warn("[upload-server] upload_usage insert warning:", error.message);
    }
  } catch (err: any) {
    console.warn("[upload-server] recordUploadUsage exception (non-fatal):", err?.message);
  }
}

// =============================================================================
// Cloudflare R2 Integration — Native AWS SigV4 Fetch PutObject (Zero New Deps)
// =============================================================================

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  publicBaseUrl: string;
}

/**
 * Env-gated R2 configuration (Spec §4): if ANY of the 5 variables is missing,
 * returns `null` so R2 is never attempted and the fallback chain runs fail-soft.
 */
export function getR2Config(
  env: Record<string, string | undefined> = process.env
): R2Config | null {
  const accountId = (env.R2_ACCOUNT_ID || "").trim();
  const accessKeyId = (env.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (env.R2_SECRET_ACCESS_KEY || "").trim();
  const bucket = (env.R2_BUCKET || "").trim();
  const publicBaseUrl = (env.R2_PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");

  if (!accountId || !accessKeyId || !secretAccessKey || !bucket || !publicBaseUrl) {
    return null;
  }

  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    publicBaseUrl,
  };
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function encodeRfc3986Segment(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export function encodeCanonicalUriPath(rawPath: string): string {
  const normalized = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  return normalized
    .split("/")
    .map((seg) => (seg ? encodeRfc3986Segment(seg) : ""))
    .join("/");
}

export function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  const dateStamp = iso.slice(0, 10).replace(/-/g, "");
  const timeStamp = iso.slice(11, 19).replace(/:/g, "");
  return {
    dateStamp,
    amzDate: `${dateStamp}T${timeStamp}Z`,
  };
}

export interface AwsSigV4SignInput {
  method: string;
  host: string;
  path: string;
  queryString?: string;
  headers: Record<string, string>;
  payload: Buffer | string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service: string;
  now?: Date;
  /** Optional override for `x-amz-content-sha256` (e.g. "UNSIGNED-PAYLOAD" in test vectors). */
  payloadHashOverride?: string;
}

export interface AwsSigV4SignOutput {
  amzDate: string;
  dateStamp: string;
  payloadHash: string;
  canonicalRequest: string;
  stringToSign: string;
  signedHeaders: string;
  signature: string;
  authorization: string;
  headers: Record<string, string>;
}

/**
 * Pure AWS Signature Version 4 signer (RFC-compliant, verified against official AWS SigV4 test vectors).
 */
export function createAwsSigV4Signature(input: AwsSigV4SignInput): AwsSigV4SignOutput {
  const { amzDate, dateStamp } = formatAmzDate(input.now || new Date());
  const payloadHash = input.payloadHashOverride || sha256Hex(input.payload);

  const lowerHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers)) {
    lowerHeaders[k.toLowerCase().trim()] = String(v).trim().replace(/\s+/g, " ");
  }
  lowerHeaders["host"] = input.host.trim();
  lowerHeaders["x-amz-date"] = amzDate;
  if (!lowerHeaders["x-amz-content-sha256"]) {
    lowerHeaders["x-amz-content-sha256"] = payloadHash;
  }

  const sortedKeys = Object.keys(lowerHeaders).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${lowerHeaders[k]}\n`).join("");
  const signedHeaders = sortedKeys.join(";");
  const canonicalUri = encodeCanonicalUriPath(input.path);
  const canonicalQuery = input.queryString || "";

  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    lowerHeaders["x-amz-content-sha256"],
  ].join("\n");

  const credentialScope = `${dateStamp}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${input.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, input.region);
  const kService = hmacSha256(kRegion, input.service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = crypto
    .createHmac("sha256", kSigning)
    .update(stringToSign, "utf8")
    .digest("hex");

  const authorization = `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    amzDate,
    dateStamp,
    payloadHash: lowerHeaders["x-amz-content-sha256"],
    canonicalRequest,
    stringToSign,
    signedHeaders,
    signature,
    authorization,
    headers: {
      ...input.headers,
      "x-amz-date": amzDate,
      "x-amz-content-sha256": lowerHeaders["x-amz-content-sha256"],
      Authorization: authorization,
    },
  };
}

export const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

export async function uploadToCloudflareR2(
  params: {
    buffer: Buffer;
    objectPath: string;
    mimeType: string;
    config?: R2Config | null;
    now?: Date;
  },
  deps?: { fetchFn?: typeof fetch; env?: Record<string, string | undefined> }
): Promise<{ url: string; provider: "r2"; path: string } | null> {
  const cfg = params.config !== undefined ? params.config : getR2Config(deps?.env);
  if (!cfg) return null;

  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const cleanKey = params.objectPath.replace(/^\/+/, "");
  const requestPath = `/${cfg.bucket}/${cleanKey}`;
  const url = `https://${host}${encodeCanonicalUriPath(requestPath)}`;

  const signed = createAwsSigV4Signature({
    method: "PUT",
    host,
    path: requestPath,
    headers: {
      "Content-Type": params.mimeType,
      "Cache-Control": IMMUTABLE_CACHE_CONTROL,
      "Content-Disposition": "inline",
    },
    payload: params.buffer,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    region: "auto",
    service: "s3",
    now: params.now,
  });

  try {
    const fetchImpl = deps?.fetchFn || fetch;
    const res = await fetchImpl(url, {
      method: "PUT",
      headers: signed.headers,
      body: new Uint8Array(params.buffer),
      signal: AbortSignal.timeout(15000),
    });

    if (res.ok) {
      return {
        url: `${cfg.publicBaseUrl}/${cleanKey}`,
        provider: "r2",
        path: cleanKey,
      };
    }

    const errText = await res.text().catch(() => "");
    console.warn(
      `[upload-server] Cloudflare R2 PutObject failed (HTTP ${res.status}):`,
      errText.slice(0, 200)
    );
  } catch (err: any) {
    console.warn("[upload-server] Cloudflare R2 PutObject exception:", err?.message);
  }

  return null;
}

// =============================================================================
// Fallback Storage Chain (iili.io -> ImgBB -> Catbox -> Supabase Storage)
// =============================================================================

async function tryUploadIili(
  buffer: Buffer,
  deps?: { fetchFn?: typeof fetch; env?: Record<string, string | undefined> }
): Promise<string | null> {
  const env = deps?.env || process.env;
  const key = (env.FREEIMAGE_API_KEY || "").trim();
  if (!key) return null;

  try {
    const fetchImpl = deps?.fetchFn || fetch;
    const form = new URLSearchParams();
    form.append("key", key);
    form.append("action", "upload");
    form.append("source", buffer.toString("base64"));
    form.append("format", "json");

    const res = await fetchImpl("https://freeimage.host/api/1/upload", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      },
      body: form.toString(),
      signal: AbortSignal.timeout(10000),
    });

    if (res.ok) {
      const data = JSON.parse(await res.text());
      const url = data?.image?.url || data?.image?.display_url;
      if (url && typeof url === "string") return url;
    }
  } catch (err: any) {
    console.warn("[upload-server] iili.io upload warning:", err?.message);
  }
  return null;
}

async function tryUploadImgbb(
  buffer: Buffer,
  deps?: { fetchFn?: typeof fetch; env?: Record<string, string | undefined> }
): Promise<string | null> {
  const env = deps?.env || process.env;
  const key = (env.IMGBB_API_KEY || "").trim();
  if (!key) return null;

  try {
    const fetchImpl = deps?.fetchFn || fetch;
    const form = new URLSearchParams();
    form.append("key", key);
    form.append("image", buffer.toString("base64"));

    const res = await fetchImpl("https://api.imgbb.com/1/upload", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      },
      body: form.toString(),
      signal: AbortSignal.timeout(10000),
    });

    if (res.ok) {
      const data = JSON.parse(await res.text());
      const url = data?.data?.url || data?.data?.display_url;
      if (url && typeof url === "string") return url;
    }
  } catch (err: any) {
    console.warn("[upload-server] ImgBB upload warning:", err?.message);
  }
  return null;
}

async function tryUploadCatbox(
  buffer: Buffer,
  mimeType: string,
  ext: string,
  deps?: { fetchFn?: typeof fetch }
): Promise<string | null> {
  try {
    const fetchImpl = deps?.fetchFn || fetch;
    const form = new FormData();
    form.append("reqtype", "fileupload");
    form.append(
      "fileToUpload",
      new Blob([new Uint8Array(buffer)], { type: mimeType }),
      `upload.${ext}`
    );

    const res = await fetchImpl("https://catbox.moe/user/api.php", {
      method: "POST",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      },
      body: form,
      signal: AbortSignal.timeout(9000),
    });

    if (res.ok) {
      const text = (await res.text()).trim();
      if (text.startsWith("http://") || text.startsWith("https://")) {
        return text;
      }
    }
  } catch (err: any) {
    console.warn("[upload-server] Catbox upload warning:", err?.message);
  }
  return null;
}

async function tryUploadSupabaseStorage(
  params: {
    buffer: Buffer;
    objectPath: string;
    mimeType: string;
    type: UploadType;
    bucketOverride?: string;
  },
  deps?: { dbClient?: any }
): Promise<{ url: string; path: string } | null> {
  try {
    const admin = deps?.dbClient || (await createAdminClient());
    const bucketName =
      params.bucketOverride ||
      (params.type === "logo"
        ? "logos"
        : params.type === "signature"
          ? "signatures"
          : "assignments");

    try {
      await admin.storage.createBucket(bucketName, {
        public: true,
        fileSizeLimit: 1024 * 1024, // 1 MB hard bucket cap; never allows SVG
        allowedMimeTypes: ["image/webp", "image/png", "image/jpeg"],
      });
    } catch {
      // Bucket already exists
    }

    const { data, error } = await admin.storage
      .from(bucketName)
      .upload(params.objectPath, params.buffer, {
        contentType: params.mimeType,
        cacheControl: "31536000",
        upsert: true,
      });

    if (!error && data?.path) {
      const { data: pub } = admin.storage.from(bucketName).getPublicUrl(data.path);
      if (pub?.publicUrl) {
        return { url: pub.publicUrl, path: data.path };
      }
    }
  } catch (err: any) {
    console.warn("[upload-server] Supabase Storage upload warning:", err?.message);
  }
  return null;
}

// =============================================================================
// Unified Server Upload Pipeline (`/api/upload-image` + `/api/mobile/upload`)
// =============================================================================

export interface ServerImageUploadRequest {
  rawBuffer: Buffer;
  uploadType: UploadType;
  /** Tenant madrasa ID (`null` only for platform-admin uploads without a tenant). */
  madrasaId: string | null;
  userId?: string | null;
  clientIp?: string | null;
  isPublicAdmission?: boolean;
  isPlatformAdmin?: boolean;
  preferredProvider?: "auto" | "iili.io" | "imgbb";
  /** Optional Supabase fallback bucket override (e.g. `"madrasa-uploads"` for mobile parity). */
  supabaseBucketOverride?: string;
}

export interface ServerImageUploadSuccess {
  ok: true;
  url: string;
  provider: string;
  path: string;
  mimeType: string;
  bytes: number;
  width: number;
  height: number;
}

export interface ServerImageUploadDeps {
  dbClient?: any;
  fetchFn?: typeof fetch;
  env?: Record<string, string | undefined>;
  now?: Date;
  uuid?: string;
}

/**
 * Full server-side upload pipeline shared by web, public admission, and mobile routes:
 * 1. Rate limit check (60/hr madrasa, 30/hr user, 10/hr public admission IP; platform admin bypass)
 * 2. Magic-byte detection + sharp re-encode (strips EXIF/GPS, enforces exact type size cap)
 * 3. Per-madrasa quota check (`upload_usage`, strictly fail-soft)
 * 4. Canonical path `{madrasaId}/{type}/{yyyy}/{mm}/{uuid}.{ext}`
 * 5. Cloudflare R2 first (env-gated) -> fallback chain (iili.io -> ImgBB -> Catbox -> Supabase)
 * 6. Non-fatal `upload_usage` recording (NO `data:` URL fallback ever!)
 */
export async function handleServerImageUpload(
  req: ServerImageUploadRequest,
  deps?: ServerImageUploadDeps
): Promise<ServerImageUploadSuccess | UploadFailureResult> {
  const now = deps?.now || new Date();
  const type = normalizeUploadType(req.uploadType, "general");

  // 1. Rate limit
  const rate = checkUploadRateLimit({
    madrasaId: req.madrasaId,
    userId: req.userId,
    clientIp: req.clientIp,
    isPublicAdmission: req.isPublicAdmission,
    isPlatformAdmin: req.isPlatformAdmin,
    nowMs: now.getTime(),
  });
  if (!rate.allowed) {
    return {
      ok: false,
      status: 429,
      code: "RATE_LIMITED",
      error:
        rate.error ||
        "অতিরিক্ত ছবি আপলোডের অনুরোধ পাঠানো হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।",
    };
  }

  // 2. Magic-byte validation + sharp sanitization + strict target size guarantee
  const sanitized = await processAndSanitizeImage(req.rawBuffer, type);
  if (!sanitized.ok) {
    return sanitized;
  }

  // 3. Per-madrasa storage quota check (fail-soft when migration not yet applied)
  const quota = await checkMadrasaUploadQuota(req.madrasaId, sanitized.bytes, {
    dbClient: deps?.dbClient,
    env: deps?.env,
    isPlatformAdmin: req.isPlatformAdmin,
  });
  if (!quota.allowed) {
    return {
      ok: false,
      status: 507,
      code: "UPLOAD_QUOTA_EXCEEDED",
      error:
        quota.error ||
        "আপনার প্রতিষ্ঠানের ছবি সংরক্ষণের কোটা পূর্ণ হয়ে গেছে। কোটা বাড়াতে যোগাযোগ করুন।",
    };
  }

  // 4. Canonical object path (never trusts client filename)
  const scopeId = req.madrasaId || "platform";
  const objectPath = buildUploadObjectPath(scopeId, type, sanitized.ext, now, deps?.uuid);

  // 5. Storage provider chain: R2 first (when configured) -> iili.io / ImgBB -> Catbox -> Supabase
  let finalUrl: string | null = null;
  let finalProvider = "";
  let finalPath = objectPath;

  const r2Result = await uploadToCloudflareR2(
    {
      buffer: sanitized.buffer,
      objectPath,
      mimeType: sanitized.mimeType,
      now,
    },
    { fetchFn: deps?.fetchFn, env: deps?.env }
  );

  if (r2Result) {
    finalUrl = r2Result.url;
    finalProvider = "r2";
    finalPath = r2Result.path;
  }

  if (!finalUrl) {
    if (req.preferredProvider === "imgbb") {
      const imgbbUrl = await tryUploadImgbb(sanitized.buffer, {
        fetchFn: deps?.fetchFn,
        env: deps?.env,
      });
      if (imgbbUrl) {
        finalUrl = imgbbUrl;
        finalProvider = "ImgBB";
      } else {
        const iiliUrl = await tryUploadIili(sanitized.buffer, {
          fetchFn: deps?.fetchFn,
          env: deps?.env,
        });
        if (iiliUrl) {
          finalUrl = iiliUrl;
          finalProvider = "iili.io";
        }
      }
    } else {
      const iiliUrl = await tryUploadIili(sanitized.buffer, {
        fetchFn: deps?.fetchFn,
        env: deps?.env,
      });
      if (iiliUrl) {
        finalUrl = iiliUrl;
        finalProvider = "iili.io";
      } else {
        const imgbbUrl = await tryUploadImgbb(sanitized.buffer, {
          fetchFn: deps?.fetchFn,
          env: deps?.env,
        });
        if (imgbbUrl) {
          finalUrl = imgbbUrl;
          finalProvider = "ImgBB";
        }
      }
    }
  }

  if (!finalUrl) {
    const catboxUrl = await tryUploadCatbox(
      sanitized.buffer,
      sanitized.mimeType,
      sanitized.ext,
      { fetchFn: deps?.fetchFn }
    );
    if (catboxUrl) {
      finalUrl = catboxUrl;
      finalProvider = "Catbox";
    }
  }

  if (!finalUrl) {
    const supaRes = await tryUploadSupabaseStorage(
      {
        buffer: sanitized.buffer,
        objectPath,
        mimeType: sanitized.mimeType,
        type,
        bucketOverride: req.supabaseBucketOverride,
      },
      { dbClient: deps?.dbClient }
    );
    if (supaRes) {
      finalUrl = supaRes.url;
      finalProvider = "supabase";
      finalPath = supaRes.path;
    }
  }

  // Never fall back to storing base64 `data:` URLs in the database!
  if (!finalUrl) {
    return {
      ok: false,
      status: 503,
      code: "UPLOAD_PROVIDER_UNAVAILABLE",
      error:
        "ছবি সংরক্ষণ সার্ভিস এই মুহূর্তে পাওয়া যাচ্ছে না। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।",
    };
  }

  // 6. Record usage row (fail-soft)
  await recordUploadUsage(
    {
      madrasaId: req.madrasaId,
      userId: req.userId || null,
      uploadType: type,
      path: finalPath,
      bytes: sanitized.bytes,
      provider: finalProvider,
    },
    { dbClient: deps?.dbClient }
  );

  return {
    ok: true,
    url: finalUrl,
    provider: finalProvider,
    path: finalPath,
    mimeType: sanitized.mimeType,
    bytes: sanitized.bytes,
    width: sanitized.width,
    height: sanitized.height,
  };
}
