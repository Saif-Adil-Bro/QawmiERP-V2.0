-- ============================================================================
-- QawmiERP FOLLOWUP85 — Madrasa Signup Applications Queue
-- ============================================================================
-- Standalone, idempotent, plain DDL only (NO functions, NO SECURITY DEFINER,
-- NO custom GUCs). Safe to re-run at any time in Supabase SQL Editor.
--
-- What this adds:
--   public.madrasa_signup_applications
--   Stores pending madrasa registration applications submitted on
--   signup.<baseDomain> WITHOUT creating any tenant (`madrasas` row) or login
--   (`auth.users` / `public.users` row). Only a platform admin
--   (`users.is_platform_admin = true`) can approve or reject applications.
--   Passwords are NEVER stored in this table.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.madrasa_signup_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_name text NOT NULL,
  proposed_slug text NOT NULL,
  prefix text NOT NULL DEFAULT '',
  contact_email text NOT NULL,
  contact_phone text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  admin_name text NOT NULL,
  admin_email text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  rejection_reason text,
  approved_madrasa_id uuid,
  approved_slug text,
  reviewed_by uuid,
  reviewed_by_email text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT madrasa_signup_applications_status_check
    CHECK (status IN ('pending', 'approved', 'rejected'))
);

CREATE INDEX IF NOT EXISTS idx_madrasa_signup_apps_status_created
  ON public.madrasa_signup_applications (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_madrasa_signup_apps_dedup
  ON public.madrasa_signup_applications (lower(admin_email), lower(madrasa_name));

CREATE INDEX IF NOT EXISTS idx_madrasa_signup_apps_slug
  ON public.madrasa_signup_applications (lower(proposed_slug));

-- Strict server-only access: RLS enabled with NO anon/authenticated policies.
-- Application code reads/writes exclusively via server-side service role.
ALTER TABLE public.madrasa_signup_applications ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';

COMMIT;
