-- Round 11 (FOLLOWUP 14): Multi-Branch Support Under One Institution (Phase 1)
-- Safe to run on shared multi-madrasa Supabase DB:
--   * Idempotent (safe to re-run)
--   * Strictly tenant-scoped (every branch belongs to exactly one madrasa_id)
--   * Backfills one main branch (is_main = true) per existing madrasa from its own name/address
--   * Assigns existing unassigned students, classes, and teachers to their own madrasa's main branch
--   * Finance rows (student_fees, fees, expenses, fee_structures) receive nullable branch_id tag ONLY
--     (no money moved, no funds split, no payable/due totals altered)
--   * Does NOT touch student IDs or serials
--   * Editor-safe (no SET qawmi.registry_write='on' function headers)

BEGIN;

-- 1. Create branches table
CREATE TABLE IF NOT EXISTS public.branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id uuid NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  name_bn text NOT NULL,
  name_en text,
  address text,
  phone text,
  is_main boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_branches_madrasa_id
  ON public.branches (madrasa_id);

-- Enforce exactly one main branch per madrasa
CREATE UNIQUE INDEX IF NOT EXISTS idx_branches_one_main_per_madrasa
  ON public.branches (madrasa_id)
  WHERE is_main = true;

-- RLS policies (tenant-scoped, matching existing enterprise tables)
ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'branches' AND policyname = 'branches_tenant_select'
  ) THEN
    CREATE POLICY branches_tenant_select ON public.branches
      FOR SELECT TO authenticated
      USING (
        madrasa_id IN (
          SELECT u.madrasa_id FROM public.users u WHERE u.id = auth.uid()
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'branches' AND policyname = 'branches_service_all'
  ) THEN
    CREATE POLICY branches_service_all ON public.branches
      FOR ALL TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- 2. Add nullable branch_id columns to core tables (safe Phase 1 migration)
DO $$
DECLARE
  tbl text;
  target_tables text[] := ARRAY[
    'students',
    'teachers',
    'classes',
    'attendance',
    'teacher_attendance',
    'fee_structures',
    'student_fees',
    'fees',
    'expenses',
    'notices',
    'routines',
    'biometric_punch_events',
    'users'
  ];
BEGIN
  FOREACH tbl IN ARRAY target_tables LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = tbl
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL',
        tbl
      );
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON public.%I (madrasa_id, branch_id)',
        'idx_' || tbl || '_madrasa_branch',
        tbl
      );
    END IF;
  END LOOP;
END $$;

-- Multi-branch override flag for teachers / staff (default false = scoped to assigned branch)
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS multi_branch_access boolean NOT NULL DEFAULT false;

-- 3. Backfill exactly one main branch per existing madrasa (from its own name/address/phone)
INSERT INTO public.branches (madrasa_id, name_bn, name_en, address, phone, is_main, is_active)
SELECT
  m.id,
  COALESCE(NULLIF(trim(m.name), ''), 'মূল শাখা'),
  COALESCE(NULLIF(trim(m.name), ''), 'Main Branch'),
  m.address,
  m.phone,
  true,
  true
FROM public.madrasas m
WHERE NOT EXISTS (
  SELECT 1 FROM public.branches b
  WHERE b.madrasa_id = m.id AND b.is_main = true
);

-- 4. Backfill existing unassigned classes, students, and teachers to their own madrasa's main branch
--    (strictly tenant-scoped: each row only joins its own madrasa_id's main branch)
UPDATE public.classes c
SET branch_id = b.id
FROM public.branches b
WHERE b.madrasa_id = c.madrasa_id
  AND b.is_main = true
  AND c.branch_id IS NULL;

UPDATE public.students s
SET branch_id = b.id
FROM public.branches b
WHERE b.madrasa_id = s.madrasa_id
  AND b.is_main = true
  AND s.branch_id IS NULL;

UPDATE public.teachers t
SET branch_id = b.id
FROM public.branches b
WHERE b.madrasa_id = t.madrasa_id
  AND b.is_main = true
  AND t.branch_id IS NULL;

-- Note: Finance records (student_fees, fees, expenses, fee_structures) are NOT moved or altered.
-- Their nullable branch_id serves strictly as a reporting tag; NULL rows appear under "All branches"
-- and under the main branch so madrasa-wide totals remain 100% unchanged.

NOTIFY pgrst, 'reload schema';

COMMIT;
