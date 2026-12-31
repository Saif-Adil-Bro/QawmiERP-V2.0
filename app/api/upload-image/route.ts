import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, createClient, getAuthUser } from "@/lib/supabase/server";
import { checkMadrasaPlatformAccess } from "@/lib/platform-admin-server";
import { resolveMadrasaForAdmission } from "@/lib/madrasa-resolver";
import {
  normalizeUploadType,
  SERVER_MAX_INCOMING_BYTES,
  type UploadType,
} from "@/lib/upload-limits";
import {
  checkUploadSubscriptionAccess,
  decodeBase64ImagePayload,
  extractClientIpFromHeaders,
  handleServerImageUpload,
} from "@/lib/upload-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface ParsedUploadPayload {
  rawBuffer: Buffer;
  uploadType: UploadType;
  isPublicAdmission: boolean;
  madrasaIdentifier: string | null;
}

async function parseUploadRequest(
  req: NextRequest
): Promise<
  | { ok: true; data: ParsedUploadPayload }
  | { ok: false; status: number; code: string; error: string }
> {
  const contentType = req.headers.get("content-type") || "";
  let uploadTypeRaw: unknown = "general";
  let publicAdmissionRaw: unknown = false;
  let madrasaIdentifierRaw: unknown = null;
  let rawBuffer: Buffer | null = null;

  const extractFromFormData = async (formData: FormData) => {
    const file = formData.get("file");
    const base64Field = formData.get("imageBase64") || formData.get("image");
    uploadTypeRaw = formData.get("type") ?? uploadTypeRaw;
    publicAdmissionRaw = formData.get("publicAdmission") ?? publicAdmissionRaw;
    madrasaIdentifierRaw =
      formData.get("madrasaIdentifier") ||
      formData.get("madrasa") ||
      madrasaIdentifierRaw;

    if (file && typeof file !== "string") {
      if (file.size > SERVER_MAX_INCOMING_BYTES) {
        return {
          ok: false as const,
          status: 413,
          code: "FILE_TOO_LARGE",
          error: "ইনকামিং ছবির সাইজ সর্বোচ্চ ৮ MB হতে পারবে।",
        };
      }
      if (file.size === 0) {
        return {
          ok: false as const,
          status: 400,
          code: "VALIDATION_ERROR",
          error: "ফাইলটি খালি। অনুগ্রহ করে বৈধ ছবি নির্বাচন করুন।",
        };
      }
      rawBuffer = Buffer.from(await file.arrayBuffer());
      return { ok: true as const };
    }

    if (typeof base64Field === "string" && base64Field.trim()) {
      const decoded = decodeBase64ImagePayload(base64Field);
      if (!decoded.ok) return decoded;
      rawBuffer = decoded.buffer;
      return { ok: true as const };
    }

    return {
      ok: false as const,
      status: 400,
      code: "VALIDATION_ERROR",
      error: "কোনো ছবি পাওয়া যায়নি।",
    };
  };

  if (contentType.includes("multipart/form-data")) {
    try {
      const formData = await req.formData();
      const parsed = await extractFromFormData(formData);
      if (!parsed.ok) return parsed;
    } catch {
      return {
        ok: false,
        status: 400,
        code: "INVALID_BODY",
        error: "আপলোড ফর্ম ডেটা পড়া যায়নি।",
      };
    }
  } else {
    try {
      const body = await req.json();
      uploadTypeRaw = body?.type ?? uploadTypeRaw;
      publicAdmissionRaw = body?.publicAdmission ?? publicAdmissionRaw;
      madrasaIdentifierRaw =
        body?.madrasaIdentifier || body?.madrasa || madrasaIdentifierRaw;

      const base64Input = String(body?.imageBase64 || body?.image || "");
      const decoded = decodeBase64ImagePayload(base64Input);
      if (!decoded.ok) return decoded;
      rawBuffer = decoded.buffer;
    } catch {
      try {
        const formData = await req.formData();
        const parsed = await extractFromFormData(formData);
        if (!parsed.ok) return parsed;
      } catch {
        return {
          ok: false,
          status: 400,
          code: "INVALID_BODY",
          error: "অবৈধ আপলোড অনুরোধ।",
        };
      }
    }
  }

  if (!rawBuffer || rawBuffer.length === 0) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_ERROR",
      error: "কোনো ছবি পাওয়া যায়নি।",
    };
  }

  const isPublicAdmission =
    publicAdmissionRaw === true ||
    publicAdmissionRaw === "1" ||
    publicAdmissionRaw === "true";

  return {
    ok: true,
    data: {
      rawBuffer,
      uploadType: normalizeUploadType(uploadTypeRaw, "general"),
      isPublicAdmission,
      madrasaIdentifier:
        typeof madrasaIdentifierRaw === "string" && madrasaIdentifierRaw.trim()
          ? madrasaIdentifierRaw.trim()
          : null,
    },
  };
}

