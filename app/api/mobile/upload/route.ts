import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
  resolveAbsoluteUrl,
} from "@/lib/mobile-api";
import {
  normalizeUploadType,
  SERVER_MAX_INCOMING_BYTES,
} from "@/lib/upload-limits";
import {
  decodeBase64ImagePayload,
  extractClientIpFromHeaders,
  handleServerImageUpload,
} from "@/lib/upload-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    requireWrite: false,
    allowPortalRoles: true,
  });
  if (!auth.ok) return auth.response;

  try {
    let rawBuffer: Buffer | null = null;
    let rawType: unknown = "general";
    let rawProvider: unknown = "auto";
    const contentType = req.headers.get("content-type") || "";

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const file = formData.get("file");
      rawType = formData.get("type") ?? rawType;
      rawProvider = formData.get("provider") ?? rawProvider;

      if (!file || typeof file === "string") {
        return mobileError("file ফিল্ড আবশ্যক।", 400, "VALIDATION_ERROR");
      }
      if (file.size === 0) {
        return mobileError("ফাইলটি খালি। অনুগ্রহ করে বৈধ ছবি নির্বাচন করুন।", 400, "VALIDATION_ERROR");
      }
      if (file.size > SERVER_MAX_INCOMING_BYTES) {
        return mobileError("ফাইলের সাইজ ৮ MB-এর বেশি হতে পারবে না।", 413, "FILE_TOO_LARGE");
      }
      rawBuffer = Buffer.from(await file.arrayBuffer());
    } else {
      const body = await req.json().catch(() => null);
      if (!body || typeof body !== "object") {
        return mobileError("অবৈধ JSON অনুরোধ।", 400, "INVALID_BODY");
      }
      rawType = (body as any).type ?? rawType;
      rawProvider = (body as any).provider ?? rawProvider;
      const raw = String((body as any).imageBase64 || (body as any).image || "");
      if (!raw) {
        return mobileError("imageBase64 বা multipart file আবশ্যক।", 400, "VALIDATION_ERROR");
      }
      const decoded = decodeBase64ImagePayload(raw);
      if (!decoded.ok) {
        return mobileError(decoded.error, decoded.status, decoded.code);
      }
      rawBuffer = decoded.buffer;
    }

    const isPlatformAdmin = (auth.ctx.userRow as any)?.is_platform_admin === true;
    const preferredProvider =
      String(rawProvider || "").trim().toLowerCase() === "imgbb"
        ? "imgbb"
        : String(rawProvider || "").trim().toLowerCase() === "iili.io"
          ? "iili.io"
          : "auto";

    const result = await handleServerImageUpload(
      {
        rawBuffer,
        uploadType: normalizeUploadType(rawType, "general"),
        madrasaId: auth.ctx.madrasaId,
        userId: auth.ctx.userId,
        clientIp: extractClientIpFromHeaders(req.headers),
        isPlatformAdmin,
        preferredProvider,
        supabaseBucketOverride: "madrasa-uploads",
      },
      { dbClient: auth.adminClient }
    );

    if (!result.ok) {
      return mobileError(result.error, result.status, result.code);
    }

    const fullUrl = resolveAbsoluteUrl(result.url, req);

    return mobileSuccess(
      { url: fullUrl, path: result.path, mime_type: result.mimeType },
      "ফাইল সফলভাবে আপলোড হয়েছে।",
      undefined,
      201
    );
  } catch (err: any) {
    console.error("[mobile/upload] unexpected error:", err);
    return mobileError("ছবি আপলোড ব্যর্থ হয়েছে।", 500, "INTERNAL_ERROR");
  }
}
