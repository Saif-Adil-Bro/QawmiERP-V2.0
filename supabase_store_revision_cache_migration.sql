-- Standalone, idempotent FOLLOWUP84 SQL migration for Supabase SQL Editor.
-- Adds monotonic revision columns (`meta_revision`, `security_revision`) on
-- `public.madrasas` plus BEFORE UPDATE triggers that increment them for ANY
-- writer (application code, RPCs, or manual SQL in the Supabase SQL Editor).
-- Uses SET search_path = '' ONLY on function headers (42501 safe — never sets
-- custom session GUCs) and contains zero destructive DDL or DML.
BEGIN;

ALTER TABLE public.madrasas
  ADD COLUMN IF NOT EXISTS meta_revision bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS security_revision bigint NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.madrasas.meta_revision IS 'Monotonic revision bumped on any UPDATE to metadata or registration_no for revision-checked server caching';
COMMENT ON COLUMN public.madrasas.security_revision IS 'Monotonic revision bumped on any UPDATE to security_metadata for revision-checked server caching';

CREATE OR REPLACE FUNCTION public.madrasas_bump_store_revision()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_ARGV[0] = 'meta' THEN
    IF NEW.metadata IS DISTINCT FROM OLD.metadata
       OR NEW.registration_no IS DISTINCT FROM OLD.registration_no THEN
      NEW.meta_revision := COALESCE(OLD.meta_revision, 0) + 1;
    END IF;
  ELSIF TG_ARGV[0] = 'security' THEN
    IF NEW.security_metadata IS DISTINCT FROM OLD.security_metadata THEN
      NEW.security_revision := COALESCE(OLD.security_revision, 0) + 1;
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.madrasas_bump_store_revision() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS madrasas_bump_meta_revision ON public.madrasas;
CREATE TRIGGER madrasas_bump_meta_revision
  BEFORE UPDATE OF metadata, registration_no ON public.madrasas
  FOR EACH ROW
  EXECUTE FUNCTION public.madrasas_bump_store_revision('meta');

DROP TRIGGER IF EXISTS madrasas_bump_security_revision ON public.madrasas;
CREATE TRIGGER madrasas_bump_security_revision
  BEFORE UPDATE OF security_metadata ON public.madrasas
  FOR EACH ROW
  EXECUTE FUNCTION public.madrasas_bump_store_revision('security');

COMMIT;
