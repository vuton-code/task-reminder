-- Read-only pilot baseline. No identifiers, email addresses or tokens in the result.
-- This checks stored identities only. Live session checks still apply at acceptance.
with creators as (
  select distinct actor from private.mutation_receipts where operation='create_project'
), verified as (
  select u.id, lower(u.email) as email
  from creators c join auth.users u on u.id=c.actor
  where not coalesce(u.is_anonymous,false) and u.email_confirmed_at is not null
    and nullif(btrim(u.email),'') is not null
    and exists (
      select 1 from auth.identities i where i.user_id=u.id and i.provider='google'
        and i.identity_data->'email_verified'='true'::jsonb
        and lower(i.identity_data->>'email')=lower(u.email)
        and nullif(i.identity_data->>'sub','') is not null
    )
    and not exists (
      select 1 from auth.identities i where i.user_id=u.id and i.provider<>'google'
    )
), target as (
  select id, owner_id from public.projects where name='Task Test'
)
select (select count(*) from creators)=2 as two_creators,
       (select count(*) from verified)=2 as both_verified,
       (select count(distinct email) from verified)=2 as distinct_emails,
       (select count(*) from target)=1 and
       (select count(*)=1 and bool_and(m.active_user_id=t.owner_id and v.id is not null)
          from target t join public.memberships m on m.project_id=t.id
          left join verified v on v.id=m.active_user_id
         where m.active_user_id is not null) as owner_only;
