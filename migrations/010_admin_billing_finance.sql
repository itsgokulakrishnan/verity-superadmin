DO $$
DECLARE
  missing_tables text[];
BEGIN
  SELECT array_agg(required.table_name)
  INTO missing_tables
  FROM unnest(ARRAY[
    'subscription_plans',
    'workspace_subscriptions',
    'business_workspaces',
    'billing_records_phase8',
    'billing_profiles',
    'billing_tax_rules',
    'subscription_usage',
    'billing_audit_logs'
  ]) AS required(table_name)
  WHERE to_regclass('public.' || required.table_name) IS NULL;

  IF missing_tables IS NOT NULL THEN
    RAISE EXCEPTION
      'Admin billing migration requires the shared Business billing schema: %',
      array_to_string(missing_tables, ', ');
  END IF;
END $$;

ALTER TABLE public.subscription_plans
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS publication_status text NOT NULL DEFAULT 'published',
  ADD COLUMN IF NOT EXISTS published_at timestamptz,
  ADD COLUMN IF NOT EXISTS created_by text;

UPDATE public.subscription_plans
SET publication_status = CASE WHEN status = 'active' THEN 'published' ELSE 'archived' END,
    published_at = CASE WHEN status = 'active' THEN COALESCE(published_at, created_at) ELSE published_at END;

ALTER TABLE public.subscription_plans
  DROP CONSTRAINT IF EXISTS subscription_plans_code_key,
  ADD CONSTRAINT subscription_plans_publication_status_check
    CHECK (publication_status IN ('draft', 'published', 'archived')),
  ADD CONSTRAINT subscription_plans_publication_consistency_check
    CHECK ((publication_status = 'published' AND status = 'active')
      OR (publication_status IN ('draft', 'archived') AND status = 'archived')),
  ADD CONSTRAINT subscription_plans_version_check CHECK (version > 0);

CREATE UNIQUE INDEX IF NOT EXISTS subscription_plans_code_version_uidx
  ON public.subscription_plans(code, version);
CREATE UNIQUE INDEX IF NOT EXISTS subscription_plans_one_published_version_uidx
  ON public.subscription_plans(code)
  WHERE publication_status = 'published';
CREATE INDEX IF NOT EXISTS subscription_plans_publication_idx
  ON public.subscription_plans(publication_status, code, version DESC);

ALTER TABLE public.workspace_subscriptions
  ADD COLUMN IF NOT EXISTS is_complimentary boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS complimentary_until timestamptz,
  ADD CONSTRAINT workspace_subscriptions_complimentary_period_check
    CHECK ((is_complimentary AND complimentary_until IS NOT NULL)
      OR (NOT is_complimentary AND complimentary_until IS NULL));

CREATE TABLE IF NOT EXISTS public.platform_admin_finance_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entity_type text NOT NULL CHECK (entity_type IN (
    'plan', 'subscription', 'adjustment', 'promotion', 'tax_rule'
  )),
  entity_id text NOT NULL,
  workspace_id bigint,
  actor_admin_user_id text NOT NULL,
  action text NOT NULL CHECK (char_length(action) BETWEEN 2 AND 120),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 5 AND 2000),
  previous_value jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(previous_value) = 'object'),
  next_value jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(next_value) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_admin_finance_history_entity_idx
  ON public.platform_admin_finance_history(entity_type, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS platform_admin_finance_history_workspace_idx
  ON public.platform_admin_finance_history(workspace_id, created_at DESC)
  WHERE workspace_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.platform_admin_finance_adjustment_requests (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL,
  subscription_id bigint,
  adjustment_type text NOT NULL CHECK (adjustment_type IN (
    'trial_extension', 'complimentary_subscription', 'credit_note', 'refund'
  )),
  proposed_change jsonb NOT NULL CHECK (jsonb_typeof(proposed_change) = 'object'),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 5 AND 2000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending', 'approved', 'rejected', 'awaiting_provider'
  )),
  requested_by text NOT NULL,
  decided_by text,
  decision_reason text,
  provider_reference text,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CHECK (decision_reason IS NULL OR char_length(btrim(decision_reason)) BETWEEN 5 AND 2000)
);

CREATE INDEX IF NOT EXISTS platform_admin_adjustments_queue_idx
  ON public.platform_admin_finance_adjustment_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS platform_admin_adjustments_workspace_idx
  ON public.platform_admin_finance_adjustment_requests(workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.platform_admin_promotions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{1,39}$'),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 120),
  description text NOT NULL DEFAULT '',
  discount_type text NOT NULL CHECK (discount_type IN ('percentage', 'fixed', 'trial_days')),
  discount_value integer NOT NULL CHECK (discount_value > 0),
  currency char(3) NOT NULL DEFAULT 'INR',
  eligible_plan_codes text[] NOT NULL DEFAULT '{}',
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  max_redemptions integer CHECK (max_redemptions IS NULL OR max_redemptions > 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'archived')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK (discount_type <> 'percentage' OR discount_value <= 10000),
  CHECK (discount_type <> 'trial_days' OR discount_value <= 365),
  CHECK (discount_type <> 'fixed' OR currency = 'INR'),
  CHECK (currency = 'INR')
);

