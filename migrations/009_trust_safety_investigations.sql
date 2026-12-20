DO $$
DECLARE
  missing_tables text[];
BEGIN
  SELECT array_agg(required.table_name)
  INTO missing_tables
  FROM unnest(ARRAY[
    'platform_admin_reviewer_investigations',
    'business_workspaces',
    'business_customers',
    'business_reviews',
    'reviews',
    'review_campaigns',
    'review_invitations',
    'purchase_verifications',
    'business_verifications',
    'platform_admin_moderation_cases',
    'platform_admin_moderation_decisions',
    'platform_admin_audit_logs',
    'platform_admin_memberships',
    'companies'
  ]) AS required(table_name)
  WHERE to_regclass('public.' || required.table_name) IS NULL;

  IF missing_tables IS NOT NULL THEN
    RAISE EXCEPTION
      'Trust and safety migration requires existing platform tables: %',
      array_to_string(missing_tables, ', ');
  END IF;
  IF to_regclass('public.business_customers_workspace_id_id_uidx') IS NULL THEN
    RAISE EXCEPTION
      'Trust and safety migration requires workspace-scoped customer identity.';
  END IF;
END $$;

ALTER TABLE public.platform_admin_reviewer_investigations
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal',
  ADD COLUMN IF NOT EXISTS assigned_admin_user_id text,
  ADD COLUMN IF NOT EXISTS due_at timestamptz;

ALTER TABLE public.platform_admin_reviewer_investigations
  DROP CONSTRAINT IF EXISTS platform_admin_reviewer_investigations_status_check,
  DROP CONSTRAINT IF EXISTS platform_admin_reviewer_investigations_indicator_check,
  DROP CONSTRAINT IF EXISTS platform_admin_reviewer_investigations_priority_check;

ALTER TABLE public.platform_admin_reviewer_investigations
  ADD CONSTRAINT platform_admin_reviewer_investigations_status_check
    CHECK (status IN ('open', 'under_review', 'awaiting_information', 'escalated',
      'resolved', 'dismissed', 'closed')),
  ADD CONSTRAINT platform_admin_reviewer_investigations_indicator_check
    CHECK (indicator IN ('duplicate_content', 'high_frequency', 'manual_report', 'other',
      'rating_pattern', 'coordinated_campaign', 'evidence_reuse', 'conflict_of_interest',
      'invitation_pattern', 'incentive_signal', 'repeated_policy_violations')),
  ADD CONSTRAINT platform_admin_reviewer_investigations_priority_check
    CHECK (priority IN ('low', 'normal', 'high', 'urgent'));

