-- =============================================================================
-- FOLLOWUP176 (Batch 31A): Madrasa AI Settings, Encrypted Own Keys & Usage Quota
--
-- 100% additive, idempotent, fail-soft migration (safe to run repeatedly).
-- Access model: RLS enabled; ZERO anon/authenticated access; service_role only
-- (matches FOLLOWUP166/167/171B/172/174/175 security posture).
--
-- Privacy & Security:
--   - `madrasa_ai_settings.api_key_encrypted` holds AES-256-GCM ciphertext only
--     (key derived from server env `AI_SETTINGS_SECRET` or `STEP_UP_SECRET`).
--   - `ai_usage_log` stores metering metadata ONLY — NO prompt or AI response text.
--   - Before this migration runs, the application fails soft to platform env/default
--     AI routing and bypasses quota accounting cleanly without throwing.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. public.madrasa_ai_settings (1 row per madrasa)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.madrasa_ai_settings (
  madrasa_id uuid PRIMARY KEY REFERENCES public.madrasas(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'platform_default' CHECK (
    provider IN ('platform_default', 'gemini', 'openrouter', 'custom')
  ),
  model text NULL,
  base_url text NULL,
  api_key_encrypted text NULL,
  api_key_last4 text NULL,
  quota_madrasa_daily_override integer NULL CHECK (
    quota_madrasa_daily_override IS NULL OR quota_madrasa_daily_override >= 0
  ),
  quota_user_daily_override integer NULL CHECK (
    quota_user_daily_override IS NULL OR quota_user_daily_override >= 0
  ),
  quota_builder_daily_override integer NULL CHECK (
    quota_builder_daily_override IS NULL OR quota_builder_daily_override >= 0
  ),
  updated_by uuid NULL,
  updated_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.madrasa_ai_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.madrasa_ai_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.madrasa_ai_settings TO service_role;

DROP POLICY IF EXISTS madrasa_ai_settings_service_role_all ON public.madrasa_ai_settings;
CREATE POLICY madrasa_ai_settings_service_role_all
  ON public.madrasa_ai_settings
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- -----------------------------------------------------------------------------
-- 2. public.ai_usage_log (metering metadata ONLY — zero prompt/answer storage)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_usage_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id uuid NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  user_id uuid NULL,
  feature text NOT NULL CHECK (feature IN ('assistant', 'question_builder')),
  provider text NOT NULL CHECK (provider IN ('gemini', 'openrouter', 'custom')),
  model text NOT NULL,
  uses_own_key boolean NOT NULL DEFAULT false,
  input_tokens integer NULL CHECK (input_tokens IS NULL OR input_tokens >= 0),
  output_tokens integer NULL CHECK (output_tokens IS NULL OR output_tokens >= 0),
  success boolean NOT NULL DEFAULT true,
  error_code text NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_log_madrasa_created
  ON public.ai_usage_log (madrasa_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_usage_log_user_created
  ON public.ai_usage_log (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_usage_log_created_provider
  ON public.ai_usage_log (created_at DESC, provider);

ALTER TABLE public.ai_usage_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_usage_log FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.ai_usage_log TO service_role;

DROP POLICY IF EXISTS ai_usage_log_service_role_all ON public.ai_usage_log;
CREATE POLICY ai_usage_log_service_role_all
  ON public.ai_usage_log
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- -----------------------------------------------------------------------------
-- 3. DB-side Aggregate RPC: Daily AI Usage Counts (single query, zero row scan)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_ai_daily_usage_counts(
  p_madrasa_id uuid,
  p_user_id uuid,
  p_day_start timestamptz,
  p_day_end timestamptz
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'madrasa_total',
      COALESCE(COUNT(*) FILTER (WHERE l.uses_own_key = false), 0)::bigint,
    'madrasa_builder',
      COALESCE(COUNT(*) FILTER (WHERE l.uses_own_key = false AND l.feature = 'question_builder'), 0)::bigint,
    'user_total',
      COALESCE(COUNT(*) FILTER (WHERE l.uses_own_key = false AND p_user_id IS NOT NULL AND l.user_id = p_user_id), 0)::bigint,
    'user_own_key_total',
      COALESCE(COUNT(*) FILTER (WHERE l.uses_own_key = true AND p_user_id IS NOT NULL AND l.user_id = p_user_id), 0)::bigint
  )
  FROM public.ai_usage_log l
  WHERE l.madrasa_id = p_madrasa_id
    AND l.created_at >= p_day_start
    AND l.created_at <= p_day_end;
$$;

REVOKE ALL ON FUNCTION public.get_ai_daily_usage_counts(uuid, uuid, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ai_daily_usage_counts(uuid, uuid, timestamptz, timestamptz)
  TO service_role;

-- -----------------------------------------------------------------------------
-- 4. DB-side Aggregate RPC: Platform Panel AI Usage Summary (today & month)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_platform_ai_usage_summary(
  p_day_start timestamptz,
  p_month_start timestamptz
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH scoped AS (
    SELECT
      l.madrasa_id,
      l.provider,
      l.uses_own_key,
      (l.created_at >= p_day_start) AS is_today
    FROM public.ai_usage_log l
    WHERE l.created_at >= p_month_start
  ),
  totals AS (
    SELECT
      COALESCE(COUNT(*) FILTER (WHERE is_today), 0)::bigint AS today_total,
      COALESCE(COUNT(*), 0)::bigint AS month_total,
      COALESCE(COUNT(*) FILTER (WHERE is_today AND provider = 'gemini'), 0)::bigint AS today_gemini,
      COALESCE(COUNT(*) FILTER (WHERE is_today AND provider = 'openrouter'), 0)::bigint AS today_openrouter,
      COALESCE(COUNT(*) FILTER (WHERE is_today AND provider = 'custom'), 0)::bigint AS today_custom,
      COALESCE(COUNT(*) FILTER (WHERE provider = 'gemini'), 0)::bigint AS month_gemini,
      COALESCE(COUNT(*) FILTER (WHERE provider = 'openrouter'), 0)::bigint AS month_openrouter,
      COALESCE(COUNT(*) FILTER (WHERE provider = 'custom'), 0)::bigint AS month_custom
    FROM scoped
  ),
  per_madrasa AS (
    SELECT
      s.madrasa_id,
      COALESCE(m.name, 'অজানা মাদরাসা') AS madrasa_name,
      COALESCE(COUNT(*) FILTER (WHERE s.is_today), 0)::bigint AS today_count,
      COALESCE(COUNT(*), 0)::bigint AS month_count,
      COALESCE(COUNT(*) FILTER (WHERE s.uses_own_key = true), 0)::bigint AS own_key_month_count,
      COALESCE(COUNT(*) FILTER (WHERE s.uses_own_key = false), 0)::bigint AS platform_key_month_count
    FROM scoped s
    LEFT JOIN public.madrasas m ON m.id = s.madrasa_id
    GROUP BY s.madrasa_id, m.name
    ORDER BY month_count DESC, today_count DESC
    LIMIT 50
  )
  SELECT jsonb_build_object(
    'today_total', t.today_total,
    'month_total', t.month_total,
    'by_provider_today', jsonb_build_object(
      'gemini', t.today_gemini,
      'openrouter', t.today_openrouter,
      'custom', t.today_custom
    ),
    'by_provider_month', jsonb_build_object(
      'gemini', t.month_gemini,
      'openrouter', t.month_openrouter,
      'custom', t.month_custom
    ),
    'by_madrasa', COALESCE(
      (SELECT jsonb_agg(jsonb_build_object(
        'madrasa_id', pm.madrasa_id,
        'madrasa_name', pm.madrasa_name,
        'today_count', pm.today_count,
        'month_count', pm.month_count,
        'own_key_month_count', pm.own_key_month_count,
        'platform_key_month_count', pm.platform_key_month_count
      )) FROM per_madrasa pm),
      '[]'::jsonb
    )
  )
  FROM totals t;
$$;

REVOKE ALL ON FUNCTION public.get_platform_ai_usage_summary(timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_platform_ai_usage_summary(timestamptz, timestamptz)
  TO service_role;

-- -----------------------------------------------------------------------------
-- 5. Seed default AI platform_settings (idempotent, guarded if table exists)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.platform_settings') IS NOT NULL THEN
    INSERT INTO public.platform_settings (key, value)
    VALUES
      ('ai.default_provider', '"gemini"'::jsonb),
      ('ai.gemini_model', '"gemini-2.5-flash"'::jsonb),
      ('ai.openrouter_model', '"openrouter/free"'::jsonb),
      ('ai.custom_name', '""'::jsonb),
      ('ai.custom_base_url', '""'::jsonb),
      ('ai.custom_model', '""'::jsonb),
      ('ai.fallback_enabled', 'true'::jsonb),
      ('ai.show_provider_badge', 'true'::jsonb),
      ('ai.quota_madrasa_daily', '100'::jsonb),
      ('ai.quota_user_daily', '30'::jsonb),
      ('ai.quota_builder_madrasa_daily', '20'::jsonb),
      ('ai.quota_own_key_user_daily', '60'::jsonb)
    ON CONFLICT (key) DO NOTHING;
  END IF;
END
$$;

COMMIT;
