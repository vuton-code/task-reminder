with active as (
    select p.id as project_id, p.name, p.owner_id, m.id as membership_id,
           m.active_user_id as uid, m.role, m.can_invite, m.can_assign
    from public.projects p join public.memberships m on m.project_id = p.id
    where m.active_user_id is not null
), recipient as (
    select a.uid, lower(u.email) as address
    from active a join auth.users u on u.id = a.uid
    where a.name = 'Manager Cancellation Test' and a.uid <> a.owner_id
      and a.role = 'manager' and not a.can_invite and not a.can_assign
      and u.email_confirmed_at is not null
      and exists (select from auth.identities x where x.user_id = u.id and x.provider = 'google')
)
select exists (
    select from public.projects p cross join recipient a
    where p.name = 'Invitation Journey 104' and p.version = 1
      and (select count(*) from public.projects) = 4
      and (select count(distinct name) from public.projects
           where owner_id = p.owner_id and name in
             ('Task Test','Manager Cancellation Test','Private isolation test','Invitation Journey 104')) = 4
      and (select count(*) from active) = 6
      and (select count(distinct project_id) from active where uid = p.owner_id) = 4
      and (select count(*) from recipient) = 1
      and not exists (select from active where project_id = p.id and uid <> p.owner_id)
      and not exists (select from public.tasks where project_id = p.id)
      and exists (
          select from active m join private.invitations i
            on i.project_id = m.project_id and i.accepted_membership_id = m.membership_id
          where m.name = 'Task Test' and m.uid = a.uid and m.role = 'member'
            and not m.can_invite and not m.can_assign
            and i.status = 'accepted' and i.version = 2 and i.recipient_email = a.address
            and exists (select from active b where b.membership_id = i.inviter_id
                        and b.project_id = m.project_id and b.uid = p.owner_id)
      )
      and (select count(*) from private.invitations where status = 'pending') = 1
      and (select count(*) from private.invitations where project_id = p.id) = 1
      and exists (
          select from private.invitations i join active b
            on b.membership_id = i.inviter_id and b.project_id = i.project_id
          where i.project_id = p.id and b.uid = p.owner_id and i.recipient_email = a.address
            and i.status = 'pending' and i.version = 1 and i.accepted_membership_id is null
            and i.created_at <= statement_timestamp() and i.expires_at > statement_timestamp()
            and i.expires_at - i.created_at = interval '168 hours'
            and exists (select from private.mutation_receipts r where r.actor = p.owner_id
                        and r.operation = 'create_invitation' and r.result_id = i.id)
      )
) as ready;
