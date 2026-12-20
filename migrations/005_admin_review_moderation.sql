DO $$
DECLARE
  missing_tables text[];
BEGIN
  SELECT array_agg(required.table_name)
  INTO missing_tables
  FROM unnest(ARRAY[
    'reviews',
    'companies',
    'business_reviews',
    'business_workspaces',
    'review_disputes',
    'review_responses',
    'platform_admin_audit_logs'
  ]) AS required(table_name)
  WHERE to_regclass('public.' || required.table_name) IS NULL;

  IF missing_tables IS NOT NULL THEN
    RAISE EXCEPTION
      'Review moderation migration requires existing platform tables: %',
      array_to_string(missing_tables, ', ');
  END IF;
END $$;

ALTER TABLE public.reviews
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'published';
ALTER TABLE public.reviews
  DROP CONSTRAINT IF EXISTS reviews_moderation_status_check;
ALTER TABLE public.reviews
  ADD CONSTRAINT reviews_moderation_status_check
  CHECK (moderation_status IN ('pending', 'published', 'reported', 'restricted', 'removed'));

ALTER TABLE public.business_reviews
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'published';
UPDATE public.business_reviews
SET moderation_status = CASE status
  WHEN 'pending' THEN 'pending'
  WHEN 'hidden' THEN 'removed'
  ELSE 'published'
END
WHERE moderation_status = 'published' AND status <> 'published';
ALTER TABLE public.business_reviews
  DROP CONSTRAINT IF EXISTS business_reviews_moderation_status_check;
ALTER TABLE public.business_reviews
  ADD CONSTRAINT business_reviews_moderation_status_check
  CHECK (moderation_status IN ('pending', 'published', 'reported', 'restricted', 'removed'));

CREATE INDEX IF NOT EXISTS reviews_admin_moderation_idx
  ON public.reviews(moderation_status, created_at DESC);
