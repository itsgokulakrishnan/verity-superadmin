CREATE TABLE IF NOT EXISTS public.platform_notification_categories (
  category text PRIMARY KEY CHECK (category ~ '^[a-z][a-z0-9_]{1,79}$'),
  label text NOT NULL CHECK (char_length(label) BETWEEN 2 AND 100),
  audience text NOT NULL DEFAULT 'all'
    CHECK (audience IN ('consumer', 'business', 'administrator', 'all')),
  purpose text NOT NULL CHECK (purpose IN ('transactional', 'promotional')),
  mandatory boolean NOT NULL DEFAULT false,
  default_enabled boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT mandatory OR (purpose = 'transactional' AND default_enabled))
);

INSERT INTO public.platform_notification_categories
  (category, label, audience, purpose, mandatory, default_enabled)
VALUES
  ('account_security', 'Account and security', 'all', 'transactional', true, true),
  ('support_ticket', 'Support ticket updates', 'all', 'transactional', false, true),
  ('review_update', 'Review updates', 'consumer', 'transactional', false, true),
  ('business_response', 'Business responses', 'consumer', 'transactional', false, true),
  ('review_moderation', 'Review and moderation', 'consumer', 'transactional', false, true),
  ('business_verification', 'Business verification', 'business', 'transactional', false, true),
  ('dispute_appeal', 'Disputes and appeals', 'all', 'transactional', false, true),
  ('customer_issue', 'Customer issues', 'business', 'transactional', false, true),
  ('subscription_billing', 'Subscriptions and billing', 'business', 'transactional', false, true),
  ('customer_question', 'Customer questions', 'business', 'transactional', false, true),
  ('review_dispute', 'Review disputes', 'business', 'transactional', false, true),
  ('review_response', 'Review responses', 'business', 'transactional', false, true),
  ('question_answer', 'Question answers', 'business', 'transactional', false, true),
  ('new_review', 'New reviews', 'business', 'transactional', false, true),
  ('policy_update', 'Important policy updates', 'all', 'transactional', true, true),
  ('platform_announcement', 'Platform announcements', 'all', 'promotional', false, false),
  ('feature_update', 'Product and feature updates', 'all', 'promotional', false, false)
ON CONFLICT (category) DO UPDATE SET
  label = EXCLUDED.label,
  audience = EXCLUDED.audience,
  purpose = EXCLUDED.purpose,
  mandatory = EXCLUDED.mandatory,
  default_enabled = EXCLUDED.default_enabled,
  active = true,
  updated_at = now();

CREATE TABLE IF NOT EXISTS public.platform_notification_preferences (
  user_id text NOT NULL,
  category text NOT NULL CHECK (category ~ '^[a-z][a-z0-9_]{1,79}$'),
  enabled boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, category)
);

CREATE INDEX IF NOT EXISTS platform_notification_preferences_category_idx
  ON public.platform_notification_preferences(category, enabled, user_id);

CREATE TABLE IF NOT EXISTS public.platform_notification_preference_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id text NOT NULL,
  category text NOT NULL,
  enabled boolean NOT NULL,
  changed_by text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_notification_preference_history_user_idx
  ON public.platform_notification_preference_history(user_id, changed_at DESC);

CREATE OR REPLACE FUNCTION public.enforce_platform_notification_preference()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  category_rule public.platform_notification_categories%ROWTYPE;
BEGIN
  SELECT * INTO category_rule
  FROM public.platform_notification_categories
  WHERE category = NEW.category AND active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Notification category is unavailable';
  END IF;
  IF category_rule.mandatory AND NOT NEW.enabled THEN
    RAISE EXCEPTION 'Mandatory notification categories cannot be disabled';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS platform_notification_preference_guard
  ON public.platform_notification_preferences;
CREATE TRIGGER platform_notification_preference_guard
  BEFORE INSERT OR UPDATE OF category, enabled
  ON public.platform_notification_preferences
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_platform_notification_preference();

CREATE TABLE IF NOT EXISTS public.platform_admin_notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id text NOT NULL,
  category text NOT NULL CHECK (char_length(category) BETWEEN 2 AND 80),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 500),
  href text NOT NULL DEFAULT '/admin',
  priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  source text NOT NULL DEFAULT 'event'
    CHECK (source IN ('event', 'campaign', 'system')),
  delivery_status text NOT NULL DEFAULT 'delivered'
    CHECK (delivery_status IN ('queued', 'delivered', 'failed', 'suppressed')),
  campaign_id bigint,
  idempotency_key text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_admin_notifications_user_idx
  ON public.platform_admin_notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS platform_admin_notifications_directory_idx
  ON public.platform_admin_notifications(created_at DESC, category, priority);
