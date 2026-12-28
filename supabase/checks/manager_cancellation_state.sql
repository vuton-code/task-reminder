-- Step 97F. Read only. Expect one row per scenario, including before creation.
-- Codes: 1 manager own, 2 owner, 3 revoked manager.
with scenarios(code,email,by_owner) as (
  values (1,'cancel-own@example.test',false),
         (2,'cancel-owner@example.test',true),
         (3,'cancel-revoked@example.test',false)
), target as (
  select id,owner_id from public.projects where name='Manager Cancellation Test'
), roster as (
  select m.*,m.active_user_id=p.owner_id as is_owner
  from target p join public.memberships m on m.project_id=p.id
  where m.active_user_id is not null
), drafts as (
  select i.* from target p join private.invitations i on i.project_id=p.id
)
select s.code as scenario,
       (select count(*) from target)=1 as unique_project,
       (select count(*)=2 and count(*) filter(where is_owner)=1 and
         count(*) filter(where not is_owner and role='manager' and not can_assign)=1 from roster) as roster_ok,
       exists(select from roster where not is_owner and role='manager' and can_invite) as manager_can_invite,
       not exists(select from auth.users u where lower(u.email)=s.email) as unused_address,
       count(i.id) as total,
       count(i.id) filter(where i.status='pending' and i.version=1 and i.expires_at>clock_timestamp()) as live_original,
       count(i.id) filter(where i.status='cancelled' and i.version=2) as cancelled_once,
       count(i.id) filter(where i.accepted_membership_id is null and exists(
         select from roster m join private.mutation_receipts r on r.actor=m.active_user_id
         where m.id=i.inviter_id and m.is_owner=s.by_owner
           and r.operation='create_invitation' and r.result_id=i.id
       )) as expected_creator_unaccepted,
       (select count(*) from drafts where status='pending') as all_pending
from scenarios s left join drafts i on i.recipient_email=s.email
group by s.code,s.by_owner,s.email order by s.code;
