DO $$
DECLARE
  missing_tables text[];
BEGIN
  SELECT array_agg(required.table_name)
  INTO missing_tables
  FROM unnest(ARRAY[
    'business_support_requests',
    'business_workspaces',
    'workspace_notifications',
    'platform_admin_memberships',
    'platform_admin_audit_logs'
  ]) AS required(table_name)
  WHERE to_regclass('public.' || required.table_name) IS NULL;

  IF missing_tables IS NOT NULL THEN
    RAISE EXCEPTION
      'Platform support migration requires existing tables: %',
      array_to_string(missing_tables, ', ');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.business_support_requests
    WHERE owner_user_id IS NULL OR workspace_id IS NULL
  ) THEN
    RAISE EXCEPTION
      'Platform support migration requires business support requests to have an owner and workspace.';
  END IF;
END $$;

ALTER TABLE public.business_support_requests
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'open',
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal',
  ADD COLUMN IF NOT EXISTS assigned_admin_user_id text,
  ADD COLUMN IF NOT EXISTS first_response_due_at timestamptz,
  ADD COLUMN IF NOT EXISTS resolution_due_at timestamptz,
  ADD COLUMN IF NOT EXISTS first_response_at timestamptz,
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.business_support_requests'::regclass
      AND conname = 'business_support_requests_admin_status_check'
  ) THEN
    ALTER TABLE public.business_support_requests
      ADD CONSTRAINT business_support_requests_admin_status_check
      CHECK (status IN ('open', 'assigned', 'in_progress', 'awaiting_response', 'resolved', 'closed'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.business_support_requests'::regclass
      AND conname = 'business_support_requests_admin_priority_check'
  ) THEN
    ALTER TABLE public.business_support_requests
      ADD CONSTRAINT business_support_requests_admin_priority_check
      CHECK (priority IN ('low', 'normal', 'high', 'urgent'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.platform_admin_support_sla_policies (
  priority text PRIMARY KEY CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  first_response_minutes integer NOT NULL CHECK (first_response_minutes BETWEEN 1 AND 100800),
  resolution_minutes integer NOT NULL CHECK (resolution_minutes BETWEEN 1 AND 201600),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.platform_admin_support_sla_policies
  (priority, first_response_minutes, resolution_minutes)
VALUES
  ('low', 1440, 10080),
  ('normal', 480, 4320),
  ('high', 120, 1440),
  ('urgent', 30, 240)
ON CONFLICT (priority) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.platform_admin_support_tickets (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_type text NOT NULL CHECK (source_type IN ('consumer_enquiry', 'business_support')),
  business_support_request_id bigint UNIQUE
    REFERENCES public.business_support_requests(id) ON DELETE RESTRICT,
  workspace_id bigint REFERENCES public.business_workspaces(id) ON DELETE RESTRICT,
  requester_user_id text,
  requester_name text NOT NULL CHECK (char_length(requester_name) BETWEEN 1 AND 160),
  requester_email text CHECK (requester_email IS NULL OR char_length(requester_email) BETWEEN 3 AND 254),
  requester_email_hash text,
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 3 AND 160),
  initial_message text NOT NULL CHECK (char_length(initial_message) BETWEEN 10 AND 5000),
  category text NOT NULL CHECK (category IN (
    'account_login',
    'business_listing_claim',
    'reviews_moderation',
    'verification',
    'subscription_billing',
    'products_services',
    'integrations_technical',
    'privacy_deletion',
    'general'
  )),
  priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'assigned', 'in_progress', 'awaiting_response', 'resolved', 'closed')),
  assigned_admin_user_id text,
  tags text[] NOT NULL DEFAULT '{}',
  first_response_due_at timestamptz,
  resolution_due_at timestamptz,
  first_response_at timestamptz,
  resolved_at timestamptz,
  closed_at timestamptz,
  escalated_at timestamptz,
  duplicate_of_ticket_id bigint
    REFERENCES public.platform_admin_support_tickets(id) ON DELETE RESTRICT,
  resolution_summary text CHECK (resolution_summary IS NULL OR char_length(resolution_summary) <= 5000),
  feedback_token_hash text,
  satisfaction_rating integer CHECK (satisfaction_rating IS NULL OR satisfaction_rating BETWEEN 1 AND 5),
  satisfaction_comment text CHECK (satisfaction_comment IS NULL OR char_length(satisfaction_comment) <= 2000),
  satisfaction_received_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (duplicate_of_ticket_id IS NULL OR duplicate_of_ticket_id <> id),
  CHECK (
    (source_type = 'consumer_enquiry' AND business_support_request_id IS NULL AND workspace_id IS NULL)
    OR
    (source_type = 'business_support' AND business_support_request_id IS NOT NULL AND workspace_id IS NOT NULL)
  ),
  CHECK (source_type <> 'consumer_enquiry' OR requester_email IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS platform_admin_support_tickets_queue_idx
  ON public.platform_admin_support_tickets(status, priority, created_at DESC);
CREATE INDEX IF NOT EXISTS platform_admin_support_tickets_assignee_idx
  ON public.platform_admin_support_tickets(assigned_admin_user_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS platform_admin_support_tickets_sla_idx
  ON public.platform_admin_support_tickets(resolution_due_at, first_response_due_at)
  WHERE status NOT IN ('resolved', 'closed');
CREATE INDEX IF NOT EXISTS platform_admin_support_tickets_workspace_idx
  ON public.platform_admin_support_tickets(workspace_id, created_at DESC)
  WHERE workspace_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS platform_admin_support_tickets_feedback_idx
  ON public.platform_admin_support_tickets(feedback_token_hash)
  WHERE feedback_token_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.platform_admin_support_intake_limits (
  requester_email_hash text PRIMARY KEY CHECK (char_length(requester_email_hash) = 64),
  window_started_at timestamptz NOT NULL,
  request_count integer NOT NULL CHECK (request_count BETWEEN 1 AND 5),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.platform_admin_support_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id bigint NOT NULL REFERENCES public.platform_admin_support_tickets(id) ON DELETE RESTRICT,
  sender_type text NOT NULL CHECK (sender_type IN ('consumer', 'business', 'admin')),
  sender_user_id text,
  sender_name text NOT NULL CHECK (char_length(sender_name) BETWEEN 1 AND 160),
  visibility text NOT NULL CHECK (visibility IN ('public', 'internal')),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((sender_type = 'admin' AND sender_user_id IS NOT NULL) OR sender_type <> 'admin'),
  CHECK ((visibility = 'internal' AND sender_type = 'admin') OR visibility = 'public')
);

CREATE INDEX IF NOT EXISTS platform_admin_support_messages_ticket_idx
  ON public.platform_admin_support_messages(ticket_id, created_at);

CREATE TABLE IF NOT EXISTS public.platform_admin_support_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id bigint NOT NULL REFERENCES public.platform_admin_support_tickets(id) ON DELETE RESTRICT,
  actor_type text NOT NULL CHECK (actor_type IN ('admin', 'business', 'consumer', 'system')),
  actor_user_id text,
  event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 2 AND 80),
  from_status text,
  to_status text,
  reason text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 5000),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_admin_support_events_ticket_idx
  ON public.platform_admin_support_events(ticket_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.platform_admin_support_templates (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 120),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  category text CHECK (category IS NULL OR category IN (
    'account_login',
    'business_listing_claim',
    'reviews_moderation',
    'verification',
    'subscription_billing',
    'products_services',
    'integrations_technical',
    'privacy_deletion',
    'general'
  )),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.platform_admin_support_ticket_links (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id bigint NOT NULL REFERENCES public.platform_admin_support_tickets(id) ON DELETE RESTRICT,
  resource_type text NOT NULL CHECK (resource_type IN ('review', 'subscription', 'verification', 'dispute')),
  resource_id text NOT NULL CHECK (char_length(resource_id) BETWEEN 1 AND 120),
  linked_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ticket_id, resource_type, resource_id)
);

CREATE OR REPLACE FUNCTION public.platform_admin_support_append_only()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Support conversation and activity history is append-only.';
END;
$$;

DROP TRIGGER IF EXISTS platform_admin_support_messages_immutable
  ON public.platform_admin_support_messages;
CREATE TRIGGER platform_admin_support_messages_immutable
  BEFORE UPDATE OR DELETE ON public.platform_admin_support_messages
  FOR EACH ROW EXECUTE FUNCTION public.platform_admin_support_append_only();

DROP TRIGGER IF EXISTS platform_admin_support_events_immutable
  ON public.platform_admin_support_events;
CREATE TRIGGER platform_admin_support_events_immutable
  BEFORE UPDATE OR DELETE ON public.platform_admin_support_events
  FOR EACH ROW EXECUTE FUNCTION public.platform_admin_support_append_only();

CREATE OR REPLACE FUNCTION public.platform_admin_support_ticket_defaults()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  response_minutes integer;
  resolution_minutes integer;
BEGIN
  SELECT policy.first_response_minutes, policy.resolution_minutes
  INTO response_minutes, resolution_minutes
  FROM public.platform_admin_support_sla_policies policy
  WHERE policy.priority = NEW.priority;

  IF NEW.first_response_due_at IS NULL THEN
    NEW.first_response_due_at := NEW.created_at + make_interval(mins => COALESCE(response_minutes, 480));
  END IF;
  IF NEW.resolution_due_at IS NULL THEN
    NEW.resolution_due_at := NEW.created_at + make_interval(mins => COALESCE(resolution_minutes, 4320));
  END IF;
  NEW.updated_at := COALESCE(NEW.updated_at, now());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS platform_admin_support_ticket_defaults
  ON public.platform_admin_support_tickets;
CREATE TRIGGER platform_admin_support_ticket_defaults
  BEFORE INSERT ON public.platform_admin_support_tickets
  FOR EACH ROW EXECUTE FUNCTION public.platform_admin_support_ticket_defaults();

CREATE OR REPLACE FUNCTION public.platform_admin_sync_business_support_ticket()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.business_support_requests
  SET status = NEW.status,
      priority = NEW.priority,
      assigned_admin_user_id = NEW.assigned_admin_user_id,
      first_response_due_at = NEW.first_response_due_at,
      resolution_due_at = NEW.resolution_due_at,
      first_response_at = NEW.first_response_at,
      resolved_at = NEW.resolved_at,
      closed_at = NEW.closed_at,
      updated_at = NEW.updated_at
  WHERE id = NEW.business_support_request_id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS platform_admin_sync_business_support_ticket
  ON public.platform_admin_support_tickets;
DROP TRIGGER IF EXISTS platform_admin_sync_business_support_ticket_updated
  ON public.platform_admin_support_tickets;
CREATE TRIGGER platform_admin_sync_business_support_ticket
  AFTER INSERT
  ON public.platform_admin_support_tickets
  FOR EACH ROW
  WHEN (NEW.business_support_request_id IS NOT NULL)
  EXECUTE FUNCTION public.platform_admin_sync_business_support_ticket();
CREATE TRIGGER platform_admin_sync_business_support_ticket_updated
  AFTER UPDATE OF status, priority, assigned_admin_user_id, first_response_due_at,
    resolution_due_at, first_response_at, resolved_at, closed_at, updated_at
  ON public.platform_admin_support_tickets
  FOR EACH ROW
  WHEN (NEW.business_support_request_id IS NOT NULL)
  EXECUTE FUNCTION public.platform_admin_sync_business_support_ticket();

CREATE OR REPLACE FUNCTION public.platform_admin_create_business_support_ticket()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ticket_category text;
BEGIN
  ticket_category := CASE NEW.topic
    WHEN 'Review Moderation & Trust Policy' THEN 'reviews_moderation'
    WHEN 'API & Webhook Integration' THEN 'integrations_technical'
    WHEN 'Billing & Plan Seats' THEN 'subscription_billing'
    WHEN 'Branch Verification' THEN 'verification'
    ELSE 'general'
  END;

  INSERT INTO public.platform_admin_support_tickets (
    source_type,
    business_support_request_id,
    workspace_id,
    requester_user_id,
    requester_name,
    requester_email,
    subject,
    initial_message,
    category,
    status,
    priority,
    created_at,
    updated_at
  )
  SELECT
    'business_support',
    NEW.id,
    NEW.workspace_id,
    NEW.owner_user_id,
    left(workspace.name, 160),
    NULL,
    NEW.subject,
    NEW.details,
    ticket_category,
    COALESCE(NEW.status, 'open'),
    COALESCE(NEW.priority, 'normal'),
    NEW.created_at,
    COALESCE(NEW.updated_at, NEW.created_at)
  FROM public.business_workspaces workspace
  WHERE workspace.id = NEW.workspace_id
  ON CONFLICT (business_support_request_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS platform_admin_create_business_support_ticket
  ON public.business_support_requests;
CREATE TRIGGER platform_admin_create_business_support_ticket
  AFTER INSERT ON public.business_support_requests
  FOR EACH ROW EXECUTE FUNCTION public.platform_admin_create_business_support_ticket();

INSERT INTO public.platform_admin_support_tickets (
  source_type,
  business_support_request_id,
  workspace_id,
  requester_user_id,
  requester_name,
  requester_email,
  subject,
  initial_message,
  category,
  status,
  priority,
  created_at,
  updated_at
)
SELECT
  'business_support',
  request.id,
  request.workspace_id,
  request.owner_user_id,
  left(workspace.name, 160),
  NULL,
  request.subject,
  request.details,
  CASE request.topic
    WHEN 'Review Moderation & Trust Policy' THEN 'reviews_moderation'
    WHEN 'API & Webhook Integration' THEN 'integrations_technical'
    WHEN 'Billing & Plan Seats' THEN 'subscription_billing'
    WHEN 'Branch Verification' THEN 'verification'
    ELSE 'general'
  END,
  COALESCE(request.status, 'open'),
  COALESCE(request.priority, 'normal'),
  request.created_at,
  COALESCE(request.updated_at, request.created_at)
FROM public.business_support_requests request
JOIN public.business_workspaces workspace ON workspace.id = request.workspace_id
ON CONFLICT (business_support_request_id) DO NOTHING;

INSERT INTO public.platform_admin_support_messages
  (ticket_id, sender_type, sender_name, visibility, body, created_at)
SELECT ticket.id, 'business', ticket.requester_name, 'public',
       ticket.initial_message, ticket.created_at
FROM public.platform_admin_support_tickets ticket
WHERE ticket.source_type = 'business_support'
  AND NOT EXISTS (
    SELECT 1
    FROM public.platform_admin_support_messages message
    WHERE message.ticket_id = ticket.id
      AND message.body = ticket.initial_message
      AND message.created_at = ticket.created_at
  )
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.platform_admin_support_create_initial_message()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.platform_admin_support_messages
    (ticket_id, sender_type, sender_name, visibility, body, created_at)
  VALUES (
    NEW.id,
    CASE NEW.source_type WHEN 'consumer_enquiry' THEN 'consumer' ELSE 'business' END,
    NEW.requester_name,
    'public',
    NEW.initial_message,
    NEW.created_at
  );
  INSERT INTO public.platform_admin_support_events
    (ticket_id, actor_type, actor_user_id, event_type, to_status, reason)
  VALUES (NEW.id, 'system', NEW.requester_user_id, 'ticket_created', NEW.status, 'Ticket created.');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS platform_admin_support_ticket_created
  ON public.platform_admin_support_tickets;
CREATE TRIGGER platform_admin_support_ticket_created
  AFTER INSERT ON public.platform_admin_support_tickets
  FOR EACH ROW EXECUTE FUNCTION public.platform_admin_support_create_initial_message();

INSERT INTO public.platform_admin_support_events
  (ticket_id, actor_type, actor_user_id, event_type, to_status, reason)
SELECT ticket.id, 'system', ticket.requester_user_id, 'ticket_imported', ticket.status,
       'Business support request imported into the shared support inbox.'
FROM public.platform_admin_support_tickets ticket
WHERE ticket.source_type = 'business_support'
  AND NOT EXISTS (
    SELECT 1 FROM public.platform_admin_support_events event
    WHERE event.ticket_id = ticket.id
  );
