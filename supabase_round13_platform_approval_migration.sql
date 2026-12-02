-- ============================================================================
-- QawmiERP Round 13 — Platform Registration Approval Queue (Phase 2)
-- ============================================================================
-- Idempotent, plain DDL only (NO functions, NO SECURITY DEFINER, NO custom GUCs).
-- Safe to re-run at any time in Supabase SQL Editor.
--
-- What this updates:
--   Extends public.madrasas.platform_status CHECK constraint from
--   ('active', 'suspended') to ('active', 'suspended', 'pending', 'rejected').
--   Existing madrasas remain untouched ('active' or 'suspended').
-- ============================================================================

-- 1. Ensure platform_status column exists (safe if Round 12 was not run yet)
ALTER TABLE public.madrasas
  ADD COLUMN IF NOT EXISTS platform_status text NOT NULL DEFAULT 'active';

-- 2. Replace CHECK constraint to allow all four platform lifecycle statuses
ALTER TABLE public.madrasas
  DROP CONSTRAINT IF EXISTS madrasas_platform_status_check;

ALTER TABLE public.madrasas
  ADD CONSTRAINT madrasas_platform_status_check
  CHECK (platform_status IN ('active', 'suspended', 'pending', 'rejected'));

-- 3. Ensure lookup index exists
CREATE INDEX IF NOT EXISTS idx_madrasas_platform_status
  ON public.madrasas (platform_status);

-- Refresh PostgREST schema cache
NOTIFY pgrst, 'reload schema';
