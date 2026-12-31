import { apiUrl } from "./api-url";
import {
  CLIENT_MAX_RAW_INPUT_BYTES,
  CLIENT_RAW_TOO_LARGE_MESSAGE_BN,
  formatUploadLimitErrorBn,
  getUploadTypeConfig,
  isSvgFilenameOrMime,
  normalizeUploadType,
  planClientCompressionPasses,
  SVG_REJECT_MESSAGE_BN,
  UNSUPPORTED_IMAGE_MESSAGE_BN,
  type UploadType,
} from "./upload-limits";

export type { UploadType };

export interface UploadResult {
  success: boolean;
  url?: string;
  provider?: string;
  error?: string;
}

export interface UploadImageOptions {
  preferredProvider?: "auto" | "iili.io" | "imgbb";
  /**
   * Public online admission identifier (madrasa slug / prefix / id).
   * Sent to `/api/upload-image` with `publicAdmission=1` so unauthenticated
   * applicants can upload their photo strictly within that tenant + IP rate limit.
   */
  publicAdmissionTenant?: string | null;
}

interface DecodedImageSource {
  drawable: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}

async function sniffIsSvgContent(file: File): Promise<boolean> {
  if (isSvgFilenameOrMime(file.name, file.type)) return true;
  try {
    const headBuf = await file.slice(0, 512).arrayBuffer();
    const text = new TextDecoder("utf-8", { fatal: false })
      .decode(headBuf)
      .replace(/^\uFEFF/, "")
      .trimStart()
      .toLowerCase();
    if (text.startsWith("<svg") || (text.startsWith("<?xml") && text.includes("<svg"))) {
      return true;
    }
  } catch {
    // ignore slice/decode error; image decoder will validate
  }
  return false;
}

async function decodeImageInBrowser(file: File): Promise<DecodedImageSource> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: "from-image",
      });
      return {
        drawable: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => {
          try {
            bitmap.close();
          } catch {
            // ignore
          }
        },
      };
    } catch {
      // Fallback below for older Safari/WebView builds that reject options or format
    }
  }

  return new Promise<DecodedImageSource>((resolve, reject) => {
    const img = new Image();
    const blobUrl = URL.createObjectURL(file);
    img.onload = () => {
      resolve({
        drawable: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup: () => URL.revokeObjectURL(blobUrl),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(blobUrl);
      reject(new Error("IMAGE_DECODE_FAILED"));
    };
    img.src = blobUrl;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob(
        (blob) => resolve(blob),
        mimeType,
        quality
      );
    } catch {
      resolve(null);
    }
  });
}

function canvasHasTransparency(ctx: CanvasRenderingContext2D, width: number, height: number): boolean {
  try {
    const data = ctx.getImageData(0, 0, width, height).data;
    // Sample stride so large logos check in <1ms without blocking UI
    const totalPixels = width * height;
    const pixelStep = Math.max(1, Math.floor(totalPixels / 16000));
    const byteStep = pixelStep * 4;
    for (let i = 3; i < data.length; i += byteStep) {
      if (data[i] < 250) {
        return true;
      }
    }
  } catch {
    // If tainted/unavailable, assume alpha may exist for logo/signature
    return true;
  }
  return false;
}

function extensionForMime(mime: string): string {
  if (mime === "image/webp") return ".webp";
  if (mime === "image/png") return ".png";
  return ".jpg";
}

export interface ClientCompressSuccess {
  ok: true;
  file: File;
  mimeType: string;
  width: number;
  height: number;
}

export interface ClientCompressFailure {
  ok: false;
  error: string;
}

/**
 * WhatsApp-style client-side image converter & target-size compressor (Spec §2):
 * - Rejects SVG & non-image files (never sends unvalidated original files).
 * - Decodes via `createImageBitmap(..., { imageOrientation: "from-image" })` so
 *   EXIF orientation is baked in and EXIF/GPS metadata is stripped on canvas draw.
 * - Iterates quality ladder [0.85..0.46] and up to 4 dimension shrink passes (0.8×)
 *   until output fits strictly within `UPLOAD_LIMITS[type].maxBytes`.
 * - Encodes WebP (fallback JPEG), preserving alpha transparency for logo/signature.
 */
