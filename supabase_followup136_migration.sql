-- FOLLOWUP136: Delete any fee type (including system templates & bill/structure-referenced types)
-- + atomic structure cleanup with recomputed totals.
--
-- Apply AFTER supabase_finance_integrity_migration.sql and
-- supabase_followup135_fee_presets_and_overrides_migration.sql.
-- Safe to run on live databases: zero schema/PK/FK alterations, zero alteration
-- or deletion of existing student_fees / fee_payments.
--
-- Summary of changes:
--   1. finance_active_fee_type(uuid, jsonb, boolean, text):
--      - Treats any fee type tombstoned in `meta.fee_type_overrides[k]`
--        (`is_deleted = true`) as inactive/absent for that tenant only.
--   2. finance_fee_config(uuid, text, jsonb, jsonb):
--      - Allows deleting ANY fee type belonging to the tenant's list:
--        * Virtual system templates (`ft_*`): records a per-tenant tombstone
--          in `meta.fee_type_overrides[rid]` (`is_deleted: true, is_active: false`)
--          without deleting or deactivating the shared `public.fee_types` FK-parent row.
--          Other tenants and historical bills/receipts remain unaffected.
--        * Tenant-owned custom/preset rows without `student_fees` references:
--          physically deletes the row from `public.fee_types` (or `meta->'fee_types'`).
--        * Tenant-owned custom/preset rows referenced by `student_fees`:
--          marks `public.fee_types.is_active = false` to preserve the
--          `student_fees.fee_type_id REFERENCES fee_types(id) ON DELETE RESTRICT` FK
--          and records a per-tenant tombstone in `meta.fee_type_overrides[rid]`
--          (`is_deleted: true`) so the type disappears from the tenant's list while
--          past student bills/receipts remain unaltered.
--      - Atomically removes the deleted fee type's items from every fee structure
--        of the tenant, recomputes `total_monthly_amount` (MONTHLY sum) and
--        `total_onetime_amount` (all non-MONTHLY sum — FOLLOWUP133 contract),
--        and deletes any structure left with zero items.
--      - Preserves tenant isolation, foreign custom-ID guard ('অন্য প্রতিষ্ঠানের খাত'),
--        fund-name validation, A5 BOARDING restricted-fund guard, session lock,
--        and FOLLOWUP133 structure totals contract.

BEGIN;

