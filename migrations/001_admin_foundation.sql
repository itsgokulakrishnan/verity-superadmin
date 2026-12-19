CREATE TABLE IF NOT EXISTS platform_admin_memberships (
  user_id text PRIMARY KEY,
  role text NOT NULL CHECK (
    role IN (
      'super_admin',
      'moderator',
      'support_agent',
      'verification_officer',
      'finance_manager',
      'analyst'
    )
  ),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  assigned_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_admin_memberships_role_status_idx
  ON platform_admin_memberships(role, status);

CREATE TABLE IF NOT EXISTS platform_admin_audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_user_id text NOT NULL,
  action text NOT NULL CHECK (char_length(action) BETWEEN 2 AND 160),
  resource text NOT NULL CHECK (char_length(resource) BETWEEN 2 AND 80),
  resource_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_admin_audit_logs_created_idx
  ON platform_admin_audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS platform_admin_audit_logs_actor_created_idx
  ON platform_admin_audit_logs(actor_user_id, created_at DESC);
