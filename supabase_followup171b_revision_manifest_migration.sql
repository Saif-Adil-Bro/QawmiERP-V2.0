-- =============================================================================
-- FOLLOWUP171B: Revision Manifest + Delta Sync Pilot (No Soft Delete)
--
-- 100% additive, idempotent, fail-soft migration.
-- The application works identically before this migration runs (fail-soft) and
-- automatically enables manifest revision checks + delta sync once applied.
-- Soft delete (`deleted_at`) is intentionally NOT part of this migration (171C).
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Per-tenant, per-table sync revision manifest (`table_sync_revisions`)
--    RLS enabled; service_role only (no anon/authenticated direct access).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.table_sync_revisions (
  madrasa_id UUID NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  table_name TEXT NOT NULL,
  revision BIGINT NOT NULL DEFAULT 1,
  last_changed_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  PRIMARY KEY (madrasa_id, table_name)
);

ALTER TABLE public.table_sync_revisions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.table_sync_revisions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.table_sync_revisions TO service_role;

-- -----------------------------------------------------------------------------
-- 2. Add `updated_at` (where missing) + `(madrasa_id, updated_at DESC)` index
--    on all 13 core tables. Never adds `deleted_at`.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_table TEXT;
  v_core_tables TEXT[] := ARRAY[
    'students',
    'teachers',
    'classes',
    'subjects',
    'attendance',
    'student_fees',
    'expenses',
    'hifz_logs',
    'kitab_logs',
    'notices',
    'exams',
    'exam_results',
    'routines'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_core_tables LOOP
    IF to_regclass(format('public.%I', v_table)) IS NOT NULL THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone(''utc''::text, now())',
        v_table
      );
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON public.%I (madrasa_id, updated_at DESC)',
        'idx_' || v_table || '_madrasa_updated_at',
        v_table
      );
    END IF;
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Trigger functions:
--    a) BEFORE INSERT/UPDATE row trigger sets NEW.updated_at.
--       Named `zz_sync_set_updated_at` so it always fires alphabetically AFTER
--       existing integrity triggers (`aa_treasury_voucher`, `finance_guard_posting`,
--       `hifz_note_projection`, etc.).
--    b) Statement-level AFTER INSERT / UPDATE / DELETE triggers using transition
--       tables (`new_rows` / `old_rows`) so bulk mutations (e.g. 500 attendance
--       rows) acquire only ONE manifest lock per distinct madrasa_id per statement.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_set_row_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_set_row_updated_at() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.sync_bump_table_revision_ins()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  INSERT INTO public.table_sync_revisions (madrasa_id, table_name, revision, last_changed_at)
  SELECT d.madrasa_id, TG_TABLE_NAME, 1, v_now
  FROM (
    SELECT DISTINCT nr.madrasa_id
    FROM new_rows nr
    WHERE nr.madrasa_id IS NOT NULL
    ORDER BY nr.madrasa_id
  ) d
  ON CONFLICT (madrasa_id, table_name)
  DO UPDATE SET
    revision = public.table_sync_revisions.revision + 1,
    last_changed_at = v_now;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_bump_table_revision_ins() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.sync_bump_table_revision_upd()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  INSERT INTO public.table_sync_revisions (madrasa_id, table_name, revision, last_changed_at)
  SELECT d.madrasa_id, TG_TABLE_NAME, 1, v_now
  FROM (
    SELECT DISTINCT u.madrasa_id
    FROM (
      SELECT nr.madrasa_id FROM new_rows nr WHERE nr.madrasa_id IS NOT NULL
      UNION
      SELECT orw.madrasa_id FROM old_rows orw WHERE orw.madrasa_id IS NOT NULL
    ) u
    ORDER BY u.madrasa_id
  ) d
  ON CONFLICT (madrasa_id, table_name)
  DO UPDATE SET
    revision = public.table_sync_revisions.revision + 1,
    last_changed_at = v_now;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_bump_table_revision_upd() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.sync_bump_table_revision_del()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  INSERT INTO public.table_sync_revisions (madrasa_id, table_name, revision, last_changed_at)
  SELECT d.madrasa_id, TG_TABLE_NAME, 1, v_now
  FROM (
    SELECT DISTINCT orw.madrasa_id
    FROM old_rows orw
    WHERE orw.madrasa_id IS NOT NULL
    ORDER BY orw.madrasa_id
  ) d
  ON CONFLICT (madrasa_id, table_name)
  DO UPDATE SET
    revision = public.table_sync_revisions.revision + 1,
    last_changed_at = v_now;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_bump_table_revision_del() FROM PUBLIC, anon, authenticated;

