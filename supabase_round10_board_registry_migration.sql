-- Round 10: Allow Befaq board_exam object writes through round7_patch_registry
-- and protect board_exam from stale full-document overwrites in round7_guard_registry.
-- Editor-safe (Supabase SQL Editor): uses local set_config inside the function body
-- (bf348cc convention — no SET qawmi.registry_write='on' function header clause).
-- Idempotent: safe to run once or re-run in the Supabase SQL editor.
BEGIN;

-- Compare only the keys the operator actually read, under a fresh tenant lock.
-- Legacy keys ('biometric_devices', 'biometric_mappings', 'system_audit_logs_fallback')
-- must remain JSON arrays; 'board_exam' must be a JSON object.
CREATE OR REPLACE FUNCTION public.round7_patch_registry(t uuid, expected jsonb, patch jsonb)
RETURNS boolean LANGUAGE plpgsql SET search_path='' AS $$
DECLARE m jsonb:=public.portal_locked_metadata(t); k text;
BEGIN
  PERFORM set_config('qawmi.registry_write', 'on', true);
  FOR k IN SELECT jsonb_object_keys(patch) LOOP
    IF (k IN ('biometric_devices','biometric_mappings','system_audit_logs_fallback') AND jsonb_typeof(patch->k)='array')
       OR (k = 'board_exam' AND jsonb_typeof(patch->k)='object') THEN
      -- allowed key and JSON type
    ELSE
      RAISE EXCEPTION 'Invalid registry patch';
    END IF;
    IF (m->k) IS DISTINCT FROM (expected->k) THEN RETURN false; END IF;
  END LOOP;
  UPDATE public.madrasas SET registration_no=(m||patch)::text WHERE id=t;
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.round7_patch_registry(uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.round7_patch_registry(uuid,jsonb,jsonb) TO service_role;

-- Other legacy modules still publish entire metadata documents. Refuse a
-- stale snapshot that would resurrect a deleted device, erase a mapping,
-- undo the audit, or clobber board_exam data. An independent edit with
-- unchanged keys still works.
CREATE OR REPLACE FUNCTION public.round7_guard_registry() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE prev jsonb; proposed jsonb; k text;
BEGIN
  IF current_setting('qawmi.registry_write',true)='on' THEN RETURN NEW; END IF;
  prev:=public.finance_metadata(OLD); proposed:=public.finance_metadata(NEW);
  FOREACH k IN ARRAY ARRAY['biometric_devices','biometric_mappings','biometric_logs','system_audit_logs_fallback','board_exam'] LOOP
    IF prev->k IS DISTINCT FROM proposed->k THEN RAISE EXCEPTION 'Registry changed; reload before saving'; END IF;
  END LOOP;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.round7_guard_registry() FROM PUBLIC,anon,authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;
