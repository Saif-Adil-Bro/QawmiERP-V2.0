import { z } from "zod";
import { getAuthUser, createAdminClient } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "@/app/actions/students";
import { loadServerPermissions } from "@/lib/permissions-server";
import {
  MAX_AI_CONVERSATIONS,
  MAX_AI_TITLE_LENGTH,
  deriveConversationTitle,
  normalizeConversation,
  sanitizeActionStates,
  sanitizeStoredMessages,
  type AiChatConversation,
} from "@/lib/ai/chat-history";
import { normalizeRoutePath, resolvePageHelp } from "@/lib/ai/page-help";

const UUID_SCHEMA = z.string().uuid();

const UPSERT_CONVERSATION_SCHEMA = z.object({
  id: UUID_SCHEMA,
  title: z.string().max(MAX_AI_TITLE_LENGTH * 2).optional(),
  pagePath: z.string().max(250).optional(),
  messages: z.array(z.unknown()).max(100),
  actionStates: z.record(z.string(), z.unknown()).optional(),
});

function isMissingTableError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || err.details || "").toLowerCase();
  return (
    code === "PGRST205" ||
    code === "42P01" ||
    msg.includes("ai_chat_conversations") ||
    msg.includes("schema cache") ||
    msg.includes("does not exist")
  );
}

async function resolveAuthenticatedTenant() {
  const user = await getAuthUser();
  if (!user) {
    return {
      error: Response.json(
        { error: "অননুমোদিত প্রবেশ। অনুগ্রহ করে পুনরায় লগইন করুন।" },
        { status: 401 }
      ),
    };
  }

  const madrasaId = await getAuthMadrasaId(undefined, user);
  if (!madrasaId) {
    return {
      error: Response.json(
        { error: "আপনার অ্যাকাউন্টের সাথে কোনো মাদ্রাসা যুক্ত পাওয়া যায়নি।" },
        { status: 403 }
      ),
    };
  }

  const permCtx = await loadServerPermissions(user.id, madrasaId);
  if (!permCtx || permCtx.status !== "ACTIVE") {
    return {
      error: Response.json(
        { error: "আপনার অ্যাকাউন্টটি সক্রিয় নয়।" },
        { status: 403 }
      ),
    };
  }

  return { user, madrasaId };
}

