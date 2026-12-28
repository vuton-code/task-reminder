-- Read-only dashboard lookup. Only the test record ID, never the link or token.
select i.id as invitation_id
from private.invitations i
join public.projects p on p.id=i.project_id
join public.memberships m on m.id=i.inviter_id and m.active_user_id=p.owner_id
where p.name='Invitation Journey 104' and i.status='pending' and i.version=1
  and exists (select from private.mutation_receipts r where r.actor=p.owner_id and r.operation='create_invitation' and r.result_id=i.id)
  and i.accepted_membership_id is null and i.expires_at>now()
  and i.recipient_email=(
    select lower(u.email) from public.projects q
    join public.memberships a on a.project_id=q.id
    join auth.users u on u.id=a.active_user_id
    where q.name='Manager Cancellation Test' and a.role='manager'
      and a.active_user_id<>q.owner_id and u.email_confirmed_at is not null
  );
