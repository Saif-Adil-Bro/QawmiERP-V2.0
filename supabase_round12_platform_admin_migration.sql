-- ============================================================================
-- QawmiERP Round 12 — Platform Admin Panel (Phase 1)
-- ============================================================================
-- Idempotent, plain DDL only (NO functions, NO SECURITY DEFINER, NO custom GUCs).
-- Safe to re-run at any time in Supabase SQL Editor.
--
-- What this adds:
--   1. public.users.is_platform_admin (boolean NOT NULL DEFAULT false)
--      Separate platform-level operator privilege above all tenants.
--      Cannot be granted from inside the application — ONLY via SQL below.
--   2. public.madrasas.platform_status (text NOT NULL DEFAULT 'active')
--      Platform lifecycle status: 'active' | 'suspended'.
--      Suspended madrasas cannot log in (web or mobile), existing sessions are
--      blocked on next request, and their public website (/s/<slug>) returns 404.
--      All tenant data remains intact and is restored upon re-activation.
-- ============================================================================

-- 1. Platform admin flag on users (default false; never writable via app UI/API)
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS is_platform_admin boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_users_is_platform_admin_true
  ON public.users (id)
  WHERE is_platform_admin = true;

-- 2. Platform lifecycle status on madrasas ('active' | 'suspended')
ALTER TABLE public.madrasas
  ADD COLUMN IF NOT EXISTS platform_status text NOT NULL DEFAULT 'active';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'madrasas_platform_status_check'
      AND conrelid = 'public.madrasas'::regclass
  ) THEN
    ALTER TABLE public.madrasas
      ADD CONSTRAINT madrasas_platform_status_check
      CHECK (platform_status IN ('active', 'suspended'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_madrasas_platform_status
  ON public.madrasas (platform_status);

-- Refresh PostgREST schema cache so new columns are visible immediately
NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- MANUAL STEP (run ONLY by the platform operator / director):
-- Grant platform admin access to your operator account by uncommenting and
-- replacing <operator-email> with your exact login email in public.users:
--
-- UPDATE public.users SET is_platform_admin = true WHERE email = '<operator-email>';
-- ============================================================================