CREATE INDEX IF NOT EXISTS business_reviews_admin_moderation_idx
  ON public.business_reviews(moderation_status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.platform_admin_moderation_categories (
  category_key text PRIMARY KEY CHECK (char_length(category_key) BETWEEN 2 AND 80),
  label text NOT NULL CHECK (char_length(label) BETWEEN 2 AND 160),
  guideline_reference text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  updated_by text NOT NULL DEFAULT 'system',
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.platform_admin_moderation_categories (category_key, label, updated_by)
VALUES
  ('fake_experience', 'Fake or fabricated experience', 'system'),
  ('spam_promotion', 'Spam or promotional content', 'system'),
  ('harassment_abuse', 'Harassment or abusive language', 'system'),
  ('private_information', 'Personal or confidential information', 'system'),
  ('conflict_of_interest', 'Conflict of interest', 'system'),
  ('incentivized_manipulated', 'Incentivised or manipulated review', 'system'),
  ('irrelevant_content', 'Irrelevant content', 'system'),
  ('copyright_violation', 'Copyright violation', 'system'),
  ('impersonation', 'Impersonation', 'system'),
  ('other_violation', 'Other guideline violation', 'system')
ON CONFLICT (category_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.platform_admin_moderation_policy_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  version integer NOT NULL UNIQUE CHECK (version > 0),
  title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  policy_text text NOT NULL CHECK (char_length(policy_text) BETWEEN 20 AND 20000),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  activated_by text,
  activated_at timestamptz,
  CHECK ((status = 'active') = (activated_at IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS platform_admin_one_active_moderation_policy_uidx
  ON public.platform_admin_moderation_policy_versions(status)
  WHERE status = 'active';

INSERT INTO public.platform_admin_moderation_policy_versions
  (version, title, policy_text, status, created_by, activated_by, activated_at)
VALUES
  (1, 'VERITY review independence principles',
   'A review is not removable because it is negative. Paid plans and business payments do not affect moderation priority or outcome. Reports and automated indicators are investigation signals, not proof of a violation. Moderators must not rewrite customer review text or ratings. Restrictions and removals require a recorded policy reason and supporting evidence.',
   'active', 'system', 'system', now())
ON CONFLICT (version) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.platform_admin_moderation_reason_templates (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  template_key text NOT NULL UNIQUE CHECK (char_length(template_key) BETWEEN 2 AND 80),
  label text NOT NULL CHECK (char_length(label) BETWEEN 2 AND 160),
  body text NOT NULL CHECK (char_length(body) BETWEEN 5 AND 2000),
  active boolean NOT NULL DEFAULT true,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.platform_admin_moderation_reason_templates (template_key, label, body, updated_by)
VALUES
  ('retain', 'Retain review', 'The available information does not establish a policy violation; the review remains visible.', 'system'),
  ('insufficient_evidence', 'Insufficient evidence', 'The report does not include sufficient evidence to establish a policy violation.', 'system'),
  ('policy_violation', 'Policy violation', 'The cited content violates the referenced review policy. The affected content is limited to the scope described in this decision.', 'system'),
  ('restore', 'Restore content', 'The review was restored because the available information does not support continued restriction.', 'system')
ON CONFLICT (template_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.platform_admin_review_reports (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  review_source text NOT NULL CHECK (review_source IN ('consumer', 'business')),
  target_type text NOT NULL DEFAULT 'review'
    CHECK (target_type IN ('review', 'response', 'media', 'question', 'answer')),
  target_id text NOT NULL,
  reporter_type text NOT NULL CHECK (reporter_type IN ('customer', 'business', 'administrator')),
  reporter_user_id text,
  category_key text NOT NULL REFERENCES public.platform_admin_moderation_categories(category_key),
  details text NOT NULL CHECK (char_length(details) BETWEEN 10 AND 5000),
  status text NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted', 'under_review', 'dismissed', 'resolved', 'escalated')),
  legacy_dispute_id bigint UNIQUE REFERENCES public.review_disputes(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_admin_review_reports_queue_idx
  ON public.platform_admin_review_reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS platform_admin_review_reports_target_idx
  ON public.platform_admin_review_reports(review_source, target_type, target_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.platform_admin_moderation_cases (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  report_id bigint UNIQUE REFERENCES public.platform_admin_review_reports(id) ON DELETE SET NULL,
  review_source text NOT NULL CHECK (review_source IN ('consumer', 'business')),
  target_type text NOT NULL CHECK (target_type IN ('review', 'response', 'media', 'question', 'answer')),
  target_id text NOT NULL,
  category_key text NOT NULL REFERENCES public.platform_admin_moderation_categories(category_key),
  indicator text NOT NULL DEFAULT 'reported'
    CHECK (indicator IN ('reported', 'duplicate_content', 'high_frequency', 'rating_pattern', 'evidence_reuse', 'conflict_of_interest', 'manual')),
  evidence text NOT NULL DEFAULT '' CHECK (char_length(evidence) <= 5000),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'under_review', 'escalated', 'completed')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  assigned_admin_user_id text,
  due_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS platform_admin_moderation_cases_queue_idx
  ON public.platform_admin_moderation_cases(status, priority, created_at DESC);
CREATE INDEX IF NOT EXISTS platform_admin_moderation_cases_assignment_idx
  ON public.platform_admin_moderation_cases(assigned_admin_user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS platform_admin_moderation_cases_target_idx
  ON public.platform_admin_moderation_cases(review_source, target_type, target_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.platform_admin_moderation_decisions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id bigint REFERENCES public.platform_admin_moderation_cases(id) ON DELETE SET NULL,
  review_source text NOT NULL CHECK (review_source IN ('consumer', 'business')),
  target_type text NOT NULL CHECK (target_type IN ('review', 'response', 'media', 'question', 'answer')),
  target_id text NOT NULL,
  action text NOT NULL CHECK (action IN (
    'retain', 'dismiss_report', 'request_clarification', 'request_correction',
    'restrict', 'remove', 'restore', 'escalate'
  )),
  previous_status text NOT NULL,
  new_status text NOT NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 5000),
  public_explanation text NOT NULL DEFAULT '' CHECK (char_length(public_explanation) <= 2000),
  policy_version_id bigint REFERENCES public.platform_admin_moderation_policy_versions(id),
  actor_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_admin_moderation_decisions_target_idx
  ON public.platform_admin_moderation_decisions(review_source, target_type, target_id, created_at DESC);
CREATE INDEX IF NOT EXISTS platform_admin_moderation_decisions_case_idx
  ON public.platform_admin_moderation_decisions(case_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.platform_admin_block_moderation_decision_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Moderation decision history is append-only.';
END;
$$;

DROP TRIGGER IF EXISTS platform_admin_moderation_decisions_immutable
  ON public.platform_admin_moderation_decisions;
CREATE TRIGGER platform_admin_moderation_decisions_immutable
  BEFORE UPDATE OR DELETE ON public.platform_admin_moderation_decisions
  FOR EACH ROW EXECUTE FUNCTION public.platform_admin_block_moderation_decision_mutation();

CREATE TABLE IF NOT EXISTS public.platform_admin_review_internal_notes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  review_source text NOT NULL CHECK (review_source IN ('consumer', 'business')),
  review_id text NOT NULL,
  author_user_id text NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_admin_review_internal_notes_target_idx
  ON public.platform_admin_review_internal_notes(review_source, review_id, created_at DESC);

INSERT INTO public.platform_admin_review_reports (
  review_source, target_type, target_id, reporter_type, reporter_user_id,
  category_key, details, status, legacy_dispute_id, created_at, updated_at
)
SELECT 'business', 'review', dispute.review_id::text, 'business', dispute.reporter_user_id,
       CASE lower(dispute.reason)
         WHEN 'fake' THEN 'fake_experience'
         WHEN 'fake_or_fabricated' THEN 'fake_experience'
         WHEN 'spam' THEN 'spam_promotion'
         WHEN 'spam_or_fake_engagement' THEN 'spam_promotion'
         WHEN 'harassment' THEN 'harassment_abuse'
         WHEN 'hate_speech' THEN 'harassment_abuse'
         WHEN 'personal_information' THEN 'private_information'
         WHEN 'private_information' THEN 'private_information'
         WHEN 'conflict_of_interest' THEN 'conflict_of_interest'
         WHEN 'incentivized' THEN 'incentivized_manipulated'
         WHEN 'incentivised' THEN 'incentivized_manipulated'
         WHEN 'irrelevant' THEN 'irrelevant_content'
         WHEN 'copyright' THEN 'copyright_violation'
         WHEN 'impersonation' THEN 'impersonation'
         ELSE 'other_violation'
       END,
       dispute.details,
       CASE
         WHEN dispute.status = 'under_review' THEN 'under_review'
         WHEN dispute.status = 'decision_removed' THEN 'resolved'
         WHEN dispute.status = 'decision_upheld' THEN 'dismissed'
         WHEN dispute.status = 'appeal_submitted' THEN 'escalated'
         ELSE 'submitted'
       END,
       dispute.id, dispute.created_at, dispute.updated_at
FROM public.review_disputes dispute
ON CONFLICT (legacy_dispute_id) DO NOTHING;

INSERT INTO public.platform_admin_moderation_cases (
  report_id, review_source, target_type, target_id, category_key, indicator,
  status, priority, created_at, updated_at, completed_at
)
SELECT report.id, report.review_source, report.target_type, report.target_id,
       report.category_key, 'reported',
       CASE report.status
         WHEN 'under_review' THEN 'under_review'
         WHEN 'escalated' THEN 'escalated'
         WHEN 'dismissed' THEN 'completed'
         WHEN 'resolved' THEN 'completed'
         ELSE 'pending'
       END,
       'normal', report.created_at, report.updated_at,
       CASE WHEN report.status IN ('dismissed', 'resolved') THEN report.updated_at ELSE NULL END
FROM public.platform_admin_review_reports report
WHERE report.legacy_dispute_id IS NOT NULL
ON CONFLICT (report_id) DO NOTHING;
