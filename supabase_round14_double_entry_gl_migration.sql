-- ============================================================================
-- QawmiERP Round 14 — Formal Double-Entry Accounting (Phase 1: COA + GL)
-- ============================================================================
-- Idempotent, plain DDL only (NO functions, NO SECURITY DEFINER, NO custom GUCs).
-- Safe to re-run at any time in Supabase SQL Editor.
--
-- Tables created (strictly tenant-scoped by madrasa_id):
--   1. public.gl_accounts        — Chart of Accounts per madrasa
--   2. public.gl_journal_entries — Immutable posted double-entry journal headers
--   3. public.gl_journal_lines   — Balanced debit/credit lines per journal entry
-- ============================================================================

-- 1. Chart of Accounts
CREATE TABLE IF NOT EXISTS public.gl_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id uuid NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  code text NOT NULL,
  name_bn text NOT NULL,
  name_en text,
  account_type text NOT NULL CHECK (account_type IN ('asset', 'liability', 'fund', 'income', 'expense')),
  fund_id text,
  ref_key text,
  is_system boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_gl_accounts_madrasa_code
  ON public.gl_accounts (madrasa_id, code);

CREATE UNIQUE INDEX IF NOT EXISTS idx_gl_accounts_madrasa_ref_key
  ON public.gl_accounts (madrasa_id, ref_key)
  WHERE ref_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_gl_accounts_madrasa_type
  ON public.gl_accounts (madrasa_id, account_type);

-- 2. Immutable Double-Entry Journal Entries
CREATE TABLE IF NOT EXISTS public.gl_journal_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id uuid NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  entry_date date NOT NULL,
  narration text NOT NULL,
  source_type text NOT NULL,
  source_id text,
  created_by uuid,
  reversal_of uuid REFERENCES public.gl_journal_entries(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_gl_journal_entries_madrasa_date
  ON public.gl_journal_entries (madrasa_id, entry_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_gl_journal_entries_madrasa_source
  ON public.gl_journal_entries (madrasa_id, source_type, source_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_gl_journal_entries_one_reversal
  ON public.gl_journal_entries (madrasa_id, reversal_of)
  WHERE reversal_of IS NOT NULL;

-- 3. Balanced Journal Lines
CREATE TABLE IF NOT EXISTS public.gl_journal_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id uuid NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  entry_id uuid NOT NULL REFERENCES public.gl_journal_entries(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES public.gl_accounts(id) ON DELETE RESTRICT,
  debit numeric(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  line_memo text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
);

CREATE INDEX IF NOT EXISTS idx_gl_journal_lines_madrasa_entry
  ON public.gl_journal_lines (madrasa_id, entry_id);

CREATE INDEX IF NOT EXISTS idx_gl_journal_lines_madrasa_account
  ON public.gl_journal_lines (madrasa_id, account_id);

-- Row-Level Security (tenant-scoped SELECT for authenticated; full for service_role)
ALTER TABLE public.gl_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gl_journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gl_journal_lines ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'gl_accounts' AND policyname = 'gl_accounts_tenant_select'
  ) THEN
    CREATE POLICY gl_accounts_tenant_select ON public.gl_accounts
      FOR SELECT TO authenticated
      USING (madrasa_id IN (SELECT u.madrasa_id FROM public.users u WHERE u.id = auth.uid()));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'gl_accounts' AND policyname = 'gl_accounts_service_all'
  ) THEN
    CREATE POLICY gl_accounts_service_all ON public.gl_accounts
      FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'gl_journal_entries' AND policyname = 'gl_journal_entries_tenant_select'
  ) THEN
    CREATE POLICY gl_journal_entries_tenant_select ON public.gl_journal_entries
      FOR SELECT TO authenticated
      USING (madrasa_id IN (SELECT u.madrasa_id FROM public.users u WHERE u.id = auth.uid()));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'gl_journal_entries' AND policyname = 'gl_journal_entries_service_all'
  ) THEN
    CREATE POLICY gl_journal_entries_service_all ON public.gl_journal_entries
      FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'gl_journal_lines' AND policyname = 'gl_journal_lines_tenant_select'
  ) THEN
    CREATE POLICY gl_journal_lines_tenant_select ON public.gl_journal_lines
      FOR SELECT TO authenticated
      USING (madrasa_id IN (SELECT u.madrasa_id FROM public.users u WHERE u.id = auth.uid()));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'gl_journal_lines' AND policyname = 'gl_journal_lines_service_all'
  ) THEN
    CREATE POLICY gl_journal_lines_service_all ON public.gl_journal_lines
      FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;

-- Refresh PostgREST schema cache
NOTIFY pgrst, 'reload schema';
