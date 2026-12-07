-- Up Migration
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM users GROUP BY lower(btrim(email)) HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Normalized email collision. Resolve duplicate accounts before migrating.' USING ERRCODE = 'P4001';
  END IF;
END $$;
CREATE UNIQUE INDEX users_normalized_email_idx ON users (lower(btrim(email)));
ALTER TABLE users ADD COLUMN password_hash text;
CREATE TABLE internal_sessions (
  token_digest text PRIMARY KEY CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  workspace_id uuid,
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '12 hours'),
  FOREIGN KEY (workspace_id, user_id) REFERENCES memberships (workspace_id, user_id)
    ON DELETE SET NULL (workspace_id)
);
CREATE INDEX internal_sessions_expires_idx ON internal_sessions (expires_at);
CREATE INDEX internal_sessions_membership_idx ON internal_sessions (workspace_id, user_id);
CREATE TABLE login_attempts (
  key text PRIMARY KEY,
  attempts integer NOT NULL CHECK (attempts > 0),
  reset_at timestamptz NOT NULL
);
CREATE INDEX login_attempts_reset_idx ON login_attempts (reset_at);

-- Down Migration
DROP TABLE login_attempts, internal_sessions;
ALTER TABLE users DROP COLUMN password_hash;
DROP INDEX users_normalized_email_idx;
