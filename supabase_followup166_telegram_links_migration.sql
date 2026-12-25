-- ============================================================================
-- FOLLOWUP166: Telegram Free Notification Channel (Batch 24)
-- Additive, idempotent, fail-soft migration.
-- Tables:
--   1. public.telegram_links      — Tenant-scoped user/student -> Telegram chat_id bindings
--   2. public.telegram_link_codes — Single-use, 15-min hashed one-time linking codes
-- Security:
--   - RLS enabled on both tables; service-role ONLY (no anon/authenticated direct access).
--   - Matches notification_device_tokens / server-only portal parity pattern.
-- ============================================================================

-- 1. public.telegram_links
CREATE TABLE IF NOT EXISTS public.telegram_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id UUID NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  student_id UUID REFERENCES public.students(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  telegram_username TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  linked_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  unlinked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (madrasa_id, chat_id)
);

CREATE INDEX IF NOT EXISTS idx_telegram_links_madrasa_user
  ON public.telegram_links (madrasa_id, user_id, is_active);

CREATE INDEX IF NOT EXISTS idx_telegram_links_madrasa_student
  ON public.telegram_links (madrasa_id, student_id, is_active);

CREATE INDEX IF NOT EXISTS idx_telegram_links_chat_active
  ON public.telegram_links (chat_id, is_active);

ALTER TABLE public.telegram_links ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.telegram_links FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.telegram_links TO service_role;

-- 2. public.telegram_link_codes (SHA-256 hashed at rest, 15-min expiry, single-use)
CREATE TABLE IF NOT EXISTS public.telegram_link_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id UUID NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  student_id UUID REFERENCES public.students(id) ON DELETE CASCADE,
  code_hash VARCHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_telegram_link_codes_madrasa_user
  ON public.telegram_link_codes (madrasa_id, user_id);

CREATE INDEX IF NOT EXISTS idx_telegram_link_codes_expires_at
  ON public.telegram_link_codes (expires_at);

ALTER TABLE public.telegram_link_codes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.telegram_link_codes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.telegram_link_codes TO service_role;
