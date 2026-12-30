-- =============================================================================
-- FOLLOWUP172 (Batch 29A): Subscription, Trial, Plans & Platform Settings
--
-- Additive, idempotent, fail-soft migration (safe to run repeatedly).
-- Access model: RLS enabled on all 5 tables; ZERO anon/authenticated access;
-- service_role only (matches FOLLOWUP166/167/171B security posture).
--
-- Tables created:
--   1. public.subscription_plans
--   2. public.madrasa_subscriptions
--   3. public.subscription_payments
--   4. public.platform_settings
--   5. public.subscription_events
--
-- Seed:
--   - 3 default plans (ছোট মাদরাসা 200 / মাঝারি জামিয়া 1000 [default trial] /
--     মাল্টি-ব্রাঞ্চ সীমাহীন), price NULL (quotation), allowed_modules NULL (all).
--   - Default platform_settings (trial 30d, grace 7d, expiry read_only,
--     reminder [7,3,1,0], enforcement on, WhatsApp 01600989555, banner 14d).
--   - Grandfathers all existing madrasas into status = 'lifetime'
--     (grandfathered = true, admin_note = 'grandfathered 2026-12-30') so NO
--     existing tenant is ever disrupted.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. public.subscription_plans
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.subscription_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name_bn text NOT NULL,
  name_en text NOT NULL,
  description_bn text NULL,
  student_limit integer NULL CHECK (student_limit IS NULL OR student_limit >= 0),
  teacher_limit integer NULL CHECK (teacher_limit IS NULL OR teacher_limit >= 0),
  branch_limit integer NULL CHECK (branch_limit IS NULL OR branch_limit >= 0),
  allowed_modules jsonb NULL,
  price_monthly numeric(12, 2) NULL CHECK (price_monthly IS NULL OR price_monthly >= 0),
  price_yearly numeric(12, 2) NULL CHECK (price_yearly IS NULL OR price_yearly >= 0),
  trial_days integer NULL CHECK (trial_days IS NULL OR trial_days >= 0),
  grace_days integer NULL CHECK (grace_days IS NULL OR grace_days >= 0),
  expiry_behavior text NULL CHECK (
    expiry_behavior IS NULL OR expiry_behavior IN ('read_only', 'blocked', 'warn_only')
  ),
  is_active boolean NOT NULL DEFAULT true,
  is_default_trial boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_subscription_plans_active_sort
  ON public.subscription_plans (is_active, sort_order ASC, created_at ASC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_subscription_plans_single_default_trial
  ON public.subscription_plans (is_default_trial)
  WHERE is_default_trial = true;

ALTER TABLE public.subscription_plans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.subscription_plans FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.subscription_plans TO service_role;

DROP POLICY IF EXISTS subscription_plans_service_role_all ON public.subscription_plans;
CREATE POLICY subscription_plans_service_role_all
  ON public.subscription_plans
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- -----------------------------------------------------------------------------
-- 2. public.madrasa_subscriptions (strictly 1 row per madrasa)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.madrasa_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id uuid NOT NULL UNIQUE REFERENCES public.madrasas(id) ON DELETE CASCADE,
  plan_id uuid NULL REFERENCES public.subscription_plans(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'trial' CHECK (
    status IN ('trial', 'paid', 'unpaid', 'suspended', 'free', 'lifetime')
  ),
  trial_started_at timestamptz NULL,
  trial_ends_at timestamptz NULL,
  current_period_start timestamptz NULL,
  current_period_end timestamptz NULL,
  grace_ends_at timestamptz NULL,
  student_limit_override integer NULL CHECK (
    student_limit_override IS NULL OR student_limit_override >= 0
  ),
  price_override_monthly numeric(12, 2) NULL CHECK (
    price_override_monthly IS NULL OR price_override_monthly >= 0
  ),
  discount_percent numeric(5, 2) NULL CHECK (
    discount_percent IS NULL OR (discount_percent >= 0 AND discount_percent <= 100)
  ),
  discount_note text NULL,
  expiry_behavior_override text NULL CHECK (
    expiry_behavior_override IS NULL OR expiry_behavior_override IN ('read_only', 'blocked', 'warn_only')
  ),
  enforcement_override text NULL CHECK (
    enforcement_override IS NULL OR enforcement_override IN ('off')
  ),
  billing_cycle text NULL CHECK (
    billing_cycle IS NULL OR billing_cycle IN ('monthly', 'yearly', 'custom')
  ),
  next_billing_date date NULL,
  auto_renew_note text NULL,
  grandfathered boolean NOT NULL DEFAULT false,
  admin_note text NULL,
  status_changed_at timestamptz NULL,
  status_changed_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_madrasa_subscriptions_status
  ON public.madrasa_subscriptions (status);

CREATE INDEX IF NOT EXISTS idx_madrasa_subscriptions_plan_id
  ON public.madrasa_subscriptions (plan_id);

CREATE INDEX IF NOT EXISTS idx_madrasa_subscriptions_trial_ends
  ON public.madrasa_subscriptions (trial_ends_at)
  WHERE status = 'trial';

CREATE INDEX IF NOT EXISTS idx_madrasa_subscriptions_period_end
  ON public.madrasa_subscriptions (current_period_end)
  WHERE status = 'paid';

ALTER TABLE public.madrasa_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.madrasa_subscriptions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.madrasa_subscriptions TO service_role;

DROP POLICY IF EXISTS madrasa_subscriptions_service_role_all ON public.madrasa_subscriptions;
CREATE POLICY madrasa_subscriptions_service_role_all
  ON public.madrasa_subscriptions
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- -----------------------------------------------------------------------------
-- 3. public.subscription_payments (immutable payment ledger; void via flag)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.subscription_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_no text NOT NULL UNIQUE,
  madrasa_id uuid NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL REFERENCES public.madrasa_subscriptions(id) ON DELETE CASCADE,
  amount numeric(12, 2) NOT NULL CHECK (amount >= 0),
  currency text NOT NULL DEFAULT 'BDT',
  method text NOT NULL CHECK (
    method IN ('bkash', 'nagad', 'bank', 'cash', 'sslcommerz', 'other')
  ),
  transaction_ref text NULL,
  paid_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  plan_id uuid NULL REFERENCES public.subscription_plans(id) ON DELETE SET NULL,
  recorded_by uuid NULL,
  recorded_by_email text NULL,
  note text NULL,
  is_void boolean NOT NULL DEFAULT false,
  voided_at timestamptz NULL,
  voided_by uuid NULL,
  void_reason text NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_subscription_payments_madrasa_paid
  ON public.subscription_payments (madrasa_id, paid_at DESC);

CREATE INDEX IF NOT EXISTS idx_subscription_payments_subscription
  ON public.subscription_payments (subscription_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_subscription_payments_active_paid
  ON public.subscription_payments (paid_at DESC)
  WHERE is_void = false;

ALTER TABLE public.subscription_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.subscription_payments FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.subscription_payments TO service_role;

DROP POLICY IF EXISTS subscription_payments_service_role_all ON public.subscription_payments;
CREATE POLICY subscription_payments_service_role_all
  ON public.subscription_payments
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- -----------------------------------------------------------------------------
-- 4. public.platform_settings (platform-wide key/value JSONB config)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.platform_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_by uuid NULL
);

ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.platform_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.platform_settings TO service_role;

DROP POLICY IF EXISTS platform_settings_service_role_all ON public.platform_settings;
CREATE POLICY platform_settings_service_role_all
  ON public.platform_settings
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- -----------------------------------------------------------------------------
-- 5. public.subscription_events (per-madrasa timeline + reminder dedup)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.subscription_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  madrasa_id uuid NOT NULL REFERENCES public.madrasas(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (
    event_type IN (
      'created',
      'status_changed',
      'trial_extended',
      'payment_recorded',
      'payment_voided',
      'plan_changed',
      'reminder_sent',
      'expired',
      'grace_started',
      'read_only_started',
      'override_changed',
      'period_updated',
      'note_updated'
    )
  ),
  old_value jsonb NULL,
  new_value jsonb NULL,
  actor_id uuid NULL,
  actor_email text NULL,
  note text NULL,
  metadata jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_subscription_events_madrasa_created
  ON public.subscription_events (madrasa_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_subscription_events_dedup
  ON public.subscription_events (madrasa_id, event_type, created_at DESC);

ALTER TABLE public.subscription_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.subscription_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.subscription_events TO service_role;

DROP POLICY IF EXISTS subscription_events_service_role_all ON public.subscription_events;
CREATE POLICY subscription_events_service_role_all
  ON public.subscription_events
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- -----------------------------------------------------------------------------
-- 6. Seed default subscription plans (matching promo-site 3 categories)
-- -----------------------------------------------------------------------------
INSERT INTO public.subscription_plans (
  slug,
  name_bn,
  name_en,
  description_bn,
  student_limit,
  teacher_limit,
  branch_limit,
  allowed_modules,
  price_monthly,
  price_yearly,
  trial_days,
  grace_days,
  expiry_behavior,
  is_active,
  is_default_trial,
  sort_order
)
VALUES
  (
    'choto',
    'ছোট মাদরাসা',
    'Small Madrasa',
    '২০০ জন পর্যন্ত শিক্ষার্থীর ছোট মক্তব ও হিফজখানার জন্য আদর্শ প্যাকেজ।',
    200,
    NULL,
    1,
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    true,
    false,
    1
  ),
  (
    'majhari',
    'মাঝারি জামিয়া',
    'Medium Jamia',
    '১,০০০ জন পর্যন্ত শিক্ষার্থীর মাঝারি কওমি জামিয়া ও কিতাব বিভাগের জন্য।',
    1000,
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    true,
    NOT EXISTS (SELECT 1 FROM public.subscription_plans WHERE is_default_trial = true),
    2
  ),
  (
    'multi-branch',
    'মাল্টি-ব্রাঞ্চ / বৃহৎ',
    'Multi-Branch / Large',
    'সীমাহীন শিক্ষার্থী ও একাধিক শাখাবিশিষ্ট বৃহৎ জামিয়ার জন্য পূর্ণাঙ্গ প্যাকেজ।',
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    true,
    false,
    3
  )
ON CONFLICT (slug) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 7. Seed default platform_settings
-- -----------------------------------------------------------------------------
INSERT INTO public.platform_settings (key, value)
VALUES
  ('subscription.trial_days_default', '30'::jsonb),
  ('subscription.grace_days_default', '7'::jsonb),
  ('subscription.expiry_behavior_default', '"read_only"'::jsonb),
  ('subscription.reminder_days', '[7, 3, 1, 0]'::jsonb),
  ('subscription.enforcement_enabled', 'true'::jsonb),
  ('subscription.whatsapp_number', '"01600989555"'::jsonb),
  ('subscription.contact_hours_bn', '"সকাল ৯টা – রাত ৯টা"'::jsonb),
  ('subscription.banner_show_days_before', '14'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 8. Grandfather all existing madrasas as 'lifetime' (never disrupt existing tenants)
-- -----------------------------------------------------------------------------
INSERT INTO public.madrasa_subscriptions (
  madrasa_id,
  plan_id,
  status,
  grandfathered,
  admin_note,
  status_changed_at
)
SELECT
  m.id,
  NULL,
  'lifetime',
  true,
  'grandfathered 2026-12-30',
  timezone('utc'::text, now())
FROM public.madrasas m
ON CONFLICT (madrasa_id) DO NOTHING;

-- Sync legacy display column `madrasas.subscription_plan` for grandfathered rows
ALTER TABLE public.madrasas
  ADD COLUMN IF NOT EXISTS subscription_plan text DEFAULT 'free';

UPDATE public.madrasas m
SET subscription_plan = 'lifetime'
FROM public.madrasa_subscriptions ms
WHERE ms.madrasa_id = m.id
  AND ms.grandfathered = true
  AND ms.status = 'lifetime'
  AND ms.plan_id IS NULL
  AND (m.subscription_plan IS NULL OR m.subscription_plan = '' OR m.subscription_plan = 'free');

NOTIFY pgrst, 'reload schema';

COMMIT;
