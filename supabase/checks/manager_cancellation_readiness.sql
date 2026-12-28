-- Step 97A. Only aggregate counts for the two retained pilot projects.
with pilot as (
  select id, owner_id, name from public.projects
  where name in ('Task Test', 'Private isolation test')
), roster as (
  select p.name, m.active_user_id = p.owner_id as is_owner, m.role, m.can_invite
  from pilot p join public.memberships m on m.project_id=p.id
  where m.active_user_id is not null
)
select (select count(*)=2 and count(distinct name)=2 from pilot) as projects_unique,
       count(*) filter (where is_owner) as owners_present,
       count(*) filter (where not is_owner and name='Task Test') as task_nonowners,
       count(*) filter (where not is_owner and name='Private isolation test') as isolation_nonowners,
       count(*) filter (where not is_owner and role='manager') as managers,
       count(*) filter (where not is_owner and role='manager' and can_invite) as authorized_managers,
       (select count(*) from private.invitations i join pilot p on p.id=i.project_id
        where i.status='pending' and i.expires_at>clock_timestamp()) as live_pending
from roster;
