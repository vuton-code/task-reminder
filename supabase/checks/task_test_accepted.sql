-- Step 100. Confirm A's linked membership and unchanged manager grants.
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
 (select count(*) from recipient)=1 as retained_manager_no_grants,
 (select count(*) from public.memberships m where m.project_id=p.id and m.active_user_id is not null)=2 as two_active,
 exists(select from public.memberships m where m.project_id=p.id and m.active_user_id=p.owner_id) as owner_active,
 (select count(*) from private.invitations i where i.project_id=p.id and i.status='pending')=0 as no_pending,
 (select count(*) from private.invitations i join public.memberships m on m.id=i.accepted_membership_id and m.project_id=i.project_id
 join public.memberships b on b.id=i.inviter_id and b.active_user_id=p.owner_id
 where i.project_id=p.id and i.recipient_email=a.address and i.status='accepted' and i.version=2
 and m.active_user_id=a.id and m.role='member' and not m.can_invite and not m.can_assign)=1 as linked_regular_no_grants
from target p cross join recipient a;