CREATE UNIQUE INDEX IF NOT EXISTS platform_admin_notifications_idempotency_uidx
  ON public.platform_admin_notifications(idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.platform_notification_templates (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  template_key text NOT NULL UNIQUE
    CHECK (template_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 100),
  audience text NOT NULL CHECK (audience IN ('consumer', 'business', 'administrator', 'all')),
  category text NOT NULL REFERENCES public.platform_notification_categories(category),
  priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  title_template text NOT NULL CHECK (char_length(title_template) BETWEEN 1 AND 160),
  body_template text NOT NULL CHECK (char_length(body_template) BETWEEN 1 AND 500),
  href_template text NOT NULL DEFAULT '/account',
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'active', 'archived')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by text NOT NULL,
  updated_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.platform_notification_template_revisions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  template_id bigint NOT NULL REFERENCES public.platform_notification_templates(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  changed_by text NOT NULL,
  change_note text NOT NULL DEFAULT '' CHECK (char_length(change_note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (template_id, version)
);

CREATE INDEX IF NOT EXISTS platform_notification_template_revisions_idx
  ON public.platform_notification_template_revisions(template_id, version DESC);

CREATE TABLE IF NOT EXISTS public.platform_notification_campaigns (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  template_id bigint REFERENCES public.platform_notification_templates(id) ON DELETE SET NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  audience text NOT NULL CHECK (audience IN ('consumer', 'business', 'administrator', 'all')),
  category text NOT NULL REFERENCES public.platform_notification_categories(category),
  purpose text NOT NULL CHECK (purpose IN ('transactional', 'promotional')),
  priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  title_template text NOT NULL CHECK (char_length(title_template) BETWEEN 1 AND 160),
  body_template text NOT NULL CHECK (char_length(body_template) BETWEEN 1 AND 500),
  href_template text NOT NULL DEFAULT '/account',
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'scheduled', 'published', 'cancelled')),
  scheduled_at timestamptz,
  expires_at timestamptz,
  created_by text NOT NULL,
  updated_by text NOT NULL,
  published_by text,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'scheduled' OR scheduled_at IS NOT NULL),
  CHECK (expires_at IS NULL OR scheduled_at IS NULL OR expires_at > scheduled_at)
);

CREATE INDEX IF NOT EXISTS platform_notification_campaigns_due_idx
  ON public.platform_notification_campaigns(scheduled_at, id)
  WHERE status = 'scheduled';
CREATE INDEX IF NOT EXISTS platform_notification_campaigns_directory_idx
  ON public.platform_notification_campaigns(status, updated_at DESC);

ALTER TABLE public.platform_admin_notifications
  ADD CONSTRAINT platform_admin_notifications_campaign_fk
  FOREIGN KEY (campaign_id) REFERENCES public.platform_notification_campaigns(id)
  ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS public.platform_notification_campaign_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  campaign_id bigint NOT NULL REFERENCES public.platform_notification_campaigns(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  targeted_count integer NOT NULL DEFAULT 0 CHECK (targeted_count >= 0),
  delivered_count integer NOT NULL DEFAULT 0 CHECK (delivered_count >= 0),
  suppressed_count integer NOT NULL DEFAULT 0 CHECK (suppressed_count >= 0),
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  error_code text,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  triggered_by text
);

CREATE INDEX IF NOT EXISTS platform_notification_campaign_runs_idx
  ON public.platform_notification_campaign_runs(campaign_id, started_at DESC);

