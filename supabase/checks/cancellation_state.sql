-- Step 96. Read only. Verify the original synthetic invitation after owner cancellation.
with target as (
  select id, owner_id from public.projects where name='Task Test'
), draft as (
  select i.status, i.accepted_membership_id
  from target p
  join private.invitations i on i.project_id=p.id
  join public.memberships m on m.project_id=p.id and m.id=i.inviter_id
  join private.mutation_receipts r on r.result_id=i.id and r.actor=p.owner_id
  where m.active_user_id=p.owner_id and i.recipient_email='draft-check@example.test'
    and r.operation='create_invitation'
    and r.request_id='7b563f34-f425-4c42-a2dc-15e97e7d0477'
)
select (select count(*) from target)=1 and
       (select count(*)=1 and bool_and(m.active_user_id=p.owner_id)
        from target p join public.memberships m on m.project_id=p.id
        where m.active_user_id is not null) as owner_only,
       count(*)=1 as original_draft_found,
       count(*) filter (where status='cancelled')=1 as cancelled,
       count(*) filter (where accepted_membership_id is null)=1 as no_accepted_membership,
       not exists (select from auth.users where lower(email)='draft-check@example.test')
         as synthetic_address_unused
from draft;
