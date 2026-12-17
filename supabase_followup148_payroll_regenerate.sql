-- ============================================================================
-- QawmiERP FOLLOWUP148 — Allow Payroll Regeneration After CANCELLED Drafts
-- ============================================================================
-- Additive, idempotent update to public.finance_draft_payroll() so authorized
-- server actions can regenerate a fresh PENDING draft (with revision suffix
-- `_r<n>`) for a month/year whose prior draft(s) for that staff member were
-- CANCELLED, while preserving immutable CANCELLED history and still blocking
-- duplicate active (PENDING/PAID) drafts or duplicate record IDs.
--
-- Safe to re-run at any time in Supabase SQL Editor.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.finance_draft_payroll(
  t uuid,
  actor uuid,
  staff_before jsonb,
  payroll_before jsonb,
  additions jsonb
) RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  m jsonb := public.portal_locked_metadata(t);
  r jsonb;
  base_id text;
BEGIN
  IF (
    coalesce(m->'staff_members', '[]') = staff_before
    AND coalesce(m->'staff_salary_records', '[]') = payroll_before
    AND jsonb_typeof(additions) = 'array'
  ) IS NOT TRUE
  OR NOT EXISTS (
    SELECT FROM public.users WHERE madrasa_id = t AND id = actor
  ) THEN
    RAISE EXCEPTION 'পেরোল বা বেতন চুক্তি বদলেছে। রিফ্রেশ করুন।';
  END IF;

  FOR r IN SELECT value FROM jsonb_array_elements(additions) LOOP
    base_id := 'sal_' || (r->>'staff_id') || '_' || (r->>'year') || '_' || (r->>'month');

    IF (
      r->>'madrasa_id' = t::text
      AND r->>'status' = 'PENDING'
      AND r->>'month' ~ '^(0[1-9]|1[0-2])$'
      AND r->>'year' ~ '^[0-9]{4}$'
      AND (r->>'net_salary')::numeric > 0
      AND (
        r->>'id' = base_id
        OR (
          left(r->>'id', length(base_id) + 2) = base_id || '_r'
          AND substr(r->>'id', length(base_id) + 3) ~ '^[1-9][0-9]*$'
        )
      )
    ) IS NOT TRUE
    OR NOT EXISTS (
      SELECT FROM jsonb_array_elements(staff_before) s
      WHERE s->>'id' = r->>'staff_id'
        AND coalesce(s->>'madrasa_id', t::text) = t::text
        AND (s#>>'{salary,net_salary}')::numeric = (r->>'net_salary')::numeric
    )
    OR EXISTS (
      SELECT FROM jsonb_array_elements(payroll_before) p
      WHERE p->>'id' = r->>'id'
         OR (
           coalesce(p->>'status', 'PENDING') <> 'CANCELLED'
           AND p->>'staff_id' = r->>'staff_id'
           AND p->>'year' = r->>'year'
           AND ltrim(p->>'month', '0') = ltrim(r->>'month', '0')
         )
    ) THEN
      RAISE EXCEPTION 'Invalid payroll draft';
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT FROM jsonb_array_elements(additions) a(item)
    GROUP BY item->>'id'
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate payroll draft';
  END IF;

  SELECT coalesce(
    jsonb_agg(item || jsonb_build_object('finance_drafted', true) ORDER BY n),
    '[]'
  )
  INTO additions
  FROM jsonb_array_elements(additions) WITH ORDINALITY a(item, n);

  UPDATE public.madrasas
  SET registration_no = jsonb_set(m, '{staff_salary_records}', additions || payroll_before)::text
  WHERE id = t;
END $$;

REVOKE ALL ON FUNCTION public.finance_draft_payroll(uuid, uuid, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finance_draft_payroll(uuid, uuid, jsonb, jsonb, jsonb) TO service_role;