ALTER TABLE public.workspace_notifications
  ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'transactional'
    CHECK (purpose IN ('transactional', 'promotional')),
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  ADD COLUMN IF NOT EXISTS delivery_status text NOT NULL DEFAULT 'delivered'
    CHECK (delivery_status IN ('queued', 'delivered', 'failed', 'suppressed')),
  ADD COLUMN IF NOT EXISTS campaign_id bigint
    REFERENCES public.platform_notification_campaigns(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS idempotency_key text;

ALTER TABLE public.consumer_account_notifications
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'support_ticket'
    CHECK (category ~ '^[a-z][a-z0-9_]{1,79}$'),
  ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'transactional'
    CHECK (purpose IN ('transactional', 'promotional')),
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  ADD COLUMN IF NOT EXISTS delivery_status text NOT NULL DEFAULT 'delivered'
    CHECK (delivery_status IN ('queued', 'delivered', 'failed', 'suppressed')),
  ADD COLUMN IF NOT EXISTS campaign_id bigint
    REFERENCES public.platform_notification_campaigns(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS idempotency_key text;

UPDATE public.consumer_account_notifications
SET category = CASE notification_type
  WHEN 'support_reply' THEN 'support_ticket'
  WHEN 'review_update' THEN 'review_update'
  WHEN 'security_alert' THEN 'account_security'
  ELSE category
END;

CREATE INDEX IF NOT EXISTS workspace_notifications_directory_idx
  ON public.workspace_notifications(created_at DESC, category, priority);
CREATE INDEX IF NOT EXISTS workspace_notifications_campaign_idx
  ON public.workspace_notifications(campaign_id, workspace_id, recipient_user_id)
  WHERE campaign_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS workspace_notifications_campaign_recipient_uidx
  ON public.workspace_notifications(campaign_id, workspace_id, recipient_user_id)
  WHERE campaign_id IS NOT NULL AND recipient_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS consumer_account_notifications_directory_idx
  ON public.consumer_account_notifications(created_at DESC, category, priority);
CREATE UNIQUE INDEX IF NOT EXISTS consumer_account_notifications_idempotency_uidx
  ON public.consumer_account_notifications(idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS consumer_account_notifications_campaign_recipient_uidx
  ON public.consumer_account_notifications(campaign_id, user_id)
  WHERE campaign_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.notify_consumer_support_reply()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  customer_user_id text;
BEGIN
  IF NEW.sender_type <> 'admin' OR NEW.visibility <> 'public' THEN
    RETURN NEW;
  END IF;

  SELECT requester_user_id
  INTO customer_user_id
  FROM public.platform_admin_support_tickets
  WHERE id = NEW.ticket_id
    AND source_type = 'consumer_enquiry';

  IF customer_user_id IS NOT NULL THEN
    INSERT INTO public.consumer_account_notifications
      (user_id, notification_type, category, title, body, resource_path,
       purpose, priority, delivery_status, idempotency_key)
    VALUES (
      customer_user_id,
      'support_reply',
      'support_ticket',
      'A VERITY support agent replied',
      'There is a new reply on your support request.',
      '/account?ticket=' || NEW.ticket_id::text,
      'transactional',
      'normal',
      'delivered',
      'support-reply:' || NEW.id::text
    )
    ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_admin_support_ticket_events()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  changed_at_key text;
BEGIN
  changed_at_key := to_char(COALESCE(NEW.updated_at, now()) AT TIME ZONE 'UTC',
                            'YYYYMMDDHH24MISSMS');

  IF NEW.assigned_admin_user_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.assigned_admin_user_id IS DISTINCT FROM NEW.assigned_admin_user_id) THEN
    INSERT INTO public.platform_admin_notifications
      (user_id, category, title, body, href, priority, source, delivery_status, idempotency_key)
    VALUES (
      NEW.assigned_admin_user_id,
      'support_ticket',
      'Support ticket assigned',
      'A customer or business support ticket was assigned to you.',
      '/admin/support?ticket=' || NEW.id::text,
      NEW.priority,
      'event',
      'delivered',
      'support-assigned:' || NEW.id::text || ':' || NEW.assigned_admin_user_id || ':' || changed_at_key
    )
    ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING;
  END IF;

  IF NEW.escalated_at IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.escalated_at IS DISTINCT FROM NEW.escalated_at) THEN
    INSERT INTO public.platform_admin_notifications
      (user_id, category, title, body, href, priority, source, delivery_status, idempotency_key)
    SELECT membership.user_id,
           'support_ticket',
           'Support ticket escalated',
           'A support ticket requires administrator attention.',
           '/admin/support?ticket=' || NEW.id::text,
           'urgent',
           'event',
           'delivered',
           'support-escalated:' || NEW.id::text || ':' || membership.user_id || ':' || changed_at_key
    FROM public.platform_admin_memberships membership
    WHERE membership.role = 'super_admin'
      AND membership.status = 'active'
    ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS platform_admin_support_ticket_notification
  ON public.platform_admin_support_tickets;
CREATE TRIGGER platform_admin_support_ticket_notification
  AFTER INSERT OR UPDATE OF assigned_admin_user_id, escalated_at
  ON public.platform_admin_support_tickets
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_admin_support_ticket_events();
