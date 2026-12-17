-- FOLLOWUP145: Additive, idempotent schema declaration for public.exam_routines
-- Ensures exam_routines exists with the canonical columns used by web actions and /api/mobile/exam-routines.
-- Safe to run multiple times (CREATE TABLE IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS public.exam_routines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id UUID NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
  class_id UUID NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  subject_id UUID REFERENCES public.subjects(id) ON DELETE SET NULL,
  exam_date DATE NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  room_number TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_exam_routines_madrasa_exam
  ON public.exam_routines (madrasa_id, exam_id, exam_date);

-- Prevent duplicate routines for the same tenant, exam, class, subject, and date
CREATE UNIQUE INDEX IF NOT EXISTS uq_exam_routines_tenant_exam_class_subject_date
  ON public.exam_routines (
    madrasa_id,
    exam_id,
    class_id,
    COALESCE(subject_id, '00000000-0000-0000-0000-000000000000'::uuid),
    exam_date
  );

-- Enforce tenant Row-Level Security matching other core academic tables
ALTER TABLE public.exam_routines ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'exam_routines'
      AND policyname = 'Users can manage exam_routines in same madrasa'
  ) THEN
    CREATE POLICY "Users can manage exam_routines in same madrasa"
      ON public.exam_routines
      FOR ALL
      USING (madrasa_id = public.get_auth_madrasa_id())
      WITH CHECK (madrasa_id = public.get_auth_madrasa_id());
  END IF;
END $$;
