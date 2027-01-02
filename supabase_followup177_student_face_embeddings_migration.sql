-- =============================================================================
-- FOLLOWUP177: Student Face Embeddings Server Sync (numeric vectors only)
--
-- 100% additive, idempotent, fail-soft migration (safe to run repeatedly).
-- Access model: RLS enabled; ZERO anon/authenticated access; service_role only
-- (matches FOLLOWUP176 security posture).
--
-- Privacy:
--   - Stores ONLY on-device face embedding vectors (comma-separated floats in
--     `vector_json`) so camera-enrolled faces sync across teachers' phones in
--     the same madrasa and survive logout/reinstall.
--   - NO raw photos are ever stored in this table.
--   - Before this migration runs, the face-embeddings API fails soft
--     (PostgreSQL 42P01 -> empty items on GET) without crashing the portal.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.student_face_embeddings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id uuid NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  engine_version text NOT NULL,
  source text NOT NULL CHECK (source IN ('camera', 'profile_photo')),
  sample_index smallint NOT NULL CHECK (sample_index BETWEEN 1 AND 3),
  vector_json text NOT NULL,
  created_by uuid NULL,
  updated_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  deleted_at timestamptz NULL,
  CONSTRAINT student_face_embeddings_unique_sample
    UNIQUE (madrasa_id, student_id, engine_version, source, sample_index)
);

-- Idempotent guard: if the table already existed without the unique
-- constraint (partial/manual creation), add it now.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'student_face_embeddings_unique_sample'
      AND conrelid = 'public.student_face_embeddings'::regclass
  ) THEN
    ALTER TABLE public.student_face_embeddings
      ADD CONSTRAINT student_face_embeddings_unique_sample
      UNIQUE (madrasa_id, student_id, engine_version, source, sample_index);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_student_face_embeddings_sync
  ON public.student_face_embeddings (madrasa_id, engine_version, updated_at);

ALTER TABLE public.student_face_embeddings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.student_face_embeddings FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.student_face_embeddings TO service_role;

DROP POLICY IF EXISTS student_face_embeddings_service_role_all ON public.student_face_embeddings;
CREATE POLICY student_face_embeddings_service_role_all
  ON public.student_face_embeddings
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

COMMIT;
