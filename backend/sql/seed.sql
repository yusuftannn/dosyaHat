-- Fixed keys and dates keep the fixture reproducible. No objects exist in storage.
INSERT INTO workspaces (id, name, created_at) VALUES
  (md5('pilot:workspace')::uuid, 'Marmara Karbon', '2026-11-20T09:00:00Z'),
  (md5('pilot:other-workspace')::uuid, 'Sentetik İzolasyon Alanı', '2026-11-20T09:00:00Z')
ON CONFLICT DO NOTHING;

INSERT INTO users (id, email, created_at) VALUES
  (md5('pilot:admin')::uuid, 'yonetici@example.invalid', '2026-11-20T09:00:00Z'),
  (md5('pilot:consultant')::uuid, 'danisman@example.invalid', '2026-11-20T09:00:00Z'),
  (md5('pilot:other-user')::uuid, 'izolasyon@example.invalid', '2026-11-20T09:00:00Z')
ON CONFLICT DO NOTHING;

INSERT INTO memberships (workspace_id, user_id, role, created_at) VALUES
  (md5('pilot:workspace')::uuid, md5('pilot:admin')::uuid, 'admin', '2026-11-20T09:00:00Z'),
  (md5('pilot:workspace')::uuid, md5('pilot:consultant')::uuid, 'consultant', '2026-11-20T09:00:00Z'),
  (md5('pilot:other-workspace')::uuid, md5('pilot:consultant')::uuid, 'admin', '2026-11-20T09:00:00Z'),
  (md5('pilot:other-workspace')::uuid, md5('pilot:other-user')::uuid, 'consultant', '2026-11-20T09:00:00Z')
ON CONFLICT DO NOTHING;

INSERT INTO subscriptions (workspace_id, plan, active_customer_limit, created_at, updated_at) VALUES
  (md5('pilot:workspace')::uuid, 'Pilot', 1, '2026-11-20T09:00:00Z', '2026-11-20T09:00:00Z'),
  (md5('pilot:other-workspace')::uuid, 'Pilot', 1, '2026-11-20T09:00:00Z', '2026-11-20T09:00:00Z')
ON CONFLICT DO NOTHING;

INSERT INTO customers (workspace_id, id, name, archived_at, created_at, updated_at)
SELECT md5('pilot:' || area)::uuid, md5('pilot:' || key)::uuid, name, archived_at,
       '2026-11-20T09:00:00Z', coalesce(archived_at, '2026-11-20T09:00:00Z')
FROM (VALUES
  ('workspace', 'customer', 'Örnek Metal', NULL::timestamptz),
  ('workspace', 'archived', 'Sentetik Arşiv Müşterisi', '2026-11-21T09:00:00Z'::timestamptz),
  ('other-workspace', 'other-customer', 'Sentetik Üretici', NULL)
) AS seed(area, key, name, archived_at)
ON CONFLICT DO NOTHING;

INSERT INTO customer_assignments (workspace_id, customer_id, user_id, created_at)
VALUES (md5('pilot:workspace')::uuid, md5('pilot:customer')::uuid, md5('pilot:consultant')::uuid, '2026-11-20T09:00:00Z')
ON CONFLICT DO NOTHING;

INSERT INTO facilities (workspace_id, id, customer_id, name)
SELECT md5('pilot:' || area)::uuid, md5('pilot:' || facility)::uuid, md5('pilot:' || customer)::uuid, name
FROM (VALUES
  ('workspace', 'facility', 'customer', 'Gebze'),
  ('workspace', 'archived-facility', 'archived', 'Bursa'),
  ('other-workspace', 'other-facility', 'other-customer', 'Sentetik Tesis')
) AS seed(area, facility, customer, name)
ON CONFLICT DO NOTHING;

INSERT INTO facility_products (workspace_id, facility_id, id, name)
VALUES (md5('pilot:workspace')::uuid, md5('pilot:facility')::uuid, md5('pilot:product')::uuid, 'Alüminyum profil')
ON CONFLICT DO NOTHING;

INSERT INTO reporting_periods (workspace_id, id, name)
VALUES (md5('pilot:workspace')::uuid, md5('pilot:period')::uuid, '2026')
ON CONFLICT DO NOTHING;

INSERT INTO requests (workspace_id, id, customer_id, facility_id, period_id, due_date, status, created_at, updated_at)
VALUES (md5('pilot:workspace')::uuid, md5('pilot:request')::uuid, md5('pilot:customer')::uuid,
        md5('pilot:facility')::uuid, md5('pilot:period')::uuid, '2026-12-04', 'open',
        '2026-11-21T09:00:00Z', '2026-12-03T10:00:00Z')
ON CONFLICT DO NOTHING;

