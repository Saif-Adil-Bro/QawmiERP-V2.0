-- ============================================================================
-- FOLLOWUP153: Zakat, Restricted-Fund & Donation Receipt Hardening Migration
-- Additive, Idempotent, Fail-Soft (No destructive DDL, no historical backfill)
-- ============================================================================
-- IMPORTANT — DIRECTOR PRE-APPLY CHECKLIST:
-- Before executing this script in staging or production, ALWAYS dump and
-- compare the LIVE database function definitions (do NOT rely solely on repo
-- migration files):
--
--   SELECT pg_get_functiondef('public.finance_is_restricted(jsonb)'::regprocedure);
--   SELECT pg_get_functiondef('public.finance_receive_donation(uuid,jsonb,jsonb)'::regprocedure);
--   SELECT pg_get_functiondef('public.finance_receive_donation(uuid,jsonb,jsonb,uuid,text)'::regprocedure);
--
-- Verify that parameter names/types, grants, and any hotfixes present in live
-- match below before running.
-- ============================================================================

BEGIN;

-- 1. Expand restricted-fund detection 1-to-1 with TypeScript `isRestrictedFund`
--    (lib/fund-utils.ts) so Zakat, Fitra, Lillah, Kaffara, Sadqah Wajib, and
--    Goraba funds are all uniformly enforced across finance_posting_fund,
--    finance_guard_posting, expenses, bazar_expenses, and mahfil_deficit.
CREATE OR REPLACE FUNCTION public.finance_is_restricted(f jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT concat_ws(' ', f->>'id', f->>'name', f->>'category', f->>'code') ~*
    '(\mzkt\M|\mftr\M|\mlil\M|zakat|zakah|fitra|fitrah|lillah|kaffara|sadqah_wajib|g[hou]+r[ao]ba|যাকাত|জাকাত|যাকাহ|ফিতরা|ফিত্রা|ফেতরা|লিল্লাহ|কাফফারা|গোরাবা|গুরাবা|গরাবা|গোরবা|গুরবা)'
$$;

REVOKE ALL ON FUNCTION public.finance_is_restricted(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finance_is_restricted(jsonb) TO service_role;

-- 2. Harden `finance_receive_donation` with:
--    - Per-tenant advisory lock + duplicate `receipt_no` guard
--    - Cross-tenant `donor_id` ownership verification
--    - Non-future donation_date check (Asia/Dhaka) and amount bounds (0.01..100,000,000)
--    Signature and return shape remain 100% backwards-compatible.
CREATE OR REPLACE FUNCTION public.finance_receive_donation(
  t uuid,
  p_donor jsonb,
  p_receipt jsonb
) RETURNS jsonb
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  d public.donors;
  r public.donations;
  donor uuid := (p_receipt->>'donor_id')::uuid;
  clean_receipt text := btrim(coalesce(p_receipt->>'receipt_no', ''));
  v_amount numeric := (p_receipt->>'amount')::numeric;
  v_date date := (p_receipt->>'donation_date')::date;
  dhaka_today date := (now() AT TIME ZONE 'Asia/Dhaka')::date;
BEGIN
  IF t IS NULL THEN
    RAISE EXCEPTION 'প্রতিষ্ঠান আবশ্যক।';
  END IF;

  IF clean_receipt = '' THEN
    RAISE EXCEPTION 'রসিদ নম্বর আবশ্যক।';
  END IF;

  IF v_amount IS NULL OR v_amount < 0.01 OR v_amount > 100000000 THEN
    RAISE EXCEPTION 'দানের অঙ্ক সঠিক নয়।';
  END IF;

  IF v_date IS NULL OR v_date > dhaka_today THEN
    RAISE EXCEPTION 'ভবিষ্যতের তারিখে দান রসিদ পোস্ট করা যাবে না।';
  END IF;

  -- Serialize concurrent inserts using the same (tenant, receipt_no)
  PERFORM pg_advisory_xact_lock(hashtextextended(t::text || ':donation:' || lower(clean_receipt), 0));

  IF EXISTS (
    SELECT 1
      FROM public.donations existing_d
     WHERE existing_d.madrasa_id = t
       AND lower(btrim(coalesce(existing_d.receipt_no, ''))) = lower(clean_receipt)
  ) THEN
    RAISE EXCEPTION 'এই রসিদ নম্বর (%) ইতিমধ্যেই ব্যবহৃত হয়েছে।', clean_receipt
      USING ERRCODE = '23505';
  END IF;

  IF p_donor IS NOT NULL THEN
    IF donor IS NOT NULL
       OR p_receipt->>'member_id' IS NOT NULL
       OR nullif(btrim(p_donor->>'name'), '') IS NULL
       OR p_donor->>'donor_type' NOT IN ('Annual', 'Monthly', 'OneTime')
       OR (p_donor->>'pledge_amount')::numeric < 0 THEN
      RAISE EXCEPTION 'দাতার পরিচয় বা অঙ্গীকারের অঙ্ক মেলেনি।';
    END IF;
    INSERT INTO public.donors(madrasa_id, name, phone, address, donor_type, notes)
      VALUES(
        t,
        p_donor->>'name',
        p_donor->>'phone',
        p_donor->>'address',
        p_donor->>'donor_type',
        jsonb_build_object('pledge_amount', p_donor->'pledge_amount', 'notes', p_donor->>'notes')::text
      )
      RETURNING * INTO d;
    donor := d.id;
  ELSIF donor IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.donors existing_donor
       WHERE existing_donor.id = donor
         AND existing_donor.madrasa_id = t
    ) THEN
      RAISE EXCEPTION 'নির্বাচিত দাতা এই প্রতিষ্ঠানের নয়।';
    END IF;
  END IF;

  INSERT INTO public.donations(
    madrasa_id,
    donor_id,
    member_id,
    amount,
    fund_id,
    fund_name,
    donation_type,
    donation_date,
    receipt_no,
    notes
  )
  VALUES(
    t,
    donor,
    p_receipt->>'member_id',
    v_amount,
    p_receipt->>'fund_id',
    p_receipt->>'fund_name',
    coalesce(p_receipt->>'donation_type', p_receipt->>'fund_name'),
    v_date,
    clean_receipt,
    p_receipt->>'notes'
  )
  RETURNING * INTO r;

  RETURN jsonb_build_object(
    'receipt', to_jsonb(r),
    'donor', CASE WHEN d.id IS NOT NULL THEN to_jsonb(d) END
  );
END $$;

REVOKE ALL ON FUNCTION public.finance_receive_donation(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finance_receive_donation(uuid, jsonb, jsonb) TO service_role;

COMMIT;
