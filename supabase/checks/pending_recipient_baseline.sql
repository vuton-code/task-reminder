-- Step 98. 1 Task Test, 2 Private isolation test, 3 Manager Cancellation Test.
with targets as (select id,name,owner_id from public.projects
  where name in ('Task Test','Private isolation test','Manager Cancellation Test'))
select case p.name when 'Task Test' then 1 when 'Private isolation test' then 2 else 3 end as scenario,
  (select count(*) from public.memberships m
  where m.project_id=p.id and m.active_user_id is not null) as active,
  (select count(*) from public.groups g
  where g.project_id=p.id) as groups_count,
  (select count(*) from public.tasks t
  where t.project_id=p.id) as tasks_count,
  (select count(*) from private.invitations i
  where i.project_id=p.id and i.status='pending') as pending,
  (select count(distinct owner_id)=1 from targets) as same_owner
from targets p order by 1;
