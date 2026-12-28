-- Step 101: read-only aggregates. Compare original counts and version totals before/after.
with target as (select id,owner_id,version from public.projects where name='Task Test'),
roster as (select m.* from public.memberships m join target p on m.project_id=p.id where m.active_user_id is not null),
items as (select t.*,t.title='Cross-account assignment test 101' as pilot from public.tasks t join target p on p.id=t.project_id)
select (select count(*) from target)=1 as unique_project,p.version,
 (select count(*) from roster)=2 as two_people,
 (select count(*) from items where not pilot) as original_count,
 (select sum(version)::int from items where not pilot) as original_versions,
 (select count(*) from items where pilot) as pilot_count,
 (select count(*) from items t join roster a on a.id=t.assignee_id
 where t.pilot and t.created_by=p.owner_id and a.active_user_id<>p.owner_id
 and a.role='member' and not a.can_invite and not a.can_assign and t.assigned_at is not null
 and t.status='open' and t.version=1 and t.reminder_at is null and t.description=''
 and exists(select from private.mutation_receipts r where r.result_id=t.id and r.actor=p.owner_id and r.operation='save_task')) as owner_to_member,
 (select count(*) from roster m where m.active_user_id=p.owner_id)=1 as owner_active
from target p;
