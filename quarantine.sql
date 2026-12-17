-- Run offline after restoring an old backup, before starting web or worker.
BEGIN;
WITH closed AS (
  UPDATE invitations SET revoked_at=greatest(clock_timestamp(),created_at)
  WHERE revoked_at IS NULL
  RETURNING workspace_id,id,request_id,package_id
)
INSERT INTO audit_events(workspace_id,actor_kind,customer_id,request_id,package_id,action,details)
SELECT i.workspace_id,'system',r.customer_id,r.id,i.package_id,
  CASE WHEN i.package_id IS NULL THEN 'invitation.revoked' ELSE 'package.revoked' END,
  jsonb_build_object('invitationId',i.id,'reason','restore')
FROM closed i
LEFT JOIN delivery_packages p ON (p.workspace_id,p.id)=(i.workspace_id,i.package_id)
JOIN requests r ON (r.workspace_id,r.id)=(i.workspace_id,coalesce(i.request_id,p.request_id));
UPDATE mail_jobs SET status='cancelled',payload=NULL,failure_code='restore' WHERE status='queued';
DELETE FROM producer_sessions;
DELETE FROM producer_challenges;
DELETE FROM internal_sessions;
COMMIT;
SELECT count(*) AS unrevoked FROM invitations WHERE revoked_at IS NULL;
SELECT count(*) AS queued FROM mail_jobs WHERE status='queued';