function rowToConversation(row: any): AiChatConversation | null {
  return normalizeConversation({
    id: row.id,
    title: row.title,
    pagePath: row.page_path,
    messages: row.messages,
    actionStates: row.action_states,
    messageCount: row.message_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

export async function GET(req: Request) {
  try {
    const auth = await resolveAuthenticatedTenant();
    if ("error" in auth) return auth.error;

    const { user, madrasaId } = auth;
    const ownerKey = `${madrasaId}:${user.id}`;
    const url = new URL(req.url);
    const idParam = url.searchParams.get("id");

    const adminClient = await createAdminClient();

    if (idParam) {
      const parsedId = UUID_SCHEMA.safeParse(idParam);
      if (!parsedId.success) {
        return Response.json(
          { error: "অবৈধ কথোপকথন আইডি।" },
          { status: 400 }
        );
      }

      const { data, error } = await adminClient
        .from("ai_chat_conversations")
        .select(
          "id, title, page_path, messages, action_states, message_count, created_at, updated_at"
        )
        .eq("id", parsedId.data)
        .eq("madrasa_id", madrasaId)
        .eq("user_id", user.id)
        .maybeSingle();

      if (error) {
        if (isMissingTableError(error)) {
          return Response.json({
            conversation: null,
            ownerKey,
            fallbackToLocal: true,
          });
        }
        return Response.json(
          { error: "চ্যাট ইতিহাস লোড করতে সমস্যা হয়েছে।" },
          { status: 500 }
        );
      }

      return Response.json({
        conversation: data ? rowToConversation(data) : null,
        ownerKey,
        fallbackToLocal: false,
      });
    }

    const { data, error } = await adminClient
      .from("ai_chat_conversations")
      .select(
        "id, title, page_path, messages, action_states, message_count, created_at, updated_at"
      )
      .eq("madrasa_id", madrasaId)
      .eq("user_id", user.id)
      .order("updated_at", { ascending: false })
      .limit(MAX_AI_CONVERSATIONS);

    if (error) {
      if (isMissingTableError(error)) {
        return Response.json({
          conversations: [],
          ownerKey,
          fallbackToLocal: true,
        });
      }
      return Response.json(
        { error: "চ্যাট ইতিহাস লোড করতে সমস্যা হয়েছে।" },
        { status: 500 }
      );
    }

    const conversations = (data || [])
      .map(rowToConversation)
      .filter((c): c is AiChatConversation => c !== null);

    return Response.json({
      conversations,
      ownerKey,
      fallbackToLocal: false,
    });
  } catch (err) {
    if (isMissingTableError(err)) {
      return Response.json({
        conversations: [],
        fallbackToLocal: true,
      });
    }
    return Response.json(
      { error: "চ্যাট ইতিহাস লোড করতে সমস্যা হয়েছে।" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const auth = await resolveAuthenticatedTenant();
    if ("error" in auth) return auth.error;

    const { user, madrasaId } = auth;
    const ownerKey = `${madrasaId}:${user.id}`;
    const rawBody = await req.json().catch(() => null);
    const parsed = UPSERT_CONVERSATION_SCHEMA.safeParse(rawBody);
    if (!parsed.success) {
      return Response.json(
        { error: "চ্যাট ডেটা ফরম্যাট সঠিক নয়।" },
        { status: 400 }
      );
    }

    const { id, messages: rawMessages, actionStates: rawActionStates } =
      parsed.data;
    const messages = sanitizeStoredMessages(rawMessages);
    if (messages.length === 0) {
      return Response.json(
        { error: "খালি কথোপকথন সংরক্ষণ করা যাবে না।" },
        { status: 400 }
      );
    }

    const actionStates = sanitizeActionStates(rawActionStates);
    const pagePath = normalizeRoutePath(parsed.data.pagePath) || "/dashboard";
    const pageInfo = resolvePageHelp(pagePath);
    const cleanTitle =
      parsed.data.title && parsed.data.title.trim()
        ? parsed.data.title.trim().slice(0, MAX_AI_TITLE_LENGTH)
        : deriveConversationTitle(messages, pageInfo.entry.titleBn);

    const nowIso = new Date().toISOString();
    const adminClient = await createAdminClient();

    // Verify ownership before writing so an ID collision can never overwrite another user's row
    const { data: existing, error: lookupError } = await adminClient
      .from("ai_chat_conversations")
      .select("id, madrasa_id, user_id, created_at")
      .eq("id", id)
      .maybeSingle();

    if (lookupError) {
      if (isMissingTableError(lookupError)) {
        return Response.json({
          saved: false,
          ownerKey,
          fallbackToLocal: true,
        });
      }
      return Response.json(
        { error: "চ্যাট সংরক্ষণ করতে সমস্যা হয়েছে।" },
        { status: 500 }
      );
    }

    if (
      existing &&
      (existing.madrasa_id !== madrasaId || existing.user_id !== user.id)
    ) {
      return Response.json(
        { error: "এই কথোপকথনটি সম্পাদনার অনুমতি নেই।" },
        { status: 403 }
      );
    }

    let savedRow: any = null;
    if (existing) {
      const { data, error } = await adminClient
        .from("ai_chat_conversations")
        .update({
          title: cleanTitle,
          page_path: pagePath,
          messages,
          action_states: actionStates,
          message_count: messages.length,
          updated_at: nowIso,
        })
        .eq("id", id)
        .eq("madrasa_id", madrasaId)
        .eq("user_id", user.id)
        .select(
          "id, title, page_path, messages, action_states, message_count, created_at, updated_at"
        )
        .single();

      if (error) {
        if (isMissingTableError(error)) {
          return Response.json({ saved: false, ownerKey, fallbackToLocal: true });
        }
        return Response.json(
          { error: "চ্যাট সংরক্ষণ করতে সমস্যা হয়েছে।" },
          { status: 500 }
        );
      }
      savedRow = data;
    } else {
      const { data, error } = await adminClient
        .from("ai_chat_conversations")
        .insert({
          id,
          madrasa_id: madrasaId,
          user_id: user.id,
          title: cleanTitle,
          page_path: pagePath,
          messages,
          action_states: actionStates,
          message_count: messages.length,
          created_at: nowIso,
          updated_at: nowIso,
        })
        .select(
          "id, title, page_path, messages, action_states, message_count, created_at, updated_at"
        )
        .single();

      if (error) {
        if (isMissingTableError(error)) {
          return Response.json({ saved: false, ownerKey, fallbackToLocal: true });
        }
        return Response.json(
          { error: "চ্যাট সংরক্ষণ করতে সমস্যা হয়েছে।" },
          { status: 500 }
        );
      }
      savedRow = data;

      // Prune conversations beyond MAX_AI_CONVERSATIONS for this tenant+user
      try {
        const { data: overflow } = await adminClient
          .from("ai_chat_conversations")
          .select("id")
          .eq("madrasa_id", madrasaId)
          .eq("user_id", user.id)
          .order("updated_at", { ascending: false })
          .range(MAX_AI_CONVERSATIONS, MAX_AI_CONVERSATIONS + 20);

        if (Array.isArray(overflow) && overflow.length > 0) {
          const idsToDelete = overflow.map((r: any) => r.id).filter(Boolean);
          if (idsToDelete.length > 0) {
            await adminClient
              .from("ai_chat_conversations")
              .delete()
              .eq("madrasa_id", madrasaId)
              .eq("user_id", user.id)
              .in("id", idsToDelete);
          }
        }
      } catch {
        // Non-fatal pruning error
      }
    }

    return Response.json({
      saved: true,
      ownerKey,
      fallbackToLocal: false,
      conversation: savedRow ? rowToConversation(savedRow) : null,
    });
  } catch (err) {
    if (isMissingTableError(err)) {
      return Response.json({ saved: false, fallbackToLocal: true });
    }
    return Response.json(
      { error: "চ্যাট সংরক্ষণ করতে সমস্যা হয়েছে।" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: Request) {
  try {
    const auth = await resolveAuthenticatedTenant();
    if ("error" in auth) return auth.error;

    const { user, madrasaId } = auth;
    const ownerKey = `${madrasaId}:${user.id}`;
    const url = new URL(req.url);
    const idParam = url.searchParams.get("id");
    const parsedId = UUID_SCHEMA.safeParse(idParam);
    if (!parsedId.success) {
      return Response.json(
        { error: "মুছে ফেলার জন্য সঠিক কথোপকথন আইডি প্রয়োজন।" },
        { status: 400 }
      );
    }

    const adminClient = await createAdminClient();
    const { error } = await adminClient
      .from("ai_chat_conversations")
      .delete()
      .eq("id", parsedId.data)
      .eq("madrasa_id", madrasaId)
      .eq("user_id", user.id);

    if (error) {
      if (isMissingTableError(error)) {
        return Response.json({ deleted: true, ownerKey, fallbackToLocal: true });
      }
      return Response.json(
        { error: "কথোপকথন মুছে ফেলতে সমস্যা হয়েছে।" },
        { status: 500 }
      );
    }

    return Response.json({ deleted: true, ownerKey, fallbackToLocal: false });
  } catch (err) {
    if (isMissingTableError(err)) {
      return Response.json({ deleted: true, fallbackToLocal: true });
    }
    return Response.json(
      { error: "কথোপকথন মুছে ফেলতে সমস্যা হয়েছে।" },
      { status: 500 }
    );
  }
}