CREATE OR REPLACE FUNCTION public.finance_active_fee_type(t uuid,m jsonb,rel boolean,k text) RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT CASE
    WHEN jsonb_typeof(m->'fee_type_overrides')='object' AND (m->'fee_type_overrides') ? k THEN
      CASE
        WHEN coalesce(((m->'fee_type_overrides'->k)->>'is_deleted')::boolean, false) THEN false
        ELSE coalesce(((m->'fee_type_overrides'->k)->>'is_active')::boolean, true)
      END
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
  fund jsonb; ov jsonb; overrides jsonb; meta_dirty boolean:=false;
  cleaned_structs jsonb; s jsonb; rem_items jsonb; m_sum numeric; o_sum numeric;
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
        -- Remove from metadata fee_types list
        cfg:=CASE WHEN pos IS NULL THEN cfg ELSE cfg-pos::int END;
        -- Tombstone virtual system templates (or any deleted fee type) in per-tenant overrides so legacy fallback cannot resurrect it
        IF rid=ANY(sys_ids) THEN
          overrides:=CASE WHEN jsonb_typeof(meta->'fee_type_overrides')='object' THEN meta->'fee_type_overrides' ELSE '{}'::jsonb END;
          ov:=jsonb_build_object(
            'id',rid,
            'madrasa_id',p_tenant::text,
            'is_system',true,
            'is_active',false,
            'is_deleted',true,
            'deleted_at',now(),
            'updated_at',now()
          );
          meta:=jsonb_set(meta,'{fee_type_overrides}',jsonb_set(overrides,ARRAY[rid],ov,true),true);
        ELSIF jsonb_typeof(meta->'fee_type_overrides')='object' AND (meta->'fee_type_overrides') ? rid THEN
          meta:=jsonb_set(meta,'{fee_type_overrides}',(meta->'fee_type_overrides')-rid,true);
        END IF;
        -- Remove deleted fee type from every metadata fee_structure and recompute totals; drop structures left with 0 items
        IF jsonb_typeof(meta->'fee_structures')='array' THEN
          cleaned_structs:='[]'::jsonb;
          FOR s IN SELECT value FROM jsonb_array_elements(meta->'fee_structures') LOOP
            IF jsonb_typeof(s->'items')='array' AND EXISTS(SELECT FROM jsonb_array_elements(s->'items') i WHERE i->>'fee_type_id'=rid) THEN
              SELECT coalesce(jsonb_agg(i),'[]'::jsonb) INTO rem_items FROM jsonb_array_elements(s->'items') i WHERE i->>'fee_type_id'<>rid;
              IF jsonb_array_length(rem_items)>0 THEN
                SELECT coalesce(sum((i->>'amount')::numeric) FILTER(WHERE i->>'frequency'='MONTHLY'),0),
                       coalesce(sum((i->>'amount')::numeric) FILTER(WHERE i->>'frequency'<>'MONTHLY'),0)
                  INTO m_sum,o_sum
                  FROM jsonb_array_elements(rem_items) i;
                cleaned_structs:=cleaned_structs||jsonb_build_array(
                  s||jsonb_build_object('items',rem_items,'total_monthly_amount',m_sum,'total_onetime_amount',o_sum,'updated_at',now())
                );
              END IF;
            ELSE
              cleaned_structs:=cleaned_structs||jsonb_build_array(s);
            END IF;
          END LOOP;
          meta:=jsonb_set(meta,'{fee_structures}',cleaned_structs,true);
        END IF;
      ELSE
        cfg:=CASE WHEN n IS NULL THEN CASE WHEN pos IS NULL THEN cfg ELSE cfg-pos::int END WHEN pos IS NULL THEN cfg||jsonb_build_array(n) ELSE jsonb_set(cfg,ARRAY[pos::text],n) END;
      END IF;
    ELSIF p_key='fee_types' THEN
      IF rid=ANY(sys_ids) THEN
        overrides:=CASE WHEN jsonb_typeof(meta->'fee_type_overrides')='object' THEN meta->'fee_type_overrides' ELSE '{}'::jsonb END;
        actual:=overrides->rid;
        IF n IS NULL THEN
          -- Per-tenant tombstone in meta.fee_type_overrides; shared FK parent in public.fee_types stays untouched for other tenants & historical bills
          ov:=jsonb_build_object(
            'id',rid,
            'madrasa_id',p_tenant::text,
            'is_system',true,
            'is_active',false,
            'is_deleted',true,
            'deleted_at',now(),
            'updated_at',now()
          );
          meta:=jsonb_set(meta,'{fee_type_overrides}',jsonb_set(overrides,ARRAY[rid],ov,true),true);
          meta_dirty:=true;
          -- Remove from tenant's relational structures and recompute totals; drop structures left with 0 items
          DELETE FROM public.fee_structure_items fsi
            USING public.fee_structures fs
            WHERE fsi.structure_id=fs.id AND fs.madrasa_id=p_tenant AND fsi.fee_type_id=rid;
          DELETE FROM public.fee_structures fs
            WHERE fs.madrasa_id=p_tenant
              AND NOT EXISTS(SELECT 1 FROM public.fee_structure_items fsi WHERE fsi.structure_id=fs.id);
          UPDATE public.fee_structures fs
            SET total_monthly_amount=coalesce((SELECT sum(amount) FROM public.fee_structure_items fsi WHERE fsi.structure_id=fs.id AND fsi.frequency='MONTHLY'),0),
                total_onetime_amount=coalesce((SELECT sum(amount) FROM public.fee_structure_items fsi WHERE fsi.structure_id=fs.id AND fsi.frequency<>'MONTHLY'),0),
                updated_at=now()
            WHERE fs.madrasa_id=p_tenant;
        ELSE
          IF actual IS NOT NULL AND old IS NOT NULL AND nullif(old->>'updated_at','') IS NOT NULL AND
             (old->>'updated_at')::timestamptz IS DISTINCT FROM (actual->>'updated_at')::timestamptz THEN
            RAISE EXCEPTION 'ফি খাত বদলেছে।';
          END IF;
          ov:=n||jsonb_build_object(
            'id',rid,
            'madrasa_id',p_tenant::text,
            'is_system',true,
            'is_active',coalesce((n->>'is_active')::boolean,true),
            'is_deleted',false,
            'updated_at',now()
          );
          meta:=jsonb_set(meta,'{fee_type_overrides}',jsonb_set(overrides,ARRAY[rid],ov,true),true);
          meta_dirty:=true;
          -- Ensure FK parent row exists in public.fee_types without touching another tenant's row.
          INSERT INTO public.fee_types(id,madrasa_id,name,code,category,frequency,default_amount,is_active,is_system,fund_id,fund_name)
            VALUES(rid,p_tenant,n->>'name',coalesce(nullif(n->>'code',''),rid),coalesce(nullif(n->>'category',''),'OTHER'),coalesce(nullif(n->>'frequency',''),'MONTHLY'),(n->>'default_amount')::numeric,true,true,n->>'fund_id',n->>'fund_name')
          ON CONFLICT(id) DO NOTHING;
        END IF;
      ELSE
        SELECT to_jsonb(ft) INTO actual FROM public.fee_types ft WHERE id=rid AND madrasa_id=p_tenant FOR UPDATE;
        IF actual IS NULL AND EXISTS(SELECT FROM public.fee_types WHERE id=rid AND madrasa_id<>p_tenant) THEN
          RAISE EXCEPTION 'অন্য প্রতিষ্ঠানের খাত। নতুন খাত তৈরি করুন।';
        END IF;
        IF (actual IS NULL AND old IS NOT NULL AND old->>'is_system' IS DISTINCT FROM 'true') OR
          (actual IS NOT NULL AND (old IS NULL OR (nullif(old->>'updated_at','') IS NOT NULL AND (old->>'updated_at')::timestamptz IS DISTINCT FROM (actual->>'updated_at')::timestamptz))) THEN
          RAISE EXCEPTION 'ফি খাত বদলেছে।';
        END IF;
        IF n IS NULL THEN
          -- Remove from tenant's relational structures first, drop 0-item structures, recompute totals
          DELETE FROM public.fee_structure_items fsi
            USING public.fee_structures fs
            WHERE fsi.structure_id=fs.id AND fs.madrasa_id=p_tenant AND fsi.fee_type_id=rid;
          DELETE FROM public.fee_structures fs
            WHERE fs.madrasa_id=p_tenant
              AND NOT EXISTS(SELECT 1 FROM public.fee_structure_items fsi WHERE fsi.structure_id=fs.id);
          UPDATE public.fee_structures fs
            SET total_monthly_amount=coalesce((SELECT sum(amount) FROM public.fee_structure_items fsi WHERE fsi.structure_id=fs.id AND fsi.frequency='MONTHLY'),0),
                total_onetime_amount=coalesce((SELECT sum(amount) FROM public.fee_structure_items fsi WHERE fsi.structure_id=fs.id AND fsi.frequency<>'MONTHLY'),0),
                updated_at=now()
            WHERE fs.madrasa_id=p_tenant;
          -- If referenced by student_fees (ON DELETE RESTRICT FK), keep archived FK-parent row & tombstone per tenant;
          -- otherwise physically delete the tenant-owned row.
          IF EXISTS(SELECT FROM public.student_fees sf WHERE sf.madrasa_id=p_tenant AND sf.fee_type_id=rid) THEN
            UPDATE public.fee_types SET is_active=false,updated_at=now() WHERE madrasa_id=p_tenant AND id=rid;
            overrides:=CASE WHEN jsonb_typeof(meta->'fee_type_overrides')='object' THEN meta->'fee_type_overrides' ELSE '{}'::jsonb END;
            ov:=jsonb_build_object(
              'id',rid,
              'madrasa_id',p_tenant::text,
              'is_system',false,
              'is_active',false,
              'is_deleted',true,
              'deleted_at',now(),
              'updated_at',now()
            );
            meta:=jsonb_set(meta,'{fee_type_overrides}',jsonb_set(overrides,ARRAY[rid],ov,true),true);
            meta_dirty:=true;
          ELSE
            DELETE FROM public.fee_types WHERE madrasa_id=p_tenant AND id=rid AND is_system=false;
            IF jsonb_typeof(meta->'fee_type_overrides')='object' AND (meta->'fee_type_overrides') ? rid THEN
              meta:=jsonb_set(meta,'{fee_type_overrides}',(meta->'fee_type_overrides')-rid,true);
              meta_dirty:=true;
            END IF;
          END IF;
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

REVOKE ALL ON FUNCTION public.finance_active_fee_type(uuid,jsonb,boolean,text),public.finance_fee_config(uuid,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finance_active_fee_type(uuid,jsonb,boolean,text),public.finance_fee_config(uuid,text,jsonb,jsonb) TO service_role;

COMMIT;