INSERT INTO document_items (workspace_id, request_id, id, facility_id, product_id, scope, name, created_at)
SELECT md5('pilot:workspace')::uuid, md5('pilot:request')::uuid, md5('pilot:' || key)::uuid,
       md5('pilot:facility')::uuid, CASE WHEN scope = 'product' THEN md5('pilot:product')::uuid END,
       scope, name, '2026-11-21T09:00:00Z'
FROM (VALUES
  ('electric', 'facility', 'Tesis elektrik tüketim tablosu'),
  ('gas', 'facility', 'Tesis doğal gaz tüketim tablosu'),
  ('summary', 'product', 'Alüminyum profil üretim özeti')
) AS seed(key, scope, name)
ON CONFLICT DO NOTHING;

INSERT INTO file_versions (workspace_id, request_id, item_id, id, version_number, object_key,
  file_name, content_type, size_bytes, content_sha256, review_status, reviewer_user_id,
  reviewed_at, revision_reason, created_at)
SELECT md5('pilot:workspace')::uuid, md5('pilot:request')::uuid, md5('pilot:' || item)::uuid,
       md5('pilot:' || item || '-v' || version)::uuid, version, 'synthetic/pilot/' || item || '/' || version,
       file_name, 'text/csv', 150 + version,
       encode(sha256(convert_to('synthetic:' || item || ':' || version, 'UTF8')), 'hex'), status,
       CASE WHEN reviewed_at IS NOT NULL THEN md5('pilot:consultant')::uuid END, reviewed_at, reason, created_at
FROM (VALUES
  ('electric', 1, 'elektrik-v1.csv', 'accepted', '2026-11-26T09:00:00Z'::timestamptz, NULL::text, '2026-11-25T09:00:00Z'::timestamptz),
  ('summary', 1, 'profil-v1.csv', 'revision_requested', '2026-11-26T09:05:00Z', 'Ekim üretim satırını ekleyin', '2026-11-25T09:05:00Z'),
  ('summary', 2, 'profil-v2.csv', 'accepted', '2026-12-01T09:00:00Z', NULL, '2026-11-30T09:00:00Z'),
  ('gas', 1, 'dogal-gaz-v1.csv', 'accepted', '2026-12-01T09:05:00Z', NULL, '2026-11-30T09:05:00Z'),
  ('summary', 3, 'profil-v3.csv', 'in_review', NULL, NULL, '2026-12-03T10:00:00Z')
) AS seed(item, version, file_name, status, reviewed_at, reason, created_at)
ON CONFLICT DO NOTHING;

INSERT INTO delivery_packages (workspace_id, id, request_id, title, language, published_at, created_at, updated_at)
VALUES (md5('pilot:workspace')::uuid, md5('pilot:package')::uuid, md5('pilot:request')::uuid,
        'Gebze 2026 Delivery Package', 'en', '2026-12-02T10:00:00Z', '2026-12-02T09:00:00Z', '2026-12-02T10:00:00Z')
ON CONFLICT DO NOTHING;

INSERT INTO package_items (workspace_id, package_id, request_id, item_id, version_id, display_name, position)
SELECT md5('pilot:workspace')::uuid, md5('pilot:package')::uuid, md5('pilot:request')::uuid,
       md5('pilot:' || item)::uuid, md5('pilot:' || version)::uuid, label, position
FROM (VALUES ('electric', 'electric-v1', 'Facility electricity consumption', 1),
             ('summary', 'summary-v2', 'Aluminium profile production summary', 2)) AS seed(item, version, label, position)
ON CONFLICT DO NOTHING;

INSERT INTO invitations (workspace_id, id, kind, request_id, package_id, email, token_digest, expires_at, created_at)
VALUES
  (md5('pilot:workspace')::uuid, md5('pilot:producer-invite')::uuid, 'producer',
   md5('pilot:request')::uuid, NULL, 'uretici@example.invalid',
   encode(sha256(convert_to('synthetic-producer-digest-fixture', 'UTF8')), 'hex'), '2026-12-08T10:00:00Z', '2026-12-01T10:00:00Z'),
  (md5('pilot:workspace')::uuid, md5('pilot:recipient-invite')::uuid, 'recipient',
   NULL, md5('pilot:package')::uuid, 'alici@example.invalid',
   encode(sha256(convert_to('synthetic-recipient-digest-fixture', 'UTF8')), 'hex'), '2026-12-09T10:00:00Z', '2026-12-02T10:00:00Z')
ON CONFLICT DO NOTHING;

INSERT INTO audit_events (workspace_id, id, actor_kind, actor_user_id, request_id, package_id, action, created_at)
VALUES (md5('pilot:workspace')::uuid, md5('pilot:publish-event')::uuid, 'membership',
        md5('pilot:consultant')::uuid, md5('pilot:request')::uuid, md5('pilot:package')::uuid,
        'package.published', '2026-12-02T10:00:00Z')
ON CONFLICT DO NOTHING;
