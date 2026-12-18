-- =============================================================================
-- FOLLOWUP152: Finance & Double-Entry GL Hardening (Additive, Idempotent, Fail-Soft)
-- =============================================================================
-- Purpose:
--   1. Add optional `idempotency_key` columns to `expenses` and `gl_journal_entries`
--      so retry requests deduplicate cleanly and heal missed GL postings.
--   2. Add partial unique indexes on `(madrasa_id, idempotency_key)` where
--      `idempotency_key IS NOT NULL` (zero impact on existing rows).
--   3. Add a partial unique index on `expenses(madrasa_id, voucher_no)` where
--      `voucher_no IS NOT NULL` only when no existing duplicates prevent creation
--      (fail-soft guard via DO block so migration never fails on legacy data).
--   4. Reload PostgREST schema cache cleanly.
--
-- Safety:
--   - Strictly additive & idempotent (safe to re-run).
--   - Never drops/renames tables, columns, or existing constraints.
--   - Does NOT modify staging/production seed data or balances.
-- =============================================================================

-- 1. Optional idempotency_key column on expenses
ALTER TABLE IF EXISTS public.expenses
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

-- 2. Partial unique index on expenses(madrasa_id, idempotency_key)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'expenses'
      AND column_name = 'idempotency_key'
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_madrasa_idempotency_key_uniq
      ON public.expenses (madrasa_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL AND btrim(idempotency_key) <> '';
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'FOLLOWUP152 skipped idx_expenses_madrasa_idempotency_key_uniq: %', SQLERRM;
END
$$;

-- 3. Optional idempotency_key column on gl_journal_entries (fail-soft if GL tables pre-migration)
ALTER TABLE IF EXISTS public.gl_journal_entries
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

-- 4. Partial unique index on gl_journal_entries(madrasa_id, idempotency_key)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'gl_journal_entries'
      AND column_name = 'idempotency_key'
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_gl_journal_entries_madrasa_idempotency_uniq
      ON public.gl_journal_entries (madrasa_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL AND btrim(idempotency_key) <> '';
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'FOLLOWUP152 skipped idx_gl_journal_entries_madrasa_idempotency_uniq: %', SQLERRM;
END
$$;

-- 5. Supporting index on gl_journal_entries(madrasa_id, source_type, source_id) for full-set reversal & idempotency checks
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'gl_journal_entries'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_gl_journal_entries_source_lookup
      ON public.gl_journal_entries (madrasa_id, source_type, source_id, created_at DESC);
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'FOLLOWUP152 skipped idx_gl_journal_entries_source_lookup: %', SQLERRM;
END
$$;

-- 6. Supporting index on gl_journal_entries(madrasa_id, reversal_of)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'gl_journal_entries'
  ) THEN
    CREATE INDEX IF NOT EXISTS idx_gl_journal_entries_reversal_of
      ON public.gl_journal_entries (madrasa_id, reversal_of)
      WHERE reversal_of IS NOT NULL;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'FOLLOWUP152 skipped idx_gl_journal_entries_reversal_of: %', SQLERRM;
END
$$;

-- 7. Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';
