-- ============================================================================
-- FOLLOWUP167: Messaging Core (Batch 25A — extends parent-communication)
-- Additive, idempotent, fail-soft migration.
-- Tables:
--   1. public.conversations
--   2. public.conversation_participants
--   3. public.messages
-- Security:
--   - RLS enabled on all 3 tables: tenant (madrasa_id) + participant scope for reads.
--   - All writes (INSERT/UPDATE/DELETE) are server-side only (service_role).
--   - Unique (sender_id, client_message_id) enforces idempotent message sends.
--   - Unique (madrasa_id, thread_key) prevents duplicate student threads.
-- ============================================================================

-- 1. public.conversations
CREATE TABLE IF NOT EXISTS public.conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id UUID NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  type VARCHAR(40) NOT NULL CHECK (type IN ('GUARDIAN_TEACHER', 'GUARDIAN_OFFICE')),
  thread_key TEXT NOT NULL,
  teacher_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  subject TEXT,
  last_message_id UUID,
  last_message_at TIMESTAMPTZ,
  last_message_preview TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (madrasa_id, thread_key)
);

CREATE INDEX IF NOT EXISTS idx_conversations_madrasa_student_type
  ON public.conversations (madrasa_id, student_id, type);

CREATE INDEX IF NOT EXISTS idx_conversations_madrasa_activity
  ON public.conversations (madrasa_id, COALESCE(last_message_at, created_at) DESC, id DESC);

-- 2. public.conversation_participants
CREATE TABLE IF NOT EXISTS public.conversation_participants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  madrasa_id UUID NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role VARCHAR(32) NOT NULL CHECK (role IN ('guardian', 'teacher', 'admin', 'office')),
  last_read_message_id UUID,
  last_read_at TIMESTAMPTZ,
  muted_at TIMESTAMPTZ,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (conversation_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_conversation_participants_tenant_user
  ON public.conversation_participants (madrasa_id, user_id, conversation_id);

CREATE INDEX IF NOT EXISTS idx_conversation_participants_conv_user
  ON public.conversation_participants (conversation_id, user_id);

-- 3. public.messages
CREATE TABLE IF NOT EXISTS public.messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  madrasa_id UUID NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  sender_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_message_id VARCHAR(128),
  body TEXT NOT NULL,
  attachment_url TEXT,
  edited_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT messages_sender_client_message_unique UNIQUE (sender_id, client_message_id)
);

CREATE INDEX IF NOT EXISTS idx_messages_conv_cursor
  ON public.messages (conversation_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_messages_tenant_conv_created
  ON public.messages (madrasa_id, conversation_id, created_at DESC);

-- Deferred self-referential foreign keys (idempotent)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'conversations_last_message_id_fkey'
  ) THEN
    ALTER TABLE public.conversations
      ADD CONSTRAINT conversations_last_message_id_fkey
      FOREIGN KEY (last_message_id) REFERENCES public.messages(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'conversation_participants_last_read_message_id_fkey'
  ) THEN
    ALTER TABLE public.conversation_participants
      ADD CONSTRAINT conversation_participants_last_read_message_id_fkey
      FOREIGN KEY (last_read_message_id) REFERENCES public.messages(id) ON DELETE SET NULL;
  END IF;
END $$;

-- Helper for non-recursive tenant + participant RLS check
CREATE OR REPLACE FUNCTION public.is_conversation_participant(p_conversation_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.conversation_participants cp
    WHERE cp.conversation_id = p_conversation_id
      AND cp.user_id = auth.uid()
      AND cp.madrasa_id = public.get_auth_madrasa_id()
  );
$$;

REVOKE ALL ON FUNCTION public.is_conversation_participant(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_conversation_participant(UUID) TO authenticated, service_role;

-- RLS: tenant + participant scope for reads; server-side (service_role) only for writes
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.conversations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.conversation_participants FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.messages FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.conversations TO authenticated;
GRANT SELECT ON TABLE public.conversation_participants TO authenticated;
GRANT SELECT ON TABLE public.messages TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.conversations TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.conversation_participants TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.messages TO service_role;

DROP POLICY IF EXISTS conversations_tenant_participant_select ON public.conversations;
CREATE POLICY conversations_tenant_participant_select
  ON public.conversations
  FOR SELECT
  TO authenticated
  USING (
    madrasa_id = public.get_auth_madrasa_id()
    AND public.is_conversation_participant(id)
  );

DROP POLICY IF EXISTS conversation_participants_tenant_participant_select ON public.conversation_participants;
CREATE POLICY conversation_participants_tenant_participant_select
  ON public.conversation_participants
  FOR SELECT
  TO authenticated
  USING (
    madrasa_id = public.get_auth_madrasa_id()
    AND (
      user_id = auth.uid()
      OR public.is_conversation_participant(conversation_id)
    )
  );

DROP POLICY IF EXISTS messages_tenant_participant_select ON public.messages;
CREATE POLICY messages_tenant_participant_select
  ON public.messages
  FOR SELECT
  TO authenticated
  USING (
    madrasa_id = public.get_auth_madrasa_id()
    AND public.is_conversation_participant(conversation_id)
  );
