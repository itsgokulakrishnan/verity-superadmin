DO $$
DECLARE
  missing_tables text[];
BEGIN
  SELECT array_agg(required.table_name)
  INTO missing_tables
  FROM unnest(ARRAY[
    'review_disputes',
    'business_reviews',
    'business_verifications',
    'business_account_appeals',
    'business_account_appeal_history',
    'customer_issues',
    'customer_issue_events',
    'platform_admin_review_reports',
    'platform_admin_moderation_cases',
    'platform_admin_moderation_decisions',
    'platform_admin_audit_logs',
    'workspace_notifications'
  ]) AS required(table_name)
  WHERE to_regclass('public.' || required.table_name) IS NULL;

  IF missing_tables IS NOT NULL THEN
    RAISE EXCEPTION
      'Dispute and appeal migration requires existing platform tables: %',
      array_to_string(missing_tables, ', ');
  END IF;
END $$;

ALTER TABLE public.review_disputes
  ADD COLUMN IF NOT EXISTS admin_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS admin_priority text NOT NULL DEFAULT 'normal',
  ADD COLUMN IF NOT EXISTS admin_assigned_user_id text,
  ADD COLUMN IF NOT EXISTS admin_due_at timestamptz,
  ADD COLUMN IF NOT EXISTS appeal_status text,
  ADD COLUMN IF NOT EXISTS appeal_priority text NOT NULL DEFAULT 'normal',
  ADD COLUMN IF NOT EXISTS appeal_assigned_user_id text,
  ADD COLUMN IF NOT EXISTS appeal_due_at timestamptz,
  ADD COLUMN IF NOT EXISTS appeal_decision_reason text,
  ADD COLUMN IF NOT EXISTS appeal_reviewed_by text,
  ADD COLUMN IF NOT EXISTS appeal_reviewed_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.review_disputes'::regclass
      AND conname = 'review_disputes_admin_status_check'
  ) THEN
    ALTER TABLE public.review_disputes
      ADD CONSTRAINT review_disputes_admin_status_check
      CHECK (admin_status IN ('pending', 'investigating', 'awaiting_information', 'resolved', 'closed', 'escalated'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.review_disputes'::regclass
      AND conname = 'review_disputes_admin_priority_check'
  ) THEN
    ALTER TABLE public.review_disputes
      ADD CONSTRAINT review_disputes_admin_priority_check
      CHECK (admin_priority IN ('low', 'normal', 'high', 'urgent'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.review_disputes'::regclass
      AND conname = 'review_disputes_appeal_status_check'
  ) THEN
    ALTER TABLE public.review_disputes
      ADD CONSTRAINT review_disputes_appeal_status_check
      CHECK (appeal_status IS NULL OR appeal_status IN ('submitted', 'under_review', 'awaiting_information', 'approved', 'rejected', 'escalated'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.review_disputes'::regclass
      AND conname = 'review_disputes_appeal_priority_check'
  ) THEN
    ALTER TABLE public.review_disputes
      ADD CONSTRAINT review_disputes_appeal_priority_check
      CHECK (appeal_priority IN ('low', 'normal', 'high', 'urgent'));
  END IF;
END $$;

UPDATE public.review_disputes
SET admin_status = CASE status
  WHEN 'under_review' THEN 'investigating'
  WHEN 'decision_upheld' THEN 'resolved'
  WHEN 'decision_removed' THEN 'resolved'
  WHEN 'appeal_submitted' THEN 'investigating'
  ELSE 'pending'
END,
appeal_status = CASE WHEN status = 'appeal_submitted' THEN 'submitted' ELSE appeal_status END
WHERE admin_status = 'pending' OR (status = 'appeal_submitted' AND appeal_status IS NULL);

CREATE INDEX IF NOT EXISTS review_disputes_admin_queue_idx
  ON public.review_disputes(admin_status, admin_priority, created_at DESC);
CREATE INDEX IF NOT EXISTS review_disputes_appeal_queue_idx
  ON public.review_disputes(appeal_status, appeal_priority, created_at DESC)
  WHERE appeal_status IS NOT NULL;

ALTER TABLE public.business_account_appeals
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal',
  ADD COLUMN IF NOT EXISTS due_at timestamptz,
  ADD COLUMN IF NOT EXISTS original_decision_by text,
  ADD COLUMN IF NOT EXISTS original_decision_audit_id bigint,
  ADD COLUMN IF NOT EXISTS original_decision_action text,
  ADD COLUMN IF NOT EXISTS independent_reviewer_user_id text;

DO $$
BEGIN
  ALTER TABLE public.business_account_appeals
    DROP CONSTRAINT IF EXISTS business_account_appeals_status_check;
  ALTER TABLE public.business_account_appeals
    ADD CONSTRAINT business_account_appeals_status_check
    CHECK (status IN ('submitted', 'under_review', 'awaiting_information', 'escalated', 'approved', 'rejected'));
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.business_account_appeals'::regclass
      AND conname = 'business_account_appeals_priority_check'
  ) THEN
    ALTER TABLE public.business_account_appeals
      ADD CONSTRAINT business_account_appeals_priority_check
      CHECK (priority IN ('low', 'normal', 'high', 'urgent'));
  END IF;
END $$;

UPDATE public.business_account_appeals appeal
SET original_decision_by = decision.actor_user_id,
    original_decision_audit_id = decision.id,
    original_decision_action = decision.action
FROM public.business_workspaces workspace
JOIN LATERAL (
  SELECT id FROM public.companies
  WHERE workspace_id = workspace.id
  ORDER BY id LIMIT 1
) company ON true
JOIN LATERAL (
  SELECT audit.id, audit.actor_user_id, audit.action
  FROM public.platform_admin_audit_logs audit
  WHERE audit.resource = 'business'
    AND audit.metadata->>'companyId' = company.id::text
    AND audit.action IN ('business.account.suspended', 'business.account.archived')
  ORDER BY audit.created_at DESC LIMIT 1
) decision ON true
WHERE appeal.workspace_id = workspace.id
  AND appeal.original_decision_audit_id IS NULL;

CREATE INDEX IF NOT EXISTS business_account_appeals_queue_idx
  ON public.business_account_appeals(status, priority, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS business_verifications_workspace_id_id_uidx
  ON public.business_verifications(workspace_id, id);

CREATE TABLE IF NOT EXISTS public.business_verification_appeals (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL REFERENCES public.business_workspaces(id) ON DELETE CASCADE,
  verification_id bigint NOT NULL,
  requester_user_id text NOT NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 2000),
  status text NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted', 'under_review', 'awaiting_information', 'approved', 'rejected', 'escalated')),
  priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  assigned_admin_user_id text,
  decision_reason text,
  reviewed_by text,
  reviewed_at timestamptz,
  due_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, verification_id)
    REFERENCES public.business_verifications(workspace_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS business_verification_appeals_one_open_per_request_uidx
  ON public.business_verification_appeals(verification_id)
  WHERE status IN ('submitted', 'under_review', 'awaiting_information', 'escalated');
CREATE INDEX IF NOT EXISTS business_verification_appeals_queue_idx
  ON public.business_verification_appeals(status, priority, created_at DESC);

CREATE TABLE IF NOT EXISTS public.business_verification_appeal_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  appeal_id bigint NOT NULL REFERENCES public.business_verification_appeals(id) ON DELETE RESTRICT,
  actor_user_id text NOT NULL,
  event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 2 AND 80),
  from_status text,
  to_status text,
  reason text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 5000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS business_verification_appeal_history_created_idx
  ON public.business_verification_appeal_history(appeal_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.platform_admin_appeal_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  appeal_type text NOT NULL
    CHECK (appeal_type IN ('review_dispute', 'business_account', 'business_verification')),
  appeal_id bigint NOT NULL,
  actor_user_id text NOT NULL,
  event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 2 AND 80),
  from_status text,
  to_status text,
  reason text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 5000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_admin_appeal_events_target_idx
  ON public.platform_admin_appeal_events(appeal_type, appeal_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.platform_admin_dispute_notes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dispute_id bigint NOT NULL,
  author_user_id text NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_admin_dispute_notes_target_idx
  ON public.platform_admin_dispute_notes(dispute_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS customer_issues_workspace_id_id_uidx
  ON public.customer_issues(workspace_id, id);

CREATE TABLE IF NOT EXISTS public.platform_admin_customer_issue_cases (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL REFERENCES public.business_workspaces(id) ON DELETE CASCADE,
  issue_id bigint NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'investigating', 'awaiting_information', 'resolved', 'closed', 'escalated')),
  priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  assigned_admin_user_id text,
  due_at timestamptz,
  created_by text NOT NULL DEFAULT 'system',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (issue_id),
  FOREIGN KEY (workspace_id, issue_id)
    REFERENCES public.customer_issues(workspace_id, id) ON DELETE CASCADE
);

INSERT INTO public.platform_admin_customer_issue_cases
  (workspace_id, issue_id, status, priority, due_at, created_by)
SELECT issue.workspace_id,
       issue.id,
       CASE issue.status
         WHEN 'in_progress' THEN 'investigating'
         WHEN 'awaiting_customer' THEN 'awaiting_information'
         WHEN 'resolved' THEN 'resolved'
         WHEN 'reopened' THEN 'investigating'
         WHEN 'escalated' THEN 'escalated'
         ELSE 'pending'
       END,
       CASE issue.priority WHEN 'medium' THEN 'normal' ELSE issue.priority END,
       issue.due_at,
       'system:migration'
FROM public.customer_issues issue
ON CONFLICT (issue_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.platform_admin_create_customer_issue_case()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.platform_admin_customer_issue_cases
    (workspace_id, issue_id, status, priority, due_at, created_by)
  VALUES (
    NEW.workspace_id,
    NEW.id,
    CASE NEW.status
      WHEN 'in_progress' THEN 'investigating'
      WHEN 'awaiting_customer' THEN 'awaiting_information'
      WHEN 'resolved' THEN 'resolved'
      WHEN 'reopened' THEN 'investigating'
      WHEN 'escalated' THEN 'escalated'
      ELSE 'pending'
    END,
    CASE NEW.priority WHEN 'medium' THEN 'normal' ELSE NEW.priority END,
    NEW.due_at,
    'system:business_issue'
  )
  ON CONFLICT (issue_id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS platform_admin_customer_issue_case_created
  ON public.customer_issues;
CREATE TRIGGER platform_admin_customer_issue_case_created
  AFTER INSERT ON public.customer_issues
  FOR EACH ROW EXECUTE FUNCTION public.platform_admin_create_customer_issue_case();

CREATE INDEX IF NOT EXISTS platform_admin_customer_issue_cases_queue_idx
  ON public.platform_admin_customer_issue_cases(status, priority, created_at DESC);
CREATE INDEX IF NOT EXISTS platform_admin_customer_issue_cases_assignment_idx
  ON public.platform_admin_customer_issue_cases(assigned_admin_user_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.platform_admin_customer_issue_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id bigint NOT NULL REFERENCES public.platform_admin_customer_issue_cases(id) ON DELETE RESTRICT,
  actor_user_id text NOT NULL,
  event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 2 AND 80),
  from_status text,
  to_status text,
  reason text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 5000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_admin_customer_issue_events_case_idx
  ON public.platform_admin_customer_issue_events(case_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.platform_admin_block_case_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Administrative case history is append-only.';
END;
$$;

DROP TRIGGER IF EXISTS platform_admin_customer_issue_events_immutable
  ON public.platform_admin_customer_issue_events;
CREATE TRIGGER platform_admin_customer_issue_events_immutable
  BEFORE UPDATE OR DELETE ON public.platform_admin_customer_issue_events
  FOR EACH ROW EXECUTE FUNCTION public.platform_admin_block_case_event_mutation();

DROP TRIGGER IF EXISTS platform_admin_appeal_events_immutable
  ON public.platform_admin_appeal_events;
CREATE TRIGGER platform_admin_appeal_events_immutable
  BEFORE UPDATE OR DELETE ON public.platform_admin_appeal_events
  FOR EACH ROW EXECUTE FUNCTION public.platform_admin_block_case_event_mutation();

DROP TRIGGER IF EXISTS business_verification_appeal_history_immutable
  ON public.business_verification_appeal_history;
CREATE TRIGGER business_verification_appeal_history_immutable
  BEFORE UPDATE OR DELETE ON public.business_verification_appeal_history
  FOR EACH ROW EXECUTE FUNCTION public.platform_admin_block_case_event_mutation();

DROP TRIGGER IF EXISTS platform_admin_dispute_notes_immutable
  ON public.platform_admin_dispute_notes;
CREATE TRIGGER platform_admin_dispute_notes_immutable
  BEFORE UPDATE OR DELETE ON public.platform_admin_dispute_notes
  FOR EACH ROW EXECUTE FUNCTION public.platform_admin_block_case_event_mutation();
