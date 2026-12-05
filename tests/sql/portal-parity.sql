-- CI/disposable database only: create fixture identities, exercise authenticated RLS, roll back.
-- Run as schema owner AFTER the base, account-model and portal-parity migrations.
BEGIN;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT ON public.students,public.madrasas,public.users,public.classes,public.exam_results TO authenticated;
GRANT SELECT, INSERT ON public.exams TO authenticated;
INSERT INTO public.madrasas(id,name,contact_email) VALUES ('a0000000-0000-4000-8000-000000000001','A','a@example.test'),('b0000000-0000-4000-8000-000000000001','B','b@example.test');
INSERT INTO public.exams(madrasa_id,title,year) VALUES ('b0000000-0000-4000-8000-000000000001','Other school','2026');
INSERT INTO auth.users(id) VALUES ('a0000000-0000-4000-8000-000000000011'),('a0000000-0000-4000-8000-000000000012'),('a0000000-0000-4000-8000-000000000013');
INSERT INTO public.users(id,madrasa_id,full_name,email,role) VALUES
 ('a0000000-0000-4000-8000-000000000011','a0000000-0000-4000-8000-000000000001','Fixture','teacher@example.test','teacher'),
 ('a0000000-0000-4000-8000-000000000012','a0000000-0000-4000-8000-000000000001','Fixture','parent@example.test','parent'),
 ('a0000000-0000-4000-8000-000000000013','a0000000-0000-4000-8000-000000000001','Fixture','admin@example.test','admin');
-- Fixtures simulate PostgREST's verified claims. No real tokens or provider involved here.
INSERT INTO public.user_sessions(user_id,madrasa_id,provider_session_id,expires_at)
 SELECT id,madrasa_id,('f'||substr(id::text,2))::uuid,now()+interval '1 day' FROM public.users;