export async function POST(req: NextRequest) {
  try {
    const parsed = await parseUploadRequest(req);
    if (!parsed.ok) {
      return NextResponse.json(
        { success: false, error: parsed.error, code: parsed.code },
        { status: parsed.status }
      );
    }

    const { rawBuffer, uploadType, isPublicAdmission, madrasaIdentifier } = parsed.data;

    const clientIp = extractClientIpFromHeaders(req.headers);
    const adminClient = await createAdminClient();

    // 1. Resolve authentication & tenant scope (authenticated user OR explicitly tagged public admission)
    const supabase = await createClient();
    const user = await getAuthUser(supabase);

    let madrasaId: string | null = null;
    let userId: string | null = null;
    let isPlatformAdmin = false;
    let effectivePublicAdmission = false;

    if (user) {
      userId = user.id;
      const { data: userRow } = await adminClient
        .from("users")
        .select("id, madrasa_id, role, is_platform_admin")
        .eq("id", user.id)
        .maybeSingle();

      isPlatformAdmin = (userRow as any)?.is_platform_admin === true;
      madrasaId = userRow?.madrasa_id ? String(userRow.madrasa_id) : null;

      if (!isPlatformAdmin && !madrasaId) {
        return NextResponse.json(
          {
            success: false,
            error: "আপনার অ্যাকাউন্টের সাথে কোনো প্রতিষ্ঠান যুক্ত নেই।",
            code: "NO_MADRASA",
          },
          { status: 403 }
        );
      }

      if (!isPlatformAdmin && madrasaId) {
        const [access, subAccess] = await Promise.all([
          checkMadrasaPlatformAccess(madrasaId, adminClient),
          checkUploadSubscriptionAccess(
            {
              madrasaId,
              isPlatformAdmin: false,
              isPublicAdmission: false,
              userRole: (userRow as any)?.role ?? null,
            },
            { dbClient: adminClient }
          ),
        ]);
        if (!access.allowed) {
          return NextResponse.json(
            {
              success: false,
              error: access.message || "এই প্রতিষ্ঠানের অ্যাকাউন্ট সক্রিয় নয়।",
              code: access.code || "MADRASA_SUSPENDED",
            },
            { status: 403 }
          );
        }
        if (!subAccess.allowed) {
          return NextResponse.json(
            {
              success: false,
              error: subAccess.error,
              code: subAccess.code,
            },
            { status: subAccess.status }
          );
        }
      }
    } else if (isPublicAdmission) {
      // Public online admission photo path: strictly profile/general, verified active madrasa + strict IP limit
      if (uploadType !== "profile" && uploadType !== "general") {
        return NextResponse.json(
          {
            success: false,
            error: "পাবলিক ভর্তি ফরমে শুধু শিক্ষার্থীর ছবি আপলোড করা যাবে।",
            code: "FORBIDDEN",
          },
          { status: 403 }
        );
      }
      if (!madrasaIdentifier) {
        return NextResponse.json(
          {
            success: false,
            error: "ছবি আপলোডের আগে অনুগ্রহ করে মাদরাসা নির্বাচন করুন।",
            code: "VALIDATION_ERROR",
          },
          { status: 400 }
        );
      }

      const resolved = await resolveMadrasaForAdmission(madrasaIdentifier, {
        allowFallback: false,
      });
      if (!resolved?.selectedMadrasa?.id) {
        return NextResponse.json(
          {
            success: false,
            error: "নির্বাচিত মাদরাসাটি পাওয়া যায়নি।",
            code: "MADRASA_NOT_FOUND",
          },
          { status: 404 }
        );
      }

      const [access, subAccess] = await Promise.all([
        checkMadrasaPlatformAccess(resolved.selectedMadrasa.id, adminClient),
        checkUploadSubscriptionAccess(
          {
            madrasaId: resolved.selectedMadrasa.id,
            isPlatformAdmin: false,
            isPublicAdmission: true,
          },
          { dbClient: adminClient }
        ),
      ]);
      if (!access.allowed) {
        return NextResponse.json(
          {
            success: false,
            error: "এই মাদরাসার অনলাইন ভর্তি আপাতত বন্ধ আছে।",
            code: access.code || "MADRASA_SUSPENDED",
          },
          { status: 403 }
        );
      }
      if (!subAccess.allowed) {
        return NextResponse.json(
          {
            success: false,
            error: subAccess.error,
            code: subAccess.code,
          },
          { status: subAccess.status }
        );
      }

      madrasaId = String(resolved.selectedMadrasa.id);
      effectivePublicAdmission = true;
    } else {
      return NextResponse.json(
        { success: false, error: "অননুমোদিত অ্যাক্সেস।", code: "UNAUTHORIZED" },
        { status: 401 }
      );
    }

    // 2. Delegate to shared server upload security & platform-configured storage core
    const result = await handleServerImageUpload(
      {
        rawBuffer,
        uploadType,
        madrasaId,
        userId,
        clientIp,
        isPublicAdmission: effectivePublicAdmission,
        isPlatformAdmin,
      },
      { dbClient: adminClient }
    );

    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: result.error, code: result.code },
        { status: result.status }
      );
    }

    return NextResponse.json({
      success: true,
      provider: result.provider,
      url: result.url,
      ...(result.storageWarning ? { storageWarning: result.storageWarning } : {}),
    });
  } catch (error: any) {
    console.error("Image upload handler error:", error);
    return NextResponse.json(
      {
        success: false,
        error: "ছবি আপলোড ব্যর্থ হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।",
        code: "INTERNAL_ERROR",
      },
      { status: 500 }
    );
  }
}
