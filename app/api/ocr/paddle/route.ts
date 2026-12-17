import { NextRequest, NextResponse } from "next/server";
import { writeGuard } from "@/lib/action-authorization";

export const maxDuration = 60;

const ALLOWED_IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 20;

const ocrRateBuckets = new Map<string, number[]>();

function checkOcrRateLimit(bucketKey: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const recent = (ocrRateBuckets.get(bucketKey) || []).filter((ts) => ts > cutoff);
  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    const oldest = recent[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000));
    ocrRateBuckets.set(bucketKey, recent);
    return { allowed: false, retryAfterSec };
  }
  recent.push(now);
  ocrRateBuckets.set(bucketKey, recent);
  return { allowed: true, retryAfterSec: 0 };
}

export async function POST(req: NextRequest) {
  try {
    const authz = await writeGuard("questions");
    if (!authz.allowed) {
      const status = authz.errorCode === "UNAUTHENTICATED" ? 401 : 403;
      return NextResponse.json(
        { error: status === 401 ? "অননুমোদিত অ্যাক্সেস।" : "প্রশ্ন OCR ব্যবহারের অনুমতি নেই।" },
        { status }
      );
    }

    const bucketKey = `${authz.madrasaId}:${authz.userId}`;
    const rate = checkOcrRateLimit(bucketKey);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "অতিরিক্ত অনুরোধের কারণে সাময়িকভাবে সীমাবদ্ধ করা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।" },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
      );
    }

    const incomingForm = await req.formData();
    const file = incomingForm.get("file");
    const rawLang = incomingForm.get("lang");
    const lang = typeof rawLang === "string" && ["bn", "ar", "en"].includes(rawLang) ? rawLang : "bn";

    if (!file || !(file instanceof Blob)) {
      return NextResponse.json(
        { error: "কোনো ছবি পাওয়া যায়নি। অনুগ্রহ করে একটি প্রশ্নের ছবি আপলোড করুন।" },
        { status: 400 }
      );
    }

    const mime = String(file.type || "").trim().toLowerCase();
    if (!mime || !ALLOWED_IMAGE_MIME_TYPES.has(mime)) {
      return NextResponse.json(
        { error: "শুধুমাত্র JPEG, PNG বা WebP ফরম্যাটের ছবি গ্রহণযোগ্য।" },
        { status: 400 }
      );
    }
    if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: "ছবির আকার সর্বোচ্চ ১০ মেগাবাইটের মধ্যে হতে হবে।" },
        { status: 413 }
      );
    }

    const paddleUrl = (process.env.PADDLE_OCR_URL || "http://127.0.0.1:8000/scan-question").trim();

    const forwardForm = new FormData();
    forwardForm.append("file", file, (file as File).name || "question.jpg");
    forwardForm.append("lang", lang);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 55000);

    let ocrResponse: Response;
    try {
      ocrResponse = await fetch(paddleUrl, {
        method: "POST",
        body: forwardForm,
        signal: controller.signal,
      });
    } catch (connErr: any) {
      clearTimeout(timeoutId);
      const isTimeout = connErr?.name === "AbortError";
      console.error("PaddleOCR service unreachable:", connErr?.message || connErr);
      return NextResponse.json(
        {
          error: isTimeout
            ? "OCR সার্ভিস থেকে সাড়া পেতে বেশি সময় লাগছে। অনুগ্রহ করে আবার চেষ্টা করুন।"
            : "OCR সার্ভিস বর্তমানে উপলব্ধ নয়। অনুগ্রহ করে কিছুক্ষণ পর চেষ্টা করুন।",
          isServiceUnreachable: true,
        },
        { status: 503 }
      );
    } finally {
      clearTimeout(timeoutId);
    }

    if (!ocrResponse.ok) {
      console.error(`PaddleOCR HTTP ${ocrResponse.status}`);
      return NextResponse.json(
        { error: "OCR সার্ভিস ছবিটি প্রসেস করতে পারেনি। অনুগ্রহ করে আবার চেষ্টা করুন।" },
        { status: 502 }
      );
    }

    const data = await ocrResponse.json();
    const fullText = typeof data?.full_text === "string" ? data.full_text : "";

    if (!fullText.trim()) {
      return NextResponse.json(
        { error: "ছবি থেকে কোনো লেখা শনাক্ত করা যায়নি। অনুগ্রহ করে আরও স্পষ্ট ছবি দিয়ে চেষ্টা করুন।" },
        { status: 422 }
      );
    }

    return NextResponse.json({
      success: true,
      lang: data?.lang || lang,
      full_text: fullText,
      lines: Array.isArray(data?.lines) ? data.lines : [],
    });
  } catch (err: any) {
    console.error("PaddleOCR proxy error:", err);
    return NextResponse.json(
      { error: "OCR প্রসেসিংয়ে সমস্যা হয়েছে।" },
      { status: 500 }
    );
  }
}
