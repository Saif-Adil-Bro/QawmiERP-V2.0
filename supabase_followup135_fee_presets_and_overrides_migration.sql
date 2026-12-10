-- FOLLOWUP135: Fee Types & Funds cross-tenant fix + preset system
--
-- Apply AFTER supabase_finance_integrity_migration.sql.
-- Safe to run on live databases: zero schema/PK/FK alterations, zero data
-- backfills or renumbering. Existing tenants (absent `presets_state`) are
-- grandfathered automatically.
--
-- Summary of changes:
--   1. finance_fund_catalog(uuid): makes the 6-fund virtual DEFAULT_FUNDS UNION
--      conditional on grandfathered tenants (`presets_state` absent / 'legacy').
--      New tenants (`presets_state = 'empty'` or materialized `'loaded'`) see
--      only their own `zakat_funds` (and legacy `custom_funds`) rows.
--   2. finance_posting_fund(...): returns a clear Bengali preset-empty message
--      when an empty-start tenant attempts to post without any active fund.
--   3. finance_active_fee_type(...): checks per-tenant `meta.fee_type_overrides`
--      first, then tenant-owned rows, then virtual 11 system templates ONLY for
--      grandfathered tenants.
--   4. finance_fee_config(...):
--      - A1: on the relational path, edits/deactivations/reactivations of the
--        11 built-in system templates (`ft_*`) persist atomically into the
--        caller's own `meta.fee_type_overrides[id]` without touching another
--        tenant's row in `public.fee_types`.
--      - A2: unified delete rule across both relational and metadata paths —
--        blocks system templates and bill-referenced fee types with the
--        existing Bengali messages, and removes unreferenced tenant-owned types
--        instead of silently converting deletes into archives.
--      - A5: rejects restricted (Zakat/Goraba) funds on BOARDING fee types.
--      - Preserves all existing validations (fund-name match, session lock,
--        foreign custom-type guard, FOLLOWUP133 structure totals).

BEGIN;

