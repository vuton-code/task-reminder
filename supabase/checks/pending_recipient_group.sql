-- Step 98B. Aggregate counts and version totals only.
with target as (select id,owner_id,version from public.projects where name='Task Test')
select p.version,
(select count(*) from public.tasks t where t.project_id=p.id) as task_count,
(select sum(t.version)::int from public.tasks t where t.project_id=p.id) as task_versions,
(select count(*) from public.groups g where g.project_id=p.id) as groups_count,
(select count(*) from public.groups g where g.project_id=p.id and g.name='Pending Isolation Test' and exists(select from private.mutation_receipts r where r.result_id=g.id and r.actor=p.owner_id and r.operation='create_group')) as owner_created,
(select count(*) from public.group_memberships gm where gm.project_id=p.id) as group_members,
(select count(*) from public.memberships m where m.project_id=p.id and m.active_user_id is not null) as active,
(select count(*) from public.memberships m where m.project_id=p.id and m.active_user_id=p.owner_id) as owner_active,
(select sum(m.version)::int from public.memberships m where m.project_id=p.id) as membership_versions,
(select count(*) from private.invitations i where i.project_id=p.id and i.status='pending') as pending
from target p;
