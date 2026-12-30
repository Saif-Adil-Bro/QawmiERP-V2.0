-- =============================================================================
-- FOLLOWUP171C: Soft Delete (`deleted_at`) Conversion for Core Tables
--
-- 100% additive, idempotent, fail-soft migration.
-- The application runs identically before this migration is applied (fail-soft
-- fallback on missing `deleted_at` column) and activates soft-delete reads,
-- writes, partial unique indexes, and delta `deleted_ids` tombstones once run.
--
-- IMPORTANT LIVE-DB CHECK NOTE:
-- All RPC updates below are derived from the latest deployed repository
-- migrations (170, 171A, 154B, Round 9 biometric, Sequential Receipt,
-- Hifz Upgrade, Finance Integrity, Finance Cashbooks, Portal Parity).
-- If any out-of-band hotfix was ever applied directly in Supabase SQL Editor,
-- inspect `pg_get_functiondef(...)` before running this script.
--
-- FK CASCADE POLICY (soft-delete never triggers ON DELETE CASCADE):
--   * Financial history (`fee_payments`, `fee_payment_allocations`, `fees`,
--     `fee_discount_waivers`, `expenses`, `treasury_memos`, `donations`,
--     `gl_journal_entries`, paid `student_fees`) is NEVER deleted.
--   * `students`: blocked when active attendance or fee/payment history exists;
--     soft-delete preserves any historical rows while hiding student from active
--     lists, counts, dashboard, attendance, messaging, and fee generation.
--     Issued `roll_number` and `student_id` serials are NEVER reused.
--   * `exams` -> `exam_results`: soft-deleting an unlocked unpublished exam
--     cascades `deleted_at = now()` to child `exam_results` in application logic,
--     and `dashboard_exam_pass_summary` + BI MVs also filter `e.deleted_at IS NULL`.
--   * `classes` / `subjects` / `teachers`: blocked when active linked rows exist
--     (excluding already soft-deleted core rows); historical attribution on logs
--     is preserved rather than nulled.
--   * `student_fees`: `finance_edit_bills` only allows soft-deleting UNPAID
--     unallocated bills in open periods; paid bills and receipts remain immutable.
--   * `expenses`: continues using `status = 'VOID'` + `voided_at` + GL reversal
--     (never hard-deleted); `deleted_at` column + read filter added for parity.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Add `deleted_at TIMESTAMPTZ NULL` + partial indexes to all 13 core tables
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
        'ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL',
        v_table
      );
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON public.%I (madrasa_id) WHERE deleted_at IS NULL',
        'idx_' || v_table || '_madrasa_active',
        v_table
      );
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON public.%I (madrasa_id, deleted_at DESC) WHERE deleted_at IS NOT NULL',
        'idx_' || v_table || '_madrasa_deleted_at',
        v_table
      );
    END IF;
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Partial Unique Indexes (`WHERE deleted_at IS NULL`)
--
-- Unique Constraint Audit across all 13 core tables:
--   KEEP AS-IS (NEVER convert to partial):
--     * students(madrasa_id, id)  [hifz_students_tenant_key, students_health_tenant_key] -> PK composite FK backing
--     * teachers(madrasa_id, id)  [hifz_teachers_tenant_key] -> PK composite FK backing
--     * expenses(madrasa_id, voucher_no) [uniq_expenses_voucher_no] -> issued voucher serials NEVER reused
--     * expenses(madrasa_id, payroll_record_id) [expenses_one_salary_payment] -> 1 salary voucher per payroll
--     * expenses(madrasa_id, idempotency_key) [idx_expenses_madrasa_idempotency_key_uniq] -> retry dedupe
--     * students.roll_number / student_id -> no DB unique constraint; TS enforces non-reuse across deleted rows
--
--   CONVERT TO PARTIAL (`WHERE deleted_at IS NULL`) — reason documented per table:
--     1) attendance(student_id, date): soft-deleting a cancelled leave or mistaken
--        attendance row leaves `deleted_at IS NOT NULL`; a non-partial constraint
--        would throw `23505` when marking attendance or approving a new leave for
--        the same student & date.
--     2) hifz_logs(student_id, log_date): soft-deleting a daily Hifz log and
--        re-entering for the same student & date would otherwise throw `23505`.
--     3) exam_results(exam_id, student_id, subject_name): clearing/soft-deleting a
--        mark cell and re-entering marks for the same exam/student/subject would
--        otherwise throw `23505`.
--     4) student_fees(madrasa_id, session_id, student_id, fee_type_id, billing_period):
--        soft-deleting an unpaid generated fee bill and regenerating the monthly
--        bill for the same period would otherwise throw `23505`.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_con RECORD;
BEGIN
  -- 2a. attendance(student_id, date)
  -- Dropping old non-partial UNIQUE constraint so soft-deleted attendance rows
  -- do not block marking/leave re-entry on the same (student_id, date).
  IF to_regclass('public.attendance') IS NOT NULL THEN
    FOR v_con IN
      SELECT c.conname
      FROM pg_constraint c
      WHERE c.conrelid = 'public.attendance'::regclass
        AND c.contype = 'u'
        AND (
          SELECT array_agg(a.attname::text ORDER BY u.ord)
          FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
          JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.attnum
        ) = ARRAY['student_id', 'date']
    LOOP
      EXECUTE format('ALTER TABLE public.attendance DROP CONSTRAINT IF EXISTS %I', v_con.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_student_date_active
      ON public.attendance (student_id, date)
      WHERE deleted_at IS NULL;
  END IF;

  -- 2b. hifz_logs(student_id, log_date)
  -- Dropping old non-partial UNIQUE constraint so soft-deleted daily Hifz logs
  -- do not block re-recording the same (student_id, log_date).
  IF to_regclass('public.hifz_logs') IS NOT NULL THEN
    FOR v_con IN
      SELECT c.conname
      FROM pg_constraint c
      WHERE c.conrelid = 'public.hifz_logs'::regclass
        AND c.contype = 'u'
        AND (
          SELECT array_agg(a.attname::text ORDER BY u.ord)
          FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
          JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.attnum
        ) = ARRAY['student_id', 'log_date']
    LOOP
      EXECUTE format('ALTER TABLE public.hifz_logs DROP CONSTRAINT IF EXISTS %I', v_con.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_hifz_logs_student_date_active
      ON public.hifz_logs (student_id, log_date)
      WHERE deleted_at IS NULL;
  END IF;

  -- 2c. exam_results(exam_id, student_id, subject_name)
  -- Dropping old non-partial UNIQUE constraint so cleared/soft-deleted marks
  -- do not block re-entering marks for the same (exam_id, student_id, subject_name).
  IF to_regclass('public.exam_results') IS NOT NULL THEN
    FOR v_con IN
      SELECT c.conname
      FROM pg_constraint c
      WHERE c.conrelid = 'public.exam_results'::regclass
        AND c.contype = 'u'
        AND (
          SELECT array_agg(a.attname::text ORDER BY u.ord)
          FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
          JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.attnum
        ) = ARRAY['exam_id', 'student_id', 'subject_name']
    LOOP
      EXECUTE format('ALTER TABLE public.exam_results DROP CONSTRAINT IF EXISTS %I', v_con.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_exam_results_unique_active
      ON public.exam_results (exam_id, student_id, subject_name)
      WHERE deleted_at IS NULL;
  END IF;

  -- 2d. student_fees(madrasa_id, session_id, student_id, fee_type_id, billing_period)
  -- Dropping old non-partial UNIQUE constraint so soft-deleted unpaid bills
  -- do not block regenerating bills for the same period.
  IF to_regclass('public.student_fees') IS NOT NULL THEN
    FOR v_con IN
      SELECT c.conname
      FROM pg_constraint c
      WHERE c.conrelid = 'public.student_fees'::regclass
        AND c.contype = 'u'
        AND (
          SELECT array_agg(a.attname::text ORDER BY u.ord)
          FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
          JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.attnum
        ) = ARRAY['madrasa_id', 'session_id', 'student_id', 'fee_type_id', 'billing_period']
    LOOP
      EXECUTE format('ALTER TABLE public.student_fees DROP CONSTRAINT IF EXISTS %I', v_con.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_student_fees_unique_active
      ON public.student_fees (madrasa_id, session_id, student_id, fee_type_id, billing_period)
      WHERE deleted_at IS NULL;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Updated Dashboard, Messaging, Attendance & Hifz Read/Summary RPCs
--    (filter `deleted_at IS NULL` on all core tables so deleted rows never leak)
-- -----------------------------------------------------------------------------

-- 3a. Dashboard 30-day Attendance Summary RPC (from FOLLOWUP171A)
CREATE OR REPLACE FUNCTION public.dashboard_attendance_30d_summary(
  p_madrasa_id UUID,
  p_today DATE
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'present', COALESCE(COUNT(*) FILTER (WHERE a.status = 'Present'), 0)::BIGINT,
    'absent',  COALESCE(COUNT(*) FILTER (WHERE a.status = 'Absent'), 0)::BIGINT,
    'leave',   COALESCE(COUNT(*) FILTER (WHERE a.status = 'Leave'), 0)::BIGINT,
    'late',    COALESCE(COUNT(*) FILTER (WHERE a.status = 'Late'), 0)::BIGINT
  )
  FROM public.attendance a
  WHERE a.madrasa_id = p_madrasa_id
    AND a.deleted_at IS NULL
    AND a.date >= (p_today - 30)
    AND a.date <= p_today
    AND (
      NOT EXISTS (
        SELECT 1
        FROM public.students s0
        WHERE s0.madrasa_id = p_madrasa_id
          AND s0.deleted_at IS NULL
      )
      OR EXISTS (
        SELECT 1
        FROM public.students s
        WHERE s.id = a.student_id
          AND s.madrasa_id = p_madrasa_id
          AND s.deleted_at IS NULL
      )
    );
$$;

REVOKE ALL ON FUNCTION public.dashboard_attendance_30d_summary(UUID, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dashboard_attendance_30d_summary(UUID, DATE) TO service_role;

-- 3b. Dashboard Exam Pass Summary RPC (from FOLLOWUP171A)
CREATE OR REPLACE FUNCTION public.dashboard_exam_pass_summary(
  p_madrasa_id UUID
)
RETURNS TABLE(
  exam_id UUID,
  exam TEXT,
  pass_rate NUMERIC,
  evaluated_students BIGINT,
  passed_students BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_meta JSONB := '{}'::JSONB;
  v_grading_cfg JSONB := NULL;
  v_rules_json JSONB := NULL;
  v_min_pass_pct NUMERIC := 33;
BEGIN
  SELECT COALESCE(m.metadata, '{}'::JSONB)
  INTO v_meta
  FROM public.madrasas m
  WHERE m.id = p_madrasa_id;

  SELECT es.setting_value
  INTO v_grading_cfg
  FROM public.exam_settings es
  WHERE es.madrasa_id = p_madrasa_id
    AND es.scope_key = '__global__'
    AND es.setting_key = 'grading_config'
  LIMIT 1;

  IF v_grading_cfg IS NULL THEN
    v_grading_cfg := COALESCE(v_meta->'exam_grading_config', v_meta->'exam_grade_scale');
  END IF;

  IF v_grading_cfg IS NOT NULL THEN
    IF jsonb_typeof(v_grading_cfg) = 'array' THEN
      v_rules_json := v_grading_cfg;
    ELSIF jsonb_typeof(v_grading_cfg->'rules') = 'array' THEN
      v_rules_json := v_grading_cfg->'rules';
    ELSIF jsonb_typeof(v_grading_cfg->'grade_rules') = 'array' THEN
      v_rules_json := v_grading_cfg->'grade_rules';
    END IF;
  END IF;

  IF v_rules_json IS NOT NULL AND jsonb_array_length(v_rules_json) > 0 THEN
    SELECT MIN(LEAST(100, GREATEST(0, COALESCE((r->>'minPercentage')::NUMERIC, 0))))
    INTO v_min_pass_pct
    FROM jsonb_array_elements(v_rules_json) AS r
    WHERE jsonb_typeof(r) = 'object'
      AND NULLIF(BTRIM(COALESCE(r->>'label', '')), '') IS NOT NULL
      AND COALESCE((r->>'isFail')::BOOLEAN, FALSE) = FALSE
      AND LEAST(100, GREATEST(0, COALESCE((r->>'minPercentage')::NUMERIC, 0))) > 0;
  END IF;

  IF v_min_pass_pct IS NULL THEN
    v_min_pass_pct := 33;
  END IF;

  RETURN QUERY
  WITH pub_settings AS (
    SELECT es.scope_key, es.setting_value
    FROM public.exam_settings es
    WHERE es.madrasa_id = p_madrasa_id
      AND es.setting_key = 'publish_info'
  ),
  published_exams AS (
    SELECT
      e.id AS ex_id,
      COALESCE(NULLIF(BTRIM(e.title), ''), 'অজানা পরীক্ষা') AS ex_title,
      COALESCE(
        (
          SELECT NULLIF(BTRIM(ev.setting_value->>'fail_policy'), '')
          FROM public.exam_settings ev
          WHERE ev.madrasa_id = p_madrasa_id
            AND ev.scope_key = e.id::TEXT
            AND ev.setting_key = 'evaluation_rules'
          LIMIT 1
        ),
        NULLIF(BTRIM(COALESCE(v_meta->'exam_evaluation_rules'->(e.id::TEXT)->>'fail_policy', '')), ''),
        'compulsory_subject_fail'
      ) AS fail_policy,
      COALESCE(
        (
          SELECT cs.setting_value
          FROM public.exam_settings cs
          WHERE cs.madrasa_id = p_madrasa_id
            AND cs.scope_key = e.id::TEXT
            AND cs.setting_key = 'compulsory_subjects'
            AND jsonb_typeof(cs.setting_value) = 'object'
          LIMIT 1
        ),
        CASE
          WHEN jsonb_typeof(v_meta->'exam_compulsory_subjects'->(e.id::TEXT)) = 'object'
          THEN v_meta->'exam_compulsory_subjects'->(e.id::TEXT)
          ELSE '{}'::JSONB
        END
      ) AS compulsory_map
    FROM public.exams e
    LEFT JOIN pub_settings ps ON ps.scope_key = e.id::TEXT
    WHERE e.madrasa_id = p_madrasa_id
      AND e.deleted_at IS NULL
      AND CASE
        WHEN ps.scope_key IS NOT NULL THEN
          COALESCE((ps.setting_value->>'is_published')::BOOLEAN, FALSE)
        WHEN (COALESCE(v_meta->'published_exams', '{}'::JSONB) ? e.id::TEXT) THEN
          COALESCE((v_meta->'published_exams'->(e.id::TEXT)->>'is_published')::BOOLEAN, FALSE)
        ELSE
          e.status = 'Published'
      END
  ),
  valid_results AS (
    SELECT
      er.exam_id AS ex_id,
      er.student_id,
      s.class_id,
      BTRIM(COALESCE(er.subject_name, '')) AS subject_name,
      LEAST(er.total_marks::NUMERIC, GREATEST(0::NUMERIC, er.marks_obtained::NUMERIC)) AS marks_obtained,
      er.total_marks::NUMERIC AS total_marks
    FROM public.exam_results er
    JOIN published_exams pe ON pe.ex_id = er.exam_id
    LEFT JOIN public.students s
      ON s.id = er.student_id
     AND s.madrasa_id = p_madrasa_id
    WHERE er.madrasa_id = p_madrasa_id
      AND er.deleted_at IS NULL
      AND (s.id IS NULL OR s.deleted_at IS NULL)
      AND er.student_id IS NOT NULL
      AND er.total_marks IS NOT NULL
      AND er.total_marks > 0
      AND er.marks_obtained IS NOT NULL
      AND er.marks_obtained >= 0
      AND NULLIF(BTRIM(COALESCE(er.subject_name, '')), '') IS NOT NULL
  ),
  student_exams AS (
    SELECT DISTINCT vr.ex_id, vr.student_id, vr.class_id
    FROM valid_results vr
  ),
  defined_subjects AS (
    SELECT DISTINCT ON (se.ex_id, se.student_id, BTRIM(es.subject_name))
      se.ex_id,
      se.student_id,
      se.class_id,
      BTRIM(es.subject_name) AS subject_name,
      es.total_marks::NUMERIC AS def_total_marks,
      es.pass_marks::NUMERIC AS def_pass_marks
    FROM student_exams se
    JOIN public.exam_subjects es
      ON es.madrasa_id = p_madrasa_id
     AND es.exam_id = se.ex_id
     AND (se.class_id IS NULL OR es.class_id IS NULL OR es.class_id = se.class_id)
    WHERE NULLIF(BTRIM(COALESCE(es.subject_name, '')), '') IS NOT NULL
    ORDER BY se.ex_id, se.student_id, BTRIM(es.subject_name), es.created_at DESC
  ),
  has_defined AS (
    SELECT DISTINCT ds.ex_id, ds.student_id
    FROM defined_subjects ds
  ),
  subject_rows AS (
    SELECT
      ds.ex_id,
      ds.student_id,
      ds.class_id,
      ds.subject_name,
      (vr.subject_name IS NOT NULL) AS has_entered,
      COALESCE(vr.marks_obtained, 0::NUMERIC) AS obt_m,
      CASE
        WHEN COALESCE(vr.total_marks, 0) > 0 THEN vr.total_marks
        WHEN COALESCE(ds.def_total_marks, 0) > 0 THEN ds.def_total_marks
        ELSE 100::NUMERIC
      END AS max_m,
      CASE
        WHEN ds.def_pass_marks IS NOT NULL AND ds.def_pass_marks >= 0 THEN ds.def_pass_marks
        ELSE 33::NUMERIC
      END AS pass_marks
    FROM defined_subjects ds
    LEFT JOIN valid_results vr
      ON vr.ex_id = ds.ex_id
     AND vr.student_id = ds.student_id
     AND vr.subject_name = ds.subject_name
    UNION ALL
    SELECT
      vr.ex_id,
      vr.student_id,
      vr.class_id,
      vr.subject_name,
      TRUE AS has_entered,
      vr.marks_obtained AS obt_m,
      CASE WHEN vr.total_marks > 0 THEN vr.total_marks ELSE 100::NUMERIC END AS max_m,
      33::NUMERIC AS pass_marks
    FROM valid_results vr
    WHERE NOT EXISTS (
      SELECT 1
      FROM has_defined hd
      WHERE hd.ex_id = vr.ex_id
        AND hd.student_id = vr.student_id
    )
  ),
  student_summaries AS (
    SELECT
      sr.ex_id,
      sr.student_id,
      pe.ex_title,
      pe.fail_policy,
      BOOL_OR(sr.has_entered) AS has_marks,
      SUM(sr.obt_m) AS total_obtained,
      SUM(sr.max_m) AS total_max,
      COUNT(*) FILTER (WHERE sr.has_entered AND sr.obt_m < sr.pass_marks) AS failed_subject_count,
      COUNT(*) FILTER (
        WHERE sr.has_entered
          AND sr.obt_m < sr.pass_marks
          AND CASE
            WHEN sr.class_id IS NOT NULL
             AND (pe.compulsory_map ? (sr.class_id::TEXT || ':' || sr.subject_name))
            THEN COALESCE((pe.compulsory_map->>(sr.class_id::TEXT || ':' || sr.subject_name))::BOOLEAN, TRUE)
            ELSE TRUE
          END
      ) AS failed_compulsory_count
    FROM subject_rows sr
    JOIN published_exams pe ON pe.ex_id = sr.ex_id
    GROUP BY sr.ex_id, sr.student_id, pe.ex_title, pe.fail_policy
  ),
  student_pass AS (
    SELECT
      ss.ex_id,
      ss.ex_title,
      CASE
        WHEN ss.fail_policy = 'any_subject_fail' THEN
          NOT (
            ss.failed_subject_count > 0
            OR (CASE WHEN ss.total_max > 0 THEN (ss.total_obtained / ss.total_max) * 100.0 ELSE 0 END) < v_min_pass_pct
          )
        WHEN ss.fail_policy = 'percentage_only' THEN
          NOT (
            (CASE WHEN ss.total_max > 0 THEN (ss.total_obtained / ss.total_max) * 100.0 ELSE 0 END) < v_min_pass_pct
          )
        ELSE
          NOT (
            ss.failed_compulsory_count > 0
            OR (CASE WHEN ss.total_max > 0 THEN (ss.total_obtained / ss.total_max) * 100.0 ELSE 0 END) < v_min_pass_pct
          )
      END AS is_passed
    FROM student_summaries ss
    WHERE ss.has_marks = TRUE
  )
  SELECT
    sp.ex_id AS exam_id,
    sp.ex_title AS exam,
    ROUND((COUNT(*) FILTER (WHERE sp.is_passed)::NUMERIC / COUNT(*)::NUMERIC) * 100.0, 1) AS pass_rate,
    COUNT(*)::BIGINT AS evaluated_students,
    COUNT(*) FILTER (WHERE sp.is_passed)::BIGINT AS passed_students
  FROM student_pass sp
  GROUP BY sp.ex_id, sp.ex_title
  HAVING COUNT(*) > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.dashboard_exam_pass_summary(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dashboard_exam_pass_summary(UUID) TO service_role;

-- 3c. Messaging RPCs (from FOLLOWUP170 — exclude soft-deleted students)
CREATE OR REPLACE FUNCTION public.messaging_list_conversations_page(
  p_madrasa_id UUID,
  p_actor_kind TEXT,
  p_user_id UUID,
  p_linked_student_ids UUID[] DEFAULT NULL,
  p_allowed_class_ids UUID[] DEFAULT NULL,
  p_student_id UUID DEFAULT NULL,
  p_type TEXT DEFAULT NULL,
  p_cursor_ts TIMESTAMPTZ DEFAULT NULL,
  p_cursor_id UUID DEFAULT NULL,
  p_limit INT DEFAULT 20
)
RETURNS SETOF public.conversations
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT c.*
  FROM public.conversations c
  JOIN public.students s
    ON s.id = c.student_id
   AND s.madrasa_id = p_madrasa_id
   AND s.deleted_at IS NULL
  WHERE c.madrasa_id = p_madrasa_id
    AND (p_student_id IS NULL OR c.student_id = p_student_id)
    AND (p_type IS NULL OR c.type = p_type)
    AND (
      CASE p_actor_kind
        WHEN 'guardian' THEN
          p_linked_student_ids IS NOT NULL
          AND cardinality(p_linked_student_ids) > 0
          AND c.student_id = ANY(p_linked_student_ids)
        WHEN 'teacher' THEN
          c.type = 'GUARDIAN_TEACHER'
          AND p_allowed_class_ids IS NOT NULL
          AND cardinality(p_allowed_class_ids) > 0
          AND s.class_id = ANY(p_allowed_class_ids)
          AND (
            c.teacher_user_id = p_user_id
            OR EXISTS (
              SELECT 1
              FROM public.conversation_participants cp
              WHERE cp.conversation_id = c.id
                AND cp.madrasa_id = p_madrasa_id
                AND cp.user_id = p_user_id
            )
          )
        WHEN 'admin' THEN
          TRUE
        ELSE
          FALSE
      END
    )
    AND (
      p_cursor_ts IS NULL
      OR COALESCE(c.last_message_at, c.created_at) < p_cursor_ts
      OR (
        COALESCE(c.last_message_at, c.created_at) = p_cursor_ts
        AND p_cursor_id IS NOT NULL
        AND c.id::TEXT < p_cursor_id::TEXT
      )
    )
  ORDER BY COALESCE(c.last_message_at, c.created_at) DESC, c.id::TEXT DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50) + 1;
$$;

REVOKE ALL ON FUNCTION public.messaging_list_conversations_page(UUID, TEXT, UUID, UUID[], UUID[], UUID, TEXT, TIMESTAMPTZ, UUID, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.messaging_list_conversations_page(UUID, TEXT, UUID, UUID[], UUID[], UUID, TEXT, TIMESTAMPTZ, UUID, INT) TO service_role;

CREATE OR REPLACE FUNCTION public.messaging_unread_summary(
  p_madrasa_id UUID,
  p_actor_kind TEXT,
  p_user_id UUID,
  p_linked_student_ids UUID[] DEFAULT NULL,
  p_allowed_class_ids UUID[] DEFAULT NULL
)
RETURNS TABLE(conversation_id UUID, unread_count BIGINT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH accessible AS (
    SELECT c.id
    FROM public.conversations c
    JOIN public.students s
      ON s.id = c.student_id
     AND s.madrasa_id = p_madrasa_id
     AND s.deleted_at IS NULL
    WHERE c.madrasa_id = p_madrasa_id
      AND (
        CASE p_actor_kind
          WHEN 'guardian' THEN
            p_linked_student_ids IS NOT NULL
            AND cardinality(p_linked_student_ids) > 0
            AND c.student_id = ANY(p_linked_student_ids)
          WHEN 'teacher' THEN
            c.type = 'GUARDIAN_TEACHER'
            AND p_allowed_class_ids IS NOT NULL
            AND cardinality(p_allowed_class_ids) > 0
            AND s.class_id = ANY(p_allowed_class_ids)
            AND (
              c.teacher_user_id = p_user_id
              OR EXISTS (
                SELECT 1
                FROM public.conversation_participants cp2
                WHERE cp2.conversation_id = c.id
                  AND cp2.madrasa_id = p_madrasa_id
                  AND cp2.user_id = p_user_id
              )
            )
          WHEN 'admin' THEN
            TRUE
          ELSE
            FALSE
        END
      )
  ),
  ptrs AS (
    SELECT
      a.id AS conversation_id,
      cp.last_read_at,
      lm.id AS ptr_msg_id,
      lm.created_at AS ptr_msg_created_at
    FROM accessible a
    LEFT JOIN public.conversation_participants cp
      ON cp.conversation_id = a.id
     AND cp.madrasa_id = p_madrasa_id
     AND cp.user_id = p_user_id
    LEFT JOIN public.messages lm
      ON lm.id = cp.last_read_message_id
     AND lm.conversation_id = a.id
     AND lm.madrasa_id = p_madrasa_id
     AND lm.deleted_at IS NULL
  )
  SELECT
    m.conversation_id,
    COUNT(*)::BIGINT AS unread_count
  FROM public.messages m
  JOIN ptrs p ON p.conversation_id = m.conversation_id
  WHERE m.madrasa_id = p_madrasa_id
    AND m.deleted_at IS NULL
    AND m.sender_id <> p_user_id
    AND (
      CASE
        WHEN p.ptr_msg_id IS NOT NULL THEN
          (m.created_at > p.ptr_msg_created_at)
          OR (m.created_at = p.ptr_msg_created_at AND m.id::TEXT > p.ptr_msg_id::TEXT)
        WHEN p.last_read_at IS NOT NULL THEN
          m.created_at > p.last_read_at
        ELSE
          TRUE
      END
    )
  GROUP BY m.conversation_id
  HAVING COUNT(*) > 0;
$$;

REVOKE ALL ON FUNCTION public.messaging_unread_summary(UUID, TEXT, UUID, UUID[], UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.messaging_unread_summary(UUID, TEXT, UUID, UUID[], UUID[]) TO service_role;

-- 3d. Attendance Monthly Summary RPC (from FOLLOWUP170)
CREATE OR REPLACE FUNCTION public.attendance_monthly_summary(
  p_madrasa_id UUID,
  p_start_date DATE,
  p_end_date DATE,
  p_type TEXT,
  p_class_ids UUID[] DEFAULT NULL
)
RETURNS TABLE(
  person_id UUID,
  present_count BIGINT,
  absent_count BIGINT,
  late_count BIGINT,
  leave_count BIGINT,
  total_count BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_type = 'student' THEN
    RETURN QUERY
    SELECT
      a.student_id AS person_id,
      COUNT(*) FILTER (WHERE a.status = 'Present')::BIGINT AS present_count,
      COUNT(*) FILTER (WHERE a.status = 'Absent')::BIGINT AS absent_count,
      COUNT(*) FILTER (WHERE a.status = 'Late')::BIGINT AS late_count,
      COUNT(*) FILTER (WHERE a.status = 'Leave')::BIGINT AS leave_count,
      COUNT(*) FILTER (WHERE a.status IN ('Present', 'Absent', 'Late', 'Leave'))::BIGINT AS total_count
    FROM public.attendance a
    LEFT JOIN public.students s
      ON s.id = a.student_id
     AND s.madrasa_id = p_madrasa_id
    WHERE a.madrasa_id = p_madrasa_id
      AND a.deleted_at IS NULL
      AND (s.id IS NULL OR s.deleted_at IS NULL)
      AND a.date >= p_start_date
      AND a.date <= p_end_date
      AND (p_class_ids IS NULL OR (s.id IS NOT NULL AND s.deleted_at IS NULL AND s.class_id = ANY(p_class_ids)))
    GROUP BY a.student_id;
  ELSIF p_type = 'teacher' THEN
    RETURN QUERY
    SELECT
      ta.teacher_id AS person_id,
      COUNT(*) FILTER (WHERE ta.status = 'Present')::BIGINT AS present_count,
      COUNT(*) FILTER (WHERE ta.status = 'Absent')::BIGINT AS absent_count,
      COUNT(*) FILTER (WHERE ta.status = 'Late')::BIGINT AS late_count,
      COUNT(*) FILTER (WHERE ta.status = 'Leave')::BIGINT AS leave_count,
      COUNT(*) FILTER (WHERE ta.status IN ('Present', 'Absent', 'Late', 'Leave'))::BIGINT AS total_count
    FROM public.teacher_attendance ta
    LEFT JOIN public.teachers t
      ON t.id = ta.teacher_id
     AND t.madrasa_id = p_madrasa_id
    WHERE ta.madrasa_id = p_madrasa_id
      AND (t.id IS NULL OR t.deleted_at IS NULL)
      AND ta.date >= p_start_date
      AND ta.date <= p_end_date
    GROUP BY ta.teacher_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.attendance_monthly_summary(UUID, DATE, DATE, TEXT, UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attendance_monthly_summary(UUID, DATE, DATE, TEXT, UUID[]) TO service_role;

-- 3e. Hifz Recount & Daily Activity RPCs (from supabase_hifz_upgrade_migration.sql)
CREATE OR REPLACE FUNCTION public.hifz_recount(t uuid, s uuid) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE seen integer[] := '{}'; dates date[] := '{}'; r record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('hifz:' || t::text || ':' || s::text, 0));
  PERFORM 1 FROM public.students WHERE madrasa_id=t AND id=s AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  FOR r IN SELECT l.log_date,p FROM public.hifz_logs l CROSS JOIN LATERAL
    (VALUES(1,l.morning_session_done,l.morning_para_from,l.morning_para_to),
           (2,l.afternoon_session_done,l.afternoon_para_from,l.afternoon_para_to)) AS v(slot,done,lo,hi)
    CROSS JOIN LATERAL generate_series(v.lo,v.hi) p
    WHERE l.madrasa_id=t AND l.student_id=s AND l.deleted_at IS NULL AND l.student_category='khatmi' AND done
    ORDER BY l.log_date,slot,p LOOP
    IF NOT r.p=ANY(seen) THEN seen:=array_append(seen,r.p); END IF;
    IF cardinality(seen)=30 THEN dates:=array_append(dates,r.log_date); seen:='{}'; END IF;
  END LOOP;
  INSERT INTO public.hifz_student_profiles(student_id,madrasa_id,current_khatam_paras_done,total_khatams_completed,khatam_completion_dates)
    VALUES(s,t,ARRAY(SELECT unnest(seen) ORDER BY 1),cardinality(dates),dates)
    ON CONFLICT(student_id) DO UPDATE SET current_khatam_paras_done=excluded.current_khatam_paras_done,
      total_khatams_completed=excluded.total_khatams_completed,khatam_completion_dates=excluded.khatam_completion_dates,updated_at=now();
END $$;

CREATE OR REPLACE FUNCTION public.hifz_log_activity(p_tenant uuid,p_date date)
RETURNS TABLE(student_id uuid,entered_today boolean) LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT l.student_id,bool_or(l.log_date=p_date) FROM public.hifz_logs l
  WHERE l.madrasa_id=p_tenant AND l.deleted_at IS NULL GROUP BY l.student_id
$$;

REVOKE ALL ON FUNCTION public.hifz_recount(uuid,uuid),public.hifz_log_activity(uuid,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.hifz_recount(uuid,uuid),public.hifz_log_activity(uuid,date) TO service_role;

-- -----------------------------------------------------------------------------
-- 4. Updated Finance Summary & Billing RPCs
--    (filter `deleted_at IS NULL` on active students / unpaid student_fees /
--     expenses while NEVER altering or deleting historical fee_payments/receipts)
-- -----------------------------------------------------------------------------

-- 4a. Accounting Hub KPI Summary RPC (from FOLLOWUP170)
CREATE OR REPLACE FUNCTION public.finance_fee_dashboard_summary(
  p_madrasa_id UUID,
  p_today DATE,
  p_month_prefix TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_meta JSONB;
  v_has_meta_fees BOOLEAN := FALSE;
  v_has_legacy_mismatch BOOLEAN := FALSE;
  v_has_dup_receipt BOOLEAN := FALSE;
  v_total_students BIGINT := 0;
  v_total_due NUMERIC := 0;
  v_session_payable NUMERIC := 0;
  v_session_collected NUMERIC := 0;
  v_session_due NUMERIC := 0;
  v_total_collected NUMERIC := 0;
  v_this_month_collection NUMERIC := 0;
  v_today_collection NUMERIC := 0;
  v_total_payments_count BIGINT := 0;
  v_method_breakdown JSONB := '{}'::JSONB;
  v_type_breakdown JSONB := '{}'::JSONB;
  v_recent_payments JSONB := '[]'::JSONB;
  v_audit_logs JSONB := '[]'::JSONB;
BEGIN
  SELECT COALESCE(m.metadata, '{}'::JSONB)
  INTO v_meta
  FROM public.madrasas m
  WHERE m.id = p_madrasa_id;

  v_has_meta_fees :=
    (jsonb_typeof(v_meta->'student_fees') = 'array' AND jsonb_array_length(v_meta->'student_fees') > 0)
    OR (jsonb_typeof(v_meta->'payments') = 'array' AND jsonb_array_length(v_meta->'payments') > 0);

  IF v_has_meta_fees THEN
    RETURN jsonb_build_object('fallback_required', TRUE, 'reason', 'legacy_metadata_present');
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.fee_payments fp
    WHERE fp.madrasa_id = p_madrasa_id
      AND NULLIF(BTRIM(COALESCE(fp.receipt_no, '')), '') IS NOT NULL
    GROUP BY UPPER(BTRIM(fp.receipt_no))
    HAVING COUNT(*) > 1
  ) INTO v_has_dup_receipt;

  IF v_has_dup_receipt THEN
    RETURN jsonb_build_object('fallback_required', TRUE, 'reason', 'duplicate_receipt_no');
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.fee_payments fp
    LEFT JOIN public.fees f
      ON f.id::TEXT = fp.db_fee_id::TEXT
     AND f.madrasa_id = p_madrasa_id
    WHERE fp.madrasa_id = p_madrasa_id
      AND fp.db_fee_id IS NOT NULL
      AND (
        f.id IS NULL
        OR (f.student_id IS NOT NULL AND fp.student_id IS NOT NULL AND f.student_id <> fp.student_id)
        OR ROUND(COALESCE(fp.total_amount_received, 0) * 100) <> ROUND(COALESCE(f.amount, 0) * 100)
        OR (
          NULLIF(BTRIM(COALESCE(fp.receipt_no, '')), '') IS NOT NULL
          AND COALESCE(f.notes, '') ~* '\[(?:রিসিট(?:\s*নং)?|রসিদ(?:\s*নং)?|অনলাইন পেমেন্ট|Receipt(?:\s*No\.?)?):\s*([^|\]]+)'
          AND UPPER(BTRIM((regexp_match(f.notes, '\[(?:রিসিট(?:\s*নং)?|রসিদ(?:\s*নং)?|অনলাইন পেমেন্ট|Receipt(?:\s*No\.?)?):\s*([^|\]]+)', 'i'))[1])) <> UPPER(BTRIM(fp.receipt_no))
        )
        OR (
          f.status IS NOT NULL
          AND (
            (UPPER(BTRIM(COALESCE(fp.status, ''))) IN ('VOID', 'VOIDED', 'REVERSED') OR COALESCE(fp.notes, '') ~* '\[VOID:')
            <>
            (UPPER(BTRIM(COALESCE(f.status, ''))) IN ('VOID', 'VOIDED', 'REVERSED') OR COALESCE(f.notes, '') ~* '\[VOID:')
          )
        )
      )
  ) OR EXISTS (
    SELECT 1
    FROM public.fees f
    WHERE f.madrasa_id = p_madrasa_id
      AND (
        SELECT COUNT(*)
        FROM public.fee_payments fp
        WHERE fp.madrasa_id = p_madrasa_id
          AND fp.db_fee_id::TEXT = f.id::TEXT
      ) <> 1
  ) INTO v_has_legacy_mismatch;

  IF v_has_legacy_mismatch THEN
    RETURN jsonb_build_object('fallback_required', TRUE, 'reason', 'legacy_fees_reconciliation');
  END IF;

  SELECT COUNT(*)::BIGINT
  INTO v_total_students
  FROM public.students s
  WHERE s.madrasa_id = p_madrasa_id
    AND s.deleted_at IS NULL;

  SELECT
    COALESCE(SUM(COALESCE(sf.due_amount, 0)), 0),
    COALESCE(SUM(COALESCE(sf.payable_amount, 0)), 0),
    COALESCE(SUM(
      CASE
        WHEN COALESCE(sf.paid_amount, 0) > 0 THEN sf.paid_amount
        ELSE GREATEST(0, COALESCE(sf.payable_amount, 0) - COALESCE(sf.due_amount, 0))
      END
    ), 0),
    COALESCE(SUM(COALESCE(sf.due_amount, 0)), 0)
  INTO v_total_due, v_session_payable, v_session_collected, v_session_due
  FROM public.student_fees sf
  WHERE sf.madrasa_id = p_madrasa_id
    AND sf.deleted_at IS NULL;

  WITH active_fp AS (
    SELECT
      fp.id,
      fp.receipt_no,
      fp.student_id,
      fp.student_name,
      fp.student_roll,
      fp.class_name,
      COALESCE(fp.total_amount_received, 0) AS amount,
      COALESCE(NULLIF(BTRIM(fp.payment_method), ''), 'Cash') AS method,
      COALESCE(fp.payment_date::TEXT, to_char(fp.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')) AS eff_date,
      fp.payment_date,
      fp.status,
      fp.created_at
    FROM public.fee_payments fp
    WHERE fp.madrasa_id = p_madrasa_id
      AND UPPER(BTRIM(COALESCE(fp.status, 'COMPLETED'))) NOT IN ('VOID', 'REVERSED', 'VOIDED')
      AND COALESCE(fp.notes, '') !~* '\[VOID:'
  )
  SELECT
    COALESCE(SUM(amount), 0),
    COALESCE(SUM(amount) FILTER (WHERE LEFT(eff_date, 7) = p_month_prefix), 0),
    COALESCE(SUM(amount) FILTER (WHERE eff_date = p_today::TEXT), 0),
    COUNT(*)::BIGINT
  INTO v_total_collected, v_this_month_collection, v_today_collection, v_total_payments_count
  FROM active_fp;

  WITH active_fp AS (
    SELECT
      COALESCE(NULLIF(BTRIM(fp.payment_method), ''), 'Cash') AS method,
      COALESCE(fp.total_amount_received, 0) AS amount
    FROM public.fee_payments fp
    WHERE fp.madrasa_id = p_madrasa_id
      AND UPPER(BTRIM(COALESCE(fp.status, 'COMPLETED'))) NOT IN ('VOID', 'REVERSED', 'VOIDED')
      AND COALESCE(fp.notes, '') !~* '\[VOID:'
  )
  SELECT COALESCE(jsonb_object_agg(method, total_amt), '{}'::JSONB)
  INTO v_method_breakdown
  FROM (
    SELECT method, SUM(amount) AS total_amt
    FROM active_fp
    GROUP BY method
  ) t;

  WITH active_ids AS (
    SELECT fp.id, COALESCE(fp.total_amount_received, 0) AS total_amount_received
    FROM public.fee_payments fp
    WHERE fp.madrasa_id = p_madrasa_id
      AND UPPER(BTRIM(COALESCE(fp.status, 'COMPLETED'))) NOT IN ('VOID', 'REVERSED', 'VOIDED')
      AND COALESCE(fp.notes, '') !~* '\[VOID:'
  ),
  alloc_rows AS (
    SELECT
      COALESCE(a.fee_type_name, 'মাসিক ফি') AS type_name,
      COALESCE(a.allocated_amount, 0) AS amt
    FROM active_ids p
    JOIN public.fee_payment_allocations a ON a.payment_id = p.id
    UNION ALL
    SELECT
      'মাসিক ফি' AS type_name,
      p.total_amount_received AS amt
    FROM active_ids p
    WHERE NOT EXISTS (
      SELECT 1 FROM public.fee_payment_allocations a WHERE a.payment_id = p.id
    )
  )
  SELECT COALESCE(jsonb_object_agg(type_name, total_amt), '{}'::JSONB)
  INTO v_type_breakdown
  FROM (
    SELECT type_name, SUM(amt) AS total_amt
    FROM alloc_rows
    GROUP BY type_name
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(r)::JSONB), '[]'::JSONB)
  INTO v_recent_payments
  FROM (
    SELECT
      fp.id,
      fp.receipt_no,
      fp.student_id,
      COALESCE(
        NULLIF(BTRIM(fp.student_name), ''),
        NULLIF(BTRIM(CONCAT_WS(' ', s.first_name, s.last_name)), ''),
        ''
      ) AS student_name,
      fp.student_roll,
      fp.class_name,
      COALESCE(fp.total_amount_received, 0) AS total_amount_received,
      fp.payment_date,
      fp.payment_method,
      fp.status,
      fp.created_at
    FROM public.fee_payments fp
    LEFT JOIN public.students s
      ON s.id = fp.student_id
     AND s.madrasa_id = p_madrasa_id
    WHERE fp.madrasa_id = p_madrasa_id
      AND UPPER(BTRIM(COALESCE(fp.status, 'COMPLETED'))) NOT IN ('VOID', 'REVERSED', 'VOIDED')
      AND COALESCE(fp.notes, '') !~* '\[VOID:'
    ORDER BY fp.created_at DESC
    LIMIT 10
  ) r;

  SELECT COALESCE(jsonb_agg(row_to_json(al)::JSONB), '[]'::JSONB)
  INTO v_audit_logs
  FROM (
    SELECT id, madrasa_id, action, user_name, user_role, record_id, details, created_at
    FROM public.fee_audit_logs
    WHERE madrasa_id = p_madrasa_id
    ORDER BY created_at DESC
    LIMIT 5
  ) al;

  RETURN jsonb_build_object(
    'fallback_required', FALSE,
    'totalCollected', v_total_collected,
    'verifiedCollected', v_total_collected,
    'reviewCollected', 0,
    'reviewPaymentsCount', 0,
    'totalDue', v_total_due,
    'sessionPayable', v_session_payable,
    'sessionCollected', v_session_collected,
    'sessionDue', v_session_due,
    'thisMonthCollection', v_this_month_collection,
    'todayCollection', v_today_collection,
    'totalPaymentsCount', v_total_payments_count,
    'totalStudentsCount', v_total_students,
    'methodBreakdown', v_method_breakdown,
    'typeBreakdown', v_type_breakdown,
    'recentPayments', v_recent_payments,
    'auditLogs', v_audit_logs
  );
END;
$$;

REVOKE ALL ON FUNCTION public.finance_fee_dashboard_summary(UUID, DATE, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finance_fee_dashboard_summary(UUID, DATE, TEXT) TO service_role;

-- 4b. Main Dashboard Finance Summary RPC (from FOLLOWUP170 — filter expenses.deleted_at IS NULL)
CREATE OR REPLACE FUNCTION public.finance_dashboard_summary(
  p_madrasa_id UUID,
  p_today DATE,
  p_funds JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_meta JSONB;
  v_has_meta_collections BOOLEAN := FALSE;
  v_has_meta_mahfils BOOLEAN := FALSE;
  v_has_meta_bazar BOOLEAN := FALSE;
  v_has_meta_payments BOOLEAN := FALSE;
  v_has_lillah_fund BOOLEAN := FALSE;

  v_don_fallback BOOLEAN := FALSE;
  v_don_income NUMERIC := 0;
  v_don_today NUMERIC := 0;
  v_don_monthly JSONB := '{}'::JSONB;
  v_don_ambig_ids TEXT[] := '{}';

  v_exp_fallback BOOLEAN := FALSE;
  v_exp_total NUMERIC := 0;
  v_exp_today NUMERIC := 0;
  v_exp_monthly JSONB := '{}'::JSONB;
  v_exp_ambig_ids TEXT[] := '{}';

  v_baz_fallback BOOLEAN := FALSE;
  v_baz_total NUMERIC := 0;
  v_baz_today NUMERIC := 0;
  v_baz_monthly JSONB := '{}'::JSONB;
  v_baz_ambig_ids TEXT[] := '{}';

  v_fee_fallback BOOLEAN := FALSE;
  v_fee_income NUMERIC := 0;
  v_fee_today NUMERIC := 0;
  v_fee_monthly JSONB := '{}'::JSONB;
  v_fee_ambig_ids TEXT[] := '{}';
  v_fee_reconciled BOOLEAN := FALSE;

  v_journal_delta NUMERIC := 0;
  v_review_journal_delta NUMERIC := 0;
BEGIN
  SELECT COALESCE(m.metadata, '{}'::JSONB)
  INTO v_meta
  FROM public.madrasas m
  WHERE m.id = p_madrasa_id;

  v_has_meta_collections :=
    (jsonb_typeof(v_meta->'donor_subscription_payments') = 'array' AND jsonb_array_length(v_meta->'donor_subscription_payments') > 0)
    OR (jsonb_typeof(v_meta->'donation_box_logs') = 'array' AND jsonb_array_length(v_meta->'donation_box_logs') > 0)
    OR (jsonb_typeof(v_meta->'online_donations') = 'array' AND jsonb_array_length(v_meta->'online_donations') > 0)
    OR (jsonb_typeof(v_meta->'qurbani_leather_records') = 'array' AND jsonb_array_length(v_meta->'qurbani_leather_records') > 0)
    OR (jsonb_typeof(v_meta->'leather_batches') = 'array' AND jsonb_array_length(v_meta->'leather_batches') > 0);

  v_has_meta_mahfils :=
    (jsonb_typeof(v_meta->'mahfils') = 'array' AND jsonb_array_length(v_meta->'mahfils') > 0);

  v_has_meta_bazar :=
    (jsonb_typeof(v_meta->'boarding_bazar_logs') = 'array' AND jsonb_array_length(v_meta->'boarding_bazar_logs') > 0);

  v_has_meta_payments :=
    (jsonb_typeof(v_meta->'payments') = 'array' AND jsonb_array_length(v_meta->'payments') > 0)
    OR (jsonb_typeof(v_meta->'student_fees') = 'array' AND jsonb_array_length(v_meta->'student_fees') > 0);

  SELECT EXISTS (
    SELECT 1
    FROM jsonb_to_recordset(COALESCE(p_funds, '[]'::JSONB)) AS f(id TEXT, name TEXT, code TEXT)
    WHERE f.id = 'fund-lillah'
  ) INTO v_has_lillah_fund;

  -- 1. Treasury Journals
  WITH fund_ids AS (
    SELECT f.id
    FROM jsonb_to_recordset(COALESCE(p_funds, '[]'::JSONB)) AS f(id TEXT, name TEXT, code TEXT)
  ),
  legs AS (
    SELECT tj.from_fund AS fund_id, -COALESCE(tj.amount, 0) AS delta
    FROM public.treasury_journals tj
    WHERE tj.madrasa_id = p_madrasa_id
      AND COALESCE(tj.posting_date::TEXT, to_char(tj.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')) <= p_today::TEXT
      AND tj.kind IN ('TRANSFER', 'ADJUST_OUT')
      AND COALESCE(tj.amount, 0) <> 0
    UNION ALL
    SELECT tj.to_fund AS fund_id, COALESCE(tj.amount, 0) AS delta
    FROM public.treasury_journals tj
    WHERE tj.madrasa_id = p_madrasa_id
      AND COALESCE(tj.posting_date::TEXT, to_char(tj.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')) <= p_today::TEXT
      AND tj.kind IN ('TRANSFER', 'OPENING', 'ADJUST_IN')
      AND COALESCE(tj.amount, 0) <> 0
  )
  SELECT
    COALESCE(SUM(l.delta), 0),
    COALESCE(SUM(l.delta) FILTER (
      WHERE l.fund_id IS NULL
         OR l.fund_id = '__review__'
         OR NOT EXISTS (SELECT 1 FROM fund_ids fi WHERE fi.id = l.fund_id)
    ), 0)
  INTO v_journal_delta, v_review_journal_delta
  FROM legs l;

  -- 2. Donations
  IF v_has_meta_collections OR v_has_meta_mahfils THEN
    v_don_fallback := TRUE;
  ELSE
    WITH funds AS (
      SELECT f.id, LOWER(BTRIM(COALESCE(f.name, ''))) AS lname, LOWER(BTRIM(COALESCE(f.code, ''))) AS lcode, LOWER(BTRIM(COALESCE(f.id, ''))) AS lid
      FROM jsonb_to_recordset(COALESCE(p_funds, '[]'::JSONB)) AS f(id TEXT, name TEXT, code TEXT)
    ),
    classified AS (
      SELECT
        d.id::TEXT AS id,
        COALESCE(d.amount, 0) AS amount,
        COALESCE(d.donation_date::TEXT, to_char(d.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')) AS eff_date,
        (
          COALESCE(d.amount, 0) > 0
          AND COALESCE(d.notes, '') !~* '(\bFUND(?:_NAME)?:|\[FUND:|মাহফিল)'
          AND COALESCE(d.receipt_no, '') !~* '^(MHF-|EXP-MHF)'
          AND EXISTS (
            SELECT 1 FROM funds f
            WHERE f.id = d.fund_id
              AND NULLIF(BTRIM(COALESCE(d.fund_name, '')), '') IS NOT NULL
              AND LOWER(BTRIM(d.fund_name)) IN (f.lname, f.lcode, f.lid)
              AND (
                NULLIF(BTRIM(COALESCE(d.donation_type, '')), '') IS NULL
                OR LOWER(BTRIM(d.donation_type)) IN ('অনুদান', 'donation', f.lname, f.lcode, f.lid)
              )
          )
        ) AS is_clean
      FROM public.donations d
      WHERE d.madrasa_id = p_madrasa_id
        AND UPPER(BTRIM(COALESCE(d.status, 'COMPLETED'))) <> 'VOID'
        AND COALESCE(d.notes, '') NOT LIKE '%[VOID:%'
        AND COALESCE(d.amount, 0) <> 0
        AND COALESCE(d.donation_date::TEXT, to_char(d.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')) <= p_today::TEXT
    )
    SELECT
      COALESCE(SUM(amount) FILTER (WHERE is_clean), 0),
      COALESCE(SUM(amount) FILTER (WHERE is_clean AND eff_date = p_today::TEXT), 0),
      COALESCE(ARRAY_AGG(id) FILTER (WHERE NOT is_clean), '{}')
    INTO v_don_income, v_don_today, v_don_ambig_ids
    FROM classified;

    IF cardinality(v_don_ambig_ids) > 250 THEN
      v_don_fallback := TRUE;
      v_don_income := 0;
      v_don_today := 0;
      v_don_ambig_ids := '{}';
    ELSE
      WITH funds AS (
        SELECT f.id, LOWER(BTRIM(COALESCE(f.name, ''))) AS lname, LOWER(BTRIM(COALESCE(f.code, ''))) AS lcode, LOWER(BTRIM(COALESCE(f.id, ''))) AS lid
        FROM jsonb_to_recordset(COALESCE(p_funds, '[]'::JSONB)) AS f(id TEXT, name TEXT, code TEXT)
      )
      SELECT COALESCE(jsonb_object_agg(ym, total_amt), '{}'::JSONB)
      INTO v_don_monthly
      FROM (
        SELECT
          LEFT(COALESCE(d.donation_date::TEXT, to_char(d.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')), 7) AS ym,
          SUM(COALESCE(d.amount, 0)) AS total_amt
        FROM public.donations d
        WHERE d.madrasa_id = p_madrasa_id
          AND UPPER(BTRIM(COALESCE(d.status, 'COMPLETED'))) <> 'VOID'
          AND COALESCE(d.notes, '') NOT LIKE '%[VOID:%'
          AND COALESCE(d.amount, 0) > 0
          AND COALESCE(d.donation_date::TEXT, to_char(d.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')) <= p_today::TEXT
          AND COALESCE(d.notes, '') !~* '(\bFUND(?:_NAME)?:|\[FUND:|মাহফিল)'
          AND COALESCE(d.receipt_no, '') !~* '^(MHF-|EXP-MHF)'
          AND EXISTS (
            SELECT 1 FROM funds f
            WHERE f.id = d.fund_id
              AND NULLIF(BTRIM(COALESCE(d.fund_name, '')), '') IS NOT NULL
              AND LOWER(BTRIM(d.fund_name)) IN (f.lname, f.lcode, f.lid)
              AND (
                NULLIF(BTRIM(COALESCE(d.donation_type, '')), '') IS NULL
                OR LOWER(BTRIM(d.donation_type)) IN ('অনুদান', 'donation', f.lname, f.lcode, f.lid)
              )
          )
        GROUP BY 1
      ) m
      WHERE ym IS NOT NULL AND ym <> '';
    END IF;
  END IF;

  -- 3. Expenses (filters `e.deleted_at IS NULL`)
  IF v_has_meta_mahfils THEN
    v_exp_fallback := TRUE;
  ELSE
    WITH funds AS (
      SELECT f.id, LOWER(BTRIM(COALESCE(f.name, ''))) AS lname, LOWER(BTRIM(COALESCE(f.code, ''))) AS lcode, LOWER(BTRIM(COALESCE(f.id, ''))) AS lid
      FROM jsonb_to_recordset(COALESCE(p_funds, '[]'::JSONB)) AS f(id TEXT, name TEXT, code TEXT)
    ),
    classified AS (
      SELECT
        e.id::TEXT AS id,
        COALESCE(e.amount, 0) AS amount,
        COALESCE(e.expense_date::TEXT, to_char(e.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')) AS eff_date,
        (
          COALESCE(e.amount, 0) > 0
          AND COALESCE(e.description, '') !~* '(\bFUND(?:_NAME)?:|\[FUND:|মাহফিল|MHF-|EXP-MHF)'
          AND COALESCE(e.voucher_no, '') !~* '^(MHF-|EXP-MHF)'
          AND EXISTS (
            SELECT 1 FROM funds f
            WHERE f.id = e.fund_id
              AND NULLIF(BTRIM(COALESCE(e.fund_name, '')), '') IS NOT NULL
              AND LOWER(BTRIM(e.fund_name)) IN (f.lname, f.lcode, f.lid)
          )
        ) AS is_clean
      FROM public.expenses e
      WHERE e.madrasa_id = p_madrasa_id
        AND e.deleted_at IS NULL
        AND UPPER(BTRIM(COALESCE(e.status, 'COMPLETED'))) <> 'VOID'
        AND COALESCE(e.description, '') !~* '\[VOID:'
        AND COALESCE(e.amount, 0) <> 0
        AND COALESCE(e.expense_date::TEXT, to_char(e.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')) <= p_today::TEXT
    )
    SELECT
      COALESCE(SUM(amount) FILTER (WHERE is_clean), 0),
      COALESCE(SUM(amount) FILTER (WHERE is_clean AND eff_date = p_today::TEXT), 0),
      COALESCE(ARRAY_AGG(id) FILTER (WHERE NOT is_clean), '{}')
    INTO v_exp_total, v_exp_today, v_exp_ambig_ids
    FROM classified;

    IF cardinality(v_exp_ambig_ids) > 250 THEN
      v_exp_fallback := TRUE;
      v_exp_total := 0;
      v_exp_today := 0;
      v_exp_ambig_ids := '{}';
    ELSE
      WITH funds AS (
        SELECT f.id, LOWER(BTRIM(COALESCE(f.name, ''))) AS lname, LOWER(BTRIM(COALESCE(f.code, ''))) AS lcode, LOWER(BTRIM(COALESCE(f.id, ''))) AS lid
        FROM jsonb_to_recordset(COALESCE(p_funds, '[]'::JSONB)) AS f(id TEXT, name TEXT, code TEXT)
      )
      SELECT COALESCE(jsonb_object_agg(ym, total_amt), '{}'::JSONB)
      INTO v_exp_monthly
      FROM (
        SELECT
          LEFT(COALESCE(e.expense_date::TEXT, to_char(e.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')), 7) AS ym,
          SUM(COALESCE(e.amount, 0)) AS total_amt
        FROM public.expenses e
        WHERE e.madrasa_id = p_madrasa_id
          AND e.deleted_at IS NULL
          AND UPPER(BTRIM(COALESCE(e.status, 'COMPLETED'))) <> 'VOID'
          AND COALESCE(e.description, '') !~* '\[VOID:'
          AND COALESCE(e.amount, 0) > 0
          AND COALESCE(e.expense_date::TEXT, to_char(e.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')) <= p_today::TEXT
          AND COALESCE(e.description, '') !~* '(\bFUND(?:_NAME)?:|\[FUND:|মাহফিল|MHF-|EXP-MHF)'
          AND COALESCE(e.voucher_no, '') !~* '^(MHF-|EXP-MHF)'
          AND EXISTS (
            SELECT 1 FROM funds f
            WHERE f.id = e.fund_id
              AND NULLIF(BTRIM(COALESCE(e.fund_name, '')), '') IS NOT NULL
              AND LOWER(BTRIM(e.fund_name)) IN (f.lname, f.lcode, f.lid)
          )
        GROUP BY 1
      ) m
      WHERE ym IS NOT NULL AND ym <> '';
    END IF;
  END IF;

  -- 4. Bazar expenses
  IF v_has_meta_bazar THEN
    v_baz_fallback := TRUE;
  ELSE
    WITH funds AS (
      SELECT f.id, LOWER(BTRIM(COALESCE(f.name, ''))) AS lname, LOWER(BTRIM(COALESCE(f.code, ''))) AS lcode, LOWER(BTRIM(COALESCE(f.id, ''))) AS lid
      FROM jsonb_to_recordset(COALESCE(p_funds, '[]'::JSONB)) AS f(id TEXT, name TEXT, code TEXT)
    ),
    classified AS (
      SELECT
        b.id::TEXT AS id,
        COALESCE(b.amount, 0) AS amount,
        COALESCE(b.expense_date::TEXT, to_char(b.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')) AS eff_date,
        (
          COALESCE(b.amount, 0) > 0
          AND COALESCE(b.items_details, '') !~* '\bFUND(?:_NAME)?:'
          AND (
            (
              v_has_lillah_fund
              AND NULLIF(BTRIM(COALESCE(b.fund_id, '')), '') IS NULL
              AND NULLIF(BTRIM(COALESCE(b.fund_name, '')), '') IS NULL
            )
            OR EXISTS (
              SELECT 1 FROM funds f
              WHERE f.id = b.fund_id
                AND NULLIF(BTRIM(COALESCE(b.fund_name, '')), '') IS NOT NULL
                AND LOWER(BTRIM(b.fund_name)) IN (f.lname, f.lcode, f.lid)
            )
          )
        ) AS is_clean
      FROM public.bazar_expenses b
      WHERE b.madrasa_id = p_madrasa_id
        AND UPPER(BTRIM(COALESCE(b.status, 'COMPLETED'))) <> 'VOID'
        AND COALESCE(b.items_details, '') !~* '\[VOID:'
        AND COALESCE(b.amount, 0) <> 0
        AND COALESCE(b.expense_date::TEXT, to_char(b.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')) <= p_today::TEXT
    )
    SELECT
      COALESCE(SUM(amount) FILTER (WHERE is_clean), 0),
      COALESCE(SUM(amount) FILTER (WHERE is_clean AND eff_date = p_today::TEXT), 0),
      COALESCE(ARRAY_AGG(id) FILTER (WHERE NOT is_clean), '{}')
    INTO v_baz_total, v_baz_today, v_baz_ambig_ids
    FROM classified;

    IF cardinality(v_baz_ambig_ids) > 250 THEN
      v_baz_fallback := TRUE;
      v_baz_total := 0;
      v_baz_today := 0;
      v_baz_ambig_ids := '{}';
    ELSE
      WITH funds AS (
        SELECT f.id, LOWER(BTRIM(COALESCE(f.name, ''))) AS lname, LOWER(BTRIM(COALESCE(f.code, ''))) AS lcode, LOWER(BTRIM(COALESCE(f.id, ''))) AS lid
        FROM jsonb_to_recordset(COALESCE(p_funds, '[]'::JSONB)) AS f(id TEXT, name TEXT, code TEXT)
      )
      SELECT COALESCE(jsonb_object_agg(ym, total_amt), '{}'::JSONB)
      INTO v_baz_monthly
      FROM (
        SELECT
          LEFT(COALESCE(b.expense_date::TEXT, to_char(b.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')), 7) AS ym,
          SUM(COALESCE(b.amount, 0)) AS total_amt
        FROM public.bazar_expenses b
        WHERE b.madrasa_id = p_madrasa_id
          AND UPPER(BTRIM(COALESCE(b.status, 'COMPLETED'))) <> 'VOID'
          AND COALESCE(b.items_details, '') !~* '\[VOID:'
          AND COALESCE(b.amount, 0) > 0
          AND COALESCE(b.expense_date::TEXT, to_char(b.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')) <= p_today::TEXT
          AND COALESCE(b.items_details, '') !~* '\bFUND(?:_NAME)?:'
          AND (
            (
              v_has_lillah_fund
              AND NULLIF(BTRIM(COALESCE(b.fund_id, '')), '') IS NULL
              AND NULLIF(BTRIM(COALESCE(b.fund_name, '')), '') IS NULL
            )
            OR EXISTS (
              SELECT 1 FROM funds f
              WHERE f.id = b.fund_id
                AND NULLIF(BTRIM(COALESCE(b.fund_name, '')), '') IS NOT NULL
                AND LOWER(BTRIM(b.fund_name)) IN (f.lname, f.lcode, f.lid)
            )
          )
        GROUP BY 1
      ) m
      WHERE ym IS NOT NULL AND ym <> '';
    END IF;
  END IF;

  -- 5. Fee payments (historical receipts preserved intact)
  IF v_has_meta_payments THEN
    v_fee_fallback := TRUE;
  ELSE
    SELECT
      NOT EXISTS (
        SELECT 1
        FROM public.fee_payments fp
        WHERE fp.madrasa_id = p_madrasa_id
          AND NULLIF(BTRIM(COALESCE(fp.receipt_no, '')), '') IS NOT NULL
        GROUP BY UPPER(BTRIM(fp.receipt_no))
        HAVING COUNT(*) > 1
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.fee_payments fp
        LEFT JOIN public.fees f
          ON f.id::TEXT = fp.db_fee_id::TEXT
         AND f.madrasa_id = p_madrasa_id
        WHERE fp.madrasa_id = p_madrasa_id
          AND fp.db_fee_id IS NOT NULL
          AND (
            f.id IS NULL
            OR (f.student_id IS NOT NULL AND fp.student_id IS NOT NULL AND f.student_id <> fp.student_id)
            OR ROUND(COALESCE(fp.total_amount_received, 0) * 100) <> ROUND(COALESCE(f.amount, 0) * 100)
            OR (
              NULLIF(BTRIM(COALESCE(fp.receipt_no, '')), '') IS NOT NULL
              AND COALESCE(f.notes, '') ~* '\[(?:রিসিট(?:\s*নং)?|রসিদ(?:\s*নং)?|অনলাইন পেমেন্ট|Receipt(?:\s*No\.?)?):\s*([^|\]]+)'
              AND UPPER(BTRIM((regexp_match(f.notes, '\[(?:রিসিট(?:\s*নং)?|রসিদ(?:\s*নং)?|অনলাইন পেমেন্ট|Receipt(?:\s*No\.?)?):\s*([^|\]]+)', 'i'))[1])) <> UPPER(BTRIM(fp.receipt_no))
            )
            OR (
              f.status IS NOT NULL
              AND (
                (UPPER(BTRIM(COALESCE(fp.status, ''))) IN ('VOID', 'VOIDED', 'REVERSED') OR COALESCE(fp.notes, '') ~* '\[VOID:')
                <>
                (UPPER(BTRIM(COALESCE(f.status, ''))) IN ('VOID', 'VOIDED', 'REVERSED') OR COALESCE(f.notes, '') ~* '\[VOID:')
              )
            )
          )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.fees f
        WHERE f.madrasa_id = p_madrasa_id
          AND (
            SELECT COUNT(*)
            FROM public.fee_payments fp
            WHERE fp.madrasa_id = p_madrasa_id
              AND fp.db_fee_id::TEXT = f.id::TEXT
          ) <> 1
      )
    INTO v_fee_reconciled;

    IF NOT v_fee_reconciled THEN
      v_fee_fallback := TRUE;
    ELSE
      WITH funds AS (
        SELECT f.id, LOWER(BTRIM(COALESCE(f.name, ''))) AS lname, LOWER(BTRIM(COALESCE(f.code, ''))) AS lcode, LOWER(BTRIM(COALESCE(f.id, ''))) AS lid
        FROM jsonb_to_recordset(COALESCE(p_funds, '[]'::JSONB)) AS f(id TEXT, name TEXT, code TEXT)
      ),
      active_fp AS (
        SELECT
          fp.id,
          COALESCE(fp.total_amount_received, 0) AS amount,
          ROUND(COALESCE(fp.total_amount_received, 0) * 100)::BIGINT AS total_cents,
          COALESCE(fp.payment_date::TEXT, to_char(fp.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')) AS eff_date,
          fp.fund_id,
          fp.fund_name,
          fp.notes,
          (
            COALESCE(fp.notes, '') !~* '\bFUND(?:_NAME)?:'
            AND EXISTS (
              SELECT 1 FROM funds f
              WHERE f.id = fp.fund_id
                AND NULLIF(BTRIM(COALESCE(fp.fund_name, '')), '') IS NOT NULL
                AND LOWER(BTRIM(fp.fund_name)) IN (f.lname, f.lcode, f.lid)
            )
          ) AS pay_fund_ok
        FROM public.fee_payments fp
        WHERE fp.madrasa_id = p_madrasa_id
          AND (fp.status IS NULL OR fp.status = '' OR fp.status = 'COMPLETED')
          AND COALESCE(fp.notes, '') !~* '\[VOID:'
          AND COALESCE(fp.total_amount_received, 0) > 0
          AND COALESCE(fp.payment_date::TEXT, to_char(fp.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')) <= p_today::TEXT
      ),
      alloc_check AS (
        SELECT
          a.payment_id,
          COUNT(*)::INT AS alloc_count,
          COALESCE(SUM(ROUND(COALESCE(a.allocated_amount, 0) * 100)), 0)::BIGINT AS alloc_cents,
          BOOL_AND(
            COALESCE(a.allocated_amount, 0) >= 0
            AND (
              ROUND(COALESCE(a.allocated_amount, 0) * 100) = 0
              OR (
                EXISTS (
                  SELECT 1 FROM funds f
                  WHERE f.id = COALESCE(NULLIF(BTRIM(a.fund_id), ''), p.fund_id)
                    AND NULLIF(BTRIM(COALESCE(
                      NULLIF(BTRIM(a.fund_name), ''),
                      CASE WHEN NULLIF(BTRIM(a.fund_id), '') IS NULL OR a.fund_id = p.fund_id THEN p.fund_name ELSE NULL END,
                      ''
                    )), '') IS NOT NULL
                    AND LOWER(BTRIM(COALESCE(
                      NULLIF(BTRIM(a.fund_name), ''),
                      CASE WHEN NULLIF(BTRIM(a.fund_id), '') IS NULL OR a.fund_id = p.fund_id THEN p.fund_name ELSE NULL END
                    ))) IN (f.lname, f.lcode, f.lid)
                )
              )
              OR (
                NULLIF(BTRIM(COALESCE(a.fund_name, '')), '') IS NULL
                AND (
                  NULLIF(BTRIM(COALESCE(a.fund_id, '')), '') IS NULL
                  OR a.fund_id = 'fund-general'
                )
                AND (
                  NULLIF(BTRIM(COALESCE(p.fund_name, '')), '') IS NULL
                  OR (NULLIF(BTRIM(COALESCE(a.fund_id, '')), '') IS NOT NULL AND a.fund_id <> COALESCE(p.fund_id, ''))
                )
                AND (
                  EXISTS (
                    SELECT 1
                    FROM public.student_fees sf
                    JOIN funds f ON f.id = sf.fund_id
                    WHERE sf.id = a.student_fee_id
                      AND sf.madrasa_id = p_madrasa_id
                      AND NULLIF(BTRIM(COALESCE(sf.fund_name, '')), '') IS NOT NULL
                      AND LOWER(BTRIM(sf.fund_name)) IN (f.lname, f.lcode, f.lid)
                      AND (
                        COALESCE(NULLIF(BTRIM(a.fund_id), ''), NULLIF(BTRIM(p.fund_id), '')) IS NULL
                        OR sf.fund_id = COALESCE(NULLIF(BTRIM(a.fund_id), ''), NULLIF(BTRIM(p.fund_id), ''))
                      )
                  )
                  OR EXISTS (
                    SELECT 1
                    FROM public.fee_types ft
                    JOIN funds f ON f.id = ft.fund_id
                    WHERE ft.id = a.fee_type_id
                      AND ft.madrasa_id = p_madrasa_id
                      AND NULLIF(BTRIM(COALESCE(ft.fund_name, '')), '') IS NOT NULL
                      AND LOWER(BTRIM(ft.fund_name)) IN (f.lname, f.lcode, f.lid)
                      AND (
                        COALESCE(NULLIF(BTRIM(a.fund_id), ''), NULLIF(BTRIM(p.fund_id), '')) IS NULL
                        OR ft.fund_id = COALESCE(NULLIF(BTRIM(a.fund_id), ''), NULLIF(BTRIM(p.fund_id), ''))
                      )
                  )
                )
              )
            )
          ) AS all_allocs_clean
        FROM active_fp p
        JOIN public.fee_payment_allocations a ON a.payment_id = p.id
        GROUP BY a.payment_id
      ),
      classified AS (
        SELECT
          p.id,
          p.amount,
          p.eff_date,
          (
            COALESCE(p.notes, '') !~* '\bFUND(?:_NAME)?:'
            AND (
              CASE
                WHEN COALESCE(ac.alloc_count, 0) = 0 THEN
                  p.pay_fund_ok
                ELSE
                  COALESCE(ac.all_allocs_clean, FALSE)
                  AND ac.alloc_cents <= p.total_cents
                  AND (ac.alloc_cents = p.total_cents OR p.pay_fund_ok)
              END
            )
          ) AS is_clean
        FROM active_fp p
        LEFT JOIN alloc_check ac ON ac.payment_id = p.id
      )
      SELECT
        COALESCE(SUM(amount) FILTER (WHERE is_clean), 0),
        COALESCE(SUM(amount) FILTER (WHERE is_clean AND eff_date = p_today::TEXT), 0),
        COALESCE(ARRAY_AGG(id) FILTER (WHERE NOT is_clean), '{}'),
        COALESCE(
          (
            SELECT jsonb_object_agg(ym, total_amt)
            FROM (
              SELECT LEFT(eff_date, 7) AS ym, SUM(amount) AS total_amt
              FROM classified
              WHERE is_clean AND eff_date IS NOT NULL AND eff_date <> ''
              GROUP BY 1
            ) mm
          ),
          '{}'::JSONB
        )
      INTO v_fee_income, v_fee_today, v_fee_ambig_ids, v_fee_monthly
      FROM classified;

      IF cardinality(v_fee_ambig_ids) > 250 THEN
        v_fee_fallback := TRUE;
        v_fee_income := 0;
        v_fee_today := 0;
        v_fee_monthly := '{}'::JSONB;
        v_fee_ambig_ids := '{}';
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'donations', jsonb_build_object('fallback', v_don_fallback, 'income', v_don_income, 'today', v_don_today, 'monthly', v_don_monthly, 'ambiguousIds', to_jsonb(v_don_ambig_ids)),
    'expenses',  jsonb_build_object('fallback', v_exp_fallback, 'total', v_exp_total, 'today', v_exp_today, 'monthly', v_exp_monthly, 'ambiguousIds', to_jsonb(v_exp_ambig_ids)),
    'bazar',     jsonb_build_object('fallback', v_baz_fallback, 'total', v_baz_total, 'today', v_baz_today, 'monthly', v_baz_monthly, 'ambiguousIds', to_jsonb(v_baz_ambig_ids)),
    'fees',      jsonb_build_object('fallback', v_fee_fallback, 'income', v_fee_income, 'today', v_fee_today, 'monthly', v_fee_monthly, 'ambiguousIds', to_jsonb(v_fee_ambig_ids)),
    'journals',  jsonb_build_object('totalDelta', v_journal_delta, 'reviewDelta', v_review_journal_delta)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.finance_dashboard_summary(UUID, DATE, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finance_dashboard_summary(UUID, DATE, JSONB) TO service_role;

-- 4c. Treasury Cash Rows (from supabase_finance_cashbooks_migration.sql — filter expenses.deleted_at IS NULL)
CREATE OR REPLACE FUNCTION public.treasury_cash_rows(t uuid,a uuid,d date) RETURNS TABLE(source text,id text,reference text,amount numeric,incoming boolean)
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT 'Donation',v.id::text,v.receipt_no,v.amount,true FROM public.donations v WHERE v.madrasa_id=$1 AND operator_id=$2 AND donation_date=$3 AND upper(payment_method)='CASH' AND status<>'VOID' AND coalesce(notes,'') !~* '\[VOID:'
  UNION ALL SELECT 'Expense',v.id::text,v.voucher_no,v.amount,false FROM public.expenses v WHERE v.madrasa_id=$1 AND v.deleted_at IS NULL AND operator_id=$2 AND expense_date=$3 AND upper(payment_method)='CASH' AND status<>'VOID' AND coalesce(description,'') !~* '\[VOID:'
  UNION ALL SELECT 'Bazar',v.id::text,v.voucher_no,v.amount,false FROM public.bazar_expenses v WHERE v.madrasa_id=$1 AND operator_id=$2 AND expense_date=$3 AND upper(payment_method)='CASH' AND status<>'VOID' AND coalesce(items_details,'') !~* '\[VOID:'
  UNION ALL SELECT 'Transport',l.id,'EXP-LTH-'||l.id,l.n,false FROM public.madrasas m,LATERAL public.treasury_transport(public.finance_metadata(m)->'qurbani_leather_records') l WHERE m.id=$1 AND l.operator_id=$2 AND l.d=$3 AND upper(l.method)='CASH' AND NOT l.voided
  UNION ALL SELECT 'Fee',v.id,v.receipt_no,v.total_amount_received,true FROM public.treasury_fee_tenders b JOIN public.fee_payments v ON v.madrasa_id=b.madrasa_id AND v.id=b.payment_id
    WHERE b.madrasa_id=$1 AND b.operator_id=$2 AND b.cash_date=$3 AND upper(b.method)='CASH' AND b.relational AND v.status='COMPLETED' AND coalesce(v.notes,'') !~* '\[VOID:'
  UNION ALL SELECT 'Fee',v->>'id',v->>'receipt_no',(v->>'total_amount_received')::numeric,true FROM public.treasury_fee_tenders b JOIN public.madrasas m ON m.id=b.madrasa_id,
    LATERAL jsonb_array_elements(public.finance_metadata(m)->'payments') v WHERE b.madrasa_id=$1 AND b.operator_id=$2 AND b.cash_date=$3 AND upper(b.method)='CASH' AND NOT b.relational AND v->>'id'=b.payment_id AND v->>'status'='COMPLETED' AND coalesce(v->>'notes','') !~* '\[VOID:'
$$;

REVOKE ALL ON FUNCTION public.treasury_cash_rows(uuid,uuid,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.treasury_cash_rows(uuid,uuid,date) TO service_role;

-- 4d. `finance_edit_bills` — converts unpaid `student_fees` DELETE to soft delete
--     (`UPDATE SET deleted_at = now()`) and filters `deleted_at IS NULL` in lookup & duplicate check
CREATE OR REPLACE FUNCTION public.finance_edit_bills(p_tenant uuid,p_changes jsonb,p_audit jsonb) RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE meta jsonb:=public.portal_locked_metadata(p_tenant); bills jsonb:=coalesce(meta->'student_fees','[]');
  rel boolean; c jsonb; prior jsonb; nxt jsonb; actual jsonb; rid text; pos bigint; k text; v public.student_fees; term text;
BEGIN
  rel:=public.finance_relational_book(p_tenant,meta,false);
  PERFORM 1 FROM public.academic_sessions WHERE madrasa_id=p_tenant ORDER BY id FOR SHARE;
  FOR term IN SELECT DISTINCT x->>'session_id' FROM jsonb_array_elements(p_changes) c0,
    LATERAL (VALUES(c0->'before'),(c0->'after')) versions(x) WHERE nullif(x,'null') IS NOT NULL LOOP
    IF public.finance_billing_session(p_tenant,term,true) IS DISTINCT FROM term OR term IS NULL THEN
      RAISE EXCEPTION 'বিলের শিক্ষাবর্ষ বদলেছে।'; END IF;
  END LOOP;
  FOR c IN SELECT value FROM jsonb_array_elements(p_changes) ORDER BY value->>'id' LOOP
    rid:=c->>'id';prior:=nullif(c->'before','null');nxt:=nullif(c->'after','null');
    IF rel THEN SELECT to_jsonb(sf) INTO actual FROM public.student_fees sf WHERE sf.id=rid AND sf.madrasa_id=p_tenant AND sf.deleted_at IS NULL FOR UPDATE;
    ELSE SELECT value,ordinality-1 INTO actual,pos FROM jsonb_array_elements(bills) WITH ORDINALITY WHERE value->>'id'=rid; END IF;
    IF (actual IS NULL)<>(prior IS NULL) OR (actual IS NOT NULL AND (actual->>'updated_at')::timestamptz IS DISTINCT FROM (prior->>'updated_at')::timestamptz) THEN RAISE EXCEPTION 'বিল বদলেছে। রিফ্রেশ করুন।'; END IF;
    IF actual IS NOT NULL THEN
      FOREACH k IN ARRAY ARRAY['student_id','fee_type_id','billing_period','status','fund_id','fund_name','session_id'] LOOP
        IF actual->>k IS DISTINCT FROM prior->>k THEN RAISE EXCEPTION 'বিল বদলেছে। রিফ্রেশ করুন।'; END IF;
      END LOOP;
      FOREACH k IN ARRAY ARRAY['base_amount','discount_amount','paid_amount','fine_amount','payable_amount','due_amount'] LOOP
        IF coalesce((actual->>k)::numeric,0) IS DISTINCT FROM coalesce((prior->>k)::numeric,0) THEN RAISE EXCEPTION 'বিল বদলেছে। রিফ্রেশ করুন।'; END IF;
      END LOOP;
      IF EXISTS(SELECT FROM jsonb_array_elements(meta->'online_transactions') t,jsonb_array_elements(t->'allocations') a WHERE t->>'status'='PENDING' AND a->>'student_fee_id'=rid) THEN RAISE EXCEPTION 'এই বিলে একটি checkout চলছে।'; END IF;
      IF coalesce((actual->>'paid_amount')::numeric,0)<>0 OR EXISTS(SELECT FROM public.fee_payment_allocations a JOIN public.fee_payments p ON p.id=a.payment_id WHERE p.madrasa_id=p_tenant AND a.student_fee_id=rid) OR
         EXISTS(SELECT FROM jsonb_array_elements(meta->'payments') p,jsonb_array_elements(p->'allocations') a WHERE a->>'student_fee_id'=rid) THEN RAISE EXCEPTION 'রসিদযুক্ত বিল অপরিবর্তনীয়।'; END IF;
    END IF;
    IF EXISTS(SELECT FROM public.finance_closed_periods(p_tenant) period WHERE EXISTS(
        SELECT FROM (VALUES(actual),(nxt)) dates(b) WHERE (b->>'due_date')::date BETWEEN period.start_date AND period.end_date OR
        (CASE WHEN public.finance_bill_period(b->>'billing_period') ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN daterange((public.finance_bill_period(b->>'billing_period')||'-01')::date,((public.finance_bill_period(b->>'billing_period')||'-01')::date+interval '1 month')::date,'[)') && daterange(period.start_date,period.end_date,'[]') ELSE false END))) THEN RAISE EXCEPTION 'হিসাবকাল লক করা আছে।'; END IF;
    IF nxt IS NULL AND actual IS NOT NULL THEN
      -- FOLLOWUP171C: Soft-delete unpaid unallocated bill instead of hard DELETE (paid bills & receipts never touched)
      IF rel THEN UPDATE public.student_fees SET deleted_at=timezone('utc'::text, now()) WHERE madrasa_id=p_tenant AND id=rid AND deleted_at IS NULL; ELSE bills:=bills-(pos::int); END IF;
    ELSE
      v:=jsonb_populate_record(NULL::public.student_fees,nxt);
      IF v.id IS DISTINCT FROM rid OR v.madrasa_id IS DISTINCT FROM p_tenant OR NOT EXISTS(SELECT FROM public.students WHERE id=v.student_id AND madrasa_id=p_tenant AND deleted_at IS NULL) OR
        (actual IS NOT NULL AND (v.student_id::text,v.fee_type_id,v.billing_period,v.session_id) IS DISTINCT FROM (actual->>'student_id',actual->>'fee_type_id',actual->>'billing_period',actual->>'session_id')) OR
        (v.paid_amount=0 AND v.due_amount=v.payable_amount AND v.due_amount=v.base_amount+coalesce(v.fine_amount,0)-coalesce(v.discount_amount,0) AND least(v.due_amount,v.base_amount,coalesce(v.discount_amount,0),coalesce(v.fine_amount,0))>=0) IS NOT TRUE THEN RAISE EXCEPTION 'বিল ও অঙ্ক যাচাই করুন।'; END IF;
      IF nullif(v.billing_period,'') IS NULL OR nullif(v.session_id,'') IS NULL OR (v.status=CASE WHEN v.payable_amount=0 THEN 'WAIVED' ELSE 'UNPAID' END) IS NOT TRUE OR
        public.finance_active_fee_type(p_tenant,meta,rel,v.fee_type_id) IS NOT TRUE OR EXISTS(SELECT FROM jsonb_each_text(nxt) x WHERE x.key IN ('base_amount','discount_amount','paid_amount','fine_amount','payable_amount','due_amount') AND x.value::numeric<>round(x.value::numeric,2)) THEN RAISE EXCEPTION 'বিলের খাত, সময়কাল ও অঙ্ক যাচাই করুন।'; END IF;
      IF v.fund_name IS DISTINCT FROM (public.finance_posting_fund(p_tenant,v.fund_id,'deposit','','')->>'name') THEN RAISE EXCEPTION 'বিলের ফান্ড যাচাই করুন।'; END IF;
      IF actual IS NULL AND (EXISTS(SELECT FROM public.student_fees b WHERE b.madrasa_id=p_tenant AND b.deleted_at IS NULL
        AND (b.student_id,b.fee_type_id,public.finance_bill_period(b.billing_period))=
            (v.student_id,v.fee_type_id,public.finance_bill_period(v.billing_period))) OR
        EXISTS(SELECT FROM jsonb_array_elements(bills) b WHERE
          (b->>'student_id',b->>'fee_type_id',public.finance_bill_period(b->>'billing_period'))=
          (v.student_id::text,v.fee_type_id,public.finance_bill_period(v.billing_period))))
      THEN RAISE EXCEPTION 'একই বিল ইতিমধ্যে আছে।' USING ERRCODE='QB001'; END IF;
      IF rel THEN
        IF NOT EXISTS(SELECT FROM public.fee_types WHERE id=v.fee_type_id AND (madrasa_id=p_tenant OR is_system)) THEN RAISE EXCEPTION 'আগে এই প্রতিষ্ঠানের ফি খাত তৈরি করুন।'; END IF;
        IF actual IS NULL THEN
          INSERT INTO public.student_fees(id,madrasa_id,session_id,student_id,student_name,student_roll,class_id,class_name,fee_type_id,fee_type_name,billing_period,month_name,year,due_date,base_amount,discount_amount,discount_reason,fine_amount,fine_reason,payable_amount,paid_amount,due_amount,status,fund_id,fund_name)
            VALUES(v.id,p_tenant,v.session_id,v.student_id,v.student_name,v.student_roll,v.class_id,v.class_name,v.fee_type_id,v.fee_type_name,v.billing_period,v.month_name,v.year,v.due_date,v.base_amount,coalesce(v.discount_amount,0),v.discount_reason,coalesce(v.fine_amount,0),v.fine_reason,v.payable_amount,0,v.due_amount,v.status,v.fund_id,v.fund_name);
        ELSE UPDATE public.student_fees SET base_amount=v.base_amount,discount_amount=v.discount_amount,discount_reason=v.discount_reason,fine_amount=v.fine_amount,fine_reason=v.fine_reason,due_amount=v.due_amount,payable_amount=v.payable_amount,due_date=v.due_date,status=v.status,fund_id=v.fund_id,fund_name=v.fund_name,updated_at=now() WHERE madrasa_id=p_tenant AND id=rid AND deleted_at IS NULL; END IF;
      ELSE
        IF EXISTS(SELECT FROM jsonb_array_elements(bills) b WHERE b->>'id'<>rid AND (b->>'session_id',b->>'student_id',b->>'fee_type_id',public.finance_bill_period(b->>'billing_period'))=(v.session_id,v.student_id::text,v.fee_type_id,public.finance_bill_period(v.billing_period))) THEN RAISE EXCEPTION 'একই বিল ইতিমধ্যে আছে।'; END IF;
        bills:=CASE WHEN pos IS NULL THEN bills||jsonb_build_array(nxt) ELSE jsonb_set(bills,ARRAY[pos::text],nxt) END;
      END IF;
    END IF;
  END LOOP;
  IF p_audit->>'id' IS NOT NULL THEN
    INSERT INTO public.fee_audit_logs(id,madrasa_id,action,user_name,user_role,details) VALUES(p_audit->>'id',p_tenant,p_audit->>'action',p_audit->>'user_name',p_audit->>'user_role',p_audit->>'details');
    meta:=jsonb_set(meta,'{audit_logs}',jsonb_build_array(p_audit)||coalesce(meta->'audit_logs','[]'));
  END IF;
  IF NOT rel THEN UPDATE public.madrasas SET registration_no=jsonb_set(meta,'{student_fees}',bills)::text,finance_source_revision=finance_source_revision+1 WHERE id=p_tenant; END IF;
END $$;

REVOKE ALL ON FUNCTION public.finance_edit_bills(uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finance_edit_bills(uuid,jsonb,jsonb) TO service_role;

-- 4e. `finance_collect_fee` & `settle_portal_fee_intent` & `write_portal_fee_intent`
--     (reject collecting payment against soft-deleted student or soft-deleted bill)
CREATE OR REPLACE FUNCTION public.finance_collect_fee(p_tenant uuid,p_actor uuid,p jsonb,p_expected jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE meta jsonb:=public.portal_locked_metadata(p_tenant); pupil uuid:=(p->>'student_id')::uuid; who public.users%rowtype;
  rel boolean; a jsonb; bill jsonb; expected jsonb; existing jsonb; fund jsonb; bp bigint; paid numeric; disc numeric; due numeric; payable numeric; st text;
  receipt text:=nullif(btrim(p->>'receipt_no'),''); series text; serial numeric; fingerprint text; pid text:=p->>'id'; legacy_id uuid; total numeric:=(p->>'total_amount_received')::numeric;
  normalized jsonb:='[]'; cash numeric; discount numeric; allocated numeric:=0; discounts numeric:=0; d date:=(p->>'payment_date')::date; type_id text;
BEGIN
  SELECT * INTO STRICT who FROM public.users WHERE madrasa_id=p_tenant AND id=p_actor;
  IF NOT EXISTS(SELECT FROM public.students WHERE madrasa_id=p_tenant AND id=pupil AND deleted_at IS NULL) OR p->>'madrasa_id' IS DISTINCT FROM p_tenant::text OR
    (total BETWEEN 0 AND 99999999.99 AND total=round(total,2)) IS NOT TRUE OR (total=0 AND coalesce((p->>'discount_total')::numeric,0)<=0) OR length(receipt)>100 OR receipt ~ '[|\[\][:cntrl:]]' OR nullif(pid,'') IS NULL OR d IS NULL OR
    jsonb_typeof(p->'allocations') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'allocations')=0 THEN RAISE EXCEPTION 'ফি রসিদ, শিক্ষার্থী ও অঙ্ক যাচাই করুন।'; END IF;
  rel:=public.finance_relational_book(p_tenant,meta,true);
  IF nullif(p->>'idempotency_key','') IS NOT NULL THEN
    fingerprint:=encode(sha256(convert_to((jsonb_build_array(p_actor,p - ARRAY['id','created_at','student_name','student_roll','class_name','collector_name','status'])::text),'UTF8')),'hex');
    IF rel THEN
      SELECT to_jsonb(fp)||jsonb_build_object('allocations',(SELECT coalesce(jsonb_agg(to_jsonb(fa) ORDER BY fa.id),'[]') FROM public.fee_payment_allocations fa WHERE fa.payment_id=fp.id))
        INTO existing FROM public.fee_payments fp WHERE madrasa_id=p_tenant AND idempotency_key=p->>'idempotency_key';
    ELSE SELECT value INTO existing FROM jsonb_array_elements(meta->'payments') WHERE value->>'idempotency_key'=p->>'idempotency_key'; END IF;
    IF existing IS NOT NULL THEN
      IF existing->>'request_hash'=fingerprint AND existing->>'status'='COMPLETED' THEN RETURN (existing-'request_hash')||'{"already_posted":true}'; END IF;
      RAISE EXCEPTION 'একই অনুরোধের রসিদ বদলেছে। মূল রসিদ যাচাই করুন।';
    END IF;
  END IF;
  IF receipt IS NULL THEN
    series:='MR-'||to_char(d,'YYYY')||'-';
    SELECT greatest(coalesce((meta->>'receipt_counter')::numeric,0),coalesce(max((substring(n FROM ('^'||series||'([0-9]+)')))::numeric),0))+1 INTO serial
      FROM (SELECT receipt_no AS n FROM public.fee_payments WHERE madrasa_id=p_tenant
        UNION ALL SELECT r->>'receipt_no' FROM jsonb_array_elements(meta->'payments') r
        UNION ALL SELECT public.finance_fee_ref(notes) FROM public.fees WHERE madrasa_id=p_tenant) numbers;
    receipt:=series||lpad(serial::text,greatest(5,length(serial::text)),'0');
  END IF;
  IF EXISTS(SELECT FROM public.fees WHERE madrasa_id=p_tenant AND lower(public.finance_fee_ref(notes))=lower(receipt)) OR
     EXISTS(SELECT FROM public.fee_payments WHERE madrasa_id=p_tenant AND lower(receipt_no)=lower(receipt)) THEN RAISE EXCEPTION 'ফি রসিদ ইতিমধ্যে আছে।'; END IF;
  IF EXISTS(SELECT FROM public.finance_closed_periods(p_tenant) WHERE d BETWEEN start_date AND end_date) THEN RAISE EXCEPTION 'হিসাবকাল লক করা আছে।'; END IF;
  IF EXISTS(SELECT FROM jsonb_array_elements(meta->'payments') r WHERE r->>'id'=pid OR lower(r->>'receipt_no')=lower(receipt)) THEN RAISE EXCEPTION 'ফি রসিদ ইতিমধ্যে আছে।'; END IF;
  IF EXISTS(SELECT FROM jsonb_array_elements(p->'allocations') r WHERE nullif(r->>'student_fee_id','') IS NOT NULL GROUP BY r->>'student_fee_id' HAVING count(*)>1) THEN RAISE EXCEPTION 'একই বিল একাধিকবার দেওয়া হয়েছে।'; END IF;
  fund:=public.finance_posting_fund(p_tenant,p->>'fund_id','deposit','','');
  IF p->>'fund_name' IS DISTINCT FROM fund->>'name' THEN RAISE EXCEPTION 'ফান্ডের নাম ও আইডি মিলছে না।'; END IF;
  IF coalesce(p->>'notes','') ~* '\[VOID:' THEN RAISE EXCEPTION 'নতুন রসিদে বাতিলের ট্যাগ দেওয়া যাবে না।'; END IF;
  IF total>0 THEN
    INSERT INTO public.fees(madrasa_id,student_id,amount,fee_type,payment_date,fee_month,fee_year,notes) VALUES(p_tenant,pupil,total,coalesce(nullif(p->>'fee_type',''),'Monthly'),d,to_char(d,'FMMonth'),extract(year FROM d)::text,'[রিসিট: '||receipt||']') RETURNING id INTO legacy_id;
  END IF;
  p:=p||jsonb_build_object('receipt_no',receipt,'request_hash',fingerprint,'db_fee_id',legacy_id,'status','COMPLETED','collector_name',who.email);
  IF rel THEN
    INSERT INTO public.fee_payments(id,receipt_no,madrasa_id,student_id,session_id,student_name,student_roll,class_name,fund_id,fund_name,total_amount_received,payment_date,payment_method,transaction_ref,discount_total,fine_total,advance_amount,collector_name,db_fee_id,notes,idempotency_key,request_hash)
      VALUES(pid,receipt,p_tenant,pupil,coalesce(p->>'session_id','default'),p->>'student_name',p->>'student_roll',p->>'class_name',fund->>'id',fund->>'name',total,d,coalesce(p->>'payment_method','Cash'),p->>'transaction_ref',coalesce((p->>'discount_total')::numeric,0),coalesce((p->>'fine_total')::numeric,0),coalesce((p->>'advance_amount')::numeric,0),who.email,legacy_id,p->>'notes',p->>'idempotency_key',fingerprint);
  END IF;
  FOR a IN SELECT value FROM jsonb_array_elements(p->'allocations') ORDER BY value->>'student_fee_id' LOOP
    fund:=public.finance_posting_fund(p_tenant,a->>'fund_id','deposit','','');
    cash:=(a->>'allocated_amount')::numeric; discount:=coalesce((a->>'discount_applied')::numeric,0);
    IF a->>'fund_name' IS DISTINCT FROM fund->>'name' OR (cash>=0 AND cash=round(cash,2) AND discount>=0 AND discount=round(discount,2) AND cash+discount>0) IS NOT TRUE THEN RAISE EXCEPTION 'ফি বণ্টন ও ফান্ডের তথ্য মেলেনি।'; END IF;
    type_id:=nullif(a->>'fee_type_id','');
    IF nullif(a->>'student_fee_id','') IS NOT NULL THEN
      IF rel THEN SELECT to_jsonb(sf) INTO STRICT bill FROM public.student_fees sf WHERE id=a->>'student_fee_id' AND madrasa_id=p_tenant AND student_id=pupil AND deleted_at IS NULL FOR UPDATE;
      ELSE SELECT value,ordinality-1 INTO STRICT bill,bp FROM jsonb_array_elements(meta->'student_fees') WITH ORDINALITY WHERE value->>'id'=a->>'student_fee_id' AND value->>'student_id'=pupil::text; END IF;
      IF (type_id IS NOT NULL AND type_id IS DISTINCT FROM bill->>'fee_type_id') OR (nullif(a->>'billing_period','') IS NOT NULL AND a->>'billing_period' IS DISTINCT FROM bill->>'billing_period') THEN RAISE EXCEPTION 'বিলের খাত বা সময়কাল বদলেছে।'; END IF;
      a:=a||jsonb_build_object('fee_type_id',bill->>'fee_type_id','fee_type_name',coalesce(bill->>'fee_type_name',a->>'fee_type_name','Fee'),'billing_period',bill->>'billing_period');
      expected:=p_expected->(bill->>'id');
      IF expected IS NULL OR (bill->>'due_amount')::numeric IS DISTINCT FROM (expected->>'due_amount')::numeric OR (bill->>'paid_amount')::numeric IS DISTINCT FROM (expected->>'paid_amount')::numeric OR cash+discount>(bill->>'due_amount')::numeric THEN RAISE EXCEPTION 'বিলের অঙ্ক বদলেছে। রিফ্রেশ করুন।'; END IF;
      type_id:=bill->>'fee_type_id';paid:=(bill->>'paid_amount')::numeric+cash;disc:=coalesce((bill->>'discount_amount')::numeric,0)+discount;
      payable:=(bill->>'base_amount')::numeric+coalesce((bill->>'fine_amount')::numeric,0)-disc;due:=payable-paid;
      IF due IS NULL OR due<0 OR due<>(bill->>'due_amount')::numeric-cash-discount THEN RAISE EXCEPTION 'বিল পুনর্মিলন প্রয়োজন।'; END IF;
      st:=CASE WHEN payable=0 AND disc>0 THEN 'WAIVED' WHEN due=0 THEN 'PAID' WHEN paid=0 THEN 'UNPAID' ELSE 'PARTIAL' END;
      IF rel THEN UPDATE public.student_fees SET paid_amount=paid,discount_amount=disc,discount_reason=coalesce(nullif(p->>'discount_reason',''),discount_reason),payable_amount=payable,due_amount=due,status=st,updated_at=now() WHERE id=bill->>'id' AND madrasa_id=p_tenant AND deleted_at IS NULL;
      ELSE meta:=jsonb_set(meta,ARRAY['student_fees',bp::text],bill||jsonb_build_object('paid_amount',paid,'discount_amount',disc,'payable_amount',payable,'due_amount',due,'status',st,'updated_at',now())); END IF;
    ELSIF discount<>0 THEN RAISE EXCEPTION 'ছাড়ের জন্য মূল বিল আবশ্যক।'; END IF;
    IF rel THEN
      IF type_id IS NOT NULL AND NOT EXISTS(SELECT FROM public.fee_types WHERE id=type_id AND (madrasa_id=p_tenant OR is_system)) THEN RAISE EXCEPTION 'অপরিচিত ফি খাত।'; END IF;
      INSERT INTO public.fee_payment_allocations(payment_id,student_fee_id,fee_type_id,fee_type_name,billing_period,allocated_amount,discount_applied,fund_id,fund_name)
        VALUES(pid,nullif(a->>'student_fee_id',''),type_id,coalesce(a->>'fee_type_name','Fee'),a->>'billing_period',cash,discount,fund->>'id',fund->>'name');
    END IF;
    normalized:=normalized||jsonb_build_array(a);allocated:=allocated+cash;discounts:=discounts+discount;
  END LOOP;
  IF coalesce((p->>'fine_total')::numeric,0) NOT BETWEEN 0 AND total OR coalesce((p->>'advance_amount')::numeric,0) NOT BETWEEN 0 AND total-coalesce((p->>'fine_total')::numeric,0) OR allocated<>total OR discounts<>coalesce((p->>'discount_total')::numeric,0) THEN RAISE EXCEPTION 'ফি বণ্টন ও মোট অঙ্ক মিলছে না।'; END IF;
  p:=jsonb_set(p,'{allocations}',normalized);
  INSERT INTO public.fee_audit_logs(madrasa_id,action,user_name,user_role,record_id,details) VALUES(p_tenant,'COLLECT_FEE_PAYMENT',who.email,who.role,pid,receipt);
  IF NOT rel THEN
    UPDATE public.madrasas SET registration_no=jsonb_set(meta,'{payments}',jsonb_build_array(p)||coalesce(meta->'payments','[]'))::text,
      finance_source_revision=finance_source_revision+1 WHERE id=p_tenant;
  END IF;
  RETURN p-'request_hash';
END $$;

REVOKE ALL ON FUNCTION public.finance_collect_fee(uuid,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finance_collect_fee(uuid,uuid,jsonb,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.write_portal_fee_intent(p_tenant uuid,p_txn jsonb,p_cancel boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  meta jsonb:=public.portal_locked_metadata(p_tenant);
  txns jsonb:=coalesce(meta->'online_transactions','[]');
  old jsonb;
  pos bigint;
  allocation jsonb;
  ref text:=p_txn->>'transaction_id';
  now_ts timestamptz:=now();
BEGIN
  IF coalesce(ref,'')='' OR (p_txn->>'madrasa_id')::uuid IS DISTINCT FROM p_tenant THEN
    RAISE EXCEPTION 'Invalid intent';
  END IF;
  IF jsonb_typeof(txns)='array' AND jsonb_array_length(txns) > 0 THEN
    SELECT coalesce(jsonb_agg(
      CASE
        WHEN elem->>'status'='PENDING' AND (
          (coalesce(elem->>'expires_at','') <> '' AND (elem->>'expires_at')::timestamptz <= now_ts)
          OR (coalesce(elem->>'expires_at','') = '' AND coalesce(elem->>'created_at','') <> '' AND ((elem->>'created_at')::timestamptz + interval '24 hours') <= now_ts)
        )
        THEN elem || jsonb_build_object('status','EXPIRED','expired_at',now_ts::text)
        ELSE elem
      END
      ORDER BY ordinality
    ), '[]'::jsonb)
    INTO txns
    FROM jsonb_array_elements(txns) WITH ORDINALITY AS t(elem, ordinality);
  END IF;
  IF p_cancel THEN
    SELECT value,ordinality-1 INTO STRICT old,pos FROM jsonb_array_elements(txns) WITH ORDINALITY WHERE value->>'transaction_id'=ref;
    IF old->>'status' IS DISTINCT FROM 'PENDING' THEN
      RAISE EXCEPTION 'Transaction is no longer pending';
    END IF;
    txns:=jsonb_set(txns,ARRAY[pos::text],old || jsonb_build_object('status','FAILED','notes',p_txn->>'notes'));
  ELSE
    IF p_txn->>'status' IS DISTINCT FROM 'PENDING' OR EXISTS(SELECT 1 FROM jsonb_array_elements(txns) t WHERE t->>'transaction_id'=ref) THEN
      RAISE EXCEPTION 'Invalid or duplicate intent';
    END IF;
    IF p_txn->>'provider'='SSLCOMMERZ' AND coalesce(p_txn->>'sslcommerz_scope','') !~ '^(SANDBOX|LIVE):[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'Missing checkout merchant binding';
    END IF;
    IF jsonb_array_length(p_txn->'allocations') IS NULL OR jsonb_array_length(p_txn->'allocations')=0 THEN
      RAISE EXCEPTION 'Select a posted bill';
    END IF;
    FOR allocation IN SELECT value FROM jsonb_array_elements(p_txn->'allocations') LOOP
      IF NOT EXISTS(
        SELECT 1 FROM public.student_fees
        WHERE madrasa_id=p_tenant AND student_id=(p_txn->>'student_id')::uuid
          AND id=allocation->>'student_fee_id'
          AND deleted_at IS NULL
          AND (allocation->>'allocated_amount')::numeric BETWEEN 0.01 AND due_amount
      ) AND NOT EXISTS(
        SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(meta->'student_fees')='array' THEN meta->'student_fees' ELSE '[]'::jsonb END) b
        WHERE b->>'id'=allocation->>'student_fee_id'
          AND b->>'student_id'=p_txn->>'student_id'
          AND coalesce(b->>'due_amount','') ~ '^[0-9]+([.][0-9]+)?$'
          AND (allocation->>'allocated_amount')::numeric BETWEEN 0.01 AND (b->>'due_amount')::numeric
      ) THEN
        RAISE EXCEPTION 'Bill unavailable; refresh or reconcile legacy bills before payment';
      END IF;
    END LOOP;
    IF p_txn->>'provider'='SSLCOMMERZ' THEN
      IF (p_txn->>'total_payable')::numeric IS DISTINCT FROM (p_txn->>'amount')::numeric+coalesce((p_txn->>'convenience_fee')::numeric,0)
        OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_txn->'allocations') a GROUP BY a->>'student_fee_id' HAVING count(*)<>1)
        OR (SELECT sum((a->>'allocated_amount')::numeric) FROM jsonb_array_elements(p_txn->'allocations') a) IS DISTINCT FROM (p_txn->>'amount')::numeric
      THEN
        RAISE EXCEPTION 'Invalid checkout totals';
      END IF;
      INSERT INTO public.portal_fee_checkouts(merchant_scope,transaction_id,madrasa_id,student_id,principal,charged,allocations)
        VALUES(p_txn->>'sslcommerz_scope',ref,p_tenant,(p_txn->>'student_id')::uuid,(p_txn->>'amount')::numeric,
          (p_txn->>'total_payable')::numeric,p_txn->'allocations');
    END IF;
    txns:=jsonb_build_array(p_txn) || txns;
  END IF;
  UPDATE public.madrasas SET registration_no=jsonb_set(meta,'{online_transactions}',txns)::text WHERE id=p_tenant;
END $$;

REVOKE ALL ON FUNCTION public.write_portal_fee_intent(uuid,jsonb,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.write_portal_fee_intent(uuid,jsonb,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.settle_portal_fee_intent(p_tenant uuid,p_expected jsonb,p_ref text,p_bank text)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE meta jsonb:=public.portal_locked_metadata(p_tenant); txns jsonb:=meta->'online_transactions'; txn jsonb; pos bigint;
  checkout public.portal_fee_checkouts%ROWTYPE; alloc jsonb; bill public.student_fees%ROWTYPE; pupil uuid; paid numeric; posted numeric:=0; slice numeric;
  meta_bills jsonb:=CASE WHEN jsonb_typeof(meta->'student_fees')='array' THEN meta->'student_fees' ELSE '[]'::jsonb END;
  meta_bills_dirty boolean:=false; meta_bill jsonb; meta_pos bigint; meta_due numeric; meta_paid numeric;
  resolved_fee_type_id text; candidate_fee_type_id text; bill_session text;
  d date:=(now() AT TIME ZONE 'Asia/Dhaka')::date; receipt text; serial bigint; legacy_id uuid;
  ref text:=p_expected->>'transaction_id'; payment text:='online:'||p_tenant::text||':'||ref; session_key text;
BEGIN
  SELECT value,ordinality-1 INTO STRICT txn,pos FROM jsonb_array_elements(txns) WITH ORDINALITY WHERE value->>'transaction_id'=ref;
  IF (txn->>'madrasa_id')::uuid IS DISTINCT FROM p_tenant OR coalesce(btrim(p_ref),'')='' THEN RAISE EXCEPTION 'Invalid settlement identity'; END IF;
  SELECT * INTO checkout FROM public.portal_fee_checkouts WHERE madrasa_id=p_tenant AND transaction_id=ref;
  IF FOUND THEN
    IF txn->>'provider' IS DISTINCT FROM 'SSLCOMMERZ' OR
      (checkout.merchant_scope,checkout.student_id,checkout.principal,checkout.charged,checkout.allocations) IS DISTINCT FROM
      (txn->>'sslcommerz_scope',(txn->>'student_id')::uuid,(txn->>'amount')::numeric,(txn->>'total_payable')::numeric,txn->'allocations')
    THEN RAISE EXCEPTION 'Checkout terms changed; reconciliation required'; END IF;
  ELSIF txn ? 'sslcommerz_scope' OR (txn->>'provider'='SSLCOMMERZ' AND txn->>'status'<>'SUCCESS') THEN
    RAISE EXCEPTION 'Missing checkout reservation; reconciliation required';
  END IF;
  IF txn->>'status'='SUCCESS' THEN
    IF (txn - ARRAY['status','receipt_no','completed_at','gateway_ref','bank_tran_id']) IS DISTINCT FROM
       (p_expected - ARRAY['status','receipt_no','completed_at','gateway_ref','bank_tran_id'])
      OR (txn->>'provider'='SSLCOMMERZ' AND txn->>'gateway_ref' IS DISTINCT FROM p_ref)
      OR (checkout.transaction_id IS NOT NULL AND (checkout.validation_id IS DISTINCT FROM p_ref OR txn->>'bank_tran_id' IS DISTINCT FROM p_bank))
      OR NOT EXISTS (SELECT 1 FROM public.fee_payments fp WHERE fp.madrasa_id=p_tenant AND fp.id=payment
        AND fp.student_id=(txn->>'student_id')::uuid AND fp.receipt_no=txn->>'receipt_no'
        AND fp.status='COMPLETED' AND fp.total_amount_received=(txn->>'amount')::numeric
        AND fp.transaction_ref=txn->>'gateway_ref')
    THEN RAISE EXCEPTION 'Posted receipt or proof differs; reconciliation required'; END IF;
    RETURN jsonb_build_object('receipt_no',txn->>'receipt_no','already_paid',true);
  END IF;
  IF txn IS DISTINCT FROM p_expected OR txn->>'status' IS DISTINCT FROM 'PENDING' THEN RAISE EXCEPTION 'Transaction changed; verify again'; END IF;
  IF txn->>'provider'='SSLCOMMERZ' THEN
    UPDATE public.portal_fee_checkouts c SET validation_id=p_ref
      WHERE c.merchant_scope=txn->>'sslcommerz_scope' AND c.transaction_id=ref AND c.madrasa_id=p_tenant AND c.validation_id IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unbound or already claimed checkout; reconciliation required'; END IF;
  END IF;
  pupil:=(txn->>'student_id')::uuid;paid:=(txn->>'amount')::numeric;
  IF (paid BETWEEN 0.01 AND 99999999.99 AND paid=round(paid,2)) IS NOT TRUE OR NOT EXISTS(SELECT 1 FROM public.students WHERE id=pupil AND madrasa_id=p_tenant AND deleted_at IS NULL) THEN RAISE EXCEPTION 'Invalid pupil or amount'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(txn->'allocations') a GROUP BY a->>'student_fee_id' HAVING count(*)>1) THEN RAISE EXCEPTION 'Duplicate bill'; END IF;
  SELECT greatest(
    coalesce((meta->>'receipt_counter')::bigint,0),
    coalesce(max((substring(receipt_no FROM ('^MR-'||extract(year FROM d)::text||'-([0-9]+)')))::bigint),0),
    coalesce((
      SELECT max((substring(mp->>'receipt_no' FROM ('^MR-'||extract(year FROM d)::text||'-([0-9]+)')))::bigint)
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(meta->'payments')='array' THEN meta->'payments' ELSE '[]'::jsonb END) mp
    ),0)
  )+1
    INTO serial FROM public.fee_payments WHERE madrasa_id=p_tenant;
  receipt:='MR-'||extract(year FROM d)::text||'-'||lpad(serial::text,greatest(5,length(serial::text)), '0');
  INSERT INTO public.fees(madrasa_id,student_id,fee_type,amount,payment_date,fee_month,fee_year,notes) VALUES
    (p_tenant,pupil,'Monthly',paid,d,to_char(d,'FMMonth'),extract(year FROM d)::text,'[অনলাইন পেমেন্ট: '||receipt||' | Trx: '||ref||']') RETURNING id INTO legacy_id;
  INSERT INTO public.fee_payments(id,receipt_no,madrasa_id,student_id,session_id,student_name,student_roll,class_name,total_amount_received,payment_date,payment_method,transaction_ref,collector_name,db_fee_id,notes)
    VALUES(payment,receipt,p_tenant,pupil,'online',txn->>'student_name',txn->>'student_roll',txn->>'class_name',paid,d,
      CASE txn->>'payment_channel' WHEN 'Islami Bank' THEN 'Bank' WHEN 'Card / Other' THEN 'Other' ELSE txn->>'payment_channel' END,
      p_ref,'অনলাইন গেটওয়ে',legacy_id,'[অনলাইন ট্রানজেকশন ID: '||ref||']');
  FOR alloc IN SELECT value FROM jsonb_array_elements(txn->'allocations') ORDER BY value->>'student_fee_id' LOOP
    SELECT * INTO bill FROM public.student_fees WHERE id=alloc->>'student_fee_id' AND madrasa_id=p_tenant AND student_id=pupil AND deleted_at IS NULL FOR UPDATE;
    IF FOUND THEN
      slice:=(alloc->>'allocated_amount')::numeric;
      IF slice IS NULL OR slice<=0 OR slice<>round(slice,2) OR slice>bill.due_amount THEN RAISE EXCEPTION 'Bill balance changed; reconciliation required'; END IF;
      posted:=posted+slice;session_key:=CASE WHEN session_key IS NULL OR session_key=bill.session_id THEN bill.session_id ELSE 'online' END;
      UPDATE public.student_fees SET paid_amount=paid_amount+slice,due_amount=due_amount-slice,status=CASE WHEN due_amount=slice THEN 'PAID' ELSE 'PARTIAL' END,updated_at=now() WHERE id=bill.id AND deleted_at IS NULL;
      INSERT INTO public.fee_payment_allocations(payment_id,student_fee_id,fee_type_id,fee_type_name,billing_period,allocated_amount,fund_id,fund_name)
        VALUES(payment,bill.id,bill.fee_type_id,bill.fee_type_name,bill.billing_period,slice,bill.fund_id,bill.fund_name);
    ELSE
      SELECT value,ordinality-1 INTO meta_bill,meta_pos
      FROM jsonb_array_elements(meta_bills) WITH ORDINALITY
      WHERE value->>'id'=alloc->>'student_fee_id' AND value->>'student_id'=pupil::text
      LIMIT 1;
      IF NOT FOUND THEN RAISE EXCEPTION 'Bill unavailable; refresh or reconcile legacy bills before payment'; END IF;
      slice:=(alloc->>'allocated_amount')::numeric;
      meta_due:=CASE WHEN coalesce(meta_bill->>'due_amount','') ~ '^-?[0-9]+([.][0-9]+)?$' THEN (meta_bill->>'due_amount')::numeric ELSE NULL END;
      IF slice IS NULL OR slice<=0 OR slice<>round(slice,2) OR meta_due IS NULL OR slice>meta_due THEN RAISE EXCEPTION 'Bill balance changed; reconciliation required'; END IF;
      meta_paid:=CASE WHEN coalesce(meta_bill->>'paid_amount','') ~ '^-?[0-9]+([.][0-9]+)?$' THEN (meta_bill->>'paid_amount')::numeric ELSE 0 END;
      posted:=posted+slice;
      bill_session:=coalesce(nullif(btrim(meta_bill->>'session_id'),''),'online');
      session_key:=CASE WHEN session_key IS NULL OR session_key=bill_session THEN bill_session ELSE 'online' END;
      meta_bills:=jsonb_set(
        meta_bills,
        ARRAY[meta_pos::text],
        meta_bill || jsonb_build_object(
          'paid_amount',meta_paid+slice,
          'due_amount',meta_due-slice,
          'status',CASE WHEN meta_due=slice THEN 'PAID' ELSE 'PARTIAL' END,
          'updated_at',now()
        )
      );
      meta_bills_dirty:=true;
      resolved_fee_type_id:=NULL;
      candidate_fee_type_id:=coalesce(nullif(meta_bill->>'fee_type_id',''),nullif(alloc->>'fee_type_id',''));
      IF candidate_fee_type_id IS NOT NULL THEN
        SELECT ft.id INTO resolved_fee_type_id FROM public.fee_types ft WHERE ft.id=candidate_fee_type_id AND (ft.madrasa_id=p_tenant OR ft.is_system);
      END IF;
      INSERT INTO public.fee_payment_allocations(payment_id,student_fee_id,fee_type_id,fee_type_name,billing_period,allocated_amount,fund_id,fund_name)
        VALUES(
          payment,
          NULL,
          resolved_fee_type_id,
          coalesce(nullif(meta_bill->>'fee_type_name',''),nullif(alloc->>'fee_type_name',''),'Fee'),
          coalesce(nullif(meta_bill->>'billing_period',''),nullif(alloc->>'billing_period','')),
          slice,
          coalesce(nullif(meta_bill->>'fund_id',''),nullif(alloc->>'fund_id','')),
          coalesce(nullif(meta_bill->>'fund_name',''),nullif(alloc->>'fund_name',''))
        );
    END IF;
  END LOOP;
  IF posted IS DISTINCT FROM paid OR posted<=0 THEN RAISE EXCEPTION 'Allocations do not equal fee amount'; END IF;
  UPDATE public.fee_payments SET session_id=coalesce(session_key,'online') WHERE id=payment;
  txn:=txn||jsonb_build_object('receipt_no',receipt,'status','SUCCESS','gateway_ref',p_ref,'bank_tran_id',p_bank,'completed_at',now());
  UPDATE public.madrasas SET registration_no=(
    meta
    || jsonb_build_object('online_transactions',jsonb_set(txns,ARRAY[pos::text],txn),'receipt_counter',serial)
    || CASE WHEN meta_bills_dirty THEN jsonb_build_object('student_fees',meta_bills) ELSE '{}'::jsonb END
  )::text,finance_source_revision=finance_source_revision+1 WHERE id=p_tenant;
  RETURN jsonb_build_object('already_paid',false,'receipt_no',receipt);
END $$;

REVOKE ALL ON FUNCTION public.settle_portal_fee_intent(uuid,jsonb,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.settle_portal_fee_intent(uuid,jsonb,text,text) TO service_role;

-- -----------------------------------------------------------------------------
-- 5. Updated Biometric, Promotion, Exam Publish & Subject-Teacher RPCs
-- -----------------------------------------------------------------------------

-- 5a. `biometric_apply_events` — matches new partial unique index
--     `ON CONFLICT (student_id, date) WHERE deleted_at IS NULL DO NOTHING`
--     and excludes soft-deleted students, attendance, and teachers
CREATE OR REPLACE FUNCTION public.biometric_apply_events(
  t uuid, dev text, src text, events jsonb, audience text, credential jsonb, replay jsonb
) RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  m jsonb := public.portal_locked_metadata(t);
  d jsonb;
  r jsonb;
  mappings jsonb;
  link jsonb;
  old jsonb;
  e public.biometric_punch_events;
  at_time timestamptz;
  day date;
  pin text;
  person uuid;
  attendance_status text;
  existing_att_id uuid;
  existing_att_status text;
  existing_att_leave text;
  norm_status text;
  resolved_device_name text;
  mapped int := 0;
  unknown_count int := 0;
  duplicates int := 0;
  skipped int := 0;
  failed int := 0;
  added_days int := 0;
  n int;
  unknown_ids text[] := '{}';
  failure_reason text;
  legacy_id text;
BEGIN
  PERFORM set_config('qawmi.registry_write', 'on', true);
  IF replay IS NULL THEN
    SELECT value INTO STRICT d
      FROM jsonb_array_elements(coalesce(m->'biometric_devices', '[]'::jsonb))
     WHERE value->>'id' = dev;
  ELSE
    SELECT value INTO d
      FROM jsonb_array_elements(coalesce(m->'biometric_devices', '[]'::jsonb))
     WHERE value->>'id' = dev;
    IF d IS NULL THEN
      d := jsonb_build_object('id', dev, 'name', dev, 'target_audience', 'all');
    END IF;
  END IF;

  IF src NOT IN ('usb_import','cloud_push','manual_sync') OR audience NOT IN ('all','student','teacher') THEN
    RAISE EXCEPTION 'Invalid import mode';
  END IF;

  IF src = 'cloud_push' AND replay IS NULL AND (
    (d->>'status') IS DISTINCT FROM 'active' OR
    (d->>'protocol') NOT IN ('cloud_push','webhook') OR
    (nullif(credential->>'token','') IS NULL AND
      (d->>'protocol' IS DISTINCT FROM 'cloud_push' OR nullif(credential->>'sn','') IS NULL)) OR
    (credential ? 'token' AND d->>'secret_token' IS DISTINCT FROM credential->>'token') OR
    (credential ? 'sn' AND d->>'serial_number' IS DISTINCT FROM credential->>'sn')
  ) THEN
    RAISE EXCEPTION 'Device credentials changed';
  END IF;

  IF jsonb_typeof(events) IS DISTINCT FROM 'array' OR jsonb_array_length(events) > 10000 OR
    (replay IS NOT NULL AND jsonb_array_length(events) <> 1) THEN
    RAISE EXCEPTION 'Invalid event batch';
  END IF;

  FOR r IN SELECT value FROM jsonb_array_elements(events) LOOP
    pin := r->>'pin';
    legacy_id := NULL;
    failure_reason := NULL;
    person := NULL;
    attendance_status := NULL;
    existing_att_id := NULL;
    existing_att_status := NULL;
    existing_att_leave := NULL;
    norm_status := NULL;
    old := NULL;

    IF pin IS NULL OR pin !~ '^[0-9]{1,32}$' OR coalesce(r->>'instant','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$' THEN
      RAISE EXCEPTION 'Invalid event';
    END IF;

    at_time := (r->>'instant')::timestamptz;
    day := (at_time AT TIME ZONE 'Asia/Dhaka')::date;

    SELECT jsonb_agg(value) INTO mappings
      FROM jsonb_array_elements(coalesce(m->'biometric_mappings', '[]'::jsonb))
     WHERE pin IN (value->>'device_user_id', value->>'rfid_card_no');
    link := CASE WHEN jsonb_array_length(mappings) = 1 THEN mappings->0 ELSE NULL END;

    IF replay IS NOT NULL THEN
      SELECT * INTO e
        FROM public.biometric_punch_events b
       WHERE b.madrasa_id = t
         AND (
           b.id = replay->>'id'
           OR b.legacy_id = replay->>'id'
           OR (b.device_id = dev AND b.device_user_id = pin AND b.punch_time = at_time)
         )
       LIMIT 1
       FOR UPDATE;
    ELSE
      SELECT * INTO e
        FROM public.biometric_punch_events b
       WHERE (b.madrasa_id, b.device_id, b.device_user_id, b.punch_time) = (t, dev, pin, at_time)
       FOR UPDATE;
    END IF;

    IF e.id IS NOT NULL AND (replay IS NULL OR e.status = 'processed') THEN
      duplicates := duplicates + 1;
      CONTINUE;
    END IF;

    IF replay IS NOT NULL THEN
      IF e.id IS NULL THEN
        SELECT value INTO STRICT old
          FROM jsonb_array_elements(coalesce(m->'biometric_logs', '[]'::jsonb))
         WHERE value->>'id' = replay->>'id'
           AND value->>'device_id' = dev
           AND value->>'device_user_id' = pin;
        IF old->>'status' = 'processed' THEN
          duplicates := duplicates + 1;
          CONTINUE;
        END IF;
        legacy_id := old->>'id';
      ELSIF e.id IS DISTINCT FROM replay->>'id' AND e.legacy_id IS DISTINCT FROM replay->>'id' THEN
        RAISE EXCEPTION 'Event changed';
      END IF;

      IF link IS NULL OR
        (link->>'id', link->>'target_id') IS DISTINCT FROM (replay->>'mapping', replay->>'target') OR
        coalesce(nullif(e.target_id, ''), nullif(old->>'target_id', ''), link->>'target_id') IS DISTINCT FROM link->>'target_id' THEN
        RAISE EXCEPTION 'Review the mapping again';
      END IF;
    END IF;

    IF link IS NOT NULL AND (
      (audience <> 'all' AND link->>'user_type' IS DISTINCT FROM audience) OR
      (d->>'target_audience' = 'students' AND link->>'user_type' <> 'student') OR
      (d->>'target_audience' = 'teachers' AND link->>'user_type' <> 'teacher')
    ) THEN
      skipped := skipped + 1;
      CONTINUE;
    END IF;

    resolved_device_name := coalesce(nullif(d->>'name', ''), nullif(e.device_name, ''), nullif(old->>'device_name', ''), dev);

    IF e.id IS NULL THEN
      INSERT INTO public.biometric_punch_events(
        id, madrasa_id, device_id, device_name, device_user_id,
        punch_time, punch_date, punch_type, sync_mode, status, legacy_id
      )
      VALUES (
        coalesce(legacy_id, gen_random_uuid()::text),
        t, dev, resolved_device_name, pin,
        at_time, day, coalesce(r->>'kind','auto'), src, 'unmapped', legacy_id
      )
      ON CONFLICT(madrasa_id, device_id, device_user_id, punch_time) DO NOTHING
      RETURNING * INTO e;
      IF e.id IS NULL THEN
        duplicates := duplicates + 1;
        CONTINUE;
      END IF;
    END IF;

    IF link IS NULL THEN
      unknown_count := unknown_count + 1;
      IF NOT pin = ANY(unknown_ids) THEN
        unknown_ids := array_append(unknown_ids, pin);
      END IF;
      CONTINUE;
    END IF;

    IF link->>'user_type' = 'student' THEN
      SELECT id INTO person FROM public.students WHERE madrasa_id = t AND id::text = link->>'target_id' AND deleted_at IS NULL;
      IF person IS NOT NULL THEN
        SELECT a.id, a.status, nullif(to_jsonb(a)->>'leave_request_id', '')
          INTO existing_att_id, existing_att_status, existing_att_leave
          FROM public.attendance a
         WHERE a.student_id = person
           AND a.date = day
           AND a.deleted_at IS NULL
           AND (a.madrasa_id = t OR a.madrasa_id IS NULL)
         LIMIT 1
         FOR UPDATE;

        IF existing_att_id IS NULL THEN
          INSERT INTO public.attendance(madrasa_id, student_id, date, status)
            VALUES (t, person, day, 'Present')
            ON CONFLICT (student_id, date) WHERE deleted_at IS NULL DO NOTHING;
          GET DIAGNOSTICS n = ROW_COUNT;
          IF n > 0 THEN
            added_days := added_days + n;
            attendance_status := 'present';
          ELSE
            SELECT a.id, a.status, nullif(to_jsonb(a)->>'leave_request_id', '')
              INTO existing_att_id, existing_att_status, existing_att_leave
              FROM public.attendance a
             WHERE a.student_id = person
               AND a.date = day
               AND a.deleted_at IS NULL
               AND (a.madrasa_id = t OR a.madrasa_id IS NULL)
             LIMIT 1
             FOR UPDATE;
          END IF;
        END IF;

        IF existing_att_id IS NOT NULL THEN
          norm_status := lower(trim(coalesce(existing_att_status, '')));
          IF existing_att_leave IS NOT NULL OR norm_status = 'leave' THEN
            failure_reason := 'অনুমোদিত ছুটি বদলানো হয়নি; পর্যালোচনা করুন';
          ELSIF norm_status IN ('present', 'late') THEN
            UPDATE public.attendance SET madrasa_id = t WHERE id = existing_att_id AND madrasa_id IS NULL AND deleted_at IS NULL;
            attendance_status := norm_status;
          ELSIF norm_status IN ('', 'pending', 'unmarked', 'absent') THEN
            UPDATE public.attendance SET status = 'Present', madrasa_id = t WHERE id = existing_att_id AND deleted_at IS NULL;
            added_days := added_days + 1;
            attendance_status := 'present';
          ELSE
            failure_reason := 'বিদ্যমান হাজিরা বদলানো হয়নি; পর্যালোচনা করুন';
          END IF;
        END IF;
      END IF;
    ELSIF link->>'user_type' = 'teacher' THEN
      SELECT id INTO person FROM public.teachers WHERE madrasa_id = t AND id::text = link->>'target_id' AND deleted_at IS NULL;
      IF person IS NOT NULL THEN
        SELECT a.id, a.status, nullif(to_jsonb(a)->>'leave_request_id', '')
          INTO existing_att_id, existing_att_status, existing_att_leave
          FROM public.teacher_attendance a
         WHERE a.teacher_id = person
           AND a.date = day
           AND (a.madrasa_id = t OR a.madrasa_id IS NULL)
         LIMIT 1
         FOR UPDATE;

        IF existing_att_id IS NULL THEN
          INSERT INTO public.teacher_attendance(madrasa_id, teacher_id, date, status)
            VALUES (t, person, day, 'Present')
            ON CONFLICT(teacher_id, date) DO NOTHING;
          GET DIAGNOSTICS n = ROW_COUNT;
          IF n > 0 THEN
            added_days := added_days + n;
            attendance_status := 'present';
          ELSE
            SELECT a.id, a.status, nullif(to_jsonb(a)->>'leave_request_id', '')
              INTO existing_att_id, existing_att_status, existing_att_leave
              FROM public.teacher_attendance a
             WHERE a.teacher_id = person
               AND a.date = day
               AND (a.madrasa_id = t OR a.madrasa_id IS NULL)
             LIMIT 1
             FOR UPDATE;
          END IF;
        END IF;

        IF existing_att_id IS NOT NULL THEN
          norm_status := lower(trim(coalesce(existing_att_status, '')));
          IF existing_att_leave IS NOT NULL OR norm_status = 'leave' THEN
            failure_reason := 'অনুমোদিত ছুটি বদলানো হয়নি; পর্যালোচনা করুন';
          ELSIF norm_status IN ('present', 'late') THEN
            UPDATE public.teacher_attendance SET madrasa_id = t WHERE id = existing_att_id AND madrasa_id IS NULL;
            attendance_status := norm_status;
          ELSIF norm_status IN ('', 'pending', 'unmarked', 'absent') THEN
            UPDATE public.teacher_attendance SET status = 'Present', madrasa_id = t WHERE id = existing_att_id;
            added_days := added_days + 1;
            attendance_status := 'present';
          ELSE
            failure_reason := 'বিদ্যমান হাজিরা বদলানো হয়নি; পর্যালোচনা করুন';
          END IF;
        END IF;
      END IF;
    END IF;

    IF person IS NULL THEN
      failure_reason := 'প্রতিষ্ঠানের ম্যাপিং যাচাই করুন';
    ELSIF failure_reason IS NULL AND coalesce(attendance_status, '') NOT IN ('present', 'late') THEN
      failure_reason := 'বিদ্যমান হাজিরা বদলানো হয়নি; পর্যালোচনা করুন';
    END IF;

    UPDATE public.biometric_punch_events b
       SET status = CASE WHEN failure_reason IS NULL THEN 'processed' ELSE 'error' END,
           user_type = coalesce(link->>'user_type', 'unknown'),
           target_id = person::text,
           target_name = link->>'target_name',
           target_identifier = link->>'target_identifier',
           class_name = link->>'class_name',
           issue = failure_reason
     WHERE b.id = e.id AND b.madrasa_id = t;

    IF failure_reason IS NULL THEN
      mapped := mapped + 1;
    ELSE
      failed := failed + 1;
    END IF;
  END LOOP;

  IF src = 'cloud_push' AND replay IS NULL THEN
    UPDATE public.madrasas
       SET registration_no = jsonb_set(
         m,
         '{biometric_devices}',
         (SELECT jsonb_agg(
            CASE
              WHEN value->>'id' = dev THEN value || jsonb_build_object('last_ping_at', now(), 'last_sync_at', now())
              ELSE value
            END
            ORDER BY ordinality
          )
          FROM jsonb_array_elements(coalesce(m->'biometric_devices', '[]'::jsonb)) WITH ORDINALITY)
       )::text
     WHERE id = t;
  END IF;

  RETURN jsonb_build_object(
    'totalProcessed', mapped,
    'attendanceDaysCreated', added_days,
    'unmappedCount', unknown_count,
    'duplicates', duplicates,
    'skipped', skipped,
    'failed', failed,
    'unknownIds', to_jsonb(unknown_ids)
  );
END $$;

REVOKE ALL ON FUNCTION public.biometric_apply_events(uuid,text,text,jsonb,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.biometric_apply_events(uuid,text,text,jsonb,text,jsonb,jsonb) TO service_role;

-- 5b. `apply_portal_promotion`, `set_portal_exam_publication`, `round7_set_subject_teacher`
CREATE OR REPLACE FUNCTION public.apply_portal_promotion(p_tenant uuid,p_before jsonb,p_after jsonb,p_changes jsonb)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE original jsonb:=public.portal_locked_metadata(p_tenant); change jsonb; dest uuid; name_of_class text;
BEGIN
  IF original IS DISTINCT FROM p_before THEN RAISE EXCEPTION 'Enrollment changed; refresh and retry'; END IF;
  FOR change IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
    dest:=(change->>'class_id')::uuid; name_of_class:=NULL;
    IF dest IS NOT NULL THEN SELECT name INTO STRICT name_of_class FROM public.classes WHERE id=dest AND madrasa_id=p_tenant AND deleted_at IS NULL; END IF;
    UPDATE public.students SET class_id=dest,class_name=name_of_class,roll_number=change->>'roll_number'
      WHERE id=(change->>'id')::uuid AND madrasa_id=p_tenant AND deleted_at IS NULL AND class_id IS NOT DISTINCT FROM (change->>'previous_class')::uuid AND roll_number IS NOT DISTINCT FROM change->>'previous_roll';
    IF NOT FOUND THEN RAISE EXCEPTION 'Roster changed; refresh and retry'; END IF;
    IF dest IS DISTINCT FROM (change->>'previous_class')::uuid OR dest IS NULL THEN
      IF EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.students'::regclass AND attname='section' AND NOT attisdropped) THEN
        EXECUTE 'UPDATE public.students SET section=NULL WHERE id=$1 AND madrasa_id=$2 AND deleted_at IS NULL' USING (change->>'id')::uuid,p_tenant;
      END IF;
      IF EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.students'::regclass AND attname='section_id' AND NOT attisdropped) THEN
        EXECUTE 'UPDATE public.students SET section_id=NULL WHERE id=$1 AND madrasa_id=$2 AND deleted_at IS NULL' USING (change->>'id')::uuid,p_tenant;
      END IF;
    END IF;
  END LOOP;
  UPDATE public.madrasas SET registration_no=p_after::text WHERE id=p_tenant;
END $$;

REVOKE ALL ON FUNCTION public.apply_portal_promotion(uuid,jsonb,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.apply_portal_promotion(uuid,jsonb,jsonb,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.set_portal_exam_publication(p_tenant uuid,p_exam uuid,p_info jsonb,p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE meta jsonb:=public.portal_locked_metadata(p_tenant); flags jsonb; old_info jsonb; old_status text;
BEGIN
  IF jsonb_typeof(p_info->'is_published') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Invalid publication flag'; END IF;
  flags:=COALESCE(meta->'published_exams','{}'::jsonb);
  IF jsonb_typeof(flags)<>'object' THEN RAISE EXCEPTION 'Invalid publication store'; END IF;
  SELECT status INTO STRICT old_status FROM public.exams WHERE id=p_exam AND madrasa_id=p_tenant AND deleted_at IS NULL FOR UPDATE;
  SELECT setting_value INTO old_info FROM public.exam_settings WHERE madrasa_id=p_tenant AND scope_key=p_exam::text AND setting_key='publish_info';
  INSERT INTO public.exam_settings(madrasa_id,exam_id,scope_key,setting_key,setting_value,updated_by)
    VALUES(p_tenant,p_exam,p_exam::text,'publish_info',p_info,p_actor)
    ON CONFLICT(madrasa_id,scope_key,setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_by=excluded.updated_by,updated_at=now();
  UPDATE public.exams SET status=CASE WHEN (p_info->>'is_published')::boolean THEN 'Published' ELSE 'Completed' END WHERE id=p_exam AND madrasa_id=p_tenant AND deleted_at IS NULL;
  UPDATE public.madrasas SET registration_no=(meta || jsonb_build_object('published_exams',flags || jsonb_build_object(p_exam::text,p_info)))::text WHERE id=p_tenant;
  RETURN coalesce(old_info,flags->(p_exam::text),jsonb_build_object('is_published',old_status='Published'));
END $$;

REVOKE ALL ON FUNCTION public.set_portal_exam_publication(uuid,uuid,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_portal_exam_publication(uuid,uuid,jsonb,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.round7_set_subject_teacher(t uuid, c uuid, s uuid, replacement uuid)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE ids uuid[];
BEGIN
  PERFORM 1 FROM public.classes WHERE id=c AND madrasa_id=t AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS(
    SELECT 1 FROM public.class_subjects x
    WHERE x.class_id=c AND x.subject_id=s AND x.madrasa_id=t
  ) THEN
    RAISE EXCEPTION 'জামাতের বিষয় বরাদ্দ পাওয়া যায়নি।';
  END IF;
  IF replacement IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM public.teachers WHERE id=replacement AND madrasa_id=t AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'শিক্ষক এই প্রতিষ্ঠানের নন।';
  END IF;
  SELECT array_agg(a.id) INTO ids
  FROM public.teacher_subjects a
  JOIN public.teachers p ON p.id=a.teacher_id
  WHERE p.madrasa_id=t AND p.deleted_at IS NULL AND a.madrasa_id=t AND a.class_id=c AND a.subject_id=s;
  IF cardinality(ids)>1 THEN
    RAISE EXCEPTION 'একাধিক শিক্ষক বরাদ্দ আছে। তালিকায় যাচাই করুন।';
  END IF;
  IF replacement IS NULL THEN
    DELETE FROM public.teacher_subjects WHERE id=ids[1] AND madrasa_id=t;
  ELSIF ids IS NULL THEN
    INSERT INTO public.teacher_subjects(madrasa_id,class_id,subject_id,teacher_id)
    VALUES(t,c,s,replacement);
  ELSE
    UPDATE public.teacher_subjects SET teacher_id=replacement WHERE id=ids[1] AND madrasa_id=t;
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.round7_set_subject_teacher(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.round7_set_subject_teacher(uuid,uuid,uuid,uuid) TO service_role;

-- -----------------------------------------------------------------------------
-- 6. Rebuild BI Materialized Views (when present) to filter `deleted_at IS NULL`
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.mv_bi_boarding_monthly') IS NOT NULL THEN
    DROP MATERIALIZED VIEW public.mv_bi_boarding_monthly;
    CREATE MATERIALIZED VIEW public.mv_bi_boarding_monthly AS
    WITH bazar_monthly AS (
      SELECT madrasa_id, to_char(expense_date, 'YYYY-MM') AS month_key,
        COALESCE(SUM(amount), 0)::numeric(14,2) AS total_bazar_expense
      FROM public.bazar_expenses
      WHERE madrasa_id IS NOT NULL
      GROUP BY madrasa_id, to_char(expense_date, 'YYYY-MM')
    ),
    meals_monthly AS (
      SELECT madrasa_id, to_char(entry_date, 'YYYY-MM') AS month_key,
        COUNT(*) FILTER (WHERE meal_status = 'On')::bigint AS active_meal_days,
        COUNT(DISTINCT student_id) FILTER (WHERE meal_status = 'On')::bigint AS active_boarders
      FROM public.meal_entries
      WHERE madrasa_id IS NOT NULL
      GROUP BY madrasa_id, to_char(entry_date, 'YYYY-MM')
    ),
    boarding_fees_monthly AS (
      SELECT madrasa_id, to_char(created_at, 'YYYY-MM') AS month_key,
        COALESCE(SUM(paid_amount), 0)::numeric(14,2) AS boarding_fee_income
      FROM public.student_fees
      WHERE madrasa_id IS NOT NULL
        AND deleted_at IS NULL
        AND (
          fee_type_name ILIKE '%বোর্ডিং%'
          OR fee_type_name ILIKE '%খাবার%'
          OR fee_type_name ILIKE '%boarding%'
          OR fee_type_name ILIKE '%meal%'
        )
      GROUP BY madrasa_id, to_char(created_at, 'YYYY-MM')
    ),
    all_keys AS (
      SELECT madrasa_id, month_key FROM bazar_monthly
      UNION SELECT madrasa_id, month_key FROM meals_monthly
      UNION SELECT madrasa_id, month_key FROM boarding_fees_monthly
    )
    SELECT k.madrasa_id, k.month_key,
      COALESCE(b.total_bazar_expense, 0)::numeric(14,2) AS total_bazar_expense,
      COALESCE(m.active_meal_days, 0)::bigint AS active_meal_days,
      COALESCE(m.active_boarders, 0)::bigint AS active_boarders,
      COALESCE(f.boarding_fee_income, 0)::numeric(14,2) AS boarding_fee_income,
      CASE WHEN COALESCE(m.active_boarders, 0) > 0
        THEN ROUND(COALESCE(b.total_bazar_expense, 0) / m.active_boarders, 2)
        ELSE 0::numeric(14,2) END AS per_capita_bazar_cost
    FROM all_keys k
    LEFT JOIN bazar_monthly b ON b.madrasa_id = k.madrasa_id AND b.month_key = k.month_key
    LEFT JOIN meals_monthly m ON m.madrasa_id = k.madrasa_id AND m.month_key = k.month_key
    LEFT JOIN boarding_fees_monthly f ON f.madrasa_id = k.madrasa_id AND f.month_key = k.month_key;
    CREATE UNIQUE INDEX idx_mv_bi_boarding_monthly_pk ON public.mv_bi_boarding_monthly (madrasa_id, month_key);
    REVOKE ALL ON TABLE public.mv_bi_boarding_monthly FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON TABLE public.mv_bi_boarding_monthly TO service_role;
  END IF;

  IF to_regclass('public.mv_bi_class_fee_dues') IS NOT NULL THEN
    DROP MATERIALIZED VIEW public.mv_bi_class_fee_dues;
    CREATE MATERIALIZED VIEW public.mv_bi_class_fee_dues AS
    SELECT
      sf.madrasa_id,
      sf.session_id,
      COALESCE(NULLIF(sf.class_id, ''), NULLIF(sf.class_name, ''), 'UNASSIGNED') AS class_key,
      COALESCE(MAX(sf.class_name), 'সাধারণ জামাত') AS class_name,
      COUNT(DISTINCT sf.student_id)::bigint AS student_count,
      COALESCE(SUM(sf.payable_amount), 0)::numeric(14,2) AS total_payable,
      COALESCE(SUM(sf.paid_amount), 0)::numeric(14,2) AS total_paid,
      COALESCE(SUM(sf.due_amount), 0)::numeric(14,2) AS total_due,
      CASE WHEN COALESCE(SUM(sf.payable_amount), 0) > 0
        THEN ROUND((COALESCE(SUM(sf.due_amount), 0) / SUM(sf.payable_amount)) * 100, 2)
        ELSE 0::numeric(6,2) END AS due_ratio_pct
    FROM public.student_fees sf
    WHERE sf.madrasa_id IS NOT NULL
      AND sf.deleted_at IS NULL
    GROUP BY sf.madrasa_id, sf.session_id, COALESCE(NULLIF(sf.class_id, ''), NULLIF(sf.class_name, ''), 'UNASSIGNED');
    CREATE UNIQUE INDEX idx_mv_bi_class_fee_dues_pk ON public.mv_bi_class_fee_dues (madrasa_id, session_id, class_key);
    REVOKE ALL ON TABLE public.mv_bi_class_fee_dues FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON TABLE public.mv_bi_class_fee_dues TO service_role;
  END IF;

  IF to_regclass('public.mv_bi_session_exam_results') IS NOT NULL THEN
    DROP MATERIALIZED VIEW public.mv_bi_session_exam_results;
    CREATE MATERIALIZED VIEW public.mv_bi_session_exam_results AS
    SELECT
      e.madrasa_id,
      e.id AS exam_id,
      e.title AS exam_title,
      e.year AS exam_year,
      e.status AS exam_status,
      COUNT(er.id)::bigint AS result_entries,
      COUNT(DISTINCT er.student_id)::bigint AS examined_students,
      CASE WHEN COUNT(er.id) > 0
        THEN ROUND(AVG(CASE WHEN er.total_marks > 0 THEN (er.marks_obtained / er.total_marks) * 100 ELSE 0 END), 2)
        ELSE 0::numeric(6,2) END AS avg_percentage,
      CASE WHEN COUNT(er.id) > 0
        THEN ROUND((COUNT(*) FILTER (WHERE er.total_marks > 0 AND (er.marks_obtained / er.total_marks) >= 0.33)::numeric / COUNT(er.id)::numeric) * 100, 2)
        ELSE 0::numeric(6,2) END AS pass_rate_pct
    FROM public.exams e
    LEFT JOIN public.exam_results er
      ON er.exam_id = e.id AND er.madrasa_id = e.madrasa_id AND er.deleted_at IS NULL
    WHERE e.madrasa_id IS NOT NULL
      AND e.deleted_at IS NULL
    GROUP BY e.madrasa_id, e.id, e.title, e.year, e.status;
    CREATE UNIQUE INDEX idx_mv_bi_session_exam_results_pk ON public.mv_bi_session_exam_results (madrasa_id, exam_id);
    REVOKE ALL ON TABLE public.mv_bi_session_exam_results FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON TABLE public.mv_bi_session_exam_results TO service_role;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
