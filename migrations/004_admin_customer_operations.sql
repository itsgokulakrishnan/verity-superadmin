DO $$
DECLARE
  missing_tables text[];
BEGIN
  SELECT array_agg(required.table_name)
  INTO missing_tables
  FROM unnest(ARRAY[
    'business_customers',
    'business_workspaces',
    'business_reviews',
    'purchase_verifications'
  ]) AS required(table_name)
  WHERE to_regclass('public.' || required.table_name) IS NULL;

  IF missing_tables IS NOT NULL THEN
    RAISE EXCEPTION
      'Customer operations migration requires existing platform tables: %',
      array_to_string(missing_tables, ', ');
  END IF;
  IF to_regclass('public.business_customers_workspace_id_id_uidx') IS NULL THEN
    RAISE EXCEPTION
      'Customer operations migration requires business migration 016 composite customer identity index.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'business_reviews'
      AND column_name = 'customer_id'
  ) THEN
    RAISE EXCEPTION
      'Customer operations migration requires business migration 016 review-to-customer linkage.';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS platform_admin_customer_notes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL,
  customer_id bigint NOT NULL,
  author_user_id text NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, customer_id)
    REFERENCES business_customers(workspace_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS platform_admin_customer_notes_customer_idx
  ON platform_admin_customer_notes(workspace_id, customer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS platform_admin_customer_privacy_requests (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL,
  customer_id bigint NOT NULL,
  request_type text NOT NULL CHECK (
    request_type IN ('access', 'export', 'erasure', 'correction', 'anonymization')
  ),
  status text NOT NULL DEFAULT 'submitted' CHECK (
    status IN ('submitted', 'under_review', 'approved', 'rejected', 'completed')
  ),
  details text NOT NULL DEFAULT '' CHECK (char_length(details) <= 5000),
  decision_reason text,
  submitted_by text NOT NULL,
  reviewed_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  FOREIGN KEY (workspace_id, customer_id)
    REFERENCES business_customers(workspace_id, id) ON DELETE CASCADE,
  CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS platform_admin_customer_privacy_status_idx
  ON platform_admin_customer_privacy_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS platform_admin_customer_privacy_customer_idx
  ON platform_admin_customer_privacy_requests(workspace_id, customer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS platform_admin_reviewer_investigations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  review_source text NOT NULL CHECK (review_source IN ('consumer', 'business')),
  review_id text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (
    status IN ('open', 'under_review', 'closed')
  ),
  indicator text NOT NULL CHECK (
    indicator IN ('duplicate_content', 'high_frequency', 'manual_report', 'other')
  ),
  evidence text NOT NULL CHECK (char_length(evidence) BETWEEN 5 AND 5000),
  resolution text,
  created_by text NOT NULL,
  updated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (review_source, review_id)
);

CREATE INDEX IF NOT EXISTS platform_admin_reviewer_investigations_status_idx
  ON platform_admin_reviewer_investigations(status, created_at DESC);
