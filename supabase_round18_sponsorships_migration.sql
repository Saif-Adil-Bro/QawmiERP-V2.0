-- ============================================================================
-- QawmiERP Round 18 — Orphan Sponsorship (এতিম স্পনসর / কাফিল)
-- ============================================================================
-- Idempotent, plain DDL only (NO functions, NO SECURITY DEFINER, NO custom GUCs).
-- Reuses existing public.donors and public.donations tables.
-- Enforces at most one ACTIVE sponsorship per (madrasa_id, student_id).
-- Safe to re-run at any time in Supabase SQL Editor.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.sponsorships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id uuid NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  donor_id uuid NOT NULL REFERENCES public.donors(id) ON DELETE RESTRICT,
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  monthly_amount DECIMAL(12, 2) NOT NULL CHECK (monthly_amount > 0),
  start_date date NOT NULL,
  end_date date NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'ended')),
  notes text,
  created_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- At most one active sponsorship per student per madrasa; a donor may sponsor many students.
CREATE UNIQUE INDEX IF NOT EXISTS uq_sponsorships_one_active_per_student
  ON public.sponsorships (madrasa_id, student_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_sponsorships_madrasa_status
  ON public.sponsorships (madrasa_id, status);

CREATE INDEX IF NOT EXISTS idx_sponsorships_madrasa_donor
  ON public.sponsorships (madrasa_id, donor_id);

ALTER TABLE public.sponsorships ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'sponsorships'
      AND policyname = 'sponsorships_tenant_select'
  ) THEN
    CREATE POLICY sponsorships_tenant_select ON public.sponsorships
      FOR SELECT TO authenticated
      USING (madrasa_id IN (SELECT u.madrasa_id FROM public.users u WHERE u.id = auth.uid()));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'sponsorships'
      AND policyname = 'sponsorships_service_all'
  ) THEN
    CREATE POLICY sponsorships_service_all ON public.sponsorships
      FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;

-- Link sponsorship payments on existing public.donations table
ALTER TABLE public.donations
  ADD COLUMN IF NOT EXISTS sponsorship_id uuid REFERENCES public.sponsorships(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_donations_madrasa_sponsorship
  ON public.donations (madrasa_id, sponsorship_id)
  WHERE sponsorship_id IS NOT NULL;
