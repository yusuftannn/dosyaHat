-- Up Migration
CREATE TABLE producer_challenges (
  workspace_id uuid NOT NULL,
  invitation_id uuid NOT NULL,
  challenge_id uuid NOT NULL,
  code_digest text NOT NULL,
  expires_at timestamptz NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  issued_count integer NOT NULL DEFAULT 1 CHECK (issued_count BETWEEN 1 AND 5),
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts BETWEEN 0 AND 5),
  consumed_at timestamptz,
  PRIMARY KEY (workspace_id, invitation_id),
  FOREIGN KEY (workspace_id, invitation_id) REFERENCES invitations ON DELETE CASCADE
);
CREATE TABLE producer_sessions (
  token_digest text PRIMARY KEY CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  workspace_id uuid NOT NULL,
  invitation_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (workspace_id, invitation_id) REFERENCES invitations ON DELETE CASCADE
);
CREATE INDEX producer_sessions_expiry_idx ON producer_sessions (expires_at);
CREATE INDEX producer_sessions_invite_idx ON producer_sessions (workspace_id, invitation_id);
CREATE TABLE mail_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  invitation_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('invitation','verification','reminder')),
  dedupe_key text NOT NULL UNIQUE,
  payload text,
  challenge_id uuid,
  reminder_date date,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 4),
  available_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  sent_at timestamptz,
  failure_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, invitation_id) REFERENCES invitations,
  CHECK ((kind = 'verification') = (challenge_id IS NOT NULL)),
  CHECK ((kind = 'reminder') = (reminder_date IS NOT NULL)),
  CHECK (status = 'queued' OR payload IS NULL)
);
CREATE INDEX mail_jobs_pending_idx ON mail_jobs (available_at, created_at) WHERE status = 'queued';
CREATE INDEX mail_jobs_invite_idx ON mail_jobs (workspace_id, invitation_id, created_at DESC);

-- Down Migration
DROP TABLE mail_jobs, producer_sessions, producer_challenges;
