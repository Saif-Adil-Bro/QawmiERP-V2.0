-- FOLLOWUP145: Additive, fail-soft integrity constraints for public.books stock counts
-- Safe to run multiple times (idempotent) and non-blocking for legacy rows (NOT VALID enforces on all new/updated rows).

DO $$
BEGIN
  IF to_regclass('public.books') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'books_total_copies_non_negative'
        AND conrelid = 'public.books'::regclass
    ) THEN
      ALTER TABLE public.books
        ADD CONSTRAINT books_total_copies_non_negative
        CHECK (total_copies >= 0) NOT VALID;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'books_available_copies_non_negative'
        AND conrelid = 'public.books'::regclass
    ) THEN
      ALTER TABLE public.books
        ADD CONSTRAINT books_available_copies_non_negative
        CHECK (available_copies >= 0) NOT VALID;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'books_available_lte_total'
        AND conrelid = 'public.books'::regclass
    ) THEN
      ALTER TABLE public.books
        ADD CONSTRAINT books_available_lte_total
        CHECK (available_copies <= total_copies) NOT VALID;
    END IF;
  END IF;
END $$;
