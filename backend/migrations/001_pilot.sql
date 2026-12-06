-- Up Migration
CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE memberships (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  user_id uuid NOT NULL REFERENCES users,
  role text NOT NULL CHECK (role IN ('admin', 'consultant')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id),
  UNIQUE (workspace_id, user_id, role)
);
CREATE TABLE subscriptions (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces,
  plan text NOT NULL CHECK (btrim(plan) <> ''),
  active_customer_limit integer NOT NULL CHECK (active_customer_limit > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE customers (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX customers_active_idx ON customers (workspace_id) WHERE archived_at IS NULL;
CREATE TABLE customer_assignments (
  workspace_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  user_id uuid NOT NULL,
  member_role text NOT NULL DEFAULT 'consultant' CHECK (member_role = 'consultant'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, customer_id, user_id),
  FOREIGN KEY (workspace_id, customer_id) REFERENCES customers,
  FOREIGN KEY (workspace_id, user_id, member_role) REFERENCES memberships (workspace_id, user_id, role)
);
CREATE INDEX customer_assignments_member_idx ON customer_assignments (workspace_id, user_id);
CREATE TABLE facilities (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, customer_id, id),
  FOREIGN KEY (workspace_id, customer_id) REFERENCES customers
);
CREATE TABLE facility_products (
  workspace_id uuid NOT NULL,
  facility_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  PRIMARY KEY (workspace_id, facility_id, id),
  FOREIGN KEY (workspace_id, facility_id) REFERENCES facilities
);
CREATE TABLE reporting_periods (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE TABLE requests (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL,
  facility_id uuid NOT NULL,
  period_id uuid NOT NULL,
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'completed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, id, facility_id),
  FOREIGN KEY (workspace_id, customer_id, facility_id) REFERENCES facilities (workspace_id, customer_id, id),
  FOREIGN KEY (workspace_id, period_id) REFERENCES reporting_periods
);
CREATE INDEX requests_customer_idx ON requests (workspace_id, customer_id, due_date);
CREATE INDEX requests_status_idx ON requests (workspace_id, status, due_date);
CREATE INDEX requests_period_idx ON requests (workspace_id, period_id);
CREATE TABLE document_items (
  workspace_id uuid NOT NULL,
  request_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  facility_id uuid NOT NULL,
  product_id uuid,
  scope text NOT NULL CHECK (scope IN ('facility', 'product')),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, request_id, id),
  CHECK ((scope = 'facility' AND product_id IS NULL) OR (scope = 'product' AND product_id IS NOT NULL)),
  FOREIGN KEY (workspace_id, request_id, facility_id) REFERENCES requests (workspace_id, id, facility_id),
  FOREIGN KEY (workspace_id, facility_id, product_id) REFERENCES facility_products
);
CREATE TABLE file_versions (
  workspace_id uuid NOT NULL,
  request_id uuid NOT NULL,
  item_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  version_number integer NOT NULL CHECK (version_number > 0),
  object_key text NOT NULL UNIQUE,
  file_name text NOT NULL,
  content_type text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 25000000),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  review_status text NOT NULL DEFAULT 'in_review' CHECK (review_status IN ('in_review', 'accepted', 'revision_requested')),
  reviewer_user_id uuid,
  reviewed_at timestamptz,
  revision_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, request_id, item_id, id),
  UNIQUE (workspace_id, request_id, item_id, version_number),
  FOREIGN KEY (workspace_id, request_id, item_id) REFERENCES document_items,
  FOREIGN KEY (workspace_id, reviewer_user_id) REFERENCES memberships,
  CHECK (
    (review_status = 'in_review' AND reviewer_user_id IS NULL AND reviewed_at IS NULL AND revision_reason IS NULL)
    OR (review_status = 'accepted' AND reviewer_user_id IS NOT NULL AND reviewed_at IS NOT NULL AND revision_reason IS NULL)
    OR (review_status = 'revision_requested' AND reviewer_user_id IS NOT NULL AND reviewed_at IS NOT NULL AND nullif(btrim(revision_reason), '') IS NOT NULL)
  )
);
CREATE TABLE delivery_packages (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL,
  title text NOT NULL,
  language text NOT NULL CHECK (language IN ('tr', 'en')),
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, id, request_id),
  FOREIGN KEY (workspace_id, request_id) REFERENCES requests
);
CREATE INDEX delivery_packages_request_idx ON delivery_packages (workspace_id, request_id);
CREATE TABLE package_items (
  workspace_id uuid NOT NULL,
  package_id uuid NOT NULL,
  request_id uuid NOT NULL,
  item_id uuid NOT NULL,
  version_id uuid NOT NULL,
  display_name text NOT NULL CHECK (btrim(display_name) <> ''),
  position integer NOT NULL CHECK (position > 0),
  PRIMARY KEY (workspace_id, package_id, item_id),
  UNIQUE (workspace_id, package_id, position),
  FOREIGN KEY (workspace_id, package_id, request_id) REFERENCES delivery_packages (workspace_id, id, request_id),
  FOREIGN KEY (workspace_id, request_id, item_id, version_id) REFERENCES file_versions
);
CREATE INDEX package_items_version_idx ON package_items (workspace_id, request_id, item_id, version_id);
CREATE TABLE invitations (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('producer', 'recipient')),
  request_id uuid,
  package_id uuid,
  email text NOT NULL,
  token_digest text NOT NULL UNIQUE CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, package_id),
  FOREIGN KEY (workspace_id, request_id) REFERENCES requests,
  FOREIGN KEY (workspace_id, package_id) REFERENCES delivery_packages,
  CHECK ((kind = 'producer' AND request_id IS NOT NULL AND package_id IS NULL)
    OR (kind = 'recipient' AND package_id IS NOT NULL AND request_id IS NULL)),
  CHECK (expires_at > created_at AND (revoked_at IS NULL OR revoked_at >= created_at))
);
CREATE INDEX invitations_request_idx ON invitations (workspace_id, request_id);
CREATE TABLE audit_events (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_kind text NOT NULL CHECK (actor_kind IN ('membership', 'invitation', 'system', 'operator')),
  actor_user_id uuid,
  actor_invitation_id uuid,
  operator_ref text,
  customer_id uuid,
  request_id uuid,
  package_id uuid,
  item_id uuid,
  version_id uuid,
  action text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, actor_user_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id, actor_invitation_id) REFERENCES invitations,
  FOREIGN KEY (workspace_id, customer_id) REFERENCES customers,
  FOREIGN KEY (workspace_id, request_id) REFERENCES requests,
  FOREIGN KEY (workspace_id, package_id, request_id) REFERENCES delivery_packages (workspace_id, id, request_id),
  FOREIGN KEY (workspace_id, request_id, item_id, version_id) REFERENCES file_versions,
  CHECK (package_id IS NULL OR request_id IS NOT NULL),
  CHECK ((item_id IS NULL AND version_id IS NULL) OR (request_id IS NOT NULL AND item_id IS NOT NULL AND version_id IS NOT NULL)),
  CHECK ((actor_kind = 'membership') = (actor_user_id IS NOT NULL)
    AND (actor_kind = 'invitation') = (actor_invitation_id IS NOT NULL)
    AND (actor_kind = 'operator') = (operator_ref IS NOT NULL))
);
CREATE INDEX audit_events_time_idx ON audit_events (workspace_id, created_at DESC);
CREATE INDEX audit_events_customer_idx ON audit_events (workspace_id, customer_id, created_at DESC);

-- Down Migration
DROP TABLE audit_events, invitations, package_items, delivery_packages, file_versions,
  document_items, requests, reporting_periods, facility_products, facilities,
  customer_assignments, customers, subscriptions, memberships, users, workspaces;
