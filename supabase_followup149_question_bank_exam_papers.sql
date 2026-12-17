-- FOLLOWUP149: Additive, idempotent migration for question_bank columns & exam_papers table
-- Replaces runtime DDL that previously ran inside app/actions/questions.ts.
-- Safe to run multiple times on staging and production.

CREATE TABLE IF NOT EXISTS public.question_bank (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  madrasa_id UUID REFERENCES public.madrasas(id) ON DELETE CASCADE,
  class_id UUID REFERENCES public.classes(id) ON DELETE CASCADE,
  subject_id UUID REFERENCES public.subjects(id) ON DELETE CASCADE,
  question_type TEXT NOT NULL DEFAULT 'short',
  question_text TEXT NOT NULL,
  options JSONB,
  marks NUMERIC NOT NULL DEFAULT 5,
  chapter TEXT DEFAULT '',
  difficulty TEXT DEFAULT 'medium',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL
);

ALTER TABLE IF EXISTS public.question_bank
  ADD COLUMN IF NOT EXISTS chapter TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS difficulty TEXT DEFAULT 'medium';

CREATE INDEX IF NOT EXISTS idx_question_bank_madrasa_class_subject
  ON public.question_bank (madrasa_id, class_id, subject_id);

CREATE TABLE IF NOT EXISTS public.exam_papers (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  madrasa_id UUID,
  exam_id UUID,
  class_id UUID,
  subject_id UUID,
  title TEXT NOT NULL,
  total_marks INTEGER NOT NULL DEFAULT 100,
  exam_time TEXT DEFAULT '',
  exam_name TEXT DEFAULT '',
  questions JSONB,
  academic_year TEXT DEFAULT '',
  is_archived BOOLEAN DEFAULT false,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc'::text, NOW()) NOT NULL,
  UNIQUE (exam_id, class_id, subject_id)
);

ALTER TABLE IF EXISTS public.exam_papers
  ADD COLUMN IF NOT EXISTS exam_time TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS exam_name TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS academic_year TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT TIMEZONE('utc'::text, NOW());

CREATE INDEX IF NOT EXISTS idx_exam_papers_madrasa_lookup
  ON public.exam_papers (madrasa_id, exam_id, class_id, subject_id);

ALTER TABLE public.exam_papers ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'exam_papers'
      AND policyname = 'Users can manage exam papers in same madrasa'
  ) THEN
    CREATE POLICY "Users can manage exam papers in same madrasa"
      ON public.exam_papers
      FOR ALL
      USING (madrasa_id = public.get_auth_madrasa_id());
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