export async function compressImageFile(
  file: File,
  rawType: UploadType = "general"
): Promise<ClientCompressSuccess | ClientCompressFailure> {
  if (!file) {
    return { ok: false, error: "কোনো ফাইল পাওয়া যায়নি।" };
  }

  if (await sniffIsSvgContent(file)) {
    return { ok: false, error: SVG_REJECT_MESSAGE_BN };
  }

  if (file.type && !file.type.toLowerCase().startsWith("image/")) {
    return { ok: false, error: UNSUPPORTED_IMAGE_MESSAGE_BN };
  }

  if (file.size > CLIENT_MAX_RAW_INPUT_BYTES) {
    return { ok: false, error: CLIENT_RAW_TOO_LARGE_MESSAGE_BN };
  }

  const type = normalizeUploadType(rawType, "general");
  const cfg = getUploadTypeConfig(type);

  let decoded: DecodedImageSource | null = null;
  try {
    decoded = await decodeImageInBrowser(file);
  } catch {
    return {
      ok: false,
      error: "ছবিটি পড়া যায়নি। অনুগ্রহ করে বৈধ JPG, PNG বা WebP ছবি নির্বাচন করুন।",
    };
  }

  try {
    if (!decoded.width || !decoded.height) {
      return {
        ok: false,
        error: "ছবিটির মাপ নির্ধারণ করা যায়নি। অন্য একটি ছবি নির্বাচন করুন।",
      };
    }

    const passes = planClientCompressionPasses(decoded.width, decoded.height, type);
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return {
        ok: false,
        error: "ব্রাউজারে ছবি কমপ্রেস করা সম্ভব হয়নি। অন্য ব্রাউজার দিয়ে চেষ্টা করুন।",
      };
    }

    let hasAlpha = false;
    if (cfg.preserveAlpha && passes.length > 0) {
      canvas.width = passes[0].width;
      canvas.height = passes[0].height;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(decoded.drawable, 0, 0, canvas.width, canvas.height);
      hasAlpha = canvasHasTransparency(ctx, canvas.width, canvas.height);
    }

    const keepAlpha = cfg.preserveAlpha && hasAlpha;
    let webpSupported: boolean | null = null;
    let bestBlob: Blob | null = null;
    let bestWidth = passes[0]?.width || decoded.width;
    let bestHeight = passes[0]?.height || decoded.height;

    const considerCandidate = (blob: Blob | null, w: number, h: number): boolean => {
      if (!blob || blob.size === 0) return false;
      if (!bestBlob || blob.size < bestBlob.size) {
        bestBlob = blob;
        bestWidth = w;
        bestHeight = h;
      }
      return blob.size <= cfg.maxBytes;
    };

    for (const pass of passes) {
      canvas.width = pass.width;
      canvas.height = pass.height;
      if (keepAlpha) {
        ctx.clearRect(0, 0, pass.width, pass.height);
      } else {
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, pass.width, pass.height);
      }
      ctx.drawImage(decoded.drawable, 0, 0, pass.width, pass.height);

      // Try WebP across the quality ladder first (smallest & supports alpha)
      if (webpSupported !== false) {
        for (const q of pass.qualities) {
          const blob = await canvasToBlob(canvas, "image/webp", q);
          if (webpSupported === null) {
            webpSupported = Boolean(blob && blob.type === "image/webp");
            if (!webpSupported) break;
          }
          if (blob && blob.type === "image/webp") {
            if (considerCandidate(blob, pass.width, pass.height)) {
              // For transparent logos/signatures, check if PNG is even smaller at this pass
              if (keepAlpha) {
                const pngBlob = await canvasToBlob(canvas, "image/png");
                considerCandidate(pngBlob, pass.width, pass.height);
              }
              const finalBlob = bestBlob!;
              const finalMime = finalBlob.type || "image/webp";
              const baseName = (file.name || "image").replace(/\.[^/.]+$/, "") || "image";
              return {
                ok: true,
                file: new File([finalBlob], `${baseName}${extensionForMime(finalMime)}`, {
                  type: finalMime,
                  lastModified: Date.now(),
                }),
                mimeType: finalMime,
                width: bestWidth,
                height: bestHeight,
              };
            }
          }
        }
      }

      if (keepAlpha) {
        // Transparent logo/signature fallback (or comparison) using PNG
        const pngBlob = await canvasToBlob(canvas, "image/png");
        if (considerCandidate(pngBlob, pass.width, pass.height)) {
          const finalBlob = bestBlob!;
          const finalMime = finalBlob.type || "image/png";
          const baseName = (file.name || "image").replace(/\.[^/.]+$/, "") || "image";
          return {
            ok: true,
            file: new File([finalBlob], `${baseName}${extensionForMime(finalMime)}`, {
              type: finalMime,
              lastModified: Date.now(),
            }),
            mimeType: finalMime,
            width: bestWidth,
            height: bestHeight,
          };
        }
      } else if (webpSupported === false) {
        // Browser cannot encode WebP -> JPEG fallback across quality ladder
        for (const q of pass.qualities) {
          const jpegBlob = await canvasToBlob(canvas, "image/jpeg", q);
          if (considerCandidate(jpegBlob, pass.width, pass.height)) {
            const finalBlob = bestBlob!;
            const finalMime = finalBlob.type || "image/jpeg";
            const baseName = (file.name || "image").replace(/\.[^/.]+$/, "") || "image";
            return {
              ok: true,
              file: new File([finalBlob], `${baseName}${extensionForMime(finalMime)}`, {
                type: finalMime,
                lastModified: Date.now(),
              }),
              mimeType: finalMime,
              width: bestWidth,
              height: bestHeight,
            };
          }
        }
      }
    }

    if (!bestBlob) {
      return {
        ok: false,
        error: "ছবি কমপ্রেস করা যায়নি। অনুগ্রহ করে অন্য একটি ছবি নির্বাচন করুন।",
      };
    }

    const finalBest: Blob = bestBlob;
    if (finalBest.size > cfg.maxBytes) {
      return {
        ok: false,
        error: formatUploadLimitErrorBn(type),
      };
    }

    const finalMime = finalBest.type || (keepAlpha ? "image/png" : "image/webp");
    const baseName = (file.name || "image").replace(/\.[^/.]+$/, "") || "image";
    return {
      ok: true,
      file: new File([finalBest], `${baseName}${extensionForMime(finalMime)}`, {
        type: finalMime,
        lastModified: Date.now(),
      }),
      mimeType: finalMime,
      width: bestWidth,
      height: bestHeight,
    };
  } finally {
    decoded.cleanup();
  }
}