CREATE OR REPLACE FUNCTION public.finance_fund_catalog(p_tenant uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SET search_path='' AS $$
  WITH candidates(priority,f) AS (
    SELECT 1,to_jsonb(z) FROM public.zakat_funds z WHERE z.madrasa_id=p_tenant
    UNION ALL
    SELECT 2,f FROM public.madrasas m CROSS JOIN LATERAL
      jsonb_array_elements(CASE WHEN jsonb_typeof(public.finance_metadata(m)->'custom_funds')='array' THEN public.finance_metadata(m)->'custom_funds' ELSE '[]'::jsonb END) f
    WHERE m.id=p_tenant AND coalesce(nullif(btrim(f->>'madrasa_id'),''),p_tenant::text)=p_tenant::text
    UNION ALL
    SELECT 3,to_jsonb(d)||'{"is_default":true,"is_active":true}'::jsonb FROM (VALUES
      ('fund-general','GEN','General','সাধারণ ফান্ড (General Fund)'),
      ('fund-lillah','LIL','Lillah','লিল্লাহ বোর্ডিং ফান্ড (Lillah Fund)'),
      ('fund-zakat','ZKT','Zakat','যাকাত ফান্ড (Zakat Fund)'),
      ('fund-fitra','FTR','Fitra','ফিতরা ও সদকা ফান্ড (Fitra & Sadaqah)'),
      ('fund-dev','DEV','Development','মসজিদ ও উন্নয়ন ফান্ড (Development Fund)'),
      ('fund-orphan','ORP','Education','এতিম কল্যাণ ফান্ড (Orphan Welfare Fund)')
    ) d(id,code,category,name)
    WHERE EXISTS (
      SELECT 1 FROM public.madrasas m
      WHERE m.id=p_tenant
        AND coalesce(nullif(btrim(public.finance_metadata(m)->>'presets_state'),''),'legacy')='legacy'
    )
  ) SELECT DISTINCT ON (f->>'id') f FROM candidates WHERE coalesce(f->>'id','') NOT IN ('','__review__') AND coalesce(f->>'name','')<>'' ORDER BY f->>'id',priority
$$;

CREATE OR REPLACE FUNCTION public.finance_posting_fund(p_tenant uuid,p_id text,p_use text,p_category text,p_beneficiary text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE fund jsonb; meta jsonb;
BEGIN
  IF p_tenant IS NULL THEN RAISE EXCEPTION 'প্রতিষ্ঠান আবশ্যক।'; END IF;
  SELECT f INTO fund FROM public.finance_fund_catalog(p_tenant) f WHERE f->>'id'=p_id AND coalesce(f->>'is_active','true')='true';
  IF fund IS NULL THEN
    SELECT public.finance_metadata(m) INTO meta FROM public.madrasas m WHERE m.id=p_tenant;
    IF lower(btrim(coalesce(meta->>'presets_state','')))='empty' AND NOT EXISTS (
      SELECT 1 FROM public.finance_fund_catalog(p_tenant) f WHERE coalesce(f->>'is_active','true')='true'
    ) THEN
      RAISE EXCEPTION 'কোনো সক্রিয় ফান্ড নেই। আগে প্রিসেট লোড করুন বা কাস্টম তৈরি করুন।';
    END IF;
    RAISE EXCEPTION 'সক্রিয় ফান্ডের সঠিক আইডি নির্বাচন করুন।';
  END IF;
  IF p_use IS NULL OR p_use NOT IN ('deposit','expense','bazar','mahfil_deficit') THEN RAISE EXCEPTION 'অজানা লেনদেন'; END IF;
  IF public.finance_is_restricted(fund) AND p_use<>'deposit' AND NOT
    (p_use='expense' AND coalesce(p_category,'')='Food' AND length(btrim(coalesce(p_beneficiary,''))) BETWEEN 1 AND 300 AND p_beneficiary ~ '[^[:space:]]') THEN
    RAISE EXCEPTION 'যাকাত/গোরাবা থেকে শুধু যোগ্য উপকারভোগীর নামসহ খাবার খরচ অনুমোদিত। সাধারণ ব্যয় বা ঘাটতি স্থানান্তর নয়।';
  END IF;
  RETURN fund;
END $$;

CREATE OR REPLACE FUNCTION public.finance_active_fee_type(t uuid,m jsonb,rel boolean,k text) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT CASE
    WHEN jsonb_typeof(m->'fee_type_overrides')='object' AND (m->'fee_type_overrides') ? k THEN
      coalesce(((m->'fee_type_overrides'->k)->>'is_active')::boolean, true)
    WHEN NOT rel AND jsonb_typeof(m->'fee_types')='array' AND jsonb_array_length(m->'fee_types')>0 THEN
      CASE
        WHEN EXISTS(SELECT FROM jsonb_array_elements(m->'fee_types') f WHERE f->>'id'=k) THEN
          EXISTS(SELECT FROM jsonb_array_elements(m->'fee_types') f WHERE f->>'id'=k AND coalesce((f->>'is_active')::boolean,true))
        WHEN coalesce(nullif(btrim(m->>'presets_state'),''),'legacy')='legacy' THEN
          k=ANY(ARRAY['ft_admission','ft_monthly','ft_exam','ft_hostel','ft_books','ft_library','ft_idcard','ft_transport','ft_uniform','ft_certificate','ft_other'])
        ELSE false
      END
    WHEN EXISTS(SELECT FROM public.fee_types WHERE id=k AND madrasa_id=t) THEN
      EXISTS(SELECT FROM public.fee_types WHERE id=k AND madrasa_id=t AND is_active)
    WHEN coalesce(nullif(btrim(m->>'presets_state'),''),'legacy')='legacy' THEN
      k=ANY(ARRAY['ft_admission','ft_monthly','ft_exam','ft_hostel','ft_books','ft_library','ft_idcard','ft_transport','ft_uniform','ft_certificate','ft_other'])
    ELSE false
  END
$$;

CREATE OR REPLACE FUNCTION public.finance_fee_config(p_tenant uuid,p_key text,p_changes jsonb,p_base jsonb) RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  meta jsonb:=public.portal_locked_metadata(p_tenant);
  c jsonb; old jsonb; n jsonb; actual jsonb; item jsonb; cfg jsonb; pos bigint; rid text; rel boolean; term text;
  fund jsonb; ov jsonb; overrides jsonb; is_sys boolean; meta_dirty boolean:=false;
  sys_ids constant text[]:=ARRAY['ft_admission','ft_monthly','ft_exam','ft_hostel','ft_books','ft_library','ft_idcard','ft_transport','ft_uniform','ft_certificate','ft_other'];
BEGIN
  IF p_key IS NULL OR p_key NOT IN ('fee_types','fee_structures') OR jsonb_typeof(p_base) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid schedule'; END IF;
  rel:=public.finance_relational_book(p_tenant,meta,false);
  IF p_key='fee_structures' THEN
    -- The transaction already holds the tenant row (legacy registry and FK parent).
    PERFORM 1 FROM public.academic_sessions WHERE madrasa_id=p_tenant ORDER BY id FOR SHARE;
    FOR term IN SELECT DISTINCT x->>'session_id' FROM jsonb_array_elements(p_changes) c0,
      LATERAL (VALUES(c0->'before'),(c0->'after')) versions(x) WHERE nullif(x,'null') IS NOT NULL LOOP
      IF public.finance_billing_session(p_tenant,term,true) IS DISTINCT FROM term OR term IS NULL THEN
        RAISE EXCEPTION 'বিলের শিক্ষাবর্ষ বদলেছে।'; END IF;
    END LOOP;
  END IF;
  cfg:=coalesce(meta->p_key,p_base);
  FOR c IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
    rid:=c->>'id';old:=nullif(c->'before','null');n:=nullif(c->'after','null');
    IF nullif(rid,'') IS NULL OR (n IS NOT NULL AND (n->>'id' IS DISTINCT FROM rid OR coalesce(n->>'madrasa_id',p_tenant::text)<>p_tenant::text)) THEN RAISE EXCEPTION 'খাতের পরিচয় মেলেনি।'; END IF;
    IF n IS NOT NULL AND p_key='fee_types' THEN
      fund:=public.finance_posting_fund(p_tenant,n->>'fund_id','deposit','','');
      IF n->>'fund_name' IS DISTINCT FROM (fund->>'name') THEN RAISE EXCEPTION 'ফান্ড মেলেনি।'; END IF;
      IF n->>'category'='BOARDING' AND public.finance_is_restricted(fund) THEN
        RAISE EXCEPTION 'বোর্ডিং/খাবার ফি যাকাত বা গোরাবা ফান্ডে জমা দেওয়া যাবে না — শরীয়ত অনুযায়ী এগুলো সংরক্ষিত ফান্ড।';
      END IF;
    END IF;
    IF n IS NOT NULL AND (nullif(btrim(n->>'name'),'') IS NULL OR (p_key='fee_types' AND
      (coalesce((n->>'default_amount')::numeric,0)<0 OR round((n->>'default_amount')::numeric,2)<>(n->>'default_amount')::numeric))) THEN RAISE EXCEPTION 'ফি খাতের নাম ও অঙ্ক যাচাই করুন।'; END IF;
    IF n IS NOT NULL AND p_key='fee_structures' THEN
      IF (n->>'class_id'='ALL' OR EXISTS(SELECT FROM public.classes WHERE madrasa_id=p_tenant AND id::text=n->>'class_id')) IS NOT TRUE THEN RAISE EXCEPTION 'কাঠামোর শ্রেণি ও প্রতিষ্ঠান মেলেনি।'; END IF;
      IF jsonb_typeof(n->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(n->'items')=0 OR
        EXISTS(SELECT FROM jsonb_array_elements(n->'items') i WHERE (public.finance_active_fee_type(p_tenant,meta,rel,i->>'fee_type_id') AND i->>'frequency' IN ('MONTHLY','YEARLY','ONETIME','TERM') AND
          (i->>'amount')::numeric >= 0 AND (i->>'amount')::numeric=round((i->>'amount')::numeric,2)) IS NOT TRUE) OR
        EXISTS(SELECT FROM jsonb_array_elements(n->'items') i GROUP BY i->>'fee_type_id' HAVING count(*)>1) OR
        (SELECT coalesce(sum((i->>'amount')::numeric) FILTER(WHERE i->>'frequency'='MONTHLY'),0) FROM jsonb_array_elements(n->'items') i) IS DISTINCT FROM (n->>'total_monthly_amount')::numeric OR
        (SELECT coalesce(sum((i->>'amount')::numeric) FILTER(WHERE i->>'frequency'<>'MONTHLY'),0) FROM jsonb_array_elements(n->'items') i) IS DISTINCT FROM (n->>'total_onetime_amount')::numeric THEN RAISE EXCEPTION 'ফি খাত ও কাঠামোর অঙ্ক যাচাই করুন।'; END IF;
    END IF;
    IF NOT rel THEN
      SELECT value,ordinality-1 INTO actual,pos FROM jsonb_array_elements(cfg) WITH ORDINALITY WHERE value->>'id'=rid;
      IF actual IS DISTINCT FROM old AND NOT (
        p_key='fee_types' AND actual IS NULL AND rid=ANY(sys_ids) AND
        coalesce(nullif(btrim(meta->>'presets_state'),''),'legacy')='legacy'
      ) THEN RAISE EXCEPTION 'ফি কাঠামো বদলেছে। রিফ্রেশ করুন।'; END IF;
      IF n IS NULL AND p_key='fee_types' THEN
        is_sys:=(rid=ANY(sys_ids)) OR coalesce((actual->>'is_system')::boolean,false) OR coalesce((old->>'is_system')::boolean,false);
        IF is_sys THEN
          RAISE EXCEPTION 'সিস্টেমের নির্ধারিত ফি খাত মুছে ফেলা যাবে না। প্রয়োজন না হলে এটি নিষ্ক্রিয় (is_active বন্ধ) করে রাখুন।';
        END IF;
        IF EXISTS(SELECT FROM public.student_fees sf WHERE sf.madrasa_id=p_tenant AND sf.fee_type_id=rid) OR
           EXISTS(SELECT FROM jsonb_array_elements(coalesce(meta->'student_fees','[]')) sf WHERE sf->>'fee_type_id'=rid) THEN
          RAISE EXCEPTION 'এই ফি খাতে ইতিমধ্যে শিক্ষার্থীর বিল তৈরি করা আছে, তাই এটি মুছে ফেলা যাবে না। এর পরিবর্তে খাতটি নিষ্ক্রিয় (is_active বন্ধ) করে রাখুন।';
        END IF;
      END IF;
      cfg:=CASE WHEN n IS NULL THEN CASE WHEN pos IS NULL THEN cfg ELSE cfg-pos::int END WHEN pos IS NULL THEN cfg||jsonb_build_array(n) ELSE jsonb_set(cfg,ARRAY[pos::text],n) END;
    ELSIF p_key='fee_types' THEN
      IF rid=ANY(sys_ids) THEN
        IF n IS NULL THEN
          RAISE EXCEPTION 'সিস্টেমের নির্ধারিত ফি খাত মুছে ফেলা যাবে না। প্রয়োজন না হলে এটি নিষ্ক্রিয় (is_active বন্ধ) করে রাখুন।';
        END IF;
        overrides:=CASE WHEN jsonb_typeof(meta->'fee_type_overrides')='object' THEN meta->'fee_type_overrides' ELSE '{}'::jsonb END;
        actual:=overrides->rid;
        IF actual IS NOT NULL AND old IS NOT NULL AND nullif(old->>'updated_at','') IS NOT NULL AND
           (old->>'updated_at')::timestamptz IS DISTINCT FROM (actual->>'updated_at')::timestamptz THEN
          RAISE EXCEPTION 'ফি খাত বদলেছে।';
        END IF;
        ov:=n||jsonb_build_object(
          'id',rid,
          'madrasa_id',p_tenant::text,
          'is_system',true,
          'is_active',coalesce((n->>'is_active')::boolean,true),
          'updated_at',now()
        );
        meta:=jsonb_set(meta,'{fee_type_overrides}',jsonb_set(overrides,ARRAY[rid],ov,true),true);
        meta_dirty:=true;
        -- Ensure FK parent row exists in public.fee_types without touching another tenant's row.
        INSERT INTO public.fee_types(id,madrasa_id,name,code,category,frequency,default_amount,is_active,is_system,fund_id,fund_name)
          VALUES(rid,p_tenant,n->>'name',coalesce(nullif(n->>'code',''),rid),coalesce(nullif(n->>'category',''),'OTHER'),coalesce(nullif(n->>'frequency',''),'MONTHLY'),(n->>'default_amount')::numeric,true,true,n->>'fund_id',n->>'fund_name')
        ON CONFLICT(id) DO NOTHING;
      ELSE
        SELECT to_jsonb(ft) INTO actual FROM public.fee_types ft WHERE id=rid AND madrasa_id=p_tenant FOR UPDATE;
        IF (actual IS NULL AND old IS NOT NULL AND old->>'is_system' IS DISTINCT FROM 'true') OR
          (actual IS NOT NULL AND (old IS NULL OR (old->>'updated_at')::timestamptz IS DISTINCT FROM (actual->>'updated_at')::timestamptz)) THEN RAISE EXCEPTION 'ফি খাত বদলেছে।'; END IF;
        IF n IS NULL THEN
          is_sys:=coalesce((actual->>'is_system')::boolean,false) OR coalesce((old->>'is_system')::boolean,false);
          IF is_sys THEN
            RAISE EXCEPTION 'সিস্টেমের নির্ধারিত ফি খাত মুছে ফেলা যাবে না। প্রয়োজন না হলে এটি নিষ্ক্রিয় (is_active বন্ধ) করে রাখুন।';
          END IF;
          IF EXISTS(SELECT FROM public.student_fees sf WHERE sf.madrasa_id=p_tenant AND sf.fee_type_id=rid) OR
             EXISTS(SELECT FROM jsonb_array_elements(coalesce(meta->'student_fees','[]')) sf WHERE sf->>'fee_type_id'=rid) THEN
            RAISE EXCEPTION 'এই ফি খাতে ইতিমধ্যে শিক্ষার্থীর বিল তৈরি করা আছে, তাই এটি মুছে ফেলা যাবে না। এর পরিবর্তে খাতটি নিষ্ক্রিয় (is_active বন্ধ) করে রাখুন।';
          END IF;
          DELETE FROM public.fee_types WHERE madrasa_id=p_tenant AND id=rid AND is_system=false;
        ELSE
          INSERT INTO public.fee_types(id,madrasa_id,name,code,category,frequency,default_amount,is_active,is_system,fund_id,fund_name)
            VALUES(rid,p_tenant,n->>'name',n->>'code',n->>'category',n->>'frequency',(n->>'default_amount')::numeric,coalesce((n->>'is_active')::boolean,true),coalesce((n->>'is_system')::boolean,false),n->>'fund_id',n->>'fund_name')
          ON CONFLICT(id) DO UPDATE SET name=excluded.name,code=excluded.code,category=excluded.category,frequency=excluded.frequency,default_amount=excluded.default_amount,is_active=excluded.is_active,fund_id=excluded.fund_id,fund_name=excluded.fund_name,updated_at=now() WHERE public.fee_types.madrasa_id=p_tenant;
          IF NOT FOUND THEN RAISE EXCEPTION 'অন্য প্রতিষ্ঠানের খাত। নতুন খাত তৈরি করুন।'; END IF;
        END IF;
      END IF;
    ELSE
      SELECT to_jsonb(fs) INTO actual FROM public.fee_structures fs WHERE madrasa_id=p_tenant AND id=rid FOR UPDATE;
      IF (old IS NULL)<>(actual IS NULL) OR (actual->>'updated_at')::timestamptz IS DISTINCT FROM (old->>'updated_at')::timestamptz THEN RAISE EXCEPTION 'ফি কাঠামো বদলেছে।'; END IF;
      IF n IS NULL THEN DELETE FROM public.fee_structures WHERE madrasa_id=p_tenant AND id=rid;
      ELSE
        INSERT INTO public.fee_structures(id,madrasa_id,session_id,class_id,class_name,student_category,name,total_monthly_amount,total_onetime_amount)
          VALUES(rid,p_tenant,n->>'session_id',n->>'class_id',n->>'class_name',n->>'student_category',n->>'name',(n->>'total_monthly_amount')::numeric,(n->>'total_onetime_amount')::numeric)
        ON CONFLICT(id) DO UPDATE SET session_id=excluded.session_id,class_id=excluded.class_id,class_name=excluded.class_name,student_category=excluded.student_category,name=excluded.name,total_monthly_amount=excluded.total_monthly_amount,total_onetime_amount=excluded.total_onetime_amount,updated_at=now() WHERE public.fee_structures.madrasa_id=p_tenant;
        IF NOT FOUND THEN RAISE EXCEPTION 'অন্য প্রতিষ্ঠানের কাঠামো।'; END IF;
        DELETE FROM public.fee_structure_items WHERE structure_id=rid;
        FOR item IN SELECT value FROM jsonb_array_elements(n->'items') LOOP
          IF item->>'fee_type_id'=ANY(sys_ids) THEN
            INSERT INTO public.fee_types(id,madrasa_id,name,code,category,frequency,default_amount,is_active,is_system)
              VALUES(item->>'fee_type_id',p_tenant,coalesce(nullif(item->>'fee_type_name',''),item->>'fee_type_id'),upper(replace(item->>'fee_type_id','ft_','')),'OTHER',coalesce(nullif(item->>'frequency',''),'MONTHLY'),coalesce((item->>'amount')::numeric,0),true,true)
            ON CONFLICT(id) DO NOTHING;
          ELSIF NOT EXISTS(SELECT FROM public.fee_types WHERE id=item->>'fee_type_id' AND is_active AND madrasa_id=p_tenant) THEN
            RAISE EXCEPTION 'ফি খাত যাচাই করুন।';
          END IF;
          INSERT INTO public.fee_structure_items(structure_id,fee_type_id,fee_type_name,amount,frequency) VALUES(rid,item->>'fee_type_id',item->>'fee_type_name',(item->>'amount')::numeric,item->>'frequency');
        END LOOP;
      END IF;
    END IF;
  END LOOP;
  IF NOT rel THEN
    UPDATE public.madrasas SET registration_no=jsonb_set(meta,ARRAY[p_key],cfg)::text,finance_source_revision=finance_source_revision+1 WHERE id=p_tenant;
  ELSIF meta_dirty THEN
    UPDATE public.madrasas SET registration_no=meta::text,finance_source_revision=finance_source_revision+1 WHERE id=p_tenant;
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.finance_fund_catalog(uuid),public.finance_posting_fund(uuid,text,text,text,text),public.finance_active_fee_type(uuid,jsonb,boolean,text),public.finance_fee_config(uuid,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finance_fund_catalog(uuid),public.finance_posting_fund(uuid,text,text,text,text),public.finance_active_fee_type(uuid,jsonb,boolean,text),public.finance_fee_config(uuid,text,jsonb,jsonb) TO service_role;

COMMIT;
