import { NextRequest, NextResponse } from "next/server";
import { executeDataRestore } from "@/app/actions/backup";
import { createClient, getAuthUser } from "@/lib/supabase/server";
import { writeGuard } from "@/lib/action-authorization";
import { MAX_BACKUP_BYTES } from "@/lib/backup-modules";

export const maxDuration = 120;
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) {
      return NextResponse.json(
        { success: false, message: "অননুমোদিত অ্যাক্সেস। অনুগ্রহ করে লগইন করুন।" },
        { status: 401 }
      );
    }

    const authz = await writeGuard("backup");
    if (!authz.allowed) {
      return NextResponse.json(
        { success: false, message: authz.error || "ব্যাকআপ রিস্টোর করার অনুমতি নেই।" },
        { status: 403 }
      );
    }

    const contentLengthHeader = Number(req.headers.get("content-length") || 0);
    if (Number.isFinite(contentLengthHeader) && contentLengthHeader > MAX_BACKUP_BYTES) {
      return NextResponse.json(
        { success: false, message: "ব্যাকআপ ফাইলের আকার ২৫ মেগাবাইটের বেশি হতে পারবে না।" },
        { status: 413 }
      );
    }

    const rawText = await req.text();
    if (!rawText || Buffer.byteLength(rawText, "utf8") > MAX_BACKUP_BYTES) {
      return NextResponse.json(
        {
          success: false,
          message: !rawText
            ? "কোনো বৈধ ব্যাকআপ পে-লোড পাওয়া যায়নি।"
            : "ব্যাকআপ ফাইলের আকার ২৫ মেগাবাইটের বেশি হতে পারবে না।",
        },
        { status: !rawText ? 400 : 413 }
      );
    }

    let body: any;
    try {
      body = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        { success: false, message: "অবৈধ JSON ব্যাকআপ পে-লোড।" },
        { status: 400 }
      );
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json(
        { success: false, message: "অবৈধ অনুরোধের গঠন।" },
        { status: 400 }
      );
    }

    const { backupPayload, restoreMode, selectedModules, createAutoSnapshot } = body;

    if (
      !backupPayload ||
      typeof backupPayload !== "object" ||
      Array.isArray(backupPayload) ||
      !backupPayload.data ||
      typeof backupPayload.data !== "object" ||
      Array.isArray(backupPayload.data)
    ) {
      return NextResponse.json(
        { success: false, message: "কোনো বৈধ ব্যাকআপ পে-লোড পাওয়া যায়নি।" },
        { status: 400 }
      );
    }

    const result = await executeDataRestore({
      backupPayload,
      restoreMode: restoreMode || "merge",
      selectedModules,
      createAutoSnapshot: createAutoSnapshot !== false,
    });

    const status = result.success
      ? 200
      : result.error === "TENANT_MISMATCH"
        ? 403
        : result.error === "PAYLOAD_TOO_LARGE"
          ? 413
          : 400;

    return NextResponse.json(result, { status });
  } catch (err: any) {
    console.error("API /api/backup/restore error:", err);
    return NextResponse.json(
      {
        success: false,
        message: "ব্যাকআপ রিস্টোরে অপ্রত্যাশিত ত্রুটি ঘটেছে।",
      },
      { status: 500 }
    );
  }
}
