-- Standalone, idempotent FOLLOWUP105 SQL migration for Supabase SQL Editor.
-- Director runs this file manually in Supabase SQL Editor.
--
-- Purpose:
--   Add per-tenant atomic sequential Journal Voucher numbering (`jv_seq`, displayed as `JV-00001`)
--   on `public.treasury_journals`.
--
-- Safety & Drift Protection:
--   1. Does NOT redefine or overwrite `public.treasury_post_journal`, preserving any live DB
--      definition/hotfixes verbatim with zero drift risk.
--   2. Legacy `public.treasury_journals` rows keep `jv_seq = NULL` (NEVER renumbered); application
--      display falls back to `JV-<uuid>` when `jv_seq IS NULL`.
--   3. New inserts allocate `jv_seq = COALESCE(MAX(jv_seq), 0) + 1` inside a `BEFORE INSERT`
--      trigger under the same `public.madrasas FOR UPDATE` row lock already acquired by
--      `treasury_actor(t, a)` — atomic, concurrency-safe, starts at 1 (`JV-00001`), zero artificial
--      floor, no gaps on rejected/idempotent-replay calls, and unique per tenant via partial index.
--   4. Uses `SET search_path = ''` ONLY on function header (42501-safe; zero destructive DDL/DML).

BEGIN;

-- 1. Nullable sequential counter column (legacy rows stay NULL and are never renumbered)
ALTER TABLE public.treasury_journals
  ADD COLUMN IF NOT EXISTS jv_seq bigint;

-- 2. Positive-only check constraint (idempotent)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'treasury_journals_jv_seq_positive'
      AND conrelid = 'public.treasury_journals'::regclass
  ) THEN
    ALTER TABLE public.treasury_journals
      ADD CONSTRAINT treasury_journals_jv_seq_positive
      CHECK (jv_seq IS NULL OR jv_seq >= 1);
  END IF;
END $$;

-- 3. Per-tenant uniqueness + fast MAX(jv_seq) index (partial so legacy NULL rows coexist safely)
CREATE UNIQUE INDEX IF NOT EXISTS treasury_journals_madrasa_jv_seq_uidx
  ON public.treasury_journals (madrasa_id, jv_seq)
  WHERE jv_seq IS NOT NULL;

-- 4. Atomic per-tenant allocator triggered at INSERT time (covers treasury_post_journal and all callers)
CREATE OR REPLACE FUNCTION public.treasury_assign_jv_seq()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  next_seq bigint;
BEGIN
  IF NEW.jv_seq IS NULL THEN
    -- Serialize concurrent postings per tenant using the same institution row lock as treasury_actor.
    PERFORM 1
      FROM public.madrasas
     WHERE id = NEW.madrasa_id
       FOR UPDATE;

    SELECT COALESCE(MAX(jv_seq), 0) + 1
      INTO next_seq
      FROM public.treasury_journals
     WHERE madrasa_id = NEW.madrasa_id
       AND jv_seq IS NOT NULL;

    NEW.jv_seq := next_seq;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.treasury_assign_jv_seq() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS treasury_assign_jv_seq ON public.treasury_journals;
CREATE TRIGGER treasury_assign_jv_seq
  BEFORE INSERT ON public.treasury_journals
  FOR EACH ROW
  EXECUTE FUNCTION public.treasury_assign_jv_seq();

GRANT SELECT ON public.treasury_journals TO service_role;

COMMIT;

-- Post-apply verification query (optional, read-only):
-- SELECT column_name, data_type, is_nullable
--   FROM information_schema.columns
--  WHERE table_schema = 'public' AND table_name = 'treasury_journals' AND column_name = 'jv_seq';
-- SELECT tgname, tgenabled FROM pg_trigger
--  WHERE tgrelid = 'public.treasury_journals'::regclass AND tgname = 'treasury_assign_jv_seq';