INSERT INTO public.classes(id,madrasa_id,name) VALUES ('a0000000-0000-4000-8000-000000000021','a0000000-0000-4000-8000-000000000001','New class');
INSERT INTO public.students(id,madrasa_id,first_name,last_name) VALUES ('a0000000-0000-4000-8000-000000000031','a0000000-0000-4000-8000-000000000001','A','Student'),('b0000000-0000-4000-8000-000000000031','b0000000-0000-4000-8000-000000000001','B','Student');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','a0000000-0000-4000-8000-000000000011',true);
SELECT set_config('request.jwt.claims','{"session_id":"f0000000-0000-4000-8000-000000000011"}',true);
DO $$ BEGIN
 IF public.portal_may_use_raw_erp_tables() OR EXISTS(SELECT 1 FROM public.students) OR EXISTS(SELECT 1 FROM public.madrasas) OR (SELECT count(*) FROM public.users)<>1 THEN RAISE EXCEPTION 'teacher raw access'; END IF;
 IF has_function_privilege(current_user,'public.apply_portal_promotion(uuid,jsonb,jsonb,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'client promotion privilege'; END IF;
 BEGIN
   INSERT INTO public.exams(madrasa_id,title,year) VALUES(public.get_auth_madrasa_id(),'Portal write','2026');
   RAISE EXCEPTION 'teacher raw exam insert allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
SELECT set_config('request.jwt.claim.sub','a0000000-0000-4000-8000-000000000012',true);
SELECT set_config('request.jwt.claims','{"session_id":"f0000000-0000-4000-8000-000000000012"}',true);
DO $$ BEGIN IF public.portal_may_use_raw_erp_tables() OR EXISTS(SELECT 1 FROM public.classes) THEN RAISE EXCEPTION 'parent raw access'; END IF; END $$;
SELECT set_config('request.jwt.claim.sub','a0000000-0000-4000-8000-000000000013',true);
SELECT set_config('request.jwt.claims','{"session_id":"f0000000-0000-4000-8000-000000000013"}',true);
DO $$ BEGIN IF NOT public.portal_may_use_raw_erp_tables() OR (SELECT count(*) FROM public.students)<>1 OR EXISTS(SELECT 1 FROM public.students WHERE first_name='B') THEN RAISE EXCEPTION 'admin tenant scope'; END IF; END $$;
-- Exercise the same INSERT ... RETURNING and tenant-scoped visibility as the exam form.
DO $$ DECLARE saved uuid; BEGIN
 INSERT INTO public.exams(madrasa_id,title,year) VALUES(public.get_auth_madrasa_id(),'Own exam','2026') RETURNING id INTO STRICT saved;
 IF (SELECT count(*) FROM public.exams) <> 1 OR NOT EXISTS(SELECT 1 FROM public.exams WHERE id=saved) THEN
   RAISE EXCEPTION 'admin exam visibility';
 END IF;
END $$;
DO $$ BEGIN
 IF public.current_app_session()->>'user_id' IS DISTINCT FROM auth.uid()::text THEN RAISE EXCEPTION 'missing own session'; END IF;
 IF has_any_column_privilege('authenticated','public.user_sessions','SELECT,INSERT,UPDATE') OR
    has_any_column_privilege('anon','public.user_sessions','SELECT,INSERT,UPDATE') OR
    has_function_privilege('anon','public.current_app_session()','EXECUTE') THEN RAISE EXCEPTION 'exposed session registry'; END IF;
END $$;
RESET ROLE;
DO $$ DECLARE tenant uuid:='a0000000-0000-4000-8000-000000000001'; change jsonb:='{"id":"a0000000-0000-4000-8000-000000000031","class_id":"a0000000-0000-4000-8000-000000000021","roll_number":"1"}'; BEGIN
 BEGIN
  PERFORM public.apply_portal_promotion(tenant,'{}','{"success":true}',jsonb_build_array(change, change || '{"id":"b0000000-0000-4000-8000-000000000031"}'::jsonb));
  RAISE EXCEPTION 'expected refusal';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Roster changed; refresh and retry' THEN RAISE; END IF; END;
 IF EXISTS(SELECT 1 FROM public.students WHERE class_id IS NOT NULL AND madrasa_id=tenant) THEN RAISE EXCEPTION 'partial promotion'; END IF;
 PERFORM public.apply_portal_promotion(tenant,'{}','{"enrollments":[]}',jsonb_build_array(change));
 IF NOT EXISTS(SELECT 1 FROM public.students WHERE madrasa_id=tenant AND class_name='New class' AND roll_number='1') THEN RAISE EXCEPTION 'promotion not applied'; END IF;
END $$;
-- A raw admin role does not override a disabled account or an additional portal role.
UPDATE public.madrasas SET security_metadata='{"user_security_profiles":{"a0000000-0000-4000-8000-000000000013":{"roles":["admin","ustad"]}}}' WHERE id='a0000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM public.students) THEN RAISE EXCEPTION 'mixed role'; END IF; END $$;
RESET ROLE;
UPDATE public.madrasas SET security_metadata='{"user_security_profiles":{"a0000000-0000-4000-8000-000000000013":{"status":"DISABLED"}}}' WHERE id='a0000000-0000-4000-8000-000000000001';
SET LOCAL ROLE authenticated;
DO $$ DECLARE f text; BEGIN
 IF public.portal_may_use_raw_erp_tables() THEN RAISE EXCEPTION 'disabled account'; END IF;
 FOREACH f IN ARRAY ARRAY['public.set_portal_exam_publication(uuid,uuid,jsonb,uuid)','public.write_portal_fee_intent(uuid,jsonb,boolean)','public.settle_portal_fee_intent(uuid,jsonb,text,text)','public.confirm_portal_donation_return(uuid,jsonb,text)','public.replace_portal_gateway_key(uuid,text,jsonb,jsonb)','public.get_executive_bi_snapshot(uuid,int,text)'] LOOP
  IF has_function_privilege(current_user,f,'EXECUTE') OR NOT has_function_privilege('service_role',f,'EXECUTE') THEN RAISE EXCEPTION 'RPC grant: %',f; END IF;
 END LOOP;
 IF has_any_column_privilege('authenticated','public.portal_fee_checkouts','SELECT,INSERT,UPDATE') OR has_any_column_privilege('anon','public.portal_fee_checkouts','SELECT,INSERT,UPDATE')
   OR NOT has_column_privilege('service_role','public.portal_fee_checkouts','validation_id','UPDATE') OR has_column_privilege('service_role','public.portal_fee_checkouts','merchant_scope','UPDATE') THEN RAISE EXCEPTION 'checkout access'; END IF;
 IF has_table_privilege(current_user,'public.mv_bi_class_fee_dues','SELECT') THEN RAISE EXCEPTION 'raw BI'; END IF;
END $$;
RESET ROLE;
-- Expiry, revocation, old/unregistered sessions and a changed tenant must not grant continuity.
DO $$ DECLARE uid uuid:=auth.uid(); BEGIN
 UPDATE public.user_sessions SET expires_at=now() WHERE user_id=uid;
 IF public.current_app_session() IS NOT NULL THEN RAISE EXCEPTION 'expired session'; END IF;
 UPDATE public.user_sessions SET expires_at=now()+interval '1 day', is_active=false WHERE user_id=uid;
 IF public.current_app_session() IS NOT NULL THEN RAISE EXCEPTION 'inactive session'; END IF;
 UPDATE public.user_sessions SET is_active=true,revoked_at=now() WHERE user_id=uid;
 IF public.current_app_session() IS NOT NULL THEN RAISE EXCEPTION 'revoked session'; END IF;
 UPDATE public.user_sessions SET revoked_at=null,madrasa_id='b0000000-0000-4000-8000-000000000001' WHERE user_id=uid;
 IF public.current_app_session() IS NOT NULL THEN RAISE EXCEPTION 'tenant transfer'; END IF;
 UPDATE public.user_sessions SET madrasa_id='a0000000-0000-4000-8000-000000000001',provider_session_id=null WHERE user_id=uid;
 IF public.current_app_session() IS NOT NULL THEN RAISE EXCEPTION 'legacy unbound session'; END IF;
END $$;
-- Publication: an invalid audit actor rolls back both mirrors. Unpublishing writes an explicit false.
DO $$ DECLARE tenant uuid:='a0000000-0000-4000-8000-000000000001'; ex uuid; prior jsonb; BEGIN
 INSERT INTO public.exams(madrasa_id,title,year) VALUES(tenant,'Fixture','2026') RETURNING id INTO ex;
 PERFORM public.set_portal_exam_publication(tenant,ex,'{"is_published":true}',null);
 BEGIN
  PERFORM public.set_portal_exam_publication(tenant,ex,'{"is_published":false}','a0000000-0000-4000-8000-000000000099');
  RAISE EXCEPTION 'expected invalid actor';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;
 IF NOT EXISTS(SELECT 1 FROM public.exams WHERE id=ex AND status='Published') THEN RAISE EXCEPTION 'partial publication'; END IF;
 prior:=public.set_portal_exam_publication(tenant,ex,'{"is_published":false}',null);
 IF prior->>'is_published'<>'true' OR NOT EXISTS(SELECT 1 FROM public.exam_settings WHERE exam_id=ex AND setting_value->>'is_published'='false') OR NOT EXISTS(SELECT 1 FROM public.madrasas WHERE id=tenant AND registration_no::jsonb->'published_exams'->(ex::text)->>'is_published'='false') OR NOT EXISTS(SELECT 1 FROM public.exams WHERE id=ex AND status='Completed') THEN RAISE EXCEPTION 'publication mismatch'; END IF;
END $$;
-- Verified online fee: competing payment changes balance, retry after rollback, duplicate IPN.
DO $$ DECLARE tenant uuid:='a0000000-0000-4000-8000-000000000001'; pupil uuid:='a0000000-0000-4000-8000-000000000031'; intent jsonb; receipt jsonb; second jsonb; BEGIN
 INSERT INTO public.fee_types(id,madrasa_id,name,code) VALUES('typ',tenant,'Fee','F');
 INSERT INTO public.student_fees(id,madrasa_id,session_id,student_id,fee_type_id,fee_type_name,billing_period,payable_amount,due_amount) VALUES ('bill',tenant,'term',pupil,'typ','Fee','2026-01',80,80);
 intent:=jsonb_build_object('madrasa_id',tenant,'student_id',pupil,'student_name','Pupil','status','PENDING','transaction_id','txn-1','amount',60,'total_payable',61,'payment_channel','bKash','allocations',jsonb_build_array(jsonb_build_object('student_fee_id','bill','allocated_amount',60)));
 PERFORM public.write_portal_fee_intent(tenant,intent);
 UPDATE public.student_fees SET due_amount=40 WHERE id='bill';
 BEGIN
  PERFORM public.settle_portal_fee_intent(tenant,intent,'verified','bank');
  RAISE EXCEPTION 'expected balance conflict';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Bill balance changed; reconciliation required' THEN RAISE; END IF; END;
 IF EXISTS(SELECT 1 FROM public.fees WHERE student_id=pupil) OR EXISTS(SELECT 1 FROM public.fee_payments WHERE student_id=pupil) THEN RAISE EXCEPTION 'partial receipt'; END IF;
 UPDATE public.student_fees SET due_amount=80 WHERE id='bill';
 receipt:=public.settle_portal_fee_intent(tenant,intent,'verified','bank');
 second:=public.settle_portal_fee_intent(tenant,intent,'verified','bank');
 IF receipt->>'receipt_no' IS DISTINCT FROM ('MR-'||extract(year FROM (now() AT TIME ZONE 'Asia/Dhaka')::date)::text||'-00001') THEN RAISE EXCEPTION 'fresh MR receipt did not start at 00001'; END IF;
 IF public.allocate_tenant_document_serial(tenant,'LN',0) <> 1 OR public.allocate_tenant_document_serial(tenant,'LN',0) <> 2 OR public.allocate_tenant_document_serial(tenant,'LN',10) <> 11 THEN RAISE EXCEPTION 'document serial allocation mismatch'; END IF;
 IF second->>'already_paid' <> 'true' OR receipt->>'receipt_no' IS DISTINCT FROM second->>'receipt_no' OR NOT EXISTS(SELECT 1 FROM public.student_fees WHERE id='bill' AND due_amount=20 AND paid_amount=60) OR (SELECT count(*) FROM public.fee_payment_allocations WHERE student_fee_id='bill')<>1 OR (SELECT count(*) FROM public.fee_payments WHERE student_id=pupil AND session_id='term')<>1 OR (SELECT count(*) FROM public.fees WHERE student_id=pupil)<>1 THEN RAISE EXCEPTION 'receipt replay'; END IF;
END $$;
-- Metadata-mode online fee: initiation guards, balance conflict rollback, FK-safe allocation,
-- atomic student_fees metadata update, duplicate IPN replay, and mixed relational+metadata settlement.
DO $$ DECLARE
  tenant uuid:='b0000000-0000-4000-8000-000000000001';
  pupil uuid:='b0000000-0000-4000-8000-000000000031';
  other_pupil uuid:='a0000000-0000-4000-8000-000000000031';
  scope text:='SANDBOX:'||repeat('c',64);
  meta_bills jsonb;
  bad_intent jsonb;
  intent jsonb;
  mixed_intent jsonb;
  receipt jsonb;
  second jsonb;
  mixed_receipt jsonb;
  after_meta jsonb;
  dhaka_year text:=extract(year FROM (now() AT TIME ZONE 'Asia/Dhaka')::date)::text;
  rev_before bigint;
  rev_after bigint;
BEGIN
  INSERT INTO public.fee_types(id,madrasa_id,name,code,is_system) VALUES('sys-ft-global','a0000000-0000-4000-8000-000000000001','সিস্টেম ফি','SYS',true);
  INSERT INTO public.fee_types(id,madrasa_id,name,code) VALUES('typ-b',tenant,'পরীক্ষা ফি','EX');
  meta_bills:=jsonb_build_array(
    jsonb_build_object('id','meta-bill-1','student_id',pupil,'session_id','2026','fee_type_id','ft-not-in-table','fee_type_name','মাসিক বেতন','billing_period','2026-01','payable_amount',500,'paid_amount',0,'due_amount',500,'status','UNPAID','fund_id','fund-1','fund_name','জেনারেল'),
    jsonb_build_object('id','meta-bill-2','student_id',pupil,'session_id','2026','fee_type_id','sys-ft-global','fee_type_name','পরীক্ষা ফি','billing_period','2026-02','payable_amount',200,'paid_amount',0,'due_amount',200,'status','UNPAID')
  );
  -- Existing metadata cash receipt MR-<year>-00250 (while receipt_counter is absent): online receipt must NOT collide.
  UPDATE public.madrasas SET registration_no=jsonb_build_object(
    'student_fees',meta_bills,
    'payments',jsonb_build_array(jsonb_build_object('id','cash-meta-1','receipt_no','MR-'||dhaka_year||'-00250','student_id',pupil,'total_amount_received',100,'status','COMPLETED'))
  )::text WHERE id=tenant;
  -- Over-amount, wrong student, and missing bill must fail initiation.
  bad_intent:=jsonb_build_object('madrasa_id',tenant,'student_id',pupil,'student_name','B Student','status','PENDING','transaction_id','meta-bad-over','amount',501,'total_payable',501,'payment_channel','bKash','allocations',jsonb_build_array(jsonb_build_object('student_fee_id','meta-bill-1','allocated_amount',501)));
  BEGIN
    PERFORM public.write_portal_fee_intent(tenant,bad_intent);
    RAISE EXCEPTION 'expected over-amount refusal';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Bill unavailable; refresh or reconcile legacy bills before payment' THEN RAISE; END IF; END;
  bad_intent:=jsonb_build_object('madrasa_id',tenant,'student_id',other_pupil,'student_name','A Student','status','PENDING','transaction_id','meta-bad-pupil','amount',100,'total_payable',100,'payment_channel','bKash','allocations',jsonb_build_array(jsonb_build_object('student_fee_id','meta-bill-1','allocated_amount',100)));
  BEGIN
    PERFORM public.write_portal_fee_intent(tenant,bad_intent);
    RAISE EXCEPTION 'expected wrong-student refusal';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Bill unavailable; refresh or reconcile legacy bills before payment' THEN RAISE; END IF; END;
  -- Valid SSLCommerz initiation covering 2 metadata bills (partial + full).
  intent:=jsonb_build_object(
    'madrasa_id',tenant,'student_id',pupil,'student_name','B Student','provider','SSLCOMMERZ','sslcommerz_scope',scope,
    'status','PENDING','transaction_id','meta-txn-1','amount',500,'convenience_fee',10,'total_payable',510,'payment_channel','bKash',
    'allocations',jsonb_build_array(
      jsonb_build_object('student_fee_id','meta-bill-1','allocated_amount',300),
      jsonb_build_object('student_fee_id','meta-bill-2','allocated_amount',200)
    )
  );
  PERFORM public.write_portal_fee_intent(tenant,intent);
  IF NOT EXISTS(SELECT 1 FROM public.portal_fee_checkouts WHERE madrasa_id=tenant AND transaction_id='meta-txn-1' AND validation_id IS NULL) THEN RAISE EXCEPTION 'missing metadata checkout reservation'; END IF;
  -- Competing reduction of metadata bill due_amount must roll back cleanly without posting anything.
  UPDATE public.madrasas SET registration_no=jsonb_set(registration_no::jsonb,'{student_fees,0,due_amount}','100'::jsonb)::text WHERE id=tenant;
  BEGIN
    PERFORM public.settle_portal_fee_intent(tenant,intent,'val-meta-1','bank-meta-1');
    RAISE EXCEPTION 'expected metadata balance conflict';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Bill balance changed; reconciliation required' THEN RAISE; END IF; END;
  IF EXISTS(SELECT 1 FROM public.fees WHERE student_id=pupil) OR EXISTS(SELECT 1 FROM public.fee_payments WHERE student_id=pupil) OR EXISTS(SELECT 1 FROM public.portal_fee_checkouts WHERE madrasa_id=tenant AND transaction_id='meta-txn-1' AND validation_id IS NOT NULL) THEN RAISE EXCEPTION 'partial metadata receipt after conflict'; END IF;
  -- Restore due_amount and settle; then replay duplicate IPN.
  UPDATE public.madrasas SET registration_no=jsonb_set(registration_no::jsonb,'{student_fees,0,due_amount}','500'::jsonb)::text WHERE id=tenant;
  SELECT finance_source_revision INTO rev_before FROM public.madrasas WHERE id=tenant;
  receipt:=public.settle_portal_fee_intent(tenant,intent,'val-meta-1','bank-meta-1');
  SELECT finance_source_revision INTO rev_after FROM public.madrasas WHERE id=tenant;
  second:=public.settle_portal_fee_intent(tenant,intent,'val-meta-1','bank-meta-1');
  after_meta:=public.portal_locked_metadata(tenant);
  IF receipt->>'already_paid' <> 'false' OR second->>'already_paid' <> 'true' OR receipt->>'receipt_no' IS DISTINCT FROM second->>'receipt_no'
    OR receipt->>'receipt_no' IS DISTINCT FROM ('MR-'||dhaka_year||'-00251')
    OR rev_after IS DISTINCT FROM rev_before + 1
    OR (SELECT count(*) FROM public.fee_payments WHERE madrasa_id=tenant AND student_id=pupil AND session_id='2026' AND total_amount_received=500) <> 1
    OR (SELECT count(*) FROM public.fees WHERE madrasa_id=tenant AND student_id=pupil AND amount=500) <> 1
    OR (SELECT count(*) FROM public.fee_payment_allocations WHERE payment_id='online:'||tenant::text||':meta-txn-1' AND student_fee_id IS NULL) <> 2
    OR NOT EXISTS(SELECT 1 FROM public.fee_payment_allocations WHERE payment_id='online:'||tenant::text||':meta-txn-1' AND fee_type_name='মাসিক বেতন' AND fee_type_id IS NULL AND allocated_amount=300 AND fund_id='fund-1' AND fund_name='জেনারেল')
    OR NOT EXISTS(SELECT 1 FROM public.fee_payment_allocations WHERE payment_id='online:'||tenant::text||':meta-txn-1' AND fee_type_name='পরীক্ষা ফি' AND fee_type_id='sys-ft-global' AND allocated_amount=200)
    OR (after_meta->'student_fees'->0->>'paid_amount')::numeric <> 300 OR (after_meta->'student_fees'->0->>'due_amount')::numeric <> 200 OR after_meta->'student_fees'->0->>'status' <> 'PARTIAL'
    OR (after_meta->'student_fees'->1->>'paid_amount')::numeric <> 200 OR (after_meta->'student_fees'->1->>'due_amount')::numeric <> 0 OR after_meta->'student_fees'->1->>'status' <> 'PAID'
    OR after_meta->'online_transactions'->0->>'status' <> 'SUCCESS'
  THEN RAISE EXCEPTION 'metadata settlement mismatch'; END IF;
  -- Mixed relational + metadata settlement in one payment settles both stores independently.
  INSERT INTO public.student_fees(id,madrasa_id,session_id,student_id,fee_type_id,fee_type_name,billing_period,payable_amount,due_amount) VALUES ('rel-bill-b',tenant,'2026',pupil,'typ-b','পরীক্ষা ফি','2026-03',100,100);
  mixed_intent:=jsonb_build_object(
    'madrasa_id',tenant,'student_id',pupil,'student_name','B Student','status','PENDING','transaction_id','mixed-txn-1','amount',300,'total_payable',300,'payment_channel','Nagad',
    'allocations',jsonb_build_array(
      jsonb_build_object('student_fee_id','rel-bill-b','allocated_amount',100),
      jsonb_build_object('student_fee_id','meta-bill-1','allocated_amount',200)
    )
  );
  PERFORM public.write_portal_fee_intent(tenant,mixed_intent);
  mixed_receipt:=public.settle_portal_fee_intent(tenant,mixed_intent,'val-mixed-1','bank-mixed-1');
  after_meta:=public.portal_locked_metadata(tenant);
  IF mixed_receipt->>'already_paid' <> 'false'
    OR NOT EXISTS(SELECT 1 FROM public.student_fees WHERE id='rel-bill-b' AND paid_amount=100 AND due_amount=0 AND status='PAID')
    OR (after_meta->'student_fees'->0->>'paid_amount')::numeric <> 500 OR (after_meta->'student_fees'->0->>'due_amount')::numeric <> 0 OR after_meta->'student_fees'->0->>'status' <> 'PAID'
    OR NOT EXISTS(SELECT 1 FROM public.fee_payment_allocations WHERE payment_id='online:'||tenant::text||':mixed-txn-1' AND student_fee_id='rel-bill-b' AND allocated_amount=100)
    OR NOT EXISTS(SELECT 1 FROM public.fee_payment_allocations WHERE payment_id='online:'||tenant::text||':mixed-txn-1' AND student_fee_id IS NULL AND fee_type_name='মাসিক বেতন' AND allocated_amount=200)
  THEN RAISE EXCEPTION 'mixed settlement mismatch'; END IF;
END $$;
-- A settings/donation save changes only its key. A stale same-key save fails closed.
DO $$ DECLARE tenant uuid:='a0000000-0000-4000-8000-000000000001'; initial jsonb:=public.portal_locked_metadata(tenant); BEGIN
 PERFORM public.replace_portal_gateway_key(tenant,'online_donations',null,'[]');
 PERFORM public.replace_portal_gateway_key(tenant,'payment_gateway_config',null,'{"is_enabled":false}');
 BEGIN
  PERFORM public.replace_portal_gateway_key(tenant,'payment_gateway_config',null,'{"is_enabled":true}');
  RAISE EXCEPTION 'expected refusal';
 EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'Gateway records changed; refresh and retry' THEN RAISE; END IF; END;
 IF public.portal_locked_metadata(tenant) IS DISTINCT FROM (initial||'{"online_donations":[],"payment_gateway_config":{"is_enabled":false}}'::jsonb) THEN RAISE EXCEPTION 'unrelated metadata changed'; END IF;
END $$;
ROLLBACK;
