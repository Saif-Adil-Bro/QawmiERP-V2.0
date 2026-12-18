-- FOLLOWUP154b Portal Hardening Migration
-- Additive, idempotent, and fail-soft migration:
-- 1. Ensures public.class_subjects has madrasa_id backfilled from public.classes + index
-- 2. Removes madrasa_id IS NULL tenant-fallback from public.round7_set_subject_teacher
-- 3. Expires orphaned PENDING online payment intents older than 24h in public.write_portal_fee_intent
-- Does not alter existing baseline migrations or production data destructively.

BEGIN;

-- 1. Additive & idempotent tenant column + backfill on public.class_subjects
DO $$
BEGIN
  IF to_regclass('public.class_subjects') IS NOT NULL THEN
    ALTER TABLE public.class_subjects
      ADD COLUMN IF NOT EXISTS madrasa_id uuid;

    IF to_regclass('public.classes') IS NOT NULL THEN
      UPDATE public.class_subjects cs
      SET madrasa_id = c.madrasa_id
      FROM public.classes c
      WHERE cs.class_id = c.id
        AND cs.madrasa_id IS NULL
        AND c.madrasa_id IS NOT NULL;
    END IF;

    CREATE INDEX IF NOT EXISTS idx_class_subjects_madrasa_id
      ON public.class_subjects (madrasa_id);
  END IF;
EXCEPTION
  WHEN others THEN
    RAISE NOTICE 'FOLLOWUP154b class_subjects madrasa_id step skipped: %', SQLERRM;
END $$;

-- 2. Strictly tenant-scoped subject-teacher assignment RPC (no madrasa_id IS NULL fallback)
CREATE OR REPLACE FUNCTION public.round7_set_subject_teacher(t uuid, c uuid, s uuid, replacement uuid)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE ids uuid[];
BEGIN
  PERFORM 1 FROM public.classes WHERE id=c AND madrasa_id=t FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS(
    SELECT 1 FROM public.class_subjects x
    WHERE x.class_id=c AND x.subject_id=s AND x.madrasa_id=t
  ) THEN
    RAISE EXCEPTION 'জামাতের বিষয় বরাদ্দ পাওয়া যায়নি।';
  END IF;
  IF replacement IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM public.teachers WHERE id=replacement AND madrasa_id=t
  ) THEN
    RAISE EXCEPTION 'শিক্ষক এই প্রতিষ্ঠানের নন।';
  END IF;
  SELECT array_agg(a.id) INTO ids
  FROM public.teacher_subjects a
  JOIN public.teachers p ON p.id=a.teacher_id
  WHERE p.madrasa_id=t AND a.madrasa_id=t AND a.class_id=c AND a.subject_id=s;
  IF cardinality(ids)>1 THEN
    RAISE EXCEPTION 'একাধিক শিক্ষক বরাদ্দ আছে। তালিকায় যাচাই করুন।';
  END IF;
  IF replacement IS NULL THEN
    DELETE FROM public.teacher_subjects WHERE id=ids[1] AND madrasa_id=t;
  ELSIF ids IS NULL THEN
    INSERT INTO public.teacher_subjects(madrasa_id,class_id,subject_id,teacher_id)
    VALUES(t,c,s,replacement);
  ELSE
    UPDATE public.teacher_subjects SET teacher_id=replacement WHERE id=ids[1] AND madrasa_id=t;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.round7_set_subject_teacher(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.round7_set_subject_teacher(uuid,uuid,uuid,uuid) TO service_role;

-- 3. Expire orphaned >24h PENDING online fee intents atomically before writing new intents
CREATE OR REPLACE FUNCTION public.write_portal_fee_intent(p_tenant uuid,p_txn jsonb,p_cancel boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  meta jsonb:=public.portal_locked_metadata(p_tenant);
  txns jsonb:=coalesce(meta->'online_transactions','[]');
  old jsonb;
  pos bigint;
  allocation jsonb;
  ref text:=p_txn->>'transaction_id';
  now_ts timestamptz:=now();
BEGIN
  IF coalesce(ref,'')='' OR (p_txn->>'madrasa_id')::uuid IS DISTINCT FROM p_tenant THEN
    RAISE EXCEPTION 'Invalid intent';
  END IF;

  -- Sweep orphaned PENDING intents older than 24h to EXPIRED without touching settled rows
  IF jsonb_typeof(txns)='array' AND jsonb_array_length(txns) > 0 THEN
    SELECT coalesce(jsonb_agg(
      CASE
        WHEN elem->>'status'='PENDING' AND (
          (coalesce(elem->>'expires_at','') <> '' AND (elem->>'expires_at')::timestamptz <= now_ts)
          OR (coalesce(elem->>'expires_at','') = '' AND coalesce(elem->>'created_at','') <> '' AND ((elem->>'created_at')::timestamptz + interval '24 hours') <= now_ts)
        )
        THEN elem || jsonb_build_object('status','EXPIRED','expired_at',now_ts::text)
        ELSE elem
      END
      ORDER BY ordinality
    ), '[]'::jsonb)
    INTO txns
    FROM jsonb_array_elements(txns) WITH ORDINALITY AS t(elem, ordinality);
  END IF;

  IF p_cancel THEN
    SELECT value,ordinality-1 INTO STRICT old,pos FROM jsonb_array_elements(txns) WITH ORDINALITY WHERE value->>'transaction_id'=ref;
    IF old->>'status' IS DISTINCT FROM 'PENDING' THEN
      RAISE EXCEPTION 'Transaction is no longer pending';
    END IF;
    txns:=jsonb_set(txns,ARRAY[pos::text],old || jsonb_build_object('status','FAILED','notes',p_txn->>'notes'));
  ELSE
    IF p_txn->>'status' IS DISTINCT FROM 'PENDING' OR EXISTS(SELECT 1 FROM jsonb_array_elements(txns) t WHERE t->>'transaction_id'=ref) THEN
      RAISE EXCEPTION 'Invalid or duplicate intent';
    END IF;
    IF p_txn->>'provider'='SSLCOMMERZ' AND coalesce(p_txn->>'sslcommerz_scope','') !~ '^(SANDBOX|LIVE):[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'Missing checkout merchant binding';
    END IF;
    IF jsonb_array_length(p_txn->'allocations') IS NULL OR jsonb_array_length(p_txn->'allocations')=0 THEN
      RAISE EXCEPTION 'Select a posted bill';
    END IF;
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
      ) THEN
        RAISE EXCEPTION 'Bill unavailable; refresh or reconcile legacy bills before payment';
      END IF;
    END LOOP;
    IF p_txn->>'provider'='SSLCOMMERZ' THEN
      IF (p_txn->>'total_payable')::numeric IS DISTINCT FROM (p_txn->>'amount')::numeric+coalesce((p_txn->>'convenience_fee')::numeric,0)
        OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_txn->'allocations') a GROUP BY a->>'student_fee_id' HAVING count(*)<>1)
        OR (SELECT sum((a->>'allocated_amount')::numeric) FROM jsonb_array_elements(p_txn->'allocations') a) IS DISTINCT FROM (p_txn->>'amount')::numeric
      THEN
        RAISE EXCEPTION 'Invalid checkout totals';
      END IF;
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

NOTIFY pgrst,'reload schema';
COMMIT;
