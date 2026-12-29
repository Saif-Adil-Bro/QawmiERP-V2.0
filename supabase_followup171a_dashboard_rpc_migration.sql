-- =============================================================================
-- FOLLOWUP171A: Dashboard Raw-Read Elimination — Additive Indexes & RPCs
--
-- 100% additive, idempotent, fail-soft migration.
-- The application works identically before this migration runs (fail-soft fallback)
-- and automatically uses these DB-side summary RPCs once applied.
-- Both RPCs are service_role-only (REVOKE ALL FROM PUBLIC, anon, authenticated).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Supporting composite indexes
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_attendance_madrasa_date
  ON public.attendance (madrasa_id, date);

CREATE INDEX IF NOT EXISTS idx_exam_results_madrasa_exam
  ON public.exam_results (madrasa_id, exam_id);

-- -----------------------------------------------------------------------------
-- 2. Dashboard 30-day Attendance Summary RPC
--    Returns exact counts of Present / Absent / Leave / Late across
--    [p_today - 30 days, p_today] for active roster students of p_madrasa_id.
-- -----------------------------------------------------------------------------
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
    AND a.date >= (p_today - 30)
    AND a.date <= p_today
    AND (
      NOT EXISTS (
        SELECT 1
        FROM public.students s0
        WHERE s0.madrasa_id = p_madrasa_id
      )
      OR EXISTS (
        SELECT 1
        FROM public.students s
        WHERE s.id = a.student_id
          AND s.madrasa_id = p_madrasa_id
      )
    );
$$;

REVOKE ALL ON FUNCTION public.dashboard_attendance_30d_summary(UUID, DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dashboard_attendance_30d_summary(UUID, DATE) TO service_role;

-- -----------------------------------------------------------------------------
-- 3. Dashboard Exam Pass Summary RPC
--    Matches `computeDashboardExamPassRates` / `computeStudentExamSummary`
--    (published exams only, per-student evaluation, subject pass marks,
--     compulsory-subject / fail_policy rules, grading_config minPassPct).
-- -----------------------------------------------------------------------------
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
