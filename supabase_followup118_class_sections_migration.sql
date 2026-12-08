-- Standalone, idempotent FOLLOWUP118 SQL migration for Supabase SQL Editor.
-- Director runs this file manually in Supabase SQL Editor.
--
-- Purpose:
--   1. Store per-class sections as a JSONB array on `public.classes`
--      (`sections jsonb NOT NULL DEFAULT '[]'::jsonb`, items shaped `[{"id":"<uuid>","name":"ক"}]`).
--      No new table is created.
--   2. Ensure `section` (name snapshot) and `section_id` (stable section id) columns
--      exist on `public.students` with a partial lookup index for fast counts/renames.
--
-- Pre-migration compatibility:
--   Application reads fail-soft (`sections = []`) if this migration has not been applied yet.

BEGIN;

-- 1. Add `sections` jsonb array column on `public.classes`
ALTER TABLE public.classes
  ADD COLUMN IF NOT EXISTS sections jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Ensure `sections` is always a JSON array (idempotent constraint)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'classes_sections_is_array'
      AND conrelid = 'public.classes'::regclass
  ) THEN
    ALTER TABLE public.classes
      ADD CONSTRAINT classes_sections_is_array
      CHECK (jsonb_typeof(sections) = 'array');
  END IF;
END $$;

-- 2. Ensure `section` and `section_id` columns exist on `public.students`
ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS section text;

ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS section_id text;

-- 3. Partial index for fast per-section student counting and rename snapshot updates
CREATE INDEX IF NOT EXISTS students_madrasa_class_section_idx
  ON public.students (madrasa_id, class_id, section_id)
  WHERE section_id IS NOT NULL;

COMMIT;

-- Post-apply verification query (optional, read-only):
-- SELECT table_name, column_name, data_type, is_nullable, column_default
--   FROM information_schema.columns
--  WHERE table_schema = 'public'
--    AND ((table_name = 'classes' AND column_name = 'sections')
--      OR (table_name = 'students' AND column_name IN ('section', 'section_id')))
--  ORDER BY table_name, column_name;