-- Attach BEFORE updated_at + statement-level AFTER INSERT/UPDATE/DELETE triggers
-- across all 13 core tables.
DO $$
DECLARE
  v_table TEXT;
  v_core_tables TEXT[] := ARRAY[
    'students',
    'teachers',
    'classes',
    'subjects',
    'attendance',
    'student_fees',
    'expenses',
    'hifz_logs',
    'kitab_logs',
    'notices',
    'exams',
    'exam_results',
    'routines'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_core_tables LOOP
    IF to_regclass(format('public.%I', v_table)) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS zz_sync_set_updated_at ON public.%I', v_table);
      EXECUTE format(
        'CREATE TRIGGER zz_sync_set_updated_at BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.sync_set_row_updated_at()',
        v_table
      );

      EXECUTE format('DROP TRIGGER IF EXISTS zz_sync_rev_ins ON public.%I', v_table);
      EXECUTE format(
        'CREATE TRIGGER zz_sync_rev_ins AFTER INSERT ON public.%I REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.sync_bump_table_revision_ins()',
        v_table
      );

      EXECUTE format('DROP TRIGGER IF EXISTS zz_sync_rev_upd ON public.%I', v_table);
      EXECUTE format(
        'CREATE TRIGGER zz_sync_rev_upd AFTER UPDATE ON public.%I REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.sync_bump_table_revision_upd()',
        v_table
      );

      EXECUTE format('DROP TRIGGER IF EXISTS zz_sync_rev_del ON public.%I', v_table);
      EXECUTE format(
        'CREATE TRIGGER zz_sync_rev_del AFTER DELETE ON public.%I REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.sync_bump_table_revision_del()',
        v_table
      );
    END IF;
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 4. Sync FOLLOWUP84 `madrasas.meta_revision` into manifest (`table_name='madrasas_meta'`)
--    Statement-level AFTER UPDATE trigger (zero interference with BEFORE guards).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_bump_madrasas_meta_revision()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  INSERT INTO public.table_sync_revisions (madrasa_id, table_name, revision, last_changed_at)
  SELECT
    nr.id,
    'madrasas_meta',
    CASE
      WHEN to_jsonb(nr) ? 'meta_revision' AND (to_jsonb(nr)->>'meta_revision') ~ '^\d+$'
        THEN GREATEST(1, (to_jsonb(nr)->>'meta_revision')::BIGINT)
      ELSE 1
    END,
    v_now
  FROM new_rows nr
  JOIN old_rows orw ON orw.id = nr.id
  WHERE nr.metadata IS DISTINCT FROM orw.metadata
     OR nr.registration_no IS DISTINCT FROM orw.registration_no
  ORDER BY nr.id
  ON CONFLICT (madrasa_id, table_name)
  DO UPDATE SET
    revision = GREATEST(EXCLUDED.revision, public.table_sync_revisions.revision + 1),
    last_changed_at = v_now;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_bump_madrasas_meta_revision() FROM PUBLIC, anon, authenticated;

-- NOTE: no `UPDATE OF metadata, registration_no` column list here — Postgres
-- forbids transition tables on triggers with column lists (0A000). The
-- function itself checks metadata/registration_no DISTINCT, so firing on
-- every UPDATE is equivalent.
DROP TRIGGER IF EXISTS zz_sync_madrasas_meta_rev ON public.madrasas;
CREATE TRIGGER zz_sync_madrasas_meta_rev
  AFTER UPDATE ON public.madrasas
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.sync_bump_madrasas_meta_revision();

-- -----------------------------------------------------------------------------
-- 5. Initial seed for existing madrasas (idempotent, ON CONFLICT DO NOTHING)
-- -----------------------------------------------------------------------------
INSERT INTO public.table_sync_revisions (madrasa_id, table_name, revision, last_changed_at)
SELECT
  m.id,
  t.table_name,
  1,
  timezone('utc'::text, now())
FROM public.madrasas m
CROSS JOIN (
  VALUES
    ('students'),
    ('teachers'),
    ('classes'),
    ('subjects'),
    ('attendance'),
    ('student_fees'),
    ('expenses'),
    ('hifz_logs'),
    ('kitab_logs'),
    ('notices'),
    ('exams'),
    ('exam_results'),
    ('routines')
) AS t(table_name)
ON CONFLICT (madrasa_id, table_name) DO NOTHING;

INSERT INTO public.table_sync_revisions (madrasa_id, table_name, revision, last_changed_at)
SELECT
  m.id,
  'madrasas_meta',
  CASE
    WHEN to_jsonb(m) ? 'meta_revision' AND (to_jsonb(m)->>'meta_revision') ~ '^\d+$'
      THEN (to_jsonb(m)->>'meta_revision')::BIGINT
    ELSE 0
  END,
  timezone('utc'::text, now())
FROM public.madrasas m
ON CONFLICT (madrasa_id, table_name) DO NOTHING;

COMMIT;