CREATE INDEX IF NOT EXISTS platform_admin_reviewer_investigations_assignment_idx
  ON public.platform_admin_reviewer_investigations(assigned_admin_user_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.platform_admin_trust_investigations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subject_type text NOT NULL CHECK (subject_type IN ('business', 'customer')),
  workspace_id bigint REFERENCES public.business_workspaces(id) ON DELETE RESTRICT,
  company_slug text REFERENCES public.companies(slug) ON DELETE RESTRICT,
  customer_id bigint,
  status text NOT NULL DEFAULT 'open' CHECK (
    status IN ('open', 'investigating', 'awaiting_information', 'escalated', 'resolved', 'dismissed')
  ),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  assigned_admin_user_id text,
  due_at timestamptz,
  summary text NOT NULL CHECK (char_length(btrim(summary)) BETWEEN 5 AND 1000),
  indicators jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(indicators) = 'array'),
  resolution text CHECK (resolution IS NULL OR char_length(resolution) BETWEEN 5 AND 5000),
  opened_by text NOT NULL,
  updated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (subject_type = 'business' AND customer_id IS NULL
      AND ((workspace_id IS NOT NULL AND company_slug IS NULL)
        OR (workspace_id IS NULL AND company_slug IS NOT NULL)))
    OR (subject_type = 'customer' AND workspace_id IS NOT NULL
      AND company_slug IS NULL AND customer_id IS NOT NULL)
  ),
  FOREIGN KEY (workspace_id, customer_id)
    REFERENCES public.business_customers(workspace_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS platform_admin_trust_investigations_queue_idx
  ON public.platform_admin_trust_investigations(status, priority, created_at DESC);
CREATE INDEX IF NOT EXISTS platform_admin_trust_investigations_assignment_idx
  ON public.platform_admin_trust_investigations(assigned_admin_user_id, status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS platform_admin_trust_investigations_active_subject_uidx
  ON public.platform_admin_trust_investigations(
    subject_type, COALESCE(workspace_id, 0), COALESCE(customer_id, 0), COALESCE(company_slug, '')
  )
  WHERE status IN ('open', 'investigating', 'awaiting_information', 'escalated');

CREATE TABLE IF NOT EXISTS public.platform_admin_trust_investigation_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reviewer_investigation_id bigint REFERENCES public.platform_admin_reviewer_investigations(id) ON DELETE RESTRICT,
  entity_investigation_id bigint REFERENCES public.platform_admin_trust_investigations(id) ON DELETE RESTRICT,
  actor_user_id text NOT NULL,
  event_type text NOT NULL CHECK (event_type IN (
    'created', 'assigned', 'status_changed', 'priority_changed', 'note_added',
    'signal_attached', 'false_positive_dismissed', 'escalated'
  )),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 5000),
  changes jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(changes) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((reviewer_investigation_id IS NOT NULL) <> (entity_investigation_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS platform_admin_trust_investigation_events_reviewer_idx
  ON public.platform_admin_trust_investigation_events(reviewer_investigation_id, created_at DESC)
  WHERE reviewer_investigation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS platform_admin_trust_investigation_events_entity_idx
  ON public.platform_admin_trust_investigation_events(entity_investigation_id, created_at DESC)
  WHERE entity_investigation_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.platform_admin_block_trust_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Trust investigation and rule history is append-only.';
END;
$$;

DROP TRIGGER IF EXISTS platform_admin_trust_investigation_events_immutable
  ON public.platform_admin_trust_investigation_events;
CREATE TRIGGER platform_admin_trust_investigation_events_immutable
  BEFORE UPDATE OR DELETE ON public.platform_admin_trust_investigation_events
  FOR EACH ROW EXECUTE FUNCTION public.platform_admin_block_trust_event_mutation();

CREATE TABLE IF NOT EXISTS public.platform_admin_trust_rules (
  rule_key text PRIMARY KEY CHECK (rule_key ~ '^[a-z][a-z0-9_]{2,79}$'),
  title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  description text NOT NULL CHECK (char_length(description) BETWEEN 10 AND 1000),
  enabled boolean NOT NULL DEFAULT true,
  severity text NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high')),
  thresholds jsonb NOT NULL CHECK (jsonb_typeof(thresholds) = 'object'),
  data_source text NOT NULL CHECK (char_length(data_source) BETWEEN 3 AND 240),
  unavailable_reason text,
  manual_review_required boolean NOT NULL DEFAULT true CHECK (manual_review_required),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.platform_admin_trust_rule_versions (
  rule_key text NOT NULL REFERENCES public.platform_admin_trust_rules(rule_key) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  enabled boolean NOT NULL,
  severity text NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
  thresholds jsonb NOT NULL CHECK (jsonb_typeof(thresholds) = 'object'),
  changed_by text NOT NULL,
  change_reason text NOT NULL CHECK (char_length(btrim(change_reason)) BETWEEN 5 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (rule_key, version)
);

CREATE OR REPLACE FUNCTION public.platform_admin_block_trust_rule_version_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Trust rule version history is append-only.';
END;
$$;

DROP TRIGGER IF EXISTS platform_admin_trust_rule_versions_immutable
  ON public.platform_admin_trust_rule_versions;
CREATE TRIGGER platform_admin_trust_rule_versions_immutable
  BEFORE UPDATE OR DELETE ON public.platform_admin_trust_rule_versions
  FOR EACH ROW EXECUTE FUNCTION public.platform_admin_block_trust_rule_version_mutation();

CREATE TABLE IF NOT EXISTS public.platform_admin_trust_signal_reviews (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rule_key text NOT NULL REFERENCES public.platform_admin_trust_rules(rule_key) ON DELETE RESTRICT,
  signal_fingerprint text NOT NULL CHECK (signal_fingerprint ~ '^[a-f0-9]{32}$'),
  subject_type text NOT NULL CHECK (subject_type IN ('review', 'business', 'customer')),
  subject_key text NOT NULL CHECK (char_length(subject_key) BETWEEN 1 AND 160),
  status text NOT NULL DEFAULT 'unreviewed' CHECK (
    status IN ('unreviewed', 'investigating', 'false_positive', 'resolved')
  ),
  reviewer_investigation_id bigint REFERENCES public.platform_admin_reviewer_investigations(id) ON DELETE RESTRICT,
  entity_investigation_id bigint REFERENCES public.platform_admin_trust_investigations(id) ON DELETE RESTRICT,
  review_reason text,
  reviewed_by text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (signal_fingerprint),
  CHECK (NOT (reviewer_investigation_id IS NOT NULL AND entity_investigation_id IS NOT NULL)),
  CHECK ((status = 'unreviewed') OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)),
  CHECK (review_reason IS NULL OR char_length(review_reason) BETWEEN 5 AND 2000)
);

CREATE INDEX IF NOT EXISTS platform_admin_trust_signal_reviews_rule_status_idx
  ON public.platform_admin_trust_signal_reviews(rule_key, status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.platform_admin_trust_transparency_reports (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  period_start date NOT NULL,
  period_end date NOT NULL,
  metrics jsonb NOT NULL CHECK (jsonb_typeof(metrics) = 'object'),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  generated_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_by text,
  published_at timestamptz,
  CHECK (period_end >= period_start),
  CHECK ((status = 'published') = (published_at IS NOT NULL AND published_by IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS platform_admin_trust_transparency_reports_created_idx
  ON public.platform_admin_trust_transparency_reports(created_at DESC);

INSERT INTO public.platform_admin_trust_rules
  (rule_key, title, description, enabled, severity, thresholds, data_source, unavailable_reason)
VALUES
  ('duplicate_content', 'Duplicate review content', 'Find exact normalized text reused across published consumer and business reviews. Similarity is a signal, not proof.', true, 'medium', '{"minimum_count":2}'::jsonb, 'Published review title and body fingerprints', NULL),
  ('high_frequency', 'Unusual review frequency', 'Find repeated submissions using the same display name within a short window; display names do not prove account identity.', true, 'medium', '{"minimum_count":6,"window_hours":24}'::jsonb, 'Published review timestamps and display names', NULL),
  ('rating_shift', 'Sudden rating fluctuation', 'Compare recent business review ratings with the preceding baseline when both periods have enough records.', true, 'high', '{"minimum_recent_count":5,"window_days":3,"minimum_delta":1.5,"minimum_baseline_count":5}'::jsonb, 'Published review ratings and timestamps', NULL),
  ('coordinated_activity', 'Potential coordinated review activity', 'Find a burst of distinct display names reviewing the same business in a short time window; names are not verified identities.', true, 'high', '{"minimum_reviews":5,"minimum_reviewers":4,"window_minutes":60}'::jsonb, 'Published review timestamps, display names and business references', NULL),
  ('purchase_reuse', 'Repeated purchase verification reference', 'Find the same order associated with multiple verified business reviews. This does not inspect private evidence files.', true, 'medium', '{"minimum_reviews":2}'::jsonb, 'Purchase verification order and review references', NULL),
  ('business_relationship', 'Repeated reviewer-business relationship', 'Find a linked business customer account reviewing the same business repeatedly in a short window; this may be legitimate.', true, 'low', '{"minimum_reviews":3,"window_days":30}'::jsonb, 'Workspace-scoped customer IDs and published business reviews', NULL),
  ('invitation_pattern', 'Unusual invitation conversion', 'Find unusually high campaign invitation-to-review conversion rates for human review; conversion alone does not establish gating.', true, 'medium', '{"minimum_invitations":10,"minimum_reviews":6,"minimum_conversion_rate":0.6}'::jsonb, 'Campaign invitation statuses and linked reviews', NULL),
  ('incentivized_campaign', 'Incentive-related campaign configuration', 'Find review-linked campaign settings with explicit incentive-related keys; this is not a finding of policy violation.', true, 'high', '{"minimum_reviews":1}'::jsonb, 'Review-linked campaign setting keys only', NULL),
  ('repeated_policy_violations', 'Repeated upheld moderation actions', 'Find businesses with repeated upheld review restrictions or removals; signals do not trigger account penalties.', true, 'high', '{"minimum_actions":3,"window_days":90}'::jsonb, 'Moderation decision history and business review references', NULL),
  ('evidence_reuse', 'Repeated evidence fingerprint', 'Evidence-file fingerprint checks require secure storage, malware scanning and retention health.', false, 'high', '{"minimum_objects":2}'::jsonb, 'Private evidence SHA-256 metadata; no file content', 'Disabled until secure evidence storage, scanning and retention pass health checks.')
ON CONFLICT (rule_key) DO NOTHING;

INSERT INTO public.platform_admin_trust_rule_versions
  (rule_key, version, enabled, severity, thresholds, changed_by, change_reason)
SELECT rule.rule_key, rule.version, rule.enabled, rule.severity, rule.thresholds,
       'system', 'Initial rule configuration for transparent manual-review signals.'
FROM public.platform_admin_trust_rules rule
WHERE NOT EXISTS (
  SELECT 1 FROM public.platform_admin_trust_rule_versions version
  WHERE version.rule_key = rule.rule_key AND version.version = rule.version
);