/**
 * Compresses the image client-side to the type's strict target byte cap, then
 * uploads exclusively through `/api/upload-image` (server validation + R2 / fallback chain).
 * Never exposes third-party API keys to the browser and never returns a `data:` URL fallback.
 */
export async function uploadImageAuto(
  file: File,
  type: UploadType = "general",
  preferredProviderOrOptions: "auto" | "iili.io" | "imgbb" | UploadImageOptions = "auto"
): Promise<UploadResult> {
  if (!file) {
    return { success: false, error: "কোনো ফাইল পাওয়া যায়নি।" };
  }

  const normalizedType = normalizeUploadType(type, "general");
  const opts: UploadImageOptions =
    typeof preferredProviderOrOptions === "string"
      ? { preferredProvider: preferredProviderOrOptions }
      : preferredProviderOrOptions || {};
  const preferredProvider = opts.preferredProvider || "auto";

  // 1. Strict client-side WhatsApp-style compression & format conversion
  const compressed = await compressImageFile(file, normalizedType);
  if (!compressed.ok) {
    return { success: false, error: compressed.error };
  }

  // 2. Always upload via our own server endpoint (`/api/upload-image`)
  try {
    const formData = new FormData();
    formData.append("file", compressed.file);
    formData.append("type", normalizedType);
    formData.append("provider", preferredProvider);
    if (opts.publicAdmissionTenant) {
      formData.append("publicAdmission", "1");
      formData.append("madrasaIdentifier", opts.publicAdmissionTenant);
    }

    const res = await fetch(apiUrl("/api/upload-image"), {
      method: "POST",
      body: formData,
      signal: AbortSignal.timeout(25000),
    });

    const text = await res.text();
    let data: any = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }

    if (res.ok && data?.success && typeof data?.url === "string" && !data.url.startsWith("data:")) {
      return {
        success: true,
        url: data.url,
        provider: data.provider || "r2",
      };
    }

    return {
      success: false,
      error:
        (typeof data?.error === "string" && data.error.trim()) ||
        "ছবি আপলোড করা যায়নি। কিছুক্ষণ পর আবার চেষ্টা করুন।",
    };
  } catch (serverErr: any) {
    console.warn("Image upload error:", serverErr);
    return {
      success: false,
      error:
        serverErr?.name === "TimeoutError"
          ? "ছবি আপলোড হতে বেশি সময় লাগছে। ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।"
          : "ছবি সার্ভারে আপলোড করা যায়নি। ইন্টারনেট কানেকশন চেক করে আবার চেষ্টা করুন।",
    };
  }
}
