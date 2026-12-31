-- =============================================================================
-- FOLLOWUP174 (Batch 30): Upload Usage Tracking & Per-Madrasa Storage Quota
--
-- Additive, idempotent, fail-soft migration (safe to run repeatedly).
-- Access model: RLS enabled; ZERO anon/authenticated access; service_role only
-- (matches FOLLOWUP166/167/171B/172 security posture).
--
-- Note: Existing image URLs (iili.io / ImgBB / Catbox / Supabase) are NOT
-- moved or renamed. If this table is not yet migrated, server quota checks
-- fail-soft so image uploads continue uninterrupted.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.upload_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id uuid NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  user_id uuid NULL,
  upload_type text NOT NULL CHECK (
    upload_type IN ('logo', 'signature', 'profile', 'general')
  ),
  path text NOT NULL,
  bytes bigint NOT NULL CHECK (bytes >= 0),
  provider text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_upload_usage_madrasa_created
  ON public.upload_usage (madrasa_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_upload_usage_madrasa_provider
  ON public.upload_usage (madrasa_id, provider);

ALTER TABLE public.upload_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.upload_usage FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.upload_usage TO service_role;

DROP POLICY IF EXISTS upload_usage_service_role_all ON public.upload_usage;
CREATE POLICY upload_usage_service_role_all
  ON public.upload_usage
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

COMMIT;
