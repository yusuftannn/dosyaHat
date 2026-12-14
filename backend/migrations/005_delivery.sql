-- Up Migration
ALTER TABLE delivery_packages ADD COLUMN recipient_email text, ADD COLUMN snapshot jsonb;
UPDATE delivery_packages p SET recipient_email = i.email
FROM invitations i WHERE (i.workspace_id,i.package_id) = (p.workspace_id,p.id) AND i.kind = 'recipient';
UPDATE delivery_packages p SET snapshot = jsonb_build_object('customer',c.name,'facility',f.name,'period',rp.name)
FROM requests r JOIN customers c ON (c.workspace_id,c.id) = (r.workspace_id,r.customer_id)
JOIN facilities f ON (f.workspace_id,f.id) = (r.workspace_id,r.facility_id)
JOIN reporting_periods rp ON (rp.workspace_id,rp.id) = (r.workspace_id,r.period_id)
WHERE (p.workspace_id,p.request_id) = (r.workspace_id,r.id) AND p.published_at IS NOT NULL;

-- Down Migration
ALTER TABLE delivery_packages DROP COLUMN recipient_email, DROP COLUMN snapshot;
