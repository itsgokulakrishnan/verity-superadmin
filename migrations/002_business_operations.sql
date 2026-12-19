DO $$
DECLARE
  missing_tables text[];
BEGIN
  SELECT array_agg(required.table_name)
  INTO missing_tables
  FROM unnest(ARRAY[
    'companies',
    'business_profiles',
    'business_workspaces',
    'workspace_memberships',
    'workspace_notifications',
    'business_claims',
    'business_verifications'
  ]) AS required(table_name)
  WHERE to_regclass('public.' || required.table_name) IS NULL;

  IF missing_tables IS NOT NULL THEN
    RAISE EXCEPTION
      'Business operations migration requires existing platform tables: %',
      array_to_string(missing_tables, ', ');
  END IF;
END $$;

ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS workspace_id bigint,
  ADD COLUMN IF NOT EXISTS listing_status text NOT NULL DEFAULT 'published',
  ADD COLUMN IF NOT EXISTS business_email text,
  ADD COLUMN IF NOT EXISTS gstin text,
  ADD COLUMN IF NOT EXISTS created_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS verification_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS merged_into_company_id integer;

ALTER TABLE public.companies
  ALTER COLUMN created_at SET DEFAULT now(),
  ALTER COLUMN updated_at SET DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.companies'::regclass
      AND conname = 'companies_listing_status_check'
  ) THEN
    ALTER TABLE public.companies
      ADD CONSTRAINT companies_listing_status_check
      CHECK (listing_status IN ('published', 'hidden', 'archived', 'merged'));
  END IF;
  IF to_regclass('public.business_workspaces') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_constraint
       WHERE conrelid = 'public.companies'::regclass
         AND conname = 'companies_workspace_id_fkey'
     ) THEN
    ALTER TABLE public.companies
      ADD CONSTRAINT companies_workspace_id_fkey
      FOREIGN KEY (workspace_id) REFERENCES public.business_workspaces(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.companies'::regclass
      AND conname = 'companies_merged_into_company_id_fkey'
  ) THEN
    ALTER TABLE public.companies
      ADD CONSTRAINT companies_merged_into_company_id_fkey
      FOREIGN KEY (merged_into_company_id) REFERENCES public.companies(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS companies_admin_directory_idx
  ON public.companies(listing_status, claimed, verified, created_at DESC)
  WHERE is_sample = false;
CREATE INDEX IF NOT EXISTS companies_admin_workspace_idx
  ON public.companies(workspace_id)
  WHERE workspace_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS companies_admin_domain_idx
  ON public.companies(lower(domain))
  WHERE is_sample = false AND domain <> '';

CREATE TABLE IF NOT EXISTS company_listing_requests (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  business_name text NOT NULL CHECK (char_length(business_name) BETWEEN 2 AND 160),
  website text NOT NULL DEFAULT '' CHECK (char_length(website) <= 500),
  normalized_domain text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT '' CHECK (char_length(category) <= 160),
  location text NOT NULL DEFAULT '' CHECK (char_length(location) <= 200),
  contact_email text NOT NULL CHECK (char_length(contact_email) BETWEEN 3 AND 254),
  requester_name text NOT NULL DEFAULT '' CHECK (char_length(requester_name) <= 160),
  request_details text NOT NULL DEFAULT '' CHECK (char_length(request_details) <= 2000),
  possible_duplicate_company_id integer REFERENCES public.companies(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'under_review', 'approved', 'rejected', 'information_requested')),
  decision_reason text,
  decided_by text,
  decided_at timestamptz,
  accepted_company_id integer REFERENCES public.companies(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS company_listing_requests_pending_domain_uidx
  ON company_listing_requests(normalized_domain)
  WHERE status IN ('pending', 'under_review') AND normalized_domain <> '';
CREATE INDEX IF NOT EXISTS company_listing_requests_status_created_idx
  ON company_listing_requests(status, created_at DESC);

ALTER TABLE public.company_listing_requests
  ADD COLUMN IF NOT EXISTS possible_duplicate_company_id integer
    REFERENCES public.companies(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS company_listing_request_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id bigint NOT NULL REFERENCES company_listing_requests(id) ON DELETE CASCADE,
  actor_user_id text NOT NULL,
  event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 2 AND 80),
  from_status text,
  to_status text,
  reason text NOT NULL DEFAULT '',
  company_id integer REFERENCES public.companies(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS company_listing_request_history_request_created_idx
  ON company_listing_request_history(request_id, created_at DESC);

ALTER TABLE public.business_workspaces
  DROP CONSTRAINT IF EXISTS business_workspaces_status_check;
ALTER TABLE public.business_workspaces
  ADD CONSTRAINT business_workspaces_status_check
  CHECK (status IN ('active', 'suspended', 'archived', 'deleted'));

ALTER TABLE public.business_claims
  ADD COLUMN IF NOT EXISTS company_id integer,
  ADD COLUMN IF NOT EXISTS claimant_name text,
  ADD COLUMN IF NOT EXISTS claimant_email text,
  ADD COLUMN IF NOT EXISTS claimant_phone text,
  ADD COLUMN IF NOT EXISTS business_relationship text,
  ADD COLUMN IF NOT EXISTS assigned_admin_user_id text,
  ADD COLUMN IF NOT EXISTS reviewed_by text,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS decision_reason text,
  ADD COLUMN IF NOT EXISTS information_requested text;

UPDATE public.business_claims claim
SET company_id = company.id
FROM public.companies company
WHERE claim.company_id IS NULL
  AND claim.listing_reference = company.slug;

ALTER TABLE public.business_claims
  DROP CONSTRAINT IF EXISTS business_claims_status_check;
ALTER TABLE public.business_claims
  ADD CONSTRAINT business_claims_status_check
  CHECK (status IN (
    'submitted', 'under_review', 'approved', 'rejected', 'resubmitted',
    'information_requested', 'disputed', 'withdrawn', 'transferred'
  ));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.business_claims'::regclass
      AND conname = 'business_claims_company_id_fkey'
  ) THEN
    ALTER TABLE public.business_claims
      ADD CONSTRAINT business_claims_company_id_fkey
      FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS business_claims_company_status_idx
  ON public.business_claims(company_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS business_claims_assignee_status_idx
  ON public.business_claims(assigned_admin_user_id, status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS business_claims_one_open_per_requester_company_uidx
  ON public.business_claims(company_id, requester_user_id)
  WHERE status IN ('submitted', 'under_review', 'resubmitted', 'information_requested', 'disputed');

ALTER TABLE public.business_verifications
  ADD COLUMN IF NOT EXISTS assigned_admin_user_id text,
  ADD COLUMN IF NOT EXISTS reviewed_by text,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS decision_reason text,
  ADD COLUMN IF NOT EXISTS information_requested text,
  ADD COLUMN IF NOT EXISTS expires_at timestamptz;

ALTER TABLE public.business_verifications
  DROP CONSTRAINT IF EXISTS business_verifications_status_check;
ALTER TABLE public.business_verifications
  ADD CONSTRAINT business_verifications_status_check
  CHECK (status IN ('pending', 'submitted', 'under_review', 'information_requested', 'resubmitted', 'approved', 'rejected', 'expired'));

CREATE INDEX IF NOT EXISTS business_verifications_assignee_status_idx
  ON public.business_verifications(assigned_admin_user_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS business_claim_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  claim_id bigint NOT NULL REFERENCES public.business_claims(id) ON DELETE CASCADE,
  actor_user_id text,
  event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 2 AND 80),
  from_status text,
  to_status text,
  reason text NOT NULL DEFAULT '',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS business_claim_history_claim_created_idx
  ON business_claim_history(claim_id, created_at DESC);

CREATE TABLE IF NOT EXISTS business_verification_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  verification_id bigint NOT NULL REFERENCES public.business_verifications(id) ON DELETE CASCADE,
  actor_user_id text,
  event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 2 AND 80),
  from_status text,
  to_status text,
  reason text NOT NULL DEFAULT '',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS business_verification_history_created_idx
  ON business_verification_history(verification_id, created_at DESC);

CREATE TABLE IF NOT EXISTS business_verification_evidence (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  verification_id bigint NOT NULL REFERENCES public.business_verifications(id) ON DELETE CASCADE,
  private_object_key text NOT NULL,
  file_name text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 255),
  media_type text NOT NULL CHECK (
    media_type IN ('image/jpeg', 'image/png', 'application/pdf')
  ),
  sha256 text NOT NULL CHECK (char_length(sha256) = 64),
  uploaded_by text NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS business_verification_evidence_verification_idx
  ON business_verification_evidence(verification_id, uploaded_at DESC);

CREATE TABLE IF NOT EXISTS platform_admin_business_notes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id integer NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  author_user_id text NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_admin_business_notes_company_created_idx
  ON platform_admin_business_notes(company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS platform_admin_business_assignments (
  company_id integer PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  assigned_admin_user_id text,
  priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS platform_admin_business_merges (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_company_id integer NOT NULL REFERENCES public.companies(id),
  target_company_id integer NOT NULL REFERENCES public.companies(id),
  actor_user_id text NOT NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 2000),
  moved_review_count integer NOT NULL DEFAULT 0 CHECK (moved_review_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (source_company_id <> target_company_id)
);

CREATE INDEX IF NOT EXISTS platform_admin_business_merges_target_idx
  ON platform_admin_business_merges(target_company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS platform_admin_business_merge_reviews (
  merge_id bigint NOT NULL REFERENCES platform_admin_business_merges(id) ON DELETE CASCADE,
  review_id integer NOT NULL,
  original_company_slug text NOT NULL,
  merged_company_slug text NOT NULL,
  moved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merge_id, review_id)
);

CREATE TABLE IF NOT EXISTS platform_admin_business_categories (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL UNIQUE CHECK (char_length(name) BETWEEN 2 AND 160),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO platform_admin_business_categories (name, created_by)
SELECT DISTINCT btrim(category), 'system:migration'
FROM public.companies
WHERE btrim(category) <> ''
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS platform_admin_workspace_restrictions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL REFERENCES public.business_workspaces(id) ON DELETE CASCADE,
  permission text NOT NULL CHECK (
    permission IN (
      'workspace.manage', 'members.manage', 'records.write',
      'records.delete', 'onboarding.write', 'purchase_verification.review'
    )
  ),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 2000),
  imposed_by text NOT NULL,
  expires_at timestamptz,
  revoked_by text,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS platform_admin_workspace_restrictions_active_uidx
  ON platform_admin_workspace_restrictions(workspace_id, permission)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS business_account_appeals (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL REFERENCES public.business_workspaces(id) ON DELETE CASCADE,
  requester_user_id text NOT NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 2000),
  status text NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted', 'under_review', 'approved', 'rejected')),
  assigned_admin_user_id text,
  decision_reason text,
  reviewed_by text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS business_account_appeals_status_created_idx
  ON business_account_appeals(status, created_at DESC);

CREATE TABLE IF NOT EXISTS business_account_appeal_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  appeal_id bigint NOT NULL REFERENCES business_account_appeals(id) ON DELETE CASCADE,
  actor_user_id text,
  event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 2 AND 80),
  from_status text,
  to_status text,
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS business_account_appeal_history_created_idx
  ON business_account_appeal_history(appeal_id, created_at DESC);
