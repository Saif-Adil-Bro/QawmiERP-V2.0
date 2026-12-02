-- ============================================================================
-- QawmiERP Round 15 — Allow PENDING -> CANCELLED transition for Payroll Drafts
-- ============================================================================
-- Idempotent update to public.finance_guard_paid_metadata() so authorized
-- server actions can cancel unpaid (PENDING) drafted payroll records while
-- keeping all original fields immutable, keeping PAID records immutable, and
-- preventing CANCELLED records from being altered or paid.
--
-- Safe to re-run at any time in Supabase SQL Editor.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.finance_guard_paid_metadata() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  records jsonb := public.finance_metadata(NEW)->'staff_salary_records';
  previous jsonb := public.finance_metadata(OLD)->'staff_salary_records';
BEGIN
  IF EXISTS(
    SELECT FROM jsonb_array_elements(public.finance_metadata(OLD)->'staff_members') m
    WHERE EXISTS(SELECT FROM jsonb_array_elements(previous) p WHERE p->>'staff_id'=m->>'id' AND p->>'status'='PAID')
      AND NOT EXISTS(SELECT FROM jsonb_array_elements(public.finance_metadata(NEW)->'staff_members') n WHERE n->>'id'=m->>'id')
  ) THEN
    RAISE EXCEPTION 'পরিশোধিত পেরোলের কর্মী মুছবেন না।';
  END IF;

  IF OLD.finance_source_revision = NEW.finance_source_revision AND EXISTS(
    SELECT FROM jsonb_array_elements(public.finance_metadata(OLD)->'staff_members') o
    JOIN jsonb_array_elements(public.finance_metadata(NEW)->'staff_members') n ON o->>'id'=n->>'id'
    WHERE o->'salary' IS DISTINCT FROM n->'salary'
  ) THEN
    RAISE EXCEPTION 'বেতনের চুক্তি বদলেছে। কর্মীর ফর্ম ব্যবহার করুন।';
  END IF;

  IF records IS NOT DISTINCT FROM previous THEN
    RETURN NEW;
  END IF;

  -- A whole-document save must not erase/reprice a generated draft.
  -- Allowed transitions from PENDING on original terms:
  --   1) PENDING -> PAID (backed by exact matching expense checked below)
  --   2) PENDING -> CANCELLED (explicit draft cancellation; original terms preserved)
  IF EXISTS(
    SELECT FROM jsonb_array_elements(previous) p
    WHERE p->>'finance_drafted'='true' AND p->>'status'='PENDING'
      AND NOT EXISTS(
        SELECT FROM jsonb_array_elements(records) r
        WHERE r = p
          OR (
            r->>'status'='PAID'
            AND (r - ARRAY['status','expense_id','payment_date','payment_method','transaction_ref','remarks','processed_by']) = (p - 'status')
          )
          OR (
            r->>'status'='CANCELLED'
            AND (r - ARRAY['status','cancelled_at','cancelled_by','cancel_reason']) = (p - 'status')
          )
      )
  ) THEN
    RAISE EXCEPTION 'সংরক্ষিত পেরোল বদলানো যাবে না। খাতাটি মিলিয়ে দেখুন।';
  END IF;

  -- Once a drafted payroll record is CANCELLED, preserve it immutably for audit history.
  IF EXISTS(
    SELECT FROM jsonb_array_elements(previous) p
    WHERE p->>'finance_drafted'='true' AND p->>'status'='CANCELLED'
      AND NOT EXISTS(SELECT FROM jsonb_array_elements(records) r WHERE r = p)
  ) THEN
    RAISE EXCEPTION 'বাতিল পেরোল রেকর্ড পরিবর্তন করা যাবে না।';
  END IF;

  -- Preserve existing legacy PAID rows as-is; a newly paid row must be backed by this tenant's posting.
  IF EXISTS(
    SELECT FROM jsonb_array_elements(records) r
    WHERE r->>'status'='PAID'
      AND NOT EXISTS(SELECT FROM jsonb_array_elements(previous) p WHERE p = r)
      AND NOT EXISTS(
        SELECT FROM public.expenses e
        WHERE e.madrasa_id=NEW.id
          AND e.payroll_record_id=r->>'id'
          AND e.id::text=r->>'expense_id'
          AND e.amount=(r->>'net_salary')::numeric
          AND e.category='Salary'
          AND e.status<>'VOID'
      )
  ) THEN
    RAISE EXCEPTION 'পরিশোধিত পেরোলের মূল ভাউচার নেই।';
  END IF;

  IF EXISTS(
    SELECT FROM public.expenses e
    WHERE e.madrasa_id=NEW.id AND e.payroll_record_id IS NOT NULL
      AND NOT EXISTS(
        SELECT FROM jsonb_array_elements(records) r
        WHERE r->>'id'=e.payroll_record_id
          AND r->>'status'='PAID'
          AND r->>'expense_id'=e.id::text
          AND (r->>'net_salary')::numeric=e.amount
      )
  ) OR EXISTS(
    SELECT FROM jsonb_array_elements(previous) p
    WHERE p->>'status'='PAID'
      AND NOT EXISTS(SELECT FROM jsonb_array_elements(records) r WHERE r = p)
  ) THEN
    RAISE EXCEPTION 'পরিশোধিত পেরোল বদলেছে। রিফ্রেশ করে আবার চেষ্টা করুন।';
  END IF;

  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.finance_guard_paid_metadata() FROM PUBLIC, anon, authenticated;
