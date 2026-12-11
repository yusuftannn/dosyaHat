-- Up Migration
CREATE TABLE upload_attempts (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  request_id uuid NOT NULL,
  item_id uuid NOT NULL,
  content_sha256 text CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  version_id uuid,
  deduplicated boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,id),
  FOREIGN KEY (workspace_id,request_id,item_id) REFERENCES document_items,
  FOREIGN KEY (workspace_id,request_id,item_id,version_id) REFERENCES file_versions,
  CHECK (version_id IS NULL OR content_sha256 IS NOT NULL)
);

-- The two object keys are derived from the unique ledger id.
CREATE TABLE upload_objects (
  id uuid PRIMARY KEY,
  cleanup_after timestamptz NOT NULL DEFAULT (now() + interval '1 hour')
);
CREATE INDEX upload_objects_cleanup_idx ON upload_objects (cleanup_after, id);
-- Down Migration
DROP TABLE upload_objects, upload_attempts;
