-- ============================================================================
-- QawmiERP Round 16 — Library Barcodes & Overdue Fines
-- ============================================================================
-- Idempotent, plain DDL only (NO functions, NO SECURITY DEFINER, NO custom GUCs).
-- Safe to re-run at any time in Supabase SQL Editor.
--
-- Changes:
--   1. public.books: add barcode (TEXT) + per-tenant unique index when non-null
--   2. public.book_issues: add fine_amount, fine_status (NONE/DUE/PAID/WAIVED),
--      fine_paid_at, fine_waived_reason + CHECK constraint + partial index
-- ============================================================================

-- 1. Books barcode column + per-tenant uniqueness
ALTER TABLE public.books
  ADD COLUMN IF NOT EXISTS barcode text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_books_madrasa_barcode
  ON public.books (madrasa_id, barcode)
  WHERE barcode IS NOT NULL;

-- 2. Book issues overdue fine tracking columns
ALTER TABLE public.book_issues
  ADD COLUMN IF NOT EXISTS fine_amount numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fine_status text NOT NULL DEFAULT 'NONE',
  ADD COLUMN IF NOT EXISTS fine_paid_at timestamptz,
  ADD COLUMN IF NOT EXISTS fine_waived_reason text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'book_issues_fine_status_check'
      AND conrelid = 'public.book_issues'::regclass
  ) THEN
    ALTER TABLE public.book_issues
      ADD CONSTRAINT book_issues_fine_status_check
      CHECK (fine_status IN ('NONE', 'DUE', 'PAID', 'WAIVED'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'book_issues_fine_amount_nonneg_check'
      AND conrelid = 'public.book_issues'::regclass
  ) THEN
    ALTER TABLE public.book_issues
      ADD CONSTRAINT book_issues_fine_amount_nonneg_check
      CHECK (fine_amount >= 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_book_issues_madrasa_fine_status
  ON public.book_issues (madrasa_id, fine_status)
  WHERE fine_status <> 'NONE';
