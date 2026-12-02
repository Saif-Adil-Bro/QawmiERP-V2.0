-- ============================================================================
-- QawmiERP Round 19 — Darul Ifta / Fatwa Questions (দারুল ইফতা / ফতোয়া)
-- ============================================================================
-- Idempotent, plain DDL only (NO functions, NO SECURITY DEFINER, NO custom GUCs).
-- Two-state v1 lifecycle: status IN ('pending', 'answered').
-- asker_contact is private and never exposed on public endpoints.
-- Safe to re-run at any time in Supabase SQL Editor.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.fatwa_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id uuid NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  asker_name text NOT NULL,
  asker_contact text NULL,
  question text NOT NULL,
  category text NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'answered')),
  assigned_to uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  answer text NULL,
  references_text text NULL,
  answered_by uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  answered_at timestamptz NULL,
  is_public boolean NOT NULL DEFAULT false,
  source text NOT NULL DEFAULT 'internal' CHECK (source IN ('public', 'internal')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_fatwa_questions_madrasa_status_created
  ON public.fatwa_questions (madrasa_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_fatwa_questions_public_archive
  ON public.fatwa_questions (madrasa_id, answered_at DESC)
  WHERE status = 'answered' AND is_public = true;

ALTER TABLE public.fatwa_questions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'fatwa_questions'
      AND policyname = 'fatwa_questions_tenant_select'
  ) THEN
    CREATE POLICY fatwa_questions_tenant_select ON public.fatwa_questions
      FOR SELECT TO authenticated
      USING (madrasa_id IN (SELECT u.madrasa_id FROM public.users u WHERE u.id = auth.uid()));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'fatwa_questions'
      AND policyname = 'fatwa_questions_service_all'
  ) THEN
    CREATE POLICY fatwa_questions_service_all ON public.fatwa_questions
      FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;
