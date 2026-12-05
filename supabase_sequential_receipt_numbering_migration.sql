-- Standalone, idempotent FOLLOWUP80 SQL patch for Supabase SQL Editor.
-- 1. Removes the artificial `100` starting floor from MR-YYYY-NNNNN receipt serials in both
--    public.finance_collect_fee (cashier) and public.settle_portal_fee_intent (online gateway),
--    while keeping FOLLOWUP79's cross-store max scan (public.fee_payments + meta->'payments').
--    Fresh series now start at MR-YYYY-00001; existing institutions continue from max + 1 without renumbering.
-- 2. Adds public.allocate_tenant_document_serial(p_tenant, p_series, p_min_floor) for row-locked
--    per-tenant sequential document numbering (LN, LP, POS, LF, MHF, etc.).
-- 3. Uses SET search_path='' ONLY on function headers (42501 safe — never sets custom session GUC)
--    and contains zero destructive DDL or DML.
BEGIN;

CREATE OR REPLACE FUNCTION public.finance_collect_fee(p_tenant uuid,p_actor uuid,p jsonb,p_expected jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE meta jsonb:=public.portal_locked_metadata(p_tenant); pupil uuid:=(p->>'student_id')::uuid; who public.users%rowtype;
  rel boolean; a jsonb; bill jsonb; expected jsonb; existing jsonb; fund jsonb; bp bigint; paid numeric; disc numeric; due numeric; payable numeric; st text;
  receipt text:=nullif(btrim(p->>'receipt_no'),''); series text; serial numeric; fingerprint text; pid text:=p->>'id'; legacy_id uuid; total numeric:=(p->>'total_amount_received')::numeric;
  normalized jsonb:='[]'; cash numeric; discount numeric; allocated numeric:=0; discounts numeric:=0; d date:=(p->>'payment_date')::date; type_id text;
BEGIN
  SELECT * INTO STRICT who FROM public.users WHERE madrasa_id=p_tenant AND id=p_actor;
  IF NOT EXISTS(SELECT FROM public.students WHERE madrasa_id=p_tenant AND id=pupil) OR p->>'madrasa_id' IS DISTINCT FROM p_tenant::text OR
    (total BETWEEN 0 AND 99999999.99 AND total=round(total,2)) IS NOT TRUE OR (total=0 AND coalesce((p->>'discount_total')::numeric,0)<=0) OR length(receipt)>100 OR receipt ~ '[|\[\][:cntrl:]]' OR nullif(pid,'') IS NULL OR d IS NULL OR
    jsonb_typeof(p->'allocations') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'allocations')=0 THEN RAISE EXCEPTION 'ফি রসিদ, শিক্ষার্থী ও অঙ্ক যাচাই করুন।'; END IF;
  -- Match the read store's cutover rule. Don't hide an existing metadata book by inserting its first SQL receipt.
  rel:=public.finance_relational_book(p_tenant,meta,true);
  IF nullif(p->>'idempotency_key','') IS NOT NULL THEN
    -- Ignore only server-generated display/identity fields. A key cannot acknowledge
    -- a different bill, split, fund, student, actor or amount as a successful payment.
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
  -- Allocate under the same tenant lock as gateway callbacks. Scan both books,
  -- including legacy mirrors, without rewriting or renumbering any older receipt.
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
      IF rel THEN SELECT to_jsonb(sf) INTO STRICT bill FROM public.student_fees sf WHERE id=a->>'student_fee_id' AND madrasa_id=p_tenant AND student_id=pupil FOR UPDATE;
      ELSE SELECT value,ordinality-1 INTO STRICT bill,bp FROM jsonb_array_elements(meta->'student_fees') WITH ORDINALITY WHERE value->>'id'=a->>'student_fee_id' AND value->>'student_id'=pupil::text; END IF;
      IF (type_id IS NOT NULL AND type_id IS DISTINCT FROM bill->>'fee_type_id') OR (nullif(a->>'billing_period','') IS NOT NULL AND a->>'billing_period' IS DISTINCT FROM bill->>'billing_period') THEN RAISE EXCEPTION 'বিলের খাত বা সময়কাল বদলেছে।'; END IF;
      a:=a||jsonb_build_object('fee_type_id',bill->>'fee_type_id','fee_type_name',coalesce(bill->>'fee_type_name',a->>'fee_type_name','Fee'),'billing_period',bill->>'billing_period');
      expected:=p_expected->(bill->>'id');
      IF expected IS NULL OR (bill->>'due_amount')::numeric IS DISTINCT FROM (expected->>'due_amount')::numeric OR (bill->>'paid_amount')::numeric IS DISTINCT FROM (expected->>'paid_amount')::numeric OR cash+discount>(bill->>'due_amount')::numeric THEN RAISE EXCEPTION 'বিলের অঙ্ক বদলেছে। রিফ্রেশ করুন।'; END IF;
      type_id:=bill->>'fee_type_id';paid:=(bill->>'paid_amount')::numeric+cash;disc:=coalesce((bill->>'discount_amount')::numeric,0)+discount;
      payable:=(bill->>'base_amount')::numeric+coalesce((bill->>'fine_amount')::numeric,0)-disc;due:=payable-paid;
      IF due IS NULL OR due<0 OR due<>(bill->>'due_amount')::numeric-cash-discount THEN RAISE EXCEPTION 'বিল পুনর্মিলন প্রয়োজন।'; END IF;
      st:=CASE WHEN payable=0 AND disc>0 THEN 'WAIVED' WHEN due=0 THEN 'PAID' WHEN paid=0 THEN 'UNPAID' ELSE 'PARTIAL' END;
      IF rel THEN UPDATE public.student_fees SET paid_amount=paid,discount_amount=disc,discount_reason=coalesce(nullif(p->>'discount_reason',''),discount_reason),payable_amount=payable,due_amount=due,status=st,updated_at=now() WHERE id=bill->>'id' AND madrasa_id=p_tenant;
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

CREATE OR REPLACE FUNCTION public.allocate_tenant_document_serial(p_tenant uuid,p_series text,p_min_floor bigint DEFAULT 0)
RETURNS bigint LANGUAGE plpgsql SET search_path='' AS $$
DECLARE meta jsonb:=public.portal_locked_metadata(p_tenant);
  counters jsonb:=CASE WHEN jsonb_typeof(meta->'document_counters')='object' THEN meta->'document_counters' ELSE '{}'::jsonb END;
  stored bigint:=CASE WHEN coalesce(counters->>p_series,'') ~ '^[0-9]+$' THEN (counters->>p_series)::bigint ELSE 0 END;
  next_val bigint:=greatest(0,coalesce(p_min_floor,0),stored)+1;
BEGIN
  IF coalesce(btrim(p_series),'')='' OR length(p_series)>40 OR p_series ~ '[^A-Za-z0-9_-]' THEN
    RAISE EXCEPTION 'Invalid document series key';
  END IF;
  counters:=jsonb_set(counters,ARRAY[p_series],to_jsonb(next_val),true);
  UPDATE public.madrasas SET registration_no=jsonb_set(meta,'{document_counters}',counters,true)::text WHERE id=p_tenant;
  RETURN next_val;
END $$;
REVOKE ALL ON FUNCTION public.allocate_tenant_document_serial(uuid,text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.allocate_tenant_document_serial(uuid,text,bigint) TO service_role;

COMMIT;
