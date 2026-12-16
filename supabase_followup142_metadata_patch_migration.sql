-- Standalone, idempotent FOLLOWUP142 SQL migration for Supabase SQL Editor.
-- Adds `public.patch_madrasa_metadata(p_tenant, p_patch, p_delete_keys)` so small
-- metadata saves merge ONLY the changed top-level keys server-side under a single-tenant
-- FOR UPDATE row lock instead of uploading the entire metadata JSON blob from the app.
--
-- Safety & invariants preserved:
--   - Does NOT touch or replace any existing DB function or trigger.
--   - Tenant isolation: single-row `WHERE m.id = p_tenant FOR UPDATE`, service_role only.
--   - Freshness (FOLLOWUP84): updating `registration_no` / `metadata` fires the existing
--     `madrasas_bump_meta_revision` trigger so `meta_revision` increments monotonically.
--   - `finance_source_revision` & `round7_guard_registry` protocols: does NOT bump
--     `finance_source_revision` and does NOT set `qawmi.registry_write`, so all existing
--     finance, payroll, and registry BEFORE UPDATE guard triggers enforce unchanged rules.
--   - F137 merge-preserve semantics: absent keys survive untouched; only explicit
--     `p_delete_keys` are removed (pruned from both `registration_no` and `metadata`).
--   - 42501-safe: uses `SET search_path = ''` only; zero destructive DDL/DML.
BEGIN;

CREATE OR REPLACE FUNCTION public.patch_madrasa_metadata(
  p_tenant uuid,
  p_patch jsonb DEFAULT '{}'::jsonb,
  p_delete_keys text[] DEFAULT '{}'::text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  raw_reg text;
  dedicated_meta jsonb;
  pruned_dedicated jsonb;
  merged jsonb;
  prev_rev bigint;
  next_rev bigint;
  has_patch boolean;
  has_deletes boolean;
BEGIN
  IF p_tenant IS NULL THEN
    RAISE EXCEPTION 'প্রতিষ্ঠান আবশ্যক।';
  END IF;

  IF p_patch IS NULL THEN
    p_patch := '{}'::jsonb;
  END IF;

  IF jsonb_typeof(p_patch) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid metadata patch object';
  END IF;

  has_patch := (p_patch <> '{}'::jsonb);
  has_deletes := (p_delete_keys IS NOT NULL AND coalesce(array_length(p_delete_keys, 1), 0) > 0);

  -- Lock only this tenant row so concurrent small saves serialize cleanly
  -- and never overwrite each other's unrelated keys.
  SELECT
    m.registration_no,
    COALESCE(NULLIF(to_jsonb(m)->'metadata', 'null'::jsonb), '{}'::jsonb),
    CASE
      WHEN to_jsonb(m) ? 'meta_revision' AND (to_jsonb(m)->>'meta_revision') ~ '^\d+$'
        THEN (to_jsonb(m)->>'meta_revision')::bigint
      ELSE NULL
    END
  INTO STRICT raw_reg, dedicated_meta, prev_rev
  FROM public.madrasas m
  WHERE m.id = p_tenant
  FOR UPDATE;

  IF NOT has_patch AND NOT has_deletes THEN
    RETURN jsonb_build_object(
      'ok', true,
      'noop', true,
      'prev_revision', prev_rev,
      'next_revision', prev_rev
    );
  END IF;

  -- Exact same effective merge precedence as `public.finance_metadata(m)` and
  -- `lib/madrasa-store.ts` (`dedicated metadata || registration_no::jsonb`),
  -- preserving a plain non-JSON registration number under `reg_no`.
  IF left(ltrim(coalesce(raw_reg, '')), 1) = '{' THEN
    merged := dedicated_meta || raw_reg::jsonb;
  ELSIF coalesce(raw_reg, '') <> '' THEN
    merged := dedicated_meta || jsonb_build_object('reg_no', raw_reg);
  ELSE
    merged := dedicated_meta;
  END IF;

  IF has_patch THEN
    merged := merged || p_patch;
  END IF;

  IF has_deletes THEN
    merged := merged - p_delete_keys;
    pruned_dedicated := dedicated_meta - p_delete_keys;
    IF pruned_dedicated IS DISTINCT FROM dedicated_meta THEN
      UPDATE public.madrasas
         SET registration_no = merged::text,
             metadata = pruned_dedicated
       WHERE id = p_tenant;
    ELSE
      UPDATE public.madrasas
         SET registration_no = merged::text
       WHERE id = p_tenant;
    END IF;
  ELSE
    UPDATE public.madrasas
       SET registration_no = merged::text
     WHERE id = p_tenant;
  END IF;

  SELECT
    CASE
      WHEN to_jsonb(m) ? 'meta_revision' AND (to_jsonb(m)->>'meta_revision') ~ '^\d+$'
        THEN (to_jsonb(m)->>'meta_revision')::bigint
      ELSE NULL
    END
  INTO next_rev
  FROM public.madrasas m
  WHERE m.id = p_tenant;

  RETURN jsonb_build_object(
    'ok', true,
    'noop', false,
    'prev_revision', prev_rev,
    'next_revision', next_rev
  );
END $$;

REVOKE ALL ON FUNCTION public.patch_madrasa_metadata(uuid, jsonb, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.patch_madrasa_metadata(uuid, jsonb, text[]) TO service_role;

COMMIT;
