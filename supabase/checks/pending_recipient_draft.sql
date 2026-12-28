-- 98C. Only aggregate checks for the verified manager and Task Test owner.
with target as (
 select id,owner_id from public.projects where name='Task Test'
), recipient as (
 select u.id,lower(u.email) as address from public.projects p
 join public.memberships m on m.project_id=p.id
 join auth.users u on u.id=m.active_user_id
 where p.name='Manager Cancellation Test' and m.role='manager'
 and m.active_user_id<>p.owner_id and not m.can_invite and not m.can_assign
 and u.email_confirmed_at is not null and exists
 (select from auth.identities x where x.user_id=u.id and x.provider='google')
)
select (select count(*) from target)=1 as unique_project,
 (select count(*) from recipient)=1 as unique_recipient,
 (select count(*) from public.memberships m where m.project_id=p.id and m.active_user_id is not null)=1 as sole_member,
 exists(select from public.memberships m where m.project_id=p.id and m.active_user_id=p.owner_id) as owner_active,
 not exists(select from public.memberships m where m.project_id=p.id and m.active_user_id=a.id) as outside_project,
 (select count(*) from private.invitations i where i.project_id=p.id and i.status='pending') as pending,
 (select count(*) from private.invitations i where i.project_id=p.id and i.recipient_email=a.address) as matching,
 (select count(*) from private.invitations i join public.memberships m on m.id=i.inviter_id
 where i.project_id=p.id and i.recipient_email=a.address and m.active_user_id=p.owner_id
 and i.status='pending' and i.version=1 and i.accepted_membership_id is null
 and i.expires_at>clock_timestamp() and i.expires_at-i.created_at=interval '7 days'
 and exists(select from private.mutation_receipts r where r.actor=p.owner_id and r.operation='create_invitation' and r.result_id=i.id)) as valid_owner_draft
from target p cross join recipient a;
