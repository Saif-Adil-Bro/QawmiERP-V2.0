import { convertToModelMessages, type UIMessage } from "ai";
import { getAuthUser, createAdminClient } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "@/app/actions/students";
import { loadServerPermissions } from "@/lib/permissions-server";
import { buildSystemPrompt } from "@/lib/ai/erp-knowledge-base";
import { normalizeRoutePath } from "@/lib/ai/page-help";
import { createErpTools } from "@/lib/ai/erp-tools";
import {
  checkAiQuotaForRequest,
  createAiAssistantStreamResponse,
  extractSafeAiErrorCode,
  formatSafeAiProviderErrorBn,
  resolveEffectiveAiProvider,
} from "@/lib/ai/provider-server";

export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const user = await getAuthUser();
    if (!user) {
      return Response.json(
        { error: "অননুমোদিত প্রবেশ। অনুগ্রহ করে পুনরায় লগইন করুন।" },
        { status: 401 }
      );
    }

    const madrasaId = await getAuthMadrasaId(undefined, user);
    if (!madrasaId) {
      return Response.json(
        { error: "আপনার অ্যাকাউন্টের সাথে কোনো মাদ্রাসা যুক্ত পাওয়া যায়নি।" },
        { status: 403 }
      );
    }

    const permCtx = await loadServerPermissions(user.id, madrasaId);
    if (!permCtx || permCtx.status !== "ACTIVE") {
      return Response.json(
        { error: "আপনার অ্যাকাউন্টটি সক্রিয় নয়।" },
        { status: 403 }
      );
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return Response.json(
        { error: "অনুরোধের ফরম্যাট সঠিক নয়।" },
        { status: 400 }
      );
    }

    const adminClient = await createAdminClient();
    const [plan, madrasaLookup] = await Promise.all([
      resolveEffectiveAiProvider(madrasaId, { dbClient: adminClient }),
      adminClient
        .from("madrasas")
        .select("name")
        .eq("id", madrasaId)
        .maybeSingle(),
    ]);

    if (!plan.ok) {
      return Response.json(
        {
          error: plan.error,
          code: plan.code,
        },
        { status: 503 }
      );
    }

    const quota = await checkAiQuotaForRequest(
      {
        madrasaId,
        userId: user.id,
        feature: "assistant",
        usesOwnKey: plan.primary.usesOwnKey,
        platformSettings: plan.platformSettings,
        madrasaOverrides: plan.madrasaOverrides,
      },
      { dbClient: adminClient }
    );

    if (!quota.allowed) {
      return Response.json(
        {
          error:
            quota.error ||
            "আজকের দৈনিক AI ব্যবহারের সীমা পূর্ণ হয়েছে। আগামীকাল আবার চেষ্টা করুন।",
          code: quota.code || "AI_QUOTA_EXCEEDED",
        },
        { status: 429 }
      );
    }

    const messages: UIMessage[] = Array.isArray((body as any).messages)
      ? (body as any).messages
      : [];
    const currentPath =
      typeof (body as any).currentPath === "string"
        ? normalizeRoutePath((body as any).currentPath)
        : "";

    const systemPrompt = buildSystemPrompt({
      userName: permCtx.profile.fullName || user.email || "ব্যবহারকারী",
      role: permCtx.role,
      madrasaName: (madrasaLookup?.data as any)?.name || undefined,
      currentPath: currentPath || undefined,
    });

    const tools = createErpTools(permCtx);
    const modelMessages = await convertToModelMessages(messages);

    return await createAiAssistantStreamResponse(
      {
        plan: {
          primary: plan.primary,
          fallback: plan.fallback,
          showProviderBadge: plan.showProviderBadge,
        },
        madrasaId,
        userId: user.id,
        systemPrompt,
        modelMessages,
        tools,
        maxSteps: 5,
      },
      { dbClient: adminClient }
    );
  } catch (err: unknown) {
    console.error(
      "[ai-chat] route error:",
      extractSafeAiErrorCode(err)
    );
    return Response.json(
      { error: formatSafeAiProviderErrorBn(err) },
      { status: 500 }
    );
  }
}

