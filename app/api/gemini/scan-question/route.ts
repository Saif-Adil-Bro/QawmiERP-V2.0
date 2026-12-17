import { NextRequest, NextResponse } from "next/server";
import { writeGuard } from "@/lib/action-authorization";

export const maxDuration = 60; // Allow sufficient time for vision OCR

const ALLOWED_IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const MAX_DECODED_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const RATE_LIMIT_MAX_REQUESTS = 20;

const scanRateBuckets = new Map<string, number[]>();

function checkScanRateLimit(bucketKey: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const recent = (scanRateBuckets.get(bucketKey) || []).filter((ts) => ts > cutoff);
  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    const oldest = recent[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000));
    scanRateBuckets.set(bucketKey, recent);
    return { allowed: false, retryAfterSec };
  }
  recent.push(now);
  scanRateBuckets.set(bucketKey, recent);
  return { allowed: true, retryAfterSec: 0 };
}

export async function POST(req: NextRequest) {
  try {
    const authz = await writeGuard("questions");
    if (!authz.allowed) {
      const status = authz.errorCode === "UNAUTHENTICATED" ? 401 : 403;
      return NextResponse.json(
        { error: status === 401 ? "অননুমোদিত অ্যাক্সেস।" : "প্রশ্ন স্ক্যান করার অনুমতি নেই।" },
        { status }
      );
    }

    const bucketKey = `${authz.madrasaId}:${authz.userId}`;
    const rate = checkScanRateLimit(bucketKey);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "অতিরিক্ত অনুরোধের কারণে সাময়িকভাবে সীমাবদ্ধ করা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।" },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
      );
    }

    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "অবৈধ অনুরোধ ফরম্যাট।" }, { status: 400 });
    }

    const { imageBase64, mimeType = "image/jpeg", madrasaName } = body || {};

    if (!imageBase64 || typeof imageBase64 !== "string") {
      return NextResponse.json(
        { error: "কোনো ছবি পাওয়া যায়নি। অনুগ্রহ করে একটি প্রশ্নের ছবি আপলোড করুন।" },
        { status: 400 }
      );
    }

    // Extract MIME from data URL if present, otherwise use declared mimeType
    const dataUrlMatch = imageBase64.match(/^data:([^;]+);base64,/i);
    const resolvedMimeType = String(dataUrlMatch?.[1] || mimeType || "image/jpeg")
      .trim()
      .toLowerCase();

    if (!ALLOWED_IMAGE_MIME_TYPES.has(resolvedMimeType)) {
      return NextResponse.json(
        { error: "শুধুমাত্র JPEG, PNG বা WebP ফরম্যাটের ছবি গ্রহণযোগ্য।" },
        { status: 400 }
      );
    }

    const cleanBase64 = imageBase64.replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "").trim();
    if (!cleanBase64 || !/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
      return NextResponse.json({ error: "ছবির ডাটা সঠিক নয়।" }, { status: 400 });
    }

    const estimatedBytes = Math.floor((cleanBase64.length * 3) / 4);
    if (estimatedBytes > MAX_DECODED_IMAGE_BYTES) {
      return NextResponse.json(
        { error: "ছবির আকার সর্বোচ্চ ৮ মেগাবাইটের মধ্যে হতে হবে।" },
        { status: 413 }
      );
    }

    const apiKey = (process.env.OPENROUTER_API_KEY || "").trim();
    if (!apiKey) {
      return NextResponse.json(
        {
          error: "এআই স্ক্যানার সার্ভিস বর্তমানে কনফিগার করা নেই। অনুগ্রহ করে প্রশাসকের সাথে যোগাযোগ করুন।",
          isMissingApiKey: true,
        },
        { status: 503 }
      );
    }

    const safeMadrasaName = String(madrasaName || "কওমি মাদরাসা")
      .replace(/[\r\n"\\]/g, " ")
      .trim()
      .slice(0, 120);

    const promptText = `You are an expert Qawmi Madrasa Examination Paper Digitizer, Arabic Calligraphy Specialist, and high-precision Optical Character Recognition (OCR) Engine.

TASK: Carefully read the entire uploaded question paper image (printed or handwritten) and transcribe EVERY visible word, question, sub-question, mark, header, and table verbatim into the exact JSON schema below.

STRICT ACCURACY RULES:
1. Verbatim Transcription: Do NOT summarize, skip, paraphrase, or invent any question or text. Extract every line in exact reading order.
2. Bengali & Urdu Script: Preserve exact Bengali spelling, punctuation, and Bengali numerals (০-৯), as well as Urdu words if present.
3. Arabic & Quranic/Hadith Text: Preserve full Tashkeel / Harakat (َ ِ ُ ْ ّ ً ٍ ٌ ٰ) and exact Uthmani/Arabic spelling. If a question has an Arabic verse/hadith/phrase alongside Bengali instructions, put the Arabic part in "arabicText" (or keep inline if short) and do NOT duplicate it unnecessarily. If there is no Arabic text, set "arabicText": null.
4. Sub-questions: Extract all subdivisions (ক, খ, গ, ঘ, ১, ২, ৩, أ, ب, ج, etc.) in "subQuestions" with their exact labels, text, and marks.
5. Tables / Matching Columns: If there is a table or matching column (e.g., ক-স্তম্ভ ও খ-স্তম্ভ), reconstruct all headers and rows faithfully in "table". If a question has NO table, set "table": null.
6. Header Metadata: Extract Madrasa name, Exam name (সাময়িক/বার্ষিক/নেহায়ী), Subject (বিষয়), Class/Jamat (জামাত), Time (সময়), Full Marks (পূর্ণমান). If not visible in the image, use "${safeMadrasaName || "কওমি মাদরাসা"}" for madrasaName and "" for missing fields.
7. Marks: Extract exact marks for each question and sub-question (e.g. "১০", "৫", "২").

Return ONLY a valid JSON object matching this exact schema (no markdown, no explanation):
{
  "header": {
    "madrasaName": "string",
    "examName": "string",
    "subject": "string",
    "className": "string",
    "time": "string",
    "totalMarks": "string",
    "bismillahText": "بِسْمِ اللَّهِ الرَّحْمٰنِ الرَّحِيمِ"
  },
  "generalInstructions": "string",
  "questions": [
    {
      "id": "1",
      "questionNo": "১",
      "marks": "১০",
      "questionText": "string",
      "arabicText": "string or null",
      "subQuestions": [
        {
          "label": "ক",
          "text": "string",
          "marks": "২"
        }
      ],
      "table": null
    }
  ],
  "rawSummary": "string"
}`;

    const endpoint = "https://openrouter.ai/api/v1/chat/completions";

    const headers = {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
      "X-Title": "QawmiERP Question Scanner",
    };

    const candidateModels = [
      "google/gemma-4-26b-a4b-it:free",
      "google/gemma-4-31b-it:free",
      "nvidia/nemotron-3.5-super-vl:free",
      "openrouter/free",
    ];

    const extractTextFromResponse = (responseJson: any): string | undefined => {
      const msg = responseJson?.choices?.[0]?.message;
      const rawContent = msg?.content;
      let text = Array.isArray(rawContent)
        ? rawContent.map((part: any) => (typeof part?.text === "string" ? part.text : "")).join("")
        : typeof rawContent === "string"
          ? rawContent
          : "";

      if (!text.trim() && typeof msg?.reasoning === "string" && msg.reasoning.includes("{")) {
        text = msg.reasoning;
      }
      return text.trim() || undefined;
    };

    const parseJsonFromText = (responseText: string) => {
      const cleaned = responseText
        .replace(/^```(?:json|html)?\s*/i, "")
        .replace(/\s*```$/i, "")
        .replace(/```(?:json|html)?/gi, "")
        .replace(/```/g, "")
        .trim();

      try {
        return JSON.parse(cleaned);
      } catch {
        const firstBrace = cleaned.indexOf("{");
        const lastBrace = cleaned.lastIndexOf("}");
        if (firstBrace !== -1 && lastBrace > firstBrace) {
          return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
        }
        throw new Error("Invalid JSON");
      }
    };

    for (const modelId of candidateModels) {
      try {
        const apiResponse = await fetch(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: modelId,
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: promptText },
                  {
                    type: "image_url",
                    image_url: { url: `data:${resolvedMimeType};base64,${cleanBase64}` },
                  },
                ],
              },
            ],
            temperature: 0.05,
            max_tokens: 8192,
          }),
        });

        if (!apiResponse.ok) {
          console.warn(`AI Question Scanner model ${modelId} failed with HTTP ${apiResponse.status}`);
          if (apiResponse.status === 401 || apiResponse.status === 403) {
            return NextResponse.json(
              { error: "এআই স্ক্যানার সার্ভিস অনুমোদনে সমস্যা হয়েছে। অনুগ্রহ করে প্রশাসকের সাথে যোগাযোগ করুন।" },
              { status: 503 }
            );
          }
          continue;
        }

        const responseJson = await apiResponse.json();
        if (responseJson?.error) {
          console.warn(`AI Question Scanner model ${modelId} returned error object`);
          continue;
        }

        const responseText = extractTextFromResponse(responseJson);
        if (!responseText) {
          console.warn(`AI Question Scanner model ${modelId} returned empty content`);
          continue;
        }

        try {
          const parsedData = parseJsonFromText(responseText);
          return NextResponse.json({
            success: true,
            data: parsedData,
          });
        } catch {
          console.warn(`AI Question Scanner model ${modelId} returned non-JSON output`);
          continue;
        }
      } catch (fetchErr: any) {
        console.warn(`AI Question Scanner model ${modelId} threw network error:`, fetchErr?.message);
      }
    }

    return NextResponse.json(
      {
        error:
          "এআই থেকে কোনো উত্তর পাওয়া যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন অথবা নিচের PaddleOCR ইঞ্জিন ব্যবহার করুন।",
      },
      { status: 502 }
    );
  } catch (error: any) {
    console.error("AI Question Scanner error:", error);
    return NextResponse.json(
      {
        error: "ছবি প্রসেস করার সময় ত্রুটি ঘটেছে। অনুগ্রহ করে ছবির স্বচ্ছতা নিশ্চিত করে পুনরায় চেষ্টা করুন।",
      },
      { status: 500 }
    );
  }
}