CREATE INDEX IF NOT EXISTS platform_admin_promotions_status_idx
  ON public.platform_admin_promotions(status, starts_at, ends_at);

CREATE TABLE IF NOT EXISTS public.platform_admin_promotion_redemptions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  promotion_id bigint NOT NULL REFERENCES public.platform_admin_promotions(id) ON DELETE RESTRICT,
  workspace_id bigint NOT NULL,
  subscription_id bigint,
  provider text NOT NULL,
  provider_event_id text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  currency char(3) NOT NULL DEFAULT 'INR',
  redeemed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_event_id),
  CHECK (currency = 'INR')
);

CREATE INDEX IF NOT EXISTS platform_admin_promotion_redemptions_promo_idx
  ON public.platform_admin_promotion_redemptions(promotion_id, redeemed_at DESC);

CREATE TABLE IF NOT EXISTS public.platform_admin_subscription_status_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subscription_id bigint NOT NULL,
  workspace_id bigint NOT NULL,
  plan_id bigint,
  is_complimentary boolean NOT NULL DEFAULT false,
  previous_status text,
  next_status text NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('baseline', 'status_change', 'subscription_change')),
  changed_by text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS platform_admin_subscription_events_baseline_uidx
  ON public.platform_admin_subscription_status_events(subscription_id)
  WHERE event_type = 'baseline';

INSERT INTO public.platform_admin_subscription_status_events
  (subscription_id, workspace_id, plan_id, is_complimentary,
   previous_status, next_status, event_type, occurred_at)
SELECT id, workspace_id, plan_id, is_complimentary, NULL, status, 'baseline', now()
FROM public.workspace_subscriptions
ON CONFLICT DO NOTHING;

CREATE INDEX IF NOT EXISTS platform_admin_subscription_events_time_idx
  ON public.platform_admin_subscription_status_events(occurred_at DESC, next_status);

CREATE OR REPLACE FUNCTION public.platform_admin_capture_subscription_status()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(NEW.status, NEW.plan_id, NEW.is_complimentary)
       IS DISTINCT FROM ROW(OLD.status, OLD.plan_id, OLD.is_complimentary) THEN
    INSERT INTO public.platform_admin_subscription_status_events
      (subscription_id, workspace_id, plan_id, is_complimentary,
       previous_status, next_status, event_type, changed_by)
    VALUES (NEW.id, NEW.workspace_id, NEW.plan_id, NEW.is_complimentary,
            OLD.status, NEW.status,
            CASE WHEN NEW.status IS DISTINCT FROM OLD.status
                 THEN 'status_change' ELSE 'subscription_change' END,
            NEW.updated_by);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS platform_admin_subscription_status_capture
  ON public.workspace_subscriptions;
CREATE TRIGGER platform_admin_subscription_status_capture
AFTER UPDATE OF status, plan_id, is_complimentary ON public.workspace_subscriptions
FOR EACH ROW
EXECUTE FUNCTION public.platform_admin_capture_subscription_status();

CREATE OR REPLACE FUNCTION public.platform_admin_guard_subscription_plan_version()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.publication_status IN ('published', 'archived') AND
     ROW(NEW.code, NEW.name, NEW.description, NEW.billing_cycles, NEW.currency,
         NEW.monthly_amount_minor, NEW.annual_amount_minor, NEW.trial_days,
         NEW.entitlements, NEW.provider_plan_refs, NEW.version)
       IS DISTINCT FROM
     ROW(OLD.code, OLD.name, OLD.description, OLD.billing_cycles, OLD.currency,
         OLD.monthly_amount_minor, OLD.annual_amount_minor, OLD.trial_days,
         OLD.entitlements, OLD.provider_plan_refs, OLD.version) THEN
    RAISE EXCEPTION 'Published subscription plan versions are immutable; create a new version.';
  END IF;

  IF OLD.publication_status = 'archived' AND
     (NEW.publication_status <> 'archived' OR NEW.status <> 'archived') THEN
    RAISE EXCEPTION 'Archived subscription plan versions cannot be republished.';
  END IF;

  IF OLD.publication_status = 'published' AND
     NEW.publication_status NOT IN ('published', 'archived') THEN
    RAISE EXCEPTION 'Published subscription plan versions can only be archived.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS platform_admin_subscription_plan_immutable
  ON public.subscription_plans;
CREATE TRIGGER platform_admin_subscription_plan_immutable
BEFORE UPDATE ON public.subscription_plans
FOR EACH ROW
EXECUTE FUNCTION public.platform_admin_guard_subscription_plan_version();

CREATE OR REPLACE FUNCTION public.platform_admin_immutable_finance_history()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Finance history is append-only.';
END;
$$;

DROP TRIGGER IF EXISTS platform_admin_finance_history_immutable
  ON public.platform_admin_finance_history;
CREATE TRIGGER platform_admin_finance_history_immutable
BEFORE UPDATE OR DELETE ON public.platform_admin_finance_history
FOR EACH ROW
EXECUTE FUNCTION public.platform_admin_immutable_finance_history();
