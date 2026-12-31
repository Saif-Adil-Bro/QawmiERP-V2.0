-- =============================================================================
-- FOLLOWUP175 (Batch 30B): Upload Quota Aggregate RPC & Default Storage Settings
--
-- 100% additive, idempotent, fail-soft migration (safe to run repeatedly).
-- Access model: RPC is strictly service_role-only (REVOKE ALL FROM PUBLIC,
-- anon, authenticated).
--
-- Note: Before this migration runs, `lib/upload-server.ts` works fail-soft:
--   - `getUploadStoragePlatformSettings()` defaults to `r2`, fallback ON,
--     order `["iili", "imgbb", "catbox", "supabase"]`.
--   - `checkMadrasaUploadQuota()` falls back to PostgREST DB aggregate
--     (`bytes.sum()`) and fails soft if `upload_usage` does not exist yet.
-- =============================================================================

BEGIN;

-- 1. Ensure `public.upload_usage` exists (matches FOLLOWUP174; safe no-op if already run)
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

-- 2. DB-side aggregate RPC for per-madrasa upload quota (no JS row-summing)
CREATE OR REPLACE FUNCTION public.get_madrasa_upload_usage_bytes(
  p_madrasa_id uuid
)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(SUM(u.bytes), 0)::bigint
  FROM public.upload_usage u
  WHERE u.madrasa_id = p_madrasa_id
    AND u.provider IN ('r2', 'supabase');
$$;

REVOKE ALL ON FUNCTION public.get_madrasa_upload_usage_bytes(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_madrasa_upload_usage_bytes(uuid)
  TO service_role;

-- 3. Seed default upload storage settings in `public.platform_settings` (if table exists)
DO $$
BEGIN
  IF to_regclass('public.platform_settings') IS NOT NULL THEN
    INSERT INTO public.platform_settings (key, value)
    VALUES
      ('upload_storage_provider', '"r2"'::jsonb),
      ('upload_fallback_enabled', 'true'::jsonb),
      ('upload_fallback_order', '["iili", "imgbb", "catbox", "supabase"]'::jsonb)
    ON CONFLICT (key) DO NOTHING;
  END IF;
END
$$;

COMMIT;
