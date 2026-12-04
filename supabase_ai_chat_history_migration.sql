-- ============================================================================
-- QawmiERP-V2.0 — AI Assistant Chat History Persistence (FOLLOWUP70)
-- Idempotent, Multi-Tenant (madrasa_id + user_id), RLS-Protected Migration
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.ai_chat_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id UUID NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'নতুন কথোপকথন',
  page_path TEXT NOT NULL DEFAULT '/dashboard',
  messages JSONB NOT NULL DEFAULT '[]'::jsonb,
  action_states JSONB NOT NULL DEFAULT '{}'::jsonb,
  message_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_ai_chat_conversations_tenant_user_updated
  ON public.ai_chat_conversations(madrasa_id, user_id, updated_at DESC);

ALTER TABLE public.ai_chat_conversations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can manage their own ai_chat_conversations" ON public.ai_chat_conversations;
CREATE POLICY "Users can manage their own ai_chat_conversations"
  ON public.ai_chat_conversations
  FOR ALL
  USING (
    madrasa_id = public.get_auth_madrasa_id()
    AND user_id = auth.uid()
  )
  WITH CHECK (
    madrasa_id = public.get_auth_madrasa_id()
    AND user_id = auth.uid()
  );

NOTIFY pgrst, 'reload schema';
