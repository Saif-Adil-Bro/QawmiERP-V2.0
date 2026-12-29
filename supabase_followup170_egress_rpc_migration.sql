-- =============================================================================
-- FOLLOWUP170 (Batch 28): Supabase Egress Reduction — Additive Indexes & RPCs
--
-- 100% additive, idempotent, fail-soft migration.
-- The application works identically before this migration runs (fail-soft fallback)
-- and switches automatically to these DB-side aggregate/pagination RPCs once applied.
-- All RPCs are service_role-only (REVOKE ALL FROM PUBLIC, anon, authenticated).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Composite & partial indexes to avoid full-tenant scans
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_conversations_madrasa_type_teacher
  ON public.conversations (madrasa_id, type, teacher_user_id);

CREATE INDEX IF NOT EXISTS idx_conversations_madrasa_sort
  ON public.conversations (madrasa_id, last_message_at DESC NULLS LAST, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_messages_conv_unread
  ON public.messages (madrasa_id, conversation_id, created_at DESC, id DESC)
  INCLUDE (sender_id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_student_fees_madrasa_created_desc
  ON public.student_fees (madrasa_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_student_fees_madrasa_due_pos
  ON public.student_fees (madrasa_id, student_id)
  WHERE due_amount > 0;

CREATE INDEX IF NOT EXISTS idx_fees_madrasa_payment_date
  ON public.fees (madrasa_id, payment_date DESC);

CREATE INDEX IF NOT EXISTS idx_bazar_expenses_madrasa_date
  ON public.bazar_expenses (madrasa_id, expense_date DESC);

CREATE INDEX IF NOT EXISTS idx_teacher_attendance_madrasa_date
  ON public.teacher_attendance (madrasa_id, date);

CREATE INDEX IF NOT EXISTS idx_sms_logs_madrasa_sent_at
  ON public.sms_logs (madrasa_id, sent_at DESC);

-- -----------------------------------------------------------------------------
-- 2. Messaging RPCs: DB-side ORDER + LIMIT cursor pagination & lightweight unread
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- 3. Attendance Monthly Summary RPC (eliminates 30k-row report scans)
-- -----------------------------------------------------------------------------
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
      ON p_class_ids IS NOT NULL
     AND s.id = a.student_id
     AND s.madrasa_id = p_madrasa_id
    WHERE a.madrasa_id = p_madrasa_id
      AND a.date >= p_start_date
      AND a.date <= p_end_date
      AND (p_class_ids IS NULL OR s.class_id = ANY(p_class_ids))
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
    WHERE ta.madrasa_id = p_madrasa_id
      AND ta.date >= p_start_date
      AND ta.date <= p_end_date
    GROUP BY ta.teacher_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.attendance_monthly_summary(UUID, DATE, DATE, TEXT, UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attendance_monthly_summary(UUID, DATE, DATE, TEXT, UUID[]) TO service_role;

-- -----------------------------------------------------------------------------
-- 4. Accounting Hub KPI Summary RPC (`getFeeDashboardOverview`)
--    Returns exact KPI aggregates in 1 row for clean relational tenants;
--    signals `fallback_required = true` if legacy JSON metadata or legacy `fees`
--    reconciliation ambiguity exists so TS runs the exact legacy merge.
-- -----------------------------------------------------------------------------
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

  -- Verify no duplicate receipt_no across fee_payments (ignoring cross-store online pairs would require JS)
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

  -- Verify 1-to-1 clean mirror alignment between fee_payments and legacy public.fees
  SELECT EXISTS (
    -- Any fee_payments.db_fee_id missing or conflicting in public.fees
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
    -- Any legacy public.fees row not referenced by exactly one fee_payments.db_fee_id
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
  WHERE s.madrasa_id = p_madrasa_id;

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
  WHERE sf.madrasa_id = p_madrasa_id;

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

-- -----------------------------------------------------------------------------
-- 5. Main Dashboard Finance Summary RPC (`dashboardFinance`)
--    Aggregates all strictly SQL-clean confirmed rows per source inside Postgres,
--    and returns only any tiny set of ambiguous/review IDs or legacy-metadata
--    fallback flags so TS computes exact parity on hybrid/review records without
--    ever downloading full historical tables.
-- -----------------------------------------------------------------------------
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

  -- Donations
  v_don_fallback BOOLEAN := FALSE;
  v_don_income NUMERIC := 0;
  v_don_today NUMERIC := 0;
  v_don_monthly JSONB := '{}'::JSONB;
  v_don_ambig_ids TEXT[] := '{}';

  -- Expenses
  v_exp_fallback BOOLEAN := FALSE;
  v_exp_total NUMERIC := 0;
  v_exp_today NUMERIC := 0;
  v_exp_monthly JSONB := '{}'::JSONB;
  v_exp_ambig_ids TEXT[] := '{}';

  -- Bazar
  v_baz_fallback BOOLEAN := FALSE;
  v_baz_total NUMERIC := 0;
  v_baz_today NUMERIC := 0;
  v_baz_monthly JSONB := '{}'::JSONB;
  v_baz_ambig_ids TEXT[] := '{}';

  -- Fees
  v_fee_fallback BOOLEAN := FALSE;
  v_fee_income NUMERIC := 0;
  v_fee_today NUMERIC := 0;
  v_fee_monthly JSONB := '{}'::JSONB;
  v_fee_ambig_ids TEXT[] := '{}';
  v_fee_reconciled BOOLEAN := FALSE;

  -- Treasury journals (always 100% deterministic in SQL)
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

  -- 1. Treasury Journals (always exact)
  WITH fund_ids AS (
    SELECT f.id
    FROM jsonb_to_recordset(COALESCE(p_funds, '[]'::JSONB)) AS f(id TEXT, name TEXT, code TEXT)
  ),
  legs AS (
    SELECT
      tj.from_fund AS fund_id,
      -COALESCE(tj.amount, 0) AS delta
    FROM public.treasury_journals tj
    WHERE tj.madrasa_id = p_madrasa_id
      AND COALESCE(tj.posting_date::TEXT, to_char(tj.created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')) <= p_today::TEXT
      AND tj.kind IN ('TRANSFER', 'ADJUST_OUT')
      AND COALESCE(tj.amount, 0) <> 0
    UNION ALL
    SELECT
      tj.to_fund AS fund_id,
      COALESCE(tj.amount, 0) AS delta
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

  -- 3. Expenses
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

  -- 5. Fee payments (biggest egress table)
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
                -- Direct allocation fund match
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
                -- Link fallback via student_fees or fee_types when allocation has no explicit fund_name and bare/null fund_id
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
    'donations', jsonb_build_object(
      'fallback', v_don_fallback,
      'income', v_don_income,
      'today', v_don_today,
      'monthly', v_don_monthly,
      'ambiguousIds', to_jsonb(v_don_ambig_ids)
    ),
    'expenses', jsonb_build_object(
      'fallback', v_exp_fallback,
      'total', v_exp_total,
      'today', v_exp_today,
      'monthly', v_exp_monthly,
      'ambiguousIds', to_jsonb(v_exp_ambig_ids)
    ),
    'bazar', jsonb_build_object(
      'fallback', v_baz_fallback,
      'total', v_baz_total,
      'today', v_baz_today,
      'monthly', v_baz_monthly,
      'ambiguousIds', to_jsonb(v_baz_ambig_ids)
    ),
    'fees', jsonb_build_object(
      'fallback', v_fee_fallback,
      'income', v_fee_income,
      'today', v_fee_today,
      'monthly', v_fee_monthly,
      'ambiguousIds', to_jsonb(v_fee_ambig_ids)
    ),
    'journals', jsonb_build_object(
      'totalDelta', v_journal_delta,
      'reviewDelta', v_review_journal_delta
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.finance_dashboard_summary(UUID, DATE, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finance_dashboard_summary(UUID, DATE, JSONB) TO service_role;
