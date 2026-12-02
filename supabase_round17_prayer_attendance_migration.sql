-- ============================================================================
-- QawmiERP Round 17 — Congregational Prayer Attendance (জামাতে নামাজের হাজিরা)
-- ============================================================================
-- Idempotent, plain DDL only (NO functions, NO SECURITY DEFINER, NO custom GUCs).
-- Does NOT modify or rewrite existing public.attendance rows.
-- Safe to re-run at any time in Supabase SQL Editor.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.prayer_attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id uuid NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  class_id uuid REFERENCES public.classes(id) ON DELETE SET NULL,
  branch_id uuid,
  date date NOT NULL,
  waqt text NOT NULL CHECK (waqt IN ('fajr', 'zuhr', 'asr', 'maghrib', 'isha')),
  status text NOT NULL CHECK (status IN ('Present', 'Absent', 'Leave')),
  marked_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (madrasa_id, student_id, date, waqt)
);

CREATE INDEX IF NOT EXISTS idx_prayer_attendance_madrasa_date_waqt
  ON public.prayer_attendance (madrasa_id, date, waqt);

CREATE INDEX IF NOT EXISTS idx_prayer_attendance_madrasa_student_date
  ON public.prayer_attendance (madrasa_id, student_id, date);

ALTER TABLE public.prayer_attendance ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'prayer_attendance'
      AND policyname = 'prayer_attendance_tenant_select'
  ) THEN
    CREATE POLICY prayer_attendance_tenant_select ON public.prayer_attendance
      FOR SELECT TO authenticated
      USING (madrasa_id IN (SELECT u.madrasa_id FROM public.users u WHERE u.id = auth.uid()));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'prayer_attendance'
      AND policyname = 'prayer_attendance_service_all'
  ) THEN
    CREATE POLICY prayer_attendance_service_all ON public.prayer_attendance
      FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;
