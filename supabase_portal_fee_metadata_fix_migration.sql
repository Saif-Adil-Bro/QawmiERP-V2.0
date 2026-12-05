-- Standalone, idempotent migration for online portal fee payment on metadata-mode tenants.
-- Safe to run directly in Supabase SQL Editor on top of supabase_portal_parity_migration.sql.
-- Updates ONLY public.write_portal_fee_intent and public.settle_portal_fee_intent so they
-- accept and settle both relational public.student_fees bills and metadata student_fees bills.
BEGIN;

CREATE OR REPLACE FUNCTION public.write_portal_fee_intent(p_tenant uuid,p_txn jsonb,p_cancel boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE meta jsonb:=public.portal_locked_metadata(p_tenant); txns jsonb:=coalesce(meta->'online_transactions','[]');
  old jsonb; pos bigint; allocation jsonb; ref text:=p_txn->>'transaction_id';
BEGIN
  IF coalesce(ref,'')='' OR (p_txn->>'madrasa_id')::uuid IS DISTINCT FROM p_tenant THEN RAISE EXCEPTION 'Invalid intent'; END IF;
  IF p_cancel THEN
    SELECT value,ordinality-1 INTO STRICT old,pos FROM jsonb_array_elements(txns) WITH ORDINALITY WHERE value->>'transaction_id'=ref;
    IF old->>'status' IS DISTINCT FROM 'PENDING' THEN RAISE EXCEPTION 'Transaction is no longer pending'; END IF;
    txns:=jsonb_set(txns,ARRAY[pos::text],old || jsonb_build_object('status','FAILED','notes',p_txn->>'notes'));
  ELSE
    IF p_txn->>'status' IS DISTINCT FROM 'PENDING' OR EXISTS(SELECT 1 FROM jsonb_array_elements(txns) t WHERE t->>'transaction_id'=ref) THEN RAISE EXCEPTION 'Invalid or duplicate intent'; END IF;
    IF p_txn->>'provider'='SSLCOMMERZ' AND coalesce(p_txn->>'sslcommerz_scope','') !~ '^(SANDBOX|LIVE):[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Missing checkout merchant binding'; END IF;
    IF jsonb_array_length(p_txn->'allocations') IS NULL OR jsonb_array_length(p_txn->'allocations')=0 THEN RAISE EXCEPTION 'Select a posted bill'; END IF;
    FOR allocation IN SELECT value FROM jsonb_array_elements(p_txn->'allocations') LOOP
      IF NOT EXISTS(
        SELECT 1 FROM public.student_fees
        WHERE madrasa_id=p_tenant AND student_id=(p_txn->>'student_id')::uuid
          AND id=allocation->>'student_fee_id'
          AND (allocation->>'allocated_amount')::numeric BETWEEN 0.01 AND due_amount
      ) AND NOT EXISTS(
        SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(meta->'student_fees')='array' THEN meta->'student_fees' ELSE '[]'::jsonb END) b
        WHERE b->>'id'=allocation->>'student_fee_id'
          AND b->>'student_id'=p_txn->>'student_id'
          AND coalesce(b->>'due_amount','') ~ '^[0-9]+([.][0-9]+)?$'
          AND (allocation->>'allocated_amount')::numeric BETWEEN 0.01 AND (b->>'due_amount')::numeric
      ) THEN RAISE EXCEPTION 'Bill unavailable; refresh or reconcile legacy bills before payment'; END IF;
    END LOOP;
    IF p_txn->>'provider'='SSLCOMMERZ' THEN
      IF (p_txn->>'total_payable')::numeric IS DISTINCT FROM (p_txn->>'amount')::numeric+coalesce((p_txn->>'convenience_fee')::numeric,0)
        OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_txn->'allocations') a GROUP BY a->>'student_fee_id' HAVING count(*)<>1)
        OR (SELECT sum((a->>'allocated_amount')::numeric) FROM jsonb_array_elements(p_txn->'allocations') a) IS DISTINCT FROM (p_txn->>'amount')::numeric
      THEN RAISE EXCEPTION 'Invalid checkout totals'; END IF;
      -- Keep the financial terms, not the pupil's name, phone or merchant credentials.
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
    -- A proof for the same gross cannot fund a different child, bill or fee/charge split.
    IF txn->>'provider' IS DISTINCT FROM 'SSLCOMMERZ' OR
      (checkout.merchant_scope,checkout.student_id,checkout.principal,checkout.charged,checkout.allocations) IS DISTINCT FROM
      (txn->>'sslcommerz_scope',(txn->>'student_id')::uuid,(txn->>'amount')::numeric,(txn->>'total_payable')::numeric,txn->'allocations')
    THEN RAISE EXCEPTION 'Checkout terms changed; reconciliation required'; END IF;
  ELSIF txn ? 'sslcommerz_scope' OR (txn->>'provider'='SSLCOMMERZ' AND txn->>'status'<>'SUCCESS') THEN
    RAISE EXCEPTION 'Missing checkout reservation; reconciliation required';
  END IF;
  IF txn->>'status'='SUCCESS' THEN
    -- p_expected may be the pending version read by an overlapping return/IPN.
    -- A JSON success flag is not itself a receipt. Do not ACK a second validation
    -- ID, a vanished/voided posting or a change of student, amount or allocations.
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
  IF (paid BETWEEN 0.01 AND 99999999.99 AND paid=round(paid,2)) IS NOT TRUE OR NOT EXISTS(SELECT 1 FROM public.students WHERE id=pupil AND madrasa_id=p_tenant) THEN RAISE EXCEPTION 'Invalid pupil or amount'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(txn->'allocations') a GROUP BY a->>'student_fee_id' HAVING count(*)>1) THEN RAISE EXCEPTION 'Duplicate bill'; END IF;
  -- The tenant lock serializes callback retries. The receipt uniqueness constraint also
  -- prevents a collision with a concurrent legacy cashier from partially writing anything.
  SELECT greatest(
    100,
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
    SELECT * INTO bill FROM public.student_fees WHERE id=alloc->>'student_fee_id' AND madrasa_id=p_tenant AND student_id=pupil FOR UPDATE;
    IF FOUND THEN
      slice:=(alloc->>'allocated_amount')::numeric;
      IF slice IS NULL OR slice<=0 OR slice<>round(slice,2) OR slice>bill.due_amount THEN RAISE EXCEPTION 'Bill balance changed; reconciliation required'; END IF;
      posted:=posted+slice;session_key:=CASE WHEN session_key IS NULL OR session_key=bill.session_id THEN bill.session_id ELSE 'online' END;
      UPDATE public.student_fees SET paid_amount=paid_amount+slice,due_amount=due_amount-slice,status=CASE WHEN due_amount=slice THEN 'PAID' ELSE 'PARTIAL' END,updated_at=now() WHERE id=bill.id;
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

COMMIT;
